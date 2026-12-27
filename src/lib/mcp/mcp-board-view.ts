/**
 * MCP Apps の画面でかんばんを見せるツール(サーバー専用)
 *
 * `get_board` に画面を付けないのは、AI がチケットを作る前の下調べで呼ぶため。頼んでいないときもかんばんが出てしまう。
 * 結果は AI も読むので、レーンごとに一部だけを返して短く保つ。
 */

import type { TicketStatus } from '@/generated/prisma/enums'
import { assertBoardAccess } from '@/lib/board/board-access'
import {
  KANBAN_LANE_ORDER_BY,
  KANBAN_LANES,
  kanbanDoneSince,
  kanbanLaneWhere,
  kanbanTicketWhere,
} from '@/lib/board/kanban'
import { nowDate } from '@/lib/day'
import { errInvalidOperation } from '@/lib/error'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import { type Db, prisma } from '@/lib/prisma'
import { ticketDisplayId } from '@/lib/ticket/ticket-id'
import { findWaitingTicketIds } from '@/lib/ticket/ticket-sequence'
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { jsonResult, TOOL_ANNOTATIONS } from './mcp'
import { boardUrl, resolveBoardId } from './mcp-board'
import { mcpBoardName } from './mcp-board-name'
import { zMcpBoardRef } from './mcp-schema'

/** 1 レーンに返すチケットの上限。残りは件数(`total`)だけを伝える */
export const MAX_BOARD_VIEW_CARDS = 20

const findLaneTickets = (tx: Db, boardId: string, status: TicketStatus, since: Date) =>
  tx.ticket.findMany({
    where: kanbanLaneWhere(boardId, status, since),
    select: {
      id: true,
      number: true,
      title: true,
      status: true,
      priority: true,
      dueDate: true,
      completedAt: true,
      assignee: { select: { name: true, isAgent: true } },
      agentMode: true,
      agentState: true,
    },
    orderBy: KANBAN_LANE_ORDER_BY,
    // ステータスを変えたチケットはレーンの末尾に入る。完了は、最近のものが見えるよう末尾の側を返す(負の take でも並びは変わらない)
    take: status === 'done' ? -MAX_BOARD_VIEW_CARDS : MAX_BOARD_VIEW_CARDS,
  })

const readBoard = async (tx: Db, auth: ResourceAuth, id: string) => {
  await assertBoardAccess(auth.user, id, 'view', tx)

  const board = await tx.board.findUnique({ where: { id }, select: { key: true, name: true, kind: true } })
  if (!board) {
    throw errInvalidOperation()
  }

  const since = kanbanDoneSince(nowDate())
  const counts = await tx.ticket.groupBy({
    by: ['status'],
    where: kanbanTicketWhere(id, since),
    _count: { _all: true },
  })
  const lanes = []
  for (const status of KANBAN_LANES) {
    lanes.push(await findLaneTickets(tx, id, status, since))
  }

  // 順番待ちを出すのは、エージェントに任せた未完了の子だけ(Devuntu のかんばんと同じ)
  const waiting = await findWaitingTicketIds(
    lanes
      .flat()
      .filter((ticket) => ticket.assignee?.isAgent && ticket.agentMode && ticket.status !== 'done')
      .map((ticket) => ticket.id),
    tx,
  )

  return { board, counts, lanes, waiting }
}

export const showBoardForMcp = async (auth: ResourceAuth, boardIdOrKey: string) => {
  const id = await resolveBoardId(boardIdOrKey)
  // 取得中にカードが移動しても、列をまたいだ重複・欠落や件数のずれが起きないようにする
  const { board, counts, lanes, waiting } = await prisma.$transaction((tx) => readBoard(tx, auth, id), {
    isolationLevel: 'RepeatableRead',
  })

  return {
    board: { key: board.key, name: mcpBoardName(board), kind: board.kind, url: boardUrl(id) },
    lanes: KANBAN_LANES.map((status, index) => ({
      status,
      /** 上限で切れた分も数える。完了は、かんばんに出す期間のものだけ */
      total: counts.find((count) => count.status === status)?._count._all ?? 0,
      tickets: lanes[index].map((ticket) => ({
        displayId: ticketDisplayId({ key: board.key, number: ticket.number }),
        title: ticket.title,
        priority: ticket.priority,
        assigneeName: ticket.assignee?.name ?? '',
        dueDate: ticket.dueDate,
        completedAt: ticket.completedAt,
        /** 担当がエージェントのときだけ載せる(`get_ticket` と同じ) */
        ...(ticket.assignee?.isAgent
          ? {
              agentMode: ticket.agentMode,
              agentState: ticket.agentState,
              waitingForSiblings: waiting.has(ticket.id),
            }
          : {}),
      })),
    })),
  }
}

export const registerShowBoardTool = (server: McpServer, auth: ResourceAuth) => {
  server.registerTool(
    'show_board',
    {
      title: 'Show board',
      annotations: TOOL_ANNOTATIONS.readOnly,
      description:
        'Shows a Devuntu kanban board to the user as a view in the chat. ' +
        'Use it only when the user asks to see the board or kanban, even if they do not say which one. ' +
        'In that case use the board you are already working on in the conversation; otherwise call list_boards, ' +
        'then show the board if there is only one, or ask the user to choose by name. ' +
        'To find tickets use search_tickets, and to prepare for creating or updating tickets use get_board. ' +
        `Returns up to ${MAX_BOARD_VIEW_CARDS} tickets per lane in board order (the last ones for done, the first ones for the other lanes); ` +
        'total is the number of tickets in the lane. ' +
        'Tickets completed long ago are left out, as on the Devuntu board',
      inputSchema: z.strictObject({
        boardId: zMcpBoardRef.describe('Board ID or board key (e.g. ABC). Find it with list_boards'),
      }),
    },
    async ({ boardId }) => jsonResult(await showBoardForMcp(auth, boardId)),
  )
}
