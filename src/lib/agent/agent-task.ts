/**
 * エージェントが処理すべきチケットの選定(サーバー専用)
 */

import { Prisma } from '@/generated/prisma/client'
import type { AgentRunAction, AgentTaskMode, AgentTaskState } from '@/generated/prisma/enums'
import { prisma, type Db } from '../prisma'
import { OPEN_TICKET_STATUSES } from '../ticket/ticket-enum'
import { ticketDisplayId } from '../ticket/ticket-id'
import { boardVisibleWhere } from '../ticket/ticket-permission'
import { findWaitingTicketIds } from '../ticket/ticket-sequence'
import { hasSettledAutoRevise } from './agent-auto-revise'
import type { AgentRunnerRow } from './agent-runner'

export type AgentTask = {
  ticketId: string
  displayId: string
  title: string
  mode: AgentTaskMode
  action: AgentRunAction
  state: AgentTaskState | null
}

/**
 * 担当エージェントの発言(`after` の時点)より後に付いた、利用者からの返信の条件。
 *
 * 投稿者が消えたコメント(`authorId = null`)も利用者側の発言として数える。
 * アナウンスはボード全体への告知でエージェントへの返答ではないので数えない
 * (数えると承認・差し戻しのボタンが消え、revise が走る)。
 */
export const agentReplyWhere = (
  ticketId: string,
  agentUserId: string,
  after: Date,
): Prisma.TicketCommentWhereInput => ({
  ticketId,
  createdAt: { gt: after },
  AND: [
    { OR: [{ authorId: { not: agentUserId } }, { authorId: null }] },
    // `not` だけでは種別の無い(null の)通常コメントまで外れるので、null を明示して残す
    { OR: [{ type: null }, { type: { not: 'announcement' } }] },
  ],
})

/**
 * 利用者の返信・返答を数え始める起点の時刻。返答待ちに入った時刻(`stateAt` = `Ticket.agentStateAt`)以前の、担当エージェントの最新コメント。
 *
 * 返答待ちに入った後のエージェントの発言(補足など)で起点が進んで、それより前の返信を見落とすことがないようにする。
 * `agentStateAt` は実行の開始では動かないので、revise の実行中も、返答待ちだった間の返信・返答を拾える(`writeAgentState`)。
 * revise で質問を投稿して planned で終えた場合は、その質問が起点になる(質問への返信が来るまで再開しない)。
 * `stateAt` が無い(導入前の)チケットは、従来どおりエージェントの最新コメントを起点にする。
 * エージェント自身のコメントが無ければ null。
 */
export const findAgentReplyAnchor = async (
  ticketId: string,
  agentUserId: string,
  stateAt: Date | null,
  tx: Db = prisma,
): Promise<Date | null> => {
  const anchor = await tx.ticketComment.findFirst({
    where: { ticketId, authorId: agentUserId, ...(stateAt && { createdAt: { lte: stateAt } }) },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  })
  return anchor?.createdAt ?? null
}

/** プラン投稿後に利用者からの返信が来ているか(起点は {@link findAgentReplyAnchor}、条件は {@link agentReplyWhere}) */
const hasReplyAfterPlan = async (ticketId: string, agentUserId: string, stateAt: Date | null): Promise<boolean> => {
  const anchor = await findAgentReplyAnchor(ticketId, agentUserId, stateAt)
  if (!anchor) {
    return false
  }
  const reply = await prisma.ticketComment.findFirst({
    where: agentReplyWhere(ticketId, agentUserId, anchor),
    select: { id: true },
  })
  return reply !== null
}

/** 待ち行列と名指し取得で形をそろえるための select */
const agentTicketSelect = {
  id: true,
  number: true,
  title: true,
  status: true,
  assigneeId: true,
  agentMode: true,
  agentState: true,
  agentStateAt: true,
  board: { select: { key: true } },
} as const satisfies Prisma.TicketSelect

type AgentTicketRow = Prisma.TicketGetPayload<{ select: typeof agentTicketSelect }>

/**
 * そのチケットで実行すべきアクション。処理する必要が無い場合は null。
 *
 * 処理中(`running`)のものは、開始時に記録したアクションをそのまま返す。ランナーが実行を
 * 開始してから Claude が問い合わせる順序になるため、ここを落とすと自分の作業を見失う。
 */
const deriveAction = async (
  runner: AgentRunnerRow,
  ticket: AgentTicketRow,
  mode: AgentTaskMode,
): Promise<AgentRunAction | null> => {
  const initial: AgentRunAction = mode === 'plan' ? 'plan' : 'execute'

  if (ticket.agentState === 'running') {
    const open = await prisma.agentRun.findFirst({
      where: { runnerId: runner.id, ticketId: ticket.id, status: 'running' },
      orderBy: { startedAt: 'desc' },
      select: { action: true },
    })
    return open?.action ?? initial
  }

  if (ticket.agentState === 'planned') {
    // 返信か、CI 失敗・レビュー指摘による自動差し戻しが来るまでは待つ。どう従うかは Claude 側の判断
    const revise =
      (await hasReplyAfterPlan(ticket.id, runner.userId, ticket.agentStateAt)) ||
      (await hasSettledAutoRevise(ticket.id))
    return revise ? 'revise' : null
  }

  return initial
}

