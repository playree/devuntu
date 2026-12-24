/**
 * 通常ページの本文を、設計書ビューアで描いても Devuntu の画面と同じに読めるように直す(DOM に依存しない)
 *
 * 設計書ビューアは標準の Markdown として描くので、そのままでは `<host>` のようなタグ風の文字が消え、段落の中の改行もつながる
 */

import type { MdastLike } from '@/lib/markdown-reference'
import { ALLOWED_HTML_TAGS } from '@/lib/markdown-sanitize'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote'
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table'
import { gfmFootnote } from 'micromark-extension-gfm-footnote'
import { gfmTable } from 'micromark-extension-gfm-table'
import { isTooComplex } from '../common/markdown-limit'

type Mdast = MdastLike & {
  children?: Mdast[]
  position?: { start: { offset?: number }; end: { offset?: number } }
}

/** HTML のまま渡すタグ。ほかは、ビューアが黙って取り除いて欠けたことに気づけないので、文字にする */
const HTML_TAGS: ReadonlySet<string> = new Set([
  ...ALLOWED_HTML_TAGS,
  ...['a', 'b', 'strong', 'i', 'em', 'small', 'code', 'pre', 'span', 'div', 'p', 'blockquote', 'hr', 'img'],
  ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'details', 'summary'],
  ...['table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'],
])

/**
 * コメントの中は表示されないので変えない。
 * タグ名は、使えるタグのどれよりも長いところで読むのをやめる。最後まで読むと、`<a<a…` のような本文で時間が長さの 2 乗で伸びる
 */
const escapeTags = (html: string) =>
  html.replace(/<!--[\s\S]*?-->|<(?=\/?([a-z][^\s/>]{0,20}))/gi, (matched: string, name: string | undefined) =>
    name === undefined || HTML_TAGS.has(name.toLowerCase()) ? matched : '&lt;',
  )

/** 行末の空白 2 つで、改行として描かせる。空白の並びの途中からは探さない(長い並びで、時間が長さの 2 乗で伸びる) */
const breakLines = (text: string) => text.replace(/(?<![ \t])[ \t]*(\r?\n)/g, '  $1')

const convert = (source: string): string => {
  const root = fromMarkdown(source, {
    extensions: [gfmTable(), gfmFootnote()],
    mdastExtensions: [gfmTableFromMarkdown(), gfmFootnoteFromMarkdown()],
  }) as Mdast
  let result = ''
  let end = 0
  const visit = (node: Mdast) => {
    const edit = node.type === 'html' ? escapeTags : node.type === 'text' ? breakLines : undefined
    const from = node.position?.start.offset
    const to = node.position?.end.offset
    if (edit && from !== undefined && to !== undefined) {
      result += source.slice(end, from) + edit(source.slice(from, to))
      end = to
    }
    node.children?.forEach(visit)
  }
  visit(root)
  return result + source.slice(end)
}

export const toViewerMarkdown = (source: string): string => {
  if (isTooComplex(source)) {
    return source
  }
  try {
    return convert(source)
  } catch {
    // 入れ子が極端に深いと、解析の再帰でスタックが足りなくなる
    return source
  }
}
