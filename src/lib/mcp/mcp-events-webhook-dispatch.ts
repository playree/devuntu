/**
 * MCP Events の Webhook の配送(サーバー専用)
 *
 * 購読ごとに、カーソルの次のイベントを 1 件ずつ順番に送る。受け取られるか諦めるまで次へ進まないので、
 * 保存してあるカーソルより前に送り残しは無く、そのままクライアントに渡せる。
 * 購読どうしは並列に処理し、応答の遅い送信先が他の利用者の配送を止めないよう、件数・時間・利用者ごとの並列数を限る。
 */

import type { McpEventSubscription } from '@/generated/prisma/client'
import { recheckAgentToken } from '@/lib/agent/agent-token'
import { HOUR_MS, MINUTE_MS, nowDate } from '@/lib/day'
import { logger } from '@/lib/logger'
import { isMaintenanceMode } from '@/lib/maintenance/maintenance-mode'
import { forbidden, occurrence } from '@/lib/mcp/mcp-events-common'
import { controlWebhookId, sendWebhook, webhookEventId } from '@/lib/mcp/mcp-events-webhook-send'
import { recheckMcpToken } from '@/lib/mcp/mcp-token'
import { findMcpOauthGrantUser } from '@/lib/oauth/oauth-resource'
import { prisma } from '@/lib/prisma'
import { decryptSecret } from '@/lib/secret-crypto'
import {
  parseTicketEventCursor,
  readTicketEventFeed,
  TicketEventAccessError,
  type TicketEventFilter,
  type TicketEventPage,
  type TicketEventScope,
} from '@/lib/ticket-event/ticket-event-feed'
import type { WebhookSender } from '@modelcontextprotocol/server/ext/events'

/** 失敗のあと、次に送るまでの待ち。使い切ったら諦めて次のイベントへ進む */
const RETRY_DELAYS_MS = [5_000, 30_000, 2 * MINUTE_MS, 5 * MINUTE_MS]
/** 1 件を送る間の確保。送信のタイムアウト(5 秒)より十分長くし、送る直前と送り終えたときに延ばす */
const LEASE_MS = MINUTE_MS
/** 送るものが無いときにカーソルを保存し直す間隔。保持期間(7 日)から外れないようにする */
const IDLE_CURSOR_REFRESH_MS = HOUR_MS
/** 1 回の処理で 1 つの購読に続けて送る件数。溜まった購読が並列の枠を占め続けないようにする */
const MAX_EVENTS_PER_RUN = 50
/** 1 回の処理にかける時間の目安。過ぎたら残りは次の周に回す */
const RUN_BUDGET_MS = 20_000
/** 同時に処理する購読の数。応答の遅い送信先を持つ利用者が枠を使い切らないよう、1 ユーザーの分も限る */
const MAX_CONCURRENCY = 10
const MAX_CONCURRENCY_PER_USER = 2

/** 購読に使った接続が今も有効か。無効になるのは、トークンの失効・同意の取り消し・BAN など */
const isGrantActive = async ({ authKind, clientId, userId, authorizedAt }: McpEventSubscription): Promise<boolean> => {
  if (authKind === 'oauth') {
    return (await findMcpOauthGrantUser({ clientId, userId, grantedBy: authorizedAt })) !== null
  }
  const result = await (authKind === 'pat' ? recheckMcpToken(clientId) : recheckAgentToken(clientId, authorizedAt))
  return result.ok && result.auth.user.id === userId
}

/** 署名に使う鍵。復号できなければ空 */
const signingSecrets = async (row: McpEventSubscription, now: Date): Promise<string[]> => {
  const current = await decryptSecret(row.secret)
  if (!current) {
    return []
  }
  const previous =
    row.previousSecret && row.previousSecretExpiresAt && row.previousSecretExpiresAt > now
      ? await decryptSecret(row.previousSecret)
      : null
  return previous ? [current, previous] : [current]
}

