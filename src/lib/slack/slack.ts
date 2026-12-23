/**
 * Slack 連携ユーティリティ
 *
 * NOTE: このファイルはクライアント('use client')からも import されるため、
 * サーバー専用の処理(prisma / Slack API 呼び出しなど)は `slack-server.ts` に配置する。
 */

import { RE_PLAIN_URL, splitBareUrl } from '../notify/notify-markdown-syntax'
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

/** ホスト名まで書かれた URL(`https://...` のような書きかけをリンクにしない) */
const RE_URL_WITH_HOST = /^https?:\/\/[\w%]/

/** 括弧で囲んだ URL は、パス内の対応する括弧を飛ばして外側の閉じ括弧までに限る */
const insideParentheses = (matched: string): string => {
  let depth = 0
  for (let i = 0; i < matched.length; i++) {
    if (matched[i] === '(') {
      depth++
    } else if (matched[i] === ')') {
      if (depth === 0) {
        return matched.slice(0, i)
      }
      depth--
    }
  }
  return matched
}

/** 「を参照」などの助詞「を」を除き、日本語の続きは URL の一部か判別できない */
const RE_JAPANESE_SUFFIX = /^(?!を)[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー]/u

/** mrkdwn のコード(1 つ目のグループ)か、本文に直接書いた URL */
const RE_CODE_OR_URL = new RegExp(`(\`\`\`[\\s\\S]+?\`\`\`|\`[^\`\\n]+\`)|${RE_PLAIN_URL.source}`, 'g')

/**
 * {@link escapeSlackText} に加えて、http(s) の URL を `<url>` の明示リンクにする。
 *
 * `verbatim: true` の section では Slack が URL を自動でリンクにしないため、こちらで組み立てる。
 * コードの中の URL は変換しない。途中で切れたとみなせる URL(抜粋の上限で切れて末尾が `…` のもの、
 * 日本語が続くものなど)も、別のページを開きかねないため変換しない。
 */
export const linkifySlackText = (text: string): string => {
  let linked = ''
  let rest = 0

  const pattern = new RegExp(RE_CODE_OR_URL)
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) {
    const [raw, code] = match
    if (code) {
      continue
    }
    const matched = text[match.index - 1] === '(' ? insideParentheses(raw) : raw
    const end = match.index + matched.length
    // 閉じ括弧の直後から次の URL が始まることもある
    pattern.lastIndex = end
    const tail = text.slice(end)
    if (
      tail === '…' ||
      tail.startsWith('|') ||
      /^https?:\/\/[^/]*\.[^\x00-\x7F]/.test(matched + tail.slice(0, 1)) ||
      (!matched.endsWith('(') && !matched.endsWith('[') && RE_JAPANESE_SUFFIX.test(tail))
    ) {
      continue
    }
    const { url } = splitBareUrl(matched)
    if (!RE_URL_WITH_HOST.test(url)) {
      continue
    }
    linked += `${escapeSlackText(text.slice(rest, match.index))}<${escapeSlackText(url)}>`
    rest = match.index + url.length
  }

  return linked + escapeSlackText(text.slice(rest))
}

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
  /** 末尾に置く、対象を開くリンクのラベル(先頭の絵文字はこちらで付ける) */
  openLabel: string
  /** 投稿の先頭に付けるメンション(Wiki のアナウンス)。通知バナーと最初の section の両方に付ける */
  mention?: SlackMention
}

/** 文字参照(`&amp;` など)やリンク(`<url>`)の途中で切れた末尾 */
const RE_PARTIAL_TAIL = /(?:&[a-z]*|<[^>]*)$/

/** エスケープ・リンク化を済ませた文字列を上限で切る。壊れた文字参照やリンクの記法は Slack へ送らない */
const truncateMrkdwn = (text: string, max: number): string =>
  text.length <= max ? text : `${textPrefix(text, max - 1).replace(RE_PARTIAL_TAIL, '')}…`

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
    const text = truncateMrkdwn(line, room)
    fitted.push(text)
    budget = room - text.length
  }

  return fitted.join('\n')
}

/**
 * 抜粋(エスケープ済み)を行ごとに `>` を付けた引用にして、上限に収める。
 *
 * mrkdwn の引用は行頭の `>` でしか続かない(アナウンスの本文は改行を残して渡ってくる)。
 * 収まらない行は途中で切らずに落とし、続きがあることを `>…` で示す(行や URL の途中で切れた告知より読める)。
 * 1 行目は落とすと何も残らないので、文字参照やリンクを壊さない位置で切り詰める。
 */
const fitQuote = (excerpt: string, max: number): string => {
  const fitted: string[] = []
  let budget = max

  for (const line of excerpt.split('\n')) {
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
      fitted.push(fitted.length === 0 ? truncateMrkdwn(quoted, room) : '>…')
    }
    break
  }

  return fitted.join('\n')
}

/** 見出し・本文を積んだ残りの予算で、抜粋(エスケープ済み)の引用を後ろに付ける */
const withQuote = (lines: string[], excerpt: string | undefined): string => {
  const head = fitLines(lines, SECTION_TEXT_MAX)
  // 引用の前に入る改行 1 文字も予算に含める
  const quote = excerpt ? fitQuote(excerpt, SECTION_TEXT_MAX - head.length - 1) : ''
  return quote ? `${head}\n${quote}` : head
}

/**
 * 対象へのリンクを持つ通知の chat.postMessage ペイロードを組み立てる。
 * 見出しと末尾に、対象を開くリンクを持つ。DM・ボードのチャンネル通知・Wiki スペースのチャンネル通知で共用する。
 *
 * `text` は通知バナー / プッシュ通知のフォールバックに使われるため必ず埋める
 * (blocks だけだと通知に本文が出ない)。抜粋もここに含めて、開かなくても内容が分かるようにする。
 */
export const buildLinkMessage = ({ subject, url, body, excerpt, markdown, openLabel, mention }: LinkMessageParam) => {
  const safeSubject = escapeSlackText(subject)
  const linkedBody = linkifySlackText(body)
  const prefix = mentionPrefix(mention)

  // 見出しのリンクを先に確定させ、余った分を本文・抜粋の順に割り当てる。
  // メンションの分を差し引いてから組むので、上限で切られてもリンクの記法は壊れない
  const heading = `${prefix}${boldLink(url, safeSubject, SECTION_TEXT_MAX - prefix.length)}`

  return {
    // 切り詰めは行末から行うので、先頭のメンションは残る
    text: withQuote([`${prefix}${safeSubject}`, escapeSlackText(body)], excerpt && escapeSlackText(excerpt)),
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          // 自由入力中の @here / @channel などの自動変換を止め、明示した特殊記法だけを効かせる。
          // URL の自動リンク化も止まるので、linkifySlackText() で明示リンクにしておく
          verbatim: true,
          text: markdown
            ? fitLines([heading, linkedBody], SECTION_TEXT_MAX)
            : withQuote([heading, linkedBody], excerpt && linkifySlackText(excerpt)),
        },
      },
      ...(markdown ? [{ type: 'markdown', text: markdown }] : []),
      {
        // ボタンは url だけのものでも押すたびに Slack がアプリへ応答を求め、受け口(Interactivity)が無いと注意を出すので使わない
        type: 'section',
        text: {
          type: 'mrkdwn',
          verbatim: true,
          text: boldLink(url, `🔗 ${escapeSlackText(openLabel)}`, SECTION_TEXT_MAX),
        },
      },
    ],
  }
}
