/**
 * プライベートボードの用意(ensurePrivateBoard)とチームボードの作成(createTeamBoard)
 *
 * 並行呼び出しで create が競合しても、1 ユーザー 1 ボードに収束することを確かめる。
 */

import { createTeamBoard, ensurePrivateBoard } from '@/lib/board/board'
import { ClientError } from '@/lib/error'
import { prisma } from '@/lib/prisma'
import { PRIVATE_BOARD_NAME } from '@/lib/ticket/ticket-id'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fakeTx = vi.hoisted(() => ({
  board: { create: vi.fn() },
  boardKeyHistory: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
  tag: { createManyAndReturn: vi.fn() },
}))

vi.mock('@/lib/prisma', async () =>
  (await import('../../helpers/prisma')).mockPrisma({ board: ['findUnique'] }, { tx: fakeTx }),
)

const user = { id: 'u1' }
const uniqueViolation = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(prisma.board.findUnique).mockResolvedValue(null)
  fakeTx.boardKeyHistory.findMany.mockResolvedValue([])
  fakeTx.board.create.mockResolvedValue({ id: 'b-new' })
  fakeTx.boardKeyHistory.create.mockResolvedValue({ key: 'PRV1' })
})

describe('ensurePrivateBoard', () => {
  it('既にあればその ID を返し、作成しない', async () => {
    vi.mocked(prisma.board.findUnique).mockResolvedValue({ id: 'b-existing' } as never)
    expect(await ensurePrivateBoard(user)).toBe('b-existing')
    expect(prisma.board.findUnique).toHaveBeenCalledWith({ where: { privateOwnerId: 'u1' }, select: { id: true } })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('無ければ本人を owner にしたプライベートボードを作り、キーを履歴に登録する', async () => {
    expect(await ensurePrivateBoard(user)).toBe('b-new')
    expect(fakeTx.boardKeyHistory.findMany).toHaveBeenCalledWith({
      where: { key: { startsWith: 'PRV' } },
      select: { key: true },
    })
    expect(fakeTx.board.create).toHaveBeenCalledWith({
      data: {
        kind: 'private',
        privateOwnerId: 'u1',
        key: 'PRV1',
        name: PRIVATE_BOARD_NAME,
        members: { create: { userId: 'u1', role: 'owner' } },
      },
      select: { id: true },
    })
    expect(fakeTx.boardKeyHistory.create).toHaveBeenCalledWith({
      data: { key: 'PRV1', boardId: 'b-new' },
      select: { key: true },
    })
  })

  it('キーは履歴の最大の連番の次を採る', async () => {
    fakeTx.boardKeyHistory.findMany.mockResolvedValue([{ key: 'PRV1' }, { key: 'PRV3' }, { key: 'PRVX' }])
    await ensurePrivateBoard(user)
    expect(fakeTx.board.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ key: 'PRV4' }) }),
    )
  })

  it('一意制約違反のあと自分のボードが見つかれば、それを返す(同時作成の吸収)', async () => {
    vi.mocked(prisma.board.findUnique)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'b-raced' } as never)
    fakeTx.board.create.mockRejectedValueOnce(uniqueViolation)

    expect(await ensurePrivateBoard(user)).toBe('b-raced')
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('キーの取り合いに負けて自分のボードが無ければ、採番からやり直す', async () => {
    fakeTx.board.create.mockRejectedValueOnce(uniqueViolation)

    expect(await ensurePrivateBoard(user)).toBe('b-new')
    expect(prisma.$transaction).toHaveBeenCalledTimes(2)
    expect(fakeTx.boardKeyHistory.findMany).toHaveBeenCalledTimes(2)
  })

  it('一意制約違反が 3 回続けば諦めてその例外を投げる', async () => {
    fakeTx.board.create.mockRejectedValue(uniqueViolation)

    await expect(ensurePrivateBoard(user)).rejects.toBe(uniqueViolation)
    expect(prisma.$transaction).toHaveBeenCalledTimes(3)
  })

  it('一意制約違反以外の例外はリトライも読み直しもせずに投げる', async () => {
    const error = new Error('connection lost')
    fakeTx.board.create.mockRejectedValueOnce(error)

    await expect(ensurePrivateBoard(user)).rejects.toBe(error)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.board.findUnique).toHaveBeenCalledTimes(1)
  })

  it('キーを採番しきれなければ作成せずに拒否する', async () => {
    fakeTx.boardKeyHistory.findMany.mockResolvedValue([{ key: 'PRV99999' }])

    await expect(ensurePrivateBoard(user)).rejects.toThrow(ClientError)
    expect(fakeTx.board.create).not.toHaveBeenCalled()
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
  })
})

