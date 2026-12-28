import { createSession, type SessionOptions, type ToolCall } from '@/mcp-apps/common/session'
import type { ToolResult } from '@/mcp-apps/common/tool-result'
import { describe, expect, it, vi } from 'vitest'

type Item = { id: string }
type View = Item | Item[]

const ok = (id: string): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify({ id }) }] })
const unreadable: ToolResult = { content: [{ type: 'text', text: 'saved to a file' }] }
const failed: ToolResult = { isError: true, content: [{ type: 'text', text: 'Not found' }] }

const setup = (options: Partial<SessionOptions<View>> = {}) => {
  const callTool = vi.fn<(call: ToolCall) => Promise<ToolResult>>()
  const onNavigate = vi.fn<(data: View) => Promise<void>>().mockResolvedValue(undefined)
  const session = createSession<View>({
    accepts: (json): json is View => Array.isArray(json) || typeof (json as Item | null)?.id === 'string',
    isList: Array.isArray,
    targetOf: (data) => (Array.isArray(data) ? '' : data.id),
    toolOf: () => 'get_item',
    canCallTool: () => true,
    callTool,
    toFailure: () => ({ kind: 'rejected' }),
    onChange: () => {},
    onNavigate,
    ...options,
  })
  return { session, callTool, onNavigate }
}

const callOf = (id: string): ToolCall => ({ name: 'get_item', arguments: { id } })

describe('最初の結果', () => {
  it('読めれば、呼び直さずに描く', async () => {
    const { session, callTool } = setup()
    expect(session.state.body.kind).toBe('loading')
    session.receiveInput({ id: 'a' })
    await session.receiveResult(ok('a'))
    expect(session.state.body).toEqual({ kind: 'ready', data: { id: 'a' } })
    expect(callTool).not.toHaveBeenCalled()
  })

  it('読めなければ、同じ引数で 1 回だけ呼び直す', async () => {
    const { session, callTool } = setup()
    callTool.mockResolvedValue(ok('a'))
    session.receiveInput({ id: 'a', section: 's' })
    const receiving = session.receiveResult(unreadable)
    expect(session.state.body.kind).toBe('loading')
    await receiving
    expect(session.state.body).toEqual({ kind: 'ready', data: { id: 'a' } })
    expect(callTool.mock.calls).toEqual([[{ name: 'get_item', arguments: { id: 'a', section: 's' } }]])
  })

  it.each([
    ['読めない', () => Promise.resolve(unreadable)],
    ['失敗した', () => Promise.reject(new Error('timeout'))],
  ])('呼び直しても%sら、もう呼ばずに読めなかったことを示す', async (_, result) => {
    const { session, callTool } = setup()
    callTool.mockImplementation(result)
    session.receiveInput({ id: 'a' })
    await session.receiveResult(unreadable)
    expect(session.state).toMatchObject({ body: { kind: 'unreadable' }, busy: false })
    expect(callTool).toHaveBeenCalledTimes(1)
  })

  it('ホストがツールを呼べなければ、呼び直さずに読めなかったことを示す', async () => {
    const { session, callTool } = setup({ canCallTool: () => false })
    session.receiveInput({ id: 'a' })
    await session.receiveResult(unreadable)
    expect(session.state.body.kind).toBe('unreadable')
    expect(callTool).not.toHaveBeenCalled()
  })

  it('ツールのエラーは、呼び直さずに文言を示す', async () => {
    const { session, callTool } = setup()
    session.receiveInput({ id: 'a' })
    await session.receiveResult(failed)
    expect(session.state.body).toEqual({ kind: 'error', message: 'Not found' })
    expect(callTool).not.toHaveBeenCalled()
  })
})

