/**
 * 通常ページの本文を、設計書ビューアで描いても Devuntu の画面と同じに読めるように直す(DOM に依存しない)
 *
 * 設計書ビューアは標準の Markdown として描くので、そのままでは `<host>` のようなタグ風の文字が消え、段落の中の改行もつながる
 */

import { ALLOWED_HTML_TAGS } from '@/lib/markdown-sanitize'
import { convertMarkdown, type Mdast } from '../common/markdown-ast'

/** HTML のまま渡すタグ。ほかは、ビューアが黙って取り除いて欠けたことに気づけないので、文字にする */
const HTML_TAGS: ReadonlySet<string> = new Set([
  ...ALLOWED_HTML_TAGS,
  ...['a', 'b', 'strong', 'i', 'em', 'small', 'code', 'pre', 'span', 'div', 'p', 'blockquote', 'hr', 'img'],
  ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'details', 'summary'],
  ...['table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'],
])

/**
 * コメントの中は表示されないので変えない。
 *
 * どちらも、`<a<a…` や `<!--<!--…` のような本文で時間が長さの 2 乗で伸びないようにするため:
 * - タグ名は、使えるタグのどれよりも長いところで読むのをやめる
 * - 最後の `-->` より後ろではコメントが閉じないので、コメントを探さない
 */
const escapeTags = (html: string) => {
  const escape = (matched: string, name: string | undefined) =>
    name === undefined || HTML_TAGS.has(name.toLowerCase()) ? matched : '&lt;'
  const last = html.lastIndexOf('-->')
  const end = last < 0 ? 0 : last + '-->'.length
  return (
    html.slice(0, end).replace(/<!--[\s\S]*?-->|<(?=\/?([a-z][^\s/>]{0,20}))/gi, escape) +
    html.slice(end).replace(/<(?=\/?([a-z][^\s/>]{0,20}))/gi, escape)
  )
}

/** 使えないタグで始まるときだけ、先頭の `<` を文字にする */
const escapeFirstTag = (html: string) =>
  html.replace(/^(\s*)<(?=\/?([a-z][^\s/>]{0,20}))/i, (matched, space: string, name: string) =>
    HTML_TAGS.has(name.toLowerCase()) ? matched : `${space}&lt;`,
  )

/** 行末の空白 2 つで、改行として描かせる。空白の並びの途中からは探さない(長い並びで、時間が長さの 2 乗で伸びる) */
const breakLines = (text: string) => text.replace(/(?<![ \t])[ \t]*(\r?\n)/g, '  $1')

type Edits = Partial<Record<string, (text: string) => string>>

/** 種類ごとに、書かれた文字を書き換える */
const rewrite = (root: Mdast, source: string, edits: Edits): string => {
  let result = ''
  let end = 0
  const visit = (node: Mdast) => {
    const edit = edits[node.type]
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

const toReadable = (root: Mdast, source: string) => rewrite(root, source, { html: escapeTags, text: breakLines })

/**
 * 解析できない本文は直さない。
 *
 * 行がタグ風の文字で始まると、続く行もまとめて HTML のブロックになり、文字にした後は改行のつながる段落になる。
 * 先頭だけを文字にして解析し直すと、続く行も段落として扱える
 */
export const toViewerMarkdown = (source: string): string =>
  convertMarkdown(source, (root) => {
    const opened = rewrite(root, source, { html: escapeFirstTag })
    return (
      (opened === source ? undefined : convertMarkdown(opened, (next) => toReadable(next, opened))) ??
      toReadable(root, source)
    )
  }) ?? source
