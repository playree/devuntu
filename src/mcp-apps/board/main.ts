/** かんばんの画面(`show_board` の結果と、そこから開いた `get_ticket` の結果) */

import { startView } from '../common/view'
import { createCard } from '../ticket/card'
import { isTicket, type Ticket } from '../ticket/data'
import '../ticket/style.css'
import { createBoard } from './board'
import { isBoard, type Board } from './data'
import './style.css'

void startView<Board | Ticket>({
  title: (data, { text }) => text(data && !isBoard(data) ? 'ticket' : 'kanban'),
  accepts: (json) => isBoard(json) || isTicket(json),
  isList: isBoard,
  backLabel: 'back_to_board',
  // チケットを開くのは画面の中だけで、AI がこの画面を出すのは `show_board` だけ
  toolOf: () => 'show_board',
  urlOf: (data) => (isBoard(data) ? data.board.url : data.shortUrl),
  viewing: (data) =>
    isBoard(data) ? { kind: 'board', key: data.board.key } : { kind: 'ticket', displayId: data.displayId },
  render: (data, context) => (isBoard(data) ? createBoard(data, context) : createCard(data, context)),
})
