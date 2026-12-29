/**
 * MCP Apps 拡張(SEP-1865、`io.modelcontextprotocol/ui`)で配る画面(サーバー専用)
 *
 * 画面の HTML は `pnpm build:mcp-apps` が `src/mcp-apps/` から作る。対応ホストは `ui://devuntu/<画面>/<版>.html` を
 * `resources/read` で読み、ツールの結果をサンドボックスの iframe の中に描く。
 * 載せるのは 2026-07-28 の人間の経路だけ(`mcp-server.ts`)。クライアントが対応しているかでは変えない。
 * 一覧のキャッシュはクライアントの能力では分かれず、変えると食い違うため。
 */

import { envu } from '@/lib/env-util'
import { logger } from '@/lib/logger'
import { DISPLAY_MODES } from '@/mcp-apps/common/display-mode'
import { EXTENSION_ID, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import {
  ResourceNotFoundError,
  ResourceTemplate,
  type McpServer,
  type ServerExtension,
} from '@modelcontextprotocol/server'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

/** 画面の名前。`src/mcp-apps/` のフォルダ名と揃える */
export const MCP_APP_VIEWS = ['ticket', 'wiki', 'board'] as const
export type McpAppView = (typeof MCP_APP_VIEWS)[number]

export type McpApp = { html: string; uri: string }
export type McpApps = Readonly<Record<McpAppView, McpApp>>

/**
 * 画面から呼べるツール。仕様では何も指定しないツールは画面からも呼べ、利用者の確認が出ないホストもあるので、
 * ここに無いツールはすべて AI だけに公開する。足せるのは注釈が readOnly のツールだけ
 */
export const MCP_APP_CALLABLE_TOOLS: readonly string[] = [
  'get_ticket',
  'search_tickets',
  'get_wiki_page',
  'show_board',
  'get_view_image',
]

/** 画面から呼べるツールのうち、AI には公開しないもの */
export const MCP_APP_ONLY_TOOLS: readonly string[] = ['get_view_image']

/** ツールの結果を表示する画面。ここに無いツールの結果には画面を出さない */
export const MCP_APP_TOOL_VIEWS: Readonly<Record<string, McpAppView | undefined>> = {
  get_ticket: 'ticket',
  search_tickets: 'ticket',
  get_wiki_page: 'wiki',
  show_board: 'board',
}

/** HTML の中の、Devuntu のオリジンに置き換える文字。イメージのビルド時の `BETTER_AUTH_URL` はダミーなので実行時に埋める */
const ORIGIN_PLACEHOLDER = '__DEVUNTU_ORIGIN__'

const VERSION_LENGTH = 12

const HTML_DIR = path.join(/* turbopackIgnore: true */ process.cwd(), 'src', 'generated', 'mcp-apps')

const readApp = async (dir: string, view: McpAppView, origin: string): Promise<McpApp> => {
  const html = (await readFile(path.join(/* turbopackIgnore: true */ dir, `${view}.html`), 'utf8')).replaceAll(
    ORIGIN_PLACEHOLDER,
    origin,
  )
  // 中身が変わると URI も変わるので、ホストが URI 単位で長くキャッシュしても古い画面が残らない
  const version = createHash('sha256').update(html).digest('hex').slice(0, VERSION_LENGTH)
  return { html, uri: `ui://devuntu/${view}/${version}.html` }
}

/** 画面をすべて読む。1 つでも読めなければ失敗にする */
export const readMcpApps = async (dir: string): Promise<McpApps> => {
  const { origin } = new URL(envu.server.BETTER_AUTH_URL)
  const entries = await Promise.all(
    MCP_APP_VIEWS.map(async (view) => [view, await readApp(dir, view, origin)] as const),
  )
  return Object.fromEntries(entries) as Record<McpAppView, McpApp>
}

let loading: Promise<McpApps | undefined> | undefined

/**
 * 画面の HTML。ホストは何度も読みに来るので、最初の 1 回だけファイルを読んでメモリに持つ。
 * 読めなくても MCP のツールは使えるように、ログを出して `undefined`(画面無し)を返す
 */
export const loadMcpApps = () =>
  (loading ??= readMcpApps(HTML_DIR).catch((e: unknown) => {
    logger.warn({ error: e instanceof Error ? e.message : e }, 'mcp apps not loaded')
    return undefined
  }))

export const mcpAppsExtension = (): ServerExtension => ({
  id: EXTENSION_ID,
  setup: (ctx) => {
    ctx.capability({})
  },
})

const visibilityOf = (name: string) => [
  ...(MCP_APP_ONLY_TOOLS.includes(name) ? [] : ['model']),
  ...(MCP_APP_CALLABLE_TOOLS.includes(name) ? ['app'] : []),
]

/**
 * 以降に `registerTool` で登録するツールすべてに、画面への公開範囲と、結果を表示する画面の URI を付ける。
 * `guardMcpToolErrors` と同じく、生成直後に一度だけ呼ぶ
 */
export const applyMcpAppToolMeta = (server: McpServer, apps: McpApps): void => {
  const register = server.registerTool.bind(server)
  server.registerTool = ((name: string, config: { _meta?: Record<string, unknown> }, cb: unknown) => {
    const view = MCP_APP_TOOL_VIEWS[name]
    const ui = {
      ...(view ? { resourceUri: apps[view].uri } : {}),
      visibility: visibilityOf(name),
    }
    return register(name, { ...config, _meta: { ...config._meta, ui } } as never, cb as never)
  }) as McpServer['registerTool']
}

/**
 * 画面を UI リソースとして登録する。テンプレートだけにして `resources/list` には出さない。
 * Devuntu の更新後も、キャッシュや会話の履歴の古い URI で読まれるので、版は見ずに最新の HTML を返す
 */
export const registerMcpAppResources = (server: McpServer, apps: McpApps): void => {
  server.registerResource(
    'devuntu-app',
    new ResourceTemplate('ui://devuntu/{view}/{version}.html', { list: undefined }),
    { title: 'Devuntu view', mimeType: RESOURCE_MIME_TYPE },
    (uri, { view }) => {
      const app = MCP_APP_VIEWS.find((name) => name === view)
      if (!app) {
        throw new ResourceNotFoundError(uri.href)
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: RESOURCE_MIME_TYPE,
            text: apps[app].html,
            // csp を付けないのは、外部と通信しない既定(最も厳しい設定)のまま動かすため
            _meta: { ui: { prefersBorder: true, availableDisplayModes: [...DISPLAY_MODES] } },
          },
        ],
      }
    },
  )
}
