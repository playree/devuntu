/** MCP Events の Webhook の配送(mcp-events-webhook-dispatch.ts): 順序・再送・確保・権限の再確認 */

import { recheckAgentToken } from '@/lib/agent/agent-token'
import { isMaintenanceMode } from '@/lib/maintenance/maintenance-mode'
import {
  deliverMcpEventWebhook,
  isMcpEventWebhookBusy,
  runMcpEventWebhookDispatch,
} from '@/lib/mcp/mcp-events-webhook-dispatch'
import { webhookEventId } from '@/lib/mcp/mcp-events-webhook-send'
import { recheckMcpToken } from '@/lib/mcp/mcp-token'
import { findMcpOauthGrantUser } from '@/lib/oauth/oauth-resource'
import { encryptSecret } from '@/lib/secret-crypto'
import { readTicketEventFeed, TicketEventAccessError } from '@/lib/ticket-event/ticket-event-feed'
import type { WebhookSender, WebhookSendRequest } from '@modelcontextprotocol/server/ext/events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentAuth, oauthAuth, patAuth } from '../../helpers/resource-auth'

const store = await vi.hoisted(async () =>
  (await import('../../helpers/event-subscription-store')).eventSubscriptionStore(),
)
vi.mock('@/lib/prisma', () => ({ prisma: { mcpEventSubscription: store.model } }))
vi.mock('@/lib/maintenance/maintenance-mode', () => ({ isMaintenanceMode: vi.fn() }))
vi.mock('@/lib/agent/agent-token', () => ({ recheckAgentToken: vi.fn() }))
vi.mock('@/lib/mcp/mcp-token', () => ({ recheckMcpToken: vi.fn() }))
vi.mock('@/lib/oauth/oauth-resource', () => ({ findMcpOauthGrantUser: vi.fn() }))
vi.mock('@/lib/ticket-event/ticket-event-feed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ticket-event/ticket-event-feed')>()),
  readTicketEventFeed: vi.fn(),
}))

const NOW = new Date('2026-12-30T00:00:00Z')
const SECOND = 1000
const HOUR = 3600 * SECOND
const ID = 'sub_1'

const cursorOf = (seq: number, t = NOW.getTime()) =>
  Buffer.from(JSON.stringify({ v: 1, x: '100', s: String(seq), t })).toString('base64url')
const seqOf = (cursor: string) => Number((JSON.parse(Buffer.from(cursor, 'base64url').toString()) as { s: string }).s)

/** 記録されているイベントの件数。読み出しはカーソルの次の 1 件を返す */
let recorded = 0
let bodies: Record<string, unknown>[] = []
let requests: WebhookSendRequest[] = []
/** 送信の応答。関数なら送信の途中で状態を変えられる */
let respond: () => Awaited<ReturnType<WebhookSender>> = () => ({ status: 200, body: '' })

const send: WebhookSender = async (request) => {
  requests.push(request)
  bodies.push(JSON.parse(request.body) as Record<string, unknown>)
  return respond()
}
const deliver = () => deliverMcpEventWebhook(ID, send)
const row = () => store.rows.get(ID)
const cursorSeq = () => seqOf(row()?.cursor as string)

