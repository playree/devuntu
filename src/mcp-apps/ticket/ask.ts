/** AI への依頼の、出すものと送信の状態の管理(DOM に依存しない) */

import type { TicketStatus } from '@/generated/prisma/enums'
import type { SendResult } from '../common/ai-message'
import type { Ticket } from './data'

const STATUSES: readonly TicketStatus[] = ['backlog', 'todo', 'doing', 'done']

/** 出す依頼。編集できないチケット(アーカイブ済みのボードなど)では、頼んでも必ず失敗するので出さない */
export const askOptionsOf = ({ status, canEdit }: Ticket): { canAskWork: boolean; statuses: TicketStatus[] } =>
  canEdit === false
    ? { canAskWork: false, statuses: [] }
    : { canAskWork: status !== 'done', statuses: STATUSES.filter((value) => value !== status) }

export type AskState = { kind: 'sending' | SendResult; message: string }

/** 同じ依頼を続けて押したとみなす間隔。確認を出さずにすぐ応答するホストでは、ダブルクリックの 2 回目が送信の後になる */
const REPEAT_MS = 1000

/**
 * 送信の状態。カードは描き直すたびに作り直すので、外に持つ。
 * 案内は取得した結果ごとに持ち、テーマの変更で描き直しても残し、再読み込みや移動で消す。
 * ほかのものを見ている間に終わった結果は、そのチケットに戻ったときに出す
 *
 * @param onChange 表示を合わせ、今の状態を利用者に見せられたかを返す
 */
export const createAsks = (onChange: (ticket: Ticket) => boolean) => {
  const unseen = new Map<string, AskState>()
  const shown = new WeakMap<Ticket, AskState>()
  let sending: { ticket: Ticket; state: AskState } | undefined
  let pressed: { message: string; at: number } | undefined

  const isSending = () => sending !== undefined

  return {
    isSending,

    /** カードを描くときに呼ぶ */
    show(ticket: Ticket): void {
      if (sending?.ticket.displayId === ticket.displayId) {
        sending.ticket = ticket
      }
      const result = unseen.get(ticket.displayId)
      if (result) {
        shown.set(ticket, result)
        unseen.delete(ticket.displayId)
      }
    },

    stateOf: (ticket: Ticket): AskState | undefined => (sending?.ticket === ticket ? sending.state : shown.get(ticket)),

    /** 送信中は、別のチケットからの依頼も含めて送らない */
    async send(ticket: Ticket, message: string, send: (message: string) => Promise<SendResult>): Promise<void> {
      const at = Date.now()
      const isRepeated = pressed?.message === message && at - pressed.at < REPEAT_MS
      // 押し続けている間も送らないよう、送らなかったときも覚える
      pressed = { message, at }
      if (isSending() || isRepeated) {
        return
      }
      sending = { ticket, state: { kind: 'sending', message } }
      onChange(ticket)
      const result = { kind: await send(message), message }
      const card = sending.ticket
      sending = undefined
      shown.set(card, result)
      if (!onChange(card)) {
        unseen.set(ticket.displayId, result)
      }
    },
  }
}
