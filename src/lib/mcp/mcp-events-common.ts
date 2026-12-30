/**
 * MCP Events の配信手段(poll / push / webhook)に共通の部分: 引数とデータの形、エラー、購読の対象の解決
 */

import { ClientError } from '@/lib/error'
import { resolveBoardId } from '@/lib/mcp/mcp-board'
import { zMcpBoardRef } from '@/lib/mcp/mcp-schema'
import { resolveTicketId } from '@/lib/mcp/mcp-ticket'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import {
  parseTicketEventCursor,
  TICKET_EVENT_COMMENT_TYPES,
  TICKET_EVENT_KINDS,
  TicketEventAccessError,
  type TicketEventFilter,
  type TicketEventItem,
  type TicketEventScope,
} from '@/lib/ticket-event/ticket-event-feed'
import { ProtocolError } from '@modelcontextprotocol/server'
import { z } from 'zod'

/** 唯一のイベント型 */
export const TICKET_ACTIVITY_EVENT = 'ticket.activity'

/** 仕様のエラーコード(Events 拡張の Error Handling) */
export const EVENTS_ERROR = {
  invalidParams: -32602,
  notFound: -32023,
  forbidden: -32024,
  resourceExhausted: -32025,
  unsupported: -32026,
  callbackEndpointError: -32027,
} as const

export const zArguments = z.strictObject({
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

export const zPayload = z.object({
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

export const zSubscription = {
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().nullable().optional(),
  maxAgeMs: z.number().int().positive().optional(),
}
export const forbidden = () =>
  new ProtocolError(EVENTS_ERROR.forbidden, 'Forbidden', { reason: 'No access to the board or ticket' })

/** 購読の対象に届かなくなったら、仕様の Forbidden にして投げる */
export const rethrowAccessError = (e: unknown): never => {
  if (e instanceof TicketEventAccessError) {
    throw forbidden()
  }
  throw e
}

/**
 * 購読の対象と絞り込みを解く。誤りは仕様のエラーにして投げる。
 * 範囲にアクセスできるかは見ない(読み出しの {@link readTicketEventFeed} が毎回確かめる)
 */
export const resolveSubscription = async (
  auth: ResourceAuth,
  params: { name: string; arguments?: Record<string, unknown>; cursor?: string | null },
): Promise<{ scope: TicketEventScope; filter: TicketEventFilter }> => {
  if (params.name !== TICKET_ACTIVITY_EVENT) {
    throw new ProtocolError(EVENTS_ERROR.notFound, 'NotFound', { kind: 'event' })
  }
  const parsed = zArguments.safeParse(params.arguments ?? {})
  if (!parsed.success) {
    throw new ProtocolError(EVENTS_ERROR.invalidParams, `Invalid arguments: ${z.prettifyError(parsed.error)}`)
  }
  if (params.cursor != null && !parseTicketEventCursor(params.cursor)) {
    throw new ProtocolError(EVENTS_ERROR.invalidParams, 'Invalid cursor')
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

export const occurrence = ({ id, timestamp, data }: TicketEventItem) => ({
  eventId: id,
  name: TICKET_ACTIVITY_EVENT,
  timestamp: timestamp.toISOString(),
  data: data satisfies z.input<typeof zPayload>,
})
