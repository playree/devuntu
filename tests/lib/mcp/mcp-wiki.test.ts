/** Wiki の MCP ツール(ref の解決・作成と更新の分岐・部分更新・移動・削除・節の取得・木) */

import { resolveDelegateForWrite } from '@/lib/agent/agent-proxy'
import { ClientError, errInvalidOperation, VALIDATION_ERROR } from '@/lib/error'
import { TOOL_ANNOTATIONS } from '@/lib/mcp/mcp'
import { resolveTicketId } from '@/lib/mcp/mcp-ticket'
import {
  deleteWikiPageForMcp,
  getWikiPageForMcp,
  getWikiTreeForMcp,
  listWikiSpacesForMcp,
  registerWikiTools,
  saveWikiPageForMcp,
  searchWikiForMcp,
  WIKI_AGENT_RECURSIVE_DELETE_DENIED,
} from '@/lib/mcp/mcp-wiki'
import { prisma } from '@/lib/prisma'
import { assertWikiSpaceAccess } from '@/lib/wiki/wiki-access'
import { listRecentWikiAnnouncements } from '@/lib/wiki/wiki-announcement'
import { createWikiPage, deleteWikiPage, findWikiPageByNumber, getWikiPage, saveWikiPage } from '@/lib/wiki/wiki-page'
import { getWikiTree } from '@/lib/wiki/wiki-page-tree'
import { MAX_WIKI_CONTENT, MAX_WIKI_TITLE, WIKI_PAGE_TOO_DEEP } from '@/lib/wiki/wiki-rule'
import { searchWikiPages } from '@/lib/wiki/wiki-search'
import { getWikiSpaceByKey, listWikiSpaces } from '@/lib/wiki/wiki-space'
import { listWikiTags, resolveWikiTagIdsByName } from '@/lib/wiki/wiki-tag'
import { listWikiTemplateNames, renderWikiTemplate } from '@/lib/wiki/wiki-template'
import { WIKI_TEMPLATE_TOO_LONG } from '@/lib/wiki/wiki-template-rule'
import { McpServer } from '@modelcontextprotocol/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { connectMcpServer } from '../../helpers/mcp-client'
import { agentAuth, oauthAuth } from '../../helpers/resource-auth'

vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({}))
vi.mock('@/lib/mcp/mcp-ticket', () => ({ resolveTicketId: vi.fn() }))
vi.mock('@/lib/wiki/wiki-page', () => ({
  createWikiPage: vi.fn(),
  deleteWikiPage: vi.fn(),
  findWikiPageByNumber: vi.fn(),
  getWikiPage: vi.fn(),
  saveWikiPage: vi.fn(),
}))
vi.mock('@/lib/wiki/wiki-page-tree', () => ({ getWikiTree: vi.fn() }))
vi.mock('@/lib/wiki/wiki-space', () => ({
  getWikiSpaceByKey: vi.fn(),
  listWikiSpaces: vi.fn(),
}))
vi.mock('@/lib/wiki/wiki-tag', () => ({ listWikiTags: vi.fn(), resolveWikiTagIdsByName: vi.fn() }))
vi.mock('@/lib/wiki/wiki-search', () => ({ searchWikiPages: vi.fn() }))
vi.mock('@/lib/agent/agent-proxy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/agent-proxy')>()),
  resolveDelegateForWrite: vi.fn(),
}))
vi.mock('@/lib/wiki/wiki-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/wiki/wiki-access')>()),
  assertWikiSpaceAccess: vi.fn(),
}))
vi.mock('@/lib/wiki/wiki-announcement', () => ({ listRecentWikiAnnouncements: vi.fn() }))
vi.mock('@/lib/wiki/wiki-template', async (importOriginal) => ({
  applyWikiTemplateToPage: (await importOriginal<typeof import('@/lib/wiki/wiki-template')>()).applyWikiTemplateToPage,
  listWikiTemplateNames: vi.fn(),
  renderWikiTemplate: vi.fn(),
}))

const SPACE_ID = 'space-1'
const PAGE_ID = 'page-12'
const READ_AT = new Date('2026-11-01T00:00:00.000Z')
const SAVED_AT = new Date('2026-11-02T00:00:00.000Z')
const MOVED_AT = new Date('2026-11-03T00:00:00.000Z')
const human = oauthAuth()

const writeResult = (result: 'created' | 'updated' | 'moved' | 'unchanged', updatedAt = SAVED_AT) => ({
  result,
  id: PAGE_ID,
  ref: 'DOCS/12',
  number: 12,
  updatedAt,
})

/** 7 行目に枠図の罫線のずれがある設計書 */
const BROKEN_DOC = '---\ntype: design_doc\n---\n## 図\n```\n┌────┐\n│ a   │\n└────┘\n```\n'
const BOX_WARNING = expect.stringContaining('right border')

