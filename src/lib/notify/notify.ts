/**
 * 通知の共通定義
 *
 * NOTE: このファイルはクライアント('use client')からも import されるため、
 * サーバー専用の処理は `notify-setting.ts`(設定の読み書き)、`notify-trigger.ts`(投入)、
 * `notify-dispatch.ts`(配信) に配置する。
 */

import type { NotifyEvent, NotifyChannel as PrismaNotifyChannel } from '@/generated/prisma/enums'
import { DAY_MS } from '@/lib/day'
import { findMentions, stripCodeSpans } from '../board/mention'
import { truncate } from '../text-util'

/** 通知イベントの種別。Prisma の enum と同じ並びで持つ(tests/lib/notify/notify.test.ts で一致を固定する) */
export const NOTIFY_EVENTS = [
  'mention',
  'agent_run',
  'ticket_assigned',
  'ticket_created',
  'ticket_completed',
  'ticket_merge_held',
  'ticket_due',
  'announcement',
  'wiki_announcement',
] as const satisfies readonly NotifyEvent[]

export type NotifyEventSpec = {
  /** ユーザーごとの設定(`/account` の通知設定)に出す DM 通知か。宛先がチャンネルだけのイベントは `UserNotifySetting` で表せない */
  dm: boolean
  /** チャンネルの宛先の決め方。board: ボードの通知設定で選ぶ / space: Wiki スペースの通知先 / null: チャンネルへは送らない */
  channel: 'board' | 'space' | null
}

/**
 * イベントごとの宛先の種類。DM / チャネル通知の一覧と設定画面の項目はここから導く。
 * 宛先の解決(`notify-recipient.ts` の RESOLVERS)はこの表に合わせる(tests/lib/notify/notify-recipient.test.ts で一致を確かめる)
 */
export const NOTIFY_EVENT_SPEC = {
  mention: { dm: true, channel: null },
  agent_run: { dm: true, channel: 'board' },
  ticket_assigned: { dm: true, channel: 'board' },
  ticket_created: { dm: false, channel: 'board' },
  ticket_completed: { dm: false, channel: 'board' },
  ticket_merge_held: { dm: true, channel: 'board' },
  ticket_due: { dm: true, channel: null },
  announcement: { dm: false, channel: 'board' },
  wiki_announcement: { dm: false, channel: 'space' },
} as const satisfies Record<NotifyEvent, NotifyEventSpec>

type NotifyEventsWhere<P> = { [E in NotifyEvent]: (typeof NOTIFY_EVENT_SPEC)[E] extends P ? E : never }[NotifyEvent]

/** ユーザーごとの設定に出す DM 通知のイベント(`NOTIFY_EVENTS` の並び) */
export type DmNotifyEvent = NotifyEventsWhere<{ dm: true }>
export const DM_NOTIFY_EVENTS: readonly DmNotifyEvent[] = NOTIFY_EVENTS.filter(
  (event): event is DmNotifyEvent => NOTIFY_EVENT_SPEC[event].dm,
)

/** ボードごとの設定に出すチャネル通知のイベント(`NOTIFY_EVENTS` の並び) */
export type ChannelNotifyEvent = NotifyEventsWhere<{ channel: 'board' }>
export const CHANNEL_NOTIFY_EVENTS: readonly ChannelNotifyEvent[] = NOTIFY_EVENTS.filter(
  (event): event is ChannelNotifyEvent => NOTIFY_EVENT_SPEC[event].channel === 'board',
)

/** 通知チャネル。UserNotifySetting の列名と一致させる */
export const NOTIFY_CHANNELS = ['email', 'slack', 'webpush'] as const satisfies readonly PrismaNotifyChannel[]
export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number]

/** 1回の通知で送る宛先の上限。暴走時に外部サービスを叩き続けないための歯止め */
export const MAX_NOTIFY_RECIPIENTS = 20

/**
 * ワーカーの tick 間隔。
 *
 * 即時に送りたい通知は投入時の `kickNotifyDispatch()` がレスポンス後に1周回すので、
 * この間隔は「kick が使えなかった分」と再試行・集約の待ちを拾う保険として効く。
 */