describe('createTeamBoard', () => {
  const created = { id: 'b-team', key: 'NEW', name: '新ボード' }

  beforeEach(() => {
    fakeTx.board.create.mockResolvedValue(created)
    fakeTx.boardKeyHistory.findUnique.mockResolvedValue(null)
    fakeTx.boardKeyHistory.create.mockResolvedValue({ key: 'NEW' })
  })

  it('作成者を owner にしたチームボードを作り、キーを履歴に登録する(タグは作らない)', async () => {
    expect(await createTeamBoard(user, { name: '新ボード', key: 'NEW', description: '説明' })).toEqual({
      ...created,
      tags: [],
    })
    expect(fakeTx.board.create).toHaveBeenCalledWith({
      data: {
        kind: 'team',
        name: '新ボード',
        key: 'NEW',
        description: '説明',
        aiContext: null,
        members: { create: [{ userId: 'u1', role: 'owner' }] },
      },
      select: { id: true, key: true, name: true },
    })
    expect(fakeTx.boardKeyHistory.create).toHaveBeenCalledWith({
      data: { key: 'NEW', boardId: 'b-team' },
      select: { key: true },
    })
    expect(fakeTx.tag.createManyAndReturn).not.toHaveBeenCalled()
  })

  it('代理で作るときは、トランザクション内で代理ユーザーを確かめ、両方を owner にする', async () => {
    const resolveDelegate = vi.fn(async () => ({ id: 'u1', role: null }))
    await createTeamBoard({ id: 'agent-1' }, { name: '新ボード', key: 'NEW' }, { resolveDelegate })

    expect(resolveDelegate).toHaveBeenCalledWith(fakeTx)
    expect(fakeTx.board.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          members: {
            create: [
              { userId: 'u1', role: 'owner' },
              { userId: 'agent-1', role: 'owner' },
            ],
          },
        }),
      }),
    )
  })

  it('代理の判定に失敗したら、ボードもキーも作らない', async () => {
    const error = new Error('delegation revoked')
    await expect(
      createTeamBoard(
        { id: 'agent-1' },
        { name: '新ボード', key: 'NEW' },
        { resolveDelegate: vi.fn().mockRejectedValue(error) },
      ),
    ).rejects.toThrow(error)
    expect(fakeTx.board.create).not.toHaveBeenCalled()
    expect(fakeTx.boardKeyHistory.create).not.toHaveBeenCalled()
  })

  it('AI 向けコンテキストとタグも同じトランザクションで作り、タグは入力順に並べて返す', async () => {
    fakeTx.tag.createManyAndReturn.mockResolvedValue([
      { id: 't2', name: '改善', color: 'green', order: 1 },
      { id: 't1', name: '不具合', color: 'orange', order: 0 },
    ])

    const board = await createTeamBoard(user, {
      name: '新ボード',
      key: 'NEW',
      aiContext: '## 前提',
      tags: [
        { name: '不具合', color: 'orange' },
        { name: '改善', color: 'green' },
      ],
    })

    expect(fakeTx.board.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ aiContext: '## 前提' }) }),
    )
    expect(fakeTx.tag.createManyAndReturn).toHaveBeenCalledWith({
      data: [
        { boardId: 'b-team', name: '不具合', color: 'orange', order: 0 },
        { boardId: 'b-team', name: '改善', color: 'green', order: 1 },
      ],
      select: { id: true, name: true, color: true, order: true },
    })
    expect(board.tags).toEqual([
      { id: 't1', name: '不具合', color: 'orange' },
      { id: 't2', name: '改善', color: 'green' },
    ])
  })

  it('空白だけの AI 向けコンテキストは未設定にする', async () => {
    await createTeamBoard(user, { name: '新ボード', key: 'NEW', aiContext: '  \n' })
    expect(fakeTx.board.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ aiContext: null }) }),
    )
  })

  it('過去に使われたキーは説明付きの DUPLICATED_BOARD_KEY にする', async () => {
    fakeTx.boardKeyHistory.findUnique.mockResolvedValue({ boardId: 'b-old' })

    const error = await createTeamBoard(user, { name: '新ボード', key: 'OLD' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ClientError)
    expect((error as ClientError).errorType).toBe('DUPLICATED_BOARD_KEY')
    expect((error as ClientError).message).toMatch(/Choose another key/)
  })

  it('使用中のキー(一意制約違反)も DUPLICATED_BOARD_KEY にする', async () => {
    fakeTx.board.create.mockRejectedValue(uniqueViolation)

    await expect(createTeamBoard(user, { name: '新ボード', key: 'NEW' })).rejects.toMatchObject({
      errorType: 'DUPLICATED_BOARD_KEY',
    })
  })
})
