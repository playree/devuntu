/**
 * 通知の本文を組み立てるための Markdown 構文の部品(notify-markdown-syntax.ts)
 */

import { announcementText } from '@/lib/notify/notify'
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

  it('退避した値は keeper ごとに独立して復元できる', () => {
    const first = createKeeper()
    const second = createKeeper()
    const firstToken = first.keep('first')
    const secondToken = second.keep('second')
    expect(first.restore(firstToken)).toBe('first')
    expect(second.restore(secondToken)).toBe('second')
  })

  it('keepBareUrl: 末尾の句読点は本文に残し、URL のエスケープを戻す', () => {
    const { restore, keepBareUrl } = createKeeper()
    const text = '見て https://example.com/a\\_b.'.replace(RE_BARE_URL, keepBareUrl)
    expect(text).toBe(`見て ${createKeeper().keep('https://example.com/a_b')}.`)
    expect(restore(text)).toBe('見て https://example.com/a_b.')
  })

  it('keepBareUrl: URL 内の括弧と対にならない閉じ括弧は外す', () => {
    const { restore, keepBareUrl } = createKeeper()
    const text = '(https://example.com/a_(b))'.replace(RE_BARE_URL, keepBareUrl)
    expect(text).toBe(`(${createKeeper().keep('https://example.com/a_(b)')})`)
    expect(restore(text)).toBe('(https://example.com/a_(b))')
  })
})

describe('区切り線', () => {
  const lines = ['---', '***', '___', ' - - -', '   ***', '    ***', '-----', '--', '--*', '- a', 'a ---']

  it('抜粋では字下げの深さにかかわらず区切り線を落とす', () => {
    expect(lines.filter((line) => line.replace(RE_THEMATIC_BREAK, '') === '')).toEqual([
      '---',
      '***',
      '___',
      ' - - -',
      '   ***',
      '    ***',
      '-----',
    ])
  })

  it('入れ子の箇条書きにある区切り線を抜粋に残さない', () => {
    const content = '- 親\n  - 子\n\n    * * *\n\n    続き'
    expect(announcementText(content)).toBe('• 親\n  • 子\n\n    続き')
  })

  it('ブロック数を数える際は字下げ 3 文字までの区切り線を判定する', () => {
    expect(lines.filter(isThematicBreak)).toEqual(['---', '***', '___', ' - - -', '   ***', '-----'])
  })

  it('isThematicBreak は続けて呼んでも結果が変わらない', () => {
    expect([isThematicBreak('---'), isThematicBreak('---')]).toEqual([true, true])
  })
})
