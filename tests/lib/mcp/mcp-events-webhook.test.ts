/** MCP Events の Webhook 購読(mcp-events-webhook.ts): 開始・更新・終了と、入力の誤り */

import { subscribeWebhook, unsubscribeWebhook } from '@/lib/mcp/mcp-events-webhook'
import { decryptSecret } from '@/lib/secret-crypto'
import {
  assertTicketEventScope,
  currentTicketEventCursor,
  readTicketEventFeed,
  TicketEventAccessError,
} from '@/lib/ticket-event/ticket-event-feed'
import type { WebhookSender } from '@modelcontextprotocol/server/ext/events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { oauthAuth } from '../../helpers/resource-auth'

const store = await vi.hoisted(async () =>
  (await import('../../helpers/event-subscription-store')).eventSubscriptionStore(),
)
vi.mock('@/lib/prisma', () => ({ prisma: { mcpEventSubscription: store.model } }))
/** 本物と同じく 1 つずつ順番に実行する */
vi.mock('@/lib/advisory-lock', async (importOriginal) => {
  let last: Promise<unknown> = Promise.resolve()
  return {
    ...(await importOriginal<typeof import('@/lib/advisory-lock')>()),
    withAdvisoryLock: (_key: string, fn: (tx: unknown) => Promise<unknown>) => {
      const run = last.then(() => fn({ mcpEventSubscription: store.model }))
      last = run.catch(() => {})
      return run
    },
  }
})
vi.mock('@/lib/ticket-event/ticket-event-feed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ticket-event/ticket-event-feed')>()),
  assertTicketEventScope: vi.fn(),
  currentTicketEventCursor: vi.fn(),
  readTicketEventFeed: vi.fn(),
}))
vi.mock('@/lib/mcp/mcp-board', () => ({ resolveBoardId: vi.fn(async (id: string) => `id-${id}`) }))
vi.mock('@/lib/mcp/mcp-ticket', () => ({ resolveTicketId: vi.fn(async (_auth, id: string) => `id-${id}`) }))

const NOW = new Date('2026-12-30T00:00:00Z')
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

const secretOf = (fill: number) => `whsec_${Buffer.alloc(32, fill).toString('base64')}`
const cursor = Buffer.from(JSON.stringify({ v: 1, x: '100', s: '1', t: 0 })).toString('base64url')

/** テストごとに別の利用者にして、プロセス内の回数制限を持ち越さない */
let userNumber = 0
let auth = oauthAuth()

const echo = vi.fn<WebhookSender>(async ({ body }) => ({
  status: 200,
  body: JSON.stringify({ challenge: (JSON.parse(body) as { challenge: string }).challenge }),
}))

type Params = Parameters<typeof subscribeWebhook>[1]
const paramsOf = ({
  delivery,
  ...override
}: Omit<Partial<Params>, 'delivery'> & { delivery?: object } = {}): Params => ({
  name: 'ticket.activity',
  arguments: { boardId: 'ABC', kinds: ['commented'] },
  cursor: null,
  ...override,
  delivery: { mode: 'webhook', url: 'https://receiver.example.com/cb', secret: secretOf(1), ...delivery },
})
const subscribe = (override?: Parameters<typeof paramsOf>[0], send: WebhookSender = echo) =>
  subscribeWebhook(auth, paramsOf(override), { authorizedAt: new Date(), send })
const rowOf = (id: string) => store.rows.get(id) as Record<string, never> & Record<string, unknown>

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  store.rows.clear()
  auth = oauthAuth({ user: { id: `user-${++userNumber}` } })
  vi.mocked(assertTicketEventScope).mockResolvedValue()
  vi.mocked(currentTicketEventCursor).mockResolvedValue('c-now')
})

afterEach(() => {
  vi.useRealTimers()
})

