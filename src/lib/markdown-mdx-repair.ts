import { fromMarkdown, type Options } from 'mdast-util-from-markdown'
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote'
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table'
import { mdxJsxFromMarkdown } from 'mdast-util-mdx-jsx'
import { gfmFootnote } from 'micromark-extension-gfm-footnote'
import { gfmTable } from 'micromark-extension-gfm-table'
import { mdxJsx } from 'micromark-extension-mdx-jsx'
import { mdxMd } from 'micromark-extension-mdx-md'
import { mdxComment, mdxCommentFromMarkdown } from './markdown-mdx-comment'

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

const markdownExtensions = [mdxMd(), mdxComment, gfmFootnote(), gfmTable()]
const markdownAstExtensions = [mdxCommentFromMarkdown, gfmFootnoteFromMarkdown(), gfmTableFromMarkdown()]

/** MDXEditor の `<` の解釈に関わる構文を揃えて解析し、失敗したときの例外を返す */
const parseError = (markdown: string, jsx: NonNullable<Options['extensions']>[number] = mdxJsx()): unknown => {
  try {
    fromMarkdown(markdown, {
      extensions: [jsx, ...markdownExtensions],
      mdastExtensions: [mdxJsxFromMarkdown(), ...markdownAstExtensions],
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

type PositionedNode = {
  type: string
  position?: { start: { offset?: number }; end: { offset?: number } }
  children?: PositionedNode[]
}

type LinkContext = { kind: 'literal' } | { kind: 'tableCell'; end: number }

const findLinkContext = (node: PositionedNode, offset: number): LinkContext | undefined => {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  if (start === undefined || end === undefined || offset < start || offset >= end) {
    return undefined
  }
  if (['link', 'linkReference', 'image', 'imageReference'].includes(node.type)) {
    return { kind: 'literal' }
  }
  for (const child of node.children ?? []) {
    const context = findLinkContext(child, offset)
    if (context) {
      return context
    }
  }
  return node.type === 'tableCell' ? { kind: 'tableCell', end } : undefined
}

/**
 * リンクの表示文字列として書くときに記法と読まれる文字を無効にする。
 * 自動リンクでは `&copy;` のような文字参照を解釈しないので、`&` も文字のまま残す
 */
const escapeLinkText = (text: string) => text.replace(/[\\[\]*_~`&]/g, '\\$&')
/**
 * リンク先に書くときに、括弧の対応・バックスラッシュのエスケープ・文字参照で URL が変わらないようにする。
 * `&` はクエリの区切りを保つため `%26` ではなく `\&` にする
 */
const escapeLinkUrl = (url: string) =>
  url.replace(/[()\\&]/g, (c) => (c === '&' ? '\\&' : `%${c.charCodeAt(0).toString(16).toUpperCase()}`))

/** `offset` の直前の `!` が、エスケープされずに画像の記法の始まりとして読まれるか */
const isImageMarkerBefore = (markdown: string, offset: number): boolean => {
  if (markdown[offset - 1] !== '!') {
    return false
  }
  let backslashes = 0
  while (markdown[offset - 2 - backslashes] === '\\') {
    backslashes++
  }
  return backslashes % 2 === 0
}

/** `offset` から `length` 文字ぶんを `text` に置き換える編集 */
type Edit = { offset: number; length: number; text: string }

/**
 * `offset` の `<` から始まる壊れたタグを、MDX として読める書き方に置き換える編集。
 * リンクや画像のラベルでは山括弧を文字にして、元のリンク先を残す。
 */
const repairAt = (markdown: string, offset: number, getLinkContext: () => LinkContext | undefined): Edit => {
  const rest = markdown.slice(offset)
  const link = (match: RegExpExecArray, url: string): Edit => {
    const context = getLinkContext()
    if (context?.kind === 'literal' || (context?.kind === 'tableCell' && offset + match[0].length > context.end)) {
      return { offset, length: 0, text: '\\' }
    }
    const inTable = context?.kind === 'tableCell'
    const label = inTable
      ? escapeLinkText(match[1].replaceAll('\\|', '|')).replaceAll('|', '\\|')
      : escapeLinkText(match[1])
    const destination = escapeLinkUrl(inTable ? url.replaceAll('\\|', '%7C') : url)
    const text = `[${label}](${destination})`
    // `!<https://...>` をそのままリンク記法にすると画像として読まれ、表示しただけで外部へ取得しに行くので `!` を文字にする
    return isImageMarkerBefore(markdown, offset)
      ? { offset: offset - 1, length: match[0].length + 1, text: `\\!${text}` }
      : { offset, length: match[0].length, text }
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
 * 正しく閉じたタグ、コード中の `<`、有効な HTML コメントは変えない。直しきれない場合は元の本文を返す。
 */
export const repairMarkdownForMdx = (markdown: string): string => {
  if (!markdown.includes('<')) {
    return markdown
  }
  let current = markdown
  let parsedChars = 0
  for (let i = 0; i <= MAX_REPAIRS && parsedChars + current.length <= MAX_PARSED_CHARS; i++) {
    parsedChars += current.length
    const error = parseError(current)
    if (!error) {
      return current
    }
    let offset = findBrokenTag(current, error)
    if (offset < 0) {
      return markdown
    }
    if (current.startsWith('<!--', offset) && parsedChars + current.length <= MAX_PARSED_CHARS) {
      // 未閉じタグが JSX ブロックを始めると、同じ行の有効なコメントを JSX として読んで止まる。
      // インラインとして読み直したときに別のタグで止まるなら、そちらを先に直す。
      parsedChars += current.length
      const inlineOffset = findBrokenTag(current, parseError(current, { text: mdxJsx().text }))
      if (inlineOffset >= 0) {
        offset = inlineOffset
      }
    }
    const edit = repairAt(current, offset, () => {
      if ((!current.includes('[') && !current.includes('|')) || parsedChars + current.length > MAX_PARSED_CHARS) {
        return undefined
      }
      parsedChars += current.length
      // JSX と自動リンクを無効にしたまま、リンクや表の境界を調べる。
      try {
        const tree = fromMarkdown(current, { extensions: markdownExtensions, mdastExtensions: markdownAstExtensions })
        return findLinkContext(tree, offset)
      } catch {
        return { kind: 'literal' }
      }
    })
    current = current.slice(0, edit.offset) + edit.text + current.slice(edit.offset + edit.length)
  }
  return markdown
}
