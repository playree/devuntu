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

/** 今の表示を残したまま上部に出す、画面からの呼び出しの失敗 */
export type Notice = { kind: 'rejected' } | { kind: 'failed'; message: string }

export type ViewState<T> = {
  body: ViewBody<T>
  /** 今出しているもの(まだ無ければ、AI が呼んだもの)を取る呼び出し。再読み込みと、開く URL を作るのに使う */
  call?: ToolCall
  /** 画面からの呼び出しの結果を待っている */
  busy: boolean
  notice?: Notice
}

export type SessionOptions<T> = {
  accepts: (json: unknown) => json is T
  /** 引数から、AI が呼んだツールの名前を決める。ホストはツールの名前を渡さないことがある */
  toolOf: (args: Record<string, unknown>) => string
  canCallTool: () => boolean
  callTool: (call: ToolCall) => Promise<ToolResult>
  /** `callTool` の例外を、画面に出す内容にする */
  toNotice: (error: unknown) => Notice
  onChange: (state: ViewState<T>) => void
}

export const createSession = <T>({ accepts, toolOf, canCallTool, callTool, toNotice, onChange }: SessionOptions<T>) => {
  let state: ViewState<T> = { body: { kind: 'loading' }, busy: false }
  /** 最後に頼んだものだけを描くための番号。待っている間に別のことが起きたら、届いた結果を捨てる */
  let latest = 0

  const set = (next: ViewState<T>) => {
    state = next
    onChange(state)
  }

  const bodyOf = (result: ToolResult): ViewBody<T> => {
    if (result.isError) {
      return { kind: 'error', message: errorTextOf(result) }
    }
    const data = readResult(result, accepts)
    return data === undefined ? { kind: 'unreadable' } : { kind: 'ready', data }
  }

  const open = async (call: ToolCall): Promise<void> => {
    if (!canCallTool()) {
      return
    }
    const id = ++latest
    set({ ...state, busy: true, notice: undefined })
    try {
      const body = bodyOf(await callTool(call))
      if (id !== latest) {
        return
      }
      // 開いているものがあるときのエラーは、表示を残して知らせる
      set(
        body.kind === 'error' && state.body.kind === 'ready'
          ? { ...state, busy: false, notice: { kind: 'failed', message: body.message } }
          : { body, call, busy: false },
      )
    } catch (error) {
      if (id === latest) {
        set({ ...state, busy: false, notice: toNotice(error) })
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
      let body = bodyOf(result)
      if (body.kind === 'unreadable' && state.call && canCallTool()) {
        set({ ...state, body: { kind: 'loading' }, busy: false, notice: undefined })
        try {
          body = bodyOf(await callTool(state.call))
        } catch {
          // 呼び直せなくても、最初の結果が読めなかったことを示せばよい
        }
        if (id !== latest) {
          return
        }
      }
      set({ ...state, body, busy: false, notice: undefined })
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

    async reload(): Promise<void> {
      if (state.call) {
        await open(state.call)
      }
    },
  }
}
