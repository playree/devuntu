/**
 * Wiki の本文。通常ページも設計書ページも、Devuntu の設計書の表示と同じビューアで描く。
 *
 * 画面は状態が変わるたびに要素を作り直すが、ビューアは作り直すと図を描き直し、読んでいた位置も失うので、使い回して中身だけを変える
 */

import { createViewer, type Viewer } from 'markdown-design-doc-viewer-embed'
import 'markdown-design-doc-viewer-embed/viewer.css'
import { el } from '../common/dom'
import { toHttpUrl, urlOfCall } from '../common/url'
import type { ViewContext } from '../common/view'
import { placeholderOf, placeholderSrcOf, wikiLinkOf, type WikiPage } from './data'

/** 図と見出しを横に並べる幅。Devuntu の画面(`design-doc-view.tsx`)と揃える */
const SPLIT_MIN_WIDTH = 900

type Current = { page: WikiPage; context: ViewContext; pageUrl: string }

let current: Current
let shown: { box: HTMLElement; viewer: Viewer; lang: string } | undefined

const anchorsOf = (box: HTMLElement) => [...box.querySelectorAll<HTMLAnchorElement>('a[href]')]

/** ホストにリンクを開いてもらえないときに、選んでコピーできる URL をリンクの後に出す */
const showUrl = (anchor: HTMLAnchorElement, url: string) => {
  if (!anchor.nextElementSibling?.classList.contains('url')) {
    anchor.after(el('span', { class: 'url' }, ` ${url}`))
  }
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
  if (context.openLink && !(await context.openLink(link.url))) {
    anchorsOf(box)
      .filter((anchor) => anchor.getAttribute('href') === href)
      .forEach((anchor) => showUrl(anchor, link.url))
  }
}

/** ビューアが描いたものに、画像の読み込みと、リンクを開けないホスト向けの URL を足す。何度呼んでもよい */
const complete = (box: HTMLElement) => {
  const { context, pageUrl } = current
  for (const image of box.querySelectorAll('img')) {
    const src = placeholderSrcOf(image.getAttribute('src') ?? '')
    if (src === undefined) {
      continue
    }
    const frame = context.image(toHttpUrl(src, pageUrl) ?? src, image.alt)
    // エディタで大きさを変えた画像は、幅を属性に持つ
    const width = Number(image.getAttribute('width'))
    if (width > 0) {
      frame.style.setProperty('--image-width', `${width}px`)
    }
    // リンクの中の画像で、読み込むボタンを押したときにリンクまで開かない
    frame.addEventListener('click', (event) => {
      if (event.target instanceof Element && event.target.closest('button')) {
        event.preventDefault()
        event.stopPropagation()
      }
    })
    image.replaceWith(frame)
  }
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

const optionsOf = ({ page: { ref, section, content }, context }: Current) => ({
  markdown: content ?? '',
  // 節だけの表示と行き来したときは、別の文書として先頭から出す
  documentId: JSON.stringify([ref, section]),
  theme: context.theme ?? ('auto' as const),
})

const create = (lang: ViewContext['lang']) => {
  const box = el('div', { class: 'document' })
  // テーマが変わったときなど、ビューアが自分で描き直すこともあり、終わりを知らせないので、要素の変化で足す
  new MutationObserver(() => complete(box)).observe(box, { childList: true, subtree: true })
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
  return { box, viewer, lang }
}

export const createWikiDocument = (page: WikiPage, context: ViewContext): HTMLElement => {
  current = {
    page,
    context,
    pageUrl: page.url ?? urlOfCall(context.origin, { name: 'get_wiki_page', arguments: { ref: page.ref } }),
  }
  if (shown?.lang !== context.lang) {
    shown?.viewer.destroy()
    shown = create(context.lang)
    return shown.box
  }
  const { box, viewer } = shown
  // 画面を作り直すときに一度外れ、位置が先頭に戻る。ビューアが新しい中身で位置を決めるより前に戻す
  const scroller = box.querySelector('.seqnotes-viewer-scroller')
  const { scrollTop = 0, scrollLeft = 0 } = scroller ?? {}
  queueMicrotask(() => scroller?.scrollTo(scrollLeft, scrollTop))
  void viewer.update(optionsOf(current))
  return box
}
