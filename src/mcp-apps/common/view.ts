/** 画面の組み立て。ホストとの接続・共通の帯・状態ごとの表示を受け持ち、中身は画面ごとの `render` に任せる */

import { ProtocolError } from '@modelcontextprotocol/client'
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps'
import { contextUpdateOf, sendResultOf, type SendResult, type Viewing } from './ai-message'
import { createModeRequests, DISPLAY_MODES, nextDisplayMode } from './display-mode'
import { button, el } from './dom'
import { createImage, type ImageTemplate } from './image'
import { createImageStore, imageTargetOf, type ImageTarget } from './image-store'
import { keepReadingPosition } from './scroll-anchor'
import { createSession, type Failure, type ToolCall, type ViewState } from './session'
import './style.css'
import { langOf, textOf, type Lang, type TextKey } from './text'
import { errorTextOf, imageDataUrl } from './tool-result'
import { toHttpUrl, urlOfCall } from './url'

const INITIALIZE_TIMEOUT_MS = 10_000
/** 全画面との切り替えで、ホストが大きさを決め終えるまでの時間。VS Code は途中で一度小さくする(実測で約 0.3 秒) */
const SWITCHING_MS = 1000

/** ホストに名乗る版。Devuntu の version にすると、画面が同じでもリリースのたびに HTML の版が変わるので固定にする */
const APP_INFO = { name: 'devuntu', version: '1.0.0' }

