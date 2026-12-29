/** かんばんの、表示する内容の決め方 */

import { en as localeEn } from '@/locale/lang-en'
import { ja as localeJa } from '@/locale/lang-ja'
import { boardTitle, hiddenCount, isBoard, laneTickets, laneTotal, type Lane } from '@/mcp-apps/board/data'
import { textOf } from '@/mcp-apps/common/text'
import { isTicket } from '@/mcp-apps/ticket/data'
import { describe, expect, it } from 'vitest'

const lane = (count: number, total?: number): Lane => ({
  status: 'doing',
  total,
  tickets: Array.from({ length: count }, (_, i) => ({ displayId: `ABC-${i + 1}` })),
})
const board = { key: 'ABC', name: '開発', kind: 'team' }

describe('結果の見分け', () => {
  it('かんばんとチケットを取り違えない', () => {
    const data = { board, lanes: [lane(1, 1)] }
    expect(isBoard(data)).toBe(true)
    expect(isTicket(data)).toBe(false)
    expect(isBoard({ displayId: 'ABC-1' })).toBe(false)
  })

  it.each([
    null,
    [],
    { board },
    { board: {}, lanes: [] },
    { board, lanes: [null] },
    { board, lanes: [{ status: 'doing' }] },
    { board, lanes: [{ status: 'doing', tickets: [{}] }] },
  ])('描けない形は受け取らない(%j)', (json) => {
    expect(isBoard(json)).toBe(false)
  })
})

describe('列の件数', () => {
  it.each([
    ['結果に入らなかった分がある', lane(20, 24), 24, 4],
    ['すべて入っている', lane(3, 3), 3, 0],
    ['件数が無い', lane(3), 3, 0],
    ['数えた後にチケットが増えた', lane(3, 2), 2, 0],
  ])('%s', (_, value, total, hidden) => {
    expect(laneTotal(value)).toBe(total)
    expect(hiddenCount(value)).toBe(hidden)
  })
})

it('チケットに列のステータスを補う', () => {
  expect(laneTickets(lane(1))).toEqual([{ displayId: 'ABC-1', status: 'doing' }])
})

describe('ボード名', () => {
  it('キーを添え、プライベートボードは画面の言語の名前にする', () => {
    const privateBoard = { key: 'PRV1', name: 'Private', kind: 'private' }
    expect(boardTitle(board, (key) => textOf('ja', key))).toBe('開発 (ABC)')
    expect(boardTitle(privateBoard, (key) => textOf('ja', key))).toBe('プライベート (PRV1)')
    expect(boardTitle({ key: 'ABC' }, (key) => textOf('ja', key))).toBe('ABC')
  })

  it('画面の種類の文言が Devuntu の画面と同じ', () => {
    expect(textOf('ja', 'kanban')).toBe(localeJa.kanban)
    expect(textOf('en', 'kanban')).toBe(localeEn.kanban)
  })
})
