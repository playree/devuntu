import { listAgentDelegations } from '@/lib/agent/agent-proxy'
import { isAgentToken, verifyAgentToken } from '@/lib/agent/agent-token'
import { MCP_SCOPE } from '@/lib/auth/mcp-scope'
import { nowDate } from '@/lib/day'
import { envu } from '@/lib/env-util'
import { logger } from '@/lib/logger'
import { loadMcpApps } from '@/lib/mcp/mcp-apps'
import type { EventDelivery } from '@/lib/mcp/mcp-events'
import { createDevuntuMcpServer } from '@/lib/mcp/mcp-server'
import { loadMcpSkills } from '@/lib/mcp/mcp-skills-extension'
import { isMcpToken, verifyMcpToken } from '@/lib/mcp/mcp-token'
import { MCP_RESOURCE_METADATA_URL } from '@/lib/oauth/oauth-metadata'
import { verifyMcpAccessToken, type ResourceAuth, type ResourceAuthError } from '@/lib/oauth/oauth-resource'
import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
  type AuthInfo,
} from '@modelcontextprotocol/server'
import { DPOP_SIGNING_ALGORITHMS, parseAccessTokenAuthorization } from 'better-auth/oauth2'

/**
 * MCP サーバーの入口。
 *
 * 未認証のクライアントには RFC 9728 の `resource_metadata` を返し、そこから
 * 認可サーバーのメタデータ → CIMD / DCR → 認可フローへ進めるようにする。
 * 認可済みのリクエストは MCP プロトコル(Streamable HTTP)のハンドラへ委譲する。
 *
 * Bearer には3種類あり、接頭辞を持つ長期トークン(AIエージェント用の `devuntu_agent_`、
 * ユーザーが自分で発行する `devuntu_pat_`)は認可フローを踏まずに使える。接頭辞を持たない
 * ものは OAuth のアクセストークン(JWT)として検証する。OAuth は DPoP での提示も受け付ける。
 */

/**
 * RFC 6750 のチャレンジ。resource_metadata でクライアントに認可サーバーの探し方を教える。
 * スキームとパラメータは空白区切り、パラメータ同士はカンマ区切りにする。
 */
const challenge = (usesDpop: boolean, error?: ResourceAuthError) => {
  const dpopChallenge = `DPoP algs="${DPOP_SIGNING_ALGORITHMS.join(' ')}"`
  if (usesDpop) {
    return [
      dpopChallenge,
      ...(error ? [`error="${error}"`] : []),
      ...(error === 'insufficient_scope' ? [`scope="${MCP_SCOPE}"`] : []),
    ].join(', ')
  }

  const bearerParams = [
    `resource_metadata="${MCP_RESOURCE_METADATA_URL}"`,
    ...(error ? [`error="${error}"`] : []),
    ...(error === 'insufficient_scope' ? [`scope="${MCP_SCOPE}"`] : []),
  ]
  const bearerChallenge = `Bearer ${bearerParams.join(', ')}`
  return error === 'insufficient_scope' ? bearerChallenge : `${bearerChallenge}, ${dpopChallenge}`
}

const unauthorized = (error?: ResourceAuthError, usesDpop = false) =>
  Response.json(
    { error: error ?? 'invalid_token' },
    {
      status: error === 'insufficient_scope' ? 403 : 401,
      headers: { 'WWW-Authenticate': challenge(usesDpop, error), 'Cache-Control': 'no-store' },
    },
  )

/** 検証済みの認可情報を SDK の `authInfo` に載せてサーバーの生成まで運ぶためのキー */
const AUTH_KEY = 'devuntu'

type VerifiedAuth = {
  auth: ResourceAuth
  /** トークンの検証を始めた時刻 */
  authorizedAt: Date
  reverify?: () => Promise<boolean>
}

const toAuthInfo = (token: string, verified: VerifiedAuth): AuthInfo => ({
  token,
  clientId: verified.auth.clientId,
  scopes: verified.auth.scopes,
  extra: { [AUTH_KEY]: verified },
})

