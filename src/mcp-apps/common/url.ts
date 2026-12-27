import { isValidUploadKey, toUploadKey, UPLOAD_URL_PREFIX } from '@/lib/storage/upload'
import { isTicketUuid, parseTicketDisplayId, ticketDisplayId, ticketShortPath } from '@/lib/ticket/ticket-id'
import { parseWikiPageRef, wikiPagePath } from '@/lib/wiki/wiki-rule'
import type { ToolCall } from './session'

/** 呼び出しの引数から、Devuntu で開く URL を作る。内部の ID など作れないものは Devuntu のトップにする */
export const urlOfCall = (origin: string, call: ToolCall | undefined): string => {
  const { ticketId, ref, boardId } = call?.arguments ?? {}
  const ticket = typeof ticketId === 'string' ? parseTicketDisplayId(ticketId) : null
  if (ticket) {
    return new URL(ticketShortPath(ticketDisplayId(ticket)), origin).toString()
  }
  if (call?.name === 'show_board') {
    // かんばんの URL はボードの ID だけを受け、キーでは開けない
    const path = typeof boardId === 'string' && isTicketUuid(boardId) ? `/boards/${boardId}` : '/boards'
    return new URL(path, origin).toString()
  }
  const page = typeof ref === 'string' ? parseWikiPageRef(ref) : null
  return new URL(page ? wikiPagePath(page) : '/', origin).toString()
}

/** 開いてよいリンク(`http:` / `https:`)だけを絶対 URL にする。相対 URL は `base` を基準にする */
export const toHttpUrl = (href: string, base: string): string | undefined => {
  try {
    const url = new URL(href, base)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

/** Devuntu のアップロード画像ならそのキー。外部の画像などは undefined */
export const uploadKeyOf = (src: string, origin: string): string | undefined => {
  const url = toHttpUrl(src, origin)
  if (!url) {
    return undefined
  }
  const { origin: srcOrigin, pathname } = new URL(url)
  const key = toUploadKey(pathname)
  return srcOrigin === origin && pathname === `${UPLOAD_URL_PREFIX}/${key}` && isValidUploadKey(key) ? key : undefined
}
