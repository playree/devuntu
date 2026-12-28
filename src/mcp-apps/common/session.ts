/** 画面が今どの状態で、何を描くかの管理(DOM と SDK に依存しない) */

import { errorTextOf, readResult, type ToolResult } from './tool-result'

export type ToolCall = { name: string; arguments: Record<string, unknown> }

export type ViewBody<T> =
  | { kind: 'loading' }
  | { kind: 'ready'; data: T }
  /** ツールがエラーを返した */
  | { kind: 'error'; message: string }
  /** 結果を JSON として読めなかった(長すぎてホストが別の形に変えた場合など) */
  | { kind: 'unreadable' }
  | { kind: 'cancelled' }
  /** ホストとの初期化が終わらなかった */
  | { kind: 'init_failed' }

/** 画面からの呼び出しの失敗。今の表示を残したまま上部に出す */
export type Failure = { kind: 'unreadable' } | { kind: 'rejected' } | { kind: 'failed'; message: string }

/** `call` は失敗した呼び出し。今出しているものとは別のものを開こうとしていることがある。`reload` は再読み込みの失敗か */
export type Notice = Failure & { call: ToolCall; reload: boolean }

export type ViewState<T> = {
  body: ViewBody<T>
  /** 今出しているもの(まだ無ければ、AI が呼んだもの)を取る呼び出し。再読み込みと、開く URL を作るのに使う */
  call?: ToolCall
  /** 画面からの呼び出しの結果を待っている */
  busy: boolean
  notice?: Notice
  contextFailed?: boolean
  /** 今出しているものを開く前の一覧。呼び直さずに戻るために持っておく */
  back?: { data: T; call?: ToolCall }
}

export type SessionOptions<T> = {
  accepts: (json: unknown) => json is T
  /** ここから開いたものから、戻れるようにするか */
  isList: (data: T) => boolean
  /** 引数から、AI が呼んだツールの名前を決める。ホストはツールの名前を渡さないことがある */
  toolOf: (args: Record<string, unknown>) => string
  canCallTool: () => boolean
  callTool: (call: ToolCall) => Promise<ToolResult>
  /** `callTool` の例外を、画面に出す内容にする */
  toFailure: (error: unknown) => Failure
  onChange: (state: ViewState<T>) => void
  /** 表示対象の ID。一覧では空文字 */
  targetOf: (data: T) => string
  /** 利用者の操作で別のものに移り、表示できた。最初の表示と再読み込みでは呼ばない */
  onNavigate: (data: T) => Promise<void>
}

export const createSession = <T>({
  accepts,
  isList,
  toolOf,
  canCallTool,
  callTool,
  toFailure,
  onChange,
  onNavigate,
  targetOf,
}: SessionOptions<T>) => {
  let state: ViewState<T> = { body: { kind: 'loading' }, busy: false }
  /** 最後に頼んだものだけを描くための番号。待っている間に別のことが起きたら、届いた結果を捨てる */
  let latest = 0

  const set = (next: ViewState<T>) => {
    state = next
    onChange(state)
  }

  // 再読み込みや移動の失敗では表示対象が変わらないので、取得の番号とは別に管理する
  let navigation = 0
  const notify = (data: T) => {
    const id = ++navigation
    onNavigate(data).catch(() => {
      if (id === navigation) {
        set({ ...state, contextFailed: true })
      }
    })
  }

  const bodyOf = (result: ToolResult): ViewBody<T> => {
    if (result.isError) {
      return { kind: 'error', message: errorTextOf(result) }
    }
    const data = readResult(result, accepts)
    return data === undefined ? { kind: 'unreadable' } : { kind: 'ready', data }
  }

  const open = async (call: ToolCall, reload = false): Promise<void> => {
    if (!canCallTool()) {
      return
    }
    const id = ++latest
    const previous = state.body
    set({ ...state, busy: true, notice: undefined })
    try {
      const body = bodyOf(await callTool(call))
      if (id !== latest) {
        return
      }
      // 開いているものがあるときのエラーは、表示を残して知らせる
      if (state.body.kind === 'ready' && (body.kind === 'error' || body.kind === 'unreadable')) {
        const notice: Notice =
          body.kind === 'error'
            ? { kind: 'failed', message: body.message, call, reload }
            : { kind: 'unreadable', call, reload }
        set({ ...state, busy: false, notice })
        return
      }
      const back =
        state.body.kind === 'ready' && isList(state.body.data)
          ? { data: state.body.data, call: state.call }
          : state.back
      const moved =
        !reload && previous.kind === 'ready' && body.kind === 'ready' && targetOf(previous.data) !== targetOf(body.data)
      set({
        body,
        call,
        busy: false,
        back: body.kind === 'ready' && isList(body.data) ? undefined : back,
        ...(!moved && state.contextFailed && { contextFailed: true }),
      })
      if (moved) {
        notify(body.data)
      }
    } catch (error) {
      if (id === latest) {
        set({ ...state, busy: false, notice: { ...toFailure(error), call, reload } })
      }
    }
  }

  return {
    get state() {
      return state
    },

    /** ホストから届いた、AI が呼んだツールの引数 */
    receiveInput(args: Record<string, unknown>) {
      set({ ...state, call: { name: toolOf(args), arguments: args } })
    },

    /** ホストから届いた、AI が呼んだツールの結果。読めなければ、同じ引数で 1 回だけ呼び直す */
    async receiveResult(result: ToolResult): Promise<void> {
      const id = ++latest
      navigation++
      let body = bodyOf(result)
      if (body.kind === 'unreadable' && state.call && canCallTool()) {
        set({ ...state, body: { kind: 'loading' }, busy: false, notice: undefined, back: undefined })
        try {
          body = bodyOf(await callTool(state.call))
        } catch {
          // 呼び直せなくても、最初の結果が読めなかったことを示せばよい
        }
        if (id !== latest) {
          return
        }
      }
      set({ ...state, body, busy: false, notice: undefined, back: undefined, contextFailed: undefined })
    },

    receiveCancel() {
      if (state.body.kind === 'loading') {
        latest++
        set({ ...state, body: { kind: 'cancelled' }, busy: false })
      }
    },

    failInitialize() {
      latest++
      set({ ...state, body: { kind: 'init_failed' }, busy: false })
    },

    open,

    /** 開く前の一覧に戻る。待っている結果は捨てる */
    back() {
      if (state.back) {
        latest++
        const { data, call } = state.back
        set({ body: { kind: 'ready', data }, call, busy: false })
        notify(data)
      }
    },

    async reload(): Promise<void> {
      if (state.call) {
        await open(state.call, true)
      }
    },

    /** 失敗した呼び出しをやり直す */
    async retry(): Promise<void> {
      if (state.notice) {
        await open(state.notice.call, state.notice.reload)
      }
    },
  }
}
