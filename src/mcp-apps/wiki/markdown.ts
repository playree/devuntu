/**
 * 通常ページの本文を、設計書ビューアで描いても Devuntu の画面と同じに読めるように直す(DOM に依存しない)
 *
 * 設計書ビューアは標準の Markdown として描くので、そのままでは `<host>` のようなタグ風の文字が消え、段落の中の改行もつながる。
 * 先頭の区切り線から次の区切り線までは front matter として表にするので、その中の見出しやリンクも崩れる
 */

import { ALLOWED_HTML_TAGS } from '@/lib/markdown-sanitize'
import { startsWithFrontMatter } from '@/lib/wiki/wiki-front-matter'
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

/**
 * 先頭を文字にすると、後続のタグが新たな HTML ブロックを作ることがある。
 * 再解析用にまとめて同じ長さの文字に置き換え、元の本文と位置を揃える。
 */
const maskTags = (html: string) => {
  const first = /^\s*<\/?([a-z][a-z0-9-]*)/i.exec(html)
  if (!first || HTML_TAGS.has(first[1].toLowerCase())) {
    return html
  }
  return html.replace(/(?<!\\)<(?=\/?([a-z][a-z0-9-]*)(?:[\s/>]|$))/gi, (matched, name: string) =>
    HTML_TAGS.has(name.toLowerCase()) ? matched : '＜',
  )
}

/** 行末の空白 2 つで、改行として描かせる。空白の並びの途中からは探さない(長い並びで、時間が長さの 2 乗で伸びる) */
const breakLines = (text: string) => text.replace(/(?<![ \t])[ \t]*(\r?\n)/g, '  $1')

type Edits = Partial<Record<string, (text: string, from: number) => string>>

/** 種類ごとに、書かれた文字を書き換える */
const rewrite = (root: Mdast, source: string, edits: Edits): string => {
  let result = ''
  let end = 0
  const visit = (node: Mdast) => {
    const edit = edits[node.type]
    const from = node.position?.start.offset
    const to = node.position?.end.offset
    if (edit && from !== undefined && to !== undefined) {
      result += source.slice(end, from) + edit(source.slice(from, to), from)
      end = to
    }
    node.children?.forEach(visit)
  }
  visit(root)
  return result + source.slice(end)
}

/** コードなどは元の本文を残し、段落などのテキストになった箇所だけをエスケープする */
const toReadable = (root: Mdast, source: string, masked: string) =>
  rewrite(root, source, {
    html: escapeTags,
    text: (text, from) =>
      breakLines(text.replace(/</g, (matched, offset: number) => (masked[from + offset] === '＜' ? '&lt;' : matched))),
  })

/** 解析できない本文は、先頭の区切り線のほかは直さない */
export const toViewerMarkdown = (content: string): string => {
  // 解析は BOM を除いた位置を返すので、先に除いて揃える
  const source = content.replace(/^\uFEFF/, '')
  const markdown =
    convertMarkdown(source, (root) => {
      const masked = rewrite(root, source, { html: maskTags })
      return masked === source
        ? toReadable(root, source, masked)
        : convertMarkdown(masked, (maskedRoot) => toReadable(maskedRoot, source, masked))
    }) ?? source
  // ビューアは 1 行目の区切り線だけを front matter の始まりとみなすので、空行を足して区切り線として描かせる
  return startsWithFrontMatter(markdown) ? `\n${markdown}` : markdown
}
