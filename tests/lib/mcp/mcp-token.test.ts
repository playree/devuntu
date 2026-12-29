/** 個人の MCP トークンの発行。平文を返すのは応答だけで、権限と期限を行に残す */

import { INVALID_OPERATION } from '@/lib/error'
import { hashMcpToken, issueUserMcpToken } from '@/lib/mcp/mcp-token'
import { prisma } from '@/lib/prisma'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () =>
  (await import('../../helpers/prisma')).mockPrisma({ mcpToken: ['count', 'create'] }, { stubOthers: true }),
)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(prisma.mcpToken.count).mockResolvedValue(0)
  vi.mocked(prisma.mcpToken.create).mockResolvedValue({ id: 'token-1' } as never)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('issueUserMcpToken', () => {
  it.each(['readOnly', 'readWrite'] as const)('選んだ権限(%s)を保存し、平文は保存しない', async (permission) => {
    const token = await issueUserMcpToken('u1', { name: 'CI', permission, expires: '90' })

    const { data } = vi.mocked(prisma.mcpToken.create).mock.calls[0][0]
    expect(data).toMatchObject({ userId: 'u1', name: 'CI', permission, tokenHash: hashMcpToken(token) })
    expect(JSON.stringify(data)).not.toContain(token)
  })

  it('無期限は、期限を必須にした環境でだけ拒否する', async () => {
    const input = { name: 'CI', permission: 'readWrite', expires: 'none' } as const
    vi.stubEnv('MCP_TOKEN_EXPIRATION_REQUIRED', 'false')
    await issueUserMcpToken('u1', input)
    expect(vi.mocked(prisma.mcpToken.create).mock.calls[0][0].data).toMatchObject({ expiresAt: null })

    vi.mocked(prisma.mcpToken.create).mockClear()
    vi.stubEnv('MCP_TOKEN_EXPIRATION_REQUIRED', 'true')
    await expect(issueUserMcpToken('u1', input)).rejects.toMatchObject({ errorType: INVALID_OPERATION })
    expect(prisma.mcpToken.create).not.toHaveBeenCalled()

    await issueUserMcpToken('u1', { ...input, expires: '30' })
    expect(prisma.mcpToken.create).toHaveBeenCalledOnce()
  })
})
