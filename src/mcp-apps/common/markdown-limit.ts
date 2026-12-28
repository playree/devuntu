/**
 * Markdown を解析してよいかの判定(DOM に依存しない)
 *
 * 記法の並び方によっては、解析の時間が数や長さの 2 乗で伸びる。画面が固まるほど多い本文は解析しない
 */

import type { Mdast } from './markdown-ast'

/** ブロックへの分解の時間は、行頭の入れ子の記号と、下線形式の見出し(次の行の `===` / `---`)の数の 2 乗で伸びる */
const MAX_LINE_MARKERS = 100
const MAX_UNDERLINES = 200
/**
 * 文の解析の時間は、1 つの段落の中の強調や角括弧の数の 2 乗で伸びる。`***` のように続く記号を 1 組とした数と、
 * 総数の両方で見る
 */
const MAX_TEXT_MARKER_RUNS = 1000
const MAX_TEXT_MARKERS = 2000
/** `<!--` や `<?` は、閉じるところを探して段落の終わりまで読む */
const MAX_TEXT_HTML_OPENERS = 100

const countOf = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

const lineMarkersOf = (line: string) =>
  countOf(/^(?:[ \t]*(?:>|[-+*](?=[ \t])|\d{1,9}[.)](?=[ \t])))+/.exec(line)?.[0] ?? '', />|[-+*.)]/g)

/** ブロックに分けるだけでも時間がかかりすぎるか */
export const hasTooManyBlocks = (source: string): boolean => {
  const lines = source.split(/\r\n|\r|\n/)
  return (
    lines.some((line) => lineMarkersOf(line) > MAX_LINE_MARKERS) ||
    lines.filter((line) => /^[ \t>]*(?:=+|-+)[ \t]*$/.test(line)).length > MAX_UNDERLINES
  )
}

const isTooComplexText = (text: string) =>
  countOf(text, /[*_[\]]+/g) > MAX_TEXT_MARKER_RUNS ||
  countOf(text, /[*_[\]]/g) > MAX_TEXT_MARKERS ||
  countOf(text, /<[!?]/g) > MAX_TEXT_HTML_OPENERS

/** 文として解析する単位。コードブロックなど、ここに無いものの中の記号は解析に時間がかからない */
const TEXT_BLOCKS: ReadonlySet<string> = new Set(['paragraph', 'heading', 'tableCell'])

/** 文の解析に時間がかかりすぎる段落・見出し・表のセルがあるか。`root` は、文の中を解析せずにブロックに分けた木 */
export const hasTooComplexText = (root: Mdast, source: string): boolean => {
  const check = (node: Mdast): boolean =>
    TEXT_BLOCKS.has(node.type)
      ? isTooComplexText(source.slice(node.position?.start.offset, node.position?.end.offset))
      : (node.children ?? []).some(check)
  return check(root)
}
