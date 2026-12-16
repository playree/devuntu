'use server'

import { safeAuthAction } from '@/lib/action/action-server'
import { auth } from '@/lib/auth/auth'
import { OIDC_PROVIDER_SCOPES } from '@/lib/auth/mcp-scope'
import { errSystemError } from '@/lib/error'
import { logger } from '@/lib/logger'
import { CIMD_DISCOVERY_ID } from '@/lib/oauth/oauth-cimd'
import { prisma } from '@/lib/prisma'
import {
  scAddOidcClient,
  scDeleteOidcClient,
  scSetOidcClientDisabled,
  scUpdateOidcClient,
} from '@/lib/schema/schema-auth'
import { headers } from 'next/headers'

/** better-auth 側は未設定を client_secret_basic として扱うため表示上もそれに合わせる。それ以外の未対応値は明示的に区別する */
const toTokenEndpointAuthMethod = (
  value: string | null,
): 'client_secret_basic' | 'client_secret_post' | 'unsupported' => {
  if (value === null || value === 'client_secret_basic') {
    return 'client_secret_basic'
  }
  if (value === 'client_secret_post') {
    return 'client_secret_post'
  }
  return 'unsupported'
}

/**
 * 一覧・削除・無効化は Prisma を直接参照する。
 * better-auth の `getOAuthClients` / `deleteOAuthClient` は `userId` が自分のものだけを対象にするため、
 * 動的登録(`userId` が NULL)も他の管理者が登録したクライアントも扱えない。
 * 作成と更新は入力検証とシークレットのハッシュ保存があるので better-auth の API のまま使う。
 */

/** 手動登録(管理画面から作成)のクライアント。作成者の userId が入っている */
export const getOidcClients = safeAuthAction
  .metadata({ actionName: 'getOidcClients', role: 'admin' })
  .action(async ({ ctx }) => {
    const clients = await prisma.oauthClient.findMany({
      where: { userId: { not: null } },
      select: {
        clientId: true,
        name: true,
        redirectUris: true,
        skipConsent: true,
        requirePKCE: true,
        tokenEndpointAuthMethod: true,
        userId: true,
      },
      orderBy: { createdAt: 'desc' },
    })
    return clients.map(
      ({ clientId, name, redirectUris, skipConsent, requirePKCE, tokenEndpointAuthMethod, userId }) => ({
        clientId,
        clientName: name ?? '',
        redirectUri: redirectUris[0] ?? '',
        skipConsent: skipConsent ?? false,
        requirePkce: requirePKCE ?? false,
        tokenEndpointAuthMethod: toTokenEndpointAuthMethod(tokenEndpointAuthMethod),
        // 更新は better-auth 側で所有者チェックが入るため、自分が登録したものだけ編集させる
        isOwn: userId === ctx.user.id,
      }),
    )
  })

/** 動的登録(DCR / CIMD)のクライアント。登録者の userId は NULL になる。 */
export const getDynamicOidcClients = safeAuthAction
  .metadata({ actionName: 'getDynamicOidcClients', role: 'admin' })
  .action(async () => {
    const clients = await prisma.oauthClient.findMany({
      where: { userId: null },
      select: {
        clientId: true,
        clientDiscoveryId: true,
        name: true,
        redirectUris: true,
        disabled: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    })
    return clients.map(({ clientId, clientDiscoveryId, name, redirectUris, disabled, createdAt }) => ({
      clientId,
      registrationMethod: clientDiscoveryId === CIMD_DISCOVERY_ID ? ('cimd' as const) : ('dcr' as const),
      clientName: name ?? '',
      redirectUri: redirectUris[0] ?? '',
      enabled: !disabled,
      createdAt,
    }))
  })

export const addOidcClient = safeAuthAction
  .metadata({ actionName: 'addOidcClient', role: 'admin' })
  .inputSchema(scAddOidcClient)
  .action(async ({ parsedInput: { clientName, redirectUri, skipConsent, requirePkce, tokenEndpointAuthMethod } }) => {
    const res = await auth.api.adminCreateOAuthClient({
      headers: await headers(),
      body: {
        client_name: clientName,
        redirect_uris: [redirectUri],
        client_secret_expires_at: 0,
        skip_consent: skipConsent,
        require_pkce: requirePkce,
        token_endpoint_auth_method: tokenEndpointAuthMethod,
        scope: OIDC_PROVIDER_SCOPES.join(' '),
      },
    })
    logger.info(res, 'auth.api.adminCreateOAuthClient')
    if (!res.client_secret) {
      throw errSystemError('client_secret is empty')
    }
    return { clientId: res.client_id, clientSecret: res.client_secret }
  })

export const updateOidcClient = safeAuthAction
  .metadata({ actionName: 'updateOidcClient', role: 'admin' })
  .inputSchema(scUpdateOidcClient)
  .action(async ({ parsedInput: { clientId, clientName, redirectUri, skipConsent } }) => {
    const res = await auth.api.adminUpdateOAuthClient({
      headers: await headers(),
      body: {
        client_id: clientId,
        update: {
          client_name: clientName,
          redirect_uris: [redirectUri],
          skip_consent: skipConsent,
        },
      },
    })
    logger.info(res, 'auth.api.adminUpdateOAuthClient')
    return { clientId: res.client_id }
  })

/**
 * 認可とトークン発行は oauth-provider が停止する。
 * MCP も発行済みトークンの検証時に、この状態を確認する。
 */
export const setOidcClientDisabled = safeAuthAction
  .metadata({ actionName: 'setOidcClientDisabled', role: 'admin' })
  .inputSchema(scSetOidcClientDisabled)
  .action(async ({ parsedInput: { clientId, disabled } }) => {
    await prisma.oauthClient.update({ where: { clientId }, data: { disabled } })
    logger.info({ clientId, disabled }, 'setOidcClientDisabled')
    return { clientId }
  })

/** トークン・同意・リソースリンクは外部キーの Cascade で一緒に消える */
export const deleteOidcClient = safeAuthAction
  .metadata({ actionName: 'deleteOidcClient', role: 'admin' })
  .inputSchema(scDeleteOidcClient)
  .action(async ({ parsedInput: { clientId } }) => {
    await prisma.oauthClient.delete({ where: { clientId } })
    logger.info({ clientId }, 'deleteOidcClient')
    return { clientId }
  })
