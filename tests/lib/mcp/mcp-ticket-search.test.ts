/**
 * searchTicketsForMcp の boardId 指定は、未知のボードキーとアクセス外のボードで
 * 応答が変わってはいけない(変わるとキーの存在を応答差から判定できる)。
 * prisma と認可の問い合わせだけ差し替え、buildTicketWhere は実物を通して where を確かめる。
 */

import { searchTicketsForMcp } from '@/lib/mcp/mcp-ticket'
import { prisma } from '@/lib/prisma'
import { PRIVATE_BOARD_NAME } from '@/lib/ticket/ticket-id'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { oauthAuth } from '../../helpers/resource-auth'

vi.mock('@/lib/prisma', async () =>
  (await import('../../helpers/prisma')).mockPrisma({ board: ['findUnique'], ticket: ['findMany'] }),
)

vi.mock('@/lib/board/board-access', () => ({
  getAccessibleBoardIds: vi.fn(),
}))

vi.mock('@/lib/notify/notify-trigger', () => ({
  enqueueTicketCommented: vi.fn(),
  enqueueTicketCreated: vi.fn(),
  enqueueTicketUpdated: vi.fn(),
}))

const { getAccessibleBoardIds } = await import('@/lib/board/board-access')

const auth = oauthAuth()

const accessibleBoardId = '019e0000-0000-7000-8000-000000000001'
const hiddenBoardId = '019e0000-0000-7000-8000-000000000002'

/** 直近の findMany に渡された可視スコープの条件(buildTicketWhere が AND の先頭に積む) */
const scopeOfLastSearch = () => {
  const where = vi.mocked(prisma.ticket.findMany).mock.calls.at(-1)?.[0]?.where as { AND: unknown[] }
  return where.AND[0]
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getAccessibleBoardIds).mockResolvedValue([accessibleBoardId])
  vi.mocked(prisma.ticket.findMany).mockResolvedValue([] as never)
})

describe('searchTicketsForMcp', () => {
  it('未知のボードキーでもエラーにせず 0 件になる条件で引く', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce(null as never)

    expect(await searchTicketsForMcp(auth, { boardId: 'NOPE' })).toEqual([])
    expect(scopeOfLastSearch()).toEqual({ boardId: { in: [] } })
  })

  it('存在するがアクセスできないボードキーも未知のキーと同じ条件になる', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({ id: hiddenBoardId } as never)

    expect(await searchTicketsForMcp(auth, { boardId: 'HIDDEN' })).toEqual([])
    expect(scopeOfLastSearch()).toEqual({ boardId: { in: [] } })
  })

  it('アクセスできるボードキーはそのボードに絞って引く', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({ id: accessibleBoardId } as never)

    await searchTicketsForMcp(auth, { boardId: 'ABC' })

    expect(scopeOfLastSearch()).toEqual({ boardId: { in: [accessibleBoardId] } })
  })

  it('ボード名は、プライベートボードだけ Private に置き換えて種別を添える', async () => {
    const row = (board: { name: string; kind: string; key: string }) => ({
      number: 1,
      title: 'チケット',
      status: 'todo',
      priority: 'medium',
      board,
      assignee: null,
      _count: { comments: 0 },
      updatedAt: new Date(),
    })
    vi.mocked(prisma.ticket.findMany).mockResolvedValueOnce([
      row({ name: PRIVATE_BOARD_NAME, kind: 'private', key: 'PRV1' }),
      row({ name: 'Private', kind: 'team', key: 'ABC' }),
    ] as never)

    const [inPrivate, inTeam] = await searchTicketsForMcp(auth, {})
    expect(inPrivate).toMatchObject({ displayId: 'PRV1-1', boardName: 'Private', boardKind: 'private' })
    expect(inTeam).toMatchObject({ displayId: 'ABC-1', boardName: 'Private' })
    expect(inTeam).not.toHaveProperty('boardKind')
  })
})
