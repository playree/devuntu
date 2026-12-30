/**
 * MCP Events 拡張(mcp-events.ts)の単体テスト
 *
 * 読み出し(ticket-event-feed.ts)は差し替え、引数の検証・エラーの対応・poll の結果の形・push の流れ
 * (active → event → heartbeat、権限を失ったときの terminated、本数の上限)を確かめる。
 */

import { errInvalidOperation } from '@/lib/error'
import { resolveBoardId } from '@/lib/mcp/mcp-board'
import { type McpEventsOptions, ticketEventsExtension } from '@/lib/mcp/mcp-events'
import { resolveTicketId } from '@/lib/mcp/mcp-ticket'
import {
  assertTicketEventScope,
  currentTicketEventCursor,
  readTicketEventFeed,
  TicketEventAccessError,
  type TicketEventPage,
} from '@/lib/ticket-event/ticket-event-feed'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { agentAuth, oauthAuth, patAuth } from '../../helpers/resource-auth'

vi.mock('@/lib/ticket-event/ticket-event-feed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ticket-event/ticket-event-feed')>()),
  assertTicketEventScope: vi.fn(),
  currentTicketEventCursor: vi.fn(),
  readTicketEventFeed: vi.fn(),
}))
vi.mock('@/lib/ticket-event/ticket-event-signal', () => ({
  waitForTicketEvents: vi.fn((ms: number) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5)))),
}))
vi.mock('@/lib/mcp/mcp-board', () => ({ resolveBoardId: vi.fn(async (id: string) => `id-${id}`) }))
vi.mock('@/lib/mcp/mcp-ticket', () => ({ resolveTicketId: vi.fn(async (_auth, id: string) => `id-${id}`) }))

const auth = oauthAuth()
const any = z.any()
const clients: Client[] = []

/** 2026-07-28 の HTTP の入口(`createMcpHandler`)で繋ぐ。サーバーはリクエストごとに作り直される */
const connect = async (options?: McpEventsOptions, connection = auth) => {
  const handler = createMcpHandler(
    () =>
      new McpServer(
        { name: 'test', version: '1.0.0' },
        { extensions: options ? [ticketEventsExtension(connection, options)] : [] },
      ),
    { legacy: 'reject' },
  )
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: (url, init) => handler.fetch(new Request(url, init)),
  })
  const client = new Client(
    { name: 'test-client', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )
  await client.connect(transport)
  clients.push(client)
  return client
}

const item = (id: string, cursor: string) => ({
  id,
  timestamp: new Date('2026-12-01T00:00:00Z'),
  cursor,
  data: { kind: 'commented' as const, ticketId: 'ABC-1', boardKey: 'ABC', actor: null },
})
/** 読み出し側が作る形のカーソル(中身は ticket-event-feed.ts が決める) */
const cursorOf = (seq: number) =>
  Buffer.from(JSON.stringify({ v: 1, x: '100', s: String(seq), t: 0 })).toString('base64url')

const page = (override: Partial<TicketEventPage> = {}): TicketEventPage => ({
  events: [],
  startCursor: 'c-start',
  cursor: 'c-next',
  truncated: false,
  hasMore: false,
  ...override,
})

const poll = (client: Client, params: Record<string, unknown>) =>
  client.request({ method: 'events/poll', params: { name: 'ticket.activity', cursor: null, ...params } }, any)

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (e: { code: number; message: string }) => ({ code: e.code, message: e.message }),
  )

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(readTicketEventFeed).mockResolvedValue(page())
  vi.mocked(assertTicketEventScope).mockResolvedValue()
  vi.mocked(currentTicketEventCursor).mockResolvedValue('c-now')
})

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
})

