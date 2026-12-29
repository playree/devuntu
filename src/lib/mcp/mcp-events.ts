/**
 * MCP Events 拡張(`io.modelcontextprotocol/events`、プロトコル 2026-07-28 以降)
 *
 * チケットのイベント(`ticket-event-feed.ts`)を、イベント型 `ticket.activity` 1 つで poll / push 配信する。
 * webhook 配信は持たない。種類は引数 `kinds` で絞る(種類ごとに型を分けると、push はストリームを何本も張ることになる)。
 * 仕様の正本は modelcontextprotocol/ext-events の `specification/beta/events/events.mdx`。
 */

import { ClientError } from '@/lib/error'
import { logger } from '@/lib/logger'
import { resolveBoardId } from '@/lib/mcp/mcp-board'
import { zMcpBoardRef } from '@/lib/mcp/mcp-schema'
import { resolveTicketId } from '@/lib/mcp/mcp-ticket'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import {
  assertTicketEventScope,
  currentTicketEventCursor,
  parseTicketEventCursor,
  readTicketEventFeed,
  TICKET_EVENT_COMMENT_TYPES,
  TICKET_EVENT_KINDS,
  TicketEventAccessError,
  type TicketEventFilter,
  type TicketEventItem,
  type TicketEventScope,
} from '@/lib/ticket-event/ticket-event-feed'
import { waitForTicketEvents } from '@/lib/ticket-event/ticket-event-signal'
import {
  ProtocolError,
  SUBSCRIPTION_ID_META_KEY,
  type ServerContext,
  type ServerExtension,
} from '@modelcontextprotocol/server'
import { z } from 'zod'

const EVENTS_EXTENSION_ID = 'io.modelcontextprotocol/events'

/** 唯一のイベント型 */
const TICKET_ACTIVITY_EVENT = 'ticket.activity'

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

/** 仕様のエラーコード(Events 拡張の Error Handling) */
const ERROR = {
  invalidParams: -32602,
  notFound: -32023,
  forbidden: -32024,
  resourceExhausted: -32025,
} as const

const zArguments = z.strictObject({
  boardId: zMcpBoardRef
    .max(100)
    .optional()
    .describe('Board ID or board key (e.g. ABC). Omit for all accessible boards'),
  ticketId: z.string().min(1).max(100).optional().describe('Display ID (e.g. ABC-42) or ticket ID. Only this ticket'),
  kinds: z.array(z.enum(TICKET_EVENT_KINDS)).min(1).optional().describe('Kinds to receive. Omit for all kinds'),
  assignedToMe: z.boolean().optional().describe('Only tickets currently assigned to you'),
  mentionsMe: z.boolean().optional().describe('Only comments that mention you (other kinds are not delivered)'),
  includeOwn: z.boolean().optional().describe('Also deliver events you caused yourself. Default false'),
})
type EventArguments = z.infer<typeof zArguments>

const zPayload = z.object({
  kind: z.enum(TICKET_EVENT_KINDS),
  ticketId: z.string().describe('Display ID. Read the ticket with get_ticket'),
  boardKey: z.string(),
  actor: z
    .object({ id: z.string(), isAgent: z.boolean() })
    .nullable()
    .describe('Who caused it. null for automatic changes (merge, timeout)'),
  from: z.string().nullable().optional().describe('Previous value: status / agent state, or assignee user ID'),
  to: z.string().nullable().optional().describe('New value. For created, the initial status'),
  awaitingDecision: z.boolean().optional().describe('Whether a transition to planned starts waiting for a human reply'),
  comment: z
    .object({
      id: z.string(),
      type: z.enum(TICKET_EVENT_COMMENT_TYPES),
      mentionsYou: z.boolean(),
    })
    .optional(),
})

const EVENT_DESCRIPTOR = {
  name: TICKET_ACTIVITY_EVENT,
  title: 'Ticket activity',
  description:
    'Fires when something happens on a ticket: created, status_changed (e.g. to doing / done), assignee_changed, ' +
    `agent_state_changed, or commented (${TICKET_EVENT_COMMENT_TYPES.join(' / ')}). ` +
    'agent_state_changed with awaitingDecision=true means the agent is waiting for your reply or decision. ' +
    'The payload only identifies the event: read the ticket with get_ticket. ' +
    'By default your own actions are not delivered',
  delivery: ['poll', 'push'],
  inputSchema: z.toJSONSchema(zArguments),
  payloadSchema: z.toJSONSchema(zPayload),
}

