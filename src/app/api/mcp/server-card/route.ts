import { buildServerCard, SERVER_CARD_CONTENT_TYPE } from '@/lib/mcp/mcp-server-card'
import { createHash } from 'node:crypto'

/**
 * MCP Server Card。仕様が予約している「MCP エンドポイント + `/server-card`」に置き、認証なしで返す。
 * ブラウザのクライアントからも読めるよう CORS を開き、ETag で再検証させる。
 * 中身は静的でキャッシュも効くため、仕様が SHOULD とするレート制限は設けない
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET',
  'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
  'Access-Control-Expose-Headers': 'ETag',
}

export const GET = (request: Request) => {
  const body = JSON.stringify(buildServerCard())
  const etag = `"${createHash('sha256').update(body).digest('base64url')}"`
  const headers = { ...CORS_HEADERS, 'Cache-Control': 'public, max-age=3600', ETag: etag }

  const ifNoneMatch = request.headers.get('if-none-match')
  const matches = (tag: string) => tag === '*' || tag.replace(/^W\//, '') === etag
  if (ifNoneMatch?.split(',').some((tag) => matches(tag.trim()))) {
    return new Response(null, { status: 304, headers })
  }
  return new Response(body, { headers: { ...headers, 'Content-Type': SERVER_CARD_CONTENT_TYPE } })
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS })
