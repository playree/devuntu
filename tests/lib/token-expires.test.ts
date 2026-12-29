/**
 * 長期トークンの有効期限。
 *
 * エージェントのトークンとユーザーの MCP トークンで共有する変換なので、
 * 選択肢の値がそのまま日数として効くことを固定する。
 */

import { isStaleToken, STALE_TOKEN_DAYS, TOKEN_EXPIRES, tokenExpiresAt } from '@/lib/token-expires'
import { describe, expect, it } from 'vitest'

describe('tokenExpiresAt', () => {
  const from = new Date('2026-01-01T00:00:00.000Z')

  it('none は無期限(null)', () => {
    expect(tokenExpiresAt('none', from)).toBeNull()
  })

  it('日数ぶん先の日時を返す', () => {
    expect(tokenExpiresAt('30', from)?.toISOString()).toBe('2026-01-31T00:00:00.000Z')
    expect(tokenExpiresAt('365', from)?.toISOString()).toBe('2027-01-01T00:00:00.000Z')
  })

  it('none 以外の選択肢はすべて日数として解釈できる', () => {
    for (const value of TOKEN_EXPIRES.filter((v) => v !== 'none')) {
      expect(Number.isNaN(Number(value))).toBe(false)
      expect(tokenExpiresAt(value, from)).toBeInstanceOf(Date)
    }
  })
})

describe('isStaleToken', () => {
  const now = new Date('2026-12-31T00:00:00.000Z')
  const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000)

  it.each([
    ['最近使われた', { lastUsedAt: daysAgo(STALE_TOKEN_DAYS - 1), createdAt: daysAgo(300) }, false],
    ['長く使われていない', { lastUsedAt: daysAgo(STALE_TOKEN_DAYS), createdAt: daysAgo(300) }, true],
    ['発行したばかりで未使用', { lastUsedAt: null, createdAt: daysAgo(1) }, false],
    ['発行から長く未使用', { lastUsedAt: null, createdAt: daysAgo(STALE_TOKEN_DAYS) }, true],
  ])('%s', (_, token, expected) => {
    expect(isStaleToken({ expiresAt: null, ...token }, now)).toBe(expected)
  })

  it('期限切れはもう使えないので対象にしない', () => {
    const token = { lastUsedAt: null, createdAt: daysAgo(300) }
    expect(isStaleToken({ ...token, expiresAt: daysAgo(1) }, now)).toBe(false)
    expect(isStaleToken({ ...token, expiresAt: daysAgo(-1) }, now)).toBe(true)
  })
})
