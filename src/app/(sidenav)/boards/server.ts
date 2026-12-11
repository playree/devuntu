'use server'

import { safeAuthAction } from '@/lib/action/action-server'
import { countTicketsByBoard, createTeamBoard, listAccessibleBoards } from '@/lib/board/board'
import { scCreateBoard } from '@/lib/schema/schema-board'
import { TICKET_STATUSES } from '@/lib/ticket/ticket-enum'

/**
 * ボード一覧取得(自分がアサインされているボードのみ)
 *
 * プライベートボードも含まれる(ページ(page.tsx)の描画時に用意済み)。
 */
export const getBoards = safeAuthAction
  .metadata({ actionName: 'getBoards', role: 'user' })
  .action(async ({ ctx: { user } }) => {
    // 表示の出し入れは一覧側のスイッチ(クライアントフィルタ)で行うため、アーカイブ済みも含めて返す
    const boards = await listAccessibleBoards(user.id, { includeArchived: true })
    const counts = await countTicketsByBoard(boards.map((board) => board.id))

    return boards.map((board) => {
      const byStatus = counts[board.id] ?? {}
      return {
        ...board,
        // 完了以外の件数を「対応中」として出すため、ステータス別と合計の両方を返す
        ticketCount: TICKET_STATUSES.reduce((sum, status) => sum + (byStatus[status] ?? 0), 0),
        openCount: TICKET_STATUSES.filter((status) => status !== 'done').reduce(
          (sum, status) => sum + (byStatus[status] ?? 0),
          0,
        ),
      }
    })
  })
export type GetBoardsReturnType = Awaited<ReturnType<typeof getBoards>>['data']

/** ボード作成。作成者が owner になる */
export const createBoard = safeAuthAction
  .metadata({ actionName: 'createBoard', role: 'user' })
  .inputSchema(scCreateBoard)
  .action(async ({ ctx: { user }, parsedInput }) => {
    const { id, name } = await createTeamBoard(user, parsedInput)
    return { id, name }
  })
