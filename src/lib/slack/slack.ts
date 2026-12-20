/**
 * Slack 連携ユーティリティ
 *
 * NOTE: このファイルはクライアント('use client')からも import されるため、
 * サーバー専用の処理(prisma / Slack API 呼び出しなど)は `slack-server.ts` に配置する。
 */

import { textPrefix, truncate } from '../text-util'

/** Slack 連携用の OAuth プロバイダ ID */
export const SLACK_PROVIDER_ID = 'slack'

/**
 * Slack のチャンネルID。公開は `C`、古いプライベートチャンネルは `G` で始まる。
 * ユーザーID(`U...`)やチャンネル名(`#general`)を保存させないための入口の検査で、
 * 実在の確認は保存時に `listSlackChannels()` の結果と突き合わせて行う。
 */
export const SLACK_CHANNEL_ID_PATTERN = /^[CG][A-Z0-9]{7,}$/

/** Block Kit の section が受け付ける mrkdwn の上限。超えると chat.postMessage が invalid_blocks で落ちる */
const SECTION_TEXT_MAX = 3000

/** 送信結果の分類。呼び出し側はこれだけを見て後処理を決める */
export type SlackSendOutcome =
  /** 送信成功 */
  | 'ok'
  /** 宛先の Slack ユーザーが見つからない。その宛先だけ諦める */
  | 'unlinked'
  /** Bot トークンが無効。以降の宛先も全滅するので送信を打ち切る */
  | 'revoked'
  /** レート制限。Retry-After に従って一度だけ再送する */
  | 'rate_limited'
  /** Slack 側の一時障害 */
  | 'retryable'
  /** その他・未知のエラー */
  | 'failed'

/**
 * Slack の error コードを後処理の分類へ落とす。
 * 未知のコードは 'failed' に寄せ、送信を止めない(新しいコードが増えても壊れないようにする)。
 */
export const classifySlackError = (error: string | undefined): SlackSendOutcome => {
  switch (error) {
    case undefined:
      return 'failed'
    case 'channel_not_found':
    // Bot が会話に参加していない。unfurl では招待されるまでどの投稿も展開できない
    case 'not_in_channel':
    case 'user_not_found':
    case 'users_not_found':
    case 'is_bot':
      return 'unlinked'
    case 'token_revoked':
    case 'token_expired':
    case 'account_inactive':
    case 'invalid_auth':
    case 'not_authed':
      return 'revoked'
    case 'ratelimited':
    case 'rate_limited':
      return 'rate_limited'
    case 'service_unavailable':
    case 'fatal_error':
    case 'internal_error':
    case 'request_timeout':
      return 'retryable'
    default:
      return 'failed'
  }
}

/**
 * Slack mrkdwn のエスケープ。
 *
 * 利用者の入力(チケットのタイトルなど)をそのまま流すと `<!channel>` や `<@U123>` が
 * 特殊記法として解釈されてしまうため、メッセージに載せる前に必ず通す。
 * `&` を最初に置換しないと、後続の置換が生んだ `&lt;` をさらに変換して二重エスケープになる。
 */
export const escapeSlackText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * `*<url|ラベル>*` の mrkdwn リンクを組み立てる。
 *
 * 組み立ててから上限で切ると閉じの `>*` まで落ちてリンク記法が壊れるため、
 * 記法の分を差し引いた残りをラベルの予算にして先に詰める。
 * URL だけで上限に届く場合はリンクを諦めてラベルだけ返す(壊れた記法よりましなため)。
 */
const boldLink = (url: string, label: string, max: number) => {
  const budget = max - `*<${url}|>*`.length
  return budget > 0 ? `*<${url}|${truncate(label, budget)}>*` : truncate(label, max)
}

/** section の fields が受け付ける要素数の上限。超えると invalid_blocks で落ちる */
const SECTION_FIELDS_MAX = 10

/** fields の 1 要素あたりの上限 */
const FIELD_TEXT_MAX = 2000

export type TicketUnfurlParam = {
  /**
   * 見出しのリンク先。
   * 貼られた文字列ではなく自前で組み立てた正規形を渡すこと(`>` などで mrkdwn が崩れる)。
   */
  url: string
  /** 表示ID(`KEY-番号`) */
  displayId: string
  /** チケット名。利用者入力を含むのでエスケープ前の生文字列を渡す */
  title: string
  /** 見出しの下に 2 列で並べる項目。値が空のものは呼び出し側で落とさなくてよい */
  fields: { label: string; value: string }[]
}

/**
 * チケットURLのプレビュー(chat.unfurl の attachment)ブロックを組み立てる。
 *
 * unfurl はチャンネルの全員に見えるため、貼った本人に閲覧権限があることを
 * 呼び出し側(`slack-unfurl.ts`)で確認した上で渡すこと。
 */
export const buildTicketUnfurlBlocks = ({ url, displayId, title, fields }: TicketUnfurlParam): unknown[] => {
  const heading = {
    type: 'section',
    text: {
      type: 'mrkdwn',
      text: boldLink(url, `[${escapeSlackText(displayId)}] ${escapeSlackText(title)}`, SECTION_TEXT_MAX),
    },
  }

  const filled = fields
    .filter(({ value }) => !!value)
    .slice(0, SECTION_FIELDS_MAX)
    .map(({ label, value }) => ({
      type: 'mrkdwn',
      text: truncate(`*${escapeSlackText(label)}*\n${escapeSlackText(value)}`, FIELD_TEXT_MAX),
    }))

  return filled.length > 0 ? [heading, { type: 'section', fields: filled }] : [heading]
}

/** 投稿の先頭に付けられるメンション */
export type SlackMention = 'here' | 'channel'

