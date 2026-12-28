/**
 * MCP Apps 拡張(画面)。拡張の宣言・ツールの公開範囲・UI リソースを、2026-07-28 の人間の経路でだけ出す
 *
 * HTTP の経路ごとの違いは mcp-route.test.ts で見る。CI ではテストがビルドより先なので、HTML はダミーを使う。
 */

import {
  MCP_APP_CALLABLE_TOOLS,
  MCP_APP_ONLY_TOOLS,
  MCP_APP_VIEWS,
  readMcpApps,
  type McpApps,
} from '@/lib/mcp/mcp-apps'
import { createDevuntuMcpServer } from '@/lib/mcp/mcp-server'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectMcpServer } from '../../helpers/mcp-client'
import { agentAuth, oauthAuth, patAuth } from '../../helpers/resource-auth'

const UI_EXTENSION = 'io.modelcontextprotocol/ui'
const MIME = 'text/html;profile=mcp-app'

/** 画面を出す接続にだけ登録するツール */
const APPS_ROUTE_TOOLS = ['get_view_image', 'show_board']

let dir: string
let apps: McpApps

const writeHtml = (view: string, body = view) =>
  writeFile(path.join(dir, `${view}.html`), `<html data-origin="__DEVUNTU_ORIGIN__">${body}</html>`)

const connect = (auth: ResourceAuth = oauthAuth(), options: Parameters<typeof createDevuntuMcpServer>[1] = {}) =>
  connectMcpServer(createDevuntuMcpServer(auth, { protocolEra: 'modern', apps, ...options }))

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'mcp-apps-'))
  await Promise.all(MCP_APP_VIEWS.map((view) => writeHtml(view)))
  apps = await readMcpApps(dir)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('画面の HTML', () => {
  it('画面の名前が src/mcp-apps のフォルダと一致する', async () => {
    const entries = await readdir(path.join(process.cwd(), 'src', 'mcp-apps'))
    expect(entries.filter((name) => name !== 'common').sort()).toEqual([...MCP_APP_VIEWS].sort())
  })

  it('実行時の BETTER_AUTH_URL のオリジンを埋め込み、中身が変わると URI の版も変わる', async () => {
    expect(apps.ticket.html).toContain('data-origin="http://localhost:3000"')
    expect(apps.ticket.uri).toMatch(/^ui:\/\/devuntu\/ticket\/[0-9a-f]{12}\.html$/)

    await writeHtml('ticket', 'updated')
    const updated = await readMcpApps(dir)
    expect(updated.ticket.uri).not.toBe(apps.ticket.uri)
    expect(updated.wiki.uri).toBe(apps.wiki.uri)
  })

  it('1 つでも読めなければ失敗にする', async () => {
    await rm(path.join(dir, 'wiki.html'))
    await expect(readMcpApps(dir)).rejects.toThrow()
  })
})

describe('ツールの公開範囲', () => {
  it.each([
    ['OAuth', oauthAuth()],
    ['PAT', patAuth()],
  ])('%s の経路で、画面から呼べるのは許可リストの 5 つだけ', async (_, auth) => {
    const { tools } = await (await connect(auth)).listTools()
    const callable = ['get_ticket', 'get_view_image', 'get_wiki_page', 'search_tickets', 'show_board']

    expect([...MCP_APP_CALLABLE_TOOLS].sort()).toEqual(callable)
    for (const { name, _meta } of tools) {
      const visibility = name === 'get_view_image' ? ['app'] : callable.includes(name) ? ['model', 'app'] : ['model']
      expect(_meta?.ui, name).toMatchObject({ visibility })
    }
    expect(
      tools
        .filter(({ name }) => callable.includes(name))
        .map(({ name }) => name)
        .sort(),
    ).toEqual(callable)
  })

  it('許可リストのツールはすべて読み取り専用', async () => {
    const { tools } = await (await connect()).listTools()
    for (const tool of tools.filter(({ name }) => MCP_APP_CALLABLE_TOOLS.includes(name))) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true)
    }
  })

  it('結果を表示する画面の URI は、中身のある画面のツールにだけ付き、今の HTML を指す', async () => {
    const client = await connect()
    const { tools } = await client.listTools()
    const uris = tools.flatMap(({ name, _meta }) => {
      const uri = (_meta?.ui as { resourceUri?: string }).resourceUri
      return uri === undefined ? [] : [[name, uri]]
    })
    expect(uris).toEqual([
      ['show_board', apps.board.uri],
      ['get_ticket', apps.ticket.uri],
      ['search_tickets', apps.ticket.uri],
      ['get_wiki_page', apps.wiki.uri],
    ])
    expect((await client.readResource({ uri: apps.ticket.uri })).contents[0]).toMatchObject({ text: apps.ticket.html })
  })

  it('_meta と、画面を出す接続だけのツールのほかは、画面無しのときとツールの定義が変わらない', async () => {
    const withApps = (await (await connect()).listTools()).tools
    const without = (await (await connect(oauthAuth(), { apps: undefined })).listTools()).tools

    expect(without.every((tool) => tool._meta === undefined)).toBe(true)
    expect(MCP_APP_ONLY_TOOLS).toEqual(['get_view_image'])
    expect(withApps.filter(({ name }) => !APPS_ROUTE_TOOLS.includes(name)).map(({ _meta, ...tool }) => tool)).toEqual(
      without,
    )
  })
})

