import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote'
import { mdxJsxFromMarkdown } from 'mdast-util-mdx-jsx'
import { gfmFootnote } from 'micromark-extension-gfm-footnote'
import { mdxJsx } from 'micromark-extension-mdx-jsx'
import { mdxMd } from 'micromark-extension-mdx-md'

/**
 * 直す回数と、解析し直す文字数の合計の上限。1 回ごとに本文全体を解析し直すので、
 * 壊れた `<` が極端に多い本文や長大な本文で固まらないようにする。
 * 超えた場合は元の本文を返し、表示は素のテキストへの切り替え(MarkdownView)に任せる
 */
const MAX_REPAIRS = 200
const MAX_PARSED_CHARS = 2_000_000

/** CommonMark の自動リンク(URL)。MDX は自動リンクを無効にしているため JSX として読んで失敗する */
const RE_URL_AUTOLINK = /^<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>\x00-\x1f]*)>/
/** CommonMark の自動リンク(メールアドレス) */
const RE_EMAIL_AUTOLINK =
  /^<([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/
/** HTML の書き方の改行(閉じタグが無いと MDX ではエラーになる) */
const RE_UNCLOSED_BR = /^<br\s*>/i
/** 閉じタグ不足のメッセージに入る開始タグの位置 `(行:列-行:列)` */
const RE_MESSAGE_RANGE = /\((\d+):(\d+)-\d+:\d+\)/

type Point = { line: number; column: number; offset?: number }

/** 本文の `start` から `end` 手前まで */
type Range = { start: number; end: number }

/**
 * MDXEditor と同じ構文で解析し、失敗したときの例外を返す。
 *
 * MDXEditor が読む構文のうち `<` の解釈に関わるもの(MDX の JSX、脚注)を揃える。
 * HTML コメントは MDXEditor 独自の拡張(非公開)で読むので、コメントと分かった範囲(`comments`)は
 * 位置を保ったまま空白にして解析する。
 */
const parseError = (markdown: string, comments: Range[]): unknown => {
  let masked = markdown
  for (const { start, end } of comments) {
    masked = masked.slice(0, start) + masked.slice(start, end).replace(/[^\r\n]/g, ' ') + masked.slice(end)
  }
  try {
    fromMarkdown(masked, {
      extensions: [mdxJsx(), mdxMd(), gfmFootnote()],
      mdastExtensions: [mdxJsxFromMarkdown(), gfmFootnoteFromMarkdown()],
    })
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
/** リンク先に書くときに、括弧の対応とバックスラッシュのエスケープで URL が変わらないようにする */
const escapeLinkUrl = (url: string) => url.replace(/[()\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** `offset` の `<` を `length` 文字ぶん `text` に置き換える編集 */
type Edit = { offset: number; length: number; text: string }

/**
 * `offset` の `<` から始まる壊れたタグを、MDX として読める書き方に置き換える編集。
 * リンクの表示文字列(`[<https://...>](url)`)の中の自動リンクは、リンクの入れ子にならないよう文字にする
 */
const repairAt = (markdown: string, offset: number): Edit => {
  const rest = markdown.slice(offset)
  const link = (match: RegExpExecArray, url: string): Edit => {
    const inLinkText = markdown[offset - 1] === '[' && markdown.startsWith('](', offset + match[0].length)
    return inLinkText
      ? { offset, length: 0, text: '\\' }
      : { offset, length: match[0].length, text: `[${escapeLinkText(match[1])}](${escapeLinkUrl(url)})` }
  }

  const url = RE_URL_AUTOLINK.exec(rest)
  if (url) {
    return link(url, url[1])
  }
  const email = RE_EMAIL_AUTOLINK.exec(rest)
  if (email) {
    return link(email, `mailto:${email[1]}`)
  }
  const br = RE_UNCLOSED_BR.exec(rest)
  if (br) {
    return { offset, length: br[0].length, text: '<br />' }
  }
  return { offset, length: 0, text: '\\' }
}

/**
 * MDXEditor が読めない `<` を直した Markdown を返す。
 *
 * MDXEditor は本文を MDX として解析するため、コードの外にある `<host>` のような閉じていないタグ風の文字列、
 * `a<b`、CommonMark の自動リンク `<https://...>`、`<br>` が 1 つでもあると、文書全体の取り込みに失敗する。
 * 解析エラーになった `<` だけを、自動リンクはリンク記法へ、`<br>` は `<br />` へ、それ以外は `\<`(文字)へ置き換える。
 * 正しく閉じたタグ、コード中の `<`、HTML コメントはエラーにならないので変えない。直しきれない場合は元の本文を返す。
 */
export const repairMarkdownForMdx = (markdown: string): string => {
  if (!markdown.includes('<')) {
    return markdown
  }
  let current = markdown
  const comments: Range[] = []
  let parsedChars = 0
  for (let i = 0; i <= MAX_REPAIRS && parsedChars <= MAX_PARSED_CHARS; i++) {
    parsedChars += current.length
    const error = parseError(current, comments)
    if (!error) {
      return current
    }
    const offset = findBrokenTag(current, error)
    if (offset < 0) {
      return markdown
    }
    // コード中ではない `<!--` で止まったなら、それはコメント。閉じていれば以降の解析ではコメントとして扱う
    const commentEnd = current.startsWith('<!--', offset) ? current.indexOf('-->', offset + 4) : -1
    if (commentEnd >= 0) {
      comments.push({ start: offset, end: commentEnd + 3 })
      continue
    }
    const edit = repairAt(current, offset)
    current = current.slice(0, edit.offset) + edit.text + current.slice(edit.offset + edit.length)
    const shift = edit.text.length - edit.length
    for (const comment of comments) {
      if (comment.start >= edit.offset) {
        comment.start += shift
        comment.end += shift
      }
    }
  }
  return markdown
}
