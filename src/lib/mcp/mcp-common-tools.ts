/**
 * 接続の種類を問わず最初に使う MCP ツール(疎通確認と、チケットを扱う前のボードの参照)の登録
 */

import { getBoardForMcp, listBoardsForMcp } from '@/lib/mcp/mcp-board'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { jsonResult, TOOL_ANNOTATIONS } from './mcp'
import { zMcpBoardRef } from './mcp-schema'

export const registerCommonTools = (server: McpServer, auth: ResourceAuth) => {
  server.registerTool(
    'ping',
    {
      title: 'Ping',
      annotations: TOOL_ANNOTATIONS.readOnly,
      description: 'Connectivity check. Returns the authorized user',
    },
    async () => ({
      content: [{ type: 'text' as const, text: `pong: ${auth.user.email}` }],
    }),
  )

  server.registerTool(
    'echo',
    {
      title: 'Echo',
      annotations: TOOL_ANNOTATIONS.readOnly,
      description: 'Returns the input string as is',
      inputSchema: z.strictObject({ message: z.string().min(1) }),
    },
    async ({ message }) => ({ content: [{ type: 'text' as const, text: message }] }),
  )

  server.registerTool(
    'list_boards',
    {
      title: 'List boards',
      annotations: TOOL_ANNOTATIONS.readOnly,
      description:
        `Returns the boards you can access. Before ${auth.readOnly ? 'searching' : 'creating or searching'} tickets, identify the target board ID (or key) here. ` +
        'Assignee and tag candidates differ per board, so call get_board next' +
        (auth.kind === 'agent' || auth.readOnly ? '' : '. If the user wants a new board, create it with create_board'),
      inputSchema: z.strictObject({
        includeArchived: z.boolean().optional().describe('Include archived boards. Excluded by default'),
      }),
    },
    async ({ includeArchived }) => jsonResult(await listBoardsForMcp(auth, { includeArchived })),
  )

  server.registerTool(
    'get_board',
    {
      title: 'Get board',
      annotations: TOOL_ANNOTATIONS.readOnly,
      description:
        'Returns board details (members, tags, ticket counts per status, and boardContext / templates / mergeCompletion / announcementEnabled if set). ' +
        'boardKnowledge / boardMemory (only when set) index shared notes: read the relevant ones with get_board_notes. ' +
        "wikiSpaces (only when set) lists the board's Wiki spaces: find related documents with search_wiki" +
        (auth.readOnly
          ? ''
          : '. Use the IDs returned here for assigneeId and tagIds in create_ticket / update_ticket. ' +
            'When a template fits the ticket, pass it as templateId in create_ticket'),
      inputSchema: z.strictObject({ boardId: zMcpBoardRef.describe('Board ID or board key (e.g. ABC)') }),
    },
    async ({ boardId }) => jsonResult(await getBoardForMcp(auth, boardId)),
  )
}
