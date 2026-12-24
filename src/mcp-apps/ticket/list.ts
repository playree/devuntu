/** チケットの一覧(`search_tickets` の結果) */

import { button, el } from '../common/dom'
import { formatDateTime } from '../common/format'
import { urlOfCall } from '../common/url'
import type { ViewContext } from '../common/view'
import { chip } from './chip'
import { boardLabel, hasMultipleBoards, isLimitReached, type Ticket } from './data'

export const createList = (tickets: Ticket[], context: ViewContext): HTMLElement => {
  const { text, timeZone, origin, call } = context
  if (!tickets.length) {
    return el('div', { class: 'message', role: 'status' }, text('no_tickets'))
  }
  const isBoardShown = hasMultipleBoards(tickets)

  const row = ({ displayId, title, boardName, status, priority, assigneeName, commentCount, updatedAt }: Ticket) => {
    const next = { name: 'get_ticket', arguments: { ticketId: displayId } }
    const label = [displayId, title].filter(Boolean).join(' ')
    return el(
      'li',
      {},
      context.canCallTool
        ? button({ class: 'link', title }, () => context.open(next), label)
        : context.link(urlOfCall(origin, next), label),
      el(
        'div',
        { class: 'row' },
        chip('status', status, text),
        chip('priority', priority, text),
        assigneeName !== undefined && el('span', {}, assigneeName || '-'),
        commentCount !== undefined &&
          el('span', { role: 'img', 'aria-label': `${text('comment')} ${commentCount}` }, `💬 ${commentCount}`),
        updatedAt !== undefined && el('span', { class: 'muted' }, formatDateTime(updatedAt, timeZone)),
        isBoardShown && el('span', { class: 'muted' }, boardLabel(boardName, text)),
      ),
    )
  }

  return el(
    'div',
    {},
    el('ul', { class: 'rows tickets' }, ...tickets.map(row)),
    isLimitReached(tickets, call?.arguments.limit) && el('div', { class: 'more muted' }, text('more_tickets')),
  )
}
