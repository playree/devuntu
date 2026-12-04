/**
 * アナウンスの本文を Slack の markdown ブロックへ載せる形にする(notify-markdown.ts)
 */

import {
  announcementMarkdown,
  MARKDOWN_SPLIT_MAX,
  MARKDOWN_TABLE_CHARS_MAX,
  MARKDOWN_TABLE_ROWS_MAX,
} from '@/lib/notify/notify-markdown'
import { describe, expect, it } from 'vitest'

const MAX = 12000
const md = (content: string, max = MAX) => announcementMarkdown(content, max)

describe('announcementMarkdown: 記法を残す', () => {
  it('見出し・リスト・テーブル・引用・区切り線・強調はそのまま残す', () => {
    const content = [
      '# 見出し',
      '',
      '**太字** と ~~打ち消し~~',
      '',
      '* 1',
      '* 2',
      '',
      '| a | b |',
      '| -- | -- |',
      '| a1 | b1 |',
      '',
      '> 引用',
      '',
      '---',
    ].join('\n')
    expect(md(content)).toBe(content)
  })

  it('コードは中身を変えない(Slack はコードの中の `<...>` を記法として読まない)', () => {
    expect(md('`<!here> & x`')).toBe('`<!here> & x`')
    expect(md('```ts\nconst a = 1 < 2 && 3\n```')).toBe('```ts\nconst a = 1 < 2 && 3\n```')
  })

  it('閉じていないコードブロックは閉じる', () => {
    expect(md('前\n\n```\ncode')).toBe('前\n\n```\ncode\n```')
  })

  it('空なら空文字', () => {
    expect(md('  \n\n ')).toBe('')
  })
})

describe('announcementMarkdown: Slack 向けに整える', () => {
  it('`<` と `&` をエスケープし、`<!here>` などの特殊な記法を効かせない', () => {
    expect(md('\\<!here> と A & B と 1 \\< 2')).toBe('&lt;!here> と A &amp; B と 1 &lt; 2')
  })

  it('文字参照は実体へ戻してからエスケープする', () => {
    expect(md('A&#x20;B &lt;b&gt;')).toBe('A B &lt;b>')
  })

  it('生の HTML タグは落とす', () => {
    expect(md('前<br>後 <span>文字</span>')).toBe('前後 文字')
  })

  it('画像は代替テキストだけにする', () => {
    expect(md('図: ![構成図](/api/upload/image.png)')).toBe('図: 構成図')
  })

  it('http(s) のリンクは残し、相対パスはラベルだけにする', () => {
    expect(md('[外部](https://example.com/?a=1&b=2) と [社内](/wiki/NEWS/1)')).toBe(
      '[外部](https://example.com/?a=1&b=2) と 社内',
    )
  })

  it('外部リンクのラベルにインラインコードがあってもそのまま残す', () => {
    const content = '[`pnpm install` と `pnpm test`](https://example.com/docs)'
    expect(md(content)).toBe(content)
  })

  it('山括弧で囲まれたリンク先も URL を取り出して扱う', () => {
    expect(md('[外部](<https://example.com/a b(c)?a=1&b=2> "説明") と [社内](</wiki/NEWS/1>)')).toBe(
      '[外部](https://example.com/a%20b\\(c\\)?a=1&b=2) と 社内',
    )
  })

  it('山括弧で囲まれたリンク先のバックスラッシュは、意味を変えずにエスケープし直す', () => {
    expect(md('[a](<https://example.com/a\\>) と [b](<https://example.com/\\(x\\)\\q>)')).toBe(
      '[a](https://example.com/a\\\\) と [b](https://example.com/\\(x\\)\\\\q)',
    )
  })

  it('URL はエスケープしない', () => {
    expect(md('https://example.com/x?y=1&z=2 を見る')).toBe('https://example.com/x?y=1&z=2 を見る')
    expect(md('\\<https://example.com/a?b=1&c=2\\>')).toBe('https://example.com/a?b=1&c=2')
  })

  it('リンクの URL の `<` は %3C にし、ラベルの HTML タグは落とす', () => {
    expect(md('[<b>重要</b>](https://example.com/<!channel>)')).toBe('[重要](https://example.com/%3C!channel>)')
    expect(md('\\<https://example.com/<!channel>\\>')).not.toContain('<!channel>')
  })

  it('Slack のリンク記法を書いたものはリンクにしない', () => {
    expect(md('\\<https://example.com|ラベル>')).toBe('&lt;https://example.com|ラベル>')
  })

  it('メンションは @表示名 にする(名前が引けなければメールアドレス)', () => {
    const names = new Map([['user@example.com', '利用者']])
    expect(announcementMarkdown('@[user@example.com] さん', MAX, names)).toBe('@利用者 さん')
    expect(md('@[user@example.com] さん')).toBe('@user@example.com さん')
  })
})

