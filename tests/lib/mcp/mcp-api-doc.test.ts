/**
 * 外部向けの API 仕様(`docs/api/index.md`)が、実際のツールの入力とずれていないこと。
 * ツールを増やした・入力を変えたときに、仕様の直し忘れをここで見つける
 */

import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { connectDevuntuMcp } from '../../helpers/mcp-client'
import { patAuth } from '../../helpers/resource-auth'

type JsonSchema = {
  type?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
}

/** 項目の名前 → 必須か。入れ子は仕様の表と同じ `criteria[].id` の形にする */
type Inputs = Record<string, boolean>

const inputsOfSchema = ({ properties = {}, required = [] }: JsonSchema, prefix = ''): Inputs =>
  Object.fromEntries(
    Object.entries(properties).flatMap(([name, schema]) => [
      [`${prefix}${name}`, required.includes(name)],
      ...(schema.items?.properties ? Object.entries(inputsOfSchema(schema.items, `${prefix}${name}[].`)) : []),
    ]),
  )

const doc = readFileSync('docs/api/index.md', 'utf8').replace(/\r\n?/g, '\n')

/** 「### `ツール名`」の見出しから、次の見出し(## か ###)の手前まで */
const toolSections = new Map(
  doc
    .split(/^(?=#{2,3} )/m)
    .map((section) => [section.match(/^### `(\w+)`\n/)?.[1], section] as const)
    .filter((entry): entry is readonly [string, string] => entry[0] !== undefined),
)

/** 「項目 / 型 / 必須 / 説明」の表。結果の表は見出しが違うので拾わない */
const inputsOfSection = (section: string): Inputs => {
  const lines = section.split('\n')
  const header = lines.findIndex((line) => /^\| 項目 +\| 型 +\| 必須 +\| 説明 +\|$/.test(line))
  if (header < 0) {
    return {}
  }
  const rows = lines.slice(header + 2)
  const end = rows.findIndex((line) => !line.startsWith('|'))
  return Object.fromEntries(
    rows.slice(0, end < 0 ? undefined : end).map((row) => {
      const [, name, , required] = row.split('|').map((cell) => cell.trim())
      return [name.replaceAll('`', ''), required === '✓']
    }),
  )
}

const excludedTools = (doc.split(/^## 載せていないツール$/m)[1]?.split(/^## /m)[0] ?? '')
  .split('\n')
  .filter((line) => line.startsWith('| `'))
  .flatMap((line) => [...line.split('|')[1].matchAll(/`(\w+)`/g)].map(([, name]) => name))

describe('API 仕様', () => {
  let tools: Map<string, JsonSchema>

  beforeAll(async () => {
    const client = await connectDevuntuMcp(patAuth())
    tools = new Map((await client.listTools()).tools.map(({ name, inputSchema }) => [name, inputSchema as JsonSchema]))
    await client.close()
  })

  it('利用者のトークンで使えるツールは、仕様か「載せていないツール」のどちらか一方にある', () => {
    expect([...toolSections.keys(), ...excludedTools].toSorted()).toEqual([...tools.keys()].toSorted())
  })

  it.each([...toolSections])('%s の入力の項目と必須が一致する', (name, section) => {
    const schema = tools.get(name)
    expect(schema).toBeDefined()
    expect(inputsOfSection(section)).toEqual(inputsOfSchema(schema!))
  })
})
