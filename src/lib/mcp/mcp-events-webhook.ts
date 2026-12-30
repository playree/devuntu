/**
 * MCP Events の Webhook 購読(`events/subscribe` / `events/unsubscribe`、サーバー専用)
 *
 * 購読は `McpEventSubscription` に保存し、送信は配送ワーカー(`mcp-events-webhook-dispatch.ts`)が行う。
 * クライアントは期限(`refreshBefore`)までに同じ内容で subscribe を呼び直して延長する。
 */

import type { Prisma } from '@/generated/prisma/client'
import { ADVISORY_LOCK_KEYS, withAdvisoryLock } from '@/lib/advisory-lock'
import { DAY_MS, MINUTE_MS, nowDate } from '@/lib/day'
import { logger } from '@/lib/logger'
import {
  EVENTS_ERROR,
  resolveSubscription,
  rethrowAccessError,
  TICKET_ACTIVITY_EVENT,
  zSubscription,
} from '@/lib/mcp/mcp-events-common'
import { isAllowedWebhookUrl, isValidWebhookSecret, verifyWebhookEndpoint } from '@/lib/mcp/mcp-events-webhook-send'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import { prisma } from '@/lib/prisma'
import { consumeRateLimit } from '@/lib/rate-limit'
import { decryptSecret, encryptSecret } from '@/lib/secret-crypto'
import {
  assertTicketEventScope,
  currentTicketEventCursor,
  readTicketEventFeed,
  type TicketEventFilter,
  type TicketEventScope,
} from '@/lib/ticket-event/ticket-event-feed'
import { ProtocolError } from '@modelcontextprotocol/server'
import type { WebhookSender } from '@modelcontextprotocol/server/ext/events'
import { createHash } from 'node:crypto'
import { z } from 'zod'

/** 1 回の subscribe で認める期限の範囲。既定は上限 */
const TTL_MAX_MS = DAY_MS
const TTL_MIN_MS = 5 * MINUTE_MS
/** 送信先の確認を使い回す期間 */
const VERIFICATION_TTL_MS = DAY_MS
/** 鍵を入れ替えたあと、前の鍵でも署名し続ける期間 */
const SECRET_GRACE_MS = 10 * MINUTE_MS
/** 1 ユーザーが同時に持てる購読の数 */
const MAX_SUBSCRIPTIONS_PER_USER = 50
/** 送信先の確認の回数。他人の URL へ送りつける踏み台にさせない */
const VERIFY_LIMIT_PER_USER = { limit: 30, windowMs: 10 * MINUTE_MS }
const VERIFY_LIMIT_PER_HOST = { limit: 120, windowMs: 10 * MINUTE_MS }

const URL_MAX_LENGTH = 2000

export const zSubscribeParams = z.looseObject({
  ...zSubscription,
  delivery: z.looseObject({ mode: z.string(), url: z.string().max(URL_MAX_LENGTH), secret: z.string().max(200) }),
  ttlMs: z.number().int().positive().nullable().optional(),
})
export const zUnsubscribeParams = z.looseObject({
  name: z.string(),
  arguments: zSubscription.arguments,
  delivery: z.looseObject({ url: z.string().max(URL_MAX_LENGTH) }),
})

/** キーの順序に左右されない JSON */
const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  )

/** 購読者・送信先・イベント名・引数が同じなら同じ ID になる。宛先を示すだけで、知っていても何もできない */
export const webhookSubscriptionId = (
  userId: string,
  params: { name: string; arguments?: Record<string, unknown>; delivery: { url: string } },
): string =>
  `sub_${createHash('sha256')
    .update(canonicalJson([userId, params.delivery.url, params.name, params.arguments ?? {}]))
    .digest('hex')
    .slice(0, 32)}`

const invalidParams = (message: string) => new ProtocolError(EVENTS_ERROR.invalidParams, message)

const exhausted = (limit: string, max: number) =>
  new ProtocolError(EVENTS_ERROR.resourceExhausted, 'ResourceExhausted', { limit, max })