/**
 * メンションの特殊記法(`<!here>` / `<!channel>`)と、後ろに続ける空白。
 * 利用者の入力はエスケープして効かせないので、ここで組み立てたものだけが通知を飛ばす
 */
const mentionPrefix = (mention: SlackMention | undefined) => (mention ? `<!${mention}> ` : '')

export type LinkMessageParam = {
  /** 見出し(チケットの表示ID + チケット名、Wiki の `KEY/番号` + ページ名など)。利用者入力を含むのでエスケープ前の生文字列を渡す */
  subject: string
  /** 対象(チケット・Wiki のページ)を開く URL */
  url: string
  /** 「〇〇さんがメンションしました」などの本文。呼び出し側でロケール解決済みのものを渡す */
  body: string
  /** 引用として本文の下に出す抜粋(コメント本文 / エージェントの報告要約 / アナウンスの本文)。利用者入力を含むので生文字列を渡す */
  excerpt?: string
  /**
   * markdown ブロックで本文の下に出す Markdown(Wiki のアナウンス)。Slack 向けのエスケープ済みのものを渡す。
   * 渡すと blocks では抜粋の引用を出さず、`text`(通知バナー)にだけ抜粋を使う
   */
  markdown?: string
  /** ボタンのラベル */
  openLabel: string
  /** 投稿の先頭に付けるメンション(Wiki のアナウンス)。通知バナーと最初の section の両方に付ける */
  mention?: SlackMention
}

/**
 * 上限に収まる範囲で行を積む。
 *
 * 予算を使い切った行は落とす(中途半端に 1 文字だけ残すより、その行が無い方が読める)。
 * 各行の前に入る改行 1 文字も予算に含める。
 */
const fitLines = (lines: string[], max: number): string => {
  const fitted: string[] = []
  let budget = max

  for (const line of lines) {
    // 先頭行以外は改行の分を差し引く
    const room = fitted.length === 0 ? budget : budget - 1
    if (!line || room <= 0) {
      continue
    }
    const text = truncate(line, room)
    fitted.push(text)
    budget = room - text.length
  }

  return fitted.join('\n')
}

/** 文字参照(`&amp;` など)の途中で切れた末尾。壊れた参照を Slack へ送らないよう、切り詰めた後に落とす */
const RE_PARTIAL_ENTITY = /&[a-z]*$/

/**
 * 抜粋を行ごとに `>` を付けた引用にして、上限に収める。
 *
 * mrkdwn の引用は行頭の `>` でしか続かない(アナウンスの本文は改行を残して渡ってくる)。
 * 収まらない行は途中で切らずに落とし、続きがあることを `>…` で示す(行や URL の途中で切れた告知より読める)。
 * 1 行目は落とすと何も残らないので、文字参照を壊さない位置で切り詰める。
 */
const fitQuote = (excerpt: string, max: number): string => {
  const fitted: string[] = []
  let budget = max

  for (const line of escapeSlackText(excerpt).split('\n')) {
    const quoted = `>${line}`
    // 先頭行以外は改行の分を差し引く
    const room = fitted.length === 0 ? budget : budget - 1
    if (quoted.length <= room) {
      fitted.push(quoted)
      budget = room - quoted.length
      continue
    }
    // `>…` の 2 文字も入らなければ何も足さない
    if (room >= 2) {
      fitted.push(fitted.length === 0 ? `${textPrefix(quoted, room - 1).replace(RE_PARTIAL_ENTITY, '')}…` : '>…')
    }
    break
  }

  return fitted.join('\n')
}

/** 見出し・本文を積んだ残りの予算で、抜粋の引用を後ろに付ける */
const withQuote = (lines: string[], excerpt: string | undefined): string => {
  const head = fitLines(lines, SECTION_TEXT_MAX)
  // 引用の前に入る改行 1 文字も予算に含める
  const quote = excerpt ? fitQuote(excerpt, SECTION_TEXT_MAX - head.length - 1) : ''
  return quote ? `${head}\n${quote}` : head
}

/**
 * 対象へのリンクを持つ通知の chat.postMessage ペイロードを組み立てる。
 * 見出しのリンクと、対象を開くボタンを持つ。DM・ボードのチャンネル通知・Wiki スペースのチャンネル通知で共用する。
 *
 * `text` は通知バナー / プッシュ通知のフォールバックに使われるため必ず埋める
 * (blocks だけだと通知に本文が出ない)。抜粋もここに含めて、開かなくても内容が分かるようにする。
 */
export const buildLinkMessage = ({ subject, url, body, excerpt, markdown, openLabel, mention }: LinkMessageParam) => {
  const safeSubject = escapeSlackText(subject)
  const safeBody = escapeSlackText(body)
  const prefix = mentionPrefix(mention)

  // 見出しのリンクを先に確定させ、余った分を本文・抜粋の順に割り当てる。
  // メンションの分を差し引いてから組むので、上限で切られてもリンクの記法は壊れない
  const heading = `${prefix}${boldLink(url, safeSubject, SECTION_TEXT_MAX - prefix.length)}`

  return {
    // 切り詰めは行末から行うので、先頭のメンションは残る
    text: withQuote([`${prefix}${safeSubject}`, safeBody], excerpt),
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          // 自由入力中の @here / @channel などの自動変換を止め、明示した特殊記法だけを効かせる
          verbatim: true,
          text: markdown ? fitLines([heading, safeBody], SECTION_TEXT_MAX) : withQuote([heading, safeBody], excerpt),
        },
      },
      ...(markdown ? [{ type: 'markdown', text: markdown }] : []),
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: openLabel },
            url,
          },
        ],
      },
    ],
  }
}