describe('events/list', () => {
  it('ticket.activity を poll / push で出し、拡張を名乗る', async () => {
    const client = await connect({})

    expect(client.getServerCapabilities()?.extensions).toEqual({ 'io.modelcontextprotocol/events': {} })
    const result = await client.request({ method: 'events/list', params: {} }, any)
    expect(result.events).toEqual([
      expect.objectContaining({
        name: 'ticket.activity',
        delivery: ['poll', 'push'],
        inputSchema: expect.objectContaining({ type: 'object' }),
        payloadSchema: expect.objectContaining({ type: 'object' }),
      }),
    ])
  })

  it('拡張を載せていない接続(2025 系)では events/* を受けない', async () => {
    const client = await connect()

    // メソッドが無いことは HTTP の段階で返る(SDK が 501 にする)
    await expect(client.request({ method: 'events/list', params: {} }, any)).rejects.toThrow()
  })
})

describe('events/poll', () => {
  it('ボード・チケットを ID に解き、絞り込みと件数の上限を渡す(範囲の確認は読み出しの 1 回だけ)', async () => {
    const client = await connect({})
    vi.mocked(readTicketEventFeed).mockResolvedValue(
      page({ events: [item('e1', 'c1')], cursor: 'c1', hasMore: true, truncated: true }),
    )

    const result = await poll(client, {
      arguments: { boardId: 'ABC', ticketId: 'ABC-1', kinds: ['commented'], mentionsMe: true },
      cursor: cursorOf(1),
      maxAgeMs: 60_000,
      maxEvents: 500,
    })

    expect(resolveBoardId).toHaveBeenCalledWith('ABC')
    expect(resolveTicketId).toHaveBeenCalledWith(auth, 'ABC-1')
    const scope = { boardId: 'id-ABC', ticketId: 'id-ABC-1' }
    expect(assertTicketEventScope).not.toHaveBeenCalled()
    expect(readTicketEventFeed).toHaveBeenCalledWith({
      actor: auth.user,
      scope,
      filter: { kinds: ['commented'], mentionsMe: true, assignedToMe: undefined, includeOwn: undefined },
      cursor: cursorOf(1),
      maxAgeMs: 60_000,
      // 上限に丸める
      limit: 100,
    })
    // resultType はクライアントの SDK が取り除く
    expect(result).toMatchObject({
      events: [
        {
          eventId: 'e1',
          name: 'ticket.activity',
          timestamp: '2026-12-01T00:00:00.000Z',
          data: { kind: 'commented', ticketId: 'ABC-1', boardKey: 'ABC', actor: null },
        },
      ],
      cursor: 'c1',
      truncated: true,
      hasMore: true,
      nextPollMs: 15_000,
    })
  })

  it('件数を指定しなければ 50 件', async () => {
    const client = await connect({})
    await poll(client, {})
    expect(vi.mocked(readTicketEventFeed).mock.calls[0][0]).toMatchObject({ limit: 50, cursor: null })
  })

  it('知らないイベント名は NotFound', async () => {
    const client = await connect({})
    expect(await errorOf(poll(client, { name: 'ticket.unknown' }))).toMatchObject({ code: -32023 })
  })

  it.each([
    ['知らない種類', { kinds: ['deleted'] }],
    ['知らない引数', { foo: 1 }],
  ])('引数の誤り(%s)は InvalidParams', async (_label, args) => {
    const client = await connect({})
    expect(await errorOf(poll(client, { arguments: args }))).toMatchObject({ code: -32602 })
    expect(readTicketEventFeed).not.toHaveBeenCalled()
  })

  it('壊れたカーソルは InvalidParams', async () => {
    const client = await connect({})
    expect(await errorOf(poll(client, { cursor: 'broken' }))).toMatchObject({ code: -32602 })
  })

  it('存在しないボードも、アクセスできないものと区別せず Forbidden', async () => {
    const client = await connect({})
    vi.mocked(resolveBoardId).mockRejectedValueOnce(errInvalidOperation())
    expect(await errorOf(poll(client, { arguments: { boardId: 'NONE' } }))).toMatchObject({ code: -32024 })
  })

  it('アクセスできない(読む時点で権限を失っている)範囲は Forbidden', async () => {
    const client = await connect({})
    vi.mocked(readTicketEventFeed).mockRejectedValueOnce(new TicketEventAccessError())
    expect(await errorOf(poll(client, { arguments: { boardId: 'ABC' } }))).toMatchObject({ code: -32024 })
  })
})