/** 権限を失った購読を終える。読んだ後に更新されていたら(新しい許可で続いているので)何もしない */
const terminate = async (row: McpEventSubscription, reason: string, send?: WebhookSender): Promise<void> => {
  const { count } = await prisma.mcpEventSubscription.deleteMany({
    where: { id: row.id, authorizedAt: row.authorizedAt },
  })
  if (count === 0) {
    return
  }
  logger.info({ subscriptionId: row.id, userId: row.userId, reason }, 'mcp webhook terminated')
  const secrets = await signingSecrets(row, nowDate())
  if (secrets.length === 0) {
    return
  }
  const { code, message, data } = forbidden()
  // 知らせるだけなので結果は見ない。受け取らないクライアント(ChatGPT)もいる
  await sendWebhook(
    { subscriptionId: row.id, url: row.url, secrets },
    controlWebhookId('terminated'),
    { type: 'terminated', error: { code, message, data } },
    send,
  )
}

/** 送るものが無かったときに、必要ならカーソルを進める */
const saveIdleCursor = async (row: McpEventSubscription, page: TicketEventPage): Promise<void> => {
  const elapsed = (parseTicketEventCursor(page.cursor)?.t ?? 0) - (parseTicketEventCursor(row.cursor)?.t ?? 0)
  if (page.truncated || elapsed >= IDLE_CURSOR_REFRESH_MS) {
    await prisma.mcpEventSubscription.updateMany({
      where: { id: row.id, cursor: row.cursor, authorizedAt: row.authorizedAt },
      data: { cursor: page.cursor, ...(page.truncated && { truncated: true }) },
    })
  }
}

/** 1 つの購読に、送れるだけ送る */
export const deliverMcpEventWebhook = async (id: string, send?: WebhookSender): Promise<void> => {
  let lease: Date | null = null
  /** 確保している間だけ書き換える。確保を失っていたら(購読の作り直し・期限切れ)false */
  const settle = async (data: Partial<McpEventSubscription>): Promise<boolean> => {
    if (!lease) {
      return false
    }
    const { count } = await prisma.mcpEventSubscription.updateMany({
      where: { id, leaseUntil: lease },
      data: data as object,
    })
    lease = count > 0 ? (data.leaseUntil ?? null) : null
    return count > 0
  }

  const deadline = Date.now() + RUN_BUDGET_MS
  try {
    for (let sent = 0; sent < MAX_EVENTS_PER_RUN && Date.now() < deadline && !isMaintenanceMode(); sent++) {
      const now = nowDate()
      const found = await prisma.mcpEventSubscription.findUnique({
        where: { id },
        include: { user: { select: { id: true, role: true } } },
      })
      if (!found || found.expiresAt <= now || found.nextAttemptAt > now) {
        return
      }
      const { user, ...row } = found
      if (row.leaseUntil && row.leaseUntil > now && row.leaseUntil.getTime() !== lease?.getTime()) {
        return
      }

      let page: TicketEventPage
      try {
        page = await readTicketEventFeed({
          actor: user,
          scope: row.scope as TicketEventScope,
          filter: row.filter as TicketEventFilter,
          cursor: row.cursor,
          limit: 1,
        })
      } catch (e) {
        if (e instanceof TicketEventAccessError) {
          await terminate(row, 'scope', send)
          return
        }
        throw e
      }
      const item = page.events[0]
      if (!item) {
        await saveIdleCursor(row, page)
        return
      }

      if (!lease) {
        const claimAt = nowDate()
        const leaseUntil = new Date(claimAt.getTime() + LEASE_MS)
        const { count } = await prisma.mcpEventSubscription.updateMany({
          where: {
            id,
            cursor: row.cursor,
            authorizedAt: row.authorizedAt,
            expiresAt: { gt: claimAt },
            nextAttemptAt: { lte: claimAt },
            attempts: row.attempts,
            OR: [{ leaseUntil: null }, { leaseUntil: { lte: claimAt } }],
          },
          data: { leaseUntil },
        })
        if (count === 0) {
          return
        }
        lease = leaseUntil
      }

      if (!(await isGrantActive(row))) {
        await terminate(row, 'grant', send)
        return
      }
      const secrets = await signingSecrets(row, now)
      if (secrets.length === 0) {
        // 暗号化の鍵が変わった。クライアントが次に更新したときに作り直される
        await prisma.mcpEventSubscription.deleteMany({ where: { id, authorizedAt: row.authorizedAt } })
        logger.warn({ subscriptionId: id }, 'mcp webhook secret unreadable, subscription dropped')
        return
      }

      // ここまでの確認に時間がかかって確保の期限が切れ、別のワーカーが引き継いでいることがある
      if (!(await settle({ leaseUntil: new Date(nowDate().getTime() + LEASE_MS) }))) {
        return
      }
      const eventId = webhookEventId(id, item.id)
      const result = await sendWebhook(
        { subscriptionId: id, url: row.url, secrets },
        eventId,
        { ...occurrence(item), eventId, cursor: item.cursor },
        send,
      )
      const settledAt = nowDate()
      let lost = page.truncated
      if (!result.ok) {
        const attempts = row.retryEventId === item.id ? row.attempts + 1 : 1
        const log = { subscriptionId: id, eventId, attempts, reason: result.reason }
        const delay = result.retryable ? RETRY_DELAYS_MS[attempts - 1] : undefined
        if (delay !== undefined) {
          logger.info(log, 'mcp webhook delivery failed')
          await settle({
            retryEventId: item.id,
            attempts,
            nextAttemptAt: new Date(settledAt.getTime() + delay),
            leaseUntil: null,
          })
          return
        }
        logger.warn(log, 'mcp webhook delivery gave up')
        // 410 は受け取る側が要らないと答えたものなので、取りこぼしではない
        lost ||= !result.rejected
      }
      if (
        !(await settle({
          cursor: item.cursor,
          retryEventId: null,
          attempts: 0,
          ...(lost && { truncated: true }),
          leaseUntil: new Date(settledAt.getTime() + LEASE_MS),
        }))
      ) {
        return
      }
    }
  } finally {
    await settle({ leaseUntil: null })
  }
}

