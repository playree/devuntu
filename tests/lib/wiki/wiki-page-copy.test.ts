/**
 * Wiki ページのコピー(wiki-page-copy.ts)
 *
 * 引き継ぐ内容・置き場所・権限と、元ページを変えないことを、prisma を差し替えて確かめる。
 */

import { INVALID_OPERATION, VALIDATION_ERROR } from '@/lib/error'
import { prisma } from '@/lib/prisma'
import { assertWikiSpaceAccess } from '@/lib/wiki/wiki-access'
import { copyWikiPage } from '@/lib/wiki/wiki-page-copy'
import { writeWikiPageRevision } from '@/lib/wiki/wiki-revision'
import { WIKI_TREE_CHANGED, type WikiWriter } from '@/lib/wiki/wiki-rule'
import { assertWikiTagIdsInSpace, syncWikiPageTags } from '@/lib/wiki/wiki-tag'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () =>
  (await import('../../helpers/prisma')).mockPrisma({
    wikiPage: ['findUnique', 'findMany', 'create', 'update'],
  }),
)
vi.mock('@/lib/wiki/wiki-access', () => ({ assertWikiSpaceAccess: vi.fn() }))
vi.mock('@/lib/wiki/wiki-revision', () => ({ writeWikiPageRevision: vi.fn() }))
vi.mock('@/lib/wiki/wiki-tag', () => ({ assertWikiTagIdsInSpace: vi.fn(), syncWikiPageTags: vi.fn() }))

const TAGS = [
  { id: 'tag-a', name: '設計' },
  { id: 'tag-b', name: '運用' },
]

const actor = { id: 'u1' }
const WEB: WikiWriter = { via: 'web' }
const SPACE_ID = 's1'

/**
 * a ─ b
 *   ├ c
 *   └ d
 * e
 */
const TREE = [
  { id: 'a', parentId: null, order: 0 },
  { id: 'e', parentId: null, order: 1 },
  { id: 'b', parentId: 'a', order: 0 },
  { id: 'c', parentId: 'a', order: 1 },
  { id: 'd', parentId: 'a', order: 2 },
]

const SOURCE = {
  parentId: 'a',
  order: 0,
  title: '議事録 12/1',
  content: '# 議事録\n\n![図](/api/upload/img-1)',
  type: 'design_doc',
  tags: TAGS.map((tag) => ({ tag })),
}

const errorTypeOf = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (e) {
    return (e as { errorType?: string }).errorType
  }
  throw new Error('not rejected')
}

/** 兄弟の並びの振り直し($executeRaw の VALUES)を [id, order] の列で取り出す */
const orderUpdates = () =>
  vi.mocked(prisma.$executeRaw).mock.calls.flatMap(([, ...values]) =>
    values.flatMap((value) => {
      const flat = (value as { values?: unknown[] }).values ?? []
      return Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2], flat[i * 2 + 1]])
    }),
  )

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(assertWikiSpaceAccess).mockResolvedValue({ spaceId: SPACE_ID, key: 'DOCS', type: 'mixed' } as never)
  // findPageSpace は spaceId だけを、トランザクションの中では元ページの内容を読む
  vi.mocked(prisma.wikiPage.findUnique).mockImplementation((async ({ select }: { select: { spaceId?: true } }) =>
    select.spaceId ? { spaceId: SPACE_ID } : SOURCE) as never)
  vi.mocked(prisma.wikiPage.findMany).mockResolvedValue(TREE as never)
  vi.mocked(prisma.wikiPage.create).mockResolvedValue({ id: 'new', number: 11, updatedAt: new Date() } as never)
  vi.mocked(prisma.$queryRaw).mockResolvedValue([{ pageSeq: 11 }] as never)
  vi.mocked(assertWikiTagIdsInSpace).mockImplementation(async (_tx, _spaceId, ids) =>
    TAGS.filter(({ id }) => ids.includes(id)),
  )
})