const toAgentTask = (ticket: AgentTicketRow, mode: AgentTaskMode, action: AgentRunAction): AgentTask => ({
  ticketId: ticket.id,
  displayId: ticketDisplayId({ key: ticket.board.key, number: ticket.number }),
  title: ticket.title,
  mode,
  action,
  state: ticket.agentState,
})

/** 担当・チケットの完了状態・ボードへのアクセスは、実行時と結果報告時の共通条件 */
const agentOpenTicketWhere = (userId: string): Prisma.TicketWhereInput => ({
  assigneeId: userId,
  status: { in: [...OPEN_TICKET_STATUSES] },
  board: {
    archived: false,
    ...boardVisibleWhere(userId),
  },
})

/** 待ち行列・名指し・実行開始にはエージェントモードによるオプトインが要る */
const agentWorkableTicketWhere = (userId: string): Prisma.TicketWhereInput => ({
  ...agentOpenTicketWhere(userId),
  agentMode: { not: null },
})

/**
 * 処理すべきチケットの一覧。
 *
 * `running` は処理中なので拾わない(時間切れ分は `failStaleAgentRuns` が先に解除している)。
 * 子チケットは、前の順番の兄弟が済むまで拾わない(`findWaitingTicketIds`)。
 */
export const pickAgentTasks = async (runner: AgentRunnerRow): Promise<AgentTask[]> => {
  const tickets = await prisma.ticket.findMany({
    where: {
      ...agentWorkableTicketWhere(runner.userId),
      OR: [{ agentState: null }, { agentState: { in: ['queued', 'planned'] } }],
    },
    select: agentTicketSelect,
    orderBy: [{ priority: 'asc' }, { updatedAt: 'asc' }],
  })
  const waiting = await findWaitingTicketIds(tickets.map((ticket) => ticket.id))

  const tasks: AgentTask[] = []
  for (const ticket of tickets) {
    if (ticket.agentMode === null || waiting.has(ticket.id)) {
      continue
    }
    const action = await deriveAction(runner, ticket, ticket.agentMode)
    if (action) {
      tasks.push(toAgentTask(ticket, ticket.agentMode, action))
    }
  }
  return tasks
}

/**
 * チケット1件を名指しで引く。
 *
 * ランナーは Claude を起動する前に実行を開始する(= チケットは `running`)ので、Claude が
 * `get_agent_task` で自分の担当を確かめるときは待ち行列に載っていない。
 * 待ち行列(`pickAgentTasks`)とは別に、処理中のものも解決できる経路を用意する。
 */
export const resolveAgentTask = async (runner: AgentRunnerRow, ticketId: string): Promise<AgentTask | null> => {
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, ...agentWorkableTicketWhere(runner.userId) },
    select: agentTicketSelect,
  })
  if (!ticket || ticket.agentMode === null) {
    return null
  }

  const action = await deriveAction(runner, ticket, ticket.agentMode)
  return action ? toAgentTask(ticket, ticket.agentMode, action) : null
}

/** 実行対象チケット1件分の情報 */
export type AgentTicket = { id: string; displayId: string; mode: AgentTaskMode; state: AgentTaskState | null }

/** エージェントが処理してよいチケットかを確かめる。条件は `agentWorkableTicketWhere` */
export const findAgentTicket = async (userId: string, ticketId: string): Promise<AgentTicket | null> => {
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, ...agentWorkableTicketWhere(userId) },
    select: agentTicketSelect,
  })
  if (!ticket || ticket.agentMode === null) {
    return null
  }
  return {
    id: ticket.id,
    displayId: ticketDisplayId({ key: ticket.board.key, number: ticket.number }),
    mode: ticket.agentMode,
    state: ticket.agentState,
  }
}

/** モードを解除しても、自分の実行 ID を明示すれば結果を報告できる。終了済みなら報告側で stale を返す */
export const findAgentReportDisplayId = async (
  userId: string,
  ticketId: string,
  run?: { id: string; runnerId: string },
): Promise<string | null> => {
  const ticket = await prisma.ticket.findFirst({
    where: {
      id: ticketId,
      ...(run
        ? { ...agentOpenTicketWhere(userId), OR: [{ agentMode: { not: null } }, { agentRuns: { some: run } }] }
        : agentWorkableTicketWhere(userId)),
    },
    select: { number: true, board: { select: { key: true } } },
  })
  return ticket ? ticketDisplayId({ key: ticket.board.key, number: ticket.number }) : null
}
