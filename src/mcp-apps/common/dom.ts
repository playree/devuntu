type Child = Node | string | null | undefined | false

/**
 * 要素を作る。文字列はテキストとして入れるので、本文に紛れた HTML やスクリプトは動かない。
 * HTML の文字列から要素を作る方法(`innerHTML` など)は使わない
 */
export const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { class?: string; title?: string; role?: string; 'aria-label'?: string } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (value !== undefined) {
      element.setAttribute(name, value)
    }
  }
  element.append(...children.filter((child): child is Node | string => child instanceof Node || Boolean(child)))
  return element
}

export const button = (
  props: { class?: string; title?: string; 'aria-label'?: string },
  onClick: () => void,
  ...children: Child[]
): HTMLButtonElement => {
  const element = el('button', props, ...children)
  element.type = 'button'
  element.addEventListener('click', onClick)
  return element
}
