/** エージェントモードの変更: 担当エージェントの承認者だけが変えられ、理由が分かるエラーを返す */

import type { AgentTaskMode, AgentTaskState } from '@/generated/prisma/enums'
import { lockAgentApprover } from '@/lib/agent/agent-approver'
import { setTicketAgentMode } from '@/lib/agent/agent-mode'
import { writeAgentState } from '@/lib/agent/agent-state'
import { pickAgentTasks } from '@/lib/agent/agent-task'
import { getTicketAccess, type TicketAccess } from '@/lib/board/board-access'
import { findWaitingTicketIds } from '@/lib/board/ticket-sequence'
import { ClientError, INVALID_OPERATION } from '@/lib/error'
import { prisma } from '@/lib/prisma'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/board/board-access', () => ({ getTicketAccess: vi.fn() }))
vi.mock('@/lib/board/ticket-sequence', () => ({ findWaitingTicketIds: vi.fn() }))
vi.mock('@/lib/agent/agent-approver', () => ({ lockAgentApprover: vi.fn() }))
vi.mock('@/lib/agent/agent-state', () => ({ writeAgentState: vi.fn() }))
vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({ ticket: ['findMany'] }))

const TICKET_ID = '0195c1e0-0000-7000-8000-0000000000aa'
const AGENT = '0195c1e0-0000-7000-8000-0000000000a9'
const actor = { id: 'u1' }

const tx = {
  $queryRaw: vi.fn(),
  ticket: { findUnique: vi.fn(), update: vi.fn() },
  ticketActivity: { createMany: vi.fn() },
}
const target = { id: TICKET_ID, assigneeId: AGENT, assignee: { isAgent: true } }

const access = (override: Partial<TicketAccess> = {}): TicketAccess => ({
  canView: true,
  canEdit: false,
  canDelete: false,
  canEditAgentMode: true,
  ticketId: TICKET_ID,
  boardId: 'board-1',
  boardKind: 'team',
  createdById: 'u2',
  assigneeId: AGENT,
  assigneeIsAgent: true,
  status: 'todo',
  boardRole: null,
  archived: false,
  ...override,
})

const call = (mode: 'plan' | 'auto' | null, onBehalfOf?: { id: string; role: null }) =>
  setTicketAgentMode(actor, TICKET_ID, mode, tx as never, onBehalfOf)

const current = (agentMode: AgentTaskMode | null, agentState: AgentTaskState | null) =>
  tx.ticket.findUnique.mockResolvedValue({ agentMode, agentState })

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(getTicketAccess).mockResolvedValue(access())
  current(null, null)
})

