/**
 * MCP Events 拡張(`io.modelcontextprotocol/events`)
 *
 * チケットのイベント(`ticket-event-feed.ts`)を、イベント型 `ticket.activity` 1 つで poll / push / webhook 配信する。
 * poll / push はプロトコル 2026-07-28 の接続でだけ、webhook(`mcp-events-webhook.ts`)は管理者が有効にしたときだけ使える。
 * 種類は引数 `kinds` で絞る(種類ごとに型を分けると、push はストリームを何本も張ることになる)。
 * 仕様の正本は modelcontextprotocol/ext-events の `specification/beta/events/events.mdx`。
 */

import { logger } from '@/lib/logger'
import {
  EVENTS_ERROR,
  forbidden,
  occurrence,
  resolveSubscription,
  rethrowAccessError,
  TICKET_ACTIVITY_EVENT,
  zArguments,
  zPayload,
  zSubscription,
} from '@/lib/mcp/mcp-events-common'
import {
  subscribeWebhook,
  unsubscribeWebhook,
  zSubscribeParams,
  zUnsubscribeParams,
} from '@/lib/mcp/mcp-events-webhook'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import {
  assertTicketEventScope,
  currentTicketEventCursor,
  readTicketEventFeed,
  TICKET_EVENT_COMMENT_TYPES,
  TicketEventAccessError,
} from '@/lib/ticket-event/ticket-event-feed'
import { waitForTicketEvents } from '@/lib/ticket-event/ticket-event-signal'
import {
  ProtocolError,
  SUBSCRIPTION_ID_META_KEY,
  type ServerContext,
  type ServerExtension,
} from '@modelcontextprotocol/server'
import type { WebhookSender } from '@modelcontextprotocol/server/ext/events'
import { z } from 'zod'

const EVENTS_EXTENSION_ID = 'io.modelcontextprotocol/events'

/** poll の 1 回で返す件数の既定と上限 */
const POLL_DEFAULT_EVENTS = 50
const POLL_MAX_EVENTS = 100
/** poll の推奨間隔 */
const NEXT_POLL_MS = 15_000

/** push の heartbeat の既定と、要求を丸める範囲 */
const HEARTBEAT_DEFAULT_MS = 30_000
const HEARTBEAT_MIN_MS = 10_000
const HEARTBEAT_MAX_MS = 60_000
/** 合図が届かなくても読み直す間隔(別インスタンスでの記録・合図の取りこぼしを拾う) */
const STREAM_POLL_MS = 3_000
/** 1 本のストリームの寿命。超えたら閉じ、クライアントにカーソルで張り直させる(権限の見直しと資源の解放のため) */
const STREAM_LIFETIME_MS = 60 * 60_000
/** 1 ユーザーが同時に開けるストリームの本数(プロセス内で数える) */
const MAX_STREAMS_PER_USER = 10

const EVENT_DESCRIPTOR = {
  name: TICKET_ACTIVITY_EVENT,
  title: 'Ticket activity',
  description:
    'Fires when something happens on a ticket: created, status_changed (e.g. to doing / done), assignee_changed, ' +
    `agent_state_changed, or commented (${TICKET_EVENT_COMMENT_TYPES.join(' / ')}). ` +
    'agent_state_changed with awaitingDecision=true means the agent is waiting for your reply or decision. ' +
    'The payload only identifies the event: read the ticket with get_ticket. ' +
    'By default your own actions are not delivered',
  inputSchema: z.toJSONSchema(zArguments),
  payloadSchema: z.toJSONSchema(zPayload),
}

const zListParams = z.looseObject({ cursor: z.string().optional() })
const zPollParams = z.looseObject({ ...zSubscription, maxEvents: z.number().int().positive().optional() })
const zStreamParams = z.looseObject({ ...zSubscription, heartbeatMs: z.number().int().positive().optional() })

