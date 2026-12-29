/**
 * resolveBoardId は UUID とボードキー(例: ABC)を取り違えないことが要点なので、
 * prisma を差し替えて「キーの時だけ引く」判定と、未知のキーの扱いを検証する。
 */

import { getBoardForMcp, listBoardsForMcp, resolveBoardId } from '@/lib/mcp/mcp-board'
import { prisma } from '@/lib/prisma'
import { PRIVATE_BOARD_NAME } from '@/lib/ticket/ticket-id'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { oauthAuth, patAuth } from '../../helpers/resource-auth'

vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({ board: ['findUnique'] }))

vi.mock('@/lib/board/board-access', () => ({
  assertBoardAccess: vi.fn(),
}))

vi.mock('@/lib/board/board', () => ({
  countTicketsByBoard: vi.fn(),
  listAccessibleBoards: vi.fn(),
}))

vi.mock('@/lib/board/board-member', () => ({
  getBoardMemberUsers: vi.fn(),
}))

vi.mock('@/lib/board/tag', () => ({
  listBoardTags: vi.fn(),
}))

vi.mock('@/lib/ticket/ticket-template', () => ({
  listTicketTemplates: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/lib/board-note/board-note', () => ({
  findBoardNoteIndex: vi.fn().mockResolvedValue({}),
}))

vi.mock('@/lib/wiki/wiki-space', () => ({
  findBoardWikiSpaceIndex: vi.fn().mockResolvedValue({}),
}))

vi.mock('@/lib/agent/agent-approver', () => ({
  listApprovableAgents: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/lib/notify/notify-board-setting', () => ({
  isChannelNotifyEnabled: vi.fn().mockResolvedValue(false),
}))

const { assertBoardAccess } = await import('@/lib/board/board-access')
const { countTicketsByBoard, listAccessibleBoards } = await import('@/lib/board/board')
const { getBoardMemberUsers } = await import('@/lib/board/board-member')
const { listBoardTags } = await import('@/lib/board/tag')
const { listTicketTemplates } = await import('@/lib/ticket/ticket-template')
const { findBoardNoteIndex } = await import('@/lib/board-note/board-note')
const { findBoardWikiSpaceIndex } = await import('@/lib/wiki/wiki-space')
const { isChannelNotifyEnabled } = await import('@/lib/notify/notify-board-setting')
const { listApprovableAgents } = await import('@/lib/agent/agent-approver')

const auth = oauthAuth()

const boardId = '019e0000-0000-7000-8000-000000000001'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('resolveBoardId', () => {
  it('ボードキーは Board.key から id を引く', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({ id: boardId } as never)

    expect(await resolveBoardId('ABC')).toBe(boardId)
    expect(prisma.board.findUnique).toHaveBeenCalledWith({ where: { key: 'ABC' }, select: { id: true } })
  })

  it('UUID はキーとして扱わず、そのまま返す', async () => {
    expect(await resolveBoardId(boardId)).toBe(boardId)
    expect(prisma.board.findUnique).not.toHaveBeenCalled()
  })

  it('キーの形をしていない文字列は引かずにそのまま返す(小文字・記号など)', async () => {
    expect(await resolveBoardId('abc')).toBe('abc')
    expect(await resolveBoardId('A')).toBe('A')
    expect(prisma.board.findUnique).not.toHaveBeenCalled()
  })

  it('存在しないキーはエラーにする', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce(null as never)

    await expect(resolveBoardId('NOPE')).rejects.toThrow()
  })

  it('allowUnknownKey では存在しないキーもエラーにせずそのまま返す', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce(null as never)

    expect(await resolveBoardId('NOPE', { allowUnknownKey: true })).toBe('NOPE')
  })
})

describe('listBoardsForMcp', () => {
  it('アクセスできるボードを MCP 向けの項目だけにして返す', async () => {
    vi.mocked(listAccessibleBoards).mockResolvedValueOnce([
      {
        id: boardId,
        kind: 'team',
        key: 'ABC',
        name: 'テストボード',
        description: '説明',
        archived: false,
        role: 'owner',
        via: 'member',
      },
    ])

    expect(await listBoardsForMcp(auth, { includeArchived: true })).toEqual([
      {
        id: boardId,
        key: 'ABC',
        name: 'テストボード',
        description: '説明',
        kind: 'team',
        archived: false,
        role: 'owner',
        via: 'member',
      },
    ])
    expect(listAccessibleBoards).toHaveBeenCalledWith('u1', { includeArchived: true })
  })
})

