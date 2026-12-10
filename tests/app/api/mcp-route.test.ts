/**
 * MCP の入口(`/api/mcp`)を HTTP の形で通す。2025 系(initialize)と 2026-07-28(server/discover)の両方を受けること
 */

import { GET, POST } from '@/app/api/mcp/route'
import { listAgentDelegations } from '@/lib/agent/agent-proxy'
import { verifyAgentToken } from '@/lib/agent/agent-token'
import { Client, StreamableHTTPClientTransport, type VersionNegotiationMode } from '@modelcontextprotocol/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentAuth, oauthAuth } from '../../helpers/resource-auth'

vi.mock('@/lib/agent/agent-proxy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/agent-proxy')>()),
  listAgentDelegations: vi.fn(async () => []),
}))

vi.mock('@/lib/agent/agent-token', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/agent-token')>()),
  verifyAgentToken: vi.fn(async () => ({ ok: true, auth: agentAuth() })),
}))

vi.mock('@/lib/oauth/oauth-resource', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/oauth/oauth-resource')>()),
  verifyMcpAccessToken: vi.fn(async () => ({ ok: true, auth: oauthAuth() })),
}))

const MCP_URL = 'http://localhost:3000/api/mcp'

const connect = async (mode: VersionNegotiationMode) => {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: (url, init) => POST(new Request(url, init)),
    requestInit: { headers: { Authorization: 'Bearer test-jwt' } },
  })
  const client = new Client({ name: 'test-client', version: '1.0.0' }, { versionNegotiation: { mode } })
  await client.connect(transport)
  return client
}

const clients: Client[] = []

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
})

describe('/api/mcp', () => {
  it.each([
    ['2025 系(initialize)', 'legacy' as const, 'legacy'],
    ['2026-07-28(server/discover)', { pin: '2026-07-28' }, 'modern'],
  ])('%s のクライアントがツールを呼べる', async (_, mode, era) => {
    const client = await connect(mode)
    clients.push(client)

    expect(client.getProtocolEra()).toBe(era)
    expect(client.getServerVersion()?.name).toBe('devuntu')
    // 一覧の変化を知らせないので、2026-07-28 の subscriptions/listen を張りっぱなしにさせない
    expect(client.getServerCapabilities()?.tools?.listChanged).toBe(false)
    // イベントの購読(push)は 2026-07-28 の接続でだけ出す(2025 系の応答は JSON 1 本で流せない)
    expect(client.getServerCapabilities()?.extensions?.['io.modelcontextprotocol/events']).toEqual(
      era === 'modern' ? {} : undefined,
    )

    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name)).toContain('ping')

    const result = await client.callTool({ name: 'ping', arguments: {} })
    expect(result.content).toEqual([{ type: 'text', text: 'pong: test@example.com' }])
  })

  it('2025 系の応答は SSE ではなく JSON 1 本で返す', async () => {
    const res = await POST(
      new Request(MCP_URL, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-jwt',
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'test-client', version: '1.0.0' },
          },
        }),
      }),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toContain('application/json')
    expect((await res.json()).result.serverInfo.name).toBe('devuntu')
  })

  it('2025 系の GET(通知用 SSE の確立)は 405', async () => {
    const res = await GET(new Request(MCP_URL, { headers: { Authorization: 'Bearer test-jwt' } }))

    expect(res.status).toBe(405)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed' },
      id: null,
    })
  })

  it('エージェントの GET はトークンを検証し、委任を照会せず 405 を返す', async () => {
    const token = 'devuntu_agent_test'
    const res = await GET(new Request(MCP_URL, { headers: { Authorization: `Bearer ${token}` } }))

    expect(res.status).toBe(405)
    expect(verifyAgentToken).toHaveBeenCalledWith(token)
    expect(listAgentDelegations).not.toHaveBeenCalled()
  })

  it('Bearer が無ければ 401 で認可サーバーの探し方を返す', async () => {
    const res = await POST(new Request(MCP_URL, { method: 'POST', body: '{}' }))

    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toContain('resource_metadata=')
  })
})
