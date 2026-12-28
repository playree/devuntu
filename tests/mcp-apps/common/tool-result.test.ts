import { errorTextOf, imageDataUrl, readResult } from '@/mcp-apps/common/tool-result'
import { describe, expect, it } from 'vitest'

type Item = { id: string }
const accepts = (json: unknown): json is Item => typeof (json as Item | null)?.id === 'string'
const text = (value: unknown) => ({ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) })

describe('readResult', () => {
  it('JSON として読めるテキストが複数あれば、順番によらず最も長いものを使う', () => {
    const short = text({ id: 'short' })
    const full = text({ id: 'full', body: 'x'.repeat(100) })
    expect(readResult({ content: [short, full] }, accepts)?.id).toBe('full')
    expect(readResult({ content: [full, short] }, accepts)?.id).toBe('full')
  })

  it('JSON でない長いテキストが混ざっていても、読めるものを使う', () => {
    expect(readResult({ content: [text('x'.repeat(500)), text({ id: 'a' })] }, accepts)?.id).toBe('a')
  })

  it.each([
    ['JSON でない', [text('saved to a file')]],
    ['画面が描けない JSON', [text('null'), text('1'), text({ other: 1 })]],
    ['テキストが無い', []],
  ])('%s ときは undefined', (_, content) => {
    expect(readResult({ content }, accepts)).toBeUndefined()
  })
})

describe('errorTextOf / imageDataUrl', () => {
  it('エラーの文言をつなげる', () => {
    expect(errorTextOf({ isError: true, content: [text('a'), text('b')] })).toBe('a\nb')
  })

  it('画像だけを data: URL にする', () => {
    expect(imageDataUrl({ content: [{ type: 'image', data: 'AAAA', mimeType: 'image/webp' }] })).toBe(
      'data:image/webp;base64,AAAA',
    )
    expect(imageDataUrl({ content: [{ type: 'image', data: 'AAAA', mimeType: 'text/html' }] })).toBeUndefined()
    expect(imageDataUrl({ content: [text('a')] })).toBeUndefined()
  })
})