export const NOTIFY_TICK_MS = 10_000

/** 1 tick で展開するアウトボックスの上限 */
export const NOTIFY_FANOUT_BATCH = 20

/**
 * 1 tick で送る配信の上限(チャネル別)。1周あたりの外部サービス呼び出し回数の頭打ち。
 *
 * メールはユーザー単位で 1 通へまとめるので、この値は**宛先ユーザー数**の上限になる。
 */
export const NOTIFY_DELIVER_BATCH: Record<NotifyChannel, number> = { email: 20, slack: 20, webpush: 50 }

/**
 * メールの集約ウィンドウ。
 *
 * この幅で区切った境界へ配信時刻を丸めることで、同じ区間に発生した通知が必ず 1 通にまとまる。
 * 個々の通知は最大でこの時間だけ遅れる代わりに、**ユーザーあたりこの間隔に 1 通**が構造的に保証される。
 */
export const NOTIFY_EMAIL_WINDOW_MS = 300_000

/** 集約した 1 通に載せる項目の上限。超えた分は「ほか N 件」の 1 行へ畳む */
export const MAX_DIGEST_ITEMS = 20

/** 送信の試行回数の上限。使い切った配信は failed にして原因追跡用に残す */
export const NOTIFY_MAX_ATTEMPTS = 3

/** 再試行の待ち時間(試行回数に比例)。数回で諦めるので指数にはしない */
export const NOTIFY_RETRY_BASE_MS = 60_000

/** `processing` のまま放置された行を取りこぼしとみなす時間。再起動やクラッシュぶんを拾う */
export const NOTIFY_CLAIM_TIMEOUT_MS = 300_000

/** 期限のリマインドを送る時刻(宛先のタイムゾーンの 0:00 からの分) */
export const DUE_REMIND_MINUTES = 9 * 60

/** 期限のリマインドを探す間隔。送る時刻からの遅れはこの間隔が上限になる */
export const DUE_REMIND_TICK_MS = 300_000

/**
 * 1周で投入するリマインドの上限。
 * システム由来の投入はまとめて流量制限(`notify-enqueue.ts`)を受けるので、それを超えない数に抑えて残りは次の周へ回す
 */
export const DUE_REMIND_BATCH = 50

/** 試行回数を使い切った配信を残しておく期間 */
export const NOTIFY_FAILED_RETENTION_MS = 7 * DAY_MS

/** チャネル単位の全体スロットル。ワーカーは実質1プロセスなのでプロセス内カウンタで足りる */
export const NOTIFY_CHANNEL_RATE_LIMIT: Record<NotifyChannel, { limit: number; windowMs: number }> = {
  // ユーザー単位でまとめるので、枠は「ウィンドウ内に送るメールの通数」
  email: { limit: 120, windowMs: 60_000 },
  slack: { limit: 60, windowMs: 60_000 },
  // 1 配信で端末数ぶん叩くため、枠(= 配信行の数)は他のチャネルより広く取る
  webpush: { limit: 300, windowMs: 60_000 },
}

/** 通知に載せる本文抜粋の上限。Slack の section 上限(3000)には余裕を持って収まる長さにする */
export const NOTIFY_EXCERPT_MAX = 500

/** アナウンスの本文の上限。見出し・本文と合わせても Slack の section 上限(3000)に収まる長さにする */
export const NOTIFY_ANNOUNCEMENT_MAX = 2000

/** 画像 `![alt](url)` / リンク `[text](url)`。URL は通知では邪魔なのでラベルだけ残す */
export const RE_IMAGE = /!\[([^\]]*)]\([^)]*\)/g
const RE_LINK = /\[([^\]]*)]\([^)]*\)/g

/** 生HTMLのタグ。利用者が打った `<` は書き出しで `\<` になるので、生のタグは HTML とみなしてよい */
const RE_HTML_TAG = /<\/?[a-zA-Z][^>]*>/g

/** 行頭の見出し / 引用 / リストのマーカー */
const RE_LINE_MARKER = /^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)/gm

