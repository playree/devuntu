/**
 * mermaid に渡す fontFamily を、mermaid が受け付ける長さ(200 文字)に詰める処理の単体テスト
 */

import { fitMermaidFontFamily } from '@/lib/markdown-mermaid'
import { describe, expect, it } from 'vitest'

describe('fitMermaidFontFamily', () => {
  it('200 文字以内ならそのまま返す(空白は整える)', () => {
    expect(fitMermaidFontFamily('"Noto Sans JP",  Roboto ,sans-serif')).toBe('"Noto Sans JP", Roboto, sans-serif')
  })

  it('200 文字を超える分は後ろのフォントから落とす', () => {
    const families = Array.from({ length: 30 }, (_, i) => `"Font Family ${String(i).padStart(2, '0')}"`)
    const fitted = fitMermaidFontFamily(families.join(', '))
    expect(fitted.length).toBeLessThanOrEqual(200)
    expect(fitted.startsWith('"Font Family 00", "Font Family 01"')).toBe(true)
    expect(families.join(', ').startsWith(fitted)).toBe(true)
  })

  it('画面の本文フォント(日本語のフォント名を含む)を先頭から詰める', () => {
    const body =
      '"Noto Sans JP", "Noto Sans JP Fallback", BlinkMacSystemFont, Roboto, "Segoe UI", "Helvetica Neue", HelveticaNeue, 游ゴシック体, YuGothic, "游ゴシック Medium", "Yu Gothic Medium", 游ゴシック, "Yu Gothic", Verdana, メイリオ, Meiryo, sans-serif'
    const fitted = fitMermaidFontFamily(body)
    expect(fitted.length).toBeLessThanOrEqual(200)
    expect(fitted.startsWith('"Noto Sans JP", "Noto Sans JP Fallback"')).toBe(true)
  })

  it('先頭のフォントだけで超えるときは空文字を返す', () => {
    expect(fitMermaidFontFamily(`"${'a'.repeat(201)}", sans-serif`)).toBe('')
  })
})