const zSubscription = {
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().nullable().optional(),
  maxAgeMs: z.number().int().positive().optional(),
}
const zListParams = z.looseObject({ cursor: z.string().optional() })
const zPollParams = z.looseObject({ ...zSubscription, maxEvents: z.number().int().positive().optional() })
const zStreamParams = z.looseObject({ ...zSubscription, heartbeatMs: z.number().int().positive().optional() })

const forbidden = () => new ProtocolError(ERROR.forbidden, 'Forbidden', { reason: 'No access to the board or ticket' })

/** 購読の対象に届かなくなったら、仕様の Forbidden にして投げる */
const rethrowAccessError = (e: unknown): never => {
  if (e instanceof TicketEventAccessError) {
    throw forbidden()
  }
  throw e
}

/**
 * 購読の対象と絞り込みを解く。誤りは仕様のエラーにして投げる。
 * 範囲にアクセスできるかは見ない(読み出しの {@link readTicketEventFeed} が毎回確かめる)
 */
const resolveSubscription = async (
  auth: ResourceAuth,
  params: { name: string; arguments?: Record<string, unknown>; cursor?: string | null },
): Promise<{ scope: TicketEventScope; filter: TicketEventFilter }> => {
  if (params.name !== TICKET_ACTIVITY_EVENT) {
    throw new ProtocolError(ERROR.notFound, 'NotFound', { kind: 'event' })
  }
  const parsed = zArguments.safeParse(params.arguments ?? {})
  if (!parsed.success) {
    throw new ProtocolError(ERROR.invalidParams, `Invalid arguments: ${z.prettifyError(parsed.error)}`)
  }
  if (params.cursor != null && !parseTicketEventCursor(params.cursor)) {
    throw new ProtocolError(ERROR.invalidParams, 'Invalid cursor')
  }
  const args: EventArguments = parsed.data
  try {
    const scope: TicketEventScope = {
      boardId: args.boardId ? await resolveBoardId(args.boardId) : undefined,
      ticketId: args.ticketId ? await resolveTicketId(auth, args.ticketId) : undefined,
    }
    return {
      scope,
      filter: {
        kinds: args.kinds,
        assignedToMe: args.assignedToMe,
        mentionsMe: args.mentionsMe,
        includeOwn: args.includeOwn,
      },
    }
  } catch (e) {
    // 未知のボード・チケットも、アクセスできないものと同じ応答にする(存在を推測させない)
    if (e instanceof ClientError) {
      throw forbidden()
    }
    return rethrowAccessError(e)
  }
}

const occurrence = ({ id, timestamp, data }: TicketEventItem) => ({
  eventId: id,
  name: TICKET_ACTIVITY_EVENT,
  timestamp: timestamp.toISOString(),
  data: data satisfies z.input<typeof zPayload>,
})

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
    throw new ProtocolError(ERROR.resourceExhausted, 'ResourceExhausted', {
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

export type McpEventsOptions = {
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
      await terminate(new ProtocolError(ERROR.forbidden, 'Forbidden', { reason: 'Token is no longer valid' }))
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

/** Events 拡張。2026-07-28 の接続でだけ載せる(2025 系の応答は JSON 1 本で、push を流せない) */
export const ticketEventsExtension = (auth: ResourceAuth, options: McpEventsOptions = {}): ServerExtension => ({
  id: EVENTS_EXTENSION_ID,
  setup: (ctx) => {
    ctx.capability({})
    ctx.setRequestHandler('events/list', { params: zListParams }, async () => ({
      resultType: 'complete' as const,
      events: [EVENT_DESCRIPTOR],
    }))
    ctx.setRequestHandler('events/poll', { params: zPollParams }, async (params) => pollEvents(auth, params))
    ctx.setRequestHandler('events/stream', { params: zStreamParams }, async (params, requestCtx) =>
      streamEvents(auth, params, requestCtx, options),
    )
  },
})