describe('プライベートボードの名前', () => {
  it('list_boards は内部の値を Private に置き換え、同名のチームボードはそのまま返す', async () => {
    const board = { description: '', archived: false, role: 'owner', via: 'member' } as const
    vi.mocked(listAccessibleBoards).mockResolvedValueOnce([
      { ...board, id: 'b1', key: 'PRV1', kind: 'private', name: PRIVATE_BOARD_NAME },
      { ...board, id: 'b2', key: 'ABC', kind: 'team', name: 'Private' },
    ])

    expect((await listBoardsForMcp(auth)).map(({ name, kind }) => ({ name, kind }))).toEqual([
      { name: 'Private', kind: 'private' },
      { name: 'Private', kind: 'team' },
    ])
  })

  it('get_board は内部の値を Private に置き換える', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({
      key: 'PRV1',
      name: PRIVATE_BOARD_NAME,
      description: null,
      aiContext: null,
      gitSettings: [],
    } as never)
    vi.mocked(assertBoardAccess).mockResolvedValueOnce({
      boardId,
      kind: 'private',
      role: 'owner',
      via: 'member',
      archived: false,
    })
    vi.mocked(getBoardMemberUsers).mockResolvedValueOnce([])
    vi.mocked(listBoardTags).mockResolvedValueOnce([])
    vi.mocked(countTicketsByBoard).mockResolvedValueOnce({})

    const board = await getBoardForMcp(auth, boardId)
    expect(board).toMatchObject({ name: 'Private', kind: 'private' })
    expect(JSON.stringify(board)).not.toContain(PRIVATE_BOARD_NAME)
  })
})

