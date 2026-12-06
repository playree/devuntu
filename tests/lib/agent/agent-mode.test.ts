/** エージェントモードの変更: 担当エージェントの承認者だけが変えられ、理由が分かるエラーを返す */

import { setTicketAgentMode } from '@/lib/agent/agent-mode'
import { getTicketAccess, type TicketAccess } from '@/lib/board/board-access'
import { ClientError, INVALID_OPERATION } from '@/lib/error'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/board/board-access', () => ({ getTicketAccess: vi.fn() }))

const TICKET_ID = '0195c1e0-0000-7000-8000-0000000000aa'
const AGENT = '0195c1e0-0000-7000-8000-0000000000a9'
const actor = { id: 'u1' }

const tx = { ticket: { updateMany: vi.fn(), count: vi.fn() } }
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
  ...override,
})

const call = (mode: 'plan' | 'auto' | null) => setTicketAgentMode(actor, TICKET_ID, mode, tx as never)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getTicketAccess).mockResolvedValue(access())
  tx.ticket.updateMany.mockResolvedValue({ count: 1 })
  tx.ticket.count.mockResolvedValue(0)
})

describe('setTicketAgentMode', () => {
  it('承認者なら、判定した担当者を条件にしてモードを変える(処理状態は残す)', async () => {
    expect(await call('auto')).toEqual({ id: TICKET_ID, agentMode: 'auto' })
    expect(getTicketAccess).toHaveBeenCalledWith(actor, TICKET_ID, tx)
    expect(tx.ticket.updateMany).toHaveBeenCalledWith({
      where: { ...target, OR: [{ agentMode: null }, { agentMode: { not: 'auto' } }] },
      data: { agentMode: 'auto' },
    })
  })

  it('null に戻すと処理状態も消す(モードが無くても、解除後に終わった実行の処理状態が残っていれば消す)', async () => {
    await call(null)
    expect(tx.ticket.updateMany).toHaveBeenCalledWith({
      where: { ...target, OR: [{ agentMode: { not: null } }, { agentState: { not: null } }] },
      data: { agentMode: null, agentState: null, agentStateAt: expect.any(Date) },
    })
  })

  it.each(['auto', null] as const)('同じモード(%s)なら書き込まず成功する', async (mode) => {
    tx.ticket.updateMany.mockResolvedValue({ count: 0 })
    tx.ticket.count.mockResolvedValue(1)

    await expect(call(mode)).resolves.toEqual({ id: TICKET_ID, agentMode: mode })
    expect(tx.ticket.count).toHaveBeenCalledWith({ where: { ...target, agentMode: mode } })
  })

  it('見えないチケットは理由を出さずに弾く', async () => {
    vi.mocked(getTicketAccess).mockResolvedValue(null)
    await expect(call('plan')).rejects.toThrow('Invalid Operation')
    expect(tx.ticket.updateMany).not.toHaveBeenCalled()
  })

  it('担当がエージェントでなければ、その旨のエラーにする', async () => {
    vi.mocked(getTicketAccess).mockResolvedValue(access({ assigneeIsAgent: false, canEditAgentMode: false }))
    await expect(call('plan')).rejects.toThrow(/assigned to an agent/)
    expect(tx.ticket.updateMany).not.toHaveBeenCalled()
  })

  it('承認者でなければ、承認者だけが変えられる旨のエラーにする(画面向けの errorType は従来のまま)', async () => {
    vi.mocked(getTicketAccess).mockResolvedValue(access({ canEditAgentMode: false }))
    const error = await call('plan').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ClientError)
    expect((error as ClientError).errorType).toBe(INVALID_OPERATION)
    expect((error as ClientError).message).toMatch(/approvers of the assigned agent/)
  })

  it('確認の後に担当者が替わっていれば更新しない', async () => {
    tx.ticket.updateMany.mockResolvedValue({ count: 0 })
    await expect(call('plan')).rejects.toThrow(ClientError)
  })
})
