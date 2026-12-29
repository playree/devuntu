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
      tags: [],
      assigneeId: null,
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

  it('offset の件数だけ読み飛ばし、省略時は先頭から読む', async () => {
    await searchTicketsForMcp(auth, { limit: 50, offset: 50 })
    expect(prisma.ticket.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ skip: 50, take: 50 }))

    await searchTicketsForMcp(auth, {})
    expect(prisma.ticket.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ skip: 0, take: 20 }))
  })

  it('担当者とタグの ID を名前と一緒に返し、既存の項目を変えない', async () => {
    const updatedAt = new Date()
    const row = {
      number: 1,
      title: 'チケット',
      status: 'todo',
      priority: 'medium',
      board: { name: 'ボード', kind: 'team', key: 'ABC' },
      tags: [{ tag: { id: 'tag-1', name: '不具合' } }, { tag: { id: 'tag-2', name: '改善' } }],
      assigneeId: 'user-1',
      assignee: { name: 'テストユーザー' },
      _count: { comments: 3 },
      updatedAt,
    }
    vi.mocked(prisma.ticket.findMany).mockResolvedValueOnce([
      row,
      { ...row, number: 2, tags: [], assigneeId: null, assignee: null },
    ] as never)

    const common = {
      boardName: 'ボード',
      title: 'チケット',
      status: 'todo',
      priority: 'medium',
      commentCount: 3,
      updatedAt,
    }
    expect(await searchTicketsForMcp(auth, {})).toEqual([
      {
        ...common,
        displayId: 'ABC-1',
        tags: ['不具合', '改善'],
        tagIds: ['tag-1', 'tag-2'],
        assigneeId: 'user-1',
        assigneeName: 'テストユーザー',
      },
      { ...common, displayId: 'ABC-2', tags: [], tagIds: [], assigneeId: null, assigneeName: '' },
    ])
  })
})
