/**
 * Wiki の本文。通常ページも設計書ページも、Devuntu の設計書の表示と同じビューアで描く。
 *
 * 画面は状態が変わるたびに要素を作り直すが、ビューアは作り直すと図を描き直し、読んでいた位置も失うので、同じ文書の間は使い回して中身だけを変える
 */

import { createViewer, type Viewer } from 'markdown-design-doc-viewer-embed'
import 'markdown-design-doc-viewer-embed/viewer.css'
import { el } from '../common/dom'
import type { ImageTemplate } from '../common/image'
import { keepReadingPosition } from '../common/scroll-anchor'
import { toHttpUrl, urlOfCall } from '../common/url'
import type { ViewContext } from '../common/view-context'
import { placeholderOf, placeholderSrcOf, wikiLinkOf, type WikiPage } from './data'
import { toViewerMarkdown } from './markdown'

/** 図と見出しを横に並べる幅。Devuntu の画面(`design-doc-view.tsx`)と揃える */
const SPLIT_MIN_WIDTH = 900

const XLINK = 'http://www.w3.org/1999/xlink'

type Current = { page: WikiPage; context: ViewContext; pageUrl: string }

let current: Current
let shown: { box: HTMLElement; viewer: Viewer; lang: string; destroy: () => void } | undefined

type Frame = { element: HTMLElement; src: string; template: ImageTemplate }

/** 今の文書の画像の枠 */
let frames: Frame[] = []
/** 読んでいる位置。画像が代替の大きさに戻る間に、本文が短くなって位置が詰められるので覚えておく */
let scrollTop = 0

const documentIdOf = ({ ref, section }: WikiPage) => JSON.stringify([ref, section])

const scrollerOf = (box: HTMLElement) => box.querySelector('.seqnotes-viewer-scroller')

/** 図の中のリンク(SVG の `a`)も含む */
const anchorsOf = (box: HTMLElement) => [...box.querySelectorAll('a[href]')]

/** ホストにリンクを開いてもらえないときに、選んでコピーできる URL をリンクの後に出す */
const showUrl = (anchor: Element, url: string) => {
  const text = ` ${url}`
  // SVG の中には文字を足せないので、図の後に出す
  let last = anchor.closest('svg') ?? anchor
  while (last.nextElementSibling?.matches('span.url')) {
    last = last.nextElementSibling
    if (last.textContent === text) {
      return
    }
  }
  last.after(el('span', { class: 'url' }, text))
}

const openLink = async (box: HTMLElement, href: string) => {
  const { context, pageUrl } = current
  const link = wikiLinkOf(href, pageUrl)
  if (!link) {
    return
  }
  if (link.ref && context.canCallTool) {
    context.open({ name: 'get_wiki_page', arguments: { ref: link.ref } })
    return
  }
  // 応答を待つ間に別の文書へ移っていたら、そこにある同じ文字列のリンクは別の URL を指す
  if (context.openLink && !(await context.openLink(link.url)) && shown?.box === box) {
    anchorsOf(box)
      .filter((anchor) => anchor.getAttribute('href') === href)
      .forEach((anchor) => showUrl(anchor, link.url))
  }
}

const createFrame = (src: string, template: ImageTemplate): Frame => {
  const { context, pageUrl } = current
  const { image } = template
  const element = context.image(toHttpUrl(src, pageUrl) ?? src, image.alt, template)
  const width = Number(image.getAttribute('width'))
  // エディタで大きさを変えた画像は、幅を属性に持つ
  if (width > 0) {
    element.style.setProperty('--image-width', `${width}px`)
  }
  // リンクの中の画像で、読み込むボタンを押したときにリンクまで開かない
  element.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('button')) {
      event.preventDefault()
      event.stopPropagation()
    }
  })
  return { element, src, template }
}

/** 読めていない画像の枠を作り直す。読み込みに失敗した画像を、再読み込みで読み直せるようにする */
const renewFrames = () => {
  frames = frames.map((frame) => {
    if (frame.element.classList.contains('loaded')) {
      return frame
    }
    const next = createFrame(frame.src, frame.template)
    frame.element.replaceWith(next.element)
    return next
  })
}

