/** create_ticket の agentMode と set_agent_mode: 判定は setTicketAgentMode に任せ、作成と同じトランザクションで付ける */

import { setTicketAgentMode } from '@/lib/agent/agent-mode'
import { requireDelegateIfAgent } from '@/lib/agent/agent-proxy'
import { ClientError } from '@/lib/error'
import { createTicketForMcp, setAgentModeForMcp } from '@/lib/mcp/mcp-ticket'
import { prisma } from '@/lib/prisma'
import { insertTicket } from '@/lib/ticket/ticket-mutation'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { agentAuth, oauthAuth } from '../../helpers/resource-auth'

const fakeTx = vi.hoisted(() => ({ marker: 'tx' }))

vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({}, { tx: fakeTx }))
vi.mock('@/lib/board/board-access', () => ({
  assertBoardAccess: vi.fn(),
  assertTicketAccess: vi.fn(),
  findTicketIdByDisplayId: vi.fn(async () => TICKET_ID),
  getAccessibleBoardIds: vi.fn(),
}))
vi.mock('@/lib/ticket/ticket-mutation', () => ({ insertTicket: vi.fn(async () => ({ id: TICKET_ID })) }))
vi.mock('@/lib/agent/agent-mode', () => ({ setTicketAgentMode: vi.fn() }))
vi.mock('@/lib/agent/agent-proxy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/agent-proxy')>()),
  requireDelegateIfAgent: vi.fn(),
}))
vi.mock('@/lib/mcp/mcp-board', () => ({ resolveBoardId: vi.fn(async () => BOARD_ID) }))

const auth = oauthAuth()
const BOARD_ID = '0195c1e0-0000-7000-8000-000000000001'
const TICKET_ID = '0195c1e0-0000-7000-8000-0000000000aa'
const AGENT = '0195c1e0-0000-7000-8000-0000000000a9'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('createTicketForMcp: agentMode', () => {
  it('作成したチケットへ同じトランザクションでエージェントモードを付ける', async () => {
    await createTicketForMcp(auth, { boardId: 'ABC', title: 'A', status: 'todo', assigneeId: AGENT, agentMode: 'auto' })

    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(insertTicket).toHaveBeenCalledWith(fakeTx, auth.user, expect.objectContaining({ assigneeId: AGENT }))
    expect(insertTicket).toHaveBeenCalledWith(fakeTx, auth.user, expect.not.objectContaining({ agentMode: 'auto' }))
    expect(setTicketAgentMode).toHaveBeenCalledWith(auth.user, TICKET_ID, 'auto', fakeTx, undefined)
    expect(requireDelegateIfAgent).toHaveBeenCalledWith(auth, 'agentMode', fakeTx)
  })

  it('指定しなければエージェントモードには触れない', async () => {
    await createTicketForMcp(auth, { boardId: 'ABC', title: 'A', status: 'todo', assigneeId: AGENT })

    expect(setTicketAgentMode).not.toHaveBeenCalled()
  })

  it('付けられなければ作成ごと失敗させる(例外をトランザクションの外へ伝える)', async () => {
    vi.mocked(setTicketAgentMode).mockRejectedValueOnce(new ClientError('INVALID_OPERATION', 'not approver'))

    await expect(
      createTicketForMcp(auth, { boardId: 'ABC', title: 'A', status: 'todo', assigneeId: AGENT, agentMode: 'plan' }),
    ).rejects.toThrow('not approver')
  })
})

describe('setAgentModeForMcp', () => {
  it('表示IDを解決して setTicketAgentMode へ渡す', async () => {
    vi.mocked(setTicketAgentMode).mockResolvedValueOnce({ id: TICKET_ID, agentMode: null })

    expect(await setAgentModeForMcp(auth, 'ABC-1', null)).toEqual({ id: TICKET_ID, agentMode: null })
    expect(setTicketAgentMode).toHaveBeenCalledWith(auth.user, TICKET_ID, null, fakeTx, undefined)
  })
})

describe('エージェントの代理', () => {
  const agent = agentAuth({ delegations: ['agentMode'] })
  const proxy = { id: 'proxy-1', role: null }

  it('set_agent_mode は代理ユーザーを同じトランザクションで引き直して渡す', async () => {
    vi.mocked(requireDelegateIfAgent).mockResolvedValue(proxy)

    await setAgentModeForMcp(agent, 'ABC-1', 'plan')

    expect(requireDelegateIfAgent).toHaveBeenCalledWith(agent, 'agentMode', fakeTx)
    expect(setTicketAgentMode).toHaveBeenCalledWith(agent.user, TICKET_ID, 'plan', fakeTx, proxy)
  })

  it('create_ticket の agentMode も代理ユーザーで判定する', async () => {
    vi.mocked(requireDelegateIfAgent).mockResolvedValue(proxy)

    await createTicketForMcp(agent, {
      boardId: 'ABC',
      title: 'A',
      status: 'todo',
      assigneeId: AGENT,
      agentMode: 'auto',
    })

    expect(setTicketAgentMode).toHaveBeenCalledWith(agent.user, TICKET_ID, 'auto', fakeTx, proxy)
  })

  it('委任が使えなければ変えない', async () => {
    vi.mocked(requireDelegateIfAgent).mockRejectedValue(new ClientError('INVALID_OPERATION', 'delegation'))

    await expect(setAgentModeForMcp(agent, 'ABC-1', 'plan')).rejects.toThrow('delegation')
    expect(setTicketAgentMode).not.toHaveBeenCalled()
  })
})
