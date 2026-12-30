import type { AgentDelegation } from '@/generated/prisma/enums'
import { MCP_RESOURCE, MCP_SCOPE } from '@/lib/auth/mcp-scope'
import { requiresTwoFaSetup } from '@/lib/auth/two-fa'
import { isUserBanned } from '@/lib/auth/user-access'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { makeUrl } from '@/lib/server-utils'
import { isAPIError } from 'better-auth/api'
import { createDpopReplayStore, requestToResourceInput, verifyAccessTokenRequest } from 'better-auth/oauth2'
import type { JWTPayload } from 'jose'
import { CIMD_DISCOVERY_ID } from './oauth-cimd'
import { isCimdClientEnabled } from './oauth-cimd-policy'

/**
 * 保護リソース(MCP サーバー)側のアクセストークン検証。
 *
 * 認可要求で `resource` を指定したトークンだけが JWT(RFC 9068)になり `aud` を持つ。
 * MCP クライアントは RFC 8707 の `resource` を送るので、ここは JWT 前提でよい。
 * `resource` 無しで発行される opaque トークンは署名を持たないため、そもそも検証を通らない。
 *
 * `node:crypto` と prisma に依存するのでクライアントからは import しないこと。
 */

const ISSUER = makeUrl('/api/auth').toString()

const JWKS_URL = makeUrl('/api/auth/jwks').toString()

export type ResourceAuthUser = {
  id: string
  name: string
  email: string
  role: string | null
}

export type ResourceAuth = {
  user: ResourceAuthUser
  scopes: string[]
  /**
   * トークンの出どころ。
   * `oauth` は認可コードフローで得た JWT、`pat` はユーザーが自分で発行した長期トークン、
   * `agent` は AIエージェント用の長期トークン
   */
  kind: 'oauth' | 'pat' | 'agent'
  /** oauth: トークンを発行したクライアント(`azp`) / pat: McpToken の id / agent: AgentToken の id */
  clientId: string
  /** 読み取り専用の接続か。true なら書き込むツールを登録しない(`mcp-read-only.ts`)。選べるのは pat だけ */
  readOnly: boolean
  /**
   * agent だけ: 接続時点で管理者から委任されている機能グループ(ツールの出し分けに使う)。
   * 実行時は `requireDelegate`(`agent-proxy.ts`)で判定し直す
   */
  delegations?: AgentDelegation[]
}

export type ResourceAuthError = 'invalid_token' | 'invalid_dpop_proof' | 'insufficient_scope'

export type ResourceAuthResult =
  { ok: true; auth: ResourceAuth; reverify?: () => Promise<boolean> } | { ok: false; error: ResourceAuthError }

/** `Authorization: Bearer <token>` からトークンを取り出す */
export const parseBearerToken = (authorization: string | null): string | undefined => {
  const [scheme, token] = authorization?.split(' ') ?? []
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined
}

/**
 * MCP リソース向けアクセストークンを検証し、対応する devuntu ユーザーを返す。
 *
 * Web ログインセッションからは独立しており、ログアウトやセッション失効の影響を受けない。
 * 無効化はトークン自身の有効期限(アクセストークンは既定1時間、リフレッシュトークンは
 * `MCP_REFRESH_TOKEN_EXPIRES_IN`)、OAuth クライアントの無効化、利用者による許可の取り消し、ユーザー BAN で行う。
 */
export const verifyMcpAccessToken = async (request: Request): Promise<ResourceAuthResult> => {
  let payload: JWTPayload
  try {
    const { auth } = await import('@/lib/auth/auth')
    // htu はリバースプロキシの内側の URL ではなくクライアントが使う公開 URL と照合する。
    payload = await verifyAccessTokenRequest(
      { ...requestToResourceInput(request), url: MCP_RESOURCE },
      {
        verifyOptions: { issuer: ISSUER, audience: MCP_RESOURCE, requiredClaims: ['exp'] },
        jwksUrl: JWKS_URL,
        dpop: { replayStore: createDpopReplayStore(await auth.$context) },
      },
    )
  } catch (e) {
    logger.info({ error: e instanceof Error ? e.message : e }, 'mcp token verification failed')
    return {
      ok: false,
      error: isAPIError(e) && e.body?.error === 'invalid_dpop_proof' ? e.body.error : 'invalid_token',
    }
  }

  const result = await recheckMcpAccessToken(payload)
  if (!result.ok) {
    return result
  }
  // SSE の heartbeat は同じ HTTP 要求の一部なので、証明を再利用せず検証済みのクレームを使う。
  return { ...result, reverify: async () => (await recheckMcpAccessToken(payload)).ok }
}

