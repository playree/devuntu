/**
 * 幅が変わっても、読んでいる所を保つ。
 *
 * 全画面との切り替えでは折り返しや図の並びが変わり、同じスクロール量では別の所が見えるので、先頭に見えている要素を基準に戻す
 */

/** 横に並べた図のように貼り付いたものや、列の間の仕切りのように中身の無いものは、本文の位置を表さない */
const isContent = (element: Element) =>
  (element.hasChildNodes() || element instanceof HTMLImageElement) && getComputedStyle(element).position !== 'sticky'

/** 自分でスクロールする要素。中の位置は、外側のスクロールとは別に動く */
const isScroller = (element: Element) =>
  element.scrollHeight > element.clientHeight && /auto|scroll/.test(getComputedStyle(element).overflowY)

/** 先頭から、`line` より下まで続く要素を探す。またがっている要素は中へ進む */
const findAt = (parent: Element, line: number): Element | undefined => {
  for (const child of parent.children) {
    const { top, bottom, height } = child.getBoundingClientRect()
    if (!height || bottom <= line + 1 || !isContent(child)) {
      continue
    }
    // 端数のずれで、ちょうど先頭にある要素の中へ進まないようにする
    return (top < line - 1 && !isScroller(child) && findAt(child, line)) || child
  }
  return undefined
}

/** 幅が広がって図が横に貼り付くと、図の中の要素は位置を表さなくなるので、図と本文をまとめた要素にする */
const outOfSticky = (element: Element, scroller: Element): Element => {
  let result = element
  for (let node = element; node !== scroller && node.parentElement; node = node.parentElement) {
    if (getComputedStyle(node).position === 'sticky') {
      result = node.parentElement
    }
  }
  return result
}

/**
 * @param headerHeight 上に貼り付いた帯の高さ。その下を先頭とみなす
 * @returns 今の位置を覚え直す関数。中の要素を作り直した後に呼ぶ
 */
export const keepReadingPosition = (scroller: Element, headerHeight = () => 0): (() => void) => {
  let anchor: { element: Element; offset: number; ratio: number } | undefined
  let width = scroller.clientWidth
  let height = scroller.clientHeight

  const lineOf = () => scroller.getBoundingClientRect().top + headerHeight()

  const remember = () => {
    // 幅が変わって本文が短くなると、位置を戻す前にブラウザがスクロール量を詰めることがある。そこを読んでいた所にしない
    if (scroller.clientWidth !== width) {
      return
    }
    // 全体が収まったときの scrollTop = 0 はブラウザによる補正。元の要素が残っていれば戻り先を保つ
    if (scroller.scrollHeight <= scroller.clientHeight && anchor?.element.isConnected) {
      return
    }
    const line = lineOf()
    // 先頭にいるときは、先頭のままにする
    const element = scroller.scrollTop > 0 ? findAt(scroller, line) : undefined
    if (!element) {
      anchor = undefined
      return
    }
    const { top, height } = element.getBoundingClientRect()
    // 長い段落の途中なら、折り返しで高さが変わっても同じ割合の所に戻す
    anchor = { element, offset: Math.max(top - line, 0), ratio: Math.max(line - top, 0) / height }
  }

  scroller.addEventListener('scroll', remember, { passive: true })
  new ResizeObserver(() => {
    const { clientWidth, clientHeight } = scroller
    // 外されている間は 0 になる
    if (!clientWidth || !clientHeight || (clientWidth === width && clientHeight === height)) {
      return
    }
    width = clientWidth
    height = clientHeight
    if (scroller.scrollHeight > clientHeight && anchor?.element.isConnected) {
      const element = outOfSticky(anchor.element, scroller)
      const { top, height } = element.getBoundingClientRect()
      const inside = element === anchor.element ? height * anchor.ratio - anchor.offset : 0
      scroller.scrollTop += top + inside - lineOf()
    }
  }).observe(scroller)

  return remember
}
