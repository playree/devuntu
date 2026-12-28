/** MCP の結果に載せるボード名 */

import type { BoardKind } from '@/generated/prisma/enums'

type NamedBoard = { name: string; kind: BoardKind }

/**
 * プライベートボードの DB 上の名前は内部の固定値なので置き換える。
 * 結果のほかの文言と同じく英語に固定し、利用者の言語には合わせない(MCP Apps の画面は `kind` を見て画面の言語で出す)
 */
export const mcpBoardName = ({ name, kind }: NamedBoard): string => (kind === 'private' ? 'Private' : name)

/**
 * チケットの結果に載せるボードの名前。`Private` という名前のチームボードと見分けられるよう、
 * プライベートボードのときだけ種別を添える
 */
export const ticketBoardForMcp = (board: NamedBoard) => ({
  boardName: mcpBoardName(board),
  ...(board.kind === 'private' ? { boardKind: board.kind } : {}),
})
