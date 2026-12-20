/**
 * 通知の文面(サーバー専用)
 *
 * ペイロードと宛先のロケールから、チャネルに依らない見出し・本文・リンクを組み立てる。
 * チャネル別の配信(`notify-email.ts` / `notify-slack.ts`)はここから先だけを見るので、
 * イベントを足しても配信側は変わらない。
 *
 * `satisfies Record<NotifyEvent, ...>` を付けているので、`NotifyEvent` へイベントを足すと
 * 定義漏れがコンパイルエラーになる。
 */

import type { DueRemindKind, NotifyEvent } from '@/generated/prisma/enums'
import type { LocaleItemBase } from '@/locale'
import { t } from '@/locale/server'
import { AGENT_RUN_ACTION_LOCALE, AGENT_RUN_STATUS_LOCALE, agentRunDuration } from '../agent/agent'
import { makeUrl } from '../server-utils'
import type { SlackMention } from '../slack/slack'
import { commentAnchorId, ticketShortPath } from '../ticket/ticket-id'
import { wikiPagePath, wikiPageRef } from '../wiki/wiki-rule'
import type { AgentRunNotifyState, NotifyPayload } from './notify-payload'

/**
 * 宛先の種別。
 *
 * 同じイベントでも、本人へ送る DM と第三者が見るチャンネルでは文面が変わる
 * (担当変更を「あなたを」と書けるのは DM だけ)。
 */
export type NotifyAudience = 'dm' | 'channel'

export type NotifyContent = {
  /** 見出し。メールの件名にもそのまま使えるよう、対象の参照(チケットの表示ID・Wiki の `KEY/番号`)を先頭に置く */
  subject: string
  /** 誰が何をしたかの一文。宛先のロケールで解決済み */
  body: string
  /** 遷移先の絶対URL */
  url: string
  /** 引用として出す抜粋。無い場合は持たせない。`markdown` があれば Slack では通知バナーにだけ使う */
  excerpt?: string
  /** Slack の markdown ブロックで出す本文(Wiki のアナウンス)。無い場合は持たせない */
  markdown?: string
  /** 遷移先を開くボタンの文言(Slack) */
  openLabel: string
  /** Slack の投稿の先頭に付けるメンション(Wiki のアナウンス)。無い場合は持たせない */
  slackMention?: SlackMention
  /** 端末上で通知を畳むまとめキー(Web プッシュの tag)。同じ対象(チケット・Wiki のページ)の通知は 1 件に畳む */
  tag: string
}

/**
 * チケットの通知に共通の見出し・まとめキー・ボタンの文言。
 * 見出しは表示IDを先頭に置く。受け取った側が本文を開かなくてもどのチケットの話かが分かる。
 * 利用者の入力(チケット名)を含むため、ログには出さない。
 */
const ticketHeading = (
  { ticketId, displayId, ticketTitle }: { ticketId: string; displayId: string; ticketTitle: string },
  locale: string | null,
) => ({
  subject: `[${displayId}] ${ticketTitle}`,
  tag: ticketId,
  openLabel: t(locale, 'slack_msg_open_ticket'),
})

/** チケットの短縮URL(`/t/<表示ID>`) */
const shortUrl = (displayId: string, commentId?: string) =>
  makeUrl(commentId ? `${ticketShortPath(displayId)}#${commentAnchorId(commentId)}` : ticketShortPath(displayId))

type ContentBuilder<E extends NotifyEvent> = (
  payload: NotifyPayload<E>,
  locale: string | null,
  audience: NotifyAudience,
) => NotifyContent

/**
 * エージェント実行の文面。通知を受けた人がそれを合図に動けるよう、実行後の状態から次にすることを示す。
 * 状態を持たない旧形式の行は `notify_msg_agent_run_finished` で送る。
 */
const AGENT_RUN_NOTIFY_MSG = {
  planned: 'notify_msg_agent_run_planned',
  done: 'notify_msg_agent_run_done',
  failed: 'notify_msg_agent_run_failed',
  skipped: 'notify_msg_agent_run_skipped',
} as const satisfies Record<AgentRunNotifyState, LocaleItemBase>

const TICKET_DUE_MSG = {
  day_before: 'notify_msg_ticket_due_day_before',
  due_day: 'notify_msg_ticket_due_due_day',
} as const satisfies Record<DueRemindKind, LocaleItemBase>

