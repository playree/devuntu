import { fromMarkdown } from 'mdast-util-from-markdown'
import { mdxJsxFromMarkdown } from 'mdast-util-mdx-jsx'
import { mdxJsx } from 'micromark-extension-mdx-jsx'
import { mdxMd } from 'micromark-extension-mdx-md'

/**
 * 直す回数の上限。1 回ごとに本文全体を解析し直すので、壊れた `<` が極端に多い本文で固まらないようにする。
 * 超えた場合は元の本文を返し、表示は素のテキストへの切り替え(MarkdownView)に任せる
 */
const MAX_REPAIRS = 200

/** CommonMark の自動リンク(URL)。MDX は自動リンクを無効にしているため JSX として読んで失敗する */
const RE_URL_AUTOLINK = /^<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>\x00-\x1f]*)>/
/** CommonMark の自動リンク(メールアドレス) */
const RE_EMAIL_AUTOLINK =
  /^<([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/
/** HTML の書き方の改行(閉じタグが無いと MDX ではエラーになる) */
const RE_UNCLOSED_BR = /^<br\s*>/i
/** HTML コメント。MDXEditor は独自の拡張で読むので、検査用の解析では位置だけ残して空白にする */
const RE_HTML_COMMENT = /<!--[\s\S]*?-->/g
/** 閉じタグ不足のメッセージに入る開始タグの位置 `(行:列-行:列)` */
const RE_MESSAGE_RANGE = /\((\d+):(\d+)-\d+:\d+\)/

type Point = { line: number; column: number; offset?: number }

/** MDXEditor と同じ構文(`mdxJsx` + `mdxMd`)で解析し、失敗したときの例外を返す */
const parseError = (markdown: string): unknown => {
  const masked = markdown.replace(RE_HTML_COMMENT, (comment) => comment.replace(/[^\r\n]/g, ' '))
  try {
    fromMarkdown(masked, { extensions: [mdxJsx(), mdxMd()], mdastExtensions: [mdxJsxFromMarkdown()] })
    return undefined
  } catch (e) {
    return e
  }
}

const toOffset = (markdown: string, { line, column }: Point): number => {
  let offset = 0
  for (let current = 1; current < line; current++) {
    const next = markdown.slice(offset).search(/\r\n|\r|\n/)
    if (next < 0) {
      return markdown.length
    }
    offset += next + (markdown.startsWith('\r\n', offset + next) ? 2 : 1)
  }
  return offset + column - 1
}

/**
 * 解析エラーの原因になった `<` の位置。
 *
 * 閉じタグ不足は例外の位置が段落など外側の要素全体を指すため、メッセージ中の開始タグの位置を使う。
 * 構文エラーはタグの途中の文字を指すので、そこから手前の `<` を探す。
 */
const findBrokenTag = (markdown: string, error: unknown): number => {
  if (!(error instanceof Error)) {
    return -1
  }
  const range = RE_MESSAGE_RANGE.exec(error.message)
  const place = 'place' in error ? (error.place as Point | { start: Point } | undefined) : undefined
  const point: Point | undefined = range
    ? { line: Number(range[1]), column: Number(range[2]) }
    : place && 'start' in place
      ? place.start
      : place
  if (!point) {
    return -1
  }
  const at = Math.min(
    range ? toOffset(markdown, point) : (point.offset ?? toOffset(markdown, point)),
    markdown.length - 1,
  )
  return markdown.lastIndexOf('<', at)
}

/** リンクの表示文字列として書くときに記法と読まれる文字を無効にする */
const escapeLinkText = (text: string) => text.replace(/[\\[\]*_~`]/g, '\\$&')
/** リンク先に書くときに括弧の対応を崩さないようにする */
const escapeLinkUrl = (url: string) => url.replace(/\(/g, '%28').replace(/\)/g, '%29')

/** `offset` の `<` から始まる壊れたタグを、MDX として読める書き方に置き換える */
const repairAt = (markdown: string, offset: number): string => {
  const rest = markdown.slice(offset)
  const replace = (length: number, text: string) => markdown.slice(0, offset) + text + markdown.slice(offset + length)

  const url = RE_URL_AUTOLINK.exec(rest)
  if (url) {
    return replace(url[0].length, `[${escapeLinkText(url[1])}](${escapeLinkUrl(url[1])})`)
  }
  const email = RE_EMAIL_AUTOLINK.exec(rest)
  if (email) {
    return replace(email[0].length, `[${escapeLinkText(email[1])}](mailto:${email[1]})`)
  }
  const br = RE_UNCLOSED_BR.exec(rest)
  if (br) {
    return replace(br[0].length, '<br />')
  }
  return replace(0, '\\')
}

/**
 * MDXEditor が読めない `<` を直した Markdown を返す。
 *
 * MDXEditor は本文を MDX として解析するため、コードの外にある `<host>` のような閉じていないタグ風の文字列、
 * `a<b`、CommonMark の自動リンク `<https://...>`、`<br>` が 1 つでもあると、文書全体の取り込みに失敗する。
 * 解析エラーになった `<` だけを、自動リンクはリンク記法へ、`<br>` は `<br />` へ、それ以外は `\<`(文字)へ置き換える。
 * 正しく閉じたタグやコード中の `<` はエラーにならないので変えない。直しきれない場合は元の本文を返す。
 */
export const repairMarkdownForMdx = (markdown: string): string => {
  if (!markdown.includes('<')) {
    return markdown
  }
  let current = markdown
  for (let i = 0; i < MAX_REPAIRS; i++) {
    const error = parseError(current)
    if (!error) {
      return current
    }
    const offset = findBrokenTag(current, error)
    if (offset < 0) {
      return markdown
    }
    current = repairAt(current, offset)
  }
  return parseError(current) ? markdown : current
}