const errorOf = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (e) {
    return e as ClientError
  }
  throw new Error('not rejected')
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getWikiSpaceByKey).mockResolvedValue({
    space: { id: SPACE_ID, key: 'DOCS', name: '開発ドキュメント' },
    access: { spaceId: SPACE_ID, key: 'DOCS', canWrite: true },
  } as never)
  vi.mocked(findWikiPageByNumber).mockImplementation(async (_spaceId, number) =>
    number === 12
      ? { id: PAGE_ID, parentId: 'page-1', updatedAt: READ_AT }
      : number === 3
        ? { id: 'page-3', parentId: null, updatedAt: READ_AT }
        : number === 1
          ? { id: 'page-1', parentId: null, updatedAt: READ_AT }
          : null,
  )
  vi.mocked(resolveWikiTagIdsByName).mockResolvedValue(['tag-1'])
  vi.mocked(resolveTicketId).mockResolvedValue('ticket-1')
  vi.mocked(resolveDelegateForWrite).mockResolvedValue(null)
  vi.mocked(createWikiPage).mockImplementation(async (_actor, _writer, _spaceId, { type, content }) => ({
    written: writeResult('created'),
    saved: { type: type ?? 'page', content: content ?? '' },
  }))
  vi.mocked(saveWikiPage).mockImplementation(async (_actor, _writer, _pageId, change) => ({
    written: change.move ? writeResult('moved', MOVED_AT) : writeResult('updated'),
    changes: [...(change.patch ? ['updated' as const] : []), ...(change.move ? ['moved' as const] : [])],
    saved: change.patch && { type: 'design_doc', content: BROKEN_DOC },
  }))
  vi.mocked(deleteWikiPage).mockImplementation(async (_actor, _writer, _pageId, opts) => {
    await opts?.resolveDelegate?.(prisma)
    return { deleted: 1 }
  })
  vi.mocked(listWikiTemplateNames).mockResolvedValue([])
})

describe('saveWikiPageForMcp: テンプレートからの作成', () => {
  beforeEach(() => {
    vi.mocked(renderWikiTemplate).mockResolvedValue({
      name: '議事録',
      title: '2026-11-23 定例',
      content: '# 議題',
      type: 'design_doc',
    })
  })

  it('書き込みを確かめてから名前でテンプレートを引き、省いた title / content / type を埋める', async () => {
    await saveWikiPageForMcp(human, { space: 'DOCS', template: '議事録' })

    expect(getWikiSpaceByKey).toHaveBeenCalledWith(human.user, 'DOCS', 'write')
    expect(renderWikiTemplate).toHaveBeenCalledWith(human.user, SPACE_ID, { name: '議事録' })
    expect(vi.mocked(createWikiPage).mock.calls[0][3]).toMatchObject({
      title: '2026-11-23 定例',
      content: '# 議題',
      type: 'design_doc',
    })
  })

  it('指定した title / content / type はテンプレートより優先する', async () => {
    await saveWikiPageForMcp(human, {
      space: 'DOCS',
      template: '議事録',
      title: '臨時',
      content: '本文',
      type: 'page',
    })
    expect(vi.mocked(createWikiPage).mock.calls[0][3]).toMatchObject({ title: '臨時', content: '本文', type: 'page' })
  })

  it('テンプレートの置き換え後のタイトル・本文が長すぎても、明示した title / content を使うなら作れる', async () => {
    vi.mocked(renderWikiTemplate).mockResolvedValue({
      name: '議事録',
      title: 't'.repeat(MAX_WIKI_TITLE + 1),
      content: 'c'.repeat(MAX_WIKI_CONTENT + 1),
      type: 'page',
    })

    await saveWikiPageForMcp(human, { space: 'DOCS', template: '議事録', title: '議事録', content: '本文' })

    expect(vi.mocked(createWikiPage).mock.calls[0][3]).toMatchObject({ title: '議事録', content: '本文' })
  })

  it('テンプレートから採るタイトル・本文が長すぎれば WIKI_TEMPLATE_TOO_LONG', async () => {
    vi.mocked(renderWikiTemplate).mockResolvedValue({
      name: '議事録',
      title: '定例',
      content: 'c'.repeat(MAX_WIKI_CONTENT + 1),
      type: 'page',
    })

    const error = await errorOf(saveWikiPageForMcp(human, { space: 'DOCS', template: '議事録' }))

    expect(error.errorType).toBe(WIKI_TEMPLATE_TOO_LONG)
    expect(createWikiPage).not.toHaveBeenCalled()
  })

  it('テンプレートにタイトルが無く title も省いたらエラー', async () => {
    vi.mocked(renderWikiTemplate).mockResolvedValue({
      name: '議事録',
      title: '',
      content: '',
      type: 'page',
    })
    expect((await errorOf(saveWikiPageForMcp(human, { space: 'DOCS', template: '議事録' }))).errorType).toBe(
      VALIDATION_ERROR,
    )
    expect(createWikiPage).not.toHaveBeenCalled()
  })

  it('指定した title はテンプレートの置き換えをかけずにそのまま使う(画面のタイトルと同じ)', async () => {
    await saveWikiPageForMcp(human, { space: 'DOCS', template: '議事録', title: '{{date}} 臨時' })
    expect(vi.mocked(createWikiPage).mock.calls[0][3]).toMatchObject({ title: '{{date}} 臨時' })
  })

  it('title も template も無ければ、テンプレートに触れないエラー', async () => {
    const error = await errorOf(saveWikiPageForMcp(human, { space: 'DOCS' }))
    expect(error.errorType).toBe(VALIDATION_ERROR)
    expect(error.message).not.toContain('undefined')
  })

  it('更新(ref あり)では template を受けない', async () => {
    expect((await errorOf(saveWikiPageForMcp(human, { ref: 'DOCS/12', template: '議事録' }))).errorType).toBe(
      VALIDATION_ERROR,
    )
    expect(renderWikiTemplate).not.toHaveBeenCalled()
    expect(saveWikiPage).not.toHaveBeenCalled()
  })

  it('書けないスペースではテンプレートを引かない', async () => {
    vi.mocked(getWikiSpaceByKey).mockRejectedValue(errInvalidOperation())
    await errorOf(saveWikiPageForMcp(human, { space: 'DOCS', template: '議事録' }))
    expect(renderWikiTemplate).not.toHaveBeenCalled()
  })
})

