import { keepReadingPosition } from '@/mcp-apps/common/scroll-anchor'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const INLINE = { clientWidth: 360, clientHeight: 300 }

let resize: () => void

beforeEach(() => {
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
})

afterEach(() => vi.unstubAllGlobals())

/** 高さ 40px の要素を並べた、スクロールする領域。スクロール量はブラウザと同じく範囲内に詰める */
const createScroller = (contentHeight: number) => {
  let scrollTop = 0
  const scroller = Object.assign(new EventTarget(), {
    ...INLINE,
    getBoundingClientRect: () => ({ top: 0 }),
    children: Array.from({ length: contentHeight / 40 }, (_, i) => ({
      isConnected: true,
      hasChildNodes: () => true,
      children: [],
      getBoundingClientRect: () => ({ top: i * 40 - scrollTop, bottom: (i + 1) * 40 - scrollTop, height: 40 }),
    })),
  })
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => Math.max(contentHeight, scroller.clientHeight) },
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.min(Math.max(value, 0), Math.max(contentHeight - scroller.clientHeight, 0))
      },
    },
  })
  return scroller as typeof scroller & { scrollTop: number; readonly scrollHeight: number }
}

const setup = (contentHeight: number) => {
  const scroller = createScroller(contentHeight)
  keepReadingPosition(scroller as unknown as Element)
  const scrolled = () => scroller.dispatchEvent(new Event('scroll'))
  return {
    scroller,
    scrollTo: (top: number) => {
      scroller.scrollTop = top
      scrolled()
    },
    /** ブラウザが上限まで詰めたことによる scroll は、大きさの変化の通知より先にも後にも届きうる */
    resizeTo: (size: { clientWidth: number; clientHeight: number }, scrollFirst: boolean) => {
      Object.assign(scroller, size)
      const before = scroller.scrollTop
      scroller.scrollTop = before
      if (scrollFirst && scroller.scrollTop !== before) {
        scrolled()
      }
      resize()
      scrolled()
    },
  }
}

describe.each([true, false])('keepReadingPosition(補正の scroll が先: %s)', (scrollFirst) => {
  it.each([
    ['全体が収まる', 640, 360, 220],
    ['全体が収まる(幅も変わる)', 640, 1100, 220],
    ['一部があふれる', 1200, 360, 850],
    ['一部があふれる(幅も変わる)', 1200, 1100, 850],
    ['一部があふれ、端まで読んでいた', 1200, 360, 900],
  ])('全画面で%s場合も、元の大きさに戻すと元の位置に戻る', (_, contentHeight, clientWidth, top) => {
    const { scroller, scrollTo, resizeTo } = setup(contentHeight)
    scrollTo(top)
    for (let i = 0; i < 2; i++) {
      resizeTo({ clientWidth, clientHeight: 900 }, scrollFirst)
      expect(scroller.scrollTop).toBe(Math.max(contentHeight - 900, 0))
      resizeTo(INLINE, scrollFirst)
      expect(scroller.scrollTop).toBe(top)
    }
  })

  it('上限で止まった後に利用者がスクロールしたら、その位置を保つ', () => {
    const { scroller, scrollTo, resizeTo } = setup(1200)
    scrollTo(850)
    resizeTo({ clientWidth: 360, clientHeight: 900 }, scrollFirst)
    scrollTo(130)
    resizeTo(INLINE, scrollFirst)
    expect(scroller.scrollTop).toBe(130)
  })

  it('上へ動かしてから端まで戻したら、端の位置を保つ', () => {
    const { scroller, scrollTo, resizeTo } = setup(1200)
    scrollTo(850)
    resizeTo({ clientWidth: 360, clientHeight: 900 }, scrollFirst)
    scrollTo(130)
    scrollTo(300)
    resizeTo(INLINE, scrollFirst)
    expect(scroller.scrollTop).toBe(300)
  })

  it('先頭にいるときは先頭のままにする', () => {
    const { scroller, scrollTo, resizeTo } = setup(640)
    scrollTo(220)
    scrollTo(0)
    resizeTo({ clientWidth: 360, clientHeight: 350 }, scrollFirst)
    expect(scroller.scrollTop).toBe(0)
  })
})
