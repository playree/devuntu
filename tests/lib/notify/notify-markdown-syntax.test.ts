/**
 * 通知の本文を組み立てるための Markdown 構文の部品(notify-markdown-syntax.ts)
 *
 * 部品を使った本文の組み立ては notify.test.ts / notify-markdown.test.ts で検証する。
 */

import { createKeeper, isThematicBreak, RE_BARE_URL, RE_THEMATIC_BREAK } from '@/lib/notify/notify-markdown-syntax'
import { describe, expect, it } from 'vitest'

describe('createKeeper', () => {
  it('退避した文字列を目印から戻す', () => {
    const { keep, restore } = createKeeper()
    const text = `前 ${keep('**a**')} 中 ${keep('`b`')} 後`
    expect(text).not.toContain('**a**')
    expect(restore(text)).toBe('前 **a** 中 `b` 後')
  })

  it('目印の無い文字列はそのまま', () => {
    expect(createKeeper().restore('本文 1 2')).toBe('本文 1 2')
  })

  it('別の keeper の目印とは混ざらない', () => {
    const first = createKeeper()
    const second = createKeeper()
    const token = first.keep('first')
    second.keep('second')
    expect(first.restore(token)).toBe('first')
  })

  it('keepBareUrl: 末尾の句読点は本文に残し、URL のエスケープを戻す', () => {
    const { restore, keepBareUrl } = createKeeper()
    const text = '見て https://example.com/a\\_b。'.replace(RE_BARE_URL, keepBareUrl)
    expect(text).toMatch(/^見て \u0000\d+\u0000。$/)
    expect(restore(text)).toBe('見て https://example.com/a_b。')
  })

  it('keepBareUrl: URL 内の括弧と対にならない閉じ括弧は外す', () => {
    const { restore, keepBareUrl } = createKeeper()
    const text = '(https://example.com/a_(b))'.replace(RE_BARE_URL, keepBareUrl)
    expect(restore(text)).toBe('(https://example.com/a_(b))')
    expect(text.endsWith(')')).toBe(true)
  })
})

describe('区切り線', () => {
  const lines = ['---', '***', '___', ' - - -', '    ***', '-----', '--', '--*', '- a', 'a ---']

  it('isThematicBreak と RE_THEMATIC_BREAK は同じ行を区切り線とみなす', () => {
    for (const line of lines) {
      expect(line.replace(RE_THEMATIC_BREAK, '') === '', line).toBe(isThematicBreak(line))
    }
  })

  it('字下げ 3 文字までで、同じ記号が 3 つ以上並ぶ行だけを区切り線とみなす', () => {
    expect(lines.filter(isThematicBreak)).toEqual(['---', '***', '___', ' - - -', '-----'])
  })

  it('isThematicBreak は続けて呼んでも結果が変わらない', () => {
    expect([isThematicBreak('---'), isThematicBreak('---')]).toEqual([true, true])
  })
})