export type ViewContext = {
  lang: Lang
  timeZone?: string
  theme?: 'light' | 'dark'
  /** Devuntu のオリジン */
  origin: string
  text: (key: TextKey) => string
  /** 今出しているものを取った呼び出し */
  call?: ToolCall
  /** 画面の中で別のチケット・ページを開けるか */
  canCallTool: boolean
  open: (call: ToolCall) => void
  /** ホストに頼んでリンクを開き、開けたかを返す。頼めないホストでは undefined */
  openLink?: (url: string) => Promise<boolean>
  /** 利用者の発言としてチャットに渡す。渡せないホストでは undefined */
  sendMessage?: (message: string) => Promise<SendResult>
  /** ホストに頼んで開くリンク。頼めないホストや、開けなかったときは、文字の後に選んでコピーできる URL を出す */
  link: (href: string, label: string, className?: string) => HTMLElement
  /** `link` と同じだが、頼めないときは URL だけを出す(文字がリンク先を表さない「開く」など) */
  urlLink: (href: string, label: string, className?: string) => HTMLElement
  /** 別のチケット・ページを画面の中で開くボタン。ツールを呼べないホストでは、Devuntu を開く `link` にする */
  callLink: (call: ToolCall, label: string, title?: string) => HTMLElement
  /** 本文の画像。画面に入ったら `get_view_image` で読む */
  image: (src: string, alt: string, template?: ImageTemplate) => HTMLElement
}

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
  let hostContext: McpUiHostContext = {}
  let switchingTimer: ReturnType<typeof setTimeout> | undefined

  const currentLang = () => langOf(hostContext.locale ?? navigator.language)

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

  const contextOf = (state: ViewState<T>): ViewContext => {
    const lang = currentLang()
    const text = (key: TextKey) => textOf(lang, key)

    const openLink = app.getHostCapabilities()?.openLinks
      ? // ホストは、開くのを断ったときも例外にせず isError で返すことがある
        (url: string) =>
          app.openLink({ url }).then(
            ({ isError }) => !isError,
            () => false,
          )
      : undefined

    const sendMessage = app.getHostCapabilities()?.message?.text
      ? (message: string) =>
          sendResultOf(
            app.sendMessage({ role: 'user', content: [{ type: 'text', text: message }] }),
            (error) => error instanceof ProtocolError,
          )
      : undefined

    const linkOr =
      (plain: (url: string, label: string) => HTMLElement): ViewContext['link'] =>
      (href, label, className) => {
        const url = toHttpUrl(href, origin)
        if (!url) {
          return el('span', { class: className }, label)
        }
        if (!openLink) {
          return plain(url, label)
        }
        const open = async () => {
          if (!(await openLink(url))) {
            element.replaceWith(plain(url, label))
          }
        }
        const element = button({ class: className ?? 'link', title: url }, () => void open(), label)
        return element
      }
    const plainUrl = (url: string) => el('span', { class: 'url' }, url)
    const link = linkOr((url, label) => (label === url ? plainUrl(url) : el('span', {}, label, ' ', plainUrl(url))))
    const open = (call: ToolCall) => void session.open(call)

    return {
      lang,
      timeZone: hostContext.timeZone,
      theme: hostContext.theme,
      origin,
      text,
      call: state.call,
      canCallTool: canCallTool(),
      open,
      openLink,
      sendMessage,
      link,
      urlLink: linkOr(plainUrl),
      callLink: (call, label, title) =>
        canCallTool()
          ? button({ class: 'link', title }, () => open(call), label)
          : link(urlOfCall(origin, call), label),
      image: (src, alt, template) =>
        createImage({
          src,
          alt,
          template,
          origin,
          target: targetOf(state),
          store: canCallTool() ? images : undefined,
          text,
          link,
        }),
    }
  }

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
    const mode = nextDisplayMode(hostContext)
    if (mode) {
      void modeRequests.send(mode)
    }
  })

  const updateModeButton = () => {
    const mode = nextDisplayMode(hostContext)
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
    hostContext = { ...hostContext, ...context }
    if (context.theme) {
      applyDocumentTheme(context.theme)
    }
    if (context.styles?.variables) {
      applyHostStyleVariables(context.styles.variables)
    }
    if (context.styles?.css?.fonts) {
      applyHostFonts(context.styles.css.fonts)
    }
    const isFullscreen = hostContext.displayMode === 'fullscreen'
    const { dataset } = document.documentElement
    const displayMode = hostContext.displayMode ?? 'inline'
    if (dataset.displayMode && dataset.displayMode !== displayMode) {
      dataset.switching = ''
      clearTimeout(switchingTimer)
      switchingTimer = setTimeout(() => delete dataset.switching, SWITCHING_MS)
    }
    dataset.displayMode = displayMode
    // インラインでも値を渡すホスト(Claude)があるが、そこではホストの枠の中に収まっている
    const insets = isFullscreen ? hostContext.safeAreaInsets : undefined
    document.body.style.padding = insets
      ? [insets.top, insets.right, insets.bottom, insets.left].map((inset) => `${inset}px`).join(' ')
      : ''
    // 全画面では画面の高さいっぱいに広げる(`style.css`)。切り替えたときに大きさを送り直さないホストでは、インラインの上限が残っている
    const size = isFullscreen ? undefined : hostContext.containerDimensions
    const maxHeight = size && ('height' in size ? size.height : size.maxHeight)
    root.style.maxHeight = maxHeight ? `${maxHeight}px` : ''
    root.style.setProperty('--view-max-height', maxHeight ? `${maxHeight}px` : null)
    updateModeButton()
  }

  app.addEventListener('toolinput', (input) => session.receiveInput(input.arguments ?? {}))
  app.addEventListener('toolresult', (result) => void session.receiveResult(result))
  app.addEventListener('toolcancelled', () => session.receiveCancel())
  app.addEventListener('hostcontextchanged', (context) => {
    const { locale, timeZone, theme } = hostContext
    if (context.displayMode !== undefined) {
      modeRequests.invalidate()
    }
    applyContext(context)
    // 大きさだけの変化で描き直すと、画面の高さの通知とホストの応答が繰り返されうる。
    // 表示モードの変化は `applyContext` が反映する。要素を作り直さないので、開閉やフォーカスも変わらない
    if (hostContext.locale !== locale || hostContext.timeZone !== timeZone || hostContext.theme !== theme) {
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
