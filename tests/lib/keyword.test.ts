/** キーワード検索の語の分解と、LIKE / ILIKE のパターンのエスケープ(keyword.ts) */

import { escapeLike, markdownSpellings, splitKeywords } from '@/lib/keyword'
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
    ['エスケープされない記号', '100%', ['100%']],
    ['記号を含まない', '設計', ['設計']],
    ['Markdown の記法になりうる記号', 'a=b', ['a=b', 'a\\=b']],
    ['末尾の & は、文字が続くときだけエスケープされる', 'R&', ['R&', 'R\\&']],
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
    ['get_*', '前 get\\_\\* 後'],
    ['get_\\*', 'get\\_\\\\\\* y'],
    ['R&D', 'R\\&D'],
    ['a=b', 'a\\=b'],
    ['a~b', 'a\\~b'],
    ['array[0](1)', 'array\\[0]\\(1)'],
    ['a![b]', 'a!\\[b]'],
    ['<host>', '\\<host>'],
    ['`code`', '\\`code\\`'],
  ])('%s で %s が見つかる', (word, content) => {
    const spellings = markdownSpellings(word)
    expect(spellings).toContain(word)
    expect(spellings.some((spelling) => content.includes(spelling))).toBe(true)
  })
})

describe('splitKeywords: キーワードの分解', () => {
  it('空白区切りで分解する', () => {
    expect(splitKeywords('foo bar')).toEqual(['foo', 'bar'])
  })

  it('記号(% _ \\)を区切りにせず、語に残す', () => {
    expect(splitKeywords('fo%o b_ar\\baz _')).toEqual(['fo%o', 'b_ar\\baz', '_'])
  })

  it('全角の記号は区切りにする(半角に直して残すと、全角で書かれた本文に当たらない)', () => {
    expect(splitKeywords('達成率％ a＿b c＼d')).toEqual(['達成率', 'a', 'b', 'c', 'd'])
  })

  it('_ の多い名前も1語として数える', () => {
    expect(splitKeywords('a_b_c_d_e_f_g x')).toEqual(['a_b_c_d_e_f_g', 'x'])
  })

  it('連続空白・前後の空白を無視する', () => {
    expect(splitKeywords('  foo   bar  ')).toEqual(['foo', 'bar'])
  })

  it('全角空白も区切りとして扱う', () => {
    expect(splitKeywords('検索　条件')).toEqual(['検索', '条件'])
  })

  it('上限を超えた語は切り捨てる(既定 5 語)', () => {
    expect(splitKeywords('a b c d e f g')).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('空文字は 0 件', () => {
    expect(splitKeywords('')).toEqual([])
    expect(splitKeywords('   ')).toEqual([])
  })
})
