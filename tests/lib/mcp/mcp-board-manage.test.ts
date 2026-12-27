/** ボードの作成・設定の MCP ツール(入力の正規化・同意の確認・権限関数への委譲) */

import { requireDelegate } from '@/lib/agent/agent-proxy'
import { createTeamBoard } from '@/lib/board/board'
import { assertBoardAccess } from '@/lib/board/board-access'
import { patchBoardSettings } from '@/lib/board/board-setting'
import { ClientError } from '@/lib/error'
import { resolveBoardId } from '@/lib/mcp/mcp-board'
import {
  BOARD_CONTEXT_APPROVAL_REQUIRED,
  createBoardForMcp,
  registerCreateBoardTool,
  registerUpdateBoardTool,
  updateBoardForMcp,
} from '@/lib/mcp/mcp-board-manage'
import { prisma } from '@/lib/prisma'
import { PRIVATE_BOARD_NAME } from '@/lib/ticket/ticket-id'
import { boardVisibleWhere } from '@/lib/ticket/ticket-permission'
import { McpServer } from '@modelcontextprotocol/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { connectMcpServer, jsonOf } from '../../helpers/mcp-client'
import { agentAuth, oauthAuth } from '../../helpers/resource-auth'

vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({ board: ['findUnique'] }))
vi.mock('@/lib/board/board', () => ({ createTeamBoard: vi.fn() }))
vi.mock('@/lib/board/board-setting', () => ({ patchBoardSettings: vi.fn() }))
vi.mock('@/lib/mcp/mcp-board', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/mcp-board')>()),
  resolveBoardId: vi.fn(),
}))
vi.mock('@/lib/agent/agent-proxy', () => ({ requireDelegate: vi.fn() }))
vi.mock('@/lib/board/board-access', () => ({ assertBoardAccess: vi.fn() }))

const BOARD_ID = '0195c1e0-0000-7000-8000-0000000000bb'
const auth = oauthAuth()

const CREATED = {
  id: BOARD_ID,
  key: 'NEW',
  name: '新ボード',
  tags: [{ id: 'tag-1', name: '不具合', color: 'orange' as const }],
}

const PROXY = { id: 'proxy-1', role: null }

const connect = async (as = auth) => {
  const server = new McpServer({ name: 'test', version: '1.0.0' })
  registerCreateBoardTool(server, as)
  registerUpdateBoardTool(server, as)
  return connectMcpServer(server)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(createTeamBoard).mockImplementation(async (_actor, _input, opts) => {
    await opts?.resolveDelegate?.(prisma)
    return CREATED
  })
  vi.mocked(patchBoardSettings).mockImplementation(async (_actor, _id, _input, opts) => {
    await opts?.resolveDelegate?.(prisma)
  })
  vi.mocked(resolveBoardId).mockResolvedValue(BOARD_ID)
  vi.mocked(prisma.board.findUnique).mockResolvedValue({
    name: '旧名',
    kind: 'team',
    key: 'ABC',
    description: '旧説明',
    aiContext: null,
  } as never)
})

