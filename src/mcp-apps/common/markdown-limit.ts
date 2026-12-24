/** Markdown を解析してよいかの判定(DOM に依存しない) */

/**
 * 解析の時間は、行頭の入れ子の記号・下線形式の見出し(次の行の `===` / `---`)・段落の中の強調や角括弧の数の
 * 2 乗で伸びる。画面が固まるほど多い本文は解析しない。段落の中は、`***` のように続く記号を 1 組とした数と、総数の両方で見る
 */
const MAX_LINE_MARKERS = 100
const MAX_UNDERLINES = 200
const MAX_PARAGRAPH_MARKER_RUNS = 1000
const MAX_PARAGRAPH_MARKERS = 2000

const countOf = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

const lineMarkersOf = (line: string) =>
  countOf(/^(?:[ \t]*(?:>|[-+*](?=[ \t])|\d{1,9}[.)](?=[ \t])))+/.exec(line)?.[0] ?? '', />|[-+*.)]/g)

export const isTooComplex = (source: string): boolean => {
  const lines = source.split(/\r\n|\r|\n/)
  return (
    lines.some((line) => lineMarkersOf(line) > MAX_LINE_MARKERS) ||
    lines.filter((line) => /^[ \t>]*(?:=+|-+)[ \t]*$/.test(line)).length > MAX_UNDERLINES ||
    source
      .split(/\n[ \t]*\r?\n/)
      .some(
        (block) =>
          countOf(block, /[*_[\]]+/g) > MAX_PARAGRAPH_MARKER_RUNS || countOf(block, /[*_[\]]/g) > MAX_PARAGRAPH_MARKERS,
      )
  )
}
