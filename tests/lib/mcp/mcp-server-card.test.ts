import { buildServerCard } from '@/lib/mcp/mcp-server-card'
import { mcpServerInstanceName } from '@/lib/mcp/mcp-server-info'
import { describe, expect, it } from 'vitest'

/** Server Card の schema.ts にある `name` の形式 */
const NAME_PATTERN = /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/

describe('mcpServerInstanceName', () => {
  it.each([
    ['https://devuntu.example.jp/api/mcp', 'jp.example.devuntu/devuntu'],
    ['http://localhost:3000/api/mcp', 'localhost/devuntu'],
    ['https://192.168.0.10:8443/api/mcp', '192.168.0.10/devuntu'],
    ['http://[::1]:3000/api/mcp', '---1-/devuntu'],
  ])('%s はポートを落とし、ホスト名なら逆順にする', (url, name) => {
    expect(mcpServerInstanceName(url)).toBe(name)
    expect(name).toMatch(NAME_PATTERN)
  })
})

describe('buildServerCard', () => {
  it('仕様の長さの制限に収まる', () => {
    const card = buildServerCard()

    expect(card.name.length).toBeGreaterThanOrEqual(3)
    expect(card.name.length).toBeLessThanOrEqual(200)
    expect(card.description.length).toBeGreaterThanOrEqual(1)
    expect(card.description.length).toBeLessThanOrEqual(100)
    expect(card.title.length).toBeLessThanOrEqual(100)
  })
})
