/**
 * get_ticket の boardContext(ボードの AI 向けコンテキスト)・mergeCompletion・ボードノートの索引・announcementEnabled は、
 * ボードのメンバーにだけ設定時のみ載せる
 */

import { isAgentApprover } from '@/lib/agent/agent-approver'
import { resolveHumanActor } from '@/lib/agent/agent-proxy'
import { findBoardNoteIndex } from '@/lib/board-note/board-note'
import { assertTicketAccess, type TicketAccess } from '@/lib/board/board-access'
import { getTicketForMcp } from '@/lib/mcp/mcp-ticket'
import { isChannelNotifyEnabled } from '@/lib/notify/notify-board-setting'
import { prisma } from '@/lib/prisma'
import { PRIVATE_BOARD_NAME } from '@/lib/ticket/ticket-id'
import { evaluateTicketAccess } from '@/lib/ticket/ticket-permission'
import { findBoardWikiSpaceIndex } from '@/lib/wiki/wiki-space'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { agentAuth, oauthAuth, patAuth } from '../../helpers/resource-auth'

vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({ ticket: ['findUnique'] }))

vi.mock('@/lib/board/board-access', () => ({
  assertTicketAccess: vi.fn(),
  findTicketIdByDisplayId: vi.fn(),
}))

vi.mock('@/lib/ticket/ticket-link', () => ({ listTicketLinks: vi.fn(async () => []) }))
vi.mock('@/lib/ticket/ticket-criterion', () => ({ listTicketCriteria: vi.fn(async () => []) }))
vi.mock('@/lib/ticket/ticket-activity', () => ({ listTicketActivities: vi.fn(async () => []) }))
vi.mock('@/lib/ticket/ticket-relation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ticket/ticket-relation')>()
  return { ...actual, listTicketRelations: vi.fn(async () => actual.EMPTY_TICKET_RELATIONS) }
})
vi.mock('@/lib/ticket/ticket-sequence', () => ({ findWaitingTicketIds: vi.fn(async () => new Set()) }))
vi.mock('@/lib/board-note/board-note', () => ({ findBoardNoteIndex: vi.fn(async () => ({})) }))
vi.mock('@/lib/wiki/wiki-space', () => ({ findBoardWikiSpaceIndex: vi.fn(async () => ({})) }))
vi.mock('@/lib/notify/notify-board-setting', () => ({ isChannelNotifyEnabled: vi.fn(async () => false) }))
vi.mock('@/lib/agent/agent-proxy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/agent-proxy')>()),
  resolveHumanActor: vi.fn(),
}))
vi.mock('@/lib/agent/agent-approver', () => ({ isAgentApprover: vi.fn() }))

const auth = oauthAuth()
const TICKET_ID = '0195c1e0-0000-7000-8000-0000000000aa'

const access = (override: Partial<TicketAccess> = {}): TicketAccess => ({
  canView: true,
  canEdit: true,
  canDelete: true,
  canEditAgentMode: false,
  ticketId: TICKET_ID,
  boardId: 'board-1',
  boardKind: 'team',
  createdById: auth.user.id,
  assigneeId: null,
  assigneeIsAgent: false,
  status: 'doing',
  boardRole: 'member',
  archived: false,
  ...override,
})

const MERGE_ON = [{ provider: 'github', completeOnMerge: true, mergeCriteriaCheck: 'checkedOrReported' }]

const ticketRow = (aiContext: string | null, gitSettings: unknown[] = []) => ({
  number: 1,
  board: { name: 'ボード', kind: 'team', key: 'ABC', aiContext, gitSettings },
  title: 'チケット',
  content: null,
  status: 'doing',
  priority: 'medium',
  dueDate: null,
  completedAt: null,
  tags: [],
  assigneeId: null,
  assignee: null,
  createdBy: null,
  childAdvance: 'done',
  createdAt: new Date(),
  updatedAt: new Date(),
  comments: [],
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(assertTicketAccess).mockResolvedValue(access())
})

