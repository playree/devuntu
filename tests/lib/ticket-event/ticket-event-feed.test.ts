/**
 * チケットのイベントの読み出し(ticket-event-feed.ts)の単体テスト
 *
 * SQL そのもの(xid8 による順序・取りこぼし防止)は開発 DB で確かめる。ここではカーソルの進め方・truncated の判定・
 * 範囲の権限・行から購読者へ渡す形への変換を見る。
 */

import { Prisma } from '@/generated/prisma/client'
import { getAccessibleBoardIds, getBoardAccess, getTicketAccess } from '@/lib/board/board-access'
import { DAY_MS } from '@/lib/day'
import { prisma } from '@/lib/prisma'
import {
  parseTicketEventCursor,
  readTicketEventFeed,
  TicketEventAccessError,
} from '@/lib/ticket-event/ticket-event-feed'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({}))
vi.mock('@/lib/board/board-access', () => ({
  getAccessibleBoardIds: vi.fn(),
  getBoardAccess: vi.fn(),
  getTicketAccess: vi.fn(),
}))

const NOW = new Date('2026-12-09T00:00:00Z')
const actor = { id: 'u1' }
const queryRaw = vi.mocked(prisma.$queryRaw)

const cursor = (x: string, s: string, t = NOW.getTime()) =>
  Buffer.from(JSON.stringify({ v: 1, x, s, t })).toString('base64url')

/** 1 回目の $queryRaw はスナップショット、2 回目がイベントの行 */
const given = (
  rows: Record<string, unknown>[],
  snapshot = { xmin: '200', xmax: '205', snapshot: '200:205:200,204' },
) => {
  queryRaw.mockResolvedValueOnce([{ ...snapshot, now: NOW }] as never)
  queryRaw.mockResolvedValueOnce(rows as never)
}

const row = (seq: string, override: Record<string, unknown> = {}) => ({
  id: `e${seq}`,
  tx: '150',
  seq,
  kind: 'status_changed',
  actorId: 'a1',
  actorIsAgent: true,
  before: 'todo',
  after: 'doing',
  commentId: null,
  mentionsYou: false,
  createdAt: NOW,
  boardKey: 'ABC',
  number: 7,
  ...override,
})

/** 生 SQL に渡した値。タグ付きテンプレートの呼び出しを組み立て直して平らにする */
const sql = (call = 1) => {
  const [strings, ...values] = queryRaw.mock.calls[call] as unknown as [TemplateStringsArray, ...unknown[]]
  return Prisma.sql(strings, ...values)
}
const sqlValues = () => sql().values

beforeEach(() => {
  vi.clearAllMocks()
  queryRaw.mockReset()
  vi.mocked(getAccessibleBoardIds).mockResolvedValue(['b1', 'b2'])
})

