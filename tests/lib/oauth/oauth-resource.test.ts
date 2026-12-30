/**
 * MCP 向け OAuth アクセストークン(JWT)の検証
 *
 * JWT は DB に行が無いので、クライアントの無効化や利用者による許可の取り消しは検証時の参照でしか効かない。
 * 署名済み JWT と DPoP 証明を使い、公開 URL との照合、再利用防止、同意の確認を通す。
 */

import { MCP_RESOURCE, MCP_SCOPE } from '@/lib/auth/mcp-scope'
import { verifyMcpAccessToken } from '@/lib/oauth/oauth-resource'
import { prisma } from '@/lib/prisma'
import { deriveDpopAth, deriveDpopJkt } from 'better-auth/oauth2'
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const reservations = new Set<string>()

vi.mock('@/lib/auth/auth', () => ({
  auth: {
    $context: Promise.resolve({
      internalAdapter: {
        reserveVerificationValue: async ({ identifier }: { identifier: string }) => {
          if (reservations.has(identifier)) {
            return false
          }
          reservations.add(identifier)
          return true
        },
      },
    }),
  },
}))
vi.mock('@/lib/prisma', async () =>
  (await import('../../helpers/prisma')).mockPrisma({ oauthClient: ['findUnique'], user: ['findUnique'] }),
)

const iat = 1_700_000_000
const user = { id: 'u1', name: '開発者', email: 'dev@example.com', role: null }

const issuer = new URL('/api/auth', MCP_RESOURCE).toString()
const signingKeys = await generateKeyPair('ES256')
const proofKeys = await generateKeyPair('ES256')
const proofJwk = await exportJWK(proofKeys.publicKey)
const binding = { jkt: await deriveDpopJkt(proofJwk) }

const signToken = (override: Partial<JWTPayload> = {}) =>
  new SignJWT({
    iss: issuer,
    sub: user.id,
    azp: 'client-1',
    aud: MCP_RESOURCE,
    scope: MCP_SCOPE,
    iat,
    exp: Math.floor(Date.now() / 1000) + 60,
    ...override,
  })
    .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
    .sign(signingKeys.privateKey)

const signProof = async (token: string, override: Partial<JWTPayload> = {}) =>
  new SignJWT({
    htm: 'POST',
    htu: MCP_RESOURCE,
    ath: await deriveDpopAth(token),
    iat: Math.floor(Date.now() / 1000),
    jti: crypto.randomUUID(),
    ...override,
  })
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: proofJwk })
    .sign(proofKeys.privateKey)

const resourceRequest = (token: string, proof?: string) =>
  new Request('http://internal.example.test/api/mcp', {
    method: 'POST',
    headers: proof ? { Authorization: `DPoP ${token}`, DPoP: proof } : { Authorization: `Bearer ${token}` },
  })

/** 検証が select している形のクライアント行。oauthconsents は where を満たした同意だけが入る */
const givenClient = (override: Record<string, unknown> = {}) => {
  vi.mocked(prisma.oauthClient.findUnique).mockResolvedValue({
    disabled: false,
    skipConsent: false,
    oauthconsents: [{ id: 'consent-1' }],
    ...override,
  } as never)
}

