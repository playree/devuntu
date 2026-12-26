import { nextDisplayMode } from '@/mcp-apps/common/display-mode'
import { describe, expect, it } from 'vitest'

describe('nextDisplayMode', () => {
  it.each([
    ['インラインなら全画面にする', 'inline', ['inline', 'fullscreen'], 'fullscreen'],
    ['今のモードが分からなければインラインとみなす', undefined, ['inline', 'fullscreen'], 'fullscreen'],
    ['全画面なら元に戻す', 'fullscreen', ['inline', 'fullscreen'], 'inline'],
    ['全画面を申告しないホストでは出さない', 'inline', ['inline'], undefined],
    ['使えるモードを伝えないホストでは出さない', 'inline', undefined, undefined],
    ['元に戻せないホストの全画面では出さない', 'fullscreen', ['fullscreen'], undefined],
  ] as const)('%s', (_, displayMode, availableDisplayModes, expected) => {
    expect(nextDisplayMode({ displayMode, availableDisplayModes })).toBe(expected)
  })
})
