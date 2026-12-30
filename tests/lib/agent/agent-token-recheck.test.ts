/** エージェントトークンの再確認。再発行は同じ行を置き換えるので、発行時刻でも見分ける */

import { recheckAgentToken } from '@/lib/agent/agent-token'
import { prisma } from '@/lib/prisma'
import { expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () =>
  (await import('../../helpers/prisma')).mockPrisma({ agentToken: ['findUnique', 'update'] }, { stubOthers: true }),
)

it('購読より後に再発行されたトークンの行は引かず、最終利用時刻も書かない', async () => {
  const authorizedAt = new Date('2026-12-30T00:00:00Z')
  vi.mocked(prisma.agentToken.findUnique).mockResolvedValueOnce({
    id: 'token-1',
    expiresAt: null,
    lastUsedAt: null,
    user: { id: 'a1', name: 'agent', email: 'a@agents.invalid', role: null, isAgent: true, twoFactorEnabled: false },
  } as never)
  expect(await recheckAgentToken('token-1', authorizedAt)).toMatchObject({ ok: true, auth: { kind: 'agent' } })
  expect(vi.mocked(prisma.agentToken.findUnique).mock.calls[0][0].where).toEqual({
    id: 'token-1',
    createdAt: { lte: authorizedAt },
  })
  expect(prisma.agentToken.update).not.toHaveBeenCalled()

  vi.mocked(prisma.agentToken.findUnique).mockResolvedValueOnce(null)
  expect(await recheckAgentToken('token-1', authorizedAt)).toMatchObject({ ok: false })
})
