import { TOOL_ANNOTATIONS } from '@/lib/mcp/mcp'
import { restrictToReadOnlyTools } from '@/lib/mcp/mcp-read-only'
import { McpServer } from '@modelcontextprotocol/server'
import { expect, it } from 'vitest'
import { connectMcpServer } from '../../helpers/mcp-client'

it('readOnlyHint が true のツールだけを登録する(注釈の付け忘れも登録しない)', async () => {
  const server = new McpServer({ name: 'test', version: '1.0.0' })
  restrictToReadOnlyTools(server)
  const handler = async () => ({ content: [] })
  server.registerTool('read', { annotations: TOOL_ANNOTATIONS.readOnly }, handler)
  server.registerTool('add', { annotations: TOOL_ANNOTATIONS.additive }, handler)
  server.registerTool('empty_annotations', { annotations: {} }, handler)
  server.registerTool('no_annotations', {}, handler)

  const { tools } = await (await connectMcpServer(server)).listTools()
  expect(tools.map((tool) => tool.name)).toEqual(['read'])
})
