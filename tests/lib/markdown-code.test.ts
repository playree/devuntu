/**
 * コードブロックの行と空白の分割(`markdown-code.ts`)の単体テスト
 */

import { splitCodeLines, splitCodeSpaces } from '@/lib/markdown-code'
import { describe, expect, it } from 'vitest'

const plain = (text: string) => ({ text, className: '' })

describe('splitCodeLines: 行ごとの分割', () => {
  it('行をまたぐ断片は、className を保って行ごとに分ける', () => {
    const comment = (text: string) => ({ text, className: 'tok-comment' })
    expect(splitCodeLines([plain('a '), comment('/* 1\n2 */'), plain('\n'), plain('b')])).toEqual([
      [plain('a '), comment('/* 1')],
      [comment('2 */')],
      [plain('b')],
    ])
  })

  it('空行と末尾の空行も 1 行として残す', () => {
    expect(splitCodeLines([plain('a\n\nb\n')])).toEqual([[plain('a')], [], [plain('b')], []])
  })

  it('空のコードは空の 1 行にする', () => {
    expect(splitCodeLines([plain('')])).toEqual([[]])
  })
})

describe('splitCodeSpaces: 空白の分割', () => {
  it('半角空白・全角空白・タブを 1 文字ずつ分ける', () => {
    expect(splitCodeSpaces('\tif  (x)\u3000y')).toEqual([
      { kind: 'tab', text: '\t' },
      { kind: 'text', text: 'if' },
      { kind: 'space', text: ' ' },
      { kind: 'space', text: ' ' },
      { kind: 'text', text: '(x)' },
      { kind: 'wideSpace', text: '\u3000' },
      { kind: 'text', text: 'y' },
    ])
  })

  it.each(['constructor', '__proto__', 'toString'])('オブジェクトの組み込みの名前も文字として扱う: %s', (text) => {
    expect(splitCodeSpaces(text)).toEqual([{ kind: 'text', text }])
  })

  it.each(['', '  a\t b ', '改行なし\u3000\u3000😀 x\r', '\u00a0a'])('つなげると元の文字列に戻る: %j', (text) => {
    expect(
      splitCodeSpaces(text)
        .map((part) => part.text)
        .join(''),
    ).toBe(text)
  })
})
