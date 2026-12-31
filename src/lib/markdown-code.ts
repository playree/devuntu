/**
 * コードブロックの表示(行番号・空白の記号)のために、コードを行と空白に分ける純粋関数
 */

/** 色付けしたコードの断片。className は `tok-*`(色は globals.css)。色の無い部分は空文字 */
export type CodeToken = { text: string; className: string }

/** 断片を行ごとに分ける。改行は含めない(行をまたぐ断片は、同じ className のまま行ごとに分かれる) */
export const splitCodeLines = (tokens: CodeToken[]): CodeToken[][] => {
  let line: CodeToken[] = []
  const lines = [line]
  for (const { text, className } of tokens) {
    text.split('\n').forEach((part, i) => {
      if (i > 0) {
        line = []
        lines.push(line)
      }
      if (part) {
        line.push({ text: part, className })
      }
    })
  }
  return lines
}

export type CodePart = { kind: 'text' | 'space' | 'wideSpace' | 'tab'; text: string }

// 通常のオブジェクトだと、コード中の `constructor` などで継承したプロパティを拾う
const KINDS = new Map<string, CodePart['kind']>([
  [' ', 'space'],
  ['\u3000', 'wideSpace'],
  ['\t', 'tab'],
])

/** 1 行の文字列を、記号で示す空白(1 文字ずつ)とそれ以外に分ける */
export const splitCodeSpaces = (text: string): CodePart[] =>
  Array.from(text.matchAll(/[ \u3000\t]|[^ \u3000\t]+/g), ([part]) => ({ kind: KINDS.get(part) ?? 'text', text: part }))