const pollEvents = async (auth: ResourceAuth, params: z.infer<typeof zPollParams>) => {
  const { scope, filter } = await resolveSubscription(auth, params)
  const page = await readTicketEventFeed({
    actor: auth.user,
    scope,
    filter,
    cursor: params.cursor ?? null,
    maxAgeMs: params.maxAgeMs,
    limit: Math.min(params.maxEvents ?? POLL_DEFAULT_EVENTS, POLL_MAX_EVENTS),
  }).catch(rethrowAccessError)
  return {
    resultType: 'complete' as const,
    events: page.events.map(occurrence),
    cursor: page.cursor,
    truncated: page.truncated,
    hasMore: page.hasMore,
    nextPollMs: NEXT_POLL_MS,
  }
}

const openStreams = new Map<string, number>()

const acquireStream = (userId: string): (() => void) => {
  const count = openStreams.get(userId) ?? 0
  if (count >= MAX_STREAMS_PER_USER) {
    throw new ProtocolError(EVENTS_ERROR.resourceExhausted, 'ResourceExhausted', {
      limit: 'streams',
      max: MAX_STREAMS_PER_USER,
    })
  }
  openStreams.set(userId, count + 1)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const next = (openStreams.get(userId) ?? 1) - 1
    if (next > 0) {
      openStreams.set(userId, next)
    } else {
      openStreams.delete(userId)
    }
  }
}

export type EventDelivery = 'poll' | 'push' | 'webhook'

export type McpEventsOptions = {
  /** 使える配信手段。既定は poll と push */
  delivery?: EventDelivery[]
  /** 接続のトークンを検証する前の時刻。webhook を使うなら必須(`subscribeWebhook`) */
  authorizedAt?: Date
  /** webhook の送信(テストで差し替える) */
  webhookSender?: WebhookSender
  /** 接続に使ったトークンが今も有効か。無効なら購読を終える */
  reverify?: () => Promise<boolean>
  /** ストリームの時間の進み方(テストで差し替える) */
  timing?: Partial<{ pollMs: number; lifetimeMs: number; heartbeatMinMs: number }>
}