describe('結果が来ないとき', () => {
  it('キャンセルされたら読み込みを終え、再読み込みできる', async () => {
    const { session, callTool } = setup()
    callTool.mockResolvedValue(ok('a'))
    session.receiveInput({ id: 'a' })
    session.receiveCancel()
    expect(session.state.body.kind).toBe('cancelled')

    await session.reload()
    expect(session.state).toMatchObject({ body: { kind: 'ready' }, busy: false })
  })

  it('呼び直しの間にキャンセルされたら、後から届いた結果を描かない', async () => {
    const { session, callTool } = setup()
    callTool.mockResolvedValue(ok('a'))
    session.receiveInput({ id: 'a' })
    const receiving = session.receiveResult(unreadable)
    session.receiveCancel()
    await receiving
    expect(session.state.body.kind).toBe('cancelled')
  })

  it('描いた後のキャンセルの通知では表示を変えない', async () => {
    const { session } = setup()
    await session.receiveResult(ok('a'))
    session.receiveCancel()
    expect(session.state.body.kind).toBe('ready')
  })

  it('初期化が終わらなければ読み込みを終える', () => {
    const { session } = setup()
    session.failInitialize()
    expect(session.state).toMatchObject({ body: { kind: 'init_failed' }, busy: false })
  })
})

describe('画面からの呼び出し', () => {
  const opened = async () => {
    const context = setup()
    context.session.receiveInput({ id: 'a' })
    await context.session.receiveResult(ok('a'))
    return context
  }

  it('続けて開いたら、届いた順番によらず最後に頼んだものだけを描く', async () => {
    const { session, callTool } = await opened()
    const resolvers: Record<string, (result: ToolResult) => void> = {}
    callTool.mockImplementation(({ arguments: args }) => new Promise((r) => (resolvers[args.id as string] = r)))

    const first = session.open(callOf('b'))
    const second = session.open(callOf('c'))
    expect(session.state).toMatchObject({ body: { data: { id: 'a' } }, busy: true })
    resolvers.c(ok('c'))
    resolvers.b(ok('b'))
    await Promise.all([first, second])
    expect(session.state).toEqual({ body: { kind: 'ready', data: { id: 'c' } }, call: callOf('c'), busy: false })
  })

  it('再読み込みは、今出しているものを同じ引数で呼ぶ', async () => {
    const { session, callTool } = await opened()
    callTool.mockResolvedValue(ok('b'))
    await session.open(callOf('b'))
    await session.reload()
    expect(callTool.mock.calls).toEqual([[callOf('b')], [callOf('b')]])
  })

  it('エラー・拒否のときは、表示を残して知らせる', async () => {
    const { session, callTool } = await opened()
    callTool.mockResolvedValueOnce(failed)
    await session.open(callOf('b'))
    expect(session.state).toEqual({
      body: { kind: 'ready', data: { id: 'a' } },
      call: callOf('a'),
      busy: false,
      notice: { kind: 'failed', message: 'Not found', call: callOf('b'), reload: false },
    })

    callTool.mockRejectedValueOnce(new Error('denied'))
    await session.open(callOf('b'))
    expect(session.state).toMatchObject({ body: { kind: 'ready' }, busy: false, notice: { kind: 'rejected' } })
  })

  it.each(['a', 'b'])('再読み込みや別の対象の結果が読めなければ表示を残し、%s を再試行する', async (id) => {
    const { session, callTool } = await opened()
    callTool.mockResolvedValueOnce(unreadable)
    await (id === 'a' ? session.reload() : session.open(callOf(id)))
    expect(session.state).toEqual({
      body: { kind: 'ready', data: { id: 'a' } },
      call: callOf('a'),
      busy: false,
      notice: { kind: 'unreadable', call: callOf(id), reload: id === 'a' },
    })
    callTool.mockResolvedValueOnce(ok(id))
    await session.retry()
    expect(callTool).toHaveBeenLastCalledWith(callOf(id))
    expect(session.state).toEqual({ body: { kind: 'ready', data: { id } }, call: callOf(id), busy: false })
  })

  it('別のものを開けなかったとき、やり直すとそれを開き、再読み込みすると今出しているものを取り直す', async () => {
    const { session, callTool } = await opened()
    callTool.mockRejectedValueOnce(new Error('timeout'))
    await session.open(callOf('b'))
    callTool.mockResolvedValueOnce(ok('b'))
    await session.retry()
    expect(callTool).toHaveBeenLastCalledWith(callOf('b'))
    expect(session.state).toEqual({ body: { kind: 'ready', data: { id: 'b' } }, call: callOf('b'), busy: false })

    callTool.mockRejectedValueOnce(new Error('timeout'))
    await session.open(callOf('c'))
    callTool.mockResolvedValueOnce(ok('b'))
    await session.reload()
    expect(callTool).toHaveBeenLastCalledWith(callOf('b'))
    expect(session.state.notice).toBeUndefined()
  })
})

