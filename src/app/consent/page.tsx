import { auth, getActiveSession } from '@/lib/auth/auth'
import { CIMD_DISCOVERY_ID, cimdClientHost } from '@/lib/oauth/oauth-cimd'
import { isCimdClientEnabled } from '@/lib/oauth/oauth-cimd-policy'
import {
  buildSignedOAuthQuery,
  consentClientUri,
  parseConsentScopes,
  parseRequestedUserInfoClaims,
} from '@/lib/oauth/oauth-consent'
import { prisma } from '@/lib/prisma'
import { en } from '@/locale/lang-en'
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider'
import { type Metadata } from 'next'
import { FC } from 'react'
import { ConsentClient } from './client'

export const metadata: Metadata = {
  title: en.consent,
}

/**
 * OAuth Provider の同意画面。
 * oauth-provider が `consentPage` として認可要求の署名付きクエリを付けて遷移させてくる。
 * 未ログインの場合は proxy 側でサインイン画面へ送られるため、ここではセッションがある前提で描画する。
 */
const ConsentPage: FC<{
  searchParams: Promise<Record<string, string | string[] | undefined>>
}> = async ({ searchParams }) => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const item of Array.isArray(value) ? value : [value ?? '']) {
      params.append(key, item)
    }
  }
  const signedQuery = buildSignedOAuthQuery(params.toString())
  const query = new URLSearchParams(signedQuery)
  const clientId = query.get('client_id')
  if (
    !signedQuery ||
    !clientId ||
    !(await verifyOAuthQueryParams(signedQuery, (await auth.$context).secret)) ||
    !(await getActiveSession())
  ) {
    return <ConsentClient isValid={false} isUnverified={false} scopes={[]} claims={[]} />
  }

  // 認可時に解決済みのクライアントを表示する。同意画面の表示では文書を取得・登録しない。
  const client = await prisma.oauthClient.findUnique({
    where: { clientId },
    select: {
      userId: true,
      clientDiscoveryId: true,
      disabled: true,
      name: true,
      uri: true,
      icon: true,
      tos: true,
      policy: true,
    },
  })
  const isCimd = client?.clientDiscoveryId === CIMD_DISCOVERY_ID

  return (
    <ConsentClient
      isValid={!!client && !client.disabled && (!isCimd || isCimdClientEnabled(clientId))}
      isUnverified={client?.userId === null && !isCimd}
      cimdHost={isCimd ? cimdClientHost(clientId) : undefined}
      clientName={client?.name ?? undefined}
      clientUri={consentClientUri(client?.uri ?? undefined)}
      logoUri={isCimd ? undefined : consentClientUri(client?.icon ?? undefined)}
      tosUri={consentClientUri(client?.tos ?? undefined)}
      policyUri={consentClientUri(client?.policy ?? undefined)}
      scopes={parseConsentScopes(query.get('scope') ?? undefined)}
      claims={parseRequestedUserInfoClaims(query.get('claims') ?? undefined)}
    />
  )
}
export default ConsentPage
