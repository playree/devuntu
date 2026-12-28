/** 通常ページの本文を、設計書ビューアで描く前に直す処理 */

import { toViewerMarkdown } from '@/mcp-apps/wiki/markdown'
import { describe, expect, it } from 'vitest'

describe('タグ風の文字', () => {
  it.each([
    ['閉じていないタグ', 'ssh admin@<host> とする', 'ssh admin@&lt;host> とする'],
    ['型引数', 'Array<string>', 'Array&lt;string>'],
    ['行だけのタグ', '<host>\n', '&lt;host>\n'],
    ['閉じたタグ', '<Foo>x</Foo>', '&lt;Foo>x&lt;/Foo>'],
    ['コメントの後と、閉じないコメントの中', '<!-- <a> --><host><!-- <host>', '<!-- <a> -->&lt;host><!-- &lt;host>'],
    ['使えるタグの中', '<div>\n<host>\n</div>', '<div>\n&lt;host>\n</div>'],
    ['ビューアが中身ごと捨てるタグ', 'a <script>alert(1)</script>', 'a &lt;script>alert(1)&lt;/script>'],
    [
      'SVG',
      '<svg><a xlink:href="https://example.com/">x</a></svg>',
      '&lt;svg><a xlink:href="https://example.com/">x</a>&lt;/svg>',
    ],
  ])('文字にする: %s', (_, source, expected) => {
    expect(toViewerMarkdown(source)).toBe(expected)
  })

  it.each([
    ['改行・下線・画像', 'a<br>b <u>c</u> <img width="20" src="/api/upload/a.webp" />'],
    ['コード', '`<host>`\n\n```\n<host>\n```\n\n    <host>'],
    ['自動リンク', '<https://example.com/>'],
    ['コメント', '<!-- <host> -->'],
    ['記号の重なったコメント', '<!--> <host> -->'],
    ['エスケープ済み', '\\<host>'],
  ])('変えない: %s', (_, source) => {
    expect(toViewerMarkdown(source)).toBe(source)
  })
})

describe('段落の中の改行', () => {
  it.each([
    ['段落', '担当: A\n期限: 金曜', '担当: A  \n期限: 金曜'],
    ['CRLF', 'a\r\nb', 'a  \r\nb'],
    ['リストと引用', '- a\n  b\n\n> c\n> d', '- a  \n  b\n\n> c  \n> d'],
    ['タグ風の文字で始まる段落', '<host>\n<port>\nfoo\nbar', '&lt;host>  \n&lt;port>  \nfoo  \nbar'],
    ['途中で HTML ブロックになるタグ', '<host>\n<address>\nfoo\nbar', '&lt;host>  \n&lt;address>  \nfoo  \nbar'],
    ['後続のリスト', '<host>\n- <port>\n  foo\n  bar', '&lt;host>\n- &lt;port>  \n  foo  \n  bar'],
    [
      '後続のコードと自動リンク',
      '<host>\n<address>\n`<port>`\n<https://example.com/>\n```\n<name>\n```',
      '&lt;host>  \n&lt;address>  \n`<port>`  \n<https://example.com/>\n```\n<name>\n```',
    ],
    ['リストの中の、タグ風の文字で始まる段落', '- <host>\n  a\n  b', '- &lt;host>  \n  a  \n  b'],
    ['タグ風の文字で始まる段落の中のコード', '<host>\n`<port>`\na', '&lt;host>  \n`<port>`  \na'],
    ['装飾の間', '**a**\n`b`\n[c](/c)', '**a**  \n`b`  \n[c](/c)'],
  ])('改行として描かせる: %s', (_, source, expected) => {
    expect(toViewerMarkdown(source)).toBe(expected)
  })

  it.each([
    ['使えるタグで始まるブロック', '<div>\na\nb\n</div>'],
    ['ブロックの間', '# a\n\nb\n\n- c\n- d\n'],
    ['表', '| a | b |\n|---|---|\n| 1 | 2 |\n'],
    ['コード', '```\na\nb\n```'],
    ['改行の記法', 'a  \nb\\\nc'],
    ['空', ''],
  ])('変えない: %s', (_, source) => {
    expect(toViewerMarkdown(source)).toBe(source)
  })
})

describe('先頭の区切り線', () => {
  it.each([
    ['front matter の形', '---\n日時: 12/24\n\n## 議題\n\n---\n本文', '\n---\n日時: 12/24\n\n## 議題\n\n---\n本文'],
    ['BOM と CRLF', '\uFEFF---\r\na: b\r\n---\r\n', '\n---\r\na: b\r\n---\r\n'],
  ])('ビューアに front matter と読ませない: %s', (_, source, expected) => {
    expect(toViewerMarkdown(source)).toBe(expected)
  })

  it('解析できない本文でも同じ', () => {
    const source = `---\na: b\n---\n${'>'.repeat(20_000)}`
    expect(toViewerMarkdown(source)).toBe(`\n${source}`)
  })

  it('途中の区切り線は変えない', () => {
    expect(toViewerMarkdown('a\n\n---\n\nb')).toBe('a\n\n---\n\nb')
  })
})

it('解析で固まるほど記号の多い本文や、入れ子の深い本文は、直さずに返す', () => {
  const start = performance.now()
  for (const source of [
    '*a_ '.repeat(20_000),
    '<host>\n' + '*a_ '.repeat(20_000),
    '>'.repeat(20_000),
    '[a]('.repeat(20_000),
  ]) {
    expect(toViewerMarkdown(source)).toBe(source)
  }
  expect(performance.now() - start).toBeLessThan(1000)
})

it.each([
  ['空白', 'a' + ' '.repeat(100_000) + 'b', 'a' + ' '.repeat(100_000) + 'b'],
  ['タグ風の文字', '<div>\n' + '<a'.repeat(50_000), '<div>\n' + '&lt;a'.repeat(49_999) + '<a'],
  // 10 万文字では遅さが目立たないので、長くして確かめる
  ['段落の中の閉じないコメント', 'a ' + '<!--'.repeat(25_000), 'a ' + '<!--'.repeat(25_000)],
  ['閉じないコメント', '<!--'.repeat(100_000) + '<host>', '<!--'.repeat(100_000) + '&lt;host>'],
])('続けて書いた%sでも固まらない', (_, source, expected) => {
  const start = performance.now()
  const result = toViewerMarkdown(source)
  expect(performance.now() - start).toBeLessThan(1000)
  // 長い文字列の差分は表示に時間がかかるので、一致したかだけを見る
  expect(result === expected).toBe(true)
})
