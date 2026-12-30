import { hasDelegation, isHumanOrDelegated } from '@/lib/agent/agent-proxy'
import { AGENT_MCP_SERVER_NAME, MCP_SERVER_NAME } from '@/lib/mcp/mcp'
import { registerAgentSetupTool, registerAgentTools } from '@/lib/mcp/mcp-agent'
import { applyMcpAppToolMeta, mcpAppsExtension, registerMcpAppResources, type McpApps } from '@/lib/mcp/mcp-apps'
import { registerCreateBoardTool, registerUpdateBoardTool } from '@/lib/mcp/mcp-board-manage'
import { registerBoardNoteTools } from '@/lib/mcp/mcp-board-note'
import { registerShowBoardTool } from '@/lib/mcp/mcp-board-view'
import { registerCommonTools } from '@/lib/mcp/mcp-common-tools'
import { ticketEventsExtension, type McpEventsOptions } from '@/lib/mcp/mcp-events'
import { registerFileTools } from '@/lib/mcp/mcp-file'
import { registerImageTools, registerViewImageTool } from '@/lib/mcp/mcp-image'
import { mcpInstructions } from '@/lib/mcp/mcp-instructions'
import { restrictToReadOnlyTools } from '@/lib/mcp/mcp-read-only'
import {
  MCP_LIST_CACHE_HINT,
  MCP_SERVER_DESCRIPTION,
  MCP_SERVER_INSTANCE_NAME,
  MCP_SERVER_TITLE,
  MCP_SERVER_VERSION,
  mcpServerIcons,
  mcpWebsiteUrl,
} from '@/lib/mcp/mcp-server-info'
import { registerSkillTools } from '@/lib/mcp/mcp-skill'
import { registerReportCriteriaTool, registerSetAgentModeTool, registerTicketTools } from '@/lib/mcp/mcp-ticket-tools'
import { guardMcpToolErrors } from '@/lib/mcp/mcp-tool-error'
import { registerWikiTools } from '@/lib/mcp/mcp-wiki'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import { McpServer } from '@modelcontextprotocol/server'
import type { SkillsExtension } from '@modelcontextprotocol/server/ext/skills'

/**
 * devuntu の MCP サーバー本体。
 *
 * ステートレス運用(リクエストごとに生成)のため、認可済みユーザーはクロージャで閉じ込める。
 * ここはサーバーの組み立てとツール群の選択だけを持つ。ツールの定義は機能ごとの `register*`
 * (`mcp-ticket-tools.ts` など)に置き、そこで auth.user を assertBoardAccess 等の
 * 既存の権限関数へそのまま渡して判定すること。
 *
 * 自動運用のツール(`mcp-agent.ts`)はエージェント用の長期トークンで接続した場合だけ登録する。
 * 人間の MCP クライアント(OAuth / ユーザー発行トークンのどちらも)には関係が無く、
 * 一覧に出しても誤用のもとにしかならないため。
 */

/**
 * 2025 系の `initialize` で返すサーバー名。人間の経路はどちらも `devuntu` を名乗る。
 * 網羅を強制して、認証経路が増えたときにここの見直しをコンパイルエラーで気付けるようにする。
 */
const LEGACY_SERVER_NAME = {
  oauth: MCP_SERVER_NAME,
  pat: MCP_SERVER_NAME,
  agent: AGENT_MCP_SERVER_NAME,
} as const satisfies Record<ResourceAuth['kind'], string>

/**
 * `events` を渡すと MCP Events 拡張(チケットのイベントの購読)を載せる。
 * 2025 系の接続に渡すときは、`delivery` を webhook だけにする(応答は JSON 1 本で、push を流せない)
 *
 * `skills`(`loadMcpSkills()`)を渡すと Skills 拡張を載せる。読み取りだけなので経路を問わない
 *
 * `apps`(`loadMcpApps()`)を渡すと MCP Apps 拡張(画面)を載せる。2026-07-28 の接続でだけ渡す。
 * エージェントの接続は画面を持つクライアントではないので、渡されても載せない
 */
