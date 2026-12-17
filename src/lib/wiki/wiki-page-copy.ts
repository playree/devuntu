/**
 * Wiki ページのコピー(サーバー専用)
 *
 * 同じスペースの中で、元ページの保存済みの最新の本文・種類・タグを引き継いだ新しいページを作る。
 * 置き場所は元ページと同じ親の下の直後(アナウンス用スペースはスペース直下)。配下のページはコピーしない。
 * 本文中の添付は複製せず参照を共有する(添付はスペースに属し、参照の判定は全ページの本文を走査する)。
 * 作成者・版・アナウンスの通知履歴は引き継がず、新しいページは created の版から始まる。
 */

import type { Actor } from '../board/board-access'
import { errInvalidOperation } from '../error'
import { logger } from '../logger'
import { prisma } from '../prisma'
import { assertWikiSpaceAccess } from './wiki-access'
import { lockWikiSpace } from './wiki-lock'
import { createWikiPageInTx } from './wiki-page'
import {
  assertTitle,
  errTreeChanged,
  findPageSpace,
  SNAPSHOT_SELECT,
  snapshotOf,
  type WikiPageWriteResult,
  type WriteOpts,
} from './wiki-page-write'
import { isFlatWikiSpace, WIKI_PAGE_ALIVE, type WikiWriter } from './wiki-rule'

export const copyWikiPage = async (
  actor: Actor,
  writer: WikiWriter,
  sourceId: string,
  input: { title: string; expectedParentId: string | null },
  opts: WriteOpts = {},
): Promise<WikiPageWriteResult> => {
  assertTitle(input.title.trim())
  const spaceId = await findPageSpace(sourceId)

  const page = await prisma.$transaction(async (tx) => {
    // 本文の更新はスペース行を共有ロックで取るので、排他ロックの間に読めば保存済みの最新の内容になる
    await lockWikiSpace(tx, spaceId)
    const access = await assertWikiSpaceAccess(actor, spaceId, 'write', tx)
    const row = await tx.wikiPage.findUnique({
      where: { id: sourceId, ...WIKI_PAGE_ALIVE },
      select: SNAPSHOT_SELECT,
    })
    if (!row) {
      throw errInvalidOperation()
    }
    const source = snapshotOf(row)
    if (source.parentId !== input.expectedParentId) {
      throw errTreeChanged()
    }
    return createWikiPageInTx(
      tx,
      actor,
      writer,
      access,
      {
        title: input.title,
        content: source.content,
        type: source.type,
        parentId: source.parentId,
        afterId: isFlatWikiSpace(access.type) ? undefined : sourceId,
        tagIds: source.tags.map(({ id }) => id),
      },
      { ticketId: opts.ticketId, message: null },
    )
  })

  logger.info({ userId: actor.id, spaceId, id: page.id, sourceId, via: writer.via }, 'wiki page copied')
  return page
}
