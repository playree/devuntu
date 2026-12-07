/**
 * エージェントの代理ユーザーと委任(agent-proxy.ts)。
 * 委任は代理ユーザーが人のユーザーで BAN されていないときだけ有効で、判定には管理者の権限を持たせない
 */

import {
  hasDelegation,
  listAgentDelegations,
  requireDelegate,
  resolveDelegate,
  resolveDelegateForWrite,
  saveAgentProxy,
} from '@/lib/agent/agent-proxy'
import { requiresTwoFaSetup } from '@/lib/auth/two-fa'
import { ClientError, INVALID_OPERATION } from '@/lib/error'
import { prisma } from '@/lib/prisma'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { agentAuth, oauthAuth } from '../../helpers/resource-auth'

vi.mock('@/lib/auth/two-fa', () => ({ requiresTwoFaSetup: vi.fn(() => false) }))
vi.mock('@/lib/prisma', async () =>
  (await import('../../helpers/prisma')).mockPrisma({
    agentProxy: ['findFirst', 'upsert', 'deleteMany'],
    user: ['findFirst'],
  }),
)

const agentProxy = vi.mocked(prisma.agentProxy)
const AGENT = 'agent-1'
const PROXY = 'proxy-1'
const ADMIN = 'admin-1'

const proxyUserSelect = { select: { twoFactorEnabled: true, banned: true, banExpires: true } }
const proxyUser = { twoFactorEnabled: true, banned: false, banExpires: null }

beforeEach(() => {
  vi.clearAllMocks()
})

describe('resolveDelegate', () => {
  it('委任があり代理ユーザーが使えるときだけ、管理者の権限を持たない Actor を返す', async () => {
    agentProxy.findFirst.mockResolvedValue({ proxyUserId: PROXY, proxyUser } as never)

    expect(await resolveDelegate(AGENT, 'createBoard')).toEqual({ id: PROXY, role: null })
    expect(agentProxy.findFirst).toHaveBeenCalledWith({
      where: { agentId: AGENT, delegations: { has: 'createBoard' }, proxyUser: { isAgent: false } },
      select: { proxyUserId: true, proxyUser: proxyUserSelect },
    })
  })

  it('2FA 必須の運用で代理ユーザーが 2FA を設定していなければ null(本人のトークンと同じ扱い)', async () => {
    const withoutTwoFa = { ...proxyUser, twoFactorEnabled: false }
    agentProxy.findFirst.mockResolvedValue({ proxyUserId: PROXY, proxyUser: withoutTwoFa } as never)
    vi.mocked(requiresTwoFaSetup).mockReturnValueOnce(true)

    expect(await resolveDelegate(AGENT, 'createBoard')).toBeNull()
    expect(requiresTwoFaSetup).toHaveBeenCalledWith(withoutTwoFa)
  })

  it('委任が無いか代理ユーザーが人でないなら null', async () => {
    agentProxy.findFirst.mockResolvedValue(null)
    expect(await resolveDelegate(AGENT, 'agentMode')).toBeNull()
  })
})

describe('requireDelegate', () => {
  it('委任が使えなければ、理由が分かるエラーにする', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([])
    const error = await requireDelegate(agentAuth(), 'manageBoard', prisma).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ClientError)
    expect((error as ClientError).errorType).toBe(INVALID_OPERATION)
    expect((error as ClientError).message).toMatch(/"manageBoard" delegation/)
  })

  it('人の接続では委任を引かずにエラーにする', async () => {
    await expect(requireDelegate(oauthAuth(), 'manageBoard', prisma)).rejects.toThrow(ClientError)
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
  })
})

