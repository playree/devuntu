/**
 * MCP の Skills 拡張(SEP-2640)で同梱のスキルを配る。ホスト側は SDK の `SkillsClient` で、一覧・読み込み・検証まで通す
 *
 * 2025 系と 2026-07-28 の両方の HTTP の経路は mcp-route.test.ts で見ている。
 */

import { findAiSkillFile, mcpSkillUri } from '@/lib/ai-skill'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import { SKILLS_EXTENSION_ID, SkillsClient } from '@modelcontextprotocol/client/ext/skills'
import { agentSkill } from 'markdown-design-doc-viewer-embed/skill'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectDevuntuMcp } from '../../helpers/mcp-client'
import { agentAuth, oauthAuth, patAuth } from '../../helpers/resource-auth'

const SKILL_URI = mcpSkillUri('markdown-design-doc')

const digestOf = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`

afterEach(() => {
  vi.doUnmock('@/lib/ai-skill')
  vi.doUnmock('@/lib/logger')
  vi.resetModules()
})

describe('Skills 拡張', () => {
  it.each([
    ['OAuth', oauthAuth()],
    ['PAT', patAuth()],
    ['エージェント', agentAuth()],
  ] as [string, ResourceAuth][])('%s の経路で capability を出し、listChanged は出さない', async (_, auth) => {
    const client = await connectDevuntuMcp(auth)
    const capabilities = client.getServerCapabilities()

    expect(capabilities?.extensions?.[SKILLS_EXTENSION_ID]).toEqual({ directoryRead: true })
    // 同梱のスキルは接続中に変わらないので、2026-07-28 の subscriptions/listen を張りっぱなしにさせない
    expect(capabilities?.resources?.listChanged).toBe(false)
    expect(new SkillsClient(client).supported).toBe(true)
  })

  it('skills/list に markdown-design-doc を 1 件、frontmatter と全ファイルの digest・size を付けて返す', async () => {
    const { skills } = await new SkillsClient(await connectDevuntuMcp()).list()

    expect(skills).toHaveLength(1)
    expect(skills[0].uri).toBe(SKILL_URI)
    expect(skills[0].frontmatter).toMatchObject({
      name: 'markdown-design-doc',
      description: expect.stringContaining('Markdown Design Doc Viewer'),
      metadata: { revision: String(agentSkill.revision) },
    })
    const files = Object.entries(agentSkill.files)
    expect(skills[0].resources).toHaveLength(files.length)
    expect(skills[0].resources).toEqual(
      expect.arrayContaining(
        files.map(([path, text]) => ({
          uri: `skill://markdown-design-doc/${path}`,
          digest: digestOf(text),
          size: Buffer.byteLength(text),
        })),
      ),
    )
  })

  it('resources/read の SKILL.md と参照ファイルは /api/skills で配る本文と同じ', async () => {
    const client = await connectDevuntuMcp()
    const { contents } = await client.readResource({ uri: SKILL_URI })
    expect(contents).toEqual([
      expect.objectContaining({ uri: SKILL_URI, text: findAiSkillFile('markdown-design-doc', 'SKILL.md') }),
    ])

    const skills = new SkillsClient(client)
    const [skill] = (await skills.list()).skills
    const manifest = await skills.read(skill)
    expect(manifest.verified).toBe(true)
    expect(manifest.text).toBe(findAiSkillFile('markdown-design-doc', 'SKILL.md'))
    expect((await skills.read(skill, 'references/cli.md')).text).toBe(
      findAiSkillFile('markdown-design-doc', 'references/cli.md'),
    )
  })

  it('スキルを組み立てられなくても、ログを出してスキル無しでツールを使わせる', async () => {
    const error = vi.fn()
    vi.doMock('@/lib/logger', () => ({ logger: { error, warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))
    vi.doMock('@/lib/ai-skill', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@/lib/ai-skill')>()),
      aiSkillFiles: () => ({ 'markdown-design-doc/SKILL.md': 'no frontmatter' }),
    }))
    const { loadMcpSkills } = await import('@/lib/mcp/mcp-skills-extension')

    expect(await loadMcpSkills()).toBeUndefined()
    expect(error).toHaveBeenCalledWith(expect.anything(), 'mcp skills not loaded')

    const client = await connectDevuntuMcp()
    expect(client.getServerCapabilities()?.extensions?.[SKILLS_EXTENSION_ID]).toBeUndefined()
    expect(client.getServerCapabilities()?.resources).toBeUndefined()
    expect(await client.callTool({ name: 'ping', arguments: {} })).toMatchObject({
      content: [{ type: 'text', text: 'pong: test@example.com' }],
    })
  })
})
