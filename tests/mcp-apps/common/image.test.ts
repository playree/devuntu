import { createImage } from '@/mcp-apps/common/image'
import { createImageStore } from '@/mcp-apps/common/image-store'
import { afterEach, expect, it, vi } from 'vitest'

const options = {
  origin: 'https://devuntu.example.com',
  target: 'DOCS/1',
  alt: '説明図',
  text: () => '画像',
  link: vi.fn(() => document.createElement('button')),
}

const mockDom = () => {
  const element = () => {
    const attributes = new Map<string, string>()
    return {
      append: vi.fn(),
      replaceChildren: vi.fn(),
      classList: { add: vi.fn() },
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      getAttribute: (name: string) => attributes.get(name) ?? null,
    }
  }
  vi.stubGlobal('document', { createElement: element })
  return document.createElement('img')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('外部画像は親リンク内では代替テキストだけにし、単独なら画像へのリンクにする', () => {
  const image = mockDom()
  const src = 'https://example.com/image.png'
  const frame = createImage({ ...options, src, template: { image, linked: true } })
  expect(frame.append).toHaveBeenCalledWith(options.alt)
  expect(options.link).not.toHaveBeenCalled()
  createImage({ ...options, src, template: { image, linked: false } })
  expect(options.link).toHaveBeenCalledWith(src, options.alt)
})

it('取得済みの画像にビューアの拡大操作を引き継ぎ、元の画像の参照先は使わない', async () => {
  const image = mockDom()
  const attributes = { class: 'seqnotes-zoomable', role: 'button', tabindex: '0', 'aria-label': '拡大: 説明図' }
  for (const [name, value] of Object.entries(attributes)) {
    image.setAttribute(name, value)
  }
  image.setAttribute('srcset', 'other.png')
  const key = '01a29bf0-7db1-7460-8c14-000000000001.webp'
  const store = createImageStore(async () => 'data:image/png;base64,AAAA')
  const url = await store.load(key)
  const frame = createImage({ ...options, store, src: '/api/upload/' + key, template: { image, linked: false } })
  const loaded = vi.mocked(frame.replaceChildren).mock.calls[0][0] as HTMLImageElement
  expect(loaded.src).toBe(url)
  expect(loaded.getAttribute('srcset')).toBeNull()
  for (const [name, value] of Object.entries(attributes)) {
    expect(loaded.getAttribute(name)).toBe(value)
  }
})
