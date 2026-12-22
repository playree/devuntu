/** mermaid 13 は 200 文字を超える fontFamily を捨てて既定のフォント(Arimo など)で描く */
const MERMAID_FONT_FAMILY_MAX = 200

/**
 * CSS の font-family を、mermaid が受け付ける長さに収まる先頭のフォントだけに詰める。
 * 先頭のフォントだけで長さを超えるときは空文字を返す(mermaid の既定のフォントになる)
 */
export const fitMermaidFontFamily = (fontFamily: string): string => {
  let fitted = ''
  for (const family of fontFamily.split(',')) {
    const name = family.trim()
    if (!name) {
      continue
    }
    const next = fitted ? `${fitted}, ${name}` : name
    if (next.length > MERMAID_FONT_FAMILY_MAX) {
      break
    }
    fitted = next
  }
  return fitted
}
