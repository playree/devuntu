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
    ['末尾の _', 'MAX_', ['MAX_', 'MAX\\_']],
    ['元の語の部分一致で当たるなら足さない', '_private', ['_private']],
    ['_ だけ', '_', ['_']],
    ['_ を含まない', '100%', ['100%']],
  ])('%s', (_, word, expected) => {
    expect(markdownSpellings(word)).toEqual(expected)
  })
})

describe('エディタで保存した本文の部分一致', () => {
  it.each([
    ['__private__', '\\_\\_private\\_\\_'],
    ['__private__', '変数__private\\_\\_'],
    ['__init__', '\\_\\_init__関数'],
    ['C:\\_tmp', 'C:\\\\\\_tmp'],
    ['foo\\%bar', 'foo\\\\%bar'],
    ['a\\\\b', 'a\\\\\\b'],
  ])('%s で %s が見つかる', (word, content) => {
    const spellings = markdownSpellings(word)
    expect(spellings).toContain(word)
    expect(spellings.some((spelling) => content.includes(spelling))).toBe(true)
  })
})
