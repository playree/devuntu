/**
 * 見えない要素を選択し、copy イベントで値を渡してコピーする。
 * textarea へフォーカスを移す方法だと、モーダルのフォーカス制御や吹き出しの開閉に影響し、
 * 戻したときにマウス操作でもフォーカス枠が残ることがあるので、フォーカスは動かさない
 */
const copyBySelection = (text: string) => {
  const selection = document.getSelection()
  if (!selection) {
    return false
  }
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection

  const source = document.createElement('span')
  // 選択できればよいので、値そのものは DOM に書かない
  source.textContent = '.'
  source.setAttribute('aria-hidden', 'true')
  source.style.cssText =
    'position:fixed;top:0;left:0;opacity:0;pointer-events:none;-webkit-user-select:text;user-select:text'

  let isHandled = false
  source.addEventListener('copy', (event) => {
    if (!event.clipboardData) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    event.clipboardData.setData('text/plain', text)
    isHandled = true
  })

  // モーダルを開いている間は外側が inert になり選択できないので、押したボタンの隣に置く
  const focused = document.activeElement === document.body ? null : document.activeElement
  if (focused && focused !== document.documentElement) {
    focused.after(source)
  } else {
    document.body.append(source)
  }

  try {
    selection.selectAllChildren(source)
    return document.execCommand('copy') && isHandled
  } catch {
    return false
  } finally {
    source.remove()
    if (anchorNode && focusNode) {
      selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset)
    } else {
      selection.removeAllRanges()
    }
    // エディタの中の選択範囲を戻すと、ブラウザがエディタへフォーカスを移す
    if (focused instanceof HTMLElement && document.activeElement !== focused) {
      focused.focus({ preventScroll: true })
    } else if (!focused && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
  }
}

/** クリップボードへコピーし、できたかを返す */
export const copyText = async (text: string) => {
  try {
    // 安全なコンテキスト(https / localhost)の外では navigator.clipboard 自体が無く、参照だけで例外になる
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return copyBySelection(text)
  }
}
