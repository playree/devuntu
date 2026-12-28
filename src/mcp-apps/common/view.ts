/** 画面の組み立て。ホストとの接続・共通の帯・状態ごとの表示を受け持ち、中身は画面ごとの `render` に任せる */

import { ProtocolError } from '@modelcontextprotocol/client'
import { App, type McpUiHostContext } from '@modelcontextprotocol/ext-apps'
import { contextUpdateOf, type Viewing } from './ai-message'
import { createModeRequests, DISPLAY_MODES, nextDisplayMode } from './display-mode'
import { button, el } from './dom'
import { createHostContext } from './host-context'
import { createImageStore, imageTargetOf, type ImageTarget } from './image-store'
import { keepReadingPosition } from './scroll-anchor'
import { createSession, type Failure, type ViewState } from './session'
import './style.css'
import { langOf, textOf, type TextKey } from './text'
import { errorTextOf, imageDataUrl } from './tool-result'
import { urlOfCall } from './url'
import { createViewContext, type ViewContext } from './view-context'

const INITIALIZE_TIMEOUT_MS = 10_000
/** ホストに名乗る版。Devuntu の version にすると、画面が同じでもリリースのたびに HTML の版が変わるので固定にする */
const APP_INFO = { name: 'devuntu', version: '1.0.0' }

export type ViewDefinition<T> = {
  /** 帯に出す画面の種類。結果がまだ無いときは引数から決める */
  title: (data: T | undefined, context: ViewContext) => string
  accepts: (json: unknown) => json is T
  /** 一覧か。一覧から開いたものには、戻るボタンを出す */
  isList?: (data: T) => boolean
  /** 戻るボタンの文言。既定は「一覧に戻る」 */
  backLabel?: TextKey
  toolOf: (args: Record<string, unknown>) => string
  /** Devuntu で開く URL。undefined なら引数から作り、null なら開くボタンを出さない */
  urlOf: (data: T, origin: string) => string | null | undefined
  /** 画面の中で移ったときに、AI に伝えるもの */
  viewing: (data: T) => Viewing
  render: (data: T, context: ViewContext) => Node
}