const recheckMcpAccessToken = async (payload: JWTPayload): Promise<ResourceAuthResult> => {
  if (typeof payload.exp !== 'number' || payload.exp <= Date.now() / 1000) {
    return { ok: false, error: 'invalid_token' }
  }

  const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ').filter(Boolean) : []
  if (!scopes.includes(MCP_SCOPE)) {
    return { ok: false, error: 'insufficient_scope' }
  }

  const clientId = typeof payload.azp === 'string' ? payload.azp : undefined
  const userId = payload.sub
  if (!clientId || !userId || typeof payload.iat !== 'number') {
    return { ok: false, error: 'invalid_token' }
  }

  const user = await findMcpOauthGrantUser({ clientId, userId, grantedBy: new Date(payload.iat * 1000) })
  return user
    ? { ok: true, auth: { user, scopes, kind: 'oauth', clientId, readOnly: false } }
    : { ok: false, error: 'invalid_token' }
}

/**
 * クライアントへの許可が今も有効なら、その利用者を返す。無効なら null。
 * アクセストークンの検証のほか、トークンより長く残る Webhook の購読の再確認にも使う。
 * `grantedBy` より後の同意は、取り消し後に許可し直したものとみなして認めない
 */
export const findMcpOauthGrantUser = async ({
  clientId,
  userId,
  grantedBy,
}: {
  clientId: string
  userId: string
  grantedBy: Date
}): Promise<ResourceAuthUser | null> => {
  /**
   * 発行元クライアントの生存と、利用者の同意が残っているかも見る。JWT は自己完結で DB に行が無いため、
   * これが無いと管理画面で無効化・削除したクライアントや、`/account` で取り消した許可のトークンが
   * 有効期限まで通り続けてしまう。
   *
   * 同意の `createdAt` は oauth-provider が秒精度で入れ、スコープ追加の再同意では変わらない。
   * `grantedBy`(トークンの `iat`)以前の同意に限ることで、取り消し後に許可し直しても取り消し前のトークンは通さない。
   * 同意画面を省略するクライアントは同意行を作らず、取り消しても同意なしで認可し直せるので確認しない
   * (止めるのはクライアントの無効化)。
   */
  const [client, user] = await Promise.all([
    prisma.oauthClient.findUnique({
      where: { clientId },
      select: {
        clientDiscoveryId: true,
        disabled: true,
        skipConsent: true,
        oauthconsents: {
          where: { userId, createdAt: { lte: grantedBy } },
          select: { id: true },
          take: 1,
        },
      },
    }),
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        banned: true,
        banExpires: true,
        isAgent: true,
        twoFactorEnabled: true,
      },
    }),
  ])
  if (!client || client.disabled) {
    logger.info({ clientId }, 'mcp token client unavailable')
    return null
  }
  if (client.clientDiscoveryId === CIMD_DISCOVERY_ID && !isCimdClientEnabled(clientId)) {
    return null
  }
  if (!client.skipConsent && client.oauthconsents.length === 0) {
    logger.info({ clientId, userId }, 'mcp token consent revoked')
    return null
  }
  if (!user || user.isAgent || isUserBanned(user)) {
    logger.info({ userId }, 'mcp token user unavailable')
    return null
  }
  // 2FA 必須の運用では、2FA を設定するまで発行済みのトークンも使わせない(認可の入口と揃える)
  if (requiresTwoFaSetup(user)) {
    logger.info({ userId }, 'mcp token user requires 2fa setup')
    return null
  }

  return { id: user.id, name: user.name, email: user.email, role: user.role }
}