/** アナウンス用。リンクの URL も残すので、URL(タイトルの前まで)を取り出す */
export const RE_LINK_WITH_URL = /\[([^\]]*)]\(([^)\s]*)[^)]*\)/g

/**
 * アナウンス用。自動リンク `<https://...>`。生HTMLのタグとして落とされる前に URL へ戻す。
 * 利用者が打った `<` は書き出しで `\<` になるので、その形も拾う
 */
export const RE_AUTOLINK = /\\?<(https?:\/\/[^\s>]+?)\\?>/g

/**
 * アナウンス用。本文に直接書いた URL。ASCII の範囲だけを拾い、続く日本語を巻き込まない。
 * 文字参照(段落末尾の `&#x20;` など)の手前で止め、参照は本文側で実体へ戻す
 */
export const RE_BARE_URL = /https?:\/\/(?:(?!&(?:#[Xx][0-9A-Fa-f]+|#\d+|[a-zA-Z]+);)[\w\-.~:/?#[\]@!$&'()*+,;=%\\])+/g

/** URL の末尾に付いた句読点・強調の記号。URL の一部ではなく文や記法の側とみなす */
const URL_TAIL_CHARS = new Set(".,:;!?'*_~\\]")

/** アナウンス用。行頭の見出し / 引用のマーカー(リストは形を残すので分ける) */
const RE_BLOCK_MARKER = /^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?)/gm

/** アナウンス用。行頭の箇条書きの記号。`•` へ置き換えて箇条書きの形を残す */
const RE_BULLET_MARKER = /^([ \t]*)[-*+][ \t]+/gm

/** アナウンス用。区切り線(`---` / `***` / `___`)の行 */
const RE_THEMATIC_BREAK = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm

/**
 * アナウンス用。コードブロック(囲みが閉じていなければ末尾まで)。中身は告知の本文として残す。
 * バッククォートの囲みは、CommonMark と同じく情報文字列にバッククォートを含めない(「```js```」はインラインコード)。
 * 閉じの囲みは開始と同じ文字だけで書かれた行に限る(「```~」では閉じない)
 */
export const RE_CODE_BLOCK =
  /^[ \t]*(`{3,}(?=[^`\n]*$)|~{3,})[^\n]*(?:\n|$)([\s\S]*?)(?:^[ \t]*\1(?:(?<=`)`*|(?<=~)~*)[ \t]*$|(?![\s\S]))/gm

/**
 * アナウンス用。インラインコード。開始と終了のバッククォートの数が揃うものだけを拾う。
 * エスケープされたバッククォート(`\``)は記号として書かれた文字なので、開始にしない
 */
export const RE_CODE_SPAN = /(?<![`\\])(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/g

/**
 * 強調・打ち消しの記号。`_` 単体は snake_case を壊すので対象にしない。
 * エスケープされたもの(`\*`)は記号として書かれた文字なので、バックスラッシュごと後段へ残す。
 */
const RE_EMPHASIS = /(?<!\\)(?:\*\*|__|~~|\*)/g

/** Markdown のバックスラッシュエスケープ。CommonMark がエスケープを許す ASCII 記号だけを戻す */
const RE_BACKSLASH_ESCAPE = /\\([!-/:-@[-`{-~])/g

/** HTML の文字参照。MDXEditor の書き出しは段落末尾の空白を `&#x20;` のような数値参照にする */
const RE_CHAR_REFERENCE = /&(#[Xx]([0-9A-Fa-f]+)|#(\d+)|([a-zA-Z]+));/g

/** 名前付き文字参照。書き出し側が出すのは数値参照だけなので、素で書かれうる分だけを持つ */
const NAMED_CHAR_REFERENCES: Record<string, string> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"',
}

/** 文字参照を実体へ戻す。読めない参照は元の表記のまま残す(壊れた文字にするより原文の方がまし) */
export const decodeCharacterReferences = (text: string): string =>
  text.replace(RE_CHAR_REFERENCE, (matched, _body, hex: string, dec: string, name: string) => {
    if (name !== undefined) {
      return NAMED_CHAR_REFERENCES[name.toLowerCase()] ?? matched
    }
    const code = Number.parseInt(hex ?? dec, hex ? 16 : 10)
    // Unicode の範囲外・サロゲート単体・NUL は文字にできない(前者は fromCodePoint が投げる)
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      return matched
    }
    return String.fromCodePoint(code)
  })

/** 生HTMLのタグを落とす。外した結果が新たなタグにならなくなるまで繰り返す(`<<b>script>` など) */
export const stripHtmlTags = (text: string): string => {
  let prev: string
  do {
    prev = text
    text = text.replace(RE_HTML_TAG, '')
  } while (text !== prev)
  return text
}

/**
 * メンション記法を `@表示名` へ置き換える。
 *
 * 画面(`mention-node.tsx`)と同じく、名前が引けなければメールアドレスをそのまま出す。
 * 記法の判定を {@link findMentions} に任せることで、本文中のメールアドレスの直後を
 * 拾わない前置ルールが通知側にも効く。
 */
export const replaceMentions = (text: string, names: ReadonlyMap<string, string>): string => {
  let replaced = ''
  let rest = 0

  for (const { email, index, length } of findMentions(text)) {
    replaced += `${text.slice(rest, index)}@${names.get(email) ?? email}`
    rest = index + length
  }

  return replaced + text.slice(rest)
}

/**
 * 通知に載せるコメント本文の抜粋を作る。
 *
 * Markdown のまま送ると画像やリンクの URL が大半を占めてしまうため、記法を落として
 * 素のテキストへ均し、改行も畳んで 1 行にする(Slack の引用 1 行 / メールの 1 段落として出す)。
 * エスケープや文字参照も戻して、画面で見えているものへ寄せる。
 * 記法を完全に解釈するわけではなく、通知で読める程度に均すのが目的。
 * 文字参照も戻すため、出力は HTML として安全ではない。HTML に埋める側でエスケープする。
 */
export const commentExcerpt = (
  content: string,
  /** メンションの表示名。キーは {@link findMentions} が返す正規化済みのメールアドレス */
  mentionNames: ReadonlyMap<string, string> = new Map(),
  max: number = NOTIFY_EXCERPT_MAX,
): string => {
  // メンションを先に外す。`]` を残したままだとリンク記法として拾われうる
  const text = stripHtmlTags(
    replaceMentions(stripCodeSpans(content), mentionNames).replace(RE_IMAGE, '$1').replace(RE_LINK, '$1'),
  )
    .replace(RE_LINE_MARKER, '')
    .replace(RE_EMPHASIS, '')
    // 記法を落とし終えてから、記号として書かれた文字を戻す
    .replace(RE_BACKSLASH_ESCAPE, '$1')

  return truncate(decodeCharacterReferences(text).replace(/\s+/g, ' ').trim(), max)
}

/** 退避した URL・コードの目印。本文に現れない制御文字で囲む */
export const keptToken = (index: number) => `\u0000${index}\u0000`
export const RE_KEPT_TOKEN = /\u0000(\d+)\u0000/g

/**
 * 本文に直接書いた URL の範囲を決める。
 * 末尾の句読点や強調の記号は外し、閉じ括弧は URL 内の開き括弧と対にならない分だけ外す(`(https://...)` の括弧)。
 */
export const splitBareUrl = (matched: string): { url: string; rest: string } => {
  // 末尾から 1 文字ずつ見る(閉じ括弧が大量に続く本文でも線形で終わらせる)
  let unpaired = matched.split(')').length - matched.split('(').length
  let end = matched.length
  while (end > 0) {
    const char = matched[end - 1]
    if (char === ')' && unpaired > 0) {
      unpaired--
    } else if (!URL_TAIL_CHARS.has(char)) {
      break
    }
    end--
  }
  return { url: matched.slice(0, end), rest: matched.slice(end) }
}

/**
 * Slack の mrkdwn で `*` `_` `~` が書式として読まれないよう、コードを行ごとに `` ` `` で囲む。
 * Slack には二重のバッククォートが無いので、`` ` `` を含む行は ```` ``` ```` で囲む(```` ``` ```` を含む行は囲めないので残す)
 */
const slackCode = (code: string): string =>
  code.replace(/^([ \t]*)(\S.*?)[ \t]*$/gm, (matched, indent: string, body: string) => {
    if (body.includes('```')) {
      return matched
    }
    return body.includes('`') ? `${indent}\`\`\`${body}\`\`\`` : `${indent}\`${body}\``
  })

/**
 * アナウンスの本文を Slack へ載せる形にする。
 *
 * {@link commentExcerpt} と同じく記法を落とすが、告知の中身(リリースの要点など)を読めるよう
 * 改行・箇条書き・リンクの URL は残す。空行の連続は 1 つに畳む。
 * コードと URL は記法の除去がかからないよう退避し、中身をそのまま戻す(コードは Slack のコードとして囲む)。
 * 文字参照も戻すため、出力は HTML として安全ではない。HTML に埋める側でエスケープする。
 */
export const announcementText = (
  content: string,
  /** メンションの表示名。キーは {@link findMentions} が返す正規化済みのメールアドレス */
  mentionNames: ReadonlyMap<string, string> = new Map(),
  max: number = NOTIFY_ANNOUNCEMENT_MAX,
): string => {
  const kept: string[] = []
  const keep = (text: string) => keptToken(kept.push(text) - 1)
  // コードの中のメンション記法もメールアドレスのまま出さない
  const keepCode = (code: string) => keep(slackCode(replaceMentions(code, mentionNames)))
  // リンクはラベルと URL を残す(Slack が URL を自動でリンクにする)。相対パスは外から開けないのでラベルだけにする
  const linkWithUrl = (_matched: string, label: string, url: string): string => {
    if (!/^https?:\/\//.test(url)) {
      return label
    }
    return !label || label === url ? keep(url) : `${label} (${keep(url)})`
  }
  const keepBareUrl = (matched: string): string => {
    const { url, rest } = splitBareUrl(matched)
    return keep(url.replace(RE_BACKSLASH_ESCAPE, '$1')) + rest
  }

  const codeKept = content
    .replace(RE_CODE_BLOCK, (_matched, _fence, code: string) => keepCode(code.replace(/\r?\n$/, '')))
    // CommonMark と同じく、両端が空白のときだけ 1 つずつ外す(バッククォートを含むコードを囲むための空白)
    .replace(RE_CODE_SPAN, (_matched, _ticks, code: string) =>
      keepCode(/^ .*[^ ].* $/.test(code) ? code.slice(1, -1) : code),
    )
    // 対になっていないバッククォート(エスケープされたものは後段で記号として戻す)
    .replace(/(?<!\\)`+/g, '')

  // メンションを先に外す。`]` を残したままだとリンク記法として拾われうる
  const text = stripHtmlTags(
    replaceMentions(codeKept, mentionNames)
      .replace(RE_THEMATIC_BREAK, '')
      .replace(RE_IMAGE, '$1')
      .replace(RE_LINK_WITH_URL, linkWithUrl)
      .replace(RE_AUTOLINK, (_matched, url: string) => keep(url))
      .replace(RE_BARE_URL, keepBareUrl),
  )
    .replace(RE_BLOCK_MARKER, '')
    // 強調の `*` と区別できるよう、強調を落とす前に置き換える
    .replace(RE_BULLET_MARKER, '$1• ')
    .replace(RE_EMPHASIS, '')
    .replace(RE_BACKSLASH_ESCAPE, '$1')

  const lines = decodeCharacterReferences(text)
    .split(/\r?\n/)
    // 行頭の字下げ(入れ子の箇条書き)は残し、行中の空白だけを畳む
    .map((line) =>
      line
        .replace(/\t/g, '  ')
        .replace(/(?<=\S)\s+/g, ' ')
        .trimEnd(),
    )

  return truncate(
    lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      // コードの字下げや連続する空白は崩さないよう、行の整形を終えてから戻す
      .replace(RE_KEPT_TOKEN, (_matched, index: string) => kept[Number(index)])
      .trim(),
    max,
  )
}
