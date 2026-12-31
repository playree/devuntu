/**
 * HTML 出力(`html-export.ts`)の単体テスト
 */

import { absolutizeRootLinks, buildHtmlDocument, snapshotElement } from '@/lib/html-export'
import { describe, expect, it, vi } from 'vitest'

const base = { title: 'DEV-1 件名', lang: 'ja', htmlClass: 'light', bodyClass: 'bg-background', css: '', body: '' }

describe('buildHtmlDocument: 保存する HTML 文書', () => {
  it('文字コード・タイトル・クラス・本文を持つ文書にする', () => {
    const html = buildHtmlDocument({ ...base, css: '.a{color:red}', body: '<article>本文</article>' })
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('<html lang="ja" class="light">')
    expect(html).toContain('<meta charset="utf-8">')
    expect(html).toContain('<meta name="color-scheme" content="light">')
    expect(html).toContain('<title>DEV-1 件名</title>')
    expect(html).toContain('<style>.a{color:red}</style>')
    expect(html).toContain('<body class="bg-background">')
    expect(html).toContain('<article>本文</article>')
  })

  it('タイトルと属性はエスケープする', () => {
    const html = buildHtmlDocument({ ...base, title: '<script>&"\'', htmlClass: 'a" onload="x' })
    expect(html).toContain('<title>&lt;script&gt;&amp;&quot;&#39;</title>')
    expect(html).toContain('class="a&quot; onload=&quot;x"')
  })

  it('CSS 中の </style で要素が閉じないようにする', () => {
    const html = buildHtmlDocument({ ...base, css: '.a{content:"</style><script>"}' })
    expect(html).toContain('.a{content:"<\\/style><script>"}')
    expect(html.match(/<\/style>/g)).toHaveLength(1)
  })
})

describe('absolutizeRootLinks: ルートからの相対リンクの絶対化', () => {
  const origin = 'https://devuntu.example'

  it('a の href の / で始まるリンクを絶対 URL にする(引用符はどちらでも)', () => {
    expect(
      absolutizeRootLinks('<a href="/wiki/DEV/3">x</a> <a class="c" href=\'/api/upload/a.pdf\'>y</a>', origin),
    ).toBe(`<a href="${origin}/wiki/DEV/3">x</a> <a class="c" href='${origin}/api/upload/a.pdf'>y</a>`)
  })

  it('絶対 URL・プロトコル相対・ページ内リンク・a 以外の要素は変えない', () => {
    const html =
      '<a href="https://example.com/">a</a><a href="//cdn.example/x">b</a><a href="#h">c</a><link href="/x.css"><img src="/api/upload/a.png">'
    expect(absolutizeRootLinks(html, origin)).toBe(html)
  })
})

describe('snapshotElement: 操作用の部品', () => {
  it('除外する部品の画像を取得せず、後続の画像には対応する元画像を使う', async () => {
    const icon = { src: '', removeAttribute: vi.fn() }
    const photo = { src: '', removeAttribute: vi.fn() }
    const images = [icon, photo]
    const button = { remove: () => images.shift() }
    const clone = {
      querySelectorAll: (selector: string) => {
        if (selector === 'img') {
          return images
        }
        return selector === '[data-export-exclude]' ? [button] : []
      },
      contains: (image: typeof photo) => images.includes(image),
      outerHTML: '<div></div>',
    }
    const originals = [{ src: 'https://example.com/icon' }, { src: 'https://example.com/photo' }]
    const element = { cloneNode: () => clone, querySelectorAll: () => originals } as unknown as HTMLElement
    const fetchImage = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
    try {
      await snapshotElement(element)
      expect(fetchImage).toHaveBeenCalledOnce()
      expect(photo.src).toBe(originals[1].src)
    } finally {
      fetchImage.mockRestore()
    }
  })

  it('data-export-exclude の要素を取り除く', async () => {
    const button = { remove: vi.fn() }
    const clone = {
      querySelectorAll: (selector: string) => (selector === '[data-export-exclude]' ? [button] : []),
      outerHTML: '<div></div>',
    }
    const element = { cloneNode: () => clone, querySelectorAll: () => [] } as unknown as HTMLElement

    await snapshotElement(element)

    expect(button.remove).toHaveBeenCalledOnce()
  })
})

describe.each(['HTML', 'SVG'])('snapshotElement: %s のリンクの絶対化', (kind) => {
  it.each([
    { href: '/wiki/DEV/3', expected: 'https://devuntu.example/wiki/DEV/3' },
    { href: '../4', expected: 'https://devuntu.example/print/wiki/4' },
    { href: 'https://example.com/', expected: 'https://example.com/' },
    { href: 'mailto:contact@example.com', expected: 'mailto:contact@example.com' },
    { href: 'http://[', expected: undefined },
  ])('href 属性 $href を処理する', async ({ href, expected }) => {
    const anchor = {
      href: kind === 'SVG' ? { baseVal: href, animVal: href } : (expected ?? href),
      baseURI: 'https://devuntu.example/print/wiki/DEV/3',
      getAttribute: vi.fn().mockReturnValue(href),
      setAttribute: vi.fn(),
    }
    const clone = {
      querySelectorAll: (selector: string) => (selector === 'a[href]:not([href^="#"])' ? [anchor] : []),
      outerHTML: '<div></div>',
    }
    const element = {
      cloneNode: () => clone,
      querySelectorAll: () => [],
    } as unknown as HTMLElement

    await snapshotElement(element)

    if (expected === undefined) {
      expect(anchor.setAttribute).not.toHaveBeenCalled()
    } else {
      expect(anchor.setAttribute).toHaveBeenCalledWith('href', expected)
    }
  })
})
