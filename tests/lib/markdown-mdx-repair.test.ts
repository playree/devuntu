/**
 * MDXEditor が読めない `<` の修復の単体テスト
 *
 * MDXEditor は本文を MDX として解析し、1 か所でも読めないと本文全体が描画・編集できなくなる。
 * 修復後の本文が MDXEditor と同じ構文で解析できることと、正しい記法を変えないことを確かめる。
 */

import { repairMarkdownForMdx } from '@/lib/markdown-mdx-repair'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table'
import { mdxJsxFromMarkdown } from 'mdast-util-mdx-jsx'
import { gfmTable } from 'micromark-extension-gfm-table'
import { mdxJsx } from 'micromark-extension-mdx-jsx'
import { mdxMd } from 'micromark-extension-mdx-md'
import { describe, expect, it } from 'vitest'

const parse = (markdown: string) =>
  fromMarkdown(markdown, {
    extensions: [mdxJsx(), mdxMd(), gfmTable()],
    mdastExtensions: [mdxJsxFromMarkdown(), gfmTableFromMarkdown()],
  })

describe('repairMarkdownForMdx', () => {
  it.each([
    ['アプリ名などの情報は <host> が公開しているもの', 'アプリ名などの情報は \\<host> が公開しているもの'],
    ['<ID> を置き換える', '\\<ID> を置き換える'],
    ['Foo<Bar> の型', 'Foo\\<Bar> の型'],
    ['a<b', 'a\\<b'],
    ['x <= y', 'x \\<= y'],
    ['<1>', '\\<1>'],
    ['<feature/DEVUNTU-1>', '\\<feature/DEVUNTU-1>'],
    ['<u>閉じていない', '\\<u>閉じていない'],
    ['<b>x</u>', '\\<b>x\\</u>'],
  ])('%s は < を文字にする', (input, expected) => {
    expect(repairMarkdownForMdx(input)).toBe(expected)
  })

  it.each([
    ['<https://example.com/a?b=1>', '[https://example.com/a?b=1](https://example.com/a?b=1)'],
    ['<https://example.com/(x)>', '[https://example.com/(x)](https://example.com/%28x%29)'],
    ['<https://example.com/a*b*>', '[https://example.com/a\\*b\\*](https://example.com/a*b*)'],
    ['<foo@example.com>', '[foo@example.com](mailto:foo@example.com)'],
    ['<https://a\\_b>', '[https://a\\\\\\_b](https://a%5C_b)'],
    [
      '<https://example.test/?a=1&b=&copy;>',
      '[https://example.test/?a=1\\&b=\\&copy;](https://example.test/?a=1\\&b=\\&copy;)',
    ],
  ])('自動リンク %s はリンク記法にする', (input, expected) => {
    expect(repairMarkdownForMdx(input)).toBe(expected)
  })

  it('自動リンクの & は文字参照として読まれず、表示もリンク先も元の URL のまま', () => {
    const tree = parse(repairMarkdownForMdx('<https://example.test/?a=&copy;>'))
    const paragraph = tree.children[0]
    const link = paragraph.type === 'paragraph' ? paragraph.children[0] : undefined
    expect(link).toMatchObject({
      type: 'link',
      url: 'https://example.test/?a=&copy;',
      children: [{ type: 'text', value: 'https://example.test/?a=&copy;' }],
    })
  })

  it.each([
    ['!<https://x.test/a.png>', '\\![https://x.test/a.png](https://x.test/a.png)'],
    ['見て!<foo@example.com>', '見て\\![foo@example.com](mailto:foo@example.com)'],
    ['\\!<https://x.test>', '\\![https://x.test](https://x.test)'],
    ['\\\\!<https://x.test>', '\\\\\\![https://x.test](https://x.test)'],
  ])('直前の ! と合わせて画像にならないようにする: %s', (input, expected) => {
    const repaired = repairMarkdownForMdx(input)
    expect(repaired).toBe(expected)
    const paragraph = parse(repaired).children[0]
    const types = paragraph.type === 'paragraph' ? paragraph.children.map((node) => node.type) : []
    expect(types).toContain('link')
    expect(types).not.toContain('image')
  })

  it('リンクの表示文字列の中の自動リンクは、入れ子にせず文字にする', () => {
    expect(repairMarkdownForMdx('[<https://x.com>](https://y)')).toBe('[\\<https://x.com>](https://y)')
  })

  it.each([
    [
      '[詳細 <https://example.test> を確認](https://docs.example.test)',
      '[詳細 \\<https://example.test> を確認](https://docs.example.test)',
    ],
    [
      '[**詳細 <https://example.test>**][docs]\n\n[docs]: https://docs.example.test',
      '[**詳細 \\<https://example.test>**][docs]\n\n[docs]: https://docs.example.test',
    ],
    ['![画面 <https://example.test>](image.png)', '![画面 \\<https://example.test>](image.png)'],
  ])('リンクや画像のラベルにある %s では元の参照先を保持する', (input, expected) => {
    expect(repairMarkdownForMdx(input)).toBe(expected)
  })

  it('脚注の定義の中も直す', () => {
    expect(repairMarkdownForMdx('本文[^1]\n\n[^1]: <host> の値')).toBe('本文[^1]\n\n[^1]: \\<host> の値')
  })

  it('コードの中の <!-- はコメントとして扱わない', () => {
    expect(repairMarkdownForMdx('```\n<!--\n```\n\n<host>\n\n-->')).toBe('```\n<!--\n```\n\n\\<host>\n\n-->')
  })

  it('HTML コメントの後ろの < も直す', () => {
    expect(repairMarkdownForMdx('<!-- a -->\n\n<host> <!-- b --> <ID>')).toBe(
      '<!-- a -->\n\n\\<host> <!-- b --> \\<ID>',
    )
  })

  it.each(['<!---->', '<!--> <host> -->', '<!---> <host> -->'])(
    'MDXEditor が受理しないコメント %s は文字にする',
    (comment) => {
      const markdown = `## 方針\n\n${comment}\n\n- <host> を置き換える`
      const repaired = repairMarkdownForMdx(markdown)
      expect(repaired).toBe(`## 方針\n\n${comment.replaceAll('<', '\\<')}\n\n- \\<host> を置き換える`)
      expect(parse(repaired).children.map((node) => node.type)).toEqual(['heading', 'paragraph', 'list'])
    },
  )

  it('HTML コメントは段落をまたいで認識しない', () => {
    const markdown = '本文 <!-- メモ\n\n続き --> <host>'
    expect(repairMarkdownForMdx(markdown)).toBe('本文 \\<!-- メモ\n\n続き --> \\<host>')
  })

  it('ブロックの HTML コメントは空行やコード風の文字を含んでもそのまま残す', () => {
    const markdown = '> <!-- メモと <ID>\n>\n> 続き -->\n>\n> <host>'
    expect(repairMarkdownForMdx(markdown)).toBe('> <!-- メモと <ID>\n>\n> 続き -->\n>\n> \\<host>')
  })

  it('<br> は <br /> にする', () => {
    expect(repairMarkdownForMdx('| a |\n| - |\n| 1<br>2<BR > |')).toBe('| a |\n| - |\n| 1<br />2<br /> |')
  })

  it('GFM 表の別々のセルにあるバッククォートを組み合わせない', () => {
    const header = '| 記号 | 例 |\n| --- | --- |\n'
    const valid = header + '| ` | `<host>` |'
    const broken = header + '| ` | <host> |\n| ` | `<ID>` |'
    expect(repairMarkdownForMdx(valid)).toBe(valid)
    const repaired = repairMarkdownForMdx(broken)
    expect(repaired).toBe(header + '| ` | \\<host> |\n| ` | `<ID>` |')
    expect(parse(repaired).children[0]?.type).toBe('table')
  })

  it('GFM 表の自動リンクにあるパイプで列が増えない', () => {
    const header = '| URL | 名称 |\n| --- | --- |\n'
    const repaired = repairMarkdownForMdx(header + '| <https://example.test/a\\|b> | テスト |')
    expect(repaired).toBe(header + '| [https://example.test/a\\|b](https://example.test/a%7Cb) | テスト |')
    expect(parse(repaired).children[0]).toMatchObject({
      type: 'table',
      children: [
        expect.anything(),
        { children: [{ children: [{ url: 'https://example.test/a%7Cb' }] }, expect.anything()] },
      ],
    })
  })

  it.each([
    ['見出しとリストだけ', '## 見出し\n\n- リスト'],
    ['正しく閉じたタグ', '<u>下線</u> と H<sub>2</sub>O と 改行<br/>'],
    ['フロー要素', '<div>\n\n本文\n\n</div>'],
    ['インラインコード', '`<host>` と `a<b`'],
    ['コードブロック', '```\n<host>\n```\n\n~~~\na<b\n~~~'],
    ['エスケープ済み', '\\<host> と a \\< b'],
    ['空白が続く <', 'a < b と c > d'],
    ['HTML コメント', '<!-- メモ -->\n\n本文 <!-- 行内 -->'],
  ])('%s は変えない', (_, input) => {
    expect(repairMarkdownForMdx(input)).toBe(input)
  })

  it('チケットの再現例は見出し・リストとして解析でき、コードと HTML コメントは残る', () => {
    const input = [
      '## 方針',
      '',
      '- アプリ名などの情報は <host> が公開しているもの',
      '- `<ID>` は <ID> に置き換える',
      '- <https://example.com> と a<b',
      '',
      '<!-- メモ -->',
      '',
      '```',
      '<host>',
      '```',
    ].join('\n')
    const repaired = repairMarkdownForMdx(input)
    expect(repaired).toBe(
      [
        '## 方針',
        '',
        '- アプリ名などの情報は \\<host> が公開しているもの',
        '- `<ID>` は \\<ID> に置き換える',
        '- [https://example.com](https://example.com) と a\\<b',
        '',
        '<!-- メモ -->',
        '',
        '```',
        '<host>',
        '```',
      ].join('\n'),
    )
    const masked = repaired.replace('<!-- メモ -->', ' '.repeat('<!-- メモ -->'.length))
    expect(parse(masked).children.map((node) => node.type)).toEqual(['heading', 'list', 'code'])
  })

  it('改行や CRLF をまたいでも原因の < を直す', () => {
    expect(repairMarkdownForMdx('1 行目\r\n2 行目 <host>\r\n\r\n- <ID>\n- x')).toBe(
      '1 行目\r\n2 行目 \\<host>\r\n\r\n- \\<ID>\n- x',
    )
  })

  it('壊れた < が多くても解析できる本文にする', () => {
    const input = Array.from({ length: 50 }, (_, i) => `- <id${i}>`).join('\n')
    const repaired = repairMarkdownForMdx(input)
    expect(() => parse(repaired)).not.toThrow()
    expect(repaired.split('\n').every((line) => line.startsWith('- \\<id'))).toBe(true)
  })

  it('直す回数の上限を超えたら元の本文を返す', () => {
    const input = Array.from({ length: 300 }, (_, i) => `- <id${i}>`).join('\n')
    expect(repairMarkdownForMdx(input)).toBe(input)
  })
})
