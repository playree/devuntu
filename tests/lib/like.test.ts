/** LIKE / ILIKE のパターンのエスケープ(like.ts) */

import { escapeLike } from '@/lib/like'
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
