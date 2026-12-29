import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import { findBoardWikiSpaceIndex } from '@/lib/wiki/wiki-space'

/** ボードの Wiki スペースの索引。`canWrite` は利用者のロールで決まるので、読み取り専用の接続では打ち消す */
export const boardWikiIndexForMcp = async (
  auth: ResourceAuth,
  boardId: string,
): ReturnType<typeof findBoardWikiSpaceIndex> => {
  const index = await findBoardWikiSpaceIndex(auth.user, boardId)
  if (!auth.readOnly || !index.wikiSpaces) {
    return index
  }
  return { wikiSpaces: index.wikiSpaces.map((space) => ({ ...space, canWrite: false })) }
}