/** 代替の画像を、画像の枠に差し替える */
const placeImages = (box: HTMLElement) => {
  const placeholders = [...box.querySelectorAll('img')].flatMap((image) => {
    const src = placeholderSrcOf(image.getAttribute('src') ?? '')
    return src === undefined ? [] : [{ image, src }]
  })
  if (!placeholders.length) {
    return
  }
  // 描き直しで外れた枠を使い回す。作り直すと、画像の大きさが決まるまで本文の高さが変わる
  const spares = frames.filter(({ element }) => !element.isConnected)
  frames = frames.filter(({ element }) => element.isConnected)
  for (const { image, src } of placeholders) {
    const linked = image.closest('a[href]') !== null
    const index = spares.findIndex(
      (frame) => frame.template.linked === linked && frame.template.image.isEqualNode(image),
    )
    const frame = index < 0 ? createFrame(src, { image, linked }) : spares.splice(index, 1)[0]
    frames.push(frame)
    image.replaceWith(frame.element)
  }
  scrollerOf(box)?.scrollTo({ top: scrollTop })
}

/** ビューアが描いたものに、画像の読み込みと、リンクを開けないホスト向けの URL を足す。何度呼んでもよい */
const complete = (box: HTMLElement) => {
  const { context, pageUrl } = current
  // ビューアは `xlink:href` のリンクを扱わず、押すとホストを通さずに画面ごと移動しうるので、`href` に直す
  for (const anchor of box.querySelectorAll('a:not([href])')) {
    const href = anchor.getAttributeNS(XLINK, 'href')
    if (href !== null) {
      anchor.setAttribute('href', href)
    }
  }
  placeImages(box)
  if (!context.openLink) {
    for (const anchor of anchorsOf(box)) {
      const href = anchor.getAttribute('href') as string
      const link = href.startsWith('#') ? undefined : wikiLinkOf(href, pageUrl)
      if (link && !(link.ref && context.canCallTool)) {
        showUrl(anchor, link.url)
      }
    }
  }
}

const optionsOf = ({ page, context }: Current) => ({
  markdown: page.type === 'design_doc' ? (page.content ?? '') : toViewerMarkdown(page.content ?? ''),
  theme: context.theme ?? ('auto' as const),
})

const create = (lang: ViewContext['lang']) => {
  const box = el('div', { class: 'document' })
  // テーマが変わったときなど、ビューアが自分で描き直すこともあり、終わりを知らせないので、要素の変化で足す
  const observer = new MutationObserver(() => {
    complete(box)
    rememberPosition?.()
  })
  observer.observe(box, { childList: true, subtree: true })
  const viewer = createViewer(box, {
    ...optionsOf(current),
    lang,
    toc: false,
    splitMinWidth: SPLIT_MIN_WIDTH,
    // 本文は他の利用者も書けるので、生 HTML が画面のほかの部分に効かないよう制限する
    restrictHtml: true,
    // 本文に書かれたパスを読みに行かせない
    readFile: async () => undefined,
    resolveResource: placeholderOf,
    onOpenLink: (href) => void openLink(box, href),
  })
  const scroller = scrollerOf(box)
  scroller?.addEventListener('scroll', () => {
    if (box.isConnected) {
      scrollTop = scroller.scrollTop
    }
  })
  // ビューアが幅に合わせて図の並びを変えた後に位置を戻すので、ビューアより後に見張り始める
  const rememberPosition = scroller ? keepReadingPosition(scroller) : undefined
  // 全画面で本文に残す高さ(`style.css`)を、短い本文では中身までにする
  const contentObserver = new ResizeObserver(([{ borderBoxSize }]) =>
    document.documentElement.style.setProperty('--content-height', `${Math.ceil(borderBoxSize[0].blockSize)}px`),
  )
  const content = box.querySelector('.seqnotes-viewer-root')
  if (content) {
    contentObserver.observe(content)
  }
  const destroy = () => {
    observer.disconnect()
    contentObserver.disconnect()
    viewer.destroy()
  }
  return { box, viewer, lang, destroy }
}

export const createWikiDocument = (page: WikiPage, context: ViewContext): HTMLElement => {
  // 節だけの表示も別の文書として扱い、先頭から出す
  const isSame = shown?.lang === context.lang && documentIdOf(current.page) === documentIdOf(page)
  current = {
    page,
    context,
    pageUrl: page.url ?? urlOfCall(context.origin, { name: 'get_wiki_page', arguments: { ref: page.ref } }),
  }
  if (!shown || !isSame) {
    // ビューアは新しい中身を描き終えるまで前の中身を残すので、使い回すと、前の文書のリンクが新しいページを基準に開く
    shown?.destroy()
    frames = []
    scrollTop = 0
    shown = create(context.lang)
    return shown.box
  }
  const { box, viewer } = shown
  renewFrames()
  // 画面を作り直すときに一度外れ、位置が先頭に戻る。ビューアが新しい中身で位置を決めるより前に戻す
  const scroller = scrollerOf(box)
  const { scrollTop: top = 0, scrollLeft: left = 0 } = scroller ?? {}
  queueMicrotask(() => scroller?.scrollTo(left, top))
  void viewer.update(optionsOf(current))
  return box
}