describe('create_board', () => {
  it('キーを大文字へ寄せ、タグの色は既定で gray にして作成者の権限で作る', async () => {
    const result = await (
      await connect()
    ).callTool({
      name: 'create_board',
      arguments: {
        name: '新ボード',
        key: 'new',
        boardContext: '## 前提',
        tags: [{ name: '不具合', color: 'orange' }, { name: '改善' }],
      },
    })

    expect(createTeamBoard).toHaveBeenCalledWith(
      auth.user,
      {
        name: '新ボード',
        key: 'NEW',
        description: undefined,
        aiContext: '## 前提',
        tags: [
          { name: '不具合', color: 'orange' },
          { name: '改善', color: 'gray' },
        ],
      },
      undefined,
    )
    expect(requireDelegate).not.toHaveBeenCalled()
    expect(jsonOf(result)).toEqual({ ...CREATED, url: expect.stringContaining(`/boards/${BOARD_ID}`) })
  })

  it('同名のタグ・予約キー(PRV)は理由を英文で返して拒否する', async () => {
    const client = await connect()
    const duplicated = await client.callTool({
      name: 'create_board',
      arguments: { name: '新ボード', key: 'NEW', tags: [{ name: 'a' }, { name: 'a' }] },
    })
    const reserved = await client.callTool({ name: 'create_board', arguments: { name: '新ボード', key: 'prv1' } })

    expect(duplicated.isError).toBe(true)
    expect(duplicated.content).toEqual([
      expect.objectContaining({ text: expect.stringContaining('Tag names must be unique') }),
    ])
    expect(reserved.isError).toBe(true)
    expect(reserved.content).toEqual([
      expect.objectContaining({
        text: expect.stringContaining('Keys starting with PRV are reserved by the system. Choose another key'),
      }),
    ])
    expect(createTeamBoard).not.toHaveBeenCalled()
  })

  it('作ったボードの URL を添えて返す', async () => {
    expect(await createBoardForMcp(auth, { name: '新ボード', key: 'NEW' })).toMatchObject({
      id: BOARD_ID,
      url: expect.stringContaining(`/boards/${BOARD_ID}`),
    })
  })
})

describe('updateBoardForMcp', () => {
  it('渡した項目だけを patchBoardSettings へ渡す(キーや渡していない項目は書かない)', async () => {
    await updateBoardForMcp(auth, { boardId: 'ABC', name: '新名' })

    expect(resolveBoardId).toHaveBeenCalledWith('ABC')
    expect(patchBoardSettings).toHaveBeenCalledWith(
      auth.user,
      BOARD_ID,
      { name: '新名', description: undefined, aiContext: undefined },
      undefined,
    )
  })

  it('説明は空文字で消せる', async () => {
    await updateBoardForMcp(auth, { boardId: 'ABC', description: '' })

    expect(patchBoardSettings).toHaveBeenCalledWith(
      auth.user,
      BOARD_ID,
      expect.objectContaining({ description: '' }),
      undefined,
    )
  })

  it('boardContext は userApproved が無ければ、他の項目も書かずにエラーにする', async () => {
    const result = updateBoardForMcp(auth, { boardId: 'ABC', name: '新名', boardContext: '## 前提' })
    await expect(result).rejects.toThrow(/userApproved=true/)
    await expect(result).rejects.toMatchObject({ errorType: BOARD_CONTEXT_APPROVAL_REQUIRED })

    expect(patchBoardSettings).not.toHaveBeenCalled()
  })

  it('boardContext は userApproved: true なら渡し、更新後の値を返す', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValue({
      name: '旧名',
      key: 'ABC',
      description: null,
      aiContext: '## 前提',
    } as never)

    const result = await updateBoardForMcp(auth, { boardId: 'ABC', boardContext: '## 前提', userApproved: true })

    expect(patchBoardSettings).toHaveBeenCalledWith(
      auth.user,
      BOARD_ID,
      { name: undefined, description: undefined, aiContext: '## 前提' },
      undefined,
    )
    expect(result).toEqual({
      id: BOARD_ID,
      key: 'ABC',
      name: '旧名',
      description: '',
      boardContext: '## 前提',
      url: expect.stringContaining(`/boards/${BOARD_ID}`),
    })
  })

  it('プライベートボードの名前は内部の値ではなく Private で返す', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValue({
      name: PRIVATE_BOARD_NAME,
      kind: 'private',
      key: 'PRV1',
      description: null,
      aiContext: '## 前提',
    } as never)

    expect(
      await updateBoardForMcp(auth, { boardId: 'PRV1', boardContext: '## 前提', userApproved: true }),
    ).toMatchObject({ key: 'PRV1', name: 'Private' })
  })

  it('ボードの閲覧権限が無い管理者には更新成功時に ID と URL だけを返す', async () => {
    const admin = oauthAuth({ user: { id: 'admin-1', role: 'admin' } })
    vi.mocked(prisma.board.findUnique).mockResolvedValueOnce(null)

    await expect(updateBoardForMcp(admin, { boardId: 'ABC', name: '新名' })).resolves.toEqual({
      id: BOARD_ID,
      url: expect.stringContaining(`/boards/${BOARD_ID}`),
    })
    expect(patchBoardSettings).toHaveBeenCalledWith(
      admin.user,
      BOARD_ID,
      expect.objectContaining({ name: '新名' }),
      undefined,
    )
    expect(prisma.board.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: BOARD_ID, AND: boardVisibleWhere(admin.user.id) } }),
    )
  })

  it('変更する項目が 1 つも無ければエラーにする', async () => {
    await expect(updateBoardForMcp(auth, { boardId: 'ABC', userApproved: true })).rejects.toThrow(ClientError)
    expect(resolveBoardId).not.toHaveBeenCalled()
  })

  it('権限の判定は画面と同じ判定を通す patchBoardSettings に任せ、その例外をそのまま返す', async () => {
    vi.mocked(patchBoardSettings).mockRejectedValueOnce(new ClientError('INVALID_OPERATION'))

    await expect(updateBoardForMcp(auth, { boardId: 'ABC', name: '新名' })).rejects.toThrow(ClientError)
  })
})