describe('saveWikiPageForMcp: 作成', () => {
  it('ref が無ければ、スペースの書き込み権限を確かめてから親・タグ・位置を解決して作る', async () => {
    const result = await saveWikiPageForMcp(agentAuth(), {
      space: 'docs',
      title: '新しいページ',
      content: '本文',
      parent: 'DOCS/3',
      position: 2,
      tags: ['設計'],
      ticketId: 'ABC-42',
      message: '初版',
    })

    expect(getWikiSpaceByKey).toHaveBeenCalledWith(agentAuth().user, 'docs', 'write')
    expect(resolveWikiTagIdsByName).toHaveBeenCalledWith(SPACE_ID, ['設計'])
    expect(createWikiPage).toHaveBeenCalledWith(
      agentAuth().user,
      { via: 'mcp' },
      SPACE_ID,
      { title: '新しいページ', content: '本文', type: undefined, parentId: 'page-3', position: 1, tagIds: ['tag-1'] },
      { ticketId: 'ticket-1', message: '初版' },
    )
    expect(result).toEqual({
      result: 'created',
      ref: 'DOCS/12',
      url: 'http://localhost:3000/wiki/DOCS/12',
      updatedAt: SAVED_AT,
    })
  })

  it('type を省くと、本文の front matter が type: design_doc なら設計書として作り、それ以外は区分の既定に任せる', async () => {
    const typeOf = async (input: { content?: string; type?: 'page' | 'design_doc' }) => {
      vi.mocked(createWikiPage).mockClear()
      await saveWikiPageForMcp(human, { space: 'DOCS', title: 't', ...input })
      return vi.mocked(createWikiPage).mock.calls[0][3].type
    }
    const designDoc = '---\ntype: design_doc\ntitle: ログイン\n---\n\n# 概要'

    expect(await typeOf({ content: designDoc })).toBe('design_doc')
    expect(await typeOf({ content: '# 概要' })).toBeUndefined()
    expect(await typeOf({})).toBeUndefined()
    expect(await typeOf({ content: designDoc, type: 'page' }), '指定した type を優先する').toBe('page')
    expect(await typeOf({ content: '# 概要', type: 'design_doc' })).toBe('design_doc')
  })

  it('設計書スペースでも、ロックの前に読んだ区分で種類を決めず createWikiPage に任せる', async () => {
    vi.mocked(getWikiSpaceByKey).mockResolvedValue({
      space: { id: SPACE_ID, key: 'SPEC', name: '設計書' },
      access: { spaceId: SPACE_ID, key: 'SPEC', type: 'design_doc', canWrite: true },
    } as never)

    await saveWikiPageForMcp(human, { space: 'SPEC', title: 't', content: '# 概要' })
    expect(vi.mocked(createWikiPage).mock.calls[0][3].type).toBeUndefined()
  })

  it('設計書に警告があれば、行番号(1 始まり)と内容を結果に含める。通常のページには付けない', async () => {
    const input = { space: 'DOCS', title: '設計書', content: BROKEN_DOC }
    const result = await saveWikiPageForMcp(human, input)
    expect(result).toMatchObject({ result: 'created', warnings: [{ line: 7, message: BOX_WARNING }] })

    expect(await saveWikiPageForMcp(human, { ...input, type: 'page' })).not.toHaveProperty('warnings')
  })

  it('space か title が無ければエラー', async () => {
    expect((await errorOf(saveWikiPageForMcp(human, { title: 't' }))).errorType).toBe(VALIDATION_ERROR)
    expect((await errorOf(saveWikiPageForMcp(human, { space: 'DOCS' }))).errorType).toBe(VALIDATION_ERROR)
    expect(createWikiPage).not.toHaveBeenCalled()
  })

  it('作成で edits / expectedUpdatedAt は受けない', async () => {
    const error = await errorOf(
      saveWikiPageForMcp(human, { space: 'DOCS', title: 't', edits: [{ oldText: 'a', newText: 'b' }] }),
    )
    expect(error.errorType).toBe(VALIDATION_ERROR)
  })

  it('別のスペースのページは親にできない', async () => {
    const error = await errorOf(saveWikiPageForMcp(human, { space: 'DOCS', title: 't', parent: 'OPS/3' }))
    expect(error.message).toContain('same space')
  })

  it('書き込めないスペースでは、親やタグを引く前に弾く', async () => {
    vi.mocked(getWikiSpaceByKey).mockRejectedValue(errInvalidOperation())

    await errorOf(saveWikiPageForMcp(human, { space: 'DOCS', title: 't', parent: 'DOCS/3', tags: ['x'] }))
    expect(findWikiPageByNumber).not.toHaveBeenCalled()
    expect(resolveWikiTagIdsByName).not.toHaveBeenCalled()
  })
})

