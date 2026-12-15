import { listAgentDelegations } from '@/lib/agent/agent-proxy'
import { isAgentToken, verifyAgentToken } from '@/lib/agent/agent-token'
import { MCP_SCOPE } from '@/lib/auth/mcp-scope'
import { logger } from '@/lib/logger'
import { createDevuntuMcpServer } from '@/lib/mcp/mcp-server'
import { loadMcpSkills } from '@/lib/mcp/mcp-skills-extension'
import { isMcpToken, verifyMcpToken } from '@/lib/mcp/mcp-token'
import { MCP_RESOURCE_METADATA_URL } from '@/lib/oauth/oauth-metadata'
import {
  parseBearerToken,
  verifyMcpAccessToken,
  type ResourceAuth,
  type ResourceAuthError,
} from '@/lib/oauth/oauth-resource'
import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
  type AuthInfo,
} from '@modelcontextprotocol/server'

/**
 * MCP サーバーの入口。
 *
 * 未認証のクライアントには RFC 9728 の `resource_metadata` を返し、そこから
 * 認可サーバーのメタデータ → 動的クライアント登録 → 認可フローへ進めるようにする。
 * 認可済みのリクエストは MCP プロトコル(Streamable HTTP)のハンドラへ委譲する。
 *
 * Bearer には3種類あり、接頭辞を持つ長期トークン(AIエージェント用の `devuntu_agent_`、
 * ユーザーが自分で発行する `devuntu_pat_`)は認可フローを踏まずに使える。接頭辞を持たない
 * ものは OAuth のアクセストークン(JWT)として検証する。いずれも検証後は同じ `ResourceAuth`
 * になるので以降は共通。
 */

/**
 * RFC 6750 のチャレンジ。resource_metadata でクライアントに認可サーバーの探し方を教える。
 * スキームとパラメータは空白区切り、パラメータ同士はカンマ区切りにする。
 */
const challenge = (error?: ResourceAuthError) => {
  const params = [
    `resource_metadata="${MCP_RESOURCE_METADATA_URL}"`,
    ...(error ? [`error="${error}"`] : []),
    ...(error === 'insufficient_scope' ? [`scope="${MCP_SCOPE}"`] : []),
  ]
  return `Bearer ${params.join(', ')}`
}

const unauthorized = (error?: ResourceAuthError) =>
  Response.json(
    { error: error ?? 'invalid_token' },
    {
      status: error === 'insufficient_scope' ? 403 : 401,
      headers: { 'WWW-Authenticate': challenge(error), 'Cache-Control': 'no-store' },
    },
  )

/** 接頭辞でトークンの種類を見分けて検証する */
const verifyToken = (token: string) =>
  isAgentToken(token)
    ? verifyAgentToken(token)
    : isMcpToken(token)
      ? verifyMcpToken(token)
      : verifyMcpAccessToken(token)

/** 検証済みの認可情報を SDK の `authInfo` に載せてサーバーの生成まで運ぶためのキー */
const AUTH_KEY = 'devuntu'

const toAuthInfo = (token: string, auth: ResourceAuth): AuthInfo => ({
  token,
  clientId: auth.clientId,
  scopes: auth.scopes,
  extra: { [AUTH_KEY]: { auth, token } },
})

/** SDK のハンドラを通さずに返す JSON-RPC のエラー。どのリクエストへの応答か特定しないので `id` は null */
const jsonRpcError = (status: number, code: number, message: string) =>
  Response.json(
    { jsonrpc: '2.0', error: { code, message }, id: null },
    { status, headers: { 'Cache-Control': 'no-store' } },
  )

/**
 * プロトコル 2026-07-28(`server/discover` と、リクエストごとの `_meta` の封筒)の経路。
 * サーバーはリクエストごとに `createDevuntuMcpServer` で作り、認可情報は `authInfo` から受け取る。
 * 2025 系は `serveLegacy` が受けるので、ここでは受けない
 */
const modernHandler = createMcpHandler(
  async ({ authInfo }) => {
    const extra = authInfo?.extra?.[AUTH_KEY] as { auth: ResourceAuth; token: string } | undefined
    if (!extra) {
      throw new Error('mcp request without verified auth')
    }
    // イベントの購読(push)は長く続くので、heartbeat ごとにトークンを検証し直す
    return createDevuntuMcpServer(extra.auth, {
      protocolEra: 'modern',
      events: { reverify: async () => (await verifyToken(extra.token)).ok },
      skills: await loadMcpSkills(),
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
const serveLegacy = async (request: Request, auth: ResourceAuth): Promise<Response> => {
  const server = createDevuntuMcpServer(auth, { skills: await loadMcpSkills() })
  // ステートレストランスポートはリクエストごとに新規生成する必要がある
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(request)
}

const handler = async (request: Request) => {
  const token = parseBearerToken(request.headers.get('authorization'))
  if (!token) {
    return unauthorized()
  }

  const result = await verifyToken(token)
  if (!result.ok) {
    return unauthorized(result.error)
  }

  if (request.method !== 'POST') {
    return jsonRpcError(405, -32000, 'Method not allowed')
  }

  // 委任されたツールだけを出すため、エージェントの接続には今の委任を載せる(実行時にも判定し直す)
  const auth =
    result.auth.kind === 'agent'
      ? { ...result.auth, delegations: await listAgentDelegations(result.auth.user.id) }
      : result.auth

  try {
    return (await isLegacyRequest(request))
      ? await serveLegacy(request, auth)
      : await modernHandler.fetch(request, { authInfo: toAuthInfo(token, auth) })
  } catch (e) {
    logger.error({ error: e instanceof Error ? e.message : e }, 'mcp request failed')
    return jsonRpcError(500, -32603, 'Internal server error')
  }
}

export const GET = handler
export const POST = handler