beforeEach(async () => {
  vi.clearAllMocks()
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  recorded = 0
  bodies = []
  requests = []
  respond = () => ({ status: 200, body: '' })
  vi.mocked(isMaintenanceMode).mockReturnValue(false)
  vi.mocked(findMcpOauthGrantUser).mockResolvedValue(oauthAuth().user)
  vi.mocked(readTicketEventFeed).mockImplementation(async ({ cursor }) => {
    const seq = seqOf(cursor as string)
    const events =
      seq < recorded
        ? [
            {
              id: `event-${seq + 1}`,
              timestamp: NOW,
              cursor: cursorOf(seq + 1),
              data: { kind: 'commented' as const, ticketId: 'ABC-1', boardKey: 'ABC', actor: null },
            },
          ]
        : []
    return {
      events,
      startCursor: cursor as string,
      cursor: events[0]?.cursor ?? cursorOf(seq, Date.now()),
      truncated: false,
      hasMore: seq + 1 < recorded,
    }
  })
  store.rows.clear()
  store.rows.set(ID, {
    id: ID,
    userId: 'u1',
    authKind: 'oauth',
    clientId: 'test-client',
    authorizedAt: NOW,
    scope: { boardId: 'b1' },
    filter: {},
    url: 'https://receiver.example.com/cb',
    secret: await encryptSecret(`whsec_${Buffer.alloc(32, 1).toString('base64')}`),
    previousSecret: null,
    previousSecretExpiresAt: null,
    cursor: cursorOf(0),
    truncated: false,
    attempts: 0,
    nextAttemptAt: NOW,
    leaseUntil: null,
    expiresAt: new Date(NOW.getTime() + 24 * HOUR),
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('配送', () => {
  it('溜まっているイベントを順番に送り、送り終えた位置まで進める', async () => {
    recorded = 3
    await deliver()

    const ids = [1, 2, 3].map((n) => webhookEventId(ID, `event-${n}`))
    expect(bodies.map(({ eventId }) => eventId)).toEqual(ids)
    expect(requests.map(({ headers }) => headers['webhook-id'])).toEqual(ids)
    expect(bodies[0]).toEqual({
      eventId: ids[0],
      name: 'ticket.activity',
      timestamp: NOW.toISOString(),
      data: { kind: 'commented', ticketId: 'ABC-1', boardKey: 'ABC', actor: null },
      cursor: cursorOf(1),
    })
    expect(cursorSeq()).toBe(3)
    expect(row()?.leaseUntil).toBeNull()
  })

  it('失敗したら間隔を空けて同じ ID で送り直し、その間は後のイベントを送らない', async () => {
    recorded = 2
    respond = () => ({ status: 503, body: '' })
    await deliver()
    expect(bodies).toHaveLength(1)
    expect(row()).toMatchObject({ attempts: 1, nextAttemptAt: new Date(NOW.getTime() + 5 * SECOND), leaseUntil: null })

    await deliver()
    expect(bodies).toHaveLength(1)

    vi.setSystemTime(NOW.getTime() + 5 * SECOND)
    respond = () => ({ status: 200, body: '' })
    await deliver()
    expect(bodies.map(({ eventId }) => eventId)).toEqual(
      ['event-1', 'event-1', 'event-2'].map((id) => webhookEventId(ID, id)),
    )
    expect(requests[1].headers['webhook-timestamp']).not.toBe(requests[0].headers['webhook-timestamp'])
    expect(row()).toMatchObject({ attempts: 0 })
  })

  it('再送対象が絞り込みから外れたら次のイベントは初回から数える', async () => {
    recorded = 2
    respond = () => ({ status: 503, body: '' })
    for (let i = 0; i < 4; i++) {
      await deliver()
      vi.setSystemTime(row()?.nextAttemptAt as Date)
    }
    const read = vi.mocked(readTicketEventFeed).getMockImplementation()!
    vi.mocked(readTicketEventFeed).mockImplementationOnce((args) => read({ ...args, cursor: cursorOf(1) }))
    await deliver()

    expect(bodies[4].eventId).toBe(webhookEventId(ID, 'event-2'))
    expect(row()).toMatchObject({ attempts: 1, nextAttemptAt: new Date(Date.now() + 5 * SECOND) })
    expect(cursorSeq()).toBe(0)
  })

  it('読み出し中に別のワーカーが再送待ちにしたら送らない', async () => {
    recorded = 1
    respond = () => ({ status: 503, body: '' })
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const read = vi.mocked(readTicketEventFeed).getMockImplementation()!
    vi.mocked(readTicketEventFeed).mockImplementationOnce(async (args) => {
      entered.resolve()
      await resume.promise
      return read(args)
    })
    const slow = deliver()
    await entered.promise
    await deliver()
    resume.resolve()
    await slow

    expect(bodies).toHaveLength(1)
    expect(row()).toMatchObject({ attempts: 1, nextAttemptAt: new Date(NOW.getTime() + 5 * SECOND) })
  })

  it('5 回失敗したら諦めて次のイベントへ進む', async () => {
    recorded = 1
    respond = () => ({ error: 'timeout' })
    const waits: number[] = []
    for (let i = 0; i < 5; i++) {
      await deliver()
      waits.push(((row()?.nextAttemptAt as Date).getTime() - Date.now()) / SECOND)
      vi.setSystemTime(Math.max(Date.now(), (row()?.nextAttemptAt as Date).getTime()))
    }
    expect(waits.slice(0, 4)).toEqual([5, 30, 120, 300])
    expect(bodies).toHaveLength(5)
    expect(cursorSeq()).toBe(1)
    // 飛ばしたことを残し、次の更新で知らせる
    expect(row()).toMatchObject({ attempts: 0, truncated: true })
  })

  it.each([
    [410, false],
    [413, true],
  ])('%s は送り直さずに次へ進む(取りこぼし=%s)', async (status, truncated) => {
    recorded = 2
    respond = () => ({ status: bodies.length === 1 ? status : 200, body: '' })
    await deliver()
    expect(bodies).toHaveLength(2)
    expect(cursorSeq()).toBe(2)
    expect(row()?.truncated).toBe(truncated)
  })

  it('他のワーカーが確保している間は送らず、確保の期限が切れたら引き継ぐ', async () => {
    recorded = 1
    Object.assign(row() as object, { leaseUntil: new Date(NOW.getTime() + 60 * SECOND) })
    await deliver()
    expect(bodies).toHaveLength(0)

    vi.setSystemTime(NOW.getTime() + 60 * SECOND)
    await deliver()
    expect(bodies).toHaveLength(1)
  })

  it('許可を確かめる間に確保の期限が切れ、別のワーカーが引き継いでいたら送らない', async () => {
    recorded = 1
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    vi.mocked(findMcpOauthGrantUser).mockImplementationOnce(async () => {
      entered.resolve()
      await resume.promise
      return oauthAuth().user
    })
    const slow = deliver()
    await entered.promise
    vi.setSystemTime(NOW.getTime() + 61 * SECOND)
    await deliver()
    expect(bodies).toHaveLength(1)
    resume.resolve()
    await slow

    expect(bodies).toHaveLength(1)
    expect(cursorSeq()).toBe(1)
  })

  it('許可の確認に時間がかかっても、送信の間は確保の期限を十分に残す', async () => {
    recorded = 1
    vi.mocked(findMcpOauthGrantUser).mockImplementationOnce(async () => {
      vi.setSystemTime(NOW.getTime() + 59 * SECOND)
      return oauthAuth().user
    })
    let leaseUntil: unknown
    respond = () => {
      leaseUntil = row()?.leaseUntil
      return { status: 200, body: '' }
    }
    await deliver()
    expect(leaseUntil).toEqual(new Date(NOW.getTime() + 119 * SECOND))
  })

  it('同時に走っても、同じイベントを 1 回だけ送る', async () => {
    recorded = 1
    await Promise.all([deliver(), deliver()])
    expect(bodies).toHaveLength(1)
  })

  it('送信中に購読が作り直されたら、新しい位置を上書きしない', async () => {
    recorded = 5
    respond = () => {
      Object.assign(row() as object, { cursor: cursorOf(4), leaseUntil: null })
      return { status: 200, body: '' }
    }
    await deliver()
    expect(bodies).toHaveLength(1)
    expect(cursorSeq()).toBe(4)
  })

  it('期限が切れた購読・終わった購読・メンテナンス中は送らない', async () => {
    recorded = 1
    vi.mocked(isMaintenanceMode).mockReturnValueOnce(true)
    await deliver()
    vi.setSystemTime(NOW.getTime() + 24 * HOUR)
    await deliver()
    store.rows.clear()
    await deliver()
    expect(bodies).toHaveLength(0)
  })

  it('送るものが無ければ、1 時間に 1 回だけカーソルを進める', async () => {
    vi.setSystemTime(NOW.getTime() + HOUR - 1)
    await deliver()
    expect(row()?.cursor).toBe(cursorOf(0))
    vi.setSystemTime(NOW.getTime() + HOUR)
    await deliver()
    expect(row()?.cursor).toBe(cursorOf(0, NOW.getTime() + HOUR))
  })

  it('時間がかかったら、残りを次の周に回す', async () => {
    recorded = 50
    respond = () => {
      vi.setSystemTime(Date.now() + 5 * SECOND)
      return { status: 200, body: '' }
    }
    await deliver()
    expect(bodies).toHaveLength(4)
    expect(row()?.leaseUntil).toBeNull()
  })

  it('遅い送信先をいくつ持つ利用者がいても、他の利用者へは届く', async () => {
    recorded = 1
    const template = row() as Record<string, unknown>
    store.rows.clear()
    for (let i = 0; i < 12; i++) {
      store.rows.set(`slow-${i}`, { ...template, id: `slow-${i}`, url: 'https://slow.example.com/' })
    }
    store.rows.set('other', { ...template, id: 'other', userId: 'u2' })
    let release = () => {}
    const blocked = new Promise<void>((resolve) => (release = resolve))
    const sent: string[] = []
    await runMcpEventWebhookDispatch(async ({ url, headers }) => {
      sent.push(headers['X-MCP-Subscription-Id'])
      if (url.includes('slow')) {
        await blocked
      }
      return { status: 200, body: '' }
    })

    await vi.waitFor(() => expect(seqOf(store.rows.get('other')?.cursor as string)).toBe(1))
    expect(sent.filter((id) => id.startsWith('slow'))).toHaveLength(2)
    expect(isMcpEventWebhookBusy()).toBe(true)
    release()
    await vi.waitFor(() => expect(isMcpEventWebhookBusy()).toBe(false))
    expect(sent).toHaveLength(13)
  })

  it('入れ替え前の鍵は、期限までだけ署名に使う', async () => {
    recorded = 1
    Object.assign(row() as object, {
      previousSecret: await encryptSecret(`whsec_${Buffer.alloc(32, 2).toString('base64')}`),
      previousSecretExpiresAt: new Date(NOW.getTime() + SECOND),
    })
    await deliver()
    recorded = 2
    vi.setSystemTime(NOW.getTime() + SECOND)
    await deliver()
    expect(requests.map(({ headers }) => headers['webhook-signature'].split(' ').length)).toEqual([2, 1])
  })
})

describe('権限の再確認', () => {
  const terminated = [{ type: 'terminated', error: expect.objectContaining({ code: -32024 }) }]

  it('接続の種類ごとに、購読した接続が有効かを確かめる', async () => {
    recorded = 1
    await deliver()
    expect(findMcpOauthGrantUser).toHaveBeenCalledWith({ clientId: 'test-client', userId: 'u1', grantedBy: NOW })

    recorded = 2
    vi.mocked(recheckMcpToken).mockResolvedValue({ ok: true, auth: patAuth() })
    Object.assign(row() as object, { authKind: 'pat', clientId: 'mcp-token-1' })
    await deliver()
    expect(recheckMcpToken).toHaveBeenCalledWith('mcp-token-1')

    recorded = 3
    vi.mocked(recheckAgentToken).mockResolvedValue({ ok: true, auth: agentAuth() })
    Object.assign(row() as object, { authKind: 'agent', clientId: 'token-1', userId: 'a1' })
    await deliver()
    expect(recheckAgentToken).toHaveBeenCalledWith('token-1', NOW)
    expect(bodies).toHaveLength(3)
  })

  it('途中で許可が取り消されたら、残りのイベントを送らずに購読を終える', async () => {
    recorded = 3
    vi.mocked(findMcpOauthGrantUser).mockResolvedValueOnce(oauthAuth().user).mockResolvedValue(null)
    await deliver()
    expect(bodies).toEqual([expect.objectContaining({ eventId: webhookEventId(ID, 'event-1') }), ...terminated])
    expect(store.rows.size).toBe(0)
  })

  it('トークンの持ち主が違えば送らない', async () => {
    recorded = 1
    vi.mocked(recheckMcpToken).mockResolvedValue({ ok: true, auth: patAuth({ user: { id: 'other' } }) })
    Object.assign(row() as object, { authKind: 'pat' })
    await deliver()
    expect(bodies).toEqual(terminated)
  })

  it('ボードへのアクセスを失ったら購読を終える', async () => {
    vi.mocked(readTicketEventFeed).mockRejectedValue(new TicketEventAccessError())
    await deliver()
    expect(bodies).toEqual(terminated)
    expect(store.rows.size).toBe(0)
  })

  it('確認そのものが失敗したら(DB 障害など)送らず、購読も消さない', async () => {
    recorded = 1
    vi.mocked(findMcpOauthGrantUser).mockRejectedValue(new Error('db down'))
    await expect(deliver()).rejects.toThrow('db down')
    expect(bodies).toHaveLength(0)
    expect(row()).toMatchObject({ leaseUntil: null, attempts: 0 })
  })

  it('確かめている間に更新された購読は消さない', async () => {
    recorded = 1
    vi.mocked(findMcpOauthGrantUser).mockImplementation(async () => {
      Object.assign(row() as object, { authorizedAt: new Date(NOW.getTime() + 1) })
      return null
    })
    await deliver()
    expect(bodies).toHaveLength(0)
    expect(store.rows.size).toBe(1)
  })
})