export const startView = async <T extends ImageTarget>(view: ViewDefinition<T>): Promise<void> => {
  const root = document.getElementById('app') as HTMLElement
  const origin = document.documentElement.dataset.origin as string
  // 能力での宣言は非推奨だが、UI リソースの宣言(`mcp-apps.ts`)を読まないホストもありうるので両方で伝える
  const app = new App(APP_INFO, { availableDisplayModes: [...DISPLAY_MODES] }, { autoResize: true })
  const host = createHostContext(root)

  const currentLang = () => langOf(host.current.locale ?? navigator.language)

  const canCallTool = () => Boolean(app.getHostCapabilities()?.serverTools)

  const session = createSession<T>({
    accepts: view.accepts,
    isList: (data) => view.isList?.(data) ?? false,
    toolOf: view.toolOf,
    canCallTool,
    callTool: (call) => app.callServerTool(call),
    // JSON-RPC のエラーは、ホストが呼び出しを断ったときも、サーバーや中継の障害でも返る。コードと文言はホストごとに
    // 違って見分けられないので、文言でどちらの可能性も示す
    toFailure: (error) => (error instanceof ProtocolError ? { kind: 'rejected' } : { kind: 'failed', message: '' }),
    onChange: (state) => draw(state),
    targetOf: imageTargetOf,
    onNavigate: async (data) => {
      const update = contextUpdateOf(view.viewing(data), app.getHostCapabilities()?.updateModelContext)
      if (update) {
        await app.updateModelContext(update)
      }
    },
  })

  const images = createImageStore(async (key) => {
    const result = await app.callServerTool({ name: 'get_view_image', arguments: { image: key } })
    const url = result.isError ? undefined : imageDataUrl(result)
    if (!url) {
      throw new Error(errorTextOf(result))
    }
    return url
  })

  const targetOf = ({ body }: ViewState<T>) => (body.kind === 'ready' ? imageTargetOf(body.data) : '')

  const contextOf = (state: ViewState<T>): ViewContext =>
    createViewContext({
      app,
      lang: currentLang(),
      timeZone: host.current.timeZone,
      theme: host.current.theme,
      origin,
      call: state.call,
      canCallTool: canCallTool(),
      open: (call) => void session.open(call),
      images,
      target: targetOf(state),
    })

  const noticeText = (notice: Failure, { text }: ViewContext) =>
    notice.kind === 'failed' ? [text('failed'), notice.message].filter(Boolean).join('\n') : text(notice.kind)

  const bodyOf = ({ body, call }: ViewState<T>, context: ViewContext): Node => {
    const { text } = context
    const message = (...lines: (string | Node | undefined)[]) =>
      el(
        'div',
        { class: 'message', role: 'status' },
        ...lines.filter((line) => line !== undefined).map((line) => el('p', {}, line)),
      )
    /** 読めなかった対象。一覧には対象が無い(`boardId` は一覧の絞り込みにもあるので、かんばんのときだけ見る) */
    const target = [
      call?.arguments.ticketId,
      call?.arguments.ref,
      call?.name === 'show_board' ? call.arguments.boardId : undefined,
    ].find((value) => typeof value === 'string')

    switch (body.kind) {
      case 'loading':
        return message(text('loading'))
      case 'ready':
        return view.render(body.data, context)
      case 'error':
        return message(body.message || text('tool_error'))
      case 'unreadable':
        return message(
          target as string | undefined,
          text('unreadable'),
          call?.name === 'search_tickets' ? text('narrow_search') : undefined,
        )
      case 'cancelled':
        return message(text('cancelled'))
      case 'init_failed':
        // ホストにリンクを開いてもらえないので、文字で出す
        return message(text('init_failed'), el('span', { class: 'url' }, urlOfCall(origin, call)))
    }
  }

  /**
   * 全画面との切り替え。ホストの閉じるボタンで戻ることもあるので、表示は頼んだことではなくホストの答えで決める。
   * 断られたときは、今の大きさのまま使えるので何も知らせない
   */
  const modeRequests = createModeRequests(
    (mode) => app.requestDisplayMode({ mode }),
    (displayMode) => applyContext({ displayMode }),
  )
  const modeButton = button({ class: 'action' }, () => {
    const mode = nextDisplayMode(host.current)
    if (mode) {
      void modeRequests.send(mode)
    }
  })

  const updateModeButton = () => {
    const mode = nextDisplayMode(host.current)
    modeButton.hidden = !mode
    const label = textOf(currentLang(), mode === 'inline' ? 'exit_fullscreen' : 'fullscreen')
    modeButton.ariaLabel = label
    modeButton.replaceChildren(
      el('span', { class: 'glyph' }, mode === 'inline' ? '⤡' : '⤢'),
      el('span', { class: 'wide' }, label),
    )
  }

  const rememberPosition = keepReadingPosition(root, () => root.querySelector('header')?.offsetHeight ?? 0)

  /** 前に描いたもの */
  let drawn = ''
  let wasReady = false
  let shownNotice: ViewState<T>['notice']
  let shownBack: ViewState<T>['back']
  /** 一覧から開いたときの、一覧のスクロール位置 */
  let listScrollTop = 0

  const draw = (state: ViewState<T>) => {
    const target = targetOf(state)
    images.switchTo(target)
    const context = contextOf(state)
    const { text } = context
    const { body, call, busy, notice, back } = state
    const data = body.kind === 'ready' ? body.data : undefined
    const dataUrl = data && view.urlOf(data, origin)
    const url = dataUrl === null || body.kind === 'init_failed' ? undefined : dataUrl || urlOfCall(origin, call)
    if (back && !shownBack) {
      listScrollTop = root.scrollTop
    }

    document.documentElement.lang = context.lang
    const reload =
      context.canCallTool && call && body.kind !== 'loading' && body.kind !== 'init_failed'
        ? button(
            { class: 'action', 'aria-label': text('reload') },
            () => {
              images.resumeAuto()
              void session.reload()
            },
            el('span', { class: 'glyph' }, '⟳'),
            el('span', { class: 'wide' }, text(busy ? 'loading' : 'reload')),
          )
        : undefined
    if (reload) {
      reload.disabled = busy
    }
    updateModeButton()
    root.setAttribute('aria-busy', String(busy || body.kind === 'loading'))
    const header = el(
      'header',
      {},
      el('span', { class: 'icon', role: 'img', 'aria-label': 'Devuntu' }),
      el('strong', {}, view.title(data, context)),
      el('span', { class: 'space' }),
      reload,
      modeButton,
      url && context.urlLink(url, text('open'), 'action'),
    )
    root.replaceChildren(
      header,
      ...(state.contextFailed ? [el('div', { class: 'notice', role: 'alert' }, text('context_failed'))] : []),
      ...(notice
        ? [
            el(
              'div',
              { class: 'notice', role: 'alert' },
              el('div', {}, noticeText(notice, context)),
              button({ class: 'link' }, () => void session.retry(), text('retry')),
            ),
          ]
        : []),
      el(
        'main',
        {},
        back &&
          el(
            'div',
            { class: 'back' },
            button({ class: 'link' }, () => session.back(), text(view.backLabel ?? 'back_to_list')),
          ),
        bodyOf(state, context),
      ),
    )
    // 失敗時は元の内容が残るので、上部のエラーと再試行ボタンが見える位置に戻す
    const isNewNotice = notice && notice !== shownNotice
    if (shownBack && data === shownBack.data) {
      root.scrollTop = listScrollTop
    } else if (target !== drawn || isNewNotice) {
      root.scrollTop = 0
      // 高さを制限しないホストでは会話の側がスクロールするので、長い一覧の下の行から開くと先頭が見えない。
      // 会話を開き直したときに位置を動かさないよう、最初の表示では行わない
      if (wasReady || isNewNotice) {
        header.scrollIntoView({ block: 'nearest' })
      }
    }
    rememberPosition()
    drawn = target
    wasReady = body.kind === 'ready'
    shownNotice = notice
    shownBack = back
  }

  const applyContext = (context: McpUiHostContext) => {
    host.apply(context)
    updateModeButton()
  }

  app.addEventListener('toolinput', (input) => session.receiveInput(input.arguments ?? {}))
  app.addEventListener('toolresult', (result) => void session.receiveResult(result))
  app.addEventListener('toolcancelled', () => session.receiveCancel())
  app.addEventListener('hostcontextchanged', (context) => {
    const { locale, timeZone, theme } = host.current
    if (context.displayMode !== undefined) {
      modeRequests.invalidate()
    }
    applyContext(context)
    // 大きさだけの変化で描き直すと、画面の高さの通知とホストの応答が繰り返されうる。
    // 表示モードの変化は `applyContext` が反映する。要素を作り直さないので、開閉やフォーカスも変わらない
    if (host.current.locale !== locale || host.current.timeZone !== timeZone || host.current.theme !== theme) {
      draw(session.state)
    }
  })

  draw(session.state)
  try {
    await app.connect(undefined, { timeout: INITIALIZE_TIMEOUT_MS })
  } catch {
    session.failInitialize()
    return
  }
  applyContext(app.getHostContext() ?? {})
  draw(session.state)
}