describe('copyWikiPage', () => {
  it('元ページの本文・種類・タグを引き継ぎ、同じ親の下の直後に作る', async () => {
    const result = await copyWikiPage(actor, WEB, 'b', { title: ' 議事録 12/8 ', expectedParentId: 'a' })

    expect(result).toMatchObject({ result: 'created', id: 'new', ref: 'DOCS/11', number: 11 })
    expect(assertWikiSpaceAccess).toHaveBeenCalledWith(actor, SPACE_ID, 'write', expect.anything())
    // ロックを取ってから権限を判定し、削除済みでない元ページを読む
    expect(vi.mocked(prisma.$queryRaw).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(assertWikiSpaceAccess).mock.invocationCallOrder[0],
    )
    expect(vi.mocked(prisma.wikiPage.findUnique).mock.calls[1][0].where).toEqual({ id: 'b', deletedAt: null })
    expect(vi.mocked(prisma.wikiPage.create).mock.calls[0][0].data).toMatchObject({
      spaceId: SPACE_ID,
      parentId: 'a',
      title: '議事録 12/8',
      content: SOURCE.content,
      type: 'design_doc',
      order: 1,
      createdById: actor.id,
      updatedVia: 'web',
    })
    expect(orderUpdates()).toEqual([
      ['c', 2],
      ['d', 3],
    ])
    expect(syncWikiPageTags).toHaveBeenCalledWith(expect.anything(), 'new', [], ['tag-a', 'tag-b'])
    expect(writeWikiPageRevision).toHaveBeenCalledTimes(1)
    expect(vi.mocked(writeWikiPageRevision).mock.calls[0][1]).toMatchObject({
      pageId: 'new',
      action: 'created',
      message: null,
    })
  })

  it('元ページは更新しない', async () => {
    await copyWikiPage(actor, WEB, 'b', { title: 'コピー', expectedParentId: 'a' })
    expect(prisma.wikiPage.update).not.toHaveBeenCalled()
    expect(syncWikiPageTags).not.toHaveBeenCalledWith(expect.anything(), 'b', expect.anything(), expect.anything())
  })

  it('本文が空の設計書はコピー先と初版でも空のままにする', async () => {
    vi.mocked(prisma.wikiPage.findUnique).mockResolvedValueOnce({ spaceId: SPACE_ID } as never)
    vi.mocked(prisma.wikiPage.findUnique).mockResolvedValueOnce({ ...SOURCE, content: '' } as never)

    await copyWikiPage(actor, WEB, 'b', { title: '空の設計書のコピー', expectedParentId: 'a' })

    expect(vi.mocked(prisma.wikiPage.create).mock.calls[0][0].data).toMatchObject({ content: '', type: 'design_doc' })
    expect(writeWikiPageRevision).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ snapshot: expect.objectContaining({ content: '', type: 'design_doc' }) }),
    )
  })

  it.each(['e', null])('確認後に親が %s に変わった場合は作成しない', async (parentId) => {
    vi.mocked(prisma.wikiPage.findUnique).mockResolvedValueOnce({ spaceId: SPACE_ID } as never)
    vi.mocked(prisma.wikiPage.findUnique).mockResolvedValueOnce({ ...SOURCE, parentId } as never)

    expect(await errorTypeOf(copyWikiPage(actor, WEB, 'b', { title: 'コピー', expectedParentId: 'a' }))).toBe(
      WIKI_TREE_CHANGED,
    )
    expect(prisma.wikiPage.create).not.toHaveBeenCalled()
    expect(writeWikiPageRevision).not.toHaveBeenCalled()
  })

  it('アナウンス用スペースでは位置を持たず、スペース直下に作る', async () => {
    vi.mocked(assertWikiSpaceAccess).mockResolvedValue({
      spaceId: SPACE_ID,
      key: 'NEWS',
      type: 'announcement',
    } as never)
    vi.mocked(prisma.wikiPage.findUnique).mockImplementation((async ({ select }: { select: { spaceId?: true } }) =>
      select.spaceId ? { spaceId: SPACE_ID } : { ...SOURCE, parentId: null, type: 'page' }) as never)

    await copyWikiPage(actor, WEB, 'b', { title: 'お知らせのコピー', expectedParentId: null })

    expect(vi.mocked(prisma.wikiPage.create).mock.calls[0][0].data).toMatchObject({
      parentId: null,
      type: 'page',
      order: 0,
    })
  })

  it('削除済みの元ページはコピーできない', async () => {
    vi.mocked(prisma.wikiPage.findUnique).mockImplementation((async ({ select }: { select: { spaceId?: true } }) =>
      select.spaceId ? { spaceId: SPACE_ID } : null) as never)

    expect(await errorTypeOf(copyWikiPage(actor, WEB, 'b', { title: 'コピー', expectedParentId: 'a' }))).toBe(
      INVALID_OPERATION,
    )
    expect(prisma.wikiPage.create).not.toHaveBeenCalled()
  })

  it('書き込みの権限が無ければコピーできない', async () => {
    vi.mocked(assertWikiSpaceAccess).mockRejectedValue(new Error('forbidden'))

    await expect(copyWikiPage(actor, WEB, 'b', { title: 'コピー', expectedParentId: 'a' })).rejects.toThrow('forbidden')
    expect(prisma.wikiPage.create).not.toHaveBeenCalled()
  })

  it('タイトルが空なら検証エラー', async () => {
    expect(await errorTypeOf(copyWikiPage(actor, WEB, 'b', { title: '  ', expectedParentId: 'a' }))).toBe(
      VALIDATION_ERROR,
    )
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
