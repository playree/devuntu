/** 管理者によるトークンの棚卸し(`/admin/tokens`)の Server Action */

import { getTokens, revokeToken } from '@/app/(sidenav)/admin/tokens/server'
import { getServerSession } from '@/lib/auth/auth'
import { NOT_FOUND, PERMISSION_DENIED } from '@/lib/error'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth/auth', () => ({ getServerSession: vi.fn() }))
vi.mock('@/lib/prisma', async () =>
  (await import('../helpers/prisma')).mockPrisma({
    mcpToken: ['findMany', 'findUnique', 'deleteMany'],
    agentToken: ['findMany', 'findUnique', 'deleteMany'],
  }),
)

const id = '00000000-0000-7000-8000-000000000001'
const hint = 'abc123'

const signIn = (role: 'admin' | 'user') =>
  vi.mocked(getServerSession).mockResolvedValue({
    user: { id: 'operator', role, twoFactorEnabled: true },
    session: { createdAt: new Date() },
  } as never)

beforeEach(() => {
  vi.resetAllMocks()
  signIn('admin')
})

describe('getTokens', () => {
  const row = {
    id,
    hint,
    expiresAt: null,
    lastUsedAt: null,
    createdAt: new Date(),
    user: { name: '持ち主', email: 'owner@example.com' },
  }

  it('個人トークンとエージェントトークンを1つの一覧で返し、ハッシュは引かない', async () => {
    vi.mocked(prisma.mcpToken.findMany).mockResolvedValue([{ ...row, name: 'CI', permission: 'readOnly' }] as never)
    vi.mocked(prisma.agentToken.findMany).mockResolvedValue([row] as never)

    const { data } = await getTokens()

    expect(data).toMatchObject([
      { kind: 'user', name: 'CI', permission: 'readOnly', maskedToken: 'devuntu_pat_…abc123', ownerName: '持ち主' },
      { kind: 'agent', name: null, permission: 'readWrite', maskedToken: 'devuntu_agent_…abc123' },
    ])
    for (const { mock } of [vi.mocked(prisma.mcpToken.findMany), vi.mocked(prisma.agentToken.findMany)]) {
      expect(mock.calls[0][0]?.select).not.toHaveProperty('tokenHash')
    }
  })

  it('管理者でなければ拒否する', async () => {
    signIn('user')

    expect((await getTokens()).serverError?.errorType).toBe(PERMISSION_DENIED)
    expect(prisma.mcpToken.findMany).not.toHaveBeenCalled()
  })
})

describe('revokeToken', () => {
  it.each([
    ['user', () => prisma.mcpToken, () => prisma.agentToken],
    ['agent', () => prisma.agentToken, () => prisma.mcpToken],
  ] as const)('%s のトークンの行だけを消す', async (kind, target, other) => {
    vi.mocked(target().findUnique).mockResolvedValue({ userId: 'owner' } as never)

    vi.mocked(target().deleteMany).mockResolvedValue({ count: 1 })
    expect((await revokeToken({ kind, id, hint })).data).toEqual({ id })

    // 再発行で id が同じまま中身が入れ替わったトークンを消さないよう、末尾の文字も条件に入れる
    expect(target().findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id, hint } }))
    expect(target().deleteMany).toHaveBeenCalledWith({ where: { id, hint } })
    expect(other().deleteMany).not.toHaveBeenCalled()
  })

  it.each(['user', 'agent'] as const)('%s の削除が競合したら成功を記録しない', async (kind) => {
    const target = kind === 'user' ? prisma.mcpToken : prisma.agentToken
    vi.mocked(target.findUnique).mockResolvedValue({ userId: 'owner' } as never)
    vi.mocked(target.deleteMany).mockResolvedValue({ count: 0 })
    const info = vi.spyOn(logger, 'info')
    try {
      expect((await revokeToken({ kind, id, hint })).serverError?.errorType).toBe(NOT_FOUND)
      expect(info).not.toHaveBeenCalledWith(expect.anything(), 'token revoked by admin')
    } finally {
      info.mockRestore()
    }
  })

  it('一覧に出ていたトークンが無ければ NOT_FOUND', async () => {
    vi.mocked(prisma.mcpToken.findUnique).mockResolvedValue(null)

    expect((await revokeToken({ kind: 'user', id, hint })).serverError?.errorType).toBe(NOT_FOUND)
    expect(prisma.mcpToken.deleteMany).not.toHaveBeenCalled()
  })

  it('管理者でなければ拒否する', async () => {
    signIn('user')

    expect((await revokeToken({ kind: 'user', id, hint })).serverError?.errorType).toBe(PERMISSION_DENIED)
    expect(prisma.mcpToken.deleteMany).not.toHaveBeenCalled()
  })
})
