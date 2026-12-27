import type { SendResult } from '@/mcp-apps/common/ai-message'
import { askOptionsOf, createAsks } from '@/mcp-apps/ticket/ask'
import type { Ticket } from '@/mcp-apps/ticket/data'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ticketOf = (displayId: string, override: Partial<Ticket> = {}): Ticket => ({ displayId, ...override })

describe('出す依頼', () => {
  it.each<[string, Partial<Ticket>, boolean, string[]]>([
    ['対応中', { status: 'doing', canEdit: true }, true, ['backlog', 'todo', 'done']],
    ['完了していれば、対応は頼めない', { status: 'done', canEdit: true }, false, ['backlog', 'todo', 'doing']],
    ['編集できなければ、何も頼めない', { status: 'doing', canEdit: false }, false, []],
    ['canEdit の無い結果でも頼める', { status: 'todo' }, true, ['backlog', 'doing', 'done']],
    ['知らないステータスなら、すべてから選べる', { status: 'paused' }, true, ['backlog', 'todo', 'doing', 'done']],
  ])('%s', (_, override, canAskWork, statuses) => {
    expect(askOptionsOf(ticketOf('ABC-1', override))).toEqual({ canAskWork, statuses })
  })
})

describe('送信の状態', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const setup = (isShown = true) => {
    const onChange = vi.fn(() => isShown)
    const asks = createAsks(onChange)
    let finish: (result: SendResult) => void = () => {}
    const send = vi.fn((message: string) => new Promise<SendResult>((resolve) => message && (finish = resolve)))
    return { asks, onChange, send, finish: (result: SendResult) => finish(result) }
  }

  it.each<SendResult>(['sent', 'refused', 'unknown'])('終わったら結果(%s)と渡した文を示す', async (result) => {
    const { asks, onChange, send, finish } = setup()
    const ticket = ticketOf('ABC-1')
    const sending = asks.send(ticket, 'hello', send)
    expect(asks.stateOf(ticket)).toEqual({ kind: 'sending', message: 'hello' })
    finish(result)
    await sending
    expect(asks.stateOf(ticket)).toEqual({ kind: result, message: 'hello' })
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it('送信中は、描き直しや再読み込みの後でも、別のチケットからでも送らない', async () => {
    const { asks, send, finish } = setup()
    const ticket = ticketOf('ABC-1')
    const sending = asks.send(ticket, 'first', send)
    await asks.send(ticket, 'second', send)
    const reloaded = ticketOf('ABC-1')
    asks.show(reloaded)
    await asks.send(reloaded, 'third', send)
    await asks.send(ticketOf('ABC-2'), 'fourth', send)
    expect(send.mock.calls).toEqual([['first']])

    finish('sent')
    await sending
    void asks.send(ticketOf('ABC-2'), 'fifth', send)
    expect(send).toHaveBeenLastCalledWith('fifth')
  })

  it('案内は、描き直しでは残り、再読み込みや移動で消える', async () => {
    const { asks, send, finish } = setup()
    const ticket = ticketOf('ABC-1')
    const sending = asks.send(ticket, 'hello', send)
    finish('sent')
    await sending
    asks.show(ticket)
    expect(asks.stateOf(ticket)?.kind).toBe('sent')

    for (const next of [ticketOf('ABC-1'), ticketOf('ABC-2')]) {
      asks.show(next)
      expect(asks.stateOf(next)).toBeUndefined()
    }
  })

  it('送信中に再読み込みしたら、結果は新しいカードに出す', async () => {
    const { asks, send, finish } = setup()
    const sending = asks.send(ticketOf('ABC-1'), 'hello', send)
    const reloaded = ticketOf('ABC-1')
    asks.show(ticketOf('ABC-2'))
    asks.show(reloaded)
    finish('refused')
    await sending
    expect(asks.stateOf(reloaded)).toEqual({ kind: 'refused', message: 'hello' })
  })

  it.each<SendResult>(['refused', 'unknown'])(
    '離れている間に終わった結果(%s)は、戻ったときに 1 回だけ出す',
    async (result) => {
      const { asks, send, finish } = setup(false)
      const sending = asks.send(ticketOf('ABC-1'), 'hello', send)
      asks.show(ticketOf('ABC-2'))
      finish(result)
      await sending

      const [other, returned, reloaded] = [ticketOf('ABC-2'), ticketOf('ABC-1'), ticketOf('ABC-1')]
      asks.show(other)
      expect(asks.stateOf(other)).toBeUndefined()
      asks.show(returned)
      expect(asks.stateOf(returned)).toEqual({ kind: result, message: 'hello' })
      asks.show(reloaded)
      expect(asks.stateOf(reloaded)).toBeUndefined()
    },
  )

  it.each<SendResult>(['refused', 'unknown'])('別の依頼を送っても未表示の結果(%s)は残る', async (result) => {
    const { asks, send, finish, onChange } = setup(false)
    const other = ticketOf('ABC-2')
    const first = asks.send(ticketOf('ABC-1'), 'first', send)
    asks.show(other)
    finish(result)
    await first
    onChange.mockReturnValue(true)
    await asks.send(other, 'second', async () => 'sent')
    const returned = ticketOf('ABC-1')
    asks.show(returned)
    expect(asks.stateOf(returned)).toEqual({ kind: result, message: 'first' })
  })

  it('すぐ送り終わっても、同じ依頼を続けて押した分は送らず、間を空けるか別の依頼なら送る', async () => {
    const { asks } = setup()
    const send = vi.fn((): Promise<SendResult> => Promise.resolve('sent'))
    const ticket = ticketOf('ABC-1')
    await asks.send(ticket, 'a', send)
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(500)
      await asks.send(ticket, 'a', send)
    }
    expect(send).toHaveBeenCalledTimes(1)
    await asks.send(ticket, 'b', send)
    expect(send).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1000)
    await asks.send(ticket, 'b', send)
    expect(send).toHaveBeenCalledTimes(3)
  })
})
