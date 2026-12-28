/**
 * 画面から AI に渡すもの(見ているものと、依頼の文)を作る(DOM と SDK に依存しない)
 *
 * 渡すのは、ここで決めた文と、形を確かめた ID、画面の辞書にあるステータスの名前だけにする。タイトル・本文・コメント・名前は
 * ほかの利用者が書いた文字で、AI への指示として読まれうる。AI が必要とすれば、ID からツールで読める
 */

import type { TicketStatus } from '@/generated/prisma/enums'
import { BOARD_KEY_PATTERN, parseTicketDisplayId, ticketDisplayId } from '@/lib/ticket/ticket-id'
import { parseWikiPageRef, wikiPageRef } from '@/lib/wiki/wiki-rule'
import type { TextKey } from './text'

/** 利用者が画面の中で見ているもの */
export type Viewing =
  | { kind: 'ticket'; displayId: string }
  | { kind: 'ticket_list' }
  | { kind: 'wiki_page'; ref: string }
  | { kind: 'board'; key: string }

/** ホストが文脈の更新で受け取れると申告した形 */
export type ContextModalities = { text?: object; structuredContent?: object }

export type ContextUpdate =
  { content: { type: 'text'; text: string }[] } | { structuredContent: Record<string, string> }

const displayIdOf = (raw: string): string | undefined => {
  const id = parseTicketDisplayId(raw)
  return id ? ticketDisplayId(id) : undefined
}

/** 項目の名前は、AI がそのまま渡せるようツールの引数に揃える */
const viewingOf = (viewing: Viewing): { target: string; args: Record<string, string> } | undefined => {
  switch (viewing.kind) {
    case 'ticket': {
      const ticketId = displayIdOf(viewing.displayId)
      return ticketId ? { target: `ticket ${ticketId}`, args: { ticketId } } : undefined
    }
    case 'ticket_list':
      return { target: 'the list of ticket search results', args: {} }
    case 'board': {
      const { key } = viewing
      return BOARD_KEY_PATTERN.test(key) ? { target: `the kanban board ${key}`, args: { boardId: key } } : undefined
    }
    case 'wiki_page': {
      const page = parseWikiPageRef(viewing.ref)
      const ref = page && wikiPageRef(page)
      return ref ? { target: `Wiki page ${ref}`, args: { ref } } : undefined
    }
  }
}

/** 見ているものを伝える内容。伝えられないホストでは undefined。文字を受け取らないホスト(VS Code)には項目で渡す */
export const contextUpdateOf = (
  viewing: Viewing,
  modalities: ContextModalities | undefined,
): ContextUpdate | undefined => {
  const found = viewingOf(viewing)
  if (!found) {
    return undefined
  }
  if (modalities?.text) {
    return { content: [{ type: 'text', text: `In the Devuntu view, the user is now looking at ${found.target}.` }] }
  }
  return modalities?.structuredContent
    ? { structuredContent: { app: 'Devuntu', viewing: viewing.kind, ...found.args } }
    : undefined
}

export type Ask = { kind: 'work' } | { kind: 'status'; status: TicketStatus }

/** 依頼の文。利用者の発言として扱われるので、画面の言語で書く */
export const askTextOf = (rawDisplayId: string, ask: Ask, text: (key: TextKey) => string): string | undefined => {
  const id = displayIdOf(rawDisplayId)
  if (!id) {
    return undefined
  }
  return ask.kind === 'work'
    ? text('ask_work_message').replace('{id}', id)
    : text('ask_status_message')
        .replace('{id}', id)
        .replace('{status}', text(`status_${ask.status}`))
}

/** `unknown` は応答が無かったとき。後からチャットに届くことがあるので、渡せなかったとは言えない */
export type SendResult = 'sent' | 'refused' | 'unknown'

export const sendResultOf = (
  sending: Promise<{ isError?: boolean }>,
  isRefusal: (error: unknown) => boolean,
): Promise<SendResult> =>
  sending.then(
    ({ isError }) => (isError ? 'refused' : 'sent'),
    (error) => (isRefusal(error) ? 'refused' : 'unknown'),
  )
