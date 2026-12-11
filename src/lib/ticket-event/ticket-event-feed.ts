/**
 * チケットのイベントの読み出し(サーバー専用)
 *
 * カーソルの位置より後のイベントを、記録した順に返す。配信手段(MCP Events の poll / push など)には依存しない。
 *
 * 順序と取りこぼし防止: 各行は記録したトランザクションの ID(`txId`、xid8)を持つ。トランザクションのコミット順は
 * 採番順と一致しないので、読み出しはスナップショットの xmin(まだ終わっていない最古のトランザクション)より前の行に限る。
 * xmin より前のトランザクションはすべて終わっているので、カーソルより前の位置に後から行が現れることはない。
 * 長いトランザクションがあると、それが終わるまで以降の配信が遅れる(取りこぼしはしない)。
 */

import { Prisma } from '@/generated/prisma/client'
import type { TicketCommentType, TicketEventKind } from '@/generated/prisma/enums'
import { z } from 'zod'
import { type Actor, getAccessibleBoardIds, getBoardAccess, getTicketAccess } from '../board/board-access'
import { DAY_MS } from '../day'
import { errInvalidOperation } from '../error'
import { prisma } from '../prisma'
import { TICKET_COMMENT_TYPES } from '../ticket/ticket-enum'
import { ticketDisplayId } from '../ticket/ticket-id'
import { TICKET_EVENT_RETENTION_DAYS } from './ticket-event'

export const TICKET_EVENT_KINDS = [
  'created',
  'status_changed',
  'assignee_changed',
  'agent_state_changed',
  'commented',
] as const satisfies readonly TicketEventKind[]

/** commented で配るコメントの種別。通常のコメントは comment */
export const TICKET_EVENT_COMMENT_TYPES = [...TICKET_COMMENT_TYPES, 'comment'] as const

/** 何のイベントを追うか。ボードもチケットも無ければ、アクセスできるすべてのボード */
export type TicketEventScope = { boardId?: string; ticketId?: string }

export type TicketEventFilter = {
  kinds?: readonly TicketEventKind[]
  /** 今の担当が自分のチケットだけ */
  assignedToMe?: boolean
  /** 自分宛てのメンションを含むコメントだけ(commented 以外は出ない) */
  mentionsMe?: boolean
  /** 自分が起こしたイベントも含める。既定は含めない(自分の投稿で自分を起こさない) */
  includeOwn?: boolean
}

/** 購読者へ渡す 1 件の中身 */
export type TicketEventData = {
  kind: TicketEventKind
  /** 表示ID(`KEY-番号`) */
  ticketId: string
  boardKey: string
  /** 起こした人・エージェント。自動のもの(マージ・時間切れなど)は null */
  actor: { id: string; isAgent: boolean } | null
  /** 変更前。状態・処理状態は値、担当はユーザー ID(未割り当ては null) */
  from?: string | null
  /** 変更後。created では作成時の状態 */
  to?: string | null
  /** planned に入ったとき、新たに利用者の判断・返信を待つか */
  awaitingDecision?: boolean
  comment?: { id: string; type: (typeof TICKET_EVENT_COMMENT_TYPES)[number]; mentionsYou: boolean }
}

export type TicketEventItem = {
  id: string
  timestamp: Date
  /** このイベントの直後の位置 */
  cursor: string
  data: TicketEventData
}

export type TicketEventPage = {
  events: TicketEventItem[]
  /** このページのイベントを送る前に保存できる位置 */
  startCursor: string
  /** 次に読み始める位置 */
  cursor: string
  /** 渡されたカーソルより後の位置から読み始めた(間のイベントを飛ばした可能性がある) */
  truncated: boolean
  /** 上限で打ち切った。続けて読めば残りが返る */
  hasMore: boolean
}

/** アクセスできなくなった(または初めからできない)ボード / チケットを指定した */
export class TicketEventAccessError extends Error {
  constructor() {
    super('ticket event scope is not accessible')
  }
}

// --- カーソル ---

const MAX_XID = BigInt('18446744073709551615')
const MAX_SEQUENCE = BigInt('9223372036854775807')
const zTransactionId = z
  .string()
  .regex(/^\d{1,20}$/)
  .refine((x) => BigInt(x) <= MAX_XID)
const zCursorTime = z.number().int().min(-8.64e15).max(8.64e15)
const zSnapshot = z
  .string()
  .regex(/^\d{1,20}:\d{1,20}:(?:\d{1,20}(?:,\d{1,20})*)?$/)
  .refine((snapshot) => {
    const [xmin, xmax, xip] = snapshot.split(':')
    const min = BigInt(xmin)
    const max = BigInt(xmax)
    if (min === BigInt(0) || min > max || max > MAX_XID) {
      return false
    }
    let previous = min - BigInt(1)
    for (const id of xip ? xip.split(',') : []) {
      const xid = BigInt(id)
      if (xid <= previous || xid >= max) {
        return false
      }
      previous = xid
    }
    return true
  })
