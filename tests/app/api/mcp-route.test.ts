/**
 * MCP の入口(`/api/mcp`)を HTTP の形で通す。2025 系(initialize)と 2026-07-28(server/discover)の両方を受けること
 */

import { GET, POST } from '@/app/api/mcp/route'
import { GET as getServerCard } from '@/app/api/mcp/server-card/route'
import { listAgentDelegations } from '@/lib/agent/agent-proxy'
import { verifyAgentToken } from '@/lib/agent/agent-token'
import { subscribeWebhook } from '@/lib/mcp/mcp-events-webhook'
import { MCP_SUPPORTED_PROTOCOL_VERSIONS } from '@/lib/mcp/mcp-server-card'
import { searchTicketsForMcp } from '@/lib/mcp/mcp-ticket'
import { verifyMcpToken } from '@/lib/mcp/mcp-token'
import { verifyMcpAccessToken } from '@/lib/oauth/oauth-resource'
import {
  Client,
  StreamableHTTPClientTransport,
  type ClientCapabilities,
  type VersionNegotiationMode,
} from '@modelcontextprotocol/client'
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import pkg from '../../../package.json'
import { agentAuth, oauthAuth, patAuth } from '../../helpers/resource-auth'

vi.mock('@/lib/agent/agent-proxy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/agent-proxy')>()),
  listAgentDelegations: vi.fn(async () => []),
}))

vi.mock('@/lib/agent/agent-token', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/agent-token')>()),
  verifyAgentToken: vi.fn(async () => ({ ok: true, auth: agentAuth() })),
}))

vi.mock('@/lib/mcp/mcp-events-webhook', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/mcp/mcp-events-webhook')>()
  return { ...original, subscribeWebhook: vi.fn(original.subscribeWebhook) }
})

vi.mock('@/lib/mcp/mcp-ticket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/mcp-ticket')>()),
  searchTicketsForMcp: vi.fn(async () => []),
}))

vi.mock('@/lib/mcp/mcp-token', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/mcp-token')>()),
  verifyMcpToken: vi.fn(async () => ({ ok: true, auth: patAuth() })),
}))

vi.mock('@/lib/oauth/oauth-resource', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/oauth/oauth-resource')>()),
  verifyMcpAccessToken: vi.fn(async () => ({ ok: true, auth: oauthAuth(), reverify: async () => true })),
}))

/** CI ではテストがビルドより先なので、画面の HTML はダミーを使う */
vi.mock('@/lib/mcp/mcp-apps', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/mcp-apps')>()),
  loadMcpApps: vi.fn(async () => ({
    ticket: { html: '<html>ticket</html>', uri: 'ui://devuntu/ticket/1.html' },
    wiki: { html: '<html>wiki</html>', uri: 'ui://devuntu/wiki/1.html' },
    board: { html: '<html>board</html>', uri: 'ui://devuntu/board/1.html' },
  })),
}))

const UI_EXTENSION = 'io.modelcontextprotocol/ui'

const MCP_URL = 'http://localhost:3000/api/mcp'

type JsonRpcResult = { result?: Record<string, unknown> }

/** `onResponse` には JSON で返った応答の本文を渡す(SSE の応答は渡さない) */
const connect = async (
  mode: VersionNegotiationMode,
  {
    token = 'test-jwt',
    capabilities,
    onResponse,
  }: {
    token?: string
    capabilities?: ClientCapabilities
    onResponse?: (method: string, body: JsonRpcResult) => void
  } = {},
) => {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: async (url, init) => {
      const res = await POST(new Request(url, init))
      if (
        onResponse &&
        typeof init?.body === 'string' &&
        res.headers.get('Content-Type')?.includes('application/json')
      ) {
        const { method } = JSON.parse(init.body) as { method?: string }
        if (method) {
          onResponse(method, await res.clone().json())
        }
      }
      return res
    },
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  })
  const client = new Client({ name: 'test-client', version: '1.0.0' }, { versionNegotiation: { mode }, capabilities })
  await client.connect(transport)
  return client
}

const clients: Client[] = []

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
  vi.clearAllMocks()
})