describe('一覧へ戻る', () => {
  const list = [{ id: 'a' }, { id: 'b' }]
  const search = { name: 'get_item', arguments: { keyword: 'x', limit: 2 } }
  const listState = { body: { kind: 'ready', data: list }, call: search, busy: false }
  const listed = async () => {
    const context = setup()
    context.session.receiveInput(search.arguments)
    await context.session.receiveResult({ content: [{ type: 'text', text: JSON.stringify(list) }] })
    return context
  }

  it('呼び直さずに戻り、戻った後の再読み込みは最初と同じ引数で呼ぶ', async () => {
    const { session, callTool } = await listed()
    expect(session.state.back).toBeUndefined()
    callTool.mockResolvedValue(ok('a'))
    await session.open(callOf('a'))
    expect(session.state).toMatchObject({ body: { data: { id: 'a' } }, back: { data: list, call: search } })

    session.back()
    expect(session.state).toEqual(listState)
    expect(callTool).toHaveBeenCalledTimes(1)

    callTool.mockResolvedValue({ content: [{ type: 'text', text: '[]' }] })
    await session.reload()
    expect(callTool).toHaveBeenLastCalledWith(search)
    expect(session.state).toEqual({ body: { kind: 'ready', data: [] }, call: search, busy: false })
  })

  it('開いたものからさらに別のものを開いても、再読み込みや失敗の後でも、元の一覧に戻る', async () => {
    const { session, callTool } = await listed()
    callTool.mockImplementation(({ arguments: args }) => Promise.resolve(ok(args.id as string)))
    await session.open(callOf('a'))
    await session.open(callOf('c'))
    await session.reload()
    callTool.mockResolvedValue(failed)
    await session.open(callOf('d'))
    expect(session.state).toMatchObject({ body: { data: { id: 'c' } }, notice: { kind: 'failed' } })
    session.back()
    expect(session.state).toEqual(listState)
  })

  it('別のものを開く途中で戻ったら、後から届いた結果を描かない', async () => {
    const { session, callTool } = await listed()
    callTool.mockResolvedValue(ok('a'))
    await session.open(callOf('a'))
    const opening = session.open(callOf('c'))
    session.back()
    await opening
    expect(session.state).toEqual(listState)
  })

  it('一覧から開けなかったら、一覧を残して知らせる', async () => {
    const { session, callTool } = await listed()
    callTool.mockResolvedValue(failed)
    await session.open(callOf('a'))
    expect(session.state).toEqual({
      ...listState,
      notice: { kind: 'failed', message: 'Not found', call: callOf('a'), reload: false },
    })
  })

  it('AI の新しい結果が届いたら、前の一覧には戻れない', async () => {
    const { session, callTool } = await listed()
    callTool.mockResolvedValue(ok('a'))
    await session.open(callOf('a'))
    await session.receiveResult(ok('z'))
    expect(session.state.back).toBeUndefined()
    session.back()
    expect(session.state.body).toEqual({ kind: 'ready', data: { id: 'z' } })
  })
})

