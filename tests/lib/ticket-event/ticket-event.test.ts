/**
 * チケットのイベントの記録(ticket-event.ts)の単体テスト
 */

import { recordTicketEvents } from '@/lib/ticket-event/ticket-event'
import { signalTicketEvents } from '@/lib/ticket-event/ticket-event-signal'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/ticket-event/ticket-event-signal', () => ({ signalTicketEvents: vi.fn() }))

const tx = { ticketEvent: { createMany: vi.fn() } }

beforeEach(() => {
  vi.clearAllMocks()
})

describe('recordTicketEvents', () => {
  it('省略した値は null で埋めて 1 文で書き、購読者へ合図する', async () => {
    await recordTicketEvents(tx as never, [
      { kind: 'created', ticketId: 't1', boardId: 'b1', actorId: 'u1', after: 'todo' },
      { kind: 'commented', ticketId: 't1', boardId: 'b1', actorId: 'u1', after: null, commentId: 'c1' },
    ])

    expect(tx.ticketEvent.createMany).toHaveBeenCalledWith({
      data: [
        { kind: 'created', ticketId: 't1', boardId: 'b1', actorId: 'u1', before: null, after: 'todo', commentId: null },
        { kind: 'commented', ticketId: 't1', boardId: 'b1', actorId: 'u1', before: null, after: null, commentId: 'c1' },
      ],
    })
    expect(signalTicketEvents).toHaveBeenCalledTimes(1)
  })

  it('記録するものが無ければ書かず、合図もしない', async () => {
    await recordTicketEvents(tx as never, [])

    expect(tx.ticketEvent.createMany).not.toHaveBeenCalled()
    expect(signalTicketEvents).not.toHaveBeenCalled()
  })
})
