/** マージによる自動完了の保留済みの判定(hasMergeHeld)と、履歴の一覧(listTicketActivities) */

import { prisma } from '@/lib/prisma'
import { hasMergeHeld, listTicketActivities } from '@/lib/ticket/ticket-activity'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () =>
  (await import('../../helpers/prisma')).mockPrisma({ ticketActivity: ['findFirst', 'findMany'] }),
)

const PR = 'owner/repo#12'
const findFirst = vi.mocked(prisma.ticketActivity.findFirst)

/** 1回目: 同じ PR の保留 / 2回目: 最新のステータス変更・保留 */
const mockActivities = (samePullRequest: boolean, latestField: 'status' | 'mergeHeld' | null) =>
  findFirst
    .mockResolvedValueOnce((samePullRequest ? { id: 'a1' } : null) as never)
    .mockResolvedValueOnce((latestField ? { field: latestField } : null) as never)

beforeEach(() => {
  findFirst.mockReset()
})

describe('hasMergeHeld', () => {
  it('同じ PR / MR で保留した記録があれば保留済み', async () => {
    mockActivities(true, 'status')

    expect(await hasMergeHeld(prisma as never, 't1', PR)).toBe(true)
    expect(findFirst).toHaveBeenCalledWith({
      where: { ticketId: 't1', field: 'mergeHeld', before: PR },
      select: { id: true },
    })
  })

  it('最後のステータス変更より後に別の PR / MR で保留していれば保留済み', async () => {
    mockActivities(false, 'mergeHeld')

    expect(await hasMergeHeld(prisma as never, 't1', PR)).toBe(true)
  })

  it('保留の後にステータスを変えていれば、別の PR / MR では保留し直す', async () => {
    mockActivities(false, 'status')

    expect(await hasMergeHeld(prisma as never, 't1', PR)).toBe(false)
  })

  it('履歴が無ければ保留していない', async () => {
    mockActivities(false, null)

    expect(await hasMergeHeld(prisma as never, 't1', PR)).toBe(false)
  })
})

describe('listTicketActivities', () => {
  it('変更者の名前と、代理での変更なら代理ユーザーの名前を返す', async () => {
    const createdAt = new Date('2026-12-01T00:00:00.000Z')
    const base = { field: 'agentMode', source: 'user', before: null, after: 'plan', createdAt }
    vi.mocked(prisma.ticketActivity.findMany).mockResolvedValue([
      { ...base, id: 'a2', actor: { name: 'agent' }, onBehalfOf: { name: 'owner' } },
      { ...base, id: 'a1', actor: null, onBehalfOf: null },
    ] as never)

    expect(await listTicketActivities('t1', 10)).toEqual([
      { ...base, id: 'a2', actorName: 'agent', onBehalfOfName: 'owner' },
      { ...base, id: 'a1', actorName: '', onBehalfOfName: null },
    ])
  })
})