describe('/api/mcp', () => {
  it.each([
    ['2025 系(initialize)', 'legacy' as const, 'legacy'],
    ['2026-07-28(server/discover)', { pin: '2026-07-28' }, 'modern'],
  ])('%s のクライアントがツールを呼べる', async (_, mode, era) => {
    const client = await connect(mode)
    clients.push(client)

    expect(client.getProtocolEra()).toBe(era)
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

  describe('MCP Events の webhook', () => {
    const era = [
      ['2025 系', 'legacy' as const, []],
      ['2026-07-28', { pin: '2026-07-28' }, ['poll', 'push']],
    ] as const

    /** 応答の宣言をそのまま見る(クライアントの型に無い `capabilities.events` を含む) */
    const connectRaw = async (mode: VersionNegotiationMode) => {
      let capabilities: Record<string, unknown> | undefined
      const client = await connect(mode, {
        onResponse: (method, { result }) => {
          if (method === 'initialize' || method === 'server/discover') {
            capabilities = result?.capabilities as Record<string, unknown>
          }
        },
      })
      clients.push(client)
      return { client, capabilities }
    }

    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it.each(era)('%s: 既定では宣言せず、購読も受けない', async (_, mode, delivery) => {
      const { client, capabilities } = await connectRaw(mode)
      expect(capabilities).toBeDefined()
      expect(capabilities).not.toHaveProperty('events')
      if (delivery.length > 0) {
        const { events } = await client.request({ method: 'events/list', params: {} }, z.any())
        expect(events[0].delivery).toEqual(delivery)
      } else {
        await expect(client.request({ method: 'events/list', params: {} }, z.any())).rejects.toThrow()
      }
      await expect(
        client.request({ method: 'events/subscribe', params: { name: 'ticket.activity' } }, z.any()),
      ).rejects.toThrow()
    })

    it.each(era)('%s: 有効なら、両方の形で宣言して購読を受ける', async (_, mode, delivery) => {
      vi.stubEnv('MCP_EVENTS_WEBHOOK_ENABLED', 'true')
      const { client, capabilities } = await connectRaw(mode)
      expect(capabilities).toMatchObject({ events: {}, extensions: { 'io.modelcontextprotocol/events': {} } })
      const { events } = await client.request({ method: 'events/list', params: {} }, z.any())
      expect(events[0].delivery).toEqual([...delivery, 'webhook'])

      const params = {
        name: 'ticket.activity',
        delivery: { mode: 'webhook', url: 'http://receiver.example.com/', secret: 'whsec_x' },
      }
      await expect(client.request({ method: 'events/subscribe', params }, z.any())).rejects.toMatchObject({
        code: -32602,
      })
    })

    it.each(era)('%s: 購読の許可の時刻は、トークンを検証する前に取る', async (_, mode) => {
      vi.stubEnv('MCP_EVENTS_WEBHOOK_ENABLED', 'true')
      const client = await connect(mode, { token: 'devuntu_agent_test' })
      clients.push(client)
      const receivedAt = new Date('2026-12-30T00:00:00Z')
      vi.useFakeTimers({ now: receivedAt, toFake: ['Date'] })
      try {
        vi.mocked(verifyAgentToken).mockImplementationOnce(async () => {
          vi.setSystemTime(receivedAt.getTime() + 1000)
          return { ok: true, auth: agentAuth() }
        })
        vi.mocked(subscribeWebhook).mockResolvedValueOnce({
          resultType: 'complete',
          id: 'sub_1',
          refreshBefore: receivedAt.toISOString(),
          cursor: 'c',
          truncated: false,
        })
        const params = {
          name: 'ticket.activity',
          delivery: { mode: 'webhook', url: 'https://receiver.example.com/', secret: 'whsec_x' },
        }
        await client.request({ method: 'events/subscribe', params }, z.any())
        expect(vi.mocked(subscribeWebhook).mock.calls[0][2].authorizedAt).toEqual(receivedAt)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it.each([
    ['2025 系', 'legacy' as const],
    ['2026-07-28', { pin: '2026-07-28' }],
  ])('%s の接続で、読み取り専用のトークンに書き込むツールを使わせない', async (_, mode) => {
    vi.mocked(verifyMcpToken).mockImplementation(async () => ({ ok: true, auth: patAuth({ readOnly: true }) }))
    try {
      const client = await connect(mode, { token: 'devuntu_pat_test' })
      clients.push(client)

      const { tools } = await client.listTools()
      expect(tools.map((tool) => tool.name)).toContain('search_tickets')
      expect(tools.filter((tool) => !tool.annotations?.readOnlyHint)).toEqual([])

      await client.callTool({ name: 'search_tickets', arguments: {} })
      expect(searchTicketsForMcp).toHaveBeenCalledOnce()
      await expect(client.callTool({ name: 'create_ticket', arguments: {} })).rejects.toThrow('not found')
    } finally {
      vi.mocked(verifyMcpToken).mockImplementation(async () => ({ ok: true, auth: patAuth() }))
    }
  })

  it('2025 系と 2026-07-28 の skills/list は同じスキルを返し、キャッシュ指定は 2026-07-28 にだけ載せる', async () => {
    const legacy = await connect('legacy')
    const modern = await connect({ pin: '2026-07-28' })
    clients.push(legacy, modern)

    const legacyList = await new SkillsClient(legacy).list()
    const modernList = await new SkillsClient(modern).list()

    expect(legacyList.skills.map((skill) => skill.uri)).toEqual(['skill://markdown-design-doc/SKILL.md'])
    expect(modernList.skills).toEqual(legacyList.skills)
    expect(legacyList).not.toHaveProperty('ttlMs')
    expect(modernList).toMatchObject({ ttlMs: 300000, cacheScope: 'private' })
  })

  it.each([
    ['2026-07-28 の OAuth', { pin: '2026-07-28' }, 'test-jwt', true],
    ['2026-07-28 の PAT', { pin: '2026-07-28' }, 'devuntu_pat_test', true],
    ['2026-07-28 のエージェント', { pin: '2026-07-28' }, 'devuntu_agent_test', false],
    ['2025 系の OAuth', 'legacy' as const, 'test-jwt', false],
    ['2025 系の PAT', 'legacy' as const, 'devuntu_pat_test', false],
    ['2025 系のエージェント', 'legacy' as const, 'devuntu_agent_test', false],
  ])('MCP Apps の拡張と _meta.ui は 2026-07-28 の人間の経路でだけ付く(%s)', async (_, mode, token, expected) => {
    const client = await connect(mode, { token })
    clients.push(client)

    expect(client.getServerCapabilities()?.extensions?.[UI_EXTENSION]).toEqual(expected ? {} : undefined)
    const { tools } = await client.listTools()
    expect(tools.every(({ _meta }) => (_meta?.ui !== undefined) === expected)).toBe(true)
    expect(tools.some(({ name }) => name === 'show_board')).toBe(expected)

    const read = client.readResource({ uri: 'ui://devuntu/ticket/old.html' })
    if (expected) {
      expect((await read).contents[0]).toMatchObject({ text: '<html>ticket</html>' })
    } else {
      await expect(read).rejects.toThrow()
    }
  })

  it('tools/list はクライアントの UI の対応能力によらず同じで、結果は content だけを返す', async () => {
    const lists: unknown[] = []
    const capabilities = { extensions: { [UI_EXTENSION]: { mimeTypes: ['text/html;profile=mcp-app'] } } }
    for (const options of [{}, { capabilities }]) {
      const client = await connect(
        { pin: '2026-07-28' },
        {
          ...options,
          onResponse: (method, body) => method === 'tools/list' && lists.push(body.result),
        },
      )
      clients.push(client)
      await client.listTools()

      const result = await client.callTool({ name: 'ping', arguments: {} })
      expect(result.content).toEqual([{ type: 'text', text: 'pong: test@example.com' }])
      expect(result).not.toHaveProperty('structuredContent')
    }
    expect(lists).toHaveLength(2)
    expect(lists[1]).toEqual(lists[0])
    expect((lists[0] as { tools: object[] }).tools.every((tool) => !('outputSchema' in tool))).toBe(true)
  })

  it.each([
    ['OAuth', 'test-jwt'],
    ['エージェントトークン', 'devuntu_agent_test'],
    ['PAT', 'devuntu_pat_test'],
  ])('2026-07-28 の server/discover と Server Card は同じ name を返す(%s)', async (_, token) => {
    const card = await getServerCard(new Request(`${MCP_URL}/server-card`)).json()
    const client = await connect({ pin: '2026-07-28' }, { token })
    clients.push(client)

    expect(card.name).toBe('localhost/devuntu')
    expect(client.getServerVersion()?.name).toBe(card.name)
  })

  it('2026-07-28 の server/discover と tools/list に、利用者ごとのキャッシュ指定とサーバーのメタデータを載せる', async () => {
    const results = new Map<string, Record<string, unknown> | undefined>()
    const client = await connect(
      { pin: '2026-07-28' },
      { onResponse: (method, body) => results.set(method, body.result) },
    )
    clients.push(client)
    await client.listTools()

    for (const method of ['server/discover', 'tools/list']) {
      expect(results.get(method)).toMatchObject({ ttlMs: 300000, cacheScope: 'private' })
    }
    // Server Card に載せる版の一覧が、実際に受ける版(2026 系は discover、2025 系は SDK の定数)と一致する
    const discovered = results.get('server/discover')?.supportedVersions as string[]
    expect(MCP_SUPPORTED_PROTOCOL_VERSIONS.filter((version) => version >= '2026')).toEqual(discovered)
    expect(client.getServerVersion()).toMatchObject({
      title: 'Devuntu',
      version: pkg.version,
      websiteUrl: 'http://localhost:3000/',
      icons: [
        { src: 'http://localhost:3000/icon-192.png', mimeType: 'image/png', sizes: ['192x192'] },
        { src: 'http://localhost:3000/icon-512.png', mimeType: 'image/png', sizes: ['512x512'] },
      ],
    })
  })

  it('2025 系の応答にはキャッシュ指定を載せない', async () => {
    const results = new Map<string, Record<string, unknown> | undefined>()
    const client = await connect('legacy', { onResponse: (method, body) => results.set(method, body.result) })
    clients.push(client)
    await client.listTools()

    expect(results.get('tools/list')).not.toHaveProperty('ttlMs')
    expect(client.getServerVersion()?.version).toBe(pkg.version)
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

  /** スクリプトから直接呼ぶ形。`docs/api/index.md` と `docs/guide/ai.md` で案内している */
  const callDirectly = (body: object, headers: Record<string, string> = {}) =>
    POST(
      new Request(MCP_URL, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer devuntu_pat_test',
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
      }),
    )

  it('initialize 無しの tools/call と tools/list に JSON 1 本で返す', async () => {
    const called = await callDirectly({ method: 'tools/call', params: { name: 'ping', arguments: {} } })
    expect(called.status).toBe(200)
    expect(called.headers.get('Content-Type')).toContain('application/json')
    expect(await called.json()).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: 'pong: test@example.com' }] },
    })

    const listed = await callDirectly({ method: 'tools/list' })
    expect(listed.status).toBe(200)
    expect((await listed.json()).result.tools.map(({ name }: { name: string }) => name)).toContain('search_tickets')
  })

  it('initialize 無しの呼び出しで、存在しないツールは error、不正な引数は isError を 200 で返す', async () => {
    const unknown = await callDirectly({ method: 'tools/call', params: { name: 'nope', arguments: {} } })
    expect(unknown.status).toBe(200)
    expect((await unknown.json()).error.code).toBe(-32602)

    const invalid = await callDirectly({ method: 'tools/call', params: { name: 'get_ticket', arguments: {} } })
    expect(invalid.status).toBe(200)
    expect((await invalid.json()).result.isError).toBe(true)
  })

  it.each(['application/json', 'text/event-stream', '*/*'])('Accept が %s だけなら 406', async (accept) => {
    const res = await callDirectly(
      { method: 'tools/call', params: { name: 'ping', arguments: {} } },
      { Accept: accept },
    )

    expect(res.status).toBe(406)
    expect((await res.json()).error.message).toContain('Not Acceptable')
  })

  it('id の無い tools/call は通知として扱い、実行せずに 202 を返す', async () => {
    const body = { method: 'tools/call', params: { name: 'search_tickets', arguments: {} } }
    const res = await callDirectly({ ...body, id: undefined })

    expect(res.status).toBe(202)
    expect(await res.text()).toBe('')
    expect(searchTicketsForMcp).not.toHaveBeenCalled()

    await callDirectly(body)
    expect(searchTicketsForMcp).toHaveBeenCalledOnce()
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

  it('トークンが無ければ 401 で認可サーバーの探し方と DPoP のアルゴリズムを返す', async () => {
    const res = await POST(new Request(MCP_URL, { method: 'POST', body: '{}' }))

    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toContain('resource_metadata=')
    expect(res.headers.get('WWW-Authenticate')).toContain('DPoP algs=')
  })

  it('DPoP 証明の不備を DPoP チャレンジで返す', async () => {
    vi.mocked(verifyMcpAccessToken).mockResolvedValueOnce({ ok: false, error: 'invalid_dpop_proof' })
    const request = new Request(MCP_URL, { method: 'POST', headers: { Authorization: 'DPoP test-jwt' } })
    const res = await POST(request)

    expect(verifyMcpAccessToken).toHaveBeenCalledWith(request)
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toMatch(/^DPoP .*error="invalid_dpop_proof"/)
  })

  it.each(['devuntu_agent_test', 'devuntu_pat_test'])('%s を DPoP で提示すると拒否する', async (token) => {
    const res = await POST(new Request(MCP_URL, { method: 'POST', headers: { Authorization: `DPoP ${token}` } }))

    expect(res.status).toBe(401)
    expect(verifyAgentToken).not.toHaveBeenCalledWith(token)
    expect(verifyMcpToken).not.toHaveBeenCalledWith(token)
  })
})