describe('saveWikiPageForMcp: 更新', () => {
  /** saveWikiPage に渡した変更 */
  const changeOf = (call = 0) => vi.mocked(saveWikiPage).mock.calls[call][3]
  const optsOf = (call = 0) => vi.mocked(saveWikiPage).mock.calls[call][4]

  it('渡した項目だけを更新し、expectedUpdatedAt をそのまま渡す', async () => {
    await saveWikiPageForMcp(human, {
      ref: 'DOCS/12',
      title: '改名',
      expectedUpdatedAt: READ_AT.toISOString(),
      message: '名前を揃える',
    })

    expect(saveWikiPage).toHaveBeenCalledWith(
      human.user,
      { via: 'mcp' },
      PAGE_ID,
      { patch: { title: '改名', content: undefined, tagIds: undefined }, move: undefined },
      { expectedUpdatedAt: READ_AT.toISOString(), ticketId: null, message: '名前を揃える' },
    )
  })

  it('type は渡したときだけ変え、type だけでも保存する(本文の front matter からは推定しない)', async () => {
    await saveWikiPageForMcp(human, { ref: 'DOCS/12', type: 'design_doc' })
    expect(changeOf(0).patch).toEqual({ title: undefined, content: undefined, type: 'design_doc', tagIds: undefined })

    await saveWikiPageForMcp(human, { ref: 'DOCS/12', content: '---\ntype: design_doc\n---\n' })
    expect(changeOf(1).patch?.type).toBeUndefined()
  })

  it('edits はロックの後に読む今の本文へ当てる関数で渡し、指定が無くても読んだ時点の updatedAt で楽観ロックをかける', async () => {
    await saveWikiPageForMcp(human, { ref: 'DOCS/12', edits: [{ oldText: '古い手順', newText: '新しい手順' }] })

    const content = changeOf().patch?.content
    expect(typeof content).toBe('function')
    expect((content as (current: string) => string)('# 手順\n古い手順\n')).toBe('# 手順\n新しい手順\n')
    expect(optsOf()).toEqual({ expectedUpdatedAt: READ_AT.toISOString(), ticketId: null })
  })

  it('edits でも、渡した expectedUpdatedAt を優先する', async () => {
    await saveWikiPageForMcp(human, {
      ref: 'DOCS/12',
      edits: [{ oldText: '古い手順', newText: '新しい手順' }],
      expectedUpdatedAt: '2026-10-01T00:00:00.000Z',
    })
    expect(optsOf()?.expectedUpdatedAt).toBe('2026-10-01T00:00:00.000Z')
  })

  it('content と edits の同時指定・space の指定・何も無い保存はエラー', async () => {
    const cases = [
      { ref: 'DOCS/12', content: 'x', edits: [{ oldText: 'a', newText: 'b' }] },
      { ref: 'DOCS/12', space: 'OPS', title: 't' },
      { ref: 'DOCS/12' },
    ]
    for (const input of cases) {
      expect((await errorOf(saveWikiPageForMcp(human, input))).errorType).toBe(VALIDATION_ERROR)
    }
    expect(saveWikiPage).not.toHaveBeenCalled()
  })

  it('無いページはエラーにし、ref の形式違いも入力エラーにする', async () => {
    expect((await errorOf(saveWikiPageForMcp(human, { ref: 'DOCS/99', title: 't' }))).message).toContain(
      'No page DOCS/99',
    )
    expect((await errorOf(saveWikiPageForMcp(human, { ref: 'DOCS-12', title: 't' }))).message).toContain('KEY/number')
  })

  it('position だけなら、親を渡さず(今の親のまま)0 始まりの位置へ移す', async () => {
    const result = await saveWikiPageForMcp(human, { ref: 'DOCS/12', position: 1 })

    expect(changeOf()).toEqual({ patch: undefined, move: { parentId: undefined, position: 0 } })
    expect(optsOf()).toEqual({ expectedUpdatedAt: undefined, ticketId: null })
    expect(result.result).toBe('moved')
  })

  it('今と同じ親を位置なしで渡しても動かさない(末尾へ送らない)', async () => {
    const result = await saveWikiPageForMcp(human, { ref: 'DOCS/12', title: '改名', parent: 'DOCS/1' })

    expect(changeOf().move).toBeUndefined()
    expect(result.result).toBe('updated')
    expect((await saveWikiPageForMcp(human, { ref: 'DOCS/12', parent: 'DOCS/1' })).result).toBe('unchanged')
    expect(saveWikiPage).toHaveBeenCalledTimes(1)
  })

  it('無い親は、何も書く前にエラーにする', async () => {
    const error = await errorOf(saveWikiPageForMcp(human, { ref: 'DOCS/12', title: '改名', parent: 'DOCS/99' }))

    expect(error.message).toContain('No page DOCS/99')
    expect(saveWikiPage).not.toHaveBeenCalled()
  })

  it('parent: null はスペース直下への移動', async () => {
    await saveWikiPageForMcp(human, { ref: 'DOCS/12', parent: null })

    expect(changeOf().move).toEqual({ parentId: null, position: undefined })
  })

  it('内容と移動を一度に渡すと、1 回の saveWikiPage にまとめ、結果を updated+moved で返す', async () => {
    const result = await saveWikiPageForMcp(human, { ref: 'DOCS/12', title: '改名', parent: 'DOCS/3' })

    expect(saveWikiPage).toHaveBeenCalledTimes(1)
    expect(changeOf()).toEqual({
      patch: { title: '改名', content: undefined, type: undefined, tagIds: undefined },
      move: { parentId: 'page-3', position: undefined },
    })
    expect(result).toMatchObject({ result: 'updated+moved', updatedAt: MOVED_AT })
  })

  it('保存のエラー(移動の失敗を含む)はそのまま返す', async () => {
    vi.mocked(saveWikiPage).mockRejectedValue(new ClientError(WIKI_PAGE_TOO_DEEP, 'too deep'))

    const error = await errorOf(saveWikiPageForMcp(human, { ref: 'DOCS/12', title: '改名', parent: 'DOCS/3' }))
    expect(error.errorType).toBe(WIKI_PAGE_TOO_DEEP)
    expect(error.message).toBe('too deep')
  })

  it.each([
    ['content', { content: BROKEN_DOC }],
    ['edits', { edits: [{ oldText: 'a', newText: 'b' }] }],
    ['type', { type: 'design_doc' as const }],
  ])('%s を渡した更新では、保存した設計書の警告を返す', async (_, change) => {
    const result = await saveWikiPageForMcp(human, { ref: 'DOCS/12', ...change })
    expect(result).toMatchObject({ result: 'updated', warnings: [{ line: 7, message: BOX_WARNING }] })
  })

  it('タイトル・タグ・移動だけの保存では警告を返さない', async () => {
    for (const change of [{ title: '改名' }, { tags: ['設計'] }, { position: 1 }]) {
      expect(await saveWikiPageForMcp(human, { ref: 'DOCS/12', ...change })).not.toHaveProperty('warnings')
    }
  })

  it('何も変わらなければ unchanged', async () => {
    vi.mocked(saveWikiPage).mockResolvedValue({ written: writeResult('unchanged', READ_AT), changes: [] })

    expect((await saveWikiPageForMcp(human, { ref: 'DOCS/12', title: '同じ' })).result).toBe('unchanged')
  })
})

