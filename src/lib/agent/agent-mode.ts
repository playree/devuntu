/**
 * チケットのエージェントモードの変更(サーバー専用)
 *
 * エージェントモードを付けることは、担当エージェントの自動実行を承認する操作を兼ねる。
 * 変えてよいのは担当エージェントの承認者だけで、ボードの権限とは独立している(承認者はボードのメンバーでなくてよい)。
 * 画面の Server Action と MCP の両方からここを通す。
 */

import type { AgentTaskMode } from '@/generated/prisma/enums'
import { getTicketAccess, type Actor } from '../board/board-access'
import { lockTicketRow } from '../board/row-lock'
import { nowDate } from '../day'
import { ClientError, errInvalidOperation, INVALID_OPERATION } from '../error'
import { logger } from '../logger'
import type { Db } from '../prisma'
import { agentStateData } from './agent'

/**
 * 理由を MCP の AI へ伝えるため message に書く。画面は errorType(INVALID_OPERATION)から文言を引くので従来と変わらない
 */
const errNotAgentAssignee = () =>
  new ClientError(INVALID_OPERATION, 'The agent mode can be set only on a ticket assigned to an agent')
const errNotApprover = () =>
  new ClientError(
    INVALID_OPERATION,
    'Only approvers of the assigned agent can set the agent mode (it approves the agent to work on the ticket), ' +
      'and not on an archived board',
  )

/**
 * エージェントモードを変える。null は選択待ちへ戻し、処理状態も消す(残すと履歴として誤読される)。
 *
 * 承認者かどうかは担当者ごとに決まるので、判定した担当者を更新条件に含め、確認〜更新の間に担当者が替わったら更新しない。
 * 他の書き込みと同じトランザクションで呼べるよう tx を受ける
 */
export const setTicketAgentMode = async (actor: Actor, ticketId: string, agentMode: AgentTaskMode | null, tx: Db) => {
  const access = await getTicketAccess(actor, ticketId, tx)
  if (!access?.canView) {
    throw errInvalidOperation()
  }
  // 担当がエージェントでなくなった直後などに、意味を持たない値が残らないようにする
  if (!access.assigneeIsAgent) {
    throw errNotAgentAssignee()
  }
  if (!access.canEditAgentMode) {
    throw errNotApprover()
  }

  // 終了報告と直列にして、モードを変える時点の処理状態で待ち行列に戻すか判断する
  await lockTicketRow(tx, ticketId)
  const target = { id: ticketId, assigneeId: access.assigneeId, assignee: { isAgent: true } }
  const current = await tx.ticket.findUnique({ where: target, select: { agentMode: true, agentState: true } })
  if (!current) {
    throw errInvalidOperation()
  }

  // 同じモードなら書き込まない。更新日時が変わると、同じ優先度のチケットの処理順も変わる。
  // null は、解除後に終わった実行が残した処理状態も消せるよう、処理状態が残っていれば書き込む
  const clearState = agentMode === null && current.agentState !== null
  if (current.agentMode !== agentMode || clearState) {
    const resume = current.agentMode === 'plan' && current.agentState === 'planned' && agentMode === 'auto'
    await tx.ticket.update({
      where: target,
      data: {
        agentMode,
        ...((agentMode === null || resume) && agentStateData(resume ? 'queued' : null, nowDate())),
      },
      select: { id: true },
    })
    logger.info({ userId: actor.id, id: ticketId, agentMode }, 'ticket agent mode updated')
  }
  return { id: ticketId, agentMode }
}
