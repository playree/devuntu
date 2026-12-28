/** AI への依頼のボタンと、チャットに渡した後の案内 */

import { askTextOf, type Ask } from '../common/ai-message'
import { button, el } from '../common/dom'
import type { ViewContext } from '../common/view-context'
import { askOptionsOf, createAsks } from './ask'
import { chipOf } from './chip'
import type { Ticket } from './data'

/** 今のカードの表示を、送信の状態に合わせる。状態を利用者に見せられたかを返す */
let update: (target?: Ticket) => boolean = () => false
const asks = createAsks((ticket) => update(ticket))
/** ステータスの選択肢を開いているチケット */
let picking: Ticket | undefined

/** 発言を足せないホストや、頼めることが無いチケットでは出さない */
export const createAsk = (ticket: Ticket, context: ViewContext): HTMLElement | undefined => {
  const { text, sendMessage, canCallTool } = context
  const { canAskWork, statuses } = askOptionsOf(ticket)
  if (!sendMessage || !statuses.length) {
    return undefined
  }

  const send = (ask: Ask) => {
    const message = askTextOf(ticket.displayId, ask, text)
    if (message) {
      void asks.send(ticket, message, sendMessage)
    }
  }

  const work = canAskWork ? button({ class: 'action' }, () => send({ kind: 'work' }), text('ask_work')) : undefined
  const toggle = button(
    { class: 'action' },
    () => {
      picking = picking === ticket ? undefined : ticket
      update()
    },
    text('ask_status'),
  )
  const choices = statuses.map((status) =>
    button(
      { class: 'action' },
      () => {
        if (asks.isSending()) {
          return
        }
        picking = undefined
        send({ kind: 'status', status })
        update()
        toggle.focus()
      },
      chipOf('status', status, text).label,
    ),
  )
  const picker = el('div', { class: 'row', role: 'group', 'aria-label': text('ask_status_to') }, ...choices)
  picker.prepend(el('span', { class: 'muted' }, text('ask_status_to')))
  // 読み上げられるよう、案内が無いときも要素は置いておく
  const note = el('div', { class: 'ask-note', role: 'status' })

  const noteOf = (): (Node | string)[] => {
    const state = asks.stateOf(ticket)
    switch (state?.kind) {
      case undefined:
        return []
      case 'sending':
        return [text('ask_sending')]
      case 'sent':
        return [[text('ask_sent'), canCallTool && text('ask_sent_reload')].filter(Boolean).join(' ')]
      case 'refused':
      case 'unknown':
        return [
          text(state.kind === 'refused' ? 'ask_refused' : 'ask_unknown'),
          el('span', { class: 'url' }, state.message),
        ]
    }
  }

  asks.show(ticket)
  update = (target) => {
    // `disabled` にするとフォーカスが失われる。押しても `asks` が送らない
    for (const element of [work, ...choices]) {
      element?.setAttribute('aria-disabled', String(asks.isSending()))
    }
    toggle.ariaExpanded = String(picking === ticket)
    picker.hidden = picking !== ticket
    note.replaceChildren(...noteOf())
    return note.isConnected && ticket === target
  }
  update()

  return el('div', { class: 'ask' }, el('div', { class: 'row' }, work, toggle), picker, note)
}
