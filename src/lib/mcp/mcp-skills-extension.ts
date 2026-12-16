/**
 * MCP の Skills 拡張(SEP-2640、`io.modelcontextprotocol/skills`)で配るスキル(サーバー専用)
 *
 * 本体は `/api/skills` と同じ同梱のファイル(`ai-skill.ts`)。対応ホストは `skills/list` で一覧を取り、
 * 使うときに `skill://<name>/SKILL.md` を `resources/read` で読む。
 */

import { aiSkillFiles } from '@/lib/ai-skill'
import { logger } from '@/lib/logger'
import { MCP_LIST_CACHE_HINT } from '@/lib/mcp/mcp-server-info'
import { memorySkillFiles, type SkillCatalog, SkillsExtension } from '@modelcontextprotocol/server/ext/skills'

let loading: Promise<SkillCatalog | undefined> | undefined

/**
 * スキルのカタログ。同梱のファイルはプロセスの中で変わらないので、組み立ては 1 回だけにする。
 * 組み立てに失敗しても MCP のツールは使えるように、ログを出して `undefined`(スキル無し)を返す
 */
export const loadMcpSkills = () =>
  (loading ??= SkillsExtension.load(memorySkillFiles(aiSkillFiles()), {
    strict: true,
    cacheHint: MCP_LIST_CACHE_HINT,
    onWarning: (warning) => logger.warn({ warning }, 'mcp skill warning'),
  }).catch((e: unknown) => {
    logger.error({ error: e instanceof Error ? e.message : e }, 'mcp skills not loaded')
    return undefined
  }))
