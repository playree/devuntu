/** Wiki のページの、リンクの振り分けと代替の画像 */

import { en as localeEn } from '@/locale/lang-en'
import { ja as localeJa } from '@/locale/lang-ja'
import { textOf, type TextKey } from '@/mcp-apps/common/text'
import { isWikiPage, placeholderOf, placeholderSrcOf, wikiLinkOf } from '@/mcp-apps/wiki/data'
import { describe, expect, it } from 'vitest'

const ORIGIN = 'https://devuntu.example.com'
const PAGE_URL = `${ORIGIN}/wiki/DOCS/12`

describe('本文のリンク', () => {
  it.each([
    ['ルートからのパス', '/wiki/GUIDE/3', 'GUIDE/3'],
    ['ページの URL からの相対', '3', 'DOCS/3'],
    ['親をたどる相対', '../GUIDE/3', 'GUIDE/3'],
    ['絶対 URL', `${ORIGIN}/wiki/DOCS/3`, 'DOCS/3'],
    ['見出し付き', '/wiki/DOCS/3#概要', 'DOCS/3'],
    ['末尾のスラッシュ', '/wiki/DOCS/3/', 'DOCS/3'],
  ])('Wiki のページは画面の中で開く: %s', (_, href, ref) => {
    expect(wikiLinkOf(href, PAGE_URL)?.ref).toBe(ref)
  })

  it.each([
    ['外部', 'https://example.com/a', 'https://example.com/a'],
    ['別のオリジンの同じパス', 'https://example.com/wiki/DOCS/3', 'https://example.com/wiki/DOCS/3'],
    ['スキーム省略の別のオリジン', '//example.com/wiki/DOCS/3', 'https://example.com/wiki/DOCS/3'],
    ['チケット', '/t/ABC-1', `${ORIGIN}/t/ABC-1`],
    ['スペースのトップ', '/wiki/DOCS', `${ORIGIN}/wiki/DOCS`],
    ['スペースの設定', '/wiki/DOCS/settings', `${ORIGIN}/wiki/DOCS/settings`],
    ['編集画面', '/wiki/DOCS/3?edit=1', `${ORIGIN}/wiki/DOCS/3?edit=1`],
  ])('ほかの http / https はホストに頼んで開く: %s', (_, href, url) => {
    expect(wikiLinkOf(href, PAGE_URL)).toEqual({ url })
  })

  it.each([
    'javascript:alert(1)',
    ' java\nscript:alert(1)',
    'data:text/html,x',
    'mailto:a@example.com',
    'vscode://x',
    'http://',
  ])('それ以外は開かない: %s', (href) => {
    expect(wikiLinkOf(href, PAGE_URL)).toBeUndefined()
  })
})

describe('代替の画像', () => {
  it.each(['/api/upload/a.webp', 'https://example.com/a.png?x=1#y', '図 "1"#%.png', '', '\ud800'])(
    '元の src を取り出せる: %j',
    (src) => {
      const placeholder = placeholderOf(src)
      expect(placeholder).toMatch(/^data:image\/svg\+xml,/)
      expect(placeholderSrcOf(placeholder)).toBe(src.toWellFormed())
    },
  )

  it('ほかの画像には反応しない', () => {
    expect(placeholderSrcOf('data:image/png;base64,AAAA')).toBeUndefined()
    expect(placeholderSrcOf('/api/upload/a.webp')).toBeUndefined()
  })
})

it('ref があれば、ほかの項目が無くてもページとして受け取る', () => {
  expect(isWikiPage({ ref: 'DOCS/1' })).toBe(true)
  for (const json of [null, [], {}, { displayId: 'ABC-1' }, { ref: 1 }]) {
    expect(isWikiPage(json)).toBe(false)
  }
})

it('Devuntu の画面と同じものを指す文言が揃っている', () => {
  const keys: (TextKey & keyof typeof localeJa)[] = ['wiki_page_type_design_doc', 'wiki_child_pages', 'updated_at']
  for (const key of keys) {
    expect(textOf('ja', key)).toBe(localeJa[key])
    expect(textOf('en', key)).toBe(localeEn[key])
  }
})
