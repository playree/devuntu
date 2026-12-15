import { buildServerCard } from '@/lib/mcp/mcp-server-card'
import { INSTANCE_NAME_MAX_LENGTH, mcpServerInstanceName } from '@/lib/mcp/mcp-server-info'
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

  const host = (last: string) => `${'a'.repeat(63)}.${'b'.repeat(63)}.${last}.com`

  it('/devuntu を付けて 200 文字に収まるホスト名はそのまま逆順にする', () => {
    const name = mcpServerInstanceName(`https://${host('c'.repeat(60))}/api/mcp`)

    expect(name).toBe(`com.${'c'.repeat(60)}.${'b'.repeat(63)}.${'a'.repeat(63)}/devuntu`)
    expect(name).toHaveLength(INSTANCE_NAME_MAX_LENGTH)
  })

  it('200 文字を超えるホスト名は、先頭を残してハッシュで区別する', () => {
    const long = mcpServerInstanceName(`https://${host('c'.repeat(61))}/api/mcp`)
    const other = mcpServerInstanceName(`https://${host('d'.repeat(61))}/api/mcp`)

    expect(long).toHaveLength(INSTANCE_NAME_MAX_LENGTH)
    expect(long).toMatch(NAME_PATTERN)
    expect(long).toMatch(/^com\.c+\.b+\.a+-[0-9a-f]{16}\/devuntu$/)
    expect(other).toHaveLength(INSTANCE_NAME_MAX_LENGTH)
    expect(other).not.toBe(long)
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