type Job = { id: string; userId: string }

const queue: Job[] = []
/** 処理中・処理待ちの購読 */
const scheduled = new Set<string>()
/** 利用者ごとの処理中の数 */
const activeByUser = new Map<string, number>()
let active = 0

/** 処理中の購読があるか(メンテナンスへの切り替えを待たせる) */
export const isMcpEventWebhookBusy = (): boolean => active > 0

const start = ({ id, userId }: Job, send?: WebhookSender): void => {
  active++
  activeByUser.set(userId, (activeByUser.get(userId) ?? 0) + 1)
  void deliverMcpEventWebhook(id, send)
    .catch((error: unknown) => logger.error({ error, subscriptionId: id }, 'mcp webhook dispatch failed'))
    .finally(() => {
      active--
      const rest = (activeByUser.get(userId) ?? 1) - 1
      if (rest > 0) {
        activeByUser.set(userId, rest)
      } else {
        activeByUser.delete(userId)
      }
      scheduled.delete(id)
      drain(send)
    })
}

const drain = (send?: WebhookSender): void => {
  while (active < MAX_CONCURRENCY) {
    const next = queue.findIndex(({ userId }) => (activeByUser.get(userId) ?? 0) < MAX_CONCURRENCY_PER_USER)
    if (next < 0) {
      return
    }
    start(queue.splice(next, 1)[0], send)
  }
}

/** 送ってよい時刻になっている購読の処理を始める。終わりは待たない(遅い送信先が次の周を止めないように) */
export const runMcpEventWebhookDispatch = async (send?: WebhookSender): Promise<void> => {
  const now = nowDate()
  const rows = await prisma.mcpEventSubscription.findMany({
    where: {
      expiresAt: { gt: now },
      nextAttemptAt: { lte: now },
      OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
    },
    select: { id: true, userId: true },
  })
  for (const { id, userId } of rows) {
    if (!scheduled.has(id)) {
      scheduled.add(id)
      queue.push({ id, userId })
    }
  }
  drain(send)
}