describe('getTicketForMcp のボード名', () => {
  it('チームボードは設定した名前のまま返し、種別は添えない', async () => {
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    const ticket = await getTicketForMcp(auth, TICKET_ID)
    expect(ticket).toMatchObject({ boardName: 'ボード', boardKey: 'ABC' })
    expect(ticket).not.toHaveProperty('boardKind')
  })

  it('プライベートボードは内部の値を Private に置き換え、種別を添える', async () => {
    const row = ticketRow(null)
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue({
      ...row,
      board: { ...row.board, name: PRIVATE_BOARD_NAME, kind: 'private', key: 'PRV1' },
    } as never)

    const ticket = await getTicketForMcp(auth, TICKET_ID)
    expect(ticket).toMatchObject({ boardName: 'Private', boardKind: 'private' })
    expect(JSON.stringify(ticket)).not.toContain(PRIVATE_BOARD_NAME)
  })
})

describe('getTicketForMcp の担当者とタグ', () => {
  it('ID を名前と一緒に返す', async () => {
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue({
      ...ticketRow(null),
      tags: [{ tag: { id: 'tag-1', name: '不具合' } }, { tag: { id: 'tag-2', name: '改善' } }],
      assigneeId: 'user-1',
      assignee: { name: 'テストユーザー' },
    } as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).toMatchObject({
      tags: ['不具合', '改善'],
      tagIds: ['tag-1', 'tag-2'],
      assigneeId: 'user-1',
      assigneeName: 'テストユーザー',
    })
  })

  it('未割り当てなら assigneeId は null、タグが無ければ空の配列', async () => {
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).toMatchObject({
      tags: [],
      tagIds: [],
      assigneeId: null,
      assigneeName: '',
    })
  })
})

describe('getTicketForMcp の canDelete', () => {
  it.each<{
    label: string
    boardRole: TicketAccess['boardRole']
    createdById: string | null
    archived?: boolean
    expected: boolean
  }>([
    { label: '他人が作成したチケットのオーナー', boardRole: 'owner', createdById: 'other', expected: false },
    { label: '作成者が退会したチケットのオーナー', boardRole: 'owner', createdById: null, expected: false },
    { label: '自分が作成したチケットのオーナー', boardRole: 'owner', createdById: auth.user.id, expected: true },
    { label: '自分が作成したチケットのメンバー', boardRole: 'member', createdById: auth.user.id, expected: true },
    {
      label: 'アーカイブ済みボードの作成者',
      boardRole: 'owner',
      createdById: auth.user.id,
      archived: true,
      expected: false,
    },
  ])('$label に $expected を返す', async ({ boardRole, createdById, archived = false, expected }) => {
    const permission = evaluateTicketAccess({
      userId: auth.user.id,
      boardRole,
      createdById,
      archived,
      isAgentApprover: false,
    })
    vi.mocked(assertTicketAccess).mockResolvedValue(access({ boardRole, createdById, archived, ...permission }))
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).toMatchObject({ canDelete: expected })
  })
})

describe('getTicketForMcp の読み取り専用の接続', () => {
  const readOnlyAuth = patAuth({ readOnly: true })

  it('権限のある人でも、書き込みの可否はすべて false にし、対応の手順を載せない', async () => {
    vi.mocked(assertTicketAccess).mockResolvedValue(access({ assigneeIsAgent: true, canEditAgentMode: true }))
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    expect(await getTicketForMcp(patAuth(), TICKET_ID)).toMatchObject({
      canEdit: true,
      canDelete: true,
      canSetAgentMode: true,
      workflow: expect.any(Array),
    })
    expect(await getTicketForMcp(readOnlyAuth, TICKET_ID)).toMatchObject({
      canEdit: false,
      canDelete: false,
      canSetAgentMode: false,
      workflow: undefined,
    })
  })
})

