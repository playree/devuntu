/**
 * エージェントの処理状態(`Ticket.agentState`)の書き込み(サーバー専用)
 *
 * 処理状態は必ずここを通して書く。変わったチケットには、同じトランザクションで `agent_state_changed` のイベントを残す
 * (`ticket-event.ts`)。
 */

import { Prisma } from '@/generated/prisma/client'
import type { AgentTaskState } from '@/generated/prisma/enums'
import { recordTicketEvents } from '../ticket-event/ticket-event'

type AgentStateTarget = {
  ticketIds: string[]
  /** 指定すると、今の処理状態がこのいずれかのチケットだけを書き換える(遅れて届いた報告で別の実行の状態を上書きしない) */
  onlyFrom?: readonly AgentTaskState[]
}

type AgentStateOptions = {
  /** `agentStateAt`(返答待ち・再開判定の起点)に書く時刻 */
  at: Date
  /** 変えた人・エージェント。時間切れなど自動のものは null */
  actorId: string | null
  /** エージェントが処理を中断して新たに利用者の返信を待つ */
  awaitingDecision?: boolean
  /** 処理状態と同じ更新で書くほかの項目。`onlyFrom` で外れた行には書かない */
  data?: Omit<Prisma.TicketUpdateManyMutationInput, 'agentState' | 'agentStateAt'>
}

/**
 * 処理状態を変えても `agentStateAt` を動かさない状態。実行の開始と、実行の失敗・見送り。
 * 返答待ちに入った時刻を残しておき、その実行(revise)や再実行で、返答待ちの間に付いた返信・返答を拾えるようにする
 */
const AGENT_STATE_AT_KEPT: ReadonlySet<AgentTaskState> = new Set(['running', 'failed', 'skipped'])

/**
 * 処理状態の書き込み内容。返答待ち・再開判定の起点(`findAgentReplyAnchor`)に使う `agentStateAt` も一緒に書く
 * ({@link AGENT_STATE_AT_KEPT} の状態へ移すときは書かない)
 */
const agentStateData = (
  agentState: AgentTaskState | null,
  at: Date,
): { agentState: AgentTaskState | null; agentStateAt?: Date } =>
  agentState && AGENT_STATE_AT_KEPT.has(agentState) ? { agentState } : { agentState, agentStateAt: at }

/**
 * 処理状態を書き込み、書き換えたチケットの ID を返す(無ければ空)。
 * 変更前の値をイベントに残すので、対象の行をロックしてから読む
 */
export const writeAgentState = async (
  tx: Prisma.TransactionClient,
  { ticketIds, onlyFrom }: AgentStateTarget,
  state: AgentTaskState | null,
  { at, actorId, awaitingDecision = false, data }: AgentStateOptions,
): Promise<string[]> => {
  if (ticketIds.length === 0) {
    return []
  }
  // デッドロックを避けるため、複数行は ID 順にロックする
  const rows = await tx.$queryRaw<{ id: string; boardId: string; agentState: AgentTaskState | null }[]>`
    SELECT "id", "boardId", "agentState"::text AS "agentState" FROM "ticket"
    WHERE "id" IN (${Prisma.join(ticketIds)})
    ORDER BY "id"
    FOR UPDATE
  `
  const targets = onlyFrom ? rows.filter((row) => row.agentState !== null && onlyFrom.includes(row.agentState)) : rows
  if (targets.length === 0) {
    return []
  }

  await tx.ticket.updateMany({
    where: { id: { in: targets.map((row) => row.id) } },
    data: { ...data, ...agentStateData(state, at) },
  })
  await recordTicketEvents(
    tx,
    targets
      .filter((row) => row.agentState !== state)
      .map((row) => ({
        kind: 'agent_state_changed' as const,
        ticketId: row.id,
        boardId: row.boardId,
        actorId,
        before: row.agentState,
        after: state,
        ...(state === 'planned' && { awaitingDecision }),
      })),
  )
  return targets.map((row) => row.id)
}
