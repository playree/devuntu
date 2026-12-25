/** チケットの一覧の、表示する内容の決め方 */

import { PRIVATE_BOARD_NAME } from '@/lib/ticket/ticket-id'
import { DEFAULT_TICKET_SEARCH_LIMIT } from '@/lib/ticket/ticket-search'
import { textOf } from '@/mcp-apps/common/text'
import { boardLabel, hasMultipleBoards, isLimitReached } from '@/mcp-apps/ticket/data'
import { describe, expect, it } from 'vitest'

const tickets = (count: number) => Array.from({ length: count }, (_, i) => ({ displayId: `ABC-${i + 1}` }))

describe('続きがある可能性', () => {
  it.each([
    ['省略時の件数に達した', DEFAULT_TICKET_SEARCH_LIMIT, undefined, true],
    ['省略時の件数より少ない', DEFAULT_TICKET_SEARCH_LIMIT - 1, undefined, false],
    ['指定した件数に達した', 5, 5, true],
    ['指定した件数より少ない', DEFAULT_TICKET_SEARCH_LIMIT, 50, false],
    ['0 件', 0, 1, false],
  ])('%s', (_, count, limit, expected) => {
    expect(isLimitReached(tickets(count), limit)).toBe(expected)
  })
})

describe('ボード名', () => {
  it('複数のボードにまたがるときだけ出す', () => {
    const [a, b] = tickets(2)
    expect(
      hasMultipleBoards([
        { ...a, boardName: 'A' },
        { displayId: 'XYZ-1', boardName: 'B' },
      ]),
    ).toBe(true)
    expect(
      hasMultipleBoards([
        { ...a, boardName: 'A' },
        { ...b, boardName: 'A' },
      ]),
    ).toBe(false)
    expect(hasMultipleBoards([a, b])).toBe(false)
  })

  it('同名でもボードキーが異なればボード名を出す', () => {
    expect(
      hasMultipleBoards([
        { displayId: 'ABC-1', boardName: '開発' },
        { displayId: 'XYZ-2', boardName: '開発' },
      ]),
    ).toBe(true)
  })

  it('プライベートボードは、内部の値ではなく画面の言語の名前にする', () => {
    const board = { boardName: 'Private', boardKind: 'private' }
    expect(boardLabel(board, (key) => textOf('ja', key))).toBe('プライベート')
    expect(boardLabel(board, (key) => textOf('en', key))).toBe('Private')
  })

  it('種別の無い古い結果でも、名前が内部の値なら画面の言語の名前にする', () => {
    expect(boardLabel({ boardName: PRIVATE_BOARD_NAME }, (key) => textOf('ja', key))).toBe('プライベート')
    expect(boardLabel({ boardName: PRIVATE_BOARD_NAME }, (key) => textOf('en', key))).toBe('Private')
  })

  it('チームボードは、Private という名前でもそのまま出す', () => {
    expect(boardLabel({ boardName: '開発' }, (key) => textOf('ja', key))).toBe('開発')
    expect(boardLabel({ boardName: 'Private' }, (key) => textOf('ja', key))).toBe('Private')
  })
})
