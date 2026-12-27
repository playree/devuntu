/**
 * show_board の結果。Devuntu のかんばんと同じ条件・並びで引くことと、閲覧できないボードで何も引かないことを見る
 */

import { assertBoardAccess } from '@/lib/board/board-access'
import { KANBAN_LANE_ORDER_BY, kanbanDoneSince, kanbanLaneWhere, kanbanTicketWhere } from '@/lib/board/kanban'
import { errInvalidOperation } from '@/lib/error'
import { MAX_BOARD_VIEW_CARDS, showBoardForMcp } from '@/lib/mcp/mcp-board-view'
import { prisma } from '@/lib/prisma'
import { PRIVATE_BOARD_NAME } from '@/lib/ticket/ticket-id'
import { findWaitingTicketIds } from '@/lib/ticket/ticket-sequence'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { oauthAuth } from '../../helpers/resource-auth'

// 通常のクライアントと分け、トランザクションを通さない読み取りを検出する
const tx = vi.hoisted(() => ({
  board: { findUnique: vi.fn() },
  ticket: { findMany: vi.fn(), groupBy: vi.fn() },
}))
vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({}, { tx }))
vi.mock('@/lib/board/board-access', () => ({ assertBoardAccess: vi.fn() }))
vi.mock('@/lib/ticket/ticket-sequence', () => ({ findWaitingTicketIds: vi.fn() }))

const NOW = new Date('2026-08-10T12:00:00.000Z')
const SINCE = kanbanDoneSince(NOW)
const BOARD_ID = '019e0000-0000-7000-8000-000000000001'
const LANES = ['todo', 'doing', 'done', 'backlog'] as const

const auth = oauthAuth()

const row = (number: number, override: object = {}) => ({
  id: `t${number}`,
  number,
  title: `title ${number}`,
  status: 'todo',
  priority: 'medium',
  dueDate: null,
  completedAt: null,
  assignee: null,
  agentMode: null,
  agentState: null,
  ...override,
})

/** レーンごとの行を返す */
const mockTickets = (rows: Partial<Record<(typeof LANES)[number], object[]>>) =>
  tx.ticket.findMany.mockImplementation(
    async ({ where }: { where: { status: (typeof LANES)[number] } }) => rows[where.status] ?? [],
  )

const mockCounts = (counts: Record<string, number>) =>
  tx.ticket.groupBy.mockResolvedValue(Object.entries(counts).map(([status, _all]) => ({ status, _count: { _all } })))

const mockBoard = (board: object) => tx.board.findUnique.mockResolvedValue(board)

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ now: NOW })
  mockBoard({ key: 'ABC', name: '開発', kind: 'team' })
  mockTickets({})
  mockCounts({})
  vi.mocked(findWaitingTicketIds).mockResolvedValue(new Set())
})

afterEach(() => {
  vi.useRealTimers()
})

describe('showBoardForMcp', () => {
  it('Devuntu のかんばんと同じ列の順・条件・並びで、列ごとに上限まで引く(完了は新しく入る末尾の側)', async () => {
    const { lanes } = await showBoardForMcp(auth, BOARD_ID)

    expect(prisma.$transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
      isolationLevel: 'RepeatableRead',
    })
    expect(assertBoardAccess).toHaveBeenCalledWith(auth.user, BOARD_ID, 'view', tx)
    expect(lanes.map(({ status }) => status)).toEqual(LANES)
    const queries = tx.ticket.findMany.mock.calls.map(([args]) => args)
    expect(queries).toEqual(
      LANES.map((status) =>
        expect.objectContaining({
          where: kanbanLaneWhere(BOARD_ID, status, SINCE),
          orderBy: KANBAN_LANE_ORDER_BY,
          take: status === 'done' ? -MAX_BOARD_VIEW_CARDS : MAX_BOARD_VIEW_CARDS,
        }),
      ),
    )
    expect(tx.ticket.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: kanbanTicketWhere(BOARD_ID, SINCE) }),
    )
  })

  it('上限で切れた分も total に数え、チケットの無い列は 0 件にする', async () => {
    mockTickets({ todo: Array.from({ length: MAX_BOARD_VIEW_CARDS }, (_, i) => row(i + 1)) })
    mockCounts({ todo: 24 })
    const { board, lanes } = await showBoardForMcp(auth, BOARD_ID)

    expect(board).toEqual({
      key: 'ABC',
      name: '開発',
      kind: 'team',
      url: `http://localhost:3000/boards/${BOARD_ID}`,
    })
    expect(lanes[0].total).toBe(24)
    expect(lanes[0].tickets).toHaveLength(MAX_BOARD_VIEW_CARDS)
    expect(lanes[0].tickets[0]).toEqual({
      displayId: 'ABC-1',
      title: 'title 1',
      priority: 'medium',
      assigneeName: '',
      dueDate: null,
      completedAt: null,
    })
    expect(lanes[1]).toEqual({ status: 'doing', total: 0, tickets: [] })
  })

  it('完了の列も、引いた順のまま返す', async () => {
    mockTickets({ done: [5, 2, 9].map((number) => row(number, { status: 'done' })) })
    const { lanes } = await showBoardForMcp(auth, BOARD_ID)

    expect(lanes[2].tickets.map(({ displayId }) => displayId)).toEqual(['ABC-5', 'ABC-2', 'ABC-9'])
  })

  it('処理状態は担当がエージェントのときだけ載せ、順番待ちは任せた未完了のものだけを調べる', async () => {
    const agent = { name: 'agent', isAgent: true }
    mockTickets({
      todo: [
        row(1, { assignee: agent, agentMode: 'auto' }),
        row(2, { assignee: agent }),
        row(3, { assignee: { name: 'tester', isAgent: false }, agentMode: 'auto' }),
      ],
      done: [row(4, { status: 'done', assignee: agent, agentMode: 'plan', agentState: 'done' })],
    })
    vi.mocked(findWaitingTicketIds).mockResolvedValue(new Set(['t1']))
    const { lanes } = await showBoardForMcp(auth, BOARD_ID)

    expect(findWaitingTicketIds).toHaveBeenCalledWith(['t1'], tx)
    expect(lanes[0].tickets[0]).toMatchObject({ agentMode: 'auto', agentState: null, waitingForSiblings: true })
    expect(lanes[0].tickets[1]).toMatchObject({ agentMode: null, waitingForSiblings: false })
    expect(lanes[0].tickets[2]).not.toHaveProperty('agentMode')
    expect(lanes[2].tickets[0]).toMatchObject({ agentMode: 'plan', agentState: 'done', waitingForSiblings: false })
  })

  it('プライベートボードの内部の名前は返さない', async () => {
    mockBoard({ key: 'PRV1', name: PRIVATE_BOARD_NAME, kind: 'private' })
    expect((await showBoardForMcp(auth, BOARD_ID)).board).toMatchObject({ name: 'Private', kind: 'private' })
  })

  it('閲覧できないボードはエラーにし、チケットを引かない', async () => {
    vi.mocked(assertBoardAccess).mockRejectedValueOnce(errInvalidOperation())
    await expect(showBoardForMcp(auth, BOARD_ID)).rejects.toThrow()
    expect(tx.ticket.findMany).not.toHaveBeenCalled()
    expect(tx.ticket.groupBy).not.toHaveBeenCalled()
  })
})
