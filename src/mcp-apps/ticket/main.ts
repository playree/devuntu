/** チケットの画面(`get_ticket` / `search_tickets` の結果) */

import { el } from '../common/dom'
import { startView } from '../common/view'
import { createCard } from './card'
import { isTicket, type Ticket } from './data'
import './style.css'

const isTicketOrList = (json: unknown): json is Ticket | Ticket[] =>
  Array.isArray(json) ? json.every(isTicket) : isTicket(json)

const createRow = ({ displayId, title }: Ticket) =>
  el('section', {}, el('div', { class: 'muted' }, displayId), el('h1', {}, title))

void startView<Ticket | Ticket[]>({
  title: (data, call) => ((data ? Array.isArray(data) : call?.name === 'search_tickets') ? 'tickets' : 'ticket'),
  accepts: isTicketOrList,
  toolOf: (args) => ('ticketId' in args ? 'get_ticket' : 'search_tickets'),
  urlOf: (data) => (Array.isArray(data) ? undefined : data.shortUrl),
  render: (data, context) => (Array.isArray(data) ? el('div', {}, ...data.map(createRow)) : createCard(data, context)),
})
