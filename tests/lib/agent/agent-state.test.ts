/**
 * 処理状態の書き込み(agent-state.ts)の単体テスト
 *
 * 変更前の値をロックして読み、絞り込み(onlyFrom)に合う行だけを書き換え、変わった行だけをイベントに残すことを確かめる。
 */

import { writeAgentState } from '@/lib/agent/agent-state'
import { recordTicketEvents } from '@/lib/ticket-event/ticket-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/ticket-event/ticket-event', () => ({ recordTicketEvents: vi.fn() }))

const AT = new Date('2026-12-01T00:00:00Z')

const tx = {
  $queryRaw: vi.fn(),
  ticket: { updateMany: vi.fn() },
}

const rows = (...states: [string, string | null][]) =>
  tx.$queryRaw.mockResolvedValueOnce(states.map(([id, agentState]) => ({ id, boardId: 'b1', agentState })))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('writeAgentState', () => {
  it('行をロックして変更前の値を読み、書き換えた行の変化をイベントに残す', async () => {
    rows(['t1', 'queued'])

    expect(
      await writeAgentState(tx as never, { ticketIds: ['t1'] }, 'planned', {
        at: AT,
        actorId: 'a1',
        awaitingDecision: true,
      }),
    ).toEqual(['t1'])
    expect((tx.$queryRaw.mock.calls[0][0] as string[]).join('?')).toContain('FOR UPDATE')
    // 返答待ちへ入るときは返答待ちの起点(agentStateAt)も書く
    expect(tx.ticket.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['t1'] } },
      data: { agentState: 'planned', agentStateAt: AT },
    })
    expect(recordTicketEvents).toHaveBeenCalledWith(tx, [
      {
        kind: 'agent_state_changed',
        ticketId: 't1',
        boardId: 'b1',
        actorId: 'a1',
        before: 'queued',
        after: 'planned',
        awaitingDecision: true,
      },
    ])
  })

  it('自動差し戻しで planned に戻ったときは、判断待ちにしない', async () => {
    rows(['t1', 'done'])

    await writeAgentState(tx as never, { ticketIds: ['t1'] }, 'planned', { at: AT, actorId: null })

    expect(recordTicketEvents).toHaveBeenCalledWith(tx, [
      expect.objectContaining({ before: 'done', after: 'planned', awaitingDecision: false }),
    ])
  })

  it('onlyFrom に合わない行は書き換えず、イベントも残さない', async () => {
    rows(['t1', 'running'], ['t2', 'done'], ['t3', null])

    expect(
      await writeAgentState(tx as never, { ticketIds: ['t1', 't2', 't3'], onlyFrom: ['running'] }, 'failed', {
        at: AT,
        actorId: null,
      }),
    ).toEqual(['t1'])
    // 実行の失敗では返答待ちの起点を動かさない
    expect(tx.ticket.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['t1'] } }, data: { agentState: 'failed' } })
    expect(vi.mocked(recordTicketEvents).mock.calls[0][1]).toEqual([
      expect.objectContaining({ ticketId: 't1', actorId: null, before: 'running', after: 'failed' }),
    ])
  })

  it('合う行が無ければ何も書かない', async () => {
    rows(['t1', 'done'])

    expect(
      await writeAgentState(tx as never, { ticketIds: ['t1'], onlyFrom: ['running'] }, 'failed', {
        at: AT,
        actorId: null,
      }),
    ).toEqual([])
    expect(tx.ticket.updateMany).not.toHaveBeenCalled()
    expect(recordTicketEvents).not.toHaveBeenCalled()
  })

  it('同じ状態への書き込みは時刻だけを更新し、イベントは残さない', async () => {
    rows(['t1', 'planned'])

    await writeAgentState(tx as never, { ticketIds: ['t1'] }, 'planned', { at: AT, actorId: 'u1' })

    expect(tx.ticket.updateMany).toHaveBeenCalledTimes(1)
    expect(recordTicketEvents).toHaveBeenCalledWith(tx, [])
  })

  it.each(['planned', 'done', 'queued', null] as const)('%s へ移すときは返答待ちの起点の時刻も書く', async (state) => {
    rows(['t1', 'running'])

    await writeAgentState(tx as never, { ticketIds: ['t1'] }, state, { at: AT, actorId: 'u1' })

    expect(tx.ticket.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['t1'] } },
      data: { agentState: state, agentStateAt: AT },
    })
  })

  it.each(['running', 'failed', 'skipped'] as const)(
    '%s へ移すときは時刻を残す(revise の実行中・再実行で、返答待ちの間の返信を拾えるように)',
    async (state) => {
      rows(['t1', 'planned'])

      await writeAgentState(tx as never, { ticketIds: ['t1'] }, state, { at: AT, actorId: 'u1' })

      expect(tx.ticket.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['t1'] } }, data: { agentState: state } })
    },
  )

  it('ほかの項目も処理状態と同じ 1 回の更新で書く', async () => {
    rows(['t1', 'done'])

    await writeAgentState(tx as never, { ticketIds: ['t1'] }, 'planned', {
      at: AT,
      actorId: null,
      data: { agentAutoReviseCount: { increment: 1 } },
    })

    expect(tx.ticket.updateMany).toHaveBeenCalledTimes(1)
    expect(tx.ticket.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['t1'] } },
      data: { agentAutoReviseCount: { increment: 1 }, agentState: 'planned', agentStateAt: AT },
    })
  })

  it('対象が空なら DB に触れない', async () => {
    expect(await writeAgentState(tx as never, { ticketIds: [] }, 'failed', { at: AT, actorId: null })).toEqual([])
    expect(tx.$queryRaw).not.toHaveBeenCalled()
  })
})