beforeEach(async () => {
  vi.clearAllMocks()
  reservations.clear()
  const jwk = await exportJWK(signingKeys.publicKey)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ keys: [jwk] })),
  )
  vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...user, banned: false, twoFactorEnabled: true } as never)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('verifyMcpAccessToken', () => {
  it('同意が残っていれば通す', async () => {
    givenClient()
    expect(await verifyMcpAccessToken(resourceRequest(await signToken()))).toMatchObject({
      ok: true,
      auth: { user, scopes: [MCP_SCOPE], kind: 'oauth', clientId: 'client-1', readOnly: false },
    })
  })

  it('同意はトークンの iat 以前に作られたものに限って引く(再許可後に取り消し前のトークンを通さない)', async () => {
    givenClient()
    await verifyMcpAccessToken(resourceRequest(await signToken()))
    expect(vi.mocked(prisma.oauthClient.findUnique).mock.calls[0][0]).toMatchObject({
      where: { clientId: 'client-1' },
      select: { oauthconsents: { where: { userId: user.id, createdAt: { lte: new Date(iat * 1000) } } } },
    })
  })

  it('許可を取り消した後(該当する同意が無い)は拒否する', async () => {
    givenClient({ oauthconsents: [] })
    expect(await verifyMcpAccessToken(resourceRequest(await signToken()))).toEqual({
      ok: false,
      error: 'invalid_token',
    })
  })

  it('skipConsent が未設定(null)のクライアントは同意を確認する', async () => {
    givenClient({ skipConsent: null, oauthconsents: [] })
    expect(await verifyMcpAccessToken(resourceRequest(await signToken()))).toEqual({
      ok: false,
      error: 'invalid_token',
    })
  })

  it('同意画面を省略するクライアントは同意行が無くても通す', async () => {
    givenClient({ skipConsent: true, oauthconsents: [] })
    expect(await verifyMcpAccessToken(resourceRequest(await signToken()))).toMatchObject({ ok: true })
  })

  it('無効化したクライアントのトークンは拒否する', async () => {
    givenClient({ disabled: true })
    expect(await verifyMcpAccessToken(resourceRequest(await signToken()))).toEqual({
      ok: false,
      error: 'invalid_token',
    })
  })

  it('削除したクライアントのトークンは拒否する', async () => {
    vi.mocked(prisma.oauthClient.findUnique).mockResolvedValue(null)
    expect(await verifyMcpAccessToken(resourceRequest(await signToken()))).toEqual({
      ok: false,
      error: 'invalid_token',
    })
  })

  it('BAN されたユーザーのトークンは拒否する', async () => {
    givenClient()
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...user, banned: true } as never)
    expect(await verifyMcpAccessToken(resourceRequest(await signToken()))).toEqual({
      ok: false,
      error: 'invalid_token',
    })
  })

  it('2FA 必須の運用で、2FA を設定していないユーザーのトークンは拒否する', async () => {
    givenClient()
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...user, banned: false, twoFactorEnabled: false } as never)
    expect(await verifyMcpAccessToken(resourceRequest(await signToken()))).toEqual({
      ok: false,
      error: 'invalid_token',
    })
  })

  it.each([
    ['iat', { iat: undefined }],
    ['sub', { sub: undefined }],
    ['azp', { azp: undefined }],
  ])('%s が無いトークンは DB を引かずに拒否する', async (_, override) => {
    expect(await verifyMcpAccessToken(resourceRequest(await signToken(override)))).toEqual({
      ok: false,
      error: 'invalid_token',
    })
    expect(prisma.oauthClient.findUnique).not.toHaveBeenCalled()
  })

  it('mcp スコープが無ければ insufficient_scope', async () => {
    expect(await verifyMcpAccessToken(resourceRequest(await signToken({ scope: 'openid' })))).toEqual({
      ok: false,
      error: 'insufficient_scope',
    })
  })

  it('署名検証に失敗したら invalid_token', async () => {
    expect(await verifyMcpAccessToken(resourceRequest('not-a-jwt'))).toEqual({ ok: false, error: 'invalid_token' })
  })

  it('DPoP 証明の htu を公開 URL と照合し、同じ証明を再検証せずに heartbeat を継続する', async () => {
    givenClient()
    const token = await signToken({ cnf: binding })
    const result = await verifyMcpAccessToken(resourceRequest(token, await signProof(token)))

    expect(result).toMatchObject({ ok: true })
    if (result.ok) {
      expect(await result.reverify?.()).toBe(true)
      givenClient({ disabled: true })
      expect(await result.reverify?.()).toBe(false)
    }
    expect(reservations.size).toBe(1)
  })

  it('DPoP で縛られたトークンを Bearer で提示すると拒否する', async () => {
    const token = await signToken({ cnf: binding })
    expect(await verifyMcpAccessToken(resourceRequest(token))).toEqual({ ok: false, error: 'invalid_token' })
    expect(prisma.oauthClient.findUnique).not.toHaveBeenCalled()
  })

  it('HTTP メソッドが証明と一致しない場合は拒否する', async () => {
    const token = await signToken({ cnf: binding })
    const proof = await signProof(token, { htm: 'GET' })
    expect(await verifyMcpAccessToken(resourceRequest(token, proof))).toEqual({
      ok: false,
      error: 'invalid_dpop_proof',
    })
  })

  it('DPoP 証明を同時に提示しても一方だけを受け付ける', async () => {
    givenClient()
    const token = await signToken({ cnf: binding })
    const proof = await signProof(token)
    const results = await Promise.all([
      verifyMcpAccessToken(resourceRequest(token, proof)),
      verifyMcpAccessToken(resourceRequest(token, proof)),
    ])
    expect(results.filter((result) => result.ok)).toHaveLength(1)
    expect(results).toContainEqual({ ok: false, error: 'invalid_dpop_proof' })
  })

  it('CIMD のホストが許可対象から外れると発行済みトークンの heartbeat も止まる', async () => {
    vi.stubEnv('OIDC_CIMD_ENABLED', 'true')
    vi.stubEnv('OIDC_CIMD_ALLOWED_HOSTS', 'client.example.test')
    givenClient({ clientDiscoveryId: 'cimd' })
    const token = await signToken({ azp: 'https://client.example.test/metadata.json' })
    const result = await verifyMcpAccessToken(resourceRequest(token))

    expect(result).toMatchObject({ ok: true })
    vi.stubEnv('OIDC_CIMD_ALLOWED_HOSTS', 'another.example.test')
    if (result.ok) {
      expect(await result.reverify?.()).toBe(false)
    }
    expect(await verifyMcpAccessToken(resourceRequest(token))).toEqual({ ok: false, error: 'invalid_token' })
  })
})
