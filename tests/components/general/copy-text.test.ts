import { copyText } from '@/components/general/copy-text'
import { afterEach, describe, expect, it, vi } from 'vitest'

type CopyListener = (event: unknown) => void

/** 代替経路が使う DOM の差し替え。execCommand は既定で、選択中の要素へ copy イベントを送る */
const stubDocument = ({
  execCommand,
  hasActiveElement = true,
  hasSelection = false,
}: {
  execCommand?: () => boolean
  hasActiveElement?: boolean
  hasSelection?: boolean
} = {}) => {
  let listener: CopyListener | undefined
  let selected: unknown
  const setData = vi.fn()
  const source = {
    textContent: '',
    style: { cssText: '' },
    setAttribute: vi.fn(),
    addEventListener: (_type: string, added: CopyListener) => {
      listener = added
    },
    remove: vi.fn(),
  }
  class FakeElement {
    after = vi.fn()
    focus = vi.fn()
    blur = vi.fn()
  }
  vi.stubGlobal('HTMLElement', FakeElement)
  const anchorNode = {}
  const selection = {
    anchorNode: hasSelection ? anchorNode : null,
    anchorOffset: hasSelection ? 3 : 0,
    focusNode: hasSelection ? anchorNode : null,
    focusOffset: hasSelection ? 1 : 0,
    selectAllChildren: (node: unknown) => {
      selected = node
    },
    // エディタの中の選択範囲を戻したときと同じく、フォーカスを移す
    setBaseAndExtent: vi.fn(() => {
      fakeDocument.activeElement = editor
    }),
    removeAllRanges: vi.fn(),
  }
  const body = { append: vi.fn() }
  const button = new FakeElement()
  const editor = new FakeElement()
  const exec = vi.fn(
    execCommand ??
      (() => {
        if (selected === source) {
          listener?.({ preventDefault: vi.fn(), stopPropagation: vi.fn(), clipboardData: { setData } })
        }
        return true
      }),
  )
  const fakeDocument: Record<string, unknown> = {
    body,
    documentElement: {},
    activeElement: hasActiveElement ? button : body,
    createElement: () => source,
    getSelection: () => selection,
    execCommand: exec,
  }
  vi.stubGlobal('document', fakeDocument)
  return { anchorNode, body, button, editor, exec, selection, setData, source }
}

describe('copyText', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('navigator.clipboard が使えれば、それだけでコピーする', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const { exec } = stubDocument()

    await expect(copyText('値')).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledWith('値')
    expect(exec).not.toHaveBeenCalled()
  })

  it('navigator.clipboard が無ければ、押したボタンの隣の要素を選択して同期的にコピーする', async () => {
    vi.stubGlobal('navigator', {})
    const { button, exec, selection, setData, source } = stubDocument()

    const result = copyText('1行目\n\t2行目')
    // ユーザー操作の処理中でないと拒むブラウザがあるので、await を挟まない
    expect(exec).toHaveBeenCalledWith('copy')
    await expect(result).resolves.toBe(true)
    expect(setData).toHaveBeenCalledWith('text/plain', '1行目\n\t2行目')
    expect(button.after).toHaveBeenCalledWith(source)
    expect(source.remove).toHaveBeenCalled()
    expect(selection.removeAllRanges).toHaveBeenCalled()
  })

  it('writeText が拒まれたときも代替の方法でコピーする', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } })
    const { setData } = stubDocument()

    await expect(copyText('値')).resolves.toBe(true)
    expect(setData).toHaveBeenCalledWith('text/plain', '値')
  })

  it('フォーカスのある要素が無ければ body に置く', async () => {
    vi.stubGlobal('navigator', {})
    const { body, source } = stubDocument({ hasActiveElement: false })

    await expect(copyText('値')).resolves.toBe(true)
    expect(body.append).toHaveBeenCalledWith(source)
  })

  it('元の選択範囲を向きも含めて戻し、フォーカスは押したボタンに残す', async () => {
    vi.stubGlobal('navigator', {})
    const { anchorNode, button, selection } = stubDocument({ hasSelection: true })

    await copyText('値')
    expect(selection.setBaseAndExtent).toHaveBeenCalledWith(anchorNode, 3, anchorNode, 1)
    expect(button.focus).toHaveBeenCalled()
  })

  it('フォーカスのある要素が無かったときは、選択範囲を戻してもエディタにフォーカスを残さない', async () => {
    vi.stubGlobal('navigator', {})
    const { editor } = stubDocument({ hasActiveElement: false, hasSelection: true })

    await copyText('値')
    expect(editor.blur).toHaveBeenCalled()
  })

  it.each([
    ['execCommand が拒まれた', () => false],
    ['copy イベントが発火しなかった', () => true],
    [
      'execCommand が例外を投げた',
      () => {
        throw new Error('unsupported')
      },
    ],
  ])('%s ときは false を返し、要素を残さない', async (_name, execCommand) => {
    vi.stubGlobal('navigator', {})
    const { source } = stubDocument({ execCommand })

    await expect(copyText('値')).resolves.toBe(false)
    expect(source.remove).toHaveBeenCalled()
  })
})
