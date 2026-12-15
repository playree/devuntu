/**
 * MCP Server Card(`/api/mcp/server-card`)。認証なしで、CORS と ETag の再検証つきで返すこと
 */

import { GET, OPTIONS } from '@/app/api/mcp/server-card/route'
import { describe, expect, it } from 'vitest'
import pkg from '../../../package.json'

const CARD_URL = 'http://localhost:3000/api/mcp/server-card'

describe('/api/mcp/server-card', () => {
  it('認証なしの GET でカードを返す', async () => {
    const res = GET(new Request(CARD_URL))

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/mcp-server-card+json')
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Access-Control-Expose-Headers')).toBe('ETag')
    expect(res.headers.get('ETag')).toMatch(/^"[\w-]+"$/)
    expect(await res.json()).toMatchObject({
      $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
      name: 'localhost/devuntu',
      version: pkg.version,
      description: expect.any(String),
      remotes: [
        {
          type: 'streamable-http',
          url: 'http://localhost:3000/api/mcp',
          supportedProtocolVersions: expect.arrayContaining(['2026-07-28', '2025-11-25']),
        },
      ],
    })
  })

  it.each([
    ['同じ ETag', (etag: string) => etag],
    ['カンマを含む ETag と一致する弱い ETag の列挙', (etag: string) => `"old,*,tag", W/${etag}`],
    ['*', () => '*'],
  ])('If-None-Match が一致すれば 304(%s)', (_, ifNoneMatch) => {
    const etag = GET(new Request(CARD_URL)).headers.get('ETag')!
    const res = GET(new Request(CARD_URL, { headers: { 'If-None-Match': ifNoneMatch(etag) } }))

    expect(res.status).toBe(304)
    expect(res.headers.get('ETag')).toBe(etag)
  })

  it.each(['"other"', '"old,*,tag"', '"other", *'])('If-None-Match が一致しなければ 200(%s)', (ifNoneMatch) => {
    const res = GET(new Request(CARD_URL, { headers: { 'If-None-Match': ifNoneMatch } }))

    expect(res.status).toBe(200)
  })

  it('OPTIONS にはプリフライトのヘッダーを返す', () => {
    const res = OPTIONS()

    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET')
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type, If-None-Match')
  })
})