describe('経路', () => {
  it('2026-07-28 の人間の経路で拡張を宣言し、resources の listChanged は出さない', async () => {
    const capabilities = (await connect()).getServerCapabilities()
    expect(capabilities?.extensions?.[UI_EXTENSION]).toEqual({})
    expect(capabilities?.resources?.listChanged).toBe(false)
  })

  it.each([
    ['エージェント', agentAuth(), {}],
    ['2025 系', oauthAuth(), { protocolEra: 'legacy' }],
    ['HTML が無い環境', oauthAuth(), { apps: undefined }],
  ] as const)(
    '%s では拡張も _meta.ui も、画面を出す接続だけのツールも出さず、ツールは使える',
    async (_, auth, options) => {
      const client = await connect(auth, options)
      expect(client.getServerCapabilities()?.extensions?.[UI_EXTENSION]).toBeUndefined()
      expect(client.getServerCapabilities()?.resources).toBeUndefined()

      const { tools } = await client.listTools()
      expect(tools.every(({ _meta }) => _meta === undefined)).toBe(true)
      expect(tools.some(({ name }) => APPS_ROUTE_TOOLS.includes(name))).toBe(false)
      expect((await client.callTool({ name: 'ping', arguments: {} })).isError).toBeFalsy()
    },
  )
})

describe('UI リソース', () => {
  it.each(MCP_APP_VIEWS)('%s を今の URI でも古い版の URI でも読め、最新の HTML が返る', async (view) => {
    const client = await connect()
    for (const uri of [apps[view].uri, `ui://devuntu/${view}/000000000000.html`]) {
      expect((await client.readResource({ uri })).contents).toEqual([
        {
          uri,
          mimeType: MIME,
          text: apps[view].html,
          _meta: { ui: { prefersBorder: true, availableDisplayModes: ['inline', 'fullscreen'] } },
        },
      ])
    }
  })

  it('知らない画面は見つからないエラーにする', async () => {
    const client = await connect()
    await expect(client.readResource({ uri: 'ui://devuntu/unknown/1.html' })).rejects.toThrow(/not found/i)
  })

  it('resources/list には出さない', async () => {
    expect((await (await connect()).listResources()).resources).toEqual([])
  })
})

describe('loadMcpApps', () => {
  afterEach(() => {
    vi.doUnmock('@/lib/logger')
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('HTML が無ければ、ログを出して画面無しにする', async () => {
    const warn = vi.fn()
    vi.resetModules()
    vi.doMock('@/lib/logger', () => ({ logger: { warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() } }))
    vi.spyOn(process, 'cwd').mockReturnValue(path.join(dir, 'none'))
    const { loadMcpApps } = await import('@/lib/mcp/mcp-apps')

    expect(await loadMcpApps()).toBeUndefined()
    await loadMcpApps()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.anything(), 'mcp apps not loaded')
  })
})
