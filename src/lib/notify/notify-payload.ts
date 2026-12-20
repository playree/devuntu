/**
 * 通知ペイロードの定義(サーバー専用)
 *
 * アウトボックスの `payload` に入れる値をイベントごとに定義する。
 * 配信はトリガーの発生から遅れて走り、その間にチケットやコメントが消えることもあるため、
 * 文面に出すものは投入時にスナップショットしてここへ入れる(配信時に引き直さない)。
 *
 * `satisfies Record<NotifyEvent, ...>` を付けているので、`NotifyEvent` へイベントを足すと
 * 定義漏れがコンパイルエラーになる。
 */

import {
  AgentRunAction,
  type AgentTaskState,
  DueRemindKind,
  type NotifyEvent,
  WikiAnnouncementNotifyKind,
} from '@/generated/prisma/enums'
import { z } from 'zod'
import { errValidation } from '../error'

/** チケットのイベント(wiki_announcement 以外)が持つチケットの参照。件名とリンクの組み立てに使う */
const scTicketRef = z.object({
  ticketId: z.string().min(1),
  /**
   * チャネル通知の宛先を引くためのボード。
   *
   * チケットが消えても宛先を辿れるようスナップショットする。旧バージョンで投入された行にも
   * 対応できるよう任意にしてあり、無い場合はチャネル通知の宛先が空になる(DM は届く)。
   */
  boardId: z.string().min(1).optional(),
  /** 利用者向けの表示ID(`KEY-番号`) */
  displayId: z.string().min(1),
  ticketTitle: z.string(),
})

/** 抜粋は `commentExcerpt()` を通した1行。空になったものは持たせない */
const scExcerpt = z.string().min(1).optional()

const scMention = scTicketRef.extend({
  /** コメント経由のメンションのみ。チケット本文のメンションでは省略する */
  commentId: z.string().min(1).optional(),
  excerpt: scExcerpt,
  /** メンションした本人の表示名 */
  fromName: z.string(),
})

/** 実行後のチケットの処理状態。終了時のみ通知するので未着手 / 処理中は受け取らない */
export const AGENT_RUN_NOTIFY_STATES = ['planned', 'done', 'failed', 'skipped'] as const satisfies AgentTaskState[]
export type AgentRunNotifyState = (typeof AGENT_RUN_NOTIFY_STATES)[number]

const scAgentRun = scTicketRef.extend({
  runId: z.string().min(1),
  /** 実行したエージェントの表示名 */
  agentName: z.string(),
  action: z.enum(AgentRunAction),
  /** 終了時のみ通知するので running は受け取らない */
  status: z.enum(['succeeded', 'failed', 'skipped']),
  /** 次に利用者が何をすればよいかを文面に出すために使う。旧バージョンで投入された行には無い */
  state: z.enum(AGENT_RUN_NOTIFY_STATES).optional(),
  excerpt: scExcerpt,
  /** Json を経由すると文字列になるので、読み出し側で Date へ戻す */
  startedAt: z.coerce.date(),
  finishedAt: z.coerce.date(),
})

const scTicketAssigned = scTicketRef.extend({
  /** 担当者を変えた本人の表示名 */
  fromName: z.string(),
  /** 新しい担当者の表示名。宛先が本人でないチャネル通知で「誰が担当になったか」に使う */
  assigneeName: z.string().optional(),
  /** チケットの作成と同時に担当を付けた。作成の通知も届くチャンネルへは送らない */
  onCreate: z.boolean().optional(),
})

/** 作成 / 完了はチャネル通知のみ。操作した人の名前だけを出す */
const scTicketChanged = scTicketRef.extend({
  fromName: z.string(),
})

const scTicketCreated = scTicketChanged.extend({
  /** 作成と同時に付けた担当者の表示名。担当の通知と 2 通に分かれないよう作成の通知に載せる */
  assigneeName: z.string().optional(),
})

const scTicketCompleted = scTicketChanged.extend({
  /** PR のマージで自動完了したときの、最後に閉じた PR(`owner/name#123`)。このときは操作した人がいない(fromName は空) */
  pullRequest: z.string().min(1).optional(),
})

const scTicketMergeHeld = scTicketRef.extend({
  /** 保留のきっかけになった PR / MR(`owner/name#123` / `group/project!45`) */
  pullRequest: z.string().min(1),
  /** 未達の受け入れ条件の件数 */
  unmetCount: z.number().int().min(1),
})

const scTicketDue = scTicketRef.extend({
  kind: z.enum(DueRemindKind),
  /** 期限(YYYY-MM-DD) */
  dueDate: z.iso.date(),
})

const scAnnouncement = scTicketRef.extend({
  commentId: z.string().min(1),
  /** 投稿した本人の表示名 */
  fromName: z.string(),
  /** `announcementText()` を通した本文。改行を残す */
  excerpt: z.string().min(1),
})

/**
 * Wiki のアナウンス。チケットを参照しないので `scTicketRef` を継承しない。
 * 宛先(スペースのチャンネル)は配信時に spaceId から引く
 */
const scWikiAnnouncement = z.object({
  spaceId: z.string().min(1),
  /** ページ指定(`KEY/番号`)とリンクに使う */
  spaceKey: z.string().min(1),
  pageId: z.string().min(1),
  pageNumber: z.number().int().min(1),
  pageTitle: z.string(),
  kind: z.enum(WikiAnnouncementNotifyKind),
  /** 送った本人の表示名 */
  fromName: z.string(),
  /** 本文の前に添える一言。利用者が書いたまま(記法を落とさない) */
  message: z.string().min(1).optional(),
  /** Slack の投稿の先頭に付けるメンション。付けないときと、メンションを持つ前に投入された行には無い */
  mention: z.enum(['here', 'channel']).optional(),
  /**
   * 本文を `announcementText()` に通したもの。改行を残す。
   * 一言を `message` に分ける前に投入された行では、一言があればここに一言が入っている。
   * `markdown` があれば Slack の通知バナー(フォールバック)にだけ使う
   */
  excerpt: scExcerpt,
  /** 本文を `announcementMarkdown()` に通したもの。Slack の markdown ブロックで送る。旧形式の行には無い */
  markdown: z.string().min(1).optional(),
})

/** イベントごとのペイロード定義。イベントを足すとここが型エラーになる */
export const NOTIFY_PAYLOAD_SCHEMA = {
  mention: scMention,
  agent_run: scAgentRun,
  ticket_assigned: scTicketAssigned,
  ticket_created: scTicketCreated,
  ticket_completed: scTicketCompleted,
  ticket_merge_held: scTicketMergeHeld,
  ticket_due: scTicketDue,
  announcement: scAnnouncement,
  wiki_announcement: scWikiAnnouncement,
} as const satisfies Record<NotifyEvent, z.ZodType>

export type NotifyPayloadMap = { [E in NotifyEvent]: z.infer<(typeof NOTIFY_PAYLOAD_SCHEMA)[E]> }
export type NotifyPayload<E extends NotifyEvent = NotifyEvent> = NotifyPayloadMap[E]

/**
 * アウトボックスから読み出したペイロードを検証する。
 *
 * 形が壊れた行は文面を組み立てられないので、配信側でその行だけを諦めさせる。
 */
export const parseNotifyPayload = <E extends NotifyEvent>(event: E, payload: unknown): NotifyPayload<E> => {
  const parsed = NOTIFY_PAYLOAD_SCHEMA[event].safeParse(payload)
  if (!parsed.success) {
    throw errValidation(`invalid notify payload: ${event}`)
  }
  return parsed.data as NotifyPayload<E>
}