describe('setTicketAgentMode', () => {
  it('承認者なら、判定した担当者を条件にしてモードを変える(処理状態は残す)', async () => {
    current('plan', 'running')
    expect(await call('auto')).toEqual({ id: TICKET_ID, agentMode: 'auto' })
    expect(getTicketAccess).toHaveBeenCalledWith(actor, TICKET_ID, tx)
    expect(tx.ticket.update).toHaveBeenCalledWith({
      where: target,
      data: { agentMode: 'auto' },
      select: { id: true },
    })
    expect(writeAgentState).not.toHaveBeenCalled()
  })

  it('plan の返信待ちから auto に切り替えると、次の待ち行列では execute になる', async () => {
    current('plan', 'planned')
    const written: Record<string, unknown> = {}
    tx.ticket.update.mockImplementation(async ({ data }) => {
      Object.assign(written, data)
      return { id: TICKET_ID }
    })
    vi.mocked(writeAgentState).mockImplementation(async (_tx, { ticketIds }, agentState) => {
      Object.assign(written, { agentState })
      return ticketIds
    })
    vi.mocked(findWaitingTicketIds).mockResolvedValue(new Set())

    await call('auto')
    vi.mocked(prisma.ticket.findMany).mockResolvedValue([
      { id: TICKET_ID, number: 1, title: '確認', board: { key: 'AB' }, ...written },
    ] as never)

    expect(tx.ticket.update).toHaveBeenCalledWith(expect.objectContaining({ data: { agentMode: 'auto' } }))
    expect(writeAgentState).toHaveBeenCalledWith(tx, { ticketIds: [TICKET_ID] }, 'queued', {
      at: expect.any(Date),
      actorId: actor.id,
    })
    expect(await pickAgentTasks({ userId: AGENT } as never)).toMatchObject([
      { ticketId: TICKET_ID, mode: 'auto', action: 'execute', state: 'queued' },
    ])
  })

  it.each(['auto', null] as const)('モードが %s でも null を指定すると処理状態を消す', async (mode) => {
    current(mode, 'done')
    await call(null)
    expect(tx.ticket.update).toHaveBeenCalledWith({ where: target, data: { agentMode: null }, select: { id: true } })
    expect(writeAgentState).toHaveBeenCalledWith(tx, { ticketIds: [TICKET_ID] }, null, {
      at: expect.any(Date),
      actorId: actor.id,
    })
  })

  it.each(['auto', null] as const)('同じモード(%s)なら書き込まず成功する', async (mode) => {
    current(mode, mode === 'auto' ? 'planned' : null)
    await expect(call(mode)).resolves.toEqual({ id: TICKET_ID, agentMode: mode })
    expect(tx.ticket.update).not.toHaveBeenCalled()
  })

  it('見えないチケットは理由を出さずに弾く', async () => {
    vi.mocked(getTicketAccess).mockResolvedValue(null)
    await expect(call('plan')).rejects.toThrow('Invalid Operation')
    expect(tx.ticket.update).not.toHaveBeenCalled()
  })

  it('担当がエージェントでなければ、その旨のエラーにする', async () => {
    vi.mocked(getTicketAccess).mockResolvedValue(access({ assigneeIsAgent: false, canEditAgentMode: false }))
    await expect(call('plan')).rejects.toThrow(/assigned to an agent/)
    expect(tx.ticket.update).not.toHaveBeenCalled()
  })

  it('承認者でなければ、承認者だけが変えられる旨のエラーにする(画面向けの errorType は従来のまま)', async () => {
    vi.mocked(getTicketAccess).mockResolvedValue(access({ canEditAgentMode: false }))
    const error = await call('plan').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ClientError)
    expect((error as ClientError).errorType).toBe(INVALID_OPERATION)
    expect((error as ClientError).message).toMatch(/approvers of the assigned agent/)
  })

  it('確認の後に担当者が替わっていれば更新しない', async () => {
    tx.ticket.findUnique.mockResolvedValue(null)
    await expect(call('plan')).rejects.toThrow(ClientError)
    expect(tx.ticket.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: target }))
    expect(tx.ticket.update).not.toHaveBeenCalled()
  })

  it('モードを変えたら変更履歴に前後の値を残す。処理状態だけを消したときは残さない', async () => {
    current('plan', 'running')
    await call('auto')
    expect(tx.ticketActivity.createMany).toHaveBeenCalledWith({
      data: [
        {
          ticketId: TICKET_ID,
          actorId: actor.id,
          onBehalfOfId: null,
          source: 'user',
          field: 'agentMode',
          before: 'plan',
          after: 'auto',
        },
      ],
    })

    tx.ticketActivity.createMany.mockClear()
    current(null, 'done')
    await call(null)
    expect(tx.ticketActivity.createMany).not.toHaveBeenCalled()
  })

  describe('エージェントの代理', () => {
    const proxy = { id: 'proxy-1', role: null }

    it('閲覧はエージェントで、承認者は代理ユーザーで判定し、履歴に代理ユーザーを残す', async () => {
      vi.mocked(getTicketAccess).mockResolvedValue(access({ boardRole: 'member', canEditAgentMode: false }))
      vi.mocked(lockAgentApprover).mockResolvedValue(true)

      await call('plan', proxy)

      expect(getTicketAccess).toHaveBeenCalledWith(actor, TICKET_ID, tx)
      expect(lockAgentApprover).toHaveBeenCalledWith(tx, proxy.id, AGENT)
      expect(tx.ticketActivity.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ actorId: actor.id, onBehalfOfId: proxy.id, field: 'agentMode', after: 'plan' }),
        ],
      })
    })

    it('代理ユーザーが承認者でなければ変えない', async () => {
      vi.mocked(lockAgentApprover).mockResolvedValue(false)
      await expect(call('plan', proxy)).rejects.toThrow(/approvers of the assigned agent/)
      expect(tx.ticket.update).not.toHaveBeenCalled()
    })

    it('エージェントが閲覧できないチケットは、代理ユーザーが承認者でも変えない', async () => {
      vi.mocked(getTicketAccess).mockResolvedValue(access({ canView: false }))
      vi.mocked(lockAgentApprover).mockResolvedValue(true)
      await expect(call('plan', proxy)).rejects.toThrow('Invalid Operation')
      expect(tx.ticket.update).not.toHaveBeenCalled()
    })

    it('アーカイブ済みのボードでは変えない', async () => {
      vi.mocked(getTicketAccess).mockResolvedValue(access({ archived: true }))
      vi.mocked(lockAgentApprover).mockResolvedValue(true)
      await expect(call('plan', proxy)).rejects.toThrow(/approvers of the assigned agent/)
      expect(lockAgentApprover).not.toHaveBeenCalled()
    })
  })
})