const zCursor = z.object({
  v: z.literal(1),
  /** txId(xid8 の 10 進表記) */
  x: zTransactionId,
  /** seq */
  s: z
    .string()
    .regex(/^\d{1,19}$/)
    .refine((s) => BigInt(s) <= MAX_SEQUENCE),
  /** 位置の時刻(ミリ秒)。保持期間・maxAgeMs の判定に使う */
  t: zCursorTime,
  /** この時刻より古いイベントは再配信しない */
  minEventTime: zCursorTime.optional(),
  /** 「今から」で開始したときの xmin:xmax:xip。開始時に可視だった行を除く */
  startSnapshot: zSnapshot.optional(),
})
type Cursor = z.infer<typeof zCursor>

const encodeCursor = ({ startSnapshot, ...position }: Cursor): string => {
  // 開始スナップショットの xmax 以降には、開始時点で可視だった行が無い
  const xmax = startSnapshot?.split(':', 2)[1]
  return Buffer.from(
    JSON.stringify({ ...position, ...(xmax && BigInt(position.x) < BigInt(xmax) && { startSnapshot }) }),
  ).toString('base64url')
}

/** 形式が壊れたカーソルは null(呼び出し側で引数の誤りとして返す) */
export const parseTicketEventCursor = (raw: string): Cursor | null => {
  try {
    const parsed = zCursor.safeParse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

const isAfter = (a: Pick<Cursor, 'x' | 's'>, b: Pick<Cursor, 'x' | 's'>): boolean =>
  BigInt(a.x) !== BigInt(b.x) ? BigInt(a.x) > BigInt(b.x) : BigInt(a.s) > BigInt(b.s)

type Snapshot = { xmin: string; xmax: string; snapshot: string; now: Date }

const readSnapshot = async (): Promise<Snapshot> => {
  const [row] = await prisma.$queryRaw<Snapshot[]>`
    SELECT pg_snapshot_xmin(s)::text AS "xmin", pg_snapshot_xmax(s)::text AS "xmax",
      s::text AS "snapshot", now() AS "now"
    FROM pg_current_snapshot() s
  `
  return row
}

/** 終わったトランザクションをすべて読んだときの位置 */
const nowCursor = (snapshot: Snapshot): Cursor => ({ v: 1, x: snapshot.xmin, s: '0', t: snapshot.now.getTime() })

/** 開始時にコミット済みの行を除き、その後にコミットした行を受け取る */
const initialCursor = (snapshot: Snapshot): string =>
  encodeCursor({ ...nowCursor(snapshot), startSnapshot: snapshot.snapshot })

// --- 範囲 ---

/**
 * 追う範囲を、今アクセスできるボード ID の一覧かチケットに解く。アクセスできなければ {@link TicketEventAccessError}。
 * 購読の開始時だけでなく読むたびに呼び、権限を失ったら以降を配らない
 */
const resolveScope = async (
  actor: Actor,
  scope: TicketEventScope,
): Promise<{ boardIds: string[] } | { ticketId: string }> => {
  if (scope.ticketId) {
    const access = await getTicketAccess(actor, scope.ticketId)
    if (!access?.canView || (scope.boardId && access.boardId !== scope.boardId)) {
      throw new TicketEventAccessError()
    }
    return { ticketId: scope.ticketId }
  }
  if (scope.boardId) {
    if (!(await getBoardAccess(actor, scope.boardId))) {
      throw new TicketEventAccessError()
    }
    return { boardIds: [scope.boardId] }
  }
  return { boardIds: await getAccessibleBoardIds(actor.id) }
}

/** 範囲にアクセスできるかを確かめる。できなければ {@link TicketEventAccessError} */
export const assertTicketEventScope = async (actor: Actor, scope: TicketEventScope): Promise<void> => {
  await resolveScope(actor, scope)
}

// --- 読み出し ---

type Row = {
  id: string
  tx: string
  seq: string
  kind: TicketEventKind
  actorId: string | null
  actorIsAgent: boolean | null
  before: string | null
  after: string | null
  awaitingDecision: boolean | null
  commentId: string | null
  mentionsYou: boolean
  createdAt: Date
  boardKey: string
  number: number
}

const afterRow = (cursor: Cursor, row: Row): Cursor => ({
  ...cursor,
  x: row.tx,
  s: row.seq,
  t: row.createdAt.getTime(),
})

const toItem = (row: Row, cursor: Cursor): TicketEventItem => {
  const base = {
    kind: row.kind,
    ticketId: ticketDisplayId({ key: row.boardKey, number: row.number }),
    boardKey: row.boardKey,
    actor: row.actorId ? { id: row.actorId, isAgent: row.actorIsAgent ?? false } : null,
  }
  const data: TicketEventData =
    row.kind === 'commented' && row.commentId
      ? {
          ...base,
          comment: {
            id: row.commentId,
            type: (row.after as TicketCommentType | null) ?? 'comment',
            mentionsYou: row.mentionsYou,
          },
        }
      : row.kind === 'created'
        ? { ...base, to: row.after }
        : {
            ...base,
            from: row.before,
            to: row.after,
            ...(row.awaitingDecision != null && { awaitingDecision: row.awaitingDecision }),
          }
  return {
    id: row.id,
    timestamp: row.createdAt,
    cursor: encodeCursor(afterRow(cursor, row)),
    data,
  }
}

/** 今の位置を表すカーソル(過去のイベントは含めずに購読を始める) */
export const currentTicketEventCursor = async (): Promise<string> => initialCursor(await readSnapshot())

/**
 * カーソルより後のイベントを最大 `limit` 件返す。`cursor` が null なら今の位置を返すだけで、イベントは返さない。
 * 範囲にアクセスできなければ {@link TicketEventAccessError}、カーソルが壊れていれば `errInvalidOperation`
 */
export const readTicketEventFeed = async ({
  actor,
  scope,
  filter = {},
  cursor: rawCursor,
  maxAgeMs,
  limit,
}: {
  actor: Actor
  scope: TicketEventScope
  filter?: TicketEventFilter
  cursor: string | null
  maxAgeMs?: number
  limit: number
}): Promise<TicketEventPage> => {
  const resolved = await resolveScope(actor, scope)
  const snapshot = await readSnapshot()
  const now = nowCursor(snapshot)

  if (rawCursor === null) {
    const cursor = initialCursor(snapshot)
    return { events: [], cursor, startCursor: cursor, truncated: false, hasMore: false }
  }
  const cursor = parseTicketEventCursor(rawCursor)
  if (!cursor) {
    throw errInvalidOperation()
  }
  // 今より先を指すカーソルは、別のデータベース(リストア先など)で作られたもの。今から読み直す
  if (BigInt(cursor.x) > BigInt(snapshot.xmax)) {
    const cursor = initialCursor(snapshot)
    return { events: [], cursor, startCursor: cursor, truncated: true, hasMore: false }
  }

  const retentionFloor = now.t - TICKET_EVENT_RETENTION_DAYS * DAY_MS
  const floor = Math.max(retentionFloor, cursor.minEventTime ?? retentionFloor, now.t - (maxAgeMs ?? Infinity))
  const truncated = cursor.t < floor
  // 時刻と xid の並びは一致しない。ページをまたいでも最初に適用した下限を保つ
  const start = { ...cursor, t: Math.max(cursor.t, floor), minEventTime: floor }

  const conditions = [
    Prisma.sql`(e."txId", e."seq") > (${cursor.x}::xid8, ${cursor.s}::bigint)`,
    Prisma.sql`e."txId" < ${snapshot.xmin}::xid8`,
    'ticketId' in resolved
      ? Prisma.sql`e."ticketId" = ${resolved.ticketId}`
      : Prisma.sql`e."boardId" = ANY(${resolved.boardIds})`,
    Prisma.sql`e."createdAt" >= ${new Date(floor)}`,
    ...(cursor.startSnapshot
      ? [Prisma.sql`NOT pg_visible_in_snapshot(e."txId", ${cursor.startSnapshot}::pg_snapshot)`]
      : []),
    ...(filter.kinds ? [Prisma.sql`e."kind"::text = ANY(${[...filter.kinds]})`] : []),
    ...(filter.assignedToMe ? [Prisma.sql`t."assigneeId" = ${actor.id}`] : []),
    ...(filter.mentionsMe ? [Prisma.sql`${actor.id} = ANY(c."mentionedUserIds")`] : []),
    ...(filter.includeOwn ? [] : [Prisma.sql`e."actorId" IS DISTINCT FROM ${actor.id}`]),
  ]

  const rows = await prisma.$queryRaw<Row[]>`
    SELECT
      e."id", e."txId"::text AS "tx", e."seq"::text AS "seq", e."kind"::text AS "kind",
      e."actorId", u."isAgent" AS "actorIsAgent", e."before", e."after", e."awaitingDecision", e."commentId",
      COALESCE(${actor.id} = ANY(c."mentionedUserIds"), false) AS "mentionsYou",
      e."createdAt", b."key" AS "boardKey", t."number"
    FROM "ticket_event" e
    JOIN "ticket" t ON t."id" = e."ticketId"
    JOIN "board" b ON b."id" = e."boardId"
    LEFT JOIN "user" u ON u."id" = e."actorId"
    LEFT JOIN "ticket_comment" c ON c."id" = e."commentId"
    WHERE ${Prisma.join(conditions, ' AND ')}
    ORDER BY e."txId", e."seq"
    LIMIT ${limit + 1}
  `

  const hasMore = rows.length > limit
  const events = rows.slice(0, limit).map((row) => toItem(row, start))
  const last = hasMore ? rows[limit - 1] : undefined
  /**
   * 打ち切ったときは最後に返した位置から続ける。読み切ったときは、絞り込みで飛ばした行も含めて
   * 「終わったトランザクションの分はすべて見た」位置(今の位置)まで進める。返した行はどれも今の位置より前にある
   */
  const next = last ? afterRow(start, last) : isAfter(cursor, now) ? { ...start, t: now.t } : { ...start, ...now }

  return { events, cursor: encodeCursor(next), startCursor: encodeCursor(start), truncated, hasMore }
}
