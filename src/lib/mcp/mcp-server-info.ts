/**
 * MCP サーバーが名乗るメタデータ(サーバー専用)
 *
 * 接続後の `serverInfo`(`mcp-server.ts`)と、接続前に取得する Server Card(`mcp-server-card.ts`)で同じ値を出す。
 * URL を `BETTER_AUTH_URL` から組み立てるので、クライアントからも読む `mcp.ts` には置かない。
 */

import { MCP_RESOURCE } from '@/lib/auth/mcp-scope'
import { makeUrl } from '@/lib/server-utils'
import type { CacheHint, Icon } from '@modelcontextprotocol/server'
import { createHash } from 'node:crypto'
import pkg from '../../../package.json'

export const MCP_SERVER_TITLE = 'Devuntu'

/** Server Card の description は 100 文字まで */
export const MCP_SERVER_DESCRIPTION = 'Kanban tickets, wiki and AI agent workflow of a self-hosted Devuntu'

export const MCP_SERVER_VERSION = pkg.version

const INSTANCE_NAME_SUFFIX = '/devuntu'

/** Server Card の `name` の上限 */
export const INSTANCE_NAME_MAX_LENGTH = 200

const INSTANCE_NAME_HASH_LENGTH = 16

/** Server Card と server/discover に載せるインスタンス名。カードの形式に合わせてポートは落とす */
export const mcpServerInstanceName = (url: string) => {
  const { hostname } = new URL(url)
  // IP アドレスは逆順にすると別のアドレスに読める。IPv6 ではカードの形式に合わない文字を `-` に置き換える
  const isIp = /^\d+(\.\d+){3}$/.test(hostname) || hostname.startsWith('[')
  const host = (isIp ? hostname : hostname.split('.').reverse().join('.')).replace(/[^a-zA-Z0-9.-]/g, '-')
  if (host.length + INSTANCE_NAME_SUFFIX.length <= INSTANCE_NAME_MAX_LENGTH) {
    return `${host}${INSTANCE_NAME_SUFFIX}`
  }
  // ホスト名は 253 文字まであり得るので、長いものだけ先頭を残して元のホスト名のハッシュで区別する
  const hash = createHash('sha256').update(hostname).digest('hex').slice(0, INSTANCE_NAME_HASH_LENGTH)
  const keep = INSTANCE_NAME_MAX_LENGTH - INSTANCE_NAME_SUFFIX.length - INSTANCE_NAME_HASH_LENGTH - 1
  return `${host.slice(0, keep)}-${hash}${INSTANCE_NAME_SUFFIX}`
}

export const MCP_SERVER_INSTANCE_NAME = mcpServerInstanceName(MCP_RESOURCE)

/** どちらも `public/` の画像で、認証なしで配信される(`isProxyAuthBypassPath`) */
export const mcpServerIcons = (): Icon[] =>
  [192, 512].map((size) => ({
    src: makeUrl(`/icon-${size}.png`).toString(),
    mimeType: 'image/png',
    sizes: [`${size}x${size}`],
  }))

export const mcpWebsiteUrl = () => makeUrl('/').toString()

/**
 * ツールの一覧と instructions は接続の種類と委任で変わるので、共有キャッシュに載せない(`private`)。
 * 委任の変更は最大でこの時間だけ一覧への反映が遅れるが、実行時に判定し直すので権限は緩まない
 */
export const MCP_LIST_CACHE_HINT = { ttlMs: 5 * 60 * 1000, cacheScope: 'private' } as const satisfies CacheHint