/** 有効な購読の数が上限に達していたら断る(自分自身の作り直しは数えない) */
const assertSubscriptionLimit = async (
  db: Pick<typeof prisma, 'mcpEventSubscription'>,
  userId: string,
  id: string,
  now: Date,
): Promise<void> => {
  const others = await db.mcpEventSubscription.count({ where: { userId, expiresAt: { gt: now }, id: { not: id } } })
  if (others >= MAX_SUBSCRIPTIONS_PER_USER) {
    throw exhausted('subscriptions', MAX_SUBSCRIPTIONS_PER_USER)
  }
}

/** 送信先を確かめた時刻を返す。最近確かめていれば使い回し、確かめられなければ仕様のエラーにする */
const ensureVerified = async (
  target: { userId: string; subscriptionId: string; url: string; secret: string },
  now: Date,
  send?: WebhookSender,
): Promise<Date> => {
  const { userId, subscriptionId, url, secret } = target
  const { hostname } = new URL(url)
  const known = await prisma.mcpEventSubscription.findFirst({
    where: { userId, url, verifiedAt: { gt: new Date(now.getTime() - VERIFICATION_TTL_MS) } },
    orderBy: { verifiedAt: 'desc' },
    select: { verifiedAt: true },
  })
  if (known) {
    return known.verifiedAt
  }
  if (!consumeRateLimit(`mcp-webhook-verify:user:${userId}`, VERIFY_LIMIT_PER_USER)) {
    throw exhausted('verifications', VERIFY_LIMIT_PER_USER.limit)
  }
  if (!consumeRateLimit(`mcp-webhook-verify:host:${hostname}`, VERIFY_LIMIT_PER_HOST)) {
    throw exhausted('verifications', VERIFY_LIMIT_PER_HOST.limit)
  }
  const reason = await verifyWebhookEndpoint({ subscriptionId, url, secrets: [secret] }, send)
  if (reason) {
    logger.info({ userId, subscriptionId, host: hostname, reason }, 'mcp webhook verification failed')
    throw new ProtocolError(EVENTS_ERROR.callbackEndpointError, 'CallbackEndpointError', { reason })
  }
  return nowDate()
}

/** 配送を始める位置。クライアントが保存していた位置が古すぎるなどで使えなければ、読める位置から始める */
const startPosition = async (
  auth: ResourceAuth,
  target: { scope: TicketEventScope; filter: TicketEventFilter },
  params: { cursor?: string | null; maxAgeMs?: number },
): Promise<{ cursor: string; truncated: boolean }> => {
  if (params.cursor == null) {
    return { cursor: await currentTicketEventCursor(), truncated: false }
  }
  const page = await readTicketEventFeed({
    actor: auth.user,
    ...target,
    cursor: params.cursor,
    maxAgeMs: params.maxAgeMs,
    limit: 1,
  }).catch(rethrowAccessError)
  return { cursor: page.events.length > 0 ? page.startCursor : page.cursor, truncated: page.truncated }
}

/**
 * 購読を始める・更新する。`authorizedAt` には、接続のトークンを検証する前の時刻を渡す。
 * 配送時の再確認はこの時刻より後の発行・同意を認めないので、検証より後の時刻では、
 * 処理の途中で再発行・取り消しされた古いトークンの購読が残ってしまう
 */