describe('deleteWikiPageForMcp', () => {
  it('recursive と ticketId を渡して削除する', async () => {
    expect(await deleteWikiPageForMcp(human, { ref: 'DOCS/12', recursive: true, ticketId: 'ABC-42' })).toEqual({
      deleted: 1,
    })
    expect(getWikiSpaceByKey).toHaveBeenCalledWith(human.user, 'DOCS', 'write')
    expect(deleteWikiPage).toHaveBeenCalledWith(human.user, { via: 'mcp' }, PAGE_ID, {
      recursive: true,
      ticketId: 'ticket-1',
    })
  })

  it('無いページは deleted: 0 を返す(繰り返しても結果が変わらない)', async () => {
    expect(await deleteWikiPageForMcp(human, { ref: 'DOCS/99' })).toEqual({ deleted: 0 })
    expect(deleteWikiPage).not.toHaveBeenCalled()
  })

  it('エージェントの recursive はページを引く前に拒否し、何も消さない', async () => {
    const error = await errorOf(deleteWikiPageForMcp(agentAuth(), { ref: 'DOCS/12', recursive: true }))

    expect(error.errorType).toBe(WIKI_AGENT_RECURSIVE_DELETE_DENIED)
    expect(getWikiSpaceByKey).not.toHaveBeenCalled()
    expect(deleteWikiPage).not.toHaveBeenCalled()
  })

  it('Wiki 配下ごとの削除を委任されたエージェントは、代理ユーザーもスペースに書き込めれば配下ごと消せる', async () => {
    const proxy = { id: 'proxy-1', role: null }
    const agent = agentAuth({ delegations: ['wikiRecursiveDelete'] })
    vi.mocked(resolveDelegateForWrite).mockResolvedValue(proxy)
    vi.mocked(assertWikiSpaceAccess).mockResolvedValue({} as never)

    expect(await deleteWikiPageForMcp(agent, { ref: 'DOCS/12', recursive: true })).toEqual({ deleted: 1 })
    expect(resolveDelegateForWrite).toHaveBeenCalledWith(agent.user.id, 'wikiRecursiveDelete', prisma)
    expect(assertWikiSpaceAccess).toHaveBeenCalledWith(proxy, SPACE_ID, 'write', prisma)
    expect(vi.mocked(deleteWikiPage).mock.calls[0][3]).toEqual({
      recursive: true,
      ticketId: null,
      resolveDelegate: expect.any(Function),
    })
  })

  it('代理ユーザーがスペースに書き込めなければ配下ごとは消さない', async () => {
    vi.mocked(resolveDelegateForWrite).mockResolvedValue({ id: 'proxy-1', role: null })
    vi.mocked(assertWikiSpaceAccess).mockRejectedValueOnce(errInvalidOperation())

    const error = await errorOf(
      deleteWikiPageForMcp(agentAuth({ delegations: ['wikiRecursiveDelete'] }), { ref: 'DOCS/12', recursive: true }),
    )
    expect(error.errorType).toBe(WIKI_AGENT_RECURSIVE_DELETE_DENIED)
    expect(error.message).toMatch(/proxy user cannot write/)
  })

  it('書き込み時に委任が無効なら、代理ユーザーの書き込み権限を調べずに拒否する', async () => {
    await expect(
      deleteWikiPageForMcp(agentAuth({ delegations: ['wikiRecursiveDelete'] }), { ref: 'DOCS/12', recursive: true }),
    ).rejects.toMatchObject({ errorType: WIKI_AGENT_RECURSIVE_DELETE_DENIED })
    expect(assertWikiSpaceAccess).not.toHaveBeenCalled()
  })

  it('エージェントでも recursive なしなら1ページを消せる', async () => {
    expect(await deleteWikiPageForMcp(agentAuth(), { ref: 'DOCS/12', recursive: false })).toEqual({ deleted: 1 })
    expect(vi.mocked(deleteWikiPage).mock.calls[0][3]).toEqual({ recursive: false, ticketId: null })
  })

  it('エージェントが子を持つページを消そうとしたら、recursive ではなく報告での提案を案内する', async () => {
    vi.mocked(deleteWikiPage).mockRejectedValue(new ClientError('WIKI_PAGE_HAS_CHILDREN', 'delete with recursive=true'))

    const error = await errorOf(deleteWikiPageForMcp(agentAuth(), { ref: 'DOCS/12' }))
    expect(error.errorType).toBe('WIKI_PAGE_HAS_CHILDREN')
    expect(error.message).not.toContain('recursive=true')
    expect(error.message).toContain('in your report')
  })

  it('子を持つページを recursive なしで消そうとしたエラーはそのまま返す', async () => {
    vi.mocked(deleteWikiPage).mockRejectedValue(new ClientError('WIKI_PAGE_HAS_CHILDREN', 'has children'))

    expect((await errorOf(deleteWikiPageForMcp(human, { ref: 'DOCS/12' }))).errorType).toBe('WIKI_PAGE_HAS_CHILDREN')
    expect(vi.mocked(deleteWikiPage).mock.calls[0][3]).toEqual({ recursive: undefined, ticketId: null })
  })
})