const streamEvents = async (
  auth: ResourceAuth,
  params: z.infer<typeof zStreamParams>,
  ctx: ServerContext,
  options: McpEventsOptions,
) => {
  let lastVerifiedAt = Date.now()
  const { scope, filter } = await resolveSubscription(auth, params)
  // 読み出しで弾くと terminated になるので、開始前に確かめてエラーで返す
  await assertTicketEventScope(auth.user, scope).catch(rethrowAccessError)
  const release = acquireStream(auth.user.id)
  const meta = { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id }
  const complete = { resultType: 'complete' as const, _meta: meta }
  const { signal } = ctx.mcpReq
  const pollMs = options.timing?.pollMs ?? STREAM_POLL_MS
  const lifetimeMs = options.timing?.lifetimeMs ?? STREAM_LIFETIME_MS
  // 要求された heartbeat の間隔は、こちらの範囲に丸めて返す(返した値が正)
  const heartbeatMs = Math.min(
    Math.max(params.heartbeatMs ?? HEARTBEAT_DEFAULT_MS, options.timing?.heartbeatMinMs ?? HEARTBEAT_MIN_MS),
    HEARTBEAT_MAX_MS,
  )
  const notify = (method: string, body: Record<string, unknown>) =>
    ctx.mcpReq.notify({ method, params: { ...body, _meta: meta } })
  const terminate = (error: ProtocolError) =>
    notify('notifications/events/terminated', {
      error: { code: error.code, message: error.message, ...(error.data !== undefined && { data: error.data }) },
    })
  const verifyToken = async (force = false) => {
    if (!options.reverify || (!force && Date.now() - lastVerifiedAt < heartbeatMs)) {
      return true
    }
    if (!(await options.reverify())) {
      await terminate(new ProtocolError(EVENTS_ERROR.forbidden, 'Forbidden', { reason: 'Token is no longer valid' }))
      return false
    }
    lastVerifiedAt = Date.now()
    return true
  }

  try {
    let cursor = params.cursor ?? (await currentTicketEventCursor())
    let first = true
    let lastSentAt = Date.now()
    const deadline = Date.now() + lifetimeMs

    while (!signal.aborted && Date.now() < deadline) {
      if (!(await verifyToken())) {
        break
      }
      let page
      try {
        page = await readTicketEventFeed({
          actor: auth.user,
          scope,
          filter,
          cursor,
          maxAgeMs: first && params.cursor != null ? params.maxAgeMs : undefined,
          limit: POLL_MAX_EVENTS,
        })
      } catch (e) {
        if (e instanceof TicketEventAccessError) {
          await terminate(forbidden())
          return complete
        }
        throw e
      }
      if (!(await verifyToken())) {
        break
      }
      if (first || page.truncated) {
        await notify('notifications/events/active', {
          cursor: page.events.length > 0 ? page.startCursor : page.cursor,
          truncated: page.truncated,
          heartbeatMs,
        })
        lastSentAt = Date.now()
        first = false
      }
      for (const item of page.events) {
        // 個人・エージェントトークンの失効は、同じページの配信途中でも次のイベントに反映する
        if (!(await verifyToken(auth.kind !== 'oauth'))) {
          return complete
        }
        await notify('notifications/events/event', { ...occurrence(item), cursor: item.cursor })
      }
      cursor = page.cursor
      if (page.events.length > 0) {
        lastSentAt = Date.now()
      }
      if (page.hasMore) {
        continue
      }

      // 無通信が続いたら heartbeat。読み直した直後なので、カーソルは今の位置
      if (Date.now() - lastSentAt >= heartbeatMs) {
        await notify('notifications/events/heartbeat', { cursor })
        lastSentAt = Date.now()
      }

      const nextVerification = options.reverify ? lastVerifiedAt + heartbeatMs : Number.POSITIVE_INFINITY
      const untilNext = Math.min(lastSentAt + heartbeatMs, nextVerification, deadline) - Date.now()
      await waitForTicketEvents(Math.min(pollMs, Math.max(untilNext, 0)), signal)
    }
    return complete
  } catch (e) {
    // クライアントが切断した後の書き込みの失敗は、購読の終わりとして扱う
    if (signal.aborted) {
      return complete
    }
    throw e
  } finally {
    release()
    logger.debug({ userId: auth.user.id }, 'mcp events stream closed')
  }
}

/**
 * Events 拡張。poll / push は 2026-07-28 の接続でだけ渡す(2025 系の応答は JSON 1 本で、push を流せない)。
 * webhook は応答を流さないので、どちらの接続でも使える
 */
export const ticketEventsExtension = (auth: ResourceAuth, options: McpEventsOptions = {}): ServerExtension => {
  const delivery = options.delivery ?? ['poll', 'push']
  return {
    id: EVENTS_EXTENSION_ID,
    setup: (ctx) => {
      ctx.capability({})
      ctx.setRequestHandler('events/list', { params: zListParams }, async () => ({
        resultType: 'complete' as const,
        events: [{ ...EVENT_DESCRIPTOR, delivery }],
      }))
      if (delivery.includes('poll')) {
        ctx.setRequestHandler('events/poll', { params: zPollParams }, async (params) => pollEvents(auth, params))
      }
      if (delivery.includes('push')) {
        ctx.setRequestHandler('events/stream', { params: zStreamParams }, async (params, requestCtx) =>
          streamEvents(auth, params, requestCtx, options),
        )
      }
      if (delivery.includes('webhook')) {
        const { authorizedAt, webhookSender: send } = options
        if (!authorizedAt) {
          throw new Error('webhook delivery requires authorizedAt')
        }
        ctx.setRequestHandler('events/subscribe', { params: zSubscribeParams }, async (params) =>
          subscribeWebhook(auth, params, { authorizedAt, send }),
        )
        ctx.setRequestHandler('events/unsubscribe', { params: zUnsubscribeParams }, async (params) =>
          unsubscribeWebhook(auth, params),
        )
      }
    },
  }
}
