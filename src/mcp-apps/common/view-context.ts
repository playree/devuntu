/** 画面ごとの `render` に渡す、ホストの情報と、リンク・画像などの部品 */

import { ProtocolError } from '@modelcontextprotocol/client'
import type { App, McpUiHostContext } from '@modelcontextprotocol/ext-apps'
import { sendResultOf, type SendResult } from './ai-message'
import { button, el } from './dom'
import { createImage, type ImageTemplate } from './image'
import type { ImageStore } from './image-store'
import type { ToolCall } from './session'
import { textOf, type Lang, type TextKey } from './text'
import { toHttpUrl, urlOfCall } from './url'

export type ViewContext = {
  lang: Lang
  timeZone?: string
  theme?: 'light' | 'dark'
  /** Devuntu のオリジン */
  origin: string
  text: (key: TextKey) => string
  /** 今出しているものを取った呼び出し */
  call?: ToolCall
  /** 画面の中で別のチケット・ページを開けるか */
  canCallTool: boolean
  open: (call: ToolCall) => void
  /** ホストに頼んでリンクを開き、開けたかを返す。頼めないホストでは undefined */
  openLink?: (url: string) => Promise<boolean>
  /** 利用者の発言としてチャットに渡す。渡せないホストでは undefined */
  sendMessage?: (message: string) => Promise<SendResult>
  /** ホストに頼んで開くリンク。頼めないホストや、開けなかったときは、文字の後に選んでコピーできる URL を出す */
  link: (href: string, label: string, className?: string) => HTMLElement
  /** `link` と同じだが、頼めないときは URL だけを出す(文字がリンク先を表さない「開く」など) */
  urlLink: (href: string, label: string, className?: string) => HTMLElement
  /** 別のチケット・ページを画面の中で開くボタン。ツールを呼べないホストでは、Devuntu を開く `link` にする */
  callLink: (call: ToolCall, label: string, title?: string) => HTMLElement
  /** 本文の画像。画面に入ったら `get_view_image` で読む */
  image: (src: string, alt: string, template?: ImageTemplate) => HTMLElement
}

type ViewContextOptions = Pick<McpUiHostContext, 'timeZone' | 'theme'> &
  Pick<ViewContext, 'lang' | 'origin' | 'call' | 'canCallTool' | 'open'> & {
    app: App
    images: ImageStore
    /** 今開いているもの。画像を自動で読む枚数をこの単位で数える */
    target: string
  }

export const createViewContext = ({
  app,
  lang,
  timeZone,
  theme,
  origin,
  call,
  canCallTool,
  open,
  images,
  target,
}: ViewContextOptions): ViewContext => {
  const capabilities = app.getHostCapabilities()
  const text = (key: TextKey) => textOf(lang, key)

  const openLink = capabilities?.openLinks
    ? // ホストは、開くのを断ったときも例外にせず isError で返すことがある
      (url: string) =>
        app.openLink({ url }).then(
          ({ isError }) => !isError,
          () => false,
        )
    : undefined

  const sendMessage = capabilities?.message?.text
    ? (message: string) =>
        sendResultOf(
          app.sendMessage({ role: 'user', content: [{ type: 'text', text: message }] }),
          (error) => error instanceof ProtocolError,
        )
    : undefined

  const linkOr =
    (plain: (url: string, label: string) => HTMLElement): ViewContext['link'] =>
    (href, label, className) => {
      const url = toHttpUrl(href, origin)
      if (!url) {
        return el('span', { class: className }, label)
      }
      if (!openLink) {
        return plain(url, label)
      }
      const open = async () => {
        if (!(await openLink(url))) {
          element.replaceWith(plain(url, label))
        }
      }
      const element = button({ class: className ?? 'link', title: url }, () => void open(), label)
      return element
    }
  const plainUrl = (url: string) => el('span', { class: 'url' }, url)
  const link = linkOr((url, label) => (label === url ? plainUrl(url) : el('span', {}, label, ' ', plainUrl(url))))

  return {
    lang,
    timeZone,
    theme,
    origin,
    text,
    call,
    canCallTool,
    open,
    openLink,
    sendMessage,
    link,
    urlLink: linkOr(plainUrl),
    callLink: (call, label, title) =>
      canCallTool ? button({ class: 'link', title }, () => open(call), label) : link(urlOfCall(origin, call), label),
    image: (src, alt, template) =>
      createImage({
        src,
        alt,
        template,
        origin,
        target,
        store: canCallTool ? images : undefined,
        text,
        link,
      }),
  }
}