const PAGE_CONTENT =
  '# 概要\n前書き\n## 手順\n手順の本文 ![図](/api/upload/019eef64-6cc1-78f1-8f50-1ef86986289a.webp)\n## 運用\n運用の本文'

const pageDetail = () =>
  ({
    space: { id: SPACE_ID, key: 'DOCS', name: '開発ドキュメント' },
    access: { canWrite: false },
    page: {
      id: PAGE_ID,
      number: 12,
      title: 'API',
      content: PAGE_CONTENT,
      type: 'page',
      updatedAt: READ_AT,
      updatedBy: { name: 'tester' },
      tags: [{ tag: { id: 't1', name: '設計' } }],
    },
    ancestors: [{ number: 1, title: '設計' }],
    children: [{ number: 13, title: '認証' }],
    tree: [],
  }) as never

describe('getWikiPageForMcp', () => {
  beforeEach(() => {
    vi.mocked(getWikiPage).mockResolvedValue(pageDetail())
  })

  it('パンくず・子ページを ref 付きで、種類・タグ名・updatedAt・canEdit と一緒に返す', async () => {
    const result = await getWikiPageForMcp(human, { ref: 'docs/12' })

    expect(getWikiPage).toHaveBeenCalledWith(human.user, 'DOCS', 12)
    expect(result).toMatchObject({
      ref: 'DOCS/12',
      url: 'http://localhost:3000/wiki/DOCS/12',
      title: 'API',
      type: 'page',
      breadcrumbs: [{ ref: 'DOCS/1', title: '設計' }],
      children: [{ ref: 'DOCS/13', title: '認証' }],
      tags: ['設計'],
      content: PAGE_CONTENT,
      attachmentKeys: ['019eef64-6cc1-78f1-8f50-1ef86986289a.webp'],
      updatedAt: READ_AT,
      canEdit: false,
    })
  })

  it('section を渡すとその節だけを返し、添付のキーも節の中から拾う', async () => {
    const result = await getWikiPageForMcp(human, { ref: 'DOCS/12', section: '運用' })

    expect(result).toMatchObject({ section: '運用', content: '## 運用\n運用の本文' })
    expect(result).not.toHaveProperty('attachmentKeys')
  })

  it('見出しが無ければ、見出しの一覧を添えたエラー', async () => {
    const error = await errorOf(getWikiPageForMcp(human, { ref: 'DOCS/12', section: '存在しない' }))

    expect(error.errorType).toBe(VALIDATION_ERROR)
    expect(error.message).toContain('# 概要 | ## 手順 | ## 運用')
  })

  it('設計書の警告を、返した content の行番号で返す。節を指定するとその節の分だけにする', async () => {
    const content = `${BROKEN_DOC}\n## 運用\n運用の本文`
    const detail = pageDetail() as unknown as { page: Record<string, unknown> }
    vi.mocked(getWikiPage).mockResolvedValue({
      ...detail,
      page: { ...detail.page, type: 'design_doc', content },
    } as never)

    for (const [section, line] of [
      [undefined, 7],
      ['図', 4],
    ] as const) {
      const result = await getWikiPageForMcp(human, { ref: 'DOCS/12', section })
      expect(result.warnings).toEqual([{ line, message: BOX_WARNING }])
      expect(result.content.split('\n')[line - 1]).toBe('│ a   │')
    }
    expect(await getWikiPageForMcp(human, { ref: 'DOCS/12', section: '運用' })).not.toHaveProperty('warnings')
  })

  describe('先頭の front matter', () => {
    const CONTENT = '---\ntype: design_doc\n# 版管理メモ\n---\n## 概要\n本文'
    const withPage = (type: string) => {
      const detail = pageDetail() as unknown as { page: Record<string, unknown> }
      vi.mocked(getWikiPage).mockResolvedValue({ ...detail, page: { ...detail.page, type, content: CONTENT } } as never)
    }

    it('設計書では、front matter の YAML コメント行を section にも見出しの一覧にも出さない', async () => {
      withPage('design_doc')
      const error = await errorOf(getWikiPageForMcp(human, { ref: 'DOCS/12', section: '版管理メモ' }))

      expect(error.errorType).toBe(VALIDATION_ERROR)
      expect(error.message).toMatch(/Headings: ## 概要$/)
    })

    it('通常のページでは、区切り線の間の # も見出しとして扱う(画面でも見出しとして表示される)', async () => {
      withPage('page')
      const result = await getWikiPageForMcp(human, { ref: 'DOCS/12', section: '版管理メモ' })

      expect(result).toMatchObject({ section: '版管理メモ', content: '# 版管理メモ\n---\n## 概要\n本文' })
    })
  })
})

describe('listWikiSpacesForMcp', () => {
  it('スペースの区分を返し、説明とアーカイブは該当するときだけ載せる', async () => {
    const base = { description: null, visibility: 'restricted', role: 'editor', canWrite: true, archived: false }
    vi.mocked(listWikiSpaces).mockResolvedValue([
      { ...base, key: 'DOCS', name: '開発', type: 'mixed' },
      { ...base, key: 'SPEC', name: '設計書', description: '基本設計', type: 'design_doc', archived: true },
    ] as never)

    expect(await listWikiSpacesForMcp(human, {})).toEqual([
      { key: 'DOCS', name: '開発', visibility: 'restricted', type: 'mixed', role: 'editor', canWrite: true },
      {
        key: 'SPEC',
        name: '設計書',
        description: '基本設計',
        visibility: 'restricted',
        type: 'design_doc',
        role: 'editor',
        canWrite: true,
        archived: true,
      },
    ])
  })
})

describe('getWikiTreeForMcp', () => {
  beforeEach(() => {
    vi.mocked(getWikiSpaceByKey).mockResolvedValue({
      space: { id: SPACE_ID, key: 'DOCS', name: '開発ドキュメント', type: 'mixed' },
      access: { canWrite: true },
    } as never)
    vi.mocked(listWikiTags).mockResolvedValue([{ id: 't1', name: '設計', color: 'red', order: 1 }])
    vi.mocked(getWikiTree).mockResolvedValue([
      { id: 'p1', parentId: null, number: 1, title: '設計', order: 0, tagIds: ['t1'] },
      { id: 'p2', parentId: 'p1', number: 2, title: 'API', order: 0, tagIds: [] },
      { id: 'p3', parentId: 'p2', number: 3, title: '認証', order: 0, tagIds: [] },
    ])
  })

  it('ref・タイトル・タグ名の入れ子で返し、depth を超えた子は childCount にする', async () => {
    expect(await getWikiTreeForMcp(human, { space: 'DOCS', depth: 2 })).toEqual({
      space: { key: 'DOCS', name: '開発ドキュメント' },
      pages: [
        {
          ref: 'DOCS/1',
          title: '設計',
          tags: ['設計'],
          children: [{ ref: 'DOCS/2', title: 'API', childCount: 1 }],
        },
      ],
      totalPages: 3,
    })
  })

  it('書けるスペースにテンプレートがあれば、名前と種類を templates に並べる', async () => {
    vi.mocked(listWikiTemplateNames).mockResolvedValue([
      { id: 'tp1', name: '議事録', title: '{{date}} 定例', type: 'page' },
      { id: 'tp2', name: '設計書', title: '', type: 'design_doc' },
    ])
    expect(await getWikiTreeForMcp(human, { space: 'DOCS' })).toMatchObject({
      templates: [
        { name: '議事録', type: 'page' },
        { name: '設計書', type: 'design_doc' },
      ],
    })
    expect(listWikiTemplateNames).toHaveBeenCalledWith(SPACE_ID)
  })

  it('書けないスペースではテンプレートを引かず、templates を省く', async () => {
    vi.mocked(getWikiSpaceByKey).mockResolvedValue({
      space: { id: SPACE_ID, key: 'DOCS', name: '開発ドキュメント', type: 'mixed' },
      access: { canWrite: false },
    } as never)
    expect(await getWikiTreeForMcp(human, { space: 'DOCS' })).not.toHaveProperty('templates')
    expect(listWikiTemplateNames).not.toHaveBeenCalled()
  })

  it('アナウンス用スペースは、作成日時の新しい順の平らな一覧で返す。root はエラー', async () => {
    vi.mocked(getWikiSpaceByKey).mockResolvedValue({
      space: { id: SPACE_ID, key: 'NEWS', name: 'お知らせ', type: 'announcement' },
      access: { canWrite: false },
    } as never)
    const createdAt = new Date('2026-11-20T00:00:00.000Z')
    vi.mocked(listRecentWikiAnnouncements).mockResolvedValue({
      items: [
        { number: 5, title: '新しい', createdAt, tagIds: ['t1'] },
        { number: 4, title: '古い', createdAt: new Date('2026-10-01T00:00:00.000Z'), tagIds: [] },
      ],
      total: 230,
    })

    expect(await getWikiTreeForMcp(human, { space: 'NEWS', depth: 1 })).toEqual({
      space: { key: 'NEWS', name: 'お知らせ', type: 'announcement' },
      pages: [
        { ref: 'NEWS/5', title: '新しい', tags: ['設計'], createdAt },
        { ref: 'NEWS/4', title: '古い', createdAt: new Date('2026-10-01T00:00:00.000Z') },
      ],
      totalPages: 230,
      limitReached: true,
    })
    expect(getWikiTree).not.toHaveBeenCalled()
    expect((await errorOf(getWikiTreeForMcp(human, { space: 'NEWS', root: 'NEWS/5' }))).errorType).toBe(
      VALIDATION_ERROR,
    )
  })

  it('root を渡すとその配下だけを返す。別スペースの root はエラー', async () => {
    expect(await getWikiTreeForMcp(human, { space: 'DOCS', root: 'DOCS/2' })).toMatchObject({
      root: { ref: 'DOCS/2', title: 'API' },
      pages: [{ ref: 'DOCS/3', title: '認証' }],
    })
    expect((await errorOf(getWikiTreeForMcp(human, { space: 'DOCS', root: 'OPS/2' }))).errorType).toBe(VALIDATION_ERROR)
  })
})

describe('searchWikiForMcp', () => {
  it('語もタグも無ければエラー', async () => {
    expect((await errorOf(searchWikiForMcp(human, { keyword: '  ' }))).errorType).toBe(VALIDATION_ERROR)
    expect(searchWikiPages).not.toHaveBeenCalled()
  })

  it('ヒットをスペースのキーとタグ名で返し、上限まで返したら limitReached を付ける', async () => {
    vi.mocked(searchWikiPages).mockResolvedValue([
      {
        id: 'p1',
        ref: 'DOCS/1',
        space: { id: SPACE_ID, key: 'DOCS', name: '開発', type: 'mixed' },
        number: 1,
        title: '設計',
        updatedAt: READ_AT,
        tags: [{ id: 't1', name: '設計', color: 'red' }],
        breadcrumbs: [],
        snippet: '…設計の…',
      },
    ])

    const result = await searchWikiForMcp(human, { keyword: '設計', space: 'DOCS', limit: 1 })

    expect(searchWikiPages).toHaveBeenCalledWith(human.user, {
      keyword: '設計',
      space: 'DOCS',
      tags: undefined,
      limit: 1,
    })
    expect(result).toEqual({
      pages: [{ ref: 'DOCS/1', title: '設計', space: 'DOCS', tags: ['設計'], snippet: '…設計の…', updatedAt: READ_AT }],
      limitReached: true,
    })
  })
})

describe('registerWikiTools', () => {
  const connect = () => {
    const server = new McpServer({ name: 'devuntu', version: '1.0.0' })
    registerWikiTools(server, human)
    return connectMcpServer(server)
  }

  it('6ツールを読み取り / 書き込みの注釈付きで登録する', async () => {
    const { tools } = await (await connect()).listTools()
    const annotations = Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations]))

    expect(annotations).toEqual({
      list_wiki_spaces: TOOL_ANNOTATIONS.readOnly,
      get_wiki_tree: TOOL_ANNOTATIONS.readOnly,
      search_wiki: TOOL_ANNOTATIONS.readOnly,
      get_wiki_page: TOOL_ANNOTATIONS.readOnly,
      save_wiki_page: TOOL_ANNOTATIONS.destructive,
      delete_wiki_page: TOOL_ANNOTATIONS.destructiveIdempotent,
    })
  })

  it('入力スキーマ: ページは ref で受け、save は作成と更新・移動の項目を、delete は recursive を持つ', async () => {
    const { tools } = await (await connect()).listTools()
    const props = (name: string) => Object.keys(tools.find((tool) => tool.name === name)?.inputSchema.properties ?? {})
    const required = (name: string) => tools.find((tool) => tool.name === name)?.inputSchema.required ?? []

    expect(props('save_wiki_page').toSorted()).toEqual(
      [
        'content',
        'edits',
        'expectedUpdatedAt',
        'message',
        'parent',
        'position',
        'ref',
        'space',
        'tags',
        'template',
        'ticketId',
        'title',
        'type',
      ].toSorted(),
    )
    expect(required('save_wiki_page')).toEqual([])
    expect(props('delete_wiki_page').toSorted()).toEqual(['recursive', 'ref', 'ticketId'])
    expect(required('delete_wiki_page')).toEqual(['ref'])
    expect(props('get_wiki_page').toSorted()).toEqual(['ref', 'section'])
    expect(props('get_wiki_tree').toSorted()).toEqual(['depth', 'root', 'space'])
    expect(props('search_wiki').toSorted()).toEqual(['keyword', 'limit', 'space', 'tags'])
    expect(props('list_wiki_spaces')).toEqual(['includeArchived'])
  })

  it('delete_wiki_page の配下の削除の案内は、エージェントには recursive を使えないことを伝える', async () => {
    const descriptionOf = async (auth: typeof human) => {
      const server = new McpServer({ name: 'devuntu', version: '1.0.0' })
      registerWikiTools(server, auth)
      const { tools } = await (await connectMcpServer(server)).listTools()
      return tools.find((tool) => tool.name === 'delete_wiki_page')?.description ?? ''
    }

    expect(await descriptionOf(human)).toContain('confirm with the user before deleting descendants')
    const agent = await descriptionOf(agentAuth())
    expect(agent).toContain('cannot use recursive=true')
    expect(agent).not.toContain('confirm with the user')
  })

  it('スキーマで recursive=true を受け付けるのは人と委任されたエージェントだけ', async () => {
    const clientOf = async (auth: typeof human) => {
      const server = new McpServer({ name: 'devuntu', version: '1.0.0' })
      registerWikiTools(server, auth)
      return connectMcpServer(server)
    }
    for (const auth of [human, agentAuth({ delegations: ['wikiRecursiveDelete'] })]) {
      const { tools } = await (await clientOf(auth)).listTools()
      expect(tools.find((tool) => tool.name === 'delete_wiki_page')?.inputSchema.properties?.recursive).toMatchObject({
        type: 'boolean',
      })
    }
    const client = await clientOf(agentAuth())
    const { tools } = await client.listTools()
    expect(tools.find((tool) => tool.name === 'delete_wiki_page')?.inputSchema.properties?.recursive).toMatchObject({
      const: false,
    })
    const deleteWith = (recursive: boolean) =>
      client.callTool({ name: 'delete_wiki_page', arguments: { ref: 'DOCS/12', recursive } })
    expect((await deleteWith(true)).isError).toBe(true)
    expect(deleteWikiPage).not.toHaveBeenCalled()
    expect((await deleteWith(false)).isError).toBeFalsy()
    expect(deleteWikiPage).toHaveBeenCalledOnce()
  })

  it('未知の項目・範囲外の position は入力エラーにする', async () => {
    const client = await connect()

    const unknown = await client.callTool({ name: 'save_wiki_page', arguments: { ref: 'DOCS/12', recursive: true } })
    const position = await client.callTool({ name: 'save_wiki_page', arguments: { ref: 'DOCS/12', position: 0 } })

    expect(unknown.isError).toBe(true)
    expect(position.isError).toBe(true)
    expect(saveWikiPage).not.toHaveBeenCalled()
  })
})