const BUILDERS = {
  /**
   * メンションのリンク先は短縮URL。
   * コメント宛のときだけ、該当コメントの位置まで開けるようフラグメントを付ける。
   */
  mention: (payload, locale) => {
    const { displayId, commentId, excerpt, fromName } = payload
    return {
      ...ticketHeading(payload, locale),
      body: t(locale, commentId ? 'notify_msg_mentioned_comment' : 'notify_msg_mentioned', { from: fromName }),
      url: shortUrl(displayId, commentId).toString(),
      ...(excerpt && { excerpt }),
    }
  },

  /**
   * エージェント実行結果のリンク先は**短縮URLではなくチケット詳細**(`/tickets/<id>`)。
   * 短縮URLはボードメンバーの可視スコープで解決するため、実行履歴の一覧
   * (`agent-run-history.tsx`)と同じ判断に揃えている。
   */
  agent_run: (payload, locale) => {
    const { ticketId, agentName, action, status, state, excerpt, startedAt, finishedAt } = payload
    const param = {
      agent: agentName,
      action: t(locale, AGENT_RUN_ACTION_LOCALE[action]),
      duration: agentRunDuration(startedAt, finishedAt),
    }
    return {
      ...ticketHeading(payload, locale),
      body: state
        ? t(locale, AGENT_RUN_NOTIFY_MSG[state], param)
        : t(locale, 'notify_msg_agent_run_finished', { ...param, result: t(locale, AGENT_RUN_STATUS_LOCALE[status]) }),
      url: makeUrl(`/tickets/${ticketId}`).toString(),
      ...(excerpt && { excerpt }),
    }
  },

  /**
   * 担当変更は宛先で文面が変わる。DM は本人へ送るので「あなたを」、
   * チャンネルは第三者が読むので担当者の名前を出す。
   */
  ticket_assigned: (payload, locale, audience) => ({
    ...ticketHeading(payload, locale),
    body:
      audience === 'dm'
        ? t(locale, 'notify_msg_ticket_assigned', { from: payload.fromName })
        : t(locale, 'notify_msg_ticket_assigned_channel', {
            from: payload.fromName,
            assignee: payload.assigneeName ?? '',
          }),
    url: shortUrl(payload.displayId).toString(),
  }),

  ticket_created: (payload, locale) => ({
    ...ticketHeading(payload, locale),
    body: payload.assigneeName
      ? t(locale, 'notify_msg_ticket_created_with_assignee', { from: payload.fromName, assignee: payload.assigneeName })
      : t(locale, 'notify_msg_ticket_created', { from: payload.fromName }),
    url: shortUrl(payload.displayId).toString(),
  }),

  ticket_completed: (payload, locale) => ({
    ...ticketHeading(payload, locale),
    body: payload.pullRequest
      ? t(locale, 'notify_msg_ticket_completed_by_pr', { pr: payload.pullRequest })
      : t(locale, 'notify_msg_ticket_completed', { from: payload.fromName }),
    url: shortUrl(payload.displayId).toString(),
  }),

  ticket_merge_held: (payload, locale) => ({
    ...ticketHeading(payload, locale),
    body: t(locale, 'notify_msg_ticket_merge_held', { pr: payload.pullRequest, count: String(payload.unmetCount) }),
    url: shortUrl(payload.displayId).toString(),
  }),

  ticket_due: (payload, locale) => ({
    ...ticketHeading(payload, locale),
    body: t(locale, TICKET_DUE_MSG[payload.kind], { due: payload.dueDate }),
    url: shortUrl(payload.displayId).toString(),
  }),

  /** アナウンスは本文そのものが知らせたい内容なので、改行を残した本文を抜粋の位置に出す */
  announcement: (payload, locale) => ({
    ...ticketHeading(payload, locale),
    body: t(locale, 'notify_msg_announcement', { from: payload.fromName }),
    url: shortUrl(payload.displayId, payload.commentId).toString(),
    excerpt: payload.excerpt,
  }),

  /**
   * Wiki のアナウンス。見出しはページ指定(`KEY/番号`)を先頭に置き、初回と更新で文面を分ける。
   * 一言は文面に続けて出し、本文は Slack の markdown ブロック(旧形式の行は引用の抜粋)で出す
   */
  wiki_announcement: (payload, locale) => {
    const page = { key: payload.spaceKey, number: payload.pageNumber }
    const body = t(
      locale,
      payload.kind === 'updated' ? 'notify_msg_wiki_announcement_updated' : 'notify_msg_wiki_announcement_published',
      { from: payload.fromName },
    )
    return {
      subject: `[${wikiPageRef(page)}] ${payload.pageTitle}`,
      body: payload.message ? `${body}\n${payload.message}` : body,
      url: makeUrl(wikiPagePath(page)).toString(),
      ...(payload.excerpt && { excerpt: payload.excerpt }),
      ...(payload.markdown && { markdown: payload.markdown }),
      ...(payload.mention && { slackMention: payload.mention }),
      openLabel: t(locale, 'slack_msg_open_wiki_page'),
      tag: `wiki:${payload.pageId}`,
    }
  },
} as const satisfies { [E in NotifyEvent]: ContentBuilder<E> }

/**
 * 通知の文面を組み立てる。
 *
 * 宛先がチャンネルの通知はロケールを解決する相手がいないので、呼び出し側が `locale` に
 * null を渡して既定ロケール(`DEFAULT_LOCALE`)へ固定する。
 */
export const buildNotifyContent = <E extends NotifyEvent>(
  event: E,
  payload: NotifyPayload<E>,
  locale: string | null,
  audience: NotifyAudience,
): NotifyContent => (BUILDERS[event] as ContentBuilder<E>)(payload, locale, audience)
