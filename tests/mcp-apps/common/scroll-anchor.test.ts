import { keepReadingPosition } from '@/mcp-apps/common/scroll-anchor'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllGlobals())

it.each([360, 1100])('全画面(幅 %i)で全体が収まっても元の位置に戻す', (width) => {
  let resize!: () => void
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback
      }
      observe() {}
    },
  )
  vi.stubGlobal('getComputedStyle', () => ({ position: 'static' }))
  const scroller = Object.assign(new EventTarget(), {
    clientWidth: 360,
    clientHeight: 300,
    scrollHeight: 660,
    scrollTop: 220,
    getBoundingClientRect: () => ({ top: 0 }),
    children: [
      {
        isConnected: true,
        hasChildNodes: () => true,
        getBoundingClientRect: (): { top: number; bottom: number; height: number } => ({
          top: 220 - scroller.scrollTop,
          bottom: 260 - scroller.scrollTop,
          height: 40,
        }),
      },
    ],
  })
  keepReadingPosition(scroller as unknown as Element)
  scroller.dispatchEvent(new Event('scroll'))
  Object.assign(scroller, { clientWidth: width, clientHeight: 900, scrollHeight: 900, scrollTop: 0 })
  resize()
  scroller.dispatchEvent(new Event('scroll'))
  Object.assign(scroller, { clientWidth: 360, clientHeight: 300, scrollHeight: 660 })
  resize()
  expect(scroller.scrollTop).toBe(220)

  scroller.scrollTop = 0
  scroller.dispatchEvent(new Event('scroll'))
  scroller.clientHeight = 350
  resize()
  expect(scroller.scrollTop).toBe(0)
})