describe('getBoardForMcp', () => {
  it('担当者候補・タグ・チケット件数をまとめて返す', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({
      key: 'ABC',
      name: 'テストボード',
      description: null,
      aiContext: null,
      gitSettings: [],
    } as never)
    vi.mocked(assertBoardAccess).mockResolvedValueOnce({
      boardId,
      kind: 'team',
      role: 'member',
      via: 'member',
      archived: false,
    })
    vi.mocked(getBoardMemberUsers).mockResolvedValueOnce([
      {
        id: 'u1',
        name: 'tester',
        email: 'test@example.com',
        image: 'https://example.com/a.png',
        isAgent: false,
        role: 'member',
        via: 'member',
      },
    ])
    vi.mocked(listBoardTags).mockResolvedValueOnce([{ id: 'tag-1', boardId, name: 'bug', color: 'red', order: 1 }])
    vi.mocked(countTicketsByBoard).mockResolvedValueOnce({ [boardId]: { todo: 2 } })

    const board = await getBoardForMcp(auth, boardId)

    expect(board).toEqual({
      id: boardId,
      key: 'ABC',
      name: 'テストボード',
      description: '',
      kind: 'team',
      archived: false,
      role: 'member',
      // アバターは MCP では使わないので落とす
      members: [{ id: 'u1', name: 'tester', email: 'test@example.com', isAgent: false, role: 'member', via: 'member' }],
      tags: [{ id: 'tag-1', name: 'bug', color: 'red' }],
      ticketCounts: { todo: 2 },
    })
    expect(assertBoardAccess).toHaveBeenCalledWith(auth.user, boardId, 'view')
  })

  it('エージェントのメンバーには、承認者として agentMode を付けられるかを添える', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({
      key: 'ABC',
      name: 'テストボード',
      description: null,
      aiContext: null,
      gitSettings: [],
    } as never)
    vi.mocked(assertBoardAccess).mockResolvedValueOnce({
      boardId,
      kind: 'team',
      role: 'member',
      via: 'member',
      archived: false,
    })
    const member = (id: string, isAgent: boolean) => ({
      id,
      name: id,
      email: `${id}@example.com`,
      image: null,
      isAgent,
      role: 'member' as const,
      via: 'member' as const,
    })
    vi.mocked(getBoardMemberUsers).mockResolvedValueOnce([member('u1', false), member('a1', true), member('a2', true)])
    vi.mocked(listBoardTags).mockResolvedValueOnce([])
    vi.mocked(countTicketsByBoard).mockResolvedValueOnce({})
    vi.mocked(listApprovableAgents).mockResolvedValueOnce([{ id: 'a1', name: 'a1' }])

    const { members } = await getBoardForMcp(auth, boardId)

    expect(listApprovableAgents).toHaveBeenCalledWith('u1')
    expect(members.map((m) => ('canSetAgentMode' in m ? [m.id, m.canSetAgentMode] : [m.id]))).toEqual([
      ['u1'],
      ['a1', true],
      ['a2', false],
    ])
  })

  it('AI 向けコンテキストが設定されていれば boardContext として返す', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({
      key: 'ABC',
      name: 'テストボード',
      description: null,
      aiContext: '## 前提',
      gitSettings: [],
    } as never)
    vi.mocked(assertBoardAccess).mockResolvedValueOnce({
      boardId,
      kind: 'team',
      role: 'member',
      via: 'member',
      archived: false,
    })
    vi.mocked(getBoardMemberUsers).mockResolvedValueOnce([])
    vi.mocked(listBoardTags).mockResolvedValueOnce([])
    vi.mocked(countTicketsByBoard).mockResolvedValueOnce({})

    expect(await getBoardForMcp(auth, boardId)).toMatchObject({ boardContext: '## 前提' })
  })

  it('アナウンスが Slack へ流れるボードなら announcementEnabled を返す', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({
      key: 'ABC',
      name: 'テストボード',
      description: null,
      aiContext: null,
      gitSettings: [],
    } as never)
    vi.mocked(assertBoardAccess).mockResolvedValueOnce({
      boardId,
      kind: 'team',
      role: 'member',
      via: 'member',
      archived: false,
    })
    vi.mocked(getBoardMemberUsers).mockResolvedValueOnce([])
    vi.mocked(listBoardTags).mockResolvedValueOnce([])
    vi.mocked(countTicketsByBoard).mockResolvedValueOnce({})
    vi.mocked(isChannelNotifyEnabled).mockResolvedValueOnce(true)

    expect(await getBoardForMcp(auth, boardId)).toMatchObject({ announcementEnabled: true })
    expect(isChannelNotifyEnabled).toHaveBeenCalledWith(boardId, 'announcement')
  })

  it('ボードノートがあれば索引(boardKnowledge / boardMemory)を返す', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({
      key: 'ABC',
      name: 'テストボード',
      description: null,
      aiContext: null,
      gitSettings: [],
    } as never)
    vi.mocked(assertBoardAccess).mockResolvedValueOnce({
      boardId,
      kind: 'team',
      role: 'member',
      via: 'member',
      archived: false,
    })
    vi.mocked(getBoardMemberUsers).mockResolvedValueOnce([])
    vi.mocked(listBoardTags).mockResolvedValueOnce([])
    vi.mocked(countTicketsByBoard).mockResolvedValueOnce({})
    vi.mocked(findBoardNoteIndex).mockResolvedValueOnce({
      boardKnowledge: ['deploy-flow: 本番デプロイの順序'],
      boardMemory: ['migrate-gotcha: 失敗する件'],
      boardMemoryOmitted: 3,
    })

    expect(await getBoardForMcp(auth, boardId)).toMatchObject({
      boardKnowledge: ['deploy-flow: 本番デプロイの順序'],
      boardMemory: ['migrate-gotcha: 失敗する件'],
      boardMemoryOmitted: 3,
    })
    expect(findBoardNoteIndex).toHaveBeenCalledWith(boardId)
  })

  it.each([
    ['読み書き', false],
    ['読み取り専用', true],
  ])('ボードに割り当てられた Wiki スペースを wikiSpaces として返す(%sの接続)', async (_, readOnly) => {
    const connection = patAuth({ readOnly })
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({
      key: 'ABC',
      name: 'テストボード',
      description: null,
      aiContext: null,
      gitSettings: [],
    } as never)
    vi.mocked(assertBoardAccess).mockResolvedValueOnce({
      boardId,
      kind: 'team',
      role: 'member',
      via: 'member',
      archived: false,
    })
    vi.mocked(getBoardMemberUsers).mockResolvedValueOnce([])
    vi.mocked(listBoardTags).mockResolvedValueOnce([])
    vi.mocked(countTicketsByBoard).mockResolvedValueOnce({})
    const wikiSpaces = [
      {
        key: 'DOCS',
        name: '開発ドキュメント',
        description: '設計と手順',
        type: 'design_doc' as const,
        canWrite: true,
      },
    ]
    vi.mocked(findBoardWikiSpaceIndex).mockResolvedValueOnce({ wikiSpaces })

    expect(await getBoardForMcp(connection, boardId)).toMatchObject({
      wikiSpaces: [{ ...wikiSpaces[0], canWrite: !readOnly }],
    })
    expect(findBoardWikiSpaceIndex).toHaveBeenCalledWith(connection.user, boardId)
  })

  it('テンプレートがあれば templates として返し、受け入れ条件は acceptanceCriteria の名前にする', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({
      key: 'ABC',
      name: 'テストボード',
      description: null,
      aiContext: null,
      gitSettings: [],
    } as never)
    vi.mocked(assertBoardAccess).mockResolvedValueOnce({
      boardId,
      kind: 'team',
      role: 'member',
      via: 'member',
      archived: false,
    })
    vi.mocked(getBoardMemberUsers).mockResolvedValueOnce([])
    vi.mocked(listBoardTags).mockResolvedValueOnce([])
    vi.mocked(countTicketsByBoard).mockResolvedValueOnce({})
    vi.mocked(listTicketTemplates).mockResolvedValueOnce([
      {
        id: 'tpl-1',
        name: '不具合',
        content: '## 再現手順',
        criteria: ['再現しない'],
        tagIds: ['tag-1'],
        priority: 'high',
      },
    ])

    expect(await getBoardForMcp(auth, boardId)).toMatchObject({
      templates: [
        {
          id: 'tpl-1',
          name: '不具合',
          content: '## 再現手順',
          acceptanceCriteria: ['再現しない'],
          tagIds: ['tag-1'],
          priority: 'high',
        },
      ],
    })
    expect(listTicketTemplates).toHaveBeenCalledWith(boardId)
  })

  it('マージで自動完了する provider だけを mergeCompletion として返す', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({
      key: 'ABC',
      name: 'テストボード',
      description: null,
      aiContext: null,
      gitSettings: [
        { provider: 'github', completeOnMerge: true, mergeCriteriaCheck: 'checked' },
        { provider: 'gitlab', completeOnMerge: false, mergeCriteriaCheck: 'none' },
      ],
    } as never)
    vi.mocked(assertBoardAccess).mockResolvedValueOnce({
      boardId,
      kind: 'team',
      role: 'member',
      via: 'member',
      archived: false,
    })
    vi.mocked(getBoardMemberUsers).mockResolvedValueOnce([])
    vi.mocked(listBoardTags).mockResolvedValueOnce([])
    vi.mocked(countTicketsByBoard).mockResolvedValueOnce({})

    expect((await getBoardForMcp(auth, boardId)).mergeCompletion).toEqual({ github: { criteriaCheck: 'checked' } })
  })

  it('テンプレートが無いボードでは templates を載せない', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce({
      key: 'ABC',
      name: 'テストボード',
      description: null,
      aiContext: null,
      gitSettings: [],
    } as never)
    vi.mocked(assertBoardAccess).mockResolvedValueOnce({
      boardId,
      kind: 'team',
      role: 'member',
      via: 'member',
      archived: false,
    })
    vi.mocked(getBoardMemberUsers).mockResolvedValueOnce([])
    vi.mocked(listBoardTags).mockResolvedValueOnce([])
    vi.mocked(countTicketsByBoard).mockResolvedValueOnce({})

    expect(await getBoardForMcp(auth, boardId)).not.toHaveProperty('templates')
  })
})
