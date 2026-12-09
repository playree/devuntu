/**
 * チケットのイベントの記録(サーバー専用)
 *
 * 購読者(MCP Events など)へ配るための出来事のログ。変更と同じトランザクションで、変更の経路に関わらず
 * 次の共通経路から記録する。読み出しは `ticket-event-feed.ts`。
 *
 * | 種類                  | 記録する場所                                        |
 * | --------------------- | --------------------------------------------------- |
 * | `created`             | `insertTicket`(`ticket-mutation.ts`)              |
 * | `status_changed`      | `moveTicketToLane`(`ticket-write.ts`)             |
 * | `assignee_changed`    | `updateTicket`(`ticket-mutation.ts`)              |
 * | `agent_state_changed` | `writeAgentState`(`agent/agent-state.ts`)         |
 * | `commented`           | `insertComment`(`ticket-mutation.ts`)             |
 */

import type { Prisma } from '@/generated/prisma/client'
import type { TicketEventKind } from '@/generated/prisma/enums'
import { signalTicketEvents } from './ticket-event-signal'

/** 保持日数。購読者はこれより古いカーソルから再開すると `truncated` を受け取る */
export const TICKET_EVENT_RETENTION_DAYS = 7

export type TicketEventInput = {
  kind: TicketEventKind
  ticketId: string
  boardId: string
  /** 起こした人・エージェント。自動のもの(マージ・時間切れなど)は null */
  actorId: string | null
  before?: string | null
  after?: string | null
  awaitingDecision?: boolean
  commentId?: string
}

/** 記録するものが無ければ何もしない */
export const recordTicketEvents = async (tx: Prisma.TransactionClient, events: TicketEventInput[]): Promise<void> => {
  if (events.length === 0) {
    return
  }
  await tx.ticketEvent.createMany({
    data: events.map(({ before, after, commentId, ...event }) => ({
      ...event,
      before: before ?? null,
      after: after ?? null,
      commentId: commentId ?? null,
    })),
  })
  signalTicketEvents()
}