describe('エージェントの代理', () => {
  const agent = agentAuth({ delegations: ['createBoard', 'manageBoard'] })

  it('create_board は代理ユーザーの確認を作成処理に渡す', async () => {
    vi.mocked(requireDelegate).mockResolvedValue(PROXY)

    await createBoardForMcp(agent, { name: '新ボード', key: 'NEW', boardContext: '## 前提' })

    expect(requireDelegate).toHaveBeenCalledWith(agent, 'createBoard', prisma)
    expect(createTeamBoard).toHaveBeenCalledWith(agent.user, expect.objectContaining({ aiContext: '## 前提' }), {
      resolveDelegate: expect.any(Function),
    })
  })

  it('委任が使えなければ作らない', async () => {
    vi.mocked(requireDelegate).mockRejectedValue(new ClientError('INVALID_OPERATION', 'delegation'))

    await expect(createBoardForMcp(agent, { name: '新ボード', key: 'NEW' })).rejects.toThrow(ClientError)
    expect(requireDelegate).toHaveBeenCalledWith(agent, 'createBoard', prisma)
  })

  it('update_board はエージェントの閲覧を確かめ、代理ユーザーの権限で更新する(userApproved は不要)', async () => {
    vi.mocked(requireDelegate).mockResolvedValue(PROXY)

    await updateBoardForMcp(agent, { boardId: 'ABC', boardContext: '## 前提' })

    expect(requireDelegate).toHaveBeenCalledWith(agent, 'manageBoard', prisma)
    expect(assertBoardAccess).toHaveBeenCalledWith(agent.user, BOARD_ID, 'view', prisma)
    expect(patchBoardSettings).toHaveBeenCalledWith(
      agent.user,
      BOARD_ID,
      expect.objectContaining({ aiContext: '## 前提' }),
      { resolveDelegate: expect.any(Function) },
    )
  })

  it('エージェントが閲覧できないボードは、代理ユーザーが owner でも更新しない', async () => {
    vi.mocked(requireDelegate).mockResolvedValue(PROXY)
    vi.mocked(assertBoardAccess).mockRejectedValueOnce(new ClientError('INVALID_OPERATION'))

    await expect(updateBoardForMcp(agent, { boardId: 'ABC', name: '新名' })).rejects.toThrow(ClientError)
    expect(requireDelegate).not.toHaveBeenCalled()
    expect(prisma.board.findUnique).not.toHaveBeenCalled()
  })

  it('エージェント向けの update_board は userApproved を受け付けない', async () => {
    const client = await connect(agent)
    const { tools } = await client.listTools()
    const update = tools.find((tool) => tool.name === 'update_board')

    expect(update?.inputSchema.properties).not.toHaveProperty('userApproved')
    expect(update?.description).toContain('on behalf of your proxy user')
  })
})
