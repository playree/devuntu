/** LIKE / ILIKE のパターンのエスケープ(like.ts) */

import { escapeLike, markdownSpellings } from '@/lib/like'
import { describe, expect, it } from 'vitest'

describe('escapeLike', () => {
  it.each([
    ['get_ticket', 'get\\_ticket'],
    ['100%', '100\\%'],
    ['c:\\dir', 'c:\\\\dir'],
    ['\\_%', '\\\\\\_\\%'],
    ['設計 api-1', '設計 api-1'],
    ['', ''],
  ])('%s', (text, expected) => {
    expect(escapeLike(text)).toBe(expected)
  })
})

describe('markdownSpellings', () => {
  it.each([
    ['語の中の _ はエディタもそのまま保存する', 'get_ticket', ['get_ticket']],
    ['語の中で続く _ も同じ', 'a__b', ['a__b']],
    ['日本語に挟まれた _ も同じ', '設計_メモ', ['設計_メモ']],
    ['先頭で続く _', '__dirname', ['__dirname', '\\_\\_dirname']],
    ['両端の _', '__private__', ['__private__', '\\_\\_private\\_\\_']],
    ['末尾の _', 'MAX_', ['MAX_', 'MAX\\_']],
    ['元の語の部分一致で当たるなら足さない', '_private', ['_private']],
    ['_ だけ', '_', ['_']],
    ['_ を含まない', '100%', ['100%']],
  ])('%s', (_, word, expected) => {
    expect(markdownSpellings(word)).toEqual(expected)
  })
})
