/**
 * 全利用者の長期トークンの棚卸し(管理者用、サーバー専用)
 *
 * 個人の MCP トークン(`McpToken`)とエージェントトークン(`AgentToken`)を1つの一覧で扱う。
 * OAuth の接続は含まない(クライアント単位で `/admin/oidc-clients` から止める)。
 */

import type { McpTokenPermission } from '@/generated/prisma/enums'
import { AGENT_TOKEN_PREFIX } from './agent/agent'
import { nowDate } from './day'
import { errNotFound } from './error'
import { logger } from './logger'
import { MCP_TOKEN_PREFIX } from './mcp/mcp'
import { prisma } from './prisma'
import type { RevokeToken } from './schema/schema-auth'
import { isStaleToken } from './token-expires'

const TOKEN_SELECT = {
  id: true,
  hint: true,
  expiresAt: true,
  lastUsedAt: true,
  createdAt: true,
  user: { select: { name: true, email: true } },
} as const

type TokenRow = {
  id: string
  hint: string
  expiresAt: Date | null
  lastUsedAt: Date | null
  createdAt: Date
  user: { name: string; email: string }
}

const toItem = (
  { user, hint, ...row }: TokenRow,
  extra: { kind: RevokeToken['kind']; prefix: string; name: string | null; permission: McpTokenPermission },
  now: Date,
) => {
  const { prefix, ...rest } = extra
  return {
    ...rest,
    id: row.id,
    hint,
    ownerName: user.name,
    ownerEmail: user.email,
    maskedToken: `${prefix}…${hint}`,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
    isStale: isStaleToken(row, now),
  }
}

export const listAllTokens = async () => {
  const now = nowDate()
  const [mcpTokens, agentTokens] = await Promise.all([
    prisma.mcpToken.findMany({ select: { ...TOKEN_SELECT, name: true, permission: true } }),
    prisma.agentToken.findMany({ select: TOKEN_SELECT }),
  ])
  return [
    ...mcpTokens.map((row) =>
      toItem(row, { kind: 'user', prefix: MCP_TOKEN_PREFIX, name: row.name, permission: row.permission }, now),
    ),
    // エージェントのトークンは1本だけで名前を持たず、読み取り専用も選べない
    ...agentTokens.map((row) =>
      toItem(row, { kind: 'agent', prefix: AGENT_TOKEN_PREFIX, name: null, permission: 'readWrite' }, now),
    ),
  ]
}

/**
 * 失効。検証はリクエストごとに行を引くので、消した時点で使えなくなる。
 * 一覧を開いた後に再発行されたトークンは消さず、見つからない扱いにする
 */
export const revokeToken = async (actorId: string, { kind, id, hint }: RevokeToken): Promise<void> => {
  const where = { id, hint }
  const select = { userId: true }
  const token = await (kind === 'user'
    ? prisma.mcpToken.findUnique({ where, select })
    : prisma.agentToken.findUnique({ where, select }))
  if (!token) {
    throw errNotFound()
  }
  const { count } = await (kind === 'user'
    ? prisma.mcpToken.deleteMany({ where })
    : prisma.agentToken.deleteMany({ where }))
  if (count === 0) {
    throw errNotFound()
  }

  logger.info({ kind, tokenId: id, userId: token.userId, actorId }, 'token revoked by admin')
}
