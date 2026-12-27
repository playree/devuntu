/** `show_board` の結果のうち画面が使う項目(DOM に依存しない) */

import type { TextKey } from '../common/text'
import { isTicket, type Ticket } from '../ticket/data'

export type Lane = {
  status: string
  /** 結果に入らなかった分も含む件数 */
  total?: number
  tickets: Ticket[]
}

/** 会話に保存された古い結果や、画面より新しい Devuntu の結果も届くので、キーとレーンのほかは無いことがある */
export type Board = {
  board: { key: string; name?: string; kind?: string; url?: string }
  lanes: Lane[]
}

const isLane = (json: unknown): json is Lane => {
  const lane = json as Partial<Lane> | null
  return typeof lane?.status === 'string' && Array.isArray(lane.tickets) && lane.tickets.every(isTicket)
}

export const isBoard = (json: unknown): json is Board => {
  const data = json as Partial<Board> | null
  return typeof data?.board?.key === 'string' && Array.isArray(data.lanes) && data.lanes.every(isLane)
}

/** ボード名とキー。プライベートボードは、結果の名前ではなく画面の言語の名前にする */
export const boardTitle = ({ key, name, kind }: Board['board'], text: (key: TextKey) => string): string => {
  const label = kind === 'private' ? text('private') : name
  return label ? `${label} (${key})` : key
}

export const laneTotal = ({ total, tickets }: Lane): number => total ?? tickets.length

/** 結果に入らなかったチケットの数 */
export const hiddenCount = (lane: Lane): number => Math.max(0, laneTotal(lane) - lane.tickets.length)

/** レーンのチケットには、ステータスが入っていない */
export const laneTickets = ({ status, tickets }: Lane): Ticket[] => tickets.map((ticket) => ({ ...ticket, status }))
