import { button, el } from './dom'
import type { ImageStore } from './image-store'
import type { TextKey } from './text'
import { uploadKeyOf } from './url'

export type ImageTemplate = { image: HTMLImageElement; linked: boolean }

type ImageOptions = {
  template?: ImageTemplate
  src: string
  alt: string
  origin: string
  /** 今開いているもの。自動で読む枚数をこの単位で数える */
  target: string
  /** ホストがツールを呼べないときは渡さない */
  store?: ImageStore
  text: (key: TextKey) => string
  link: (href: string, label: string) => HTMLElement
}

/**
 * 画面に入った画像の通知。root を指定しないので、iframe の中だけでなく会話の表示範囲で判定される。
 * 会話を開き直すと中のカードがすべて同時に起動するため、見えていないカードの画像は読まない
 */
const onVisible = new WeakMap<Element, () => void>()
let observer: IntersectionObserver | undefined

const observe = (element: Element, callback: () => void) => {
  observer ??= new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      if (isIntersecting) {
        observer?.unobserve(target)
        onVisible.get(target)?.()
      }
    }
  })
  onVisible.set(element, callback)
  observer.observe(element)
}

/** 代替の枠を出し、読めたら画像に差し替える。Devuntu の画像でないもの(CSP で読めない)は、枠とリンクにする */
export const createImage = ({ src, alt, origin, target, store, text, link, template }: ImageOptions): HTMLElement => {
  const label = alt || text('image')
  const key = uploadKeyOf(src, origin)
  const frame = el('span', { class: 'image' })
  if (!key || !store) {
    // 親リンクの中に別のリンクを作ると、画像を押しても親のリンク先に移動できない
    frame.append(template?.linked ? label : link(src, label))
    return frame
  }

  const showImage = (url: string) => {
    const image = el('img')
    // srcset や寸法は引き継がず、ビューアが設定した拡大操作と読み上げ用の属性だけを残す
    if (template) {
      for (const name of ['class', 'tabindex', 'role', 'aria-label']) {
        const value = template.image.getAttribute(name)
        if (value !== null) {
          image.setAttribute(name, value)
        }
      }
    }
    image.alt = alt
    image.src = url
    frame.replaceChildren(image)
    frame.classList.add('loaded')
  }

  // 描き直すたびに枠へ戻ると高さが変わるので、読み終えたものは最初から画像で出す
  const loaded = store.loaded(key)
  if (loaded) {
    showImage(loaded)
    return frame
  }

  const show = async (loading: Promise<string>) => {
    frame.replaceChildren(el('span', {}, `${label} ${text('loading')}`))
    try {
      showImage(await loading)
    } catch {
      showButton()
    }
  }

  const showButton = () =>
    frame.replaceChildren(
      button({ class: 'link' }, () => void show(store.load(key)), `${text('load_image')}: ${label}`),
    )

  showButton()
  observe(frame, () => {
    const loading = store.autoLoad(key, target)
    if (loading) {
      void show(loading)
    }
  })
  return frame
}
