import type { McpServer } from '@modelcontextprotocol/server'

type ToolConfig = { annotations?: { readOnlyHint?: boolean } }

/**
 * 読み取り専用の接続で、書き込むツールを使えなくする。
 *
 * 以降に `registerTool` で登録するツールのうち `readOnlyHint` が true のものだけを通す。
 * 登録しないツールは一覧に出ず、名前を指定して呼んでも SDK が「見つからない」と返す。
 * 注釈の付け忘れで書き込みが通らないよう、注釈の無いツールも登録しない。
 *
 * `guardMcpToolErrors` と同じく、ツールを登録する前に一度だけ呼ぶ
 */
export const restrictToReadOnlyTools = (server: McpServer): void => {
  const register = server.registerTool.bind(server)
  server.registerTool = ((name: string, config: ToolConfig, cb: unknown) =>
    config.annotations?.readOnlyHint === true
      ? register(name, config as never, cb as never)
      : undefined) as McpServer['registerTool']
}
