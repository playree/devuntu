/**
 * 通知の本文を組み立てるための Markdown 構文の部品
 *
 * NOTE: `notify.ts` 経由でクライアント('use client')からも import されるため、サーバー専用の処理を import しない。
 */

import { findMentions } from '../board/mention'

/** 画像 `![alt](url)` / リンク `[text](url)`。URL は通知では邪魔なのでラベルだけ残す */
export const RE_IMAGE = /!\[([^\]]*)]\([^)]*\)/g
export const RE_LINK = /\[([^\]]*)]\([^)]*\)/g

/** 生HTMLのタグ。利用者が打った `<` は書き出しで `\<` になるので、生のタグは HTML とみなしてよい */
const RE_HTML_TAG = /<\/?[a-zA-Z][^>]*>/g

/** 行頭の見出し / 引用 / リストのマーカー */
export const RE_LINE_MARKER = /^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)/gm

/**
 * アナウンス用。リンクの URL も残すので、URL(タイトルの前まで)を取り出す。エスケープされた丸括弧(`\)`)は URL に含める。
 * URL の後ろ(タイトル)は空白で始まるものに限る(URL と同じ文字を取り合うと、閉じ括弧の無い書きかけが並ぶ本文で固まる)
 */
export const RE_LINK_WITH_URL = /\[([^\]]*)]\(((?:\\\S|[^)\s\\])*)(?:\s[^)]*)?\)/g

/**
 * アナウンス用。自動リンク `<https://...>`。生HTMLのタグとして落とされる前に URL へ戻す。
 * 利用者が打った `<` は書き出しで `\<` になるので、その形も拾う
 */
export const RE_AUTOLINK = /\\?<(https?:\/\/[^\s>]+?)\\?>/g

/** URL に使える ASCII の文字(正規表現の文字クラスの中身) */
const URL_CHARS = String.raw`\w\-.~:/?#[\]@!$&'()*+,;=%\\`

/**
 * アナウンス用。本文に直接書いた URL。ASCII の範囲だけを拾い、続く日本語を巻き込まない。
 * 文字参照(段落末尾の `&#x20;` など)の手前で止め、参照は本文側で実体へ戻す
 */
export const RE_BARE_URL = new RegExp(
  String.raw`https?:\/\/(?:(?!&(?:#[Xx][0-9A-Fa-f]+|#\d+|[a-zA-Z]+);)[${URL_CHARS}])+`,
  'g',
)

/**
 * 記法と文字参照を落とし終えた文字列にある URL。`&amp;` なども URL の一部として拾う。
 * `](` や `,` を挟んで続く次の URL は巻き込まない
 */
export const RE_PLAIN_URL = new RegExp(String.raw`https?:\/\/(?:(?!(?:\]\(|,)https?:\/\/)[${URL_CHARS}])+`, 'g')

/** URL の末尾に付いた句読点・強調の記号。URL の一部ではなく文や記法の側とみなす */
const URL_TAIL_CHARS = new Set(".,:;!?'*_~\\[]")

/** アナウンス用。行頭の見出し / 引用のマーカー(リストは形を残すので分ける) */
export const RE_BLOCK_MARKER = /^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?)/gm

/** アナウンス用。行頭の箇条書きの記号。`•` へ置き換えて箇条書きの形を残す */
export const RE_BULLET_MARKER = /^([ \t]*)[-*+][ \t]+/gm

/** 区切り線の記号列。字下げの条件は用途ごとに指定する */
const THEMATIC_BREAK_MARKERS = /([-*_])(?:[ \t]*\1){2,}[ \t]*/

/** 抜粋からは入れ子のリストにある深く字下げした区切り線も落とす */
export const RE_THEMATIC_BREAK = new RegExp(`^[ \\t]*${THEMATIC_BREAK_MARKERS.source}$`, 'gm')

/** Slack のブロック数の見積もりでは字下げ 3 文字までの行を区切り線とみなす */
const RE_THEMATIC_BREAK_LINE = new RegExp(`^[ \\t]{0,3}${THEMATIC_BREAK_MARKERS.source}$`)
export const isThematicBreak = (line: string): boolean => RE_THEMATIC_BREAK_LINE.test(line)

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
export const RE_EMPHASIS = /(?<!\\)(?:\*\*|__|~~|\*)/g

/** Markdown のバックスラッシュエスケープ。CommonMark がエスケープを許す ASCII 記号だけを戻す */
export const RE_BACKSLASH_ESCAPE = /\\([!-/:-@[-`{-~])/g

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

/** URL として拾えない文字の並び */
const RE_NON_BARE_URL_CHARS = new RegExp(`[^${URL_CHARS}]+`, 'g')

/**
 * 記法で範囲が決まっている URL を、本文に直接書いた URL としても全体を拾える形にする。
 * 書き出しのエスケープ(`\&` など)と文字参照は戻す。日本語や `|` を残すと、Slack へ載せるときに
 * その手前までのリンクになり、別のページを開いてしまうので符号化する。
 * 文の側とみなされる末尾の記号({@link splitBareUrl})も、URL の一部なので符号化する
 */
export const toBareUrl = (url: string): string => {
  const ascii = decodeCharacterReferences(url.replace(RE_BACKSLASH_ESCAPE, '$1')).replace(
    RE_NON_BARE_URL_CHARS,
    (chars) => encodeURIComponent(chars.toWellFormed()),
  )
  const { url: head, rest } = splitBareUrl(ascii)
  return head + rest.replace(/./g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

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

/** 退避した URL・コードの目印。本文に現れない制御文字で囲む */
const keptToken = (index: number) => `\u0000${index}\u0000`
const RE_KEPT_TOKEN = /\u0000(\d+)\u0000/g

/**
 * 本文に直接書いた URL の範囲を決める。
 * 末尾の句読点や強調の記号・開き括弧は外し、閉じ括弧は URL 内の開き括弧と対にならない分だけ外す(`(https://...)` の括弧)。
 */
export const splitBareUrl = (matched: string): { url: string; rest: string } => {
  // 末尾から 1 文字ずつ見る(閉じ括弧が大量に続く本文でも線形で終わらせる)
  let unpaired = matched.split(')').length - matched.split('(').length
  let end = matched.length
  while (end > 0) {
    const char = matched[end - 1]
    if (char === ')' && unpaired > 0) {
      unpaired--
    } else if (char === '(') {
      unpaired++
    } else if (!URL_TAIL_CHARS.has(char)) {
      break
    }
    end--
  }
  return { url: matched.slice(0, end), rest: matched.slice(end) }
}

/**
 * URL・コードを記法の処理がかからないよう目印へ退避し、整形を終えてから戻す。
 *
 * - `keep`: 文字列を退避して目印を返す
 * - `restore`: 目印を退避した文字列へ戻す(1 段だけ。退避する文字列に目印を含めない)
 * - `keepBareUrl`: {@link RE_BARE_URL} に当たった文字列の URL 部分を退避する。末尾の句読点などは本文に残す
 */
export const createKeeper = () => {
  const kept: string[] = []
  const keep = (text: string): string => keptToken(kept.push(text) - 1)
  const restore = (text: string): string =>
    text.replace(RE_KEPT_TOKEN, (_matched, index: string) => kept[Number(index)])
  const keepBareUrl = (matched: string): string => {
    const { url, rest } = splitBareUrl(matched)
    return keep(url.replace(RE_BACKSLASH_ESCAPE, '$1')) + rest
  }
  return { keep, restore, keepBareUrl }
}