export const subscribeWebhook = async (
  auth: ResourceAuth,
  params: z.infer<typeof zSubscribeParams>,
  { authorizedAt, send }: { authorizedAt: Date; send?: WebhookSender },
) => {
  const now = nowDate()
  const { mode, url, secret } = params.delivery
  if (mode !== 'webhook') {
    throw new ProtocolError(EVENTS_ERROR.unsupported, 'Unsupported', { feature: 'deliveryMode', value: mode })
  }
  if (!isAllowedWebhookUrl(url)) {
    throw invalidParams('delivery.url must be an https URL without credentials or a fragment')
  }
  if (!isValidWebhookSecret(secret)) {
    throw invalidParams('delivery.secret must be whsec_ followed by the base64 of 24 to 64 bytes')
  }
  const { scope, filter } = await resolveSubscription(auth, params)
  await assertTicketEventScope(auth.user, scope).catch(rethrowAccessError)

  const userId = auth.user.id
  const id = webhookSubscriptionId(userId, params)
  const ttlMs = Math.min(Math.max(params.ttlMs ?? TTL_MAX_MS, TTL_MIN_MS), TTL_MAX_MS)
  const expiresAt = new Date(now.getTime() + ttlMs)
  const granted = {
    authKind: auth.kind,
    clientId: auth.clientId,
    authorizedAt,
    secret: await encryptSecret(secret),
    expiresAt,
    // 更新はクライアントが動いている印なので、再送を待っているものもすぐに送る
    nextAttemptAt: now,
  }
  const result = (cursor: string, truncated: boolean, until = expiresAt) => ({
    resultType: 'complete' as const,
    id,
    refreshBefore: until.toISOString(),
    cursor,
    truncated,
  })

  /** 有効な購読があれば更新する。無ければ null */
  const renew = async (db: Pick<typeof prisma, 'mcpEventSubscription'>) => {
    // 書けないのは他の更新・終了が先に済んだときだけなので、読み直せばいずれ終わる
    for (;;) {
      const live = await db.mcpEventSubscription.findFirst({
        where: { id, expiresAt: { gt: now } },
        select: { secret: true, cursor: true, truncated: true, authorizedAt: true, expiresAt: true },
      })
      if (!live) {
        return null
      }
      if (live.authorizedAt > authorizedAt) {
        // 後から来た要求が先に済んでいる。鍵や期限を巻き戻さず、今の状態を返す
        return result(live.cursor, live.truncated, live.expiresAt)
      }
      const rotated = (await decryptSecret(live.secret)) !== secret
      // 送信先は最初に確かめてあるので、更新では確かめ直さない(一時的な不調で購読を切らさない)。
      // 配送位置はサーバー側が先に進んでいるので、渡されたカーソルでは動かさない
      const { count } = await db.mcpEventSubscription.updateMany({
        // 暗号文は保存のたびに変わるので、読んだ後に他の更新が入っていないことの目印になる
        where: { id, expiresAt: { gt: now }, secret: live.secret },
        data: {
          ...granted,
          ...(live.truncated && { truncated: false }),
          ...(rotated && {
            previousSecret: live.secret,
            previousSecretExpiresAt: new Date(now.getTime() + SECRET_GRACE_MS),
          }),
        },
      })
      if (count > 0) {
        return result(live.cursor, live.truncated)
      }
    }
  }
  const renewed = await renew(prisma)
  if (renewed) {
    return renewed
  }

  await assertSubscriptionLimit(prisma, userId, id, now)
  const verifiedAt = await ensureVerified({ userId, subscriptionId: id, url, secret }, now, send)
  const { cursor, truncated } = await startPosition(auth, { scope, filter }, params)
  const fresh = {
    ...granted,
    userId,
    scope: scope satisfies Prisma.InputJsonObject,
    filter: filter as Prisma.InputJsonObject,
    url,
    verifiedAt,
    previousSecret: null,
    previousSecretExpiresAt: null,
    cursor,
    truncated: false,
    retryEventId: null,
    attempts: 0,
    leaseUntil: null,
  }
  // 確認を待つ間に並行して作られた分も数える
  return withAdvisoryLock(ADVISORY_LOCK_KEYS.mcpEventSubscription, async (tx) => {
    // 確認中に同じ購読が始まっていれば、未配送のイベントを飛ばさないよう更新として扱う
    const concurrent = await renew(tx)
    if (concurrent) {
      return concurrent
    }
    await assertSubscriptionLimit(tx, userId, id, now)
    await tx.mcpEventSubscription.upsert({ where: { id }, create: { id, ...fresh }, update: fresh })
    logger.info({ subscriptionId: id, userId, host: new URL(url).host }, 'mcp webhook subscribed')
    return result(cursor, truncated)
  })
}

/** 購読を終える。無くても成功にする。ボードへの権限を失っていても終えられるよう、引数は解決しない */
export const unsubscribeWebhook = async (auth: ResourceAuth, params: z.infer<typeof zUnsubscribeParams>) => {
  if (params.name !== TICKET_ACTIVITY_EVENT) {
    throw new ProtocolError(EVENTS_ERROR.notFound, 'NotFound', { kind: 'event' })
  }
  const id = webhookSubscriptionId(auth.user.id, params)
  const { count } = await prisma.mcpEventSubscription.deleteMany({ where: { id, userId: auth.user.id } })
  if (count > 0) {
    logger.info({ subscriptionId: id, userId: auth.user.id }, 'mcp webhook unsubscribed')
  }
  return { resultType: 'complete' as const }
}