describe('events/stream', () => {
  const timing = { pollMs: 5, heartbeatMinMs: 20, lifetimeMs: 150 }

  const collect = (client: Client) => {
    const received: [string, Record<string, unknown>][] = []
    for (const kind of ['active', 'event', 'heartbeat', 'terminated']) {
      client.setNotificationHandler(`notifications/events/${kind}`, { params: any }, (params) => {
        received.push([kind, params])
      })
    }
    return received
  }

  const stream = (client: Client, params: Record<string, unknown> = {}) =>
    client.request(
      {
        method: 'events/stream',
        params: { name: 'ticket.activity', arguments: {}, cursor: null, heartbeatMs: 20, ...params },
      },
      any,
      { timeout: 5_000 },
    )

  it('active の後にイベントと heartbeat を送り、寿命が来たら閉じる。すべてに購読の ID を付ける', async () => {
    const client = await connect({ timing })
    const received = collect(client)
    vi.mocked(readTicketEventFeed)
      .mockResolvedValueOnce(page({ events: [item('e1', 'c1')], startCursor: 'c-now', cursor: 'c1' }))
      .mockResolvedValue(page({ cursor: 'c1' }))

    const result = await stream(client)

    // 閉じたことを表す最後の結果(中身は購読の ID だけ)
    expect(result).toHaveProperty('_meta')
    const kinds = received.map(([kind]) => kind)
    expect(kinds.slice(0, 2)).toEqual(['active', 'event'])
    expect(kinds).toContain('heartbeat')
    // カーソルを渡さなければ今の位置から始める
    expect(received[0][1]).toMatchObject({ cursor: 'c-now', truncated: false, heartbeatMs: 20 })
    expect(received[1][1]).toMatchObject({ eventId: 'e1', name: 'ticket.activity', cursor: 'c1' })
    expect(received.find(([kind]) => kind === 'heartbeat')?.[1]).toMatchObject({ cursor: 'c1' })
    const ids = new Set(
      received.map(
        ([, params]) => (params._meta as Record<string, unknown>)?.['io.modelcontextprotocol/subscriptionId'],
      ),
    )
    expect(ids.size).toBe(1)
    expect([...ids][0]).not.toBeUndefined()
  })

  it('開始カーソルが null のときは maxAgeMs を適用しない', async () => {
    const client = await connect({ timing })

    await stream(client, { maxAgeMs: 1 })

    expect(readTicketEventFeed).toHaveBeenCalledWith(expect.objectContaining({ cursor: 'c-now', maxAgeMs: undefined }))
  })

  it.each([true, false])('truncated の active は配信前の位置を示す(開始時=%s)', async (first) => {
    const client = await connect({ timing })
    const received = collect(client)
    if (!first) {
      vi.mocked(readTicketEventFeed).mockResolvedValueOnce(page({ hasMore: true }))
    }
    vi.mocked(readTicketEventFeed).mockResolvedValueOnce(
      page({ truncated: true, startCursor: 'c-replay-start', events: [item('gap-event', 'c1')], cursor: 'c2' }),
    )

    await stream(client, { cursor: cursorOf(0) })

    const gap = received.findIndex(([kind, params]) => kind === 'active' && params.truncated === true)
    expect(gap).toBe(first ? 0 : 1)
    expect(received.slice(gap, gap + 2)).toEqual([
      ['active', expect.objectContaining({ cursor: 'c-replay-start' })],
      ['event', expect.objectContaining({ eventId: 'gap-event', cursor: 'c1' })],
    ])
  })

  it('heartbeat の間隔は範囲に丸めて返す', async () => {
    const client = await connect({ timing })
    const received = collect(client)

    await stream(client, { heartbeatMs: 1 })

    expect(received[0][1]).toMatchObject({ heartbeatMs: 20 })
  })

  it('開始時に範囲を確かめ、アクセスできなければ配信を始めず Forbidden を返す', async () => {
    const client = await connect({ timing })
    const received = collect(client)
    vi.mocked(assertTicketEventScope).mockRejectedValueOnce(new TicketEventAccessError())

    expect(await errorOf(stream(client, { arguments: { boardId: 'ABC' } }))).toMatchObject({ code: -32024 })
    expect(assertTicketEventScope).toHaveBeenCalledWith(auth.user, { boardId: 'id-ABC', ticketId: undefined })
    expect(readTicketEventFeed).not.toHaveBeenCalled()
    expect(received).toEqual([])
  })

  it('開始時の範囲の確認そのものが失敗したら、Forbidden にせずエラーのまま返す', async () => {
    const client = await connect({ timing })
    vi.mocked(assertTicketEventScope).mockRejectedValueOnce(new Error('db down'))

    expect(await errorOf(stream(client))).toMatchObject({ code: -32603 })
    expect(readTicketEventFeed).not.toHaveBeenCalled()
  })

  it('読む時点で権限を失っていれば terminated(Forbidden)で終える', async () => {
    const client = await connect({ timing })
    const received = collect(client)
    vi.mocked(readTicketEventFeed)
      .mockResolvedValueOnce(page({ cursor: 'c1' }))
      .mockRejectedValue(new TicketEventAccessError())

    await stream(client)

    expect(received.at(-1)).toEqual([
      'terminated',
      expect.objectContaining({ error: expect.objectContaining({ code: -32024 }) }),
    ])
  })

  it.each([patAuth(), agentAuth()])('$kind が配信途中で失効したら次のイベントを送らない', async (connection) => {
    const reverify = vi.fn(async () => false).mockResolvedValueOnce(true)
    const client = await connect({ timing, reverify }, connection)
    const received = collect(client)
    vi.mocked(readTicketEventFeed).mockResolvedValueOnce(
      page({ events: [item('e1', 'c1'), item('e2', 'c2')], cursor: 'c2' }),
    )

    await stream(client, { heartbeatMs: 60_000 })

    expect(received.map(([kind]) => kind)).toEqual(['active', 'event', 'terminated'])
    expect(received[1][1]).toMatchObject({ cursor: 'c1' })
  })

  it('トークンが無効になっていれば heartbeat の代わりに terminated で終える', async () => {
    const reverify = vi.fn(async () => false)
    const client = await connect({ timing, reverify })
    const received = collect(client)

    await stream(client)

    expect(reverify).toHaveBeenCalled()
    expect(received.map(([kind]) => kind)).toEqual(['active', 'terminated'])
  })

  it('配信待ちのページが連続していても、heartbeat の間隔でトークンを再検証する', async () => {
    const reverify = vi.fn(async () => true)
    const client = await connect({ timing, reverify })
    const received = collect(client)
    vi.mocked(readTicketEventFeed).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      return page({ events: [item('e', 'c')], cursor: 'c', hasMore: true })
    })

    await stream(client)

    expect(reverify.mock.calls.length).toBeGreaterThan(1)
    expect(received.map(([kind]) => kind)).toContain('event')
    expect(received.map(([kind]) => kind)).not.toContain('heartbeat')
  })

  it('1 ユーザーが同時に開けるのは 10 本まで(超えたら ResourceExhausted)', async () => {
    const client = await connect({ timing: { ...timing, lifetimeMs: 500 } })
    const open = Array.from({ length: 10 }, () => stream(client))
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(await errorOf(stream(client))).toMatchObject({ code: -32025 })
    await Promise.all(open)
    // 閉じた分は数え直す
    await expect(stream(client)).resolves.toHaveProperty('_meta')
  })
})