describe('getTicketForMcp の boardContext', () => {
  it('ボードのメンバーには設定済みのコンテキストを返す', async () => {
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow('## 前提') as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).toMatchObject({ boardContext: '## 前提' })
  })

  it('未設定なら項目ごと載せない', async () => {
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).not.toHaveProperty('boardContext')
  })

  it('ボードのメンバーでない利用者(承認者)には返さない', async () => {
    vi.mocked(assertTicketAccess).mockResolvedValue(access({ boardRole: null, canEdit: false, canDelete: false }))
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow('## 前提') as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).not.toHaveProperty('boardContext')
  })
})

describe('getTicketForMcp の mergeCompletion', () => {
  it('マージで自動完了するボードでは provider ごとの受け入れ条件の判定を返す', async () => {
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null, MERGE_ON) as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).toMatchObject({
      mergeCompletion: { github: { criteriaCheck: 'checkedOrReported' } },
    })
  })

  it('マージで自動完了しないボードでは項目ごと載せない', async () => {
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(
      ticketRow(null, [{ provider: 'github', completeOnMerge: false, mergeCriteriaCheck: 'checked' }]) as never,
    )

    expect(await getTicketForMcp(auth, TICKET_ID)).not.toHaveProperty('mergeCompletion')
  })

  it('ボードのメンバーでない利用者(承認者)には返さない', async () => {
    vi.mocked(assertTicketAccess).mockResolvedValue(access({ boardRole: null, canEdit: false, canDelete: false }))
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null, MERGE_ON) as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).not.toHaveProperty('mergeCompletion')
  })
})

describe('getTicketForMcp のボードノートの索引', () => {
  const INDEX = { boardKnowledge: ['deploy-flow: 本番デプロイの順序'], boardMemory: ['migrate-gotcha: 失敗する件'] }

  it('ボードのメンバーには索引とボードキーを返す', async () => {
    vi.mocked(findBoardNoteIndex).mockResolvedValue(INDEX)
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).toMatchObject({ ...INDEX, boardKey: 'ABC' })
    expect(findBoardNoteIndex).toHaveBeenCalledWith('board-1')
  })

  it('ボードのメンバーでない利用者(承認者)には返さない', async () => {
    vi.mocked(findBoardNoteIndex).mockResolvedValue(INDEX)
    vi.mocked(assertTicketAccess).mockResolvedValue(access({ boardRole: null, canEdit: false, canDelete: false }))
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    const result = await getTicketForMcp(auth, TICKET_ID)
    expect(result).not.toHaveProperty('boardKnowledge')
    expect(result).not.toHaveProperty('boardMemory')
    expect(findBoardNoteIndex).not.toHaveBeenCalled()
  })
})

describe('getTicketForMcp の Wiki スペースの索引', () => {
  const INDEX = { wikiSpaces: [{ key: 'DOCS', name: '開発ドキュメント', type: 'mixed' as const, canWrite: true }] }

  it('ボードのメンバーには、ボードに割り当てられたスペースを返す', async () => {
    vi.mocked(findBoardWikiSpaceIndex).mockResolvedValue(INDEX)
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).toMatchObject(INDEX)
    expect(findBoardWikiSpaceIndex).toHaveBeenCalledWith(auth.user, 'board-1')
  })

  it('読み取り専用の接続では、書き込めるスペースでも canWrite を false にする', async () => {
    vi.mocked(findBoardWikiSpaceIndex).mockResolvedValue(INDEX)
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    expect(await getTicketForMcp(patAuth({ readOnly: true }), TICKET_ID)).toMatchObject({
      wikiSpaces: [{ ...INDEX.wikiSpaces[0], canWrite: false }],
    })
  })

  it('ボードのメンバーでない利用者(承認者)には返さない', async () => {
    vi.mocked(findBoardWikiSpaceIndex).mockResolvedValue(INDEX)
    vi.mocked(assertTicketAccess).mockResolvedValue(access({ boardRole: null, canEdit: false, canDelete: false }))
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).not.toHaveProperty('wikiSpaces')
    expect(findBoardWikiSpaceIndex).not.toHaveBeenCalled()
  })
})