/** SDK のハンドラを通さずに返す JSON-RPC のエラー。どのリクエストへの応答か特定しないので `id` は null */
const jsonRpcError = (status: number, code: number, message: string) =>
  Response.json(
    { jsonrpc: '2.0', error: { code, message }, id: null },
    { status, headers: { 'Cache-Control': 'no-store' } },
  )

/** MCP Events の webhook 配送。管理者が有効にしたときだけ使わせる */
const webhookDelivery = (): EventDelivery[] => (envu.server.MCP_EVENTS_WEBHOOK_ENABLED ? ['webhook'] : [])

/**
 * プロトコル 2026-07-28(`server/discover` と、リクエストごとの `_meta` の封筒)の経路。
 * サーバーはリクエストごとに `createDevuntuMcpServer` で作り、認可情報は `authInfo` から受け取る。
 * 2025 系は `serveLegacy` が受けるので、ここでは受けない
 */
const modernHandler = createMcpHandler(
  async ({ authInfo }) => {
    const extra = authInfo?.extra?.[AUTH_KEY] as VerifiedAuth | undefined
    if (!extra) {
      throw new Error('mcp request without verified auth')
    }
    // イベントの購読(push)は長く続くので、heartbeat の間隔で、長期トークンは各イベントの送信前にも検証し直す
    return createDevuntuMcpServer(extra.auth, {
      protocolEra: 'modern',
      events: extra.reverify
        ? {
            reverify: extra.reverify,
            authorizedAt: extra.authorizedAt,
            delivery: ['poll', 'push', ...webhookDelivery()],
          }
        : undefined,
      skills: await loadMcpSkills(),
      apps: await loadMcpApps(),
    })
  },
  {
    legacy: 'reject',
    onerror: (err) => logger.warn({ err }, 'mcp request rejected'),
    logger: {
      warn: (...args) => logger.warn({ err: args.find((arg) => arg instanceof Error), args }, 'mcp sdk warning'),
    },
  },
)

/**
 * 2025 系(`initialize` で始まる)の経路。セッションを持たず応答は JSON 1 本にする
 */
const serveLegacy = async (request: Request, { auth, authorizedAt }: VerifiedAuth): Promise<Response> => {
  const delivery = webhookDelivery()
  const server = createDevuntuMcpServer(auth, {
    events: delivery.length > 0 ? { delivery, authorizedAt } : undefined,
    skills: await loadMcpSkills(),
  })
  // ステートレストランスポートはリクエストごとに新規生成する必要がある
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(request)
}

const handler = async (request: Request) => {
  const authorization = parseAccessTokenAuthorization(request.headers.get('authorization'))
  if (!authorization?.token || authorization.scheme === 'Unknown') {
    return unauthorized()
  }

  const { token, scheme } = authorization
  const verifyLongLivedToken = isAgentToken(token) ? verifyAgentToken : isMcpToken(token) ? verifyMcpToken : undefined
  const usesDpop = scheme === 'DPoP'
  if (usesDpop && verifyLongLivedToken) {
    return unauthorized('invalid_token', true)
  }
  const authorizedAt = nowDate()
  const result = verifyLongLivedToken ? await verifyLongLivedToken(token) : await verifyMcpAccessToken(request)
  if (!result.ok) {
    return unauthorized(result.error, usesDpop)
  }

  if (request.method !== 'POST') {
    return jsonRpcError(405, -32000, 'Method not allowed')
  }

  // 委任されたツールだけを出すため、エージェントの接続には今の委任を載せる(実行時にも判定し直す)
  const auth =
    result.auth.kind === 'agent'
      ? { ...result.auth, delegations: await listAgentDelegations(result.auth.user.id) }
      : result.auth
  const reverify = verifyLongLivedToken ? async () => (await verifyLongLivedToken(token)).ok : result.reverify
  const verified = { auth, authorizedAt, reverify }

  try {
    return (await isLegacyRequest(request))
      ? await serveLegacy(request, verified)
      : await modernHandler.fetch(request, { authInfo: toAuthInfo(token, verified) })
  } catch (e) {
    logger.error({ error: e instanceof Error ? e.message : e }, 'mcp request failed')
    return jsonRpcError(500, -32603, 'Internal server error')
  }
}

export const GET = handler
export const POST = handler
