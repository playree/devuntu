/**
 * MCP Server Card(SEP-2127、modelcontextprotocol/ext-server-card)
 *
 * 接続前に HTTP で取得できるサーバーのメタデータ。認証なしで返すので、インスタンスで共通の値だけを載せる。
 * ツールの一覧・利用者ごとの情報・資格情報は仕様で載せないことになっている。
 * 認証は 401 と保護リソースメタデータ(RFC 9728)で案内できるので、`headers` も載せない。
 */

import { MCP_RESOURCE } from '@/lib/auth/mcp-scope'
import {
  MCP_SERVER_DESCRIPTION,
  MCP_SERVER_TITLE,
  MCP_SERVER_VERSION,
  mcpServerIcons,
  mcpWebsiteUrl,
} from '@/lib/mcp/mcp-server-info'
import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/server'

export const SERVER_CARD_SCHEMA = 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json'

export const SERVER_CARD_CONTENT_TYPE = 'application/mcp-server-card+json'

/**
 * `/api/mcp` が受ける版。SDK は 2025 系(`SUPPORTED_PROTOCOL_VERSIONS`)しか export していないので、2026 系は明記する。
 * SDK の更新で `server/discover` の `supportedVersions` とずれたら、テスト(`mcp-route.test.ts`)で気付く
 */
export const MCP_SUPPORTED_PROTOCOL_VERSIONS = ['2026-07-28', ...SUPPORTED_PROTOCOL_VERSIONS]

/**
 * カードの `name`(`<逆順のホスト名>/devuntu`)。
 * セルフホストなのでソフトウェアではなくインスタンスを指す名前にする。
 * 形式は `^[a-zA-Z0-9.-]+/[a-zA-Z0-9._-]+$` で `:` を含められないので、ポートは落とす
 */
export const serverCardName = (url: string) => {
  const { hostname } = new URL(url)
  // IP アドレスは逆順にすると別のアドレスに読めるのでそのまま使う。IPv6 の `[::1]` など形式に合わない文字は `-` に置き換える
  const isIp = /^\d+(\.\d+){3}$/.test(hostname) || hostname.startsWith('[')
  const host = isIp ? hostname : hostname.split('.').reverse().join('.')
  return `${host.replace(/[^a-zA-Z0-9.-]/g, '-')}/devuntu`
}

export const buildServerCard = () => ({
  $schema: SERVER_CARD_SCHEMA,
  name: serverCardName(MCP_RESOURCE),
  version: MCP_SERVER_VERSION,
  title: MCP_SERVER_TITLE,
  description: MCP_SERVER_DESCRIPTION,
  websiteUrl: mcpWebsiteUrl(),
  icons: mcpServerIcons(),
  remotes: [
    {
      type: 'streamable-http',
      url: MCP_RESOURCE,
      supportedProtocolVersions: MCP_SUPPORTED_PROTOCOL_VERSIONS,
    },
  ],
})