describe('getTicketForMcp の announcementEnabled', () => {
  it('アナウンスが Slack へ流れるボードなら、メンバーには true を返す', async () => {
    vi.mocked(isChannelNotifyEnabled).mockResolvedValue(true)
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).toMatchObject({ announcementEnabled: true })
    expect(isChannelNotifyEnabled).toHaveBeenCalledWith('board-1', 'announcement')
  })

  it('流れないボードでは項目ごと載せない', async () => {
    vi.mocked(isChannelNotifyEnabled).mockResolvedValue(false)
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).not.toHaveProperty('announcementEnabled')
  })

  it('アナウンスを投稿できないエージェントには返さない', async () => {
    vi.mocked(isChannelNotifyEnabled).mockResolvedValue(true)
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    expect(await getTicketForMcp(agentAuth(), TICKET_ID)).not.toHaveProperty('announcementEnabled')
    expect(isChannelNotifyEnabled).not.toHaveBeenCalled()
  })

  it('ボードのメンバーでない利用者(承認者)には返さない', async () => {
    vi.mocked(isChannelNotifyEnabled).mockResolvedValue(true)
    vi.mocked(assertTicketAccess).mockResolvedValue(access({ boardRole: null, canEdit: false, canDelete: false }))
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue(ticketRow(null) as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).not.toHaveProperty('announcementEnabled')
    expect(isChannelNotifyEnabled).not.toHaveBeenCalled()
  })
})

describe('getTicketForMcp のエージェントモード', () => {
  it('担当がエージェントなら agentMode / agentState を載せ、承認者かを canSetAgentMode で返す', async () => {
    vi.mocked(assertTicketAccess).mockResolvedValue(access({ assigneeIsAgent: true, canEditAgentMode: true }))
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue({
      ...ticketRow(null),
      agentMode: 'plan',
      agentState: 'planned',
    } as never)

    expect(await getTicketForMcp(auth, TICKET_ID)).toMatchObject({
      agentMode: 'plan',
      agentState: 'planned',
      canSetAgentMode: true,
    })
  })

  it('担当がエージェントでなければ agentMode / agentState / canSetAgentMode を載せない', async () => {
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue({
      ...ticketRow(null),
      agentMode: null,
      agentState: null,
    } as never)

    const ticket = await getTicketForMcp(auth, TICKET_ID)
    expect(ticket).not.toHaveProperty('agentMode')
    expect(ticket).not.toHaveProperty('agentState')
    expect(ticket).not.toHaveProperty('canSetAgentMode')
  })

  it('エージェントの接続には canSetAgentMode を載せない(set_agent_mode を持たないため)', async () => {
    vi.mocked(assertTicketAccess).mockResolvedValue(access({ assigneeIsAgent: true }))
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue({
      ...ticketRow(null),
      agentMode: 'auto',
      agentState: null,
    } as never)

    const ticket = await getTicketForMcp(agentAuth(), TICKET_ID)
    expect(ticket).toMatchObject({ agentMode: 'auto' })
    expect(ticket).not.toHaveProperty('canSetAgentMode')
  })

  it('エージェントモードを委任されたエージェントには、代理ユーザーが承認者かを canSetAgentMode で返す', async () => {
    vi.mocked(assertTicketAccess).mockResolvedValue(
      access({ assigneeIsAgent: true, assigneeId: 'agent-2', canEditAgentMode: false }),
    )
    vi.mocked(prisma.ticket.findUnique).mockResolvedValue({
      ...ticketRow(null),
      agentMode: null,
      agentState: null,
    } as never)
    vi.mocked(resolveHumanActor).mockResolvedValue({ id: 'proxy-1', role: null })
    vi.mocked(isAgentApprover).mockResolvedValue(true)

    const ticket = await getTicketForMcp(agentAuth({ delegations: ['agentMode'] }), TICKET_ID)

    expect(ticket).toMatchObject({ canSetAgentMode: true })
    expect(isAgentApprover).toHaveBeenCalledWith('proxy-1', 'agent-2')
  })
})