describe('announcementMarkdown: 上限で切る', () => {
  it('文字数の上限を超える行の手前で切り、… の行を足す', () => {
    const line = 'あ'.repeat(99)
    const result = md(Array.from({ length: 200 }, () => line).join('\n'), 1000)
    expect(result.length).toBeLessThanOrEqual(1000)
    expect(result.endsWith('\n\n…')).toBe(true)
    expect(result.split('\n').filter((l) => l === line).length).toBe(9)
  })

  it('コードブロックの途中で切ったら囲みを閉じる', () => {
    const code = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n')
    const result = md(`前\n\n\`\`\`\n${code}\n\`\`\`\n\n後`, 300)
    expect(result.length).toBeLessThanOrEqual(300)
    expect(result.endsWith('\n```\n\n…')).toBe(true)
  })

  it('別のブロックになる要素(見出し・区切り線・テーブル)は MARKDOWN_SPLIT_MAX 個までにする', () => {
    const content = Array.from({ length: MARKDOWN_SPLIT_MAX + 5 }, (_, i) => `## 見出し${i}\n\n段落${i}`).join('\n\n')
    const result = md(content)
    expect(result.match(/^## /gm)).toHaveLength(MARKDOWN_SPLIT_MAX)
    expect(result.endsWith('…')).toBe(true)
  })

  it('CRLF でもコードブロックを閉じて後続の見出しを上限まで数える', () => {
    const headings = Array.from({ length: MARKDOWN_SPLIT_MAX + 5 }, (_, i) => `## 見出し${i}`).join('\n\n')
    const content = `\`\`\`ts\nconst x = 1\n\`\`\`\n\n${headings}`
    const result = md(content.replaceAll('\n', '\r\n'))
    expect(result).toBe(md(content))
    expect(result.match(/^## /gm)).toHaveLength(MARKDOWN_SPLIT_MAX)
  })

  it('テーブルは行数の上限で切る', () => {
    const rows = Array.from({ length: MARKDOWN_TABLE_ROWS_MAX + 10 }, (_, i) => `| ${i} | x |`)
    const result = md(['| a | b |', '| - | - |', ...rows].join('\n'))
    expect(result.split('\n').filter((l) => l.startsWith('|'))).toHaveLength(MARKDOWN_TABLE_ROWS_MAX)
  })

  it('テーブルの文字数の合計で切る', () => {
    const cell = 'x'.repeat(200)
    const rows = Array.from({ length: 80 }, () => `| ${cell} | ${cell} |`)
    const result = md(['| a | b |', '| - | - |', ...rows].join('\n'))
    const tableChars = result
      .split('\n')
      .filter((l) => l.startsWith('|'))
      .reduce((sum, l) => sum + l.length, 0)
    expect(tableChars).toBeLessThanOrEqual(MARKDOWN_TABLE_CHARS_MAX)
    expect(result.endsWith('…')).toBe(true)
  })

  it('1 行目から上限を超えれば、途中までを出す', () => {
    const result = md('あ'.repeat(2000), 1000)
    expect(result.length).toBeLessThanOrEqual(1000)
    expect(result.startsWith('あああ')).toBe(true)
    expect(result.endsWith('\n\n…')).toBe(true)
  })

  it('1 行目を切り詰めるときに、境界にある絵文字を分割しない', () => {
    const prefix = 'あ'.repeat(MAX - 4)
    expect(md(`${prefix}🚀 続き`)).toBe(`${prefix}\n\n…`)
  })

  it('囲みを開く行の直後で切っても、閉じの囲みを含めて上限に収める', () => {
    const head = 'あ'.repeat(985)
    const result = md(`${head}\n\`\`\`\ncode line`, 1000)
    expect(result.length).toBeLessThanOrEqual(1000)
  })

  it('インラインコードだけの行(```js``` など)は囲みとみなさず、見出しを数え続ける', () => {
    const headings = Array.from({ length: MARKDOWN_SPLIT_MAX + 5 }, (_, i) => `## 見出し${i}`).join('\n\n')
    expect(md(`\`\`\`js\`\`\` を使う\n\n${headings}`).match(/^## /gm)).toHaveLength(MARKDOWN_SPLIT_MAX)
  })

  it('setext 見出し(`===`)も別のブロックとして数える', () => {
    const headings = Array.from({ length: MARKDOWN_SPLIT_MAX + 5 }, (_, i) => `見出し${i}\n===`).join('\n\n')
    expect(md(headings).match(/^===$/gm)).toHaveLength(MARKDOWN_SPLIT_MAX)
  })

  it('テーブルではない `|` を含む行は数えない', () => {
    const content = Array.from({ length: 200 }, (_, i) => `a | b ${i}`).join('\n\n')
    expect(md(content).endsWith('…')).toBe(false)
  })
})