describe('移動の通知', () => {
  const list = [{ id: 'a' }, { id: 'b' }]
  const listed = async () => {
    const context = setup()
    context.callTool.mockImplementation(({ arguments: args }) => Promise.resolve(ok(args.id as string)))
    context.session.receiveInput({ keyword: 'x' })
    await context.session.receiveResult({ content: [{ type: 'text', text: JSON.stringify(list) }] })
    return context
  }

  it('最初の結果では、呼び直した場合や、キャンセルの後に再読み込みした場合も知らせない', async () => {
    const { session, callTool, onNavigate } = setup()
    callTool.mockResolvedValue(ok('a'))
    session.receiveInput({ id: 'a' })
    await session.receiveResult(unreadable)
    expect(session.state.body.kind).toBe('ready')

    const cancelled = setup({ onNavigate })
    cancelled.callTool.mockResolvedValue(ok('a'))
    cancelled.session.receiveInput({ id: 'a' })
    cancelled.session.receiveCancel()
    await cancelled.session.reload()
    expect(cancelled.session.state.body.kind).toBe('ready')
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('別のものを開いたときと、一覧に戻ったときに知らせる', async () => {
    const { session, onNavigate } = await listed()
    await session.open(callOf('a'))
    await session.open(callOf('c'))
    session.back()
    expect(onNavigate.mock.calls).toEqual([[{ id: 'a' }], [{ id: 'c' }], [list]])
  })

  it('再読み込みでは、移った後でも、失敗してやり直しても知らせない', async () => {
    const { session, callTool, onNavigate } = await listed()
    await session.reload()
    await session.open(callOf('a'))
    onNavigate.mockClear()
    await session.reload()
    callTool.mockResolvedValueOnce(failed)
    await session.reload()
    expect(session.state.notice).toBeDefined()
    await session.retry()
    expect(session.state.notice).toBeUndefined()
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('開けなかったときは知らせず、やり直して開けたら知らせる', async () => {
    const { session, callTool, onNavigate } = await listed()
    callTool.mockResolvedValueOnce(failed)
    await session.open(callOf('a'))
    callTool.mockResolvedValueOnce(unreadable)
    await session.retry()
    callTool.mockRejectedValueOnce(new Error('timeout'))
    await session.retry()
    expect(onNavigate).not.toHaveBeenCalled()
    await session.retry()
    expect(onNavigate.mock.calls).toEqual([[{ id: 'a' }]])
  })

  it('別の引数でも表示結果の ID が同じなら通知しない', async () => {
    const { session, callTool, onNavigate } = await listed()
    await session.open(callOf('a'))
    callTool.mockResolvedValueOnce(ok('a'))
    await session.open(callOf('alias'))
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  it('通知失敗の案内は再読み込みで残し、次の移動で消す', async () => {
    const { session, onNavigate } = await listed()
    onNavigate.mockRejectedValueOnce(new Error('timeout'))
    await session.open(callOf('a'))
    expect(session.state.contextFailed).toBe(true)
    await session.reload()
    expect(session.state.contextFailed).toBe(true)
    session.back()
    expect(session.state.contextFailed).toBeFalsy()
  })

  it('前の対象の通知が遅れて失敗しても案内を出さない', async () => {
    const { session, onNavigate } = await listed()
    const pending = Promise.withResolvers<void>()
    onNavigate.mockReturnValueOnce(pending.promise)
    await session.open(callOf('a'))
    await session.open(callOf('b'))
    pending.reject(new Error('timeout'))
    await Promise.resolve()
    expect(session.state.contextFailed).toBeFalsy()
  })

  it('続けて開いたら、最後に頼んだものだけを知らせる', async () => {
    const { session, onNavigate } = await listed()
    await Promise.all([session.open(callOf('a')), session.open(callOf('b'))])
    expect(onNavigate.mock.calls).toEqual([[{ id: 'b' }]])
  })
})