export const createDevuntuMcpServer = (
  auth: ResourceAuth,
  opts?: { protocolEra?: 'legacy' | 'modern'; events?: McpEventsOptions; skills?: SkillsExtension; apps?: McpApps },
) => {
  const apps = opts?.protocolEra === 'modern' && auth.kind !== 'agent' ? opts.apps : undefined
  const server = new McpServer(
    {
      name: opts?.protocolEra === 'modern' ? MCP_SERVER_INSTANCE_NAME : LEGACY_SERVER_NAME[auth.kind],
      title: MCP_SERVER_TITLE,
      version: MCP_SERVER_VERSION,
      description: MCP_SERVER_DESCRIPTION,
      websiteUrl: mcpWebsiteUrl(),
      icons: mcpServerIcons(),
    },
    {
      instructions: mcpInstructions(auth.kind, auth.delegations, auth.readOnly),
      // 2026-07-28 の応答にだけ載る(2025 系の応答には SDK が付けない)
      cacheHints: { 'tools/list': MCP_LIST_CACHE_HINT, 'server/discover': MCP_LIST_CACHE_HINT },
      /**
       * ツールの一覧は接続(リクエスト)ごとに決まり、途中で変わったことを知らせる手段を持たない。
       * listChanged を出さなければ、2026-07-28 の `subscriptions/listen` は受け付けた直後に閉じる(張りっぱなしのストリームを作らない)
       */
      capabilities: {
        tools: { listChanged: false },
        // スキルと画面はリソースとして読ませる。同梱のものは接続中に変わらないので、tools と同じく listChanged を出さない
        ...(opts?.skills || apps ? { resources: { listChanged: false } } : {}),
        // ChatGPT は拡張(`extensions`)ではなくここを見て、イベントに対応しているかを判断する
        ...(opts?.events?.delivery?.includes('webhook') ? { events: {} } : {}),
      },
      extensions: [
        ...(opts?.events ? [ticketEventsExtension(auth, opts.events)] : []),
        ...(apps ? [mcpAppsExtension()] : []),
      ],
    },
  )
  guardMcpToolErrors(server)
  opts?.skills?.attach(server)
  if (apps) {
    applyMcpAppToolMeta(server, apps)
    registerMcpAppResources(server, apps)
  }
  if (auth.readOnly) {
    restrictToReadOnlyTools(server)
  }

  registerCommonTools(server, auth)
  if (apps) {
    // かんばんを見せるためだけのツールなので、画面を出せない接続には要らない
    registerShowBoardTool(server, auth)
  }
  registerTicketTools(server, auth)

  // 画像・ファイルの添付・取得は人間の利用者もエージェントも使う
  registerImageTools(server, auth)
  if (apps) {
    registerViewImageTool(server, auth)
  }
  registerFileTools(server, auth)

  // ボードノートも両方の経路で使う(ナレッジの変更可否は経路で判定する)
  registerBoardNoteTools(server, auth)

  // Wiki は人の経路もエージェントも読み書きできる(権限はスペースの割り当てで決まる)
  registerWikiTools(server, auth)

  // セットアップ手順は人が読むものなので接続の種類を問わない
  registerAgentSetupTool(server)

  if (auth.kind === 'agent') {
    registerAgentTools(server, auth)

    // ボードの作成・設定とエージェントモードは人の経路の操作。管理者が委任したエージェントにだけ出す(agent-proxy.ts)
    if (hasDelegation(auth, 'createBoard')) {
      registerCreateBoardTool(server, auth)
    }
    if (hasDelegation(auth, 'manageBoard')) {
      registerUpdateBoardTool(server, auth)
    }
    if (isHumanOrDelegated(auth, 'agentMode')) {
      registerSetAgentModeTool(server, auth)
    }
  } else {
    // スキルを入れる場所は利用者に確かめさせるので、利用者のいないエージェントには出さない
    registerSkillTools(server)

    registerCreateBoardTool(server, auth)
    registerUpdateBoardTool(server, auth)
    registerSetAgentModeTool(server, auth)

    // エージェントは finish_agent_task の criteria で申告するので、人の経路にだけ出す
    registerReportCriteriaTool(server, auth)
  }

  return server
}