describe('readTicketEventFeed', () => {
  it('カーソルが null なら今の位置だけを返し、過去のイベントは読まない', async () => {
    given([])

    const page = await readTicketEventFeed({ actor, scope: {}, cursor: null, maxAgeMs: 5, limit: 10 })

    expect(page).toMatchObject({ events: [], truncated: false, hasMore: false })
    expect(parseTicketEventCursor(page.cursor)).toEqual({
      v: 1,
      x: '200',
      s: '0',
      t: NOW.getTime(),
      startSnapshot: '200:205:200,204',
    })
    expect(queryRaw).toHaveBeenCalledTimes(1)
  })

  it('長いトランザクションが終わるまで、購読開始時に可視だった行の除外を引き継ぐ', async () => {
    const options = { actor, scope: {}, limit: 1 }
    given([])
    const initial = await readTicketEventFeed({ ...options, cursor: null })
    // null の読み出しはイベントの SQL を発行しない
    queryRaw.mockReset()
    given([])
    given([row('1', { tx: '200' }), row('2', { tx: '206' })], {
      xmin: '207',
      xmax: '207',
      snapshot: '207:207:',
    })
    given([row('2', { tx: '206' })], { xmin: '207', xmax: '207', snapshot: '207:207:' })

    const waiting = await readTicketEventFeed({ ...options, cursor: initial.cursor })
    const resumed = await readTicketEventFeed({ ...options, cursor: waiting.cursor })
    const caughtUp = await readTicketEventFeed({ ...options, cursor: resumed.events[0].cursor })

    expect(sql(3).sql).toContain('NOT pg_visible_in_snapshot')
    expect(sql(3).values).toContain('200:205:200,204')
    expect(parseTicketEventCursor(resumed.events[0].cursor)).toMatchObject({ startSnapshot: '200:205:200,204' })
    expect(parseTicketEventCursor(caughtUp.cursor)).not.toHaveProperty('startSnapshot')
  })

  it('行を購読者へ渡す形にし、読み切ったら今の位置まで進める', async () => {
    given([
      row('1'),
      row('2', {
        kind: 'commented',
        actorIsAgent: false,
        before: null,
        after: null,
        commentId: 'c1',
        mentionsYou: true,
      }),
      row('3', { kind: 'created', actorId: null, actorIsAgent: null, before: null, after: 'todo' }),
    ])

    const page = await readTicketEventFeed({ actor, scope: {}, cursor: cursor('100', '0'), limit: 10 })

    expect(page.events.map((event) => event.data)).toEqual([
      {
        kind: 'status_changed',
        ticketId: 'ABC-7',
        boardKey: 'ABC',
        actor: { id: 'a1', isAgent: true },
        from: 'todo',
        to: 'doing',
      },
      {
        kind: 'commented',
        ticketId: 'ABC-7',
        boardKey: 'ABC',
        actor: { id: 'a1', isAgent: false },
        comment: { id: 'c1', type: 'comment', mentionsYou: true },
      },
      { kind: 'created', ticketId: 'ABC-7', boardKey: 'ABC', actor: null, to: 'todo' },
    ])
    expect(parseTicketEventCursor(page.events[0].cursor)).toMatchObject({ x: '150', s: '1' })
    expect(page).toMatchObject({ truncated: false, hasMore: false })
    // 絞り込みで飛ばした行も含め、終わったトランザクションの分はすべて見たので xmin まで進める
    expect(parseTicketEventCursor(page.cursor)).toMatchObject({ x: '200', s: '0' })
  })

  it('上限で打ち切ったら、最後に返した位置から続ける', async () => {
    given([row('1'), row('2'), row('3')])

    const page = await readTicketEventFeed({ actor, scope: {}, cursor: cursor('100', '0'), limit: 2 })

    expect(page.events.map((event) => event.id)).toEqual(['e1', 'e2'])
    expect(page.hasMore).toBe(true)
    expect(parseTicketEventCursor(page.cursor)).toMatchObject({ x: '150', s: '2' })
  })

  it('アクセスできるボードと、実行中のトランザクションより前(xmin 未満)に絞り、自分の操作は既定で除く', async () => {
    given([])

    await readTicketEventFeed({ actor, scope: {}, cursor: cursor('100', '5'), limit: 10 })

    expect(sqlValues()).toEqual(expect.arrayContaining(['100', '5', '200', ['b1', 'b2'], 'u1']))
  })

  it('今より先を指すカーソル(別のデータベースで作られたもの)は、今から読み直して truncated', async () => {
    given([])

    const page = await readTicketEventFeed({ actor, scope: {}, cursor: cursor('999', '1'), limit: 10 })

    expect(page).toMatchObject({ events: [], truncated: true })
    expect(parseTicketEventCursor(page.cursor)).toMatchObject({ x: '200', s: '0' })
  })

  it('maxAgeMs より古い位置からは、その時刻より後だけを返して truncated', async () => {
    given([])

    const page = await readTicketEventFeed({
      actor,
      scope: {},
      cursor: cursor('100', '0', NOW.getTime() - 60 * 60_000),
      maxAgeMs: 5 * 60_000,
      limit: 10,
    })

    expect(page.truncated).toBe(true)
    expect(sqlValues()).toContainEqual(new Date(NOW.getTime() - 5 * 60_000))
  })

  it('時刻順でないイベントを再配信するとき、ページとイベントのカーソルに同じ時刻下限を持たせる', async () => {
    const options = { actor, scope: {}, limit: 1 }
    const maxAgeMs = 5 * 60_000
    const floor = NOW.getTime() - maxAgeMs
    given([row('1'), row('2')])
    given([])

    const first = await readTicketEventFeed({
      ...options,
      cursor: cursor('100', '0', floor - 1),
      maxAgeMs,
    })
    expect(first).toMatchObject({ truncated: true, hasMore: true })
    expect(parseTicketEventCursor(first.startCursor)).toMatchObject({ x: '100', s: '0', minEventTime: floor })
    expect(parseTicketEventCursor(first.cursor)).toMatchObject({ x: '150', s: '1', minEventTime: floor })
    expect(parseTicketEventCursor(first.events[0].cursor)).toMatchObject({ minEventTime: floor })

    const second = await readTicketEventFeed({ ...options, cursor: first.cursor })
    expect(sql(3).values).toContainEqual(new Date(floor))
    expect(second.truncated).toBe(false)
  })

  it('判断待ちの有無を、以前の記録と区別してそのまま配信する', async () => {
    given(
      [true, false, null].map((awaitingDecision, index) =>
        row(String(index + 1), { kind: 'agent_state_changed', before: 'running', after: 'planned', awaitingDecision }),
      ),
    )

    const page = await readTicketEventFeed({ actor, scope: {}, cursor: cursor('100', '0'), limit: 10 })

    expect(page.events.map((event) => event.data.awaitingDecision)).toEqual([true, false, undefined])
  })

  it('保持期間より古い位置も truncated(消えたイベントがありうる)', async () => {
    given([])

    const page = await readTicketEventFeed({
      actor,
      scope: {},
      cursor: cursor('100', '0', NOW.getTime() - 8 * DAY_MS),
      limit: 10,
    })

    expect(page.truncated).toBe(true)
  })

  it('壊れたカーソルは引数の誤り', async () => {
    given([])
    await expect(readTicketEventFeed({ actor, scope: {}, cursor: 'broken', limit: 10 })).rejects.toThrow(
      'Invalid Operation',
    )
  })

  it('ボードを指定したら、読むたびにそのボードを見られるか確かめる', async () => {
    vi.mocked(getBoardAccess).mockResolvedValueOnce(null)

    await expect(readTicketEventFeed({ actor, scope: { boardId: 'b9' }, cursor: null, limit: 10 })).rejects.toThrow(
      TicketEventAccessError,
    )
    expect(queryRaw).not.toHaveBeenCalled()
  })

  it('権限の確認に失敗したら、アクセス拒否にせずそのまま伝える', async () => {
    const dbError = new Error('connection refused')
    vi.mocked(getBoardAccess).mockRejectedValueOnce(dbError)
    await expect(readTicketEventFeed({ actor, scope: { boardId: 'b1' }, cursor: null, limit: 10 })).rejects.toBe(
      dbError,
    )

    vi.mocked(getTicketAccess).mockRejectedValueOnce(dbError)
    await expect(readTicketEventFeed({ actor, scope: { ticketId: 't1' }, cursor: null, limit: 10 })).rejects.toBe(
      dbError,
    )
  })

  it('チケットを指定したら、そのチケットだけを、見られる間だけ読む', async () => {
    vi.mocked(getTicketAccess).mockResolvedValueOnce({ boardId: 'b1', canView: true } as never)
    given([])

    await readTicketEventFeed({ actor, scope: { ticketId: 't1' }, cursor: cursor('100', '0'), limit: 10 })
    expect(sqlValues()).toContain('t1')
    expect(getAccessibleBoardIds).not.toHaveBeenCalled()

    // 存在しても閲覧できないチケットは読ませない(内部 ID を知っていても)
    vi.mocked(getTicketAccess).mockResolvedValueOnce({ boardId: 'b1', canView: false } as never)
    await expect(
      readTicketEventFeed({ actor, scope: { ticketId: 't1' }, cursor: cursor('100', '0'), limit: 10 }),
    ).rejects.toThrow(TicketEventAccessError)

    vi.mocked(getTicketAccess).mockResolvedValueOnce(null)
    await expect(
      readTicketEventFeed({ actor, scope: { ticketId: 't1' }, cursor: cursor('100', '0'), limit: 10 }),
    ).rejects.toThrow(TicketEventAccessError)
  })

  it('ボードとチケットの両方を指定したら、チケットがそのボードのものに限る', async () => {
    vi.mocked(getTicketAccess).mockResolvedValueOnce({ boardId: 'b2', canView: true } as never)

    await expect(
      readTicketEventFeed({ actor, scope: { boardId: 'b1', ticketId: 't1' }, cursor: null, limit: 10 }),
    ).rejects.toThrow(TicketEventAccessError)
  })
})
