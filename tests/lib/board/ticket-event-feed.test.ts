/**
 * チケットのイベントの読み出し(ticket-event-feed.ts)の単体テスト
 *
 * SQL そのもの(xid8 による順序・取りこぼし防止)は開発 DB で確かめる。ここではカーソルの進め方・truncated の判定・
 * 範囲の権限・行から購読者へ渡す形への変換を見る。
 */

import { Prisma } from '@/generated/prisma/client'
import { assertBoardAccess, getAccessibleBoardIds, getTicketAccess } from '@/lib/board/board-access'
import { parseTicketEventCursor, readTicketEventFeed, TicketEventAccessError } from '@/lib/board/ticket-event-feed'
import { DAY_MS } from '@/lib/day'
import { errInvalidOperation } from '@/lib/error'
import { prisma } from '@/lib/prisma'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({}))
vi.mock('@/lib/board/board-access', () => ({
  assertBoardAccess: vi.fn(),
  getAccessibleBoardIds: vi.fn(),
  getTicketAccess: vi.fn(),
}))

const NOW = new Date('2026-12-09T00:00:00Z')
const actor = { id: 'u1' }
const queryRaw = vi.mocked(prisma.$queryRaw)

const cursor = (x: string, s: string, t = NOW.getTime()) =>
  Buffer.from(JSON.stringify({ v: 1, x, s, t })).toString('base64url')

/** 1 回目の $queryRaw はスナップショット、2 回目がイベントの行 */
const given = (rows: Record<string, unknown>[], snapshot = { xmin: '200', xmax: '205' }) => {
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
const sqlValues = () => {
  const [strings, ...values] = queryRaw.mock.calls[1] as unknown as [TemplateStringsArray, ...unknown[]]
  return Prisma.sql(strings, ...values).values
}

beforeEach(() => {
  vi.clearAllMocks()
  queryRaw.mockReset()
  vi.mocked(getAccessibleBoardIds).mockResolvedValue(['b1', 'b2'])
})

describe('readTicketEventFeed', () => {
  it('カーソルが null なら今の位置だけを返し、過去のイベントは読まない', async () => {
    given([])

    const page = await readTicketEventFeed({ actor, scope: {}, cursor: null, limit: 10 })

    expect(page).toMatchObject({ events: [], truncated: false, hasMore: false })
    expect(parseTicketEventCursor(page.cursor)).toEqual({ v: 1, x: '200', s: '0', t: NOW.getTime() })
    expect(queryRaw).toHaveBeenCalledTimes(1)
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
    vi.mocked(assertBoardAccess).mockRejectedValueOnce(errInvalidOperation())

    await expect(readTicketEventFeed({ actor, scope: { boardId: 'b9' }, cursor: null, limit: 10 })).rejects.toThrow(
      TicketEventAccessError,
    )
    expect(queryRaw).not.toHaveBeenCalled()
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