describe('events/subscribe', () => {
  it('送信先を確かめてから、解いた対象・暗号化した鍵・接続の情報を保存する', async () => {
    const result = await subscribe()

    expect(result).toEqual({
      resultType: 'complete',
      id: expect.stringMatching(/^sub_[0-9a-f]{32}$/),
      refreshBefore: new Date(NOW.getTime() + DAY).toISOString(),
      cursor: 'c-now',
      truncated: false,
    })
    expect(echo).toHaveBeenCalledOnce()
    expect(echo.mock.calls[0][0].headers['X-MCP-Subscription-Id']).toBe(result.id)
    const row = rowOf(result.id)
    expect(row).toMatchObject({
      userId: auth.user.id,
      authKind: 'oauth',
      clientId: 'test-client',
      authorizedAt: NOW,
      scope: { boardId: 'id-ABC' },
      filter: { kinds: ['commented'] },
      cursor: 'c-now',
    })
    expect(row.secret).not.toContain('whsec_')
    expect(await decryptSecret(row.secret as string)).toBe(secretOf(1))
  })

  it('引数のキーの順序が違っても同じ購読になり、引数・送信先・利用者が違えば別の購読になる', async () => {
    const { id } = await subscribe()
    const reordered = await subscribe({ arguments: { kinds: ['commented'], boardId: 'ABC' } })
    expect(reordered.id).toBe(id)

    expect((await subscribe({ arguments: { boardId: 'ABC' } })).id).not.toBe(id)
    expect((await subscribe({ delivery: { url: 'https://receiver.example.com/cb2' } })).id).not.toBe(id)
    auth = oauthAuth({ user: { id: `user-${++userNumber}` } })
    expect((await subscribe()).id).not.toBe(id)
  })

  it.each([
    [undefined, DAY],
    [null, DAY],
    [60 * MINUTE, 60 * MINUTE],
    [1000, 5 * MINUTE],
    [30 * DAY, DAY],
  ])('ttlMs=%s には %s ミリ秒の期限を返す', async (ttlMs, granted) => {
    const { refreshBefore } = await subscribe({ ttlMs })
    expect(Date.parse(refreshBefore)).toBe(NOW.getTime() + granted)
  })

  it('同じ購読の確認が遅れて終わっても、先に開始した購読の配送位置とリースを保つ', async () => {
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const slow = subscribe({}, async (request) => {
      entered.resolve()
      await resume.promise
      return echo(request)
    })
    await entered.promise
    const first = await subscribe()
    const leaseUntil = new Date(NOW.getTime() + MINUTE)
    Object.assign(rowOf(first.id), { leaseUntil })
    vi.mocked(currentTicketEventCursor).mockResolvedValue('c-after-new-event')
    resume.resolve()

    expect(await slow).toMatchObject({ id: first.id, cursor: first.cursor })
    expect(rowOf(first.id)).toMatchObject({ cursor: first.cursor, leaseUntil })
  })

  it('更新では期限を延ばし、配送位置は動かさず、確認から 24 時間を過ぎていても送信先を確かめ直さない', async () => {
    const { id } = await subscribe()
    Object.assign(rowOf(id), { verifiedAt: new Date(NOW.getTime() - 2 * DAY) })
    Object.assign(rowOf(id), { cursor: 'c-delivered', attempts: 2, nextAttemptAt: new Date(NOW.getTime() + DAY) })
    vi.setSystemTime(NOW.getTime() + 60 * MINUTE)

    const result = await subscribe({ cursor })

    expect(result).toMatchObject({
      id,
      cursor: 'c-delivered',
      truncated: false,
      refreshBefore: new Date(NOW.getTime() + 60 * MINUTE + DAY).toISOString(),
    })
    expect(readTicketEventFeed).not.toHaveBeenCalled()
    expect(echo).toHaveBeenCalledOnce()
    expect(rowOf(id)).toMatchObject({ attempts: 2, nextAttemptAt: new Date(), authorizedAt: new Date() })
    expect(rowOf(id).previousSecret).toBeNull()
  })

  it('送れずに飛ばしたイベントがあれば、次の更新で 1 回だけ知らせる', async () => {
    const { id } = await subscribe()
    Object.assign(rowOf(id), { truncated: true })
    expect(await subscribe()).toMatchObject({ truncated: true })
    expect(await subscribe()).toMatchObject({ truncated: false })
  })

  it('鍵が変わったら、前の鍵を 10 分間残す', async () => {
    const { id } = await subscribe()
    await subscribe({ delivery: { secret: secretOf(2) } })

    const row = rowOf(id)
    expect(await decryptSecret(row.secret as string)).toBe(secretOf(2))
    expect(await decryptSecret(row.previousSecret as string)).toBe(secretOf(1))
    expect(row.previousSecretExpiresAt).toEqual(new Date(NOW.getTime() + 10 * MINUTE))
  })

  describe('更新が重なったとき', () => {
    /** 現在の行を読み終えたところで止まる更新。その間に別の更新を済ませられる */
    const stalledRenewal = async (secret: number) => {
      const entered = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const read = store.model.findFirst
      vi.spyOn(store.model, 'findFirst').mockImplementationOnce(async (args) => {
        const found = await read(args)
        entered.resolve()
        await resume.promise
        return found
      })
      const result = subscribe({ delivery: { secret: secretOf(secret) } })
      await entered.promise
      return { result, resume: () => resume.resolve() }
    }

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('先に始まった更新が遅れて書いても、後の更新の鍵・許可・期限を巻き戻さない', async () => {
      const { id } = await subscribe()
      const older = await stalledRenewal(1)
      const later = new Date(NOW.getTime() + 1000)
      vi.setSystemTime(later)
      const newer = await subscribe({ delivery: { secret: secretOf(2) } })
      older.resume()

      expect(await older.result).toEqual(newer)
      const row = rowOf(id)
      expect(await decryptSecret(row.secret as string)).toBe(secretOf(2))
      expect(await decryptSecret(row.previousSecret as string)).toBe(secretOf(1))
      expect(row).toMatchObject({ authorizedAt: later, expiresAt: new Date(later.getTime() + DAY) })
    })

    it('読んだ後に別の更新が鍵を変えていたら、読み直してその鍵を前の鍵として残す', async () => {
      const { id } = await subscribe()
      const stalled = await stalledRenewal(3)
      await subscribe({ delivery: { secret: secretOf(2) } })
      stalled.resume()

      expect(await stalled.result).toMatchObject({ id, cursor: 'c-now' })
      const row = rowOf(id)
      expect(await decryptSecret(row.secret as string)).toBe(secretOf(3))
      expect(await decryptSecret(row.previousSecret as string)).toBe(secretOf(2))
      expect(echo).toHaveBeenCalledOnce()
    })
  })

  it('期限が切れた購読は、渡されたカーソルから作り直す', async () => {
    const { id } = await subscribe()
    Object.assign(rowOf(id), { cursor: 'c-old', attempts: 3 })
    vi.setSystemTime(NOW.getTime() + 2 * DAY)
    vi.mocked(readTicketEventFeed).mockResolvedValue({
      events: [],
      startCursor: 'c-start',
      cursor: 'c-resumed',
      truncated: true,
      hasMore: false,
    })

    expect(await subscribe({ cursor })).toMatchObject({ id, cursor: 'c-resumed', truncated: true })
    expect(rowOf(id)).toMatchObject({ cursor: 'c-resumed', attempts: 0, leaseUntil: null })
    // 前回の確認から 24 時間を過ぎているので確かめ直す
    expect(echo).toHaveBeenCalledTimes(2)
  })

  it('未送信のイベントが残っていれば、それを送る前の位置を返す', async () => {
    vi.mocked(readTicketEventFeed).mockResolvedValue({
      events: [{ id: 'e1', timestamp: NOW, cursor: 'c1', data: {} as never }],
      startCursor: 'c-start',
      cursor: 'c1',
      truncated: false,
      hasMore: false,
    })
    expect(await subscribe({ cursor })).toMatchObject({ cursor: 'c-start' })
  })

  it.each([
    ['http の送信先', { delivery: { url: 'http://receiver.example.com/cb' } }, -32602],
    ['短い鍵', { delivery: { secret: 'whsec_AAAA' } }, -32602],
    ['webhook 以外の配信手段', { delivery: { mode: 'push' } }, -32026],
    ['未知のイベント', { name: 'other' }, -32023],
    ['未知の引数', { arguments: { unknown: 1 } }, -32602],
    ['壊れたカーソル', { cursor: 'broken' }, -32602],
  ])('%s はエラーにして、送信先へ何も送らない', async (_, override, code) => {
    await expect(subscribe(override)).rejects.toMatchObject({ code })
    expect(echo).not.toHaveBeenCalled()
    expect(store.rows.size).toBe(0)
  })

  it('アクセスできない対象は Forbidden にする', async () => {
    vi.mocked(assertTicketEventScope).mockRejectedValue(new TicketEventAccessError())
    await expect(subscribe()).rejects.toMatchObject({ code: -32024 })
    expect(echo).not.toHaveBeenCalled()
  })

  it('送信先を確かめられなければ、分類だけを返して保存しない', async () => {
    const send = vi.fn<WebhookSender>(async () => ({ status: 200, body: 'secret internal page' }))
    await expect(subscribe({}, send)).rejects.toMatchObject({ code: -32027, data: { reason: 'challenge_failed' } })
    expect(store.rows.size).toBe(0)
  })

  it('有効な購読が上限に達していたら新しい購読を断る(更新はできる)', async () => {
    const { id } = await subscribe()
    for (let i = 0; i < 49; i++) {
      store.rows.set(`other-${i}`, { ...rowOf(id), id: `other-${i}` })
    }
    await expect(subscribe({ arguments: {} })).rejects.toMatchObject({ code: -32025, data: { max: 50 } })
    await expect(subscribe()).resolves.toMatchObject({ id })
  })

  it('並行して購読しても上限を超えない', async () => {
    await subscribe()
    const results = await Promise.allSettled(
      Array.from({ length: 60 }, (_, i) => subscribe({ arguments: { ticketId: `ABC-${i}` } })),
    )
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(49)
    expect(store.rows.size).toBe(50)
  })

  it('送信先の確認の回数を、ポートを変えても同じホストとして制限する', async () => {
    const send = vi.fn<WebhookSender>(async () => ({ status: 404, body: '' }))
    for (let i = 0; i < 120; i++) {
      if (i % 30 === 0) {
        auth = oauthAuth({ user: { id: `user-${++userNumber}` } })
      }
      await subscribe({ delivery: { url: `https://victim.example.com:${8000 + i}/` } }, send).catch(() => {})
    }
    auth = oauthAuth({ user: { id: `user-${++userNumber}` } })
    await expect(subscribe({ delivery: { url: 'https://victim.example.com/' } }, send)).rejects.toMatchObject({
      code: -32025,
    })
    expect(send).toHaveBeenCalledTimes(120)
  })

  it('送信先の確認の回数を制限する', async () => {
    const send = vi.fn<WebhookSender>(async () => ({ status: 404, body: '' }))
    for (let i = 0; i < 30; i++) {
      await expect(subscribe({}, send)).rejects.toMatchObject({ code: -32027 })
    }
    await expect(subscribe({}, send)).rejects.toMatchObject({ code: -32025, data: { limit: 'verifications' } })
    expect(send).toHaveBeenCalledTimes(30)
  })
})

describe('events/unsubscribe', () => {
  const { name, arguments: args } = paramsOf()
  const delivery = { url: 'https://receiver.example.com/cb' }

  it('同じ内容の購読を消し、無くても成功する。対象の権限は見ない', async () => {
    await subscribe()
    vi.mocked(assertTicketEventScope).mockRejectedValue(new TicketEventAccessError())

    const params = { name, arguments: args, delivery }
    expect(await unsubscribeWebhook(auth, params)).toEqual({ resultType: 'complete' })
    expect(store.rows.size).toBe(0)
    expect(await unsubscribeWebhook(auth, params)).toEqual({ resultType: 'complete' })
  })

  it('他の利用者の購読は消せない', async () => {
    await subscribe()
    await unsubscribeWebhook(oauthAuth({ user: { id: 'someone-else' } }), { name, arguments: args, delivery })
    expect(store.rows.size).toBe(1)
  })
})
