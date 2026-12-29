import { readdir } from 'node:fs/promises'
import path from 'node:path'

/** MCP Apps の画面の名前。`src/mcp-apps/` の、共通部品以外のフォルダ */
export const listMcpAppViews = async (projectRoot) =>
  (await readdir(path.join(projectRoot, 'src', 'mcp-apps'), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name !== 'common')
    .map((entry) => entry.name)
