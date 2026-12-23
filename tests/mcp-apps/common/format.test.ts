/** 画面の日時・文言の言語・URL */

import { dayformat } from '@/lib/day'
import { formatDateTime } from '@/mcp-apps/common/format'
import { langOf } from '@/mcp-apps/common/text'
import { toHttpUrl, uploadKeyOf, urlOfCall } from '@/mcp-apps/common/url'
import { describe, expect, it } from 'vitest'

const ORIGIN = 'https://devuntu.example.com'
const KEY = '01a29bf0-7db1-7460-8c14-99a4c769c6f8.webp'

describe('formatDateTime', () => {
  it.each(['Asia/Tokyo', 'America/New_York', 'UTC'])('%s で、画面の tz-minute と同じ形になる', (tz) => {
    for (const value of ['2026-12-22T15:00:00.000Z', '2026-07-01T04:05:59.000Z']) {
      expect(formatDateTime(value, tz)).toBe(dayformat(new Date(value), 'tz-minute', tz))
    }
  })

  it('空・不正な値は - にし、知らないタイムゾーンでも落ちない', () => {
    expect([null, undefined, '', 'x'].map((value) => formatDateTime(value))).toEqual(['-', '-', '-', '-'])
    expect(formatDateTime('2026-12-22T15:00:00.000Z', 'Unknown/Zone')).toMatch(/^2026-12-2\d \d\d:\d\d$/)
  })
})

describe('langOf', () => {
  it('ja で始まれば日本語、それ以外は英語', () => {
    expect(['ja', 'ja-JP', 'en-US', 'jav', undefined].map(langOf)).toEqual(['ja', 'ja', 'en', 'en', 'en'])
  })
})

describe('urlOfCall', () => {
  it.each([
    ['表示 ID', { ticketId: 'devuntu-341' }, '/t/DEVUNTU-341'],
    ['Wiki の参照', { ref: 'DEVDOC/2', section: 'x' }, '/wiki/DEVDOC/2'],
    ['内部の ID', { ticketId: '01a2734f-596e-70bb-99ff-77d4a5320197' }, '/'],
    ['パスを変えようとする値', { ref: '../admin' }, '/'],
    ['検索条件', { keyword: 'a' }, '/'],
  ])('%s', (_, args, path) => {
    expect(urlOfCall(ORIGIN, { name: 'x', arguments: args })).toBe(`${ORIGIN}${path}`)
  })

  it('引数が届いていなければトップ', () => {
    expect(urlOfCall(ORIGIN, undefined)).toBe(`${ORIGIN}/`)
  })
})

describe('toHttpUrl / uploadKeyOf', () => {
  it('http / https だけを開ける', () => {
    expect(toHttpUrl('/tickets', ORIGIN)).toBe(`${ORIGIN}/tickets`)
    expect(toHttpUrl('https://example.com/a', ORIGIN)).toBe('https://example.com/a')
    for (const href of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'http://']) {
      expect(toHttpUrl(href, ORIGIN), href).toBeUndefined()
    }
  })

  it('Devuntu のアップロード画像だけキーを返す', () => {
    expect(uploadKeyOf(`/api/upload/${KEY}`, ORIGIN)).toBe(KEY)
    expect(uploadKeyOf(`${ORIGIN}/api/upload/${KEY}`, ORIGIN)).toBe(KEY)
    expect(uploadKeyOf(`https://example.com/api/upload/${KEY}`, ORIGIN)).toBeUndefined()
    expect(uploadKeyOf('/api/upload/x.webp', ORIGIN)).toBeUndefined()
    expect(uploadKeyOf('data:image/png;base64,AAAA', ORIGIN)).toBeUndefined()
  })
})
