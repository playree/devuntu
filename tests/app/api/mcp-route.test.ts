/**
 * MCP の入口(`/api/mcp`)を HTTP の形で通す。2025 系(initialize)と 2026-07-28(server/discover)の両方を受けること
 */

import { POST } from '@/app/api/mcp/route'
import { Client, StreamableHTTPClientTransport, type VersionNegotiationMode } from '@modelcontextprotocol/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { oauthAuth } from '../../helpers/resource-auth'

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

    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name)).toContain('ping')

    const result = await client.callTool({ name: 'ping', arguments: {} })
    expect(result.content).toEqual([{ type: 'text', text: 'pong: test@example.com' }])
  })

  it('Bearer が無ければ 401 で認可サーバーの探し方を返す', async () => {
    const res = await POST(new Request(MCP_URL, { method: 'POST', body: '{}' }))

    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toContain('resource_metadata=')
  })
})
