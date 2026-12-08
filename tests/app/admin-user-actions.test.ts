import { issueAgentToken } from '@/app/(sidenav)/admin/agents/[id]/server'
import { deleteUser, updateUser } from '@/app/(sidenav)/admin/users/server'
import { auth, getServerSession } from '@/lib/auth/auth'
import { SESSION_NOT_FRESH } from '@/lib/auth/auth-config'
import { CANNOT_DELETE_LAST_ADMIN } from '@/lib/error'
import { prisma } from '@/lib/prisma'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }))
vi.mock('@/lib/auth/auth', () => ({
  auth: { api: { removeUser: vi.fn(), adminUpdateUser: vi.fn() } },
  getServerSession: vi.fn(),
}))
vi.mock('@/lib/prisma', async () =>
  (await import('../helpers/prisma')).mockPrisma({ user: ['findUnique', 'findMany'], agentToken: ['upsert'] }),
)

const agentId = '00000000-0000-7000-8000-000000000001'
const adminId = '00000000-0000-7000-8000-000000000002'
const adminSession = (createdAt: Date) => ({
  user: { id: adminId, role: 'admin', twoFactorEnabled: true },
  session: { createdAt },
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('SESSION_FRESH_AGE', '60')
  vi.mocked(getServerSession).mockResolvedValue(adminSession(new Date()) as never)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('issueAgentToken', () => {
  it('古いセッションではトークンを発行・更新する前に再認証を要求する', async () => {
    vi.mocked(getServerSession).mockResolvedValue(adminSession(new Date(Date.now() - 120_000)) as never)

    const result = await issueAgentToken({ userId: agentId, expires: 'none' })

    expect(result.serverError?.errorType).toBe(SESSION_NOT_FRESH)
    expect(prisma.agentToken.upsert).not.toHaveBeenCalled()
  })

  it('再認証後はトークンを発行・更新できる', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ isAgent: true } as never)
    vi.mocked(prisma.agentToken.upsert).mockResolvedValue({ id: 'token-id' } as never)

    const result = await issueAgentToken({ userId: agentId, expires: 'none' })

    expect(result.data?.token).toEqual(expect.any(String))
    expect(prisma.agentToken.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: agentId }, update: expect.objectContaining({ lastUsedAt: null }) }),
    )
  })
})

describe('最後の管理者の保護', () => {
  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: adminId, role: 'admin', isAgent: false } as never)
    vi.mocked(prisma.user.findMany).mockResolvedValue([{ banned: true, banExpires: null }] as never)
  })

  it('候補を人間に絞り、他に利用可能な管理者がいなければ削除を拒否する', async () => {
    const result = await deleteUser({ id: adminId })

    expect(result.serverError?.errorType).toBe(CANNOT_DELETE_LAST_ADMIN)
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { role: 'admin', isAgent: false, id: { not: adminId } } }),
    )
    expect(auth.api.removeUser).not.toHaveBeenCalled()
  })

  it('他に利用可能な管理者がいなければ降格を拒否する', async () => {
    const result = await updateUser({
      id: adminId,
      name: '管理者',
      email: 'admin@example.com',
      isAdmin: false,
      nameLocked: false,
      groups: [],
    })

    expect(result.serverError?.errorType).toBe(CANNOT_DELETE_LAST_ADMIN)
    expect(auth.api.adminUpdateUser).not.toHaveBeenCalled()
  })
})
