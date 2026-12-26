/** チケットの画面(`get_ticket` / `search_tickets` の結果) */

import { startView } from '../common/view'
import { createCard } from './card'
import { isTicket, type Ticket } from './data'
import { createList } from './list'
import './style.css'

const isTicketOrList = (json: unknown): json is Ticket | Ticket[] =>
  Array.isArray(json) ? json.every(isTicket) : isTicket(json)

void startView<Ticket | Ticket[]>({
  title: (data, { text, call }) => {
    if (Array.isArray(data)) {
      return text('tickets_count').replace('{n}', String(data.length))
    }
    return text(!data && call?.name === 'search_tickets' ? 'tickets' : 'ticket')
  },
  accepts: isTicketOrList,
  isList: Array.isArray,
  toolOf: (args) => ('ticketId' in args ? 'get_ticket' : 'search_tickets'),
  // 一覧は 1 つの URL に対応しない
  urlOf: (data) => (Array.isArray(data) ? null : data.shortUrl),
  viewing: (data) => (Array.isArray(data) ? { kind: 'ticket_list' } : { kind: 'ticket', displayId: data.displayId }),
  render: (data, context) => (Array.isArray(data) ? createList(data, context) : createCard(data, context)),
})
