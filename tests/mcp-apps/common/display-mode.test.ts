import { createModeRequests, nextDisplayMode } from '@/mcp-apps/common/display-mode'
import { describe, expect, it, vi } from 'vitest'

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

describe('createModeRequests', () => {
  it('ホスト側で戻った後に届いた全画面の応答は反映しない', async () => {
    const apply = vi.fn()
    const requests = createModeRequests(async (mode) => ({ mode }), apply)
    const pending = requests.send('fullscreen')
    requests.invalidate()
    await pending
    expect(apply).not.toHaveBeenCalled()
  })

  it('後の要求の応答だけを反映し、断られた場合もホストが返したモードを使う', async () => {
    const apply = vi.fn()
    const requests = createModeRequests(async () => ({ mode: 'inline' }), apply)
    await Promise.all([requests.send('fullscreen'), requests.send('fullscreen')])
    expect(apply).toHaveBeenCalledExactlyOnceWith('inline')
  })
})
