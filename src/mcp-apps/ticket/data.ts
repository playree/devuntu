/** `get_ticket` と `search_tickets` の結果のうち画面が使う項目(DOM に依存しない) */

import type { GitProvider, TicketLinkKind } from '@/generated/prisma/enums'
import { isReservedBoardKey, parseTicketDisplayId, PRIVATE_BOARD_NAME } from '@/lib/ticket/ticket-id'
import { DEFAULT_TICKET_SEARCH_LIMIT } from '@/lib/ticket/ticket-search'
import type { TextKey } from '../common/text'

export type RelatedTicket = { displayId: string; title?: string; status?: string }

export type Criterion = {
  id: string
  text: string
  checked?: boolean
  /** エージェントの自己申告。null は未報告 */
  agentMet?: boolean | null
  agentEvidence?: string | null
}

export type ArtifactLink = {
  provider: GitProvider
  kind: TicketLinkKind
  repo: string
  ref: string
  url: string
  title?: string | null
  prState?: string | null
  ci?: string | null
}

export type TicketComment = {
  id: string
  authorName?: string
  content: string
  type?: string | null
  createdAt?: string
}

/**
 * 会話に保存された古い結果や、画面より新しい Devuntu の結果も届くので、表示 ID のほかは無いことがある。
 * 列挙値も知らない値が来うるので文字列で受ける
 */
export type Ticket = {
  displayId: string
  boardName?: string
  /** プライベートボードのときだけ項目がある */
  boardKind?: string
  title?: string
  content?: string | null
  status?: string
  priority?: string
  dueDate?: string | null
  completedAt?: string | null
  tags?: string[]
  assigneeName?: string
  /** 担当がエージェントのときだけ項目がある。null は未選択(エージェントは処理しない) */
  agentMode?: string | null
  /** 担当がエージェントのときだけ項目がある。null は処理待ち */
  agentState?: string | null
  /** 前の順番の兄弟を待っている */
  waitingForSiblings?: boolean
  updatedAt?: string
  shortUrl?: string
  canEdit?: boolean
  acceptanceCriteria?: Criterion[]
  parent?: RelatedTicket | null
  children?: RelatedTicket[]
  childProgress?: { done: number; total: number }
  related?: RelatedTicket[]
  links?: ArtifactLink[]
  comments?: TicketComment[]
  /** `search_tickets` の結果にだけある */
  commentCount?: number
}

export const isTicket = (json: unknown): json is Ticket => typeof (json as Ticket | null)?.displayId === 'string'

/** 旧形式の内部名はチームボードにも設定できるため、予約キーと合わせて判定する */
export const boardLabel = (
  { displayId, boardName, boardKind }: Pick<Ticket, 'displayId' | 'boardName' | 'boardKind'>,
  text: (key: TextKey) => string,
): string | undefined => {
  const legacyPrivate =
    boardKind === undefined &&
    boardName === PRIVATE_BOARD_NAME &&
    isReservedBoardKey(parseTicketDisplayId(displayId)?.key ?? '')
  return boardKind === 'private' || legacyPrivate ? text('private') : boardName
}

/** 検索の件数が上限に達したか。`limit` は `search_tickets` の引数 */
export const isLimitReached = (tickets: Ticket[], limit: unknown): boolean =>
  tickets.length >= (typeof limit === 'number' ? limit : DEFAULT_TICKET_SEARCH_LIMIT)

export const hasMultipleBoards = (tickets: Ticket[]): boolean =>
  new Set(tickets.map(({ displayId }) => parseTicketDisplayId(displayId)?.key)).size > 1

/** 担当の横に出すエージェントの処理状態。かんばんと同じく、任せていないチケットと完了したチケットには出さない */
export const agentStateOf = ({ agentMode, agentState, status, waitingForSiblings }: Ticket): string | undefined => {
  if (agentState === undefined || agentMode === null || status === 'done') {
    return undefined
  }
  const state = agentState ?? 'queued'
  return state === 'queued' && waitingForSiblings ? 'waiting' : state
}

const LATEST_COMMENTS = 5

/** 新しい順の、カードに出す分だけのコメント。結果には全件が古い順に入っている */
export const latestComments = (comments: TicketComment[]): TicketComment[] => comments.slice(-LATEST_COMMENTS).reverse()

/** 長くなりやすいので畳んで出すコメント */
export const isFoldedComment = ({ type }: TicketComment): boolean => type === 'plan' || type === 'report'