describe('resolveDelegateForWrite', () => {
  it('有効な代理ユーザーと、そのユーザーへの対象の委任を順にロックする', async () => {
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([{ id: PROXY, ...proxyUser }])
      .mockResolvedValueOnce([{ id: 'setting-1' }])

    await expect(resolveDelegateForWrite(AGENT, 'createBoard', prisma)).resolves.toEqual({ id: PROXY, role: null })
    expect(prisma.$queryRaw).toHaveBeenNthCalledWith(
      1,
      expect.arrayContaining([expect.stringContaining('FOR SHARE')]),
      AGENT,
    )
    expect(prisma.$queryRaw).toHaveBeenNthCalledWith(
      2,
      expect.arrayContaining([expect.stringContaining('FOR SHARE')]),
      AGENT,
      PROXY,
      'createBoard',
    )
  })

  it('代理ユーザーを確認できても、そのユーザーへの委任がなくなっていれば拒否する', async () => {
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([{ id: PROXY, ...proxyUser }])
      .mockResolvedValueOnce([])

    await expect(resolveDelegateForWrite(AGENT, 'createBoard', prisma)).resolves.toBeNull()
  })

  it('2FA が必須で未設定なら、委任をロックする前に拒否する', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: PROXY, ...proxyUser, twoFactorEnabled: false }])
    vi.mocked(requiresTwoFaSetup).mockReturnValueOnce(true)

    await expect(resolveDelegateForWrite(AGENT, 'createBoard', prisma)).resolves.toBeNull()
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1)
  })

  it('期限付き BAN が有効なら委任を拒否し、期限経過後は許可する', async () => {
    const restrictedUser = { id: PROXY, ...proxyUser, banned: true }
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([{ ...restrictedUser, banExpires: new Date(Date.now() + 60_000) }])
      .mockResolvedValueOnce([{ ...restrictedUser, banExpires: new Date(Date.now() - 60_000) }])
      .mockResolvedValueOnce([{ id: 'setting-1' }])

    await expect(resolveDelegateForWrite(AGENT, 'createBoard', prisma)).resolves.toBeNull()
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1)
    await expect(resolveDelegateForWrite(AGENT, 'createBoard', prisma)).resolves.toEqual({ id: PROXY, role: null })
  })
})

describe('listAgentDelegations', () => {
  it('代理ユーザーが使える状態のときの委任を返し、使えなければ空にする', async () => {
    agentProxy.findFirst.mockResolvedValueOnce({
      delegations: ['createBoard', 'announcement'],
      proxyUser,
    } as never)
    expect(await listAgentDelegations(AGENT)).toEqual(['createBoard', 'announcement'])
    expect(agentProxy.findFirst).toHaveBeenCalledWith({
      where: { agentId: AGENT, proxyUser: { isAgent: false } },
      select: { delegations: true, proxyUser: proxyUserSelect },
    })

    agentProxy.findFirst.mockResolvedValueOnce(null)
    expect(await listAgentDelegations(AGENT)).toEqual([])
  })
})

describe('hasDelegation', () => {
  it('エージェントの接続に載った委任だけを見る', () => {
    expect(hasDelegation(agentAuth({ delegations: ['agentMode'] }), 'agentMode')).toBe(true)
    expect(hasDelegation(agentAuth({ delegations: ['agentMode'] }), 'createBoard')).toBe(false)
    expect(hasDelegation(agentAuth(), 'agentMode')).toBe(false)
    expect(hasDelegation(oauthAuth({ delegations: ['agentMode'] }), 'agentMode')).toBe(false)
  })
})

describe('saveAgentProxy', () => {
  it('人のユーザーを代理にして、委任の重複をまとめて保存する', async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValue({ id: PROXY } as never)

    await saveAgentProxy({ id: AGENT, proxyUserId: PROXY, delegations: ['agentMode', 'agentMode'] }, ADMIN)

    expect(prisma.user.findFirst).toHaveBeenCalledWith({ where: { id: PROXY, isAgent: false }, select: { id: true } })
    const data = { proxyUserId: PROXY, delegations: ['agentMode'], updatedById: ADMIN }
    expect(agentProxy.upsert).toHaveBeenCalledWith({
      where: { agentId: AGENT },
      create: { agentId: AGENT, ...data },
      update: data,
      select: { id: true },
    })
  })

  it('エージェントや存在しないユーザーは代理にできない', async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null)

    await expect(
      saveAgentProxy({ id: AGENT, proxyUserId: 'other-agent', delegations: ['createBoard'] }, ADMIN),
    ).rejects.toThrow(ClientError)
    expect(agentProxy.upsert).not.toHaveBeenCalled()
  })

  it('代理ユーザーを外すと委任ごと消す', async () => {
    await saveAgentProxy({ id: AGENT, proxyUserId: null, delegations: ['createBoard'] }, ADMIN)

    expect(agentProxy.deleteMany).toHaveBeenCalledWith({ where: { agentId: AGENT } })
    expect(agentProxy.upsert).not.toHaveBeenCalled()
  })
})
