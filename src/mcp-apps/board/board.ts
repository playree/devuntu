/** かんばん(`show_board` の結果) */

import { button, el } from '../common/dom'
import { urlOfCall } from '../common/url'
import type { ViewContext } from '../common/view-context'
import { chip } from '../ticket/chip'
import { agentStateOf, type Ticket } from '../ticket/data'
import { dateField } from '../ticket/fields'
import { boardTitle, hiddenCount, laneTickets, laneTotal, type Board, type Lane } from './data'

/** 狭い幅で開いているレーン。再読み込みやカードとの行き来で描き直しても保つ */
const opened = new Set(['doing'])

export const createBoard = ({ board, lanes }: Board, context: ViewContext): HTMLElement => {
  const { text, origin, call } = context
  const boardUrl = board.url ?? urlOfCall(origin, call)

  const card = (ticket: Ticket) => {
    const { displayId, title, priority, assigneeName, completedAt, dueDate } = ticket
    return el(
      'li',
      {},
      el('div', { class: 'muted' }, displayId),
      context.callLink({ name: 'get_ticket', arguments: { ticketId: displayId } }, title || displayId, title),
      el(
        'div',
        { class: 'row' },
        chip('priority', priority, text),
        assigneeName !== undefined && el('span', {}, assigneeName || '-'),
        chip('agentState', agentStateOf(ticket), text),
        // 幅が狭いので、期日の無いカードには欄を出さない
        (completedAt || dueDate) && dateField(ticket, context),
      ),
    )
  }

  const laneSection = (lane: Lane) => {
    const { status } = lane
    const tickets = laneTickets(lane)
    const hidden = hiddenCount(lane)
    const more =
      hidden > 0 &&
      el('div', { class: 'more' }, context.link(boardUrl, text('more_cards').replace('{n}', String(hidden))))
    // 完了は末尾の側が入っているので、残りがあるのは前
    const isMoreFirst = status === 'done'
    const head = () => [chip('status', status, text), el('span', { class: 'muted' }, String(laneTotal(lane)))]

    // 開閉できるのは狭い幅だけ。幅は後から変わるので両方を作り、どちらを出すかは CSS で決める
    const toggle = button(
      { class: 'lane-toggle' },
      () => {
        if (!opened.delete(status)) {
          opened.add(status)
        }
        update()
      },
      ...head(),
    )
    const section = el(
      'section',
      { class: `lane lane-${status}` },
      el('h2', {}, el('span', { class: 'lane-label' }, ...head()), toggle),
      el(
        'div',
        { class: 'lane-body' },
        isMoreFirst && more,
        tickets.length ? el('ul', { class: 'rows cards' }, ...tickets.map(card)) : '-',
        !isMoreFirst && more,
      ),
    )
    const update = () => {
      const isOpen = opened.has(status)
      section.classList.toggle('open', isOpen)
      toggle.ariaExpanded = String(isOpen)
    }
    update()
    return section
  }

  return el(
    'div',
    {},
    el('h1', { class: 'title' }, boardTitle(board, text)),
    el('div', { class: 'lanes' }, ...lanes.map(laneSection)),
  )
}
