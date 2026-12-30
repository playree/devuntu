/**
 * HTTP/OAuth を経由せず、SDK の InMemoryTransport でツールの入出力だけを検証する。
 *
 * get_ticket/search_tickets は `@/lib/mcp-ticket` を vi.mock し、ツールへの登録・引数の受け渡し・
 * 返り値の text 化のみを見る(DB を伴う実際のクエリはこのリポジトリの他の Server Action と同様に
 * 単体テストの対象外としている)。
 */

import { logger } from '@/lib/logger'
import { TOOL_ANNOTATIONS } from '@/lib/mcp/mcp'
import { getBoardForMcp, listBoardsForMcp } from '@/lib/mcp/mcp-board'
import {
  addTicketCommentForMcp,
  createTicketForMcp,
  deleteTicketCommentForMcp,
  deleteTicketForMcp,
  getTicketForMcp,
  linkRelatedTicketForMcp,
  linkTicketArtifactForMcp,
  reportTicketCriteriaForMcp,
  searchTicketsForMcp,
  setAgentModeForMcp,
  unlinkTicketArtifactForMcp,
  unlinkTicketRelationForMcp,
  updateTicketCommentForMcp,
  updateTicketForMcp,
} from '@/lib/mcp/mcp-ticket'
import { MCP_INTERNAL_ERROR_MESSAGE } from '@/lib/mcp/mcp-tool-error'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectDevuntuMcp } from '../../helpers/mcp-client'
import * as fakeAuth from '../../helpers/resource-auth'

vi.mock('@/lib/mcp/mcp-board', () => ({
  listBoardsForMcp: vi.fn(),
  getBoardForMcp: vi.fn(),
}))

vi.mock('@/lib/mcp/mcp-ticket', () => ({
  MCP_ASSIGNEE_ME: 'me',
  getTicketForMcp: vi.fn(),
  searchTicketsForMcp: vi.fn(),
  createTicketForMcp: vi.fn(),
  updateTicketForMcp: vi.fn(),
  deleteTicketForMcp: vi.fn(),
  addTicketCommentForMcp: vi.fn(),
  updateTicketCommentForMcp: vi.fn(),
  deleteTicketCommentForMcp: vi.fn(),
  linkTicketArtifactForMcp: vi.fn(),
  unlinkTicketArtifactForMcp: vi.fn(),
  linkRelatedTicketForMcp: vi.fn(),
  unlinkTicketRelationForMcp: vi.fn(),
  reportTicketCriteriaForMcp: vi.fn(),
  setAgentModeForMcp: vi.fn(),
}))

const auth = fakeAuth.oauthAuth()
const agentAuth = fakeAuth.agentAuth()
const patAuth = fakeAuth.patAuth()
const readOnlyAuth = fakeAuth.patAuth({ readOnly: true })

const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u

describe('createDevuntuMcpServer', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('全ツールが tools/list に現れる', async () => {
    const { tools } = await (await connectDevuntuMcp()).listTools()
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        'ping',
        'echo',
        'list_boards',
        'get_board',
        'get_ticket',
        'search_tickets',
        'create_ticket',
        'update_ticket',
        'delete_ticket',
        'add_ticket_comment',
        'update_ticket_comment',
        'delete_ticket_comment',
        'link_ticket_artifact',
        'unlink_ticket_artifact',
        'link_related_ticket',
        'unlink_ticket_relation',
        'create_image_upload_token',
        'upload_image',
        'get_image',
        'create_file_upload_token',
        'get_file',
        'get_skill_install_guide',
      ]),
    )
  })

  it('サーバー名は人間の経路(OAuth / ユーザートークン)では devuntu、エージェントだけ devuntu-agent', async () => {
    expect((await connectDevuntuMcp()).getServerVersion()?.name).toBe('devuntu')
    expect((await connectDevuntuMcp(patAuth)).getServerVersion()?.name).toBe('devuntu')
    expect((await connectDevuntuMcp(agentAuth)).getServerVersion()?.name).toBe('devuntu-agent')
  })

  it('初期化応答の instructions で対応の作法を伝える(エージェントには自動運用の手順を優先させる)', async () => {
    for (const humanAuth of [auth, patAuth]) {
      const instructions = (await connectDevuntuMcp(humanAuth)).getInstructions() ?? ''
      expect(instructions).toContain('type=plan')
      expect(instructions).toContain('type=report')
      expect(instructions).toContain('link_ticket_artifact')
      expect(instructions).toContain('status to doing')
    }

    const agentInstructions = (await connectDevuntuMcp(agentAuth)).getInstructions() ?? ''
    expect(agentInstructions).toContain('get_agent_task')
    expect(agentInstructions).not.toContain('status to doing')
  })

  it('create_ticket / update_ticket で完了条件を content ではなく acceptanceCriteria へ誘導する', async () => {
    const { tools } = await (await connectDevuntuMcp()).listTools()
    for (const name of ['create_ticket', 'update_ticket']) {
      const tool = tools.find((t) => t.name === name)
      const properties = tool?.inputSchema.properties as Record<string, { description?: string }>
      expect(tool?.description).toContain('acceptanceCriteria')
      expect(properties.content.description).toContain('acceptanceCriteria')
      expect(properties.acceptanceCriteria.description).toContain('completion conditions')
    }
  })

  it('ツールの定義と instructions に日本語を含めない(英語に統一する)', async () => {
    for (const authKind of [auth, agentAuth, readOnlyAuth]) {
      const client = await connectDevuntuMcp(authKind)
      const { tools } = await client.listTools()
      expect(JSON.stringify(tools)).not.toMatch(JAPANESE)
      expect(client.getInstructions() ?? '').not.toMatch(JAPANESE)
    }
  })

  it('ツールの description もクライアントに切り詰められないよう短く保つ', async () => {
    for (const authKind of [auth, agentAuth]) {
      const { tools } = await (await connectDevuntuMcp(authKind)).listTools()
      for (const tool of tools) {
        expect(tool.description?.length ?? 0, tool.name).toBeLessThan(2000)
      }
    }
  })

  it('ツールの注釈は分類表のとおり(書き込むツールに readOnlyHint を付けない)', async () => {
    const expected: Record<string, keyof typeof TOOL_ANNOTATIONS> = {
      ping: 'readOnly',
      echo: 'readOnly',
      list_boards: 'readOnly',
      get_board: 'readOnly',
      get_ticket: 'readOnly',
      search_tickets: 'readOnly',
      get_image: 'readOnly',
      get_file: 'readOnly',
      get_agent_setup_guide: 'readOnly',
      get_skill_install_guide: 'readOnly',
      get_agent_task: 'readOnly',
      get_board_notes: 'readOnly',
      list_wiki_spaces: 'readOnly',
      get_wiki_tree: 'readOnly',
      search_wiki: 'readOnly',
      get_wiki_page: 'readOnly',
      create_ticket: 'additive',
      create_board: 'additive',
      add_ticket_comment: 'additive',
      create_image_upload_token: 'additive',
      create_file_upload_token: 'additive',
      upload_image: 'additive',
      propose_child_tickets: 'additive',
      link_ticket_artifact: 'additiveIdempotent',
      link_related_ticket: 'additiveIdempotent',
      update_ticket: 'destructive',
      finish_agent_task: 'destructive',
      save_board_note: 'destructive',
      save_wiki_page: 'destructive',
      update_ticket_comment: 'destructiveIdempotent',
      update_board: 'destructiveIdempotent',
      set_agent_mode: 'destructiveIdempotent',
      report_acceptance_criteria: 'destructiveIdempotent',
      delete_ticket: 'destructiveIdempotent',
      delete_ticket_comment: 'destructiveIdempotent',
      unlink_ticket_artifact: 'destructiveIdempotent',
      unlink_ticket_relation: 'destructiveIdempotent',
      delete_board_note: 'destructiveIdempotent',
      delete_wiki_page: 'destructiveIdempotent',
    }
    for (const authKind of [auth, patAuth, agentAuth]) {
      const { tools } = await (await connectDevuntuMcp(authKind)).listTools()
      for (const tool of tools) {
        expect(tool.name in expected, tool.name).toBe(true)
        expect(tool.annotations, tool.name).toEqual(TOOL_ANNOTATIONS[expected[tool.name]])
      }
    }
  })

  it('読み取り専用のトークンには、読み取りのツールだけをすべて出す', async () => {
    const full = (await (await connectDevuntuMcp(patAuth)).listTools()).tools
    const { tools } = await (await connectDevuntuMcp(readOnlyAuth)).listTools()

    expect(tools.map((tool) => tool.name)).toEqual(
      full.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name),
    )
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['get_ticket', 'search_tickets']))
    // 一覧に無いツールへ誘導しない
    const missing = full.filter((tool) => !tool.annotations?.readOnlyHint).map((tool) => tool.name)
    for (const tool of tools) {
      const text = JSON.stringify(tool)
      expect(
        missing.filter((name) => text.includes(name)),
        tool.name,
      ).toEqual([])
    }
  })

  it('読み取り専用のトークンで、書き込むツールを名前で呼んでも拒否し、処理を呼ばない', async () => {
    const client = await connectDevuntuMcp(readOnlyAuth)
    const writable = (await (await connectDevuntuMcp(patAuth)).listTools()).tools.filter(
      (tool) => !tool.annotations?.readOnlyHint,
    )
    expect(writable.length).toBeGreaterThan(0)

    for (const { name } of writable) {
      await expect(client.callTool({ name, arguments: {} }), name).rejects.toThrow('not found')
    }
    await expect(
      client.callTool({ name: 'add_ticket_comment', arguments: { ticketId: 'ABC-1', content: 'x' } }),
    ).rejects.toThrow('not found')
    expect(addTicketCommentForMcp).not.toHaveBeenCalled()
  })

  it('ユーザートークンの接続でも共通ツールは登録される', async () => {
    const { tools } = await (await connectDevuntuMcp(patAuth)).listTools()
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        'ping',
        'list_boards',
        'get_ticket',
        'search_tickets',
        'get_image',
        'get_agent_setup_guide',
        'get_skill_install_guide',
        'link_ticket_artifact',
        'get_board_notes',
        'save_board_note',
        'delete_board_note',
      ]),
    )
  })

  it('report_acceptance_criteria は人の経路にだけ出す(エージェントは finish_agent_task で申告する)', async () => {
    for (const humanAuth of [auth, patAuth]) {
      const { tools } = await (await connectDevuntuMcp(humanAuth)).listTools()
      expect(tools.map((tool) => tool.name)).toContain('report_acceptance_criteria')
    }
    const { tools } = await (await connectDevuntuMcp(agentAuth)).listTools()
    expect(tools.map((tool) => tool.name)).not.toContain('report_acceptance_criteria')
  })

  it('ボードの作成・設定とエージェントモードの変更は人の経路にだけ出す', async () => {
    const names = ['create_board', 'update_board', 'set_agent_mode']
    for (const humanAuth of [auth, patAuth]) {
      const { tools } = await (await connectDevuntuMcp(humanAuth)).listTools()
      expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(names))
    }
    const { tools } = await (await connectDevuntuMcp(agentAuth)).listTools()
    for (const name of names) {
      expect(tools.map((tool) => tool.name)).not.toContain(name)
    }
  })

  it('エージェントには、管理者が委任した機能グループのツールだけを出す', async () => {
    const namesOf = async (delegations: ResourceAuth['delegations']) => {
      const { tools } = await (await connectDevuntuMcp({ ...agentAuth, delegations })).listTools()
      return tools.map((tool) => tool.name)
    }

    expect(await namesOf(['createBoard'])).toEqual(expect.arrayContaining(['create_board']))
    expect(await namesOf(['createBoard'])).not.toEqual(expect.arrayContaining(['update_board']))
    expect(await namesOf(['manageBoard'])).toEqual(expect.arrayContaining(['update_board']))
    expect(await namesOf(['manageBoard'])).not.toContain('create_board')
    expect(await namesOf(['agentMode'])).toContain('set_agent_mode')
    const otherDelegations = await namesOf(['boardKnowledge', 'announcement', 'wikiRecursiveDelete'])
    for (const name of ['create_board', 'update_board', 'set_agent_mode']) {
      expect(otherDelegations).not.toContain(name)
    }
  })

  it('エージェントモードを委任されたエージェントには create_ticket の agentMode も出す', async () => {
    const { tools } = await (await connectDevuntuMcp({ ...agentAuth, delegations: ['agentMode'] })).listTools()
    expect(Object.keys(tools.find((tool) => tool.name === 'create_ticket')?.inputSchema.properties ?? {})).toContain(
      'agentMode',
    )
  })

  it('create_ticket の agentMode は人の経路にだけ出す(エージェントは承認者になれない)', async () => {
    const propertiesOf = async (authKind: typeof auth) => {
      const { tools } = await (await connectDevuntuMcp(authKind)).listTools()
      return Object.keys(tools.find((tool) => tool.name === 'create_ticket')?.inputSchema.properties ?? {})
    }
    expect(await propertiesOf(auth)).toContain('agentMode')
    expect(await propertiesOf(agentAuth)).not.toContain('agentMode')
  })

  it('set_agent_mode は ticketId と mode を渡し、null で選択待ちへ戻せる', async () => {
    vi.mocked(setAgentModeForMcp).mockResolvedValue({ id: 't1', agentMode: null })
    const client = await connectDevuntuMcp()

    await client.callTool({ name: 'set_agent_mode', arguments: { ticketId: 'ABC-1', mode: 'auto' } })
    await client.callTool({ name: 'set_agent_mode', arguments: { ticketId: 'ABC-1', mode: null } })

    expect(vi.mocked(setAgentModeForMcp).mock.calls).toEqual([
      [auth, 'ABC-1', 'auto'],
      [auth, 'ABC-1', null],
    ])
  })

  it('create_ticket は agentMode を渡す', async () => {
    vi.mocked(createTicketForMcp).mockResolvedValueOnce({ id: 't1' } as never)

    await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'create_ticket',
      arguments: { boardId: 'ABC', title: 'A', assigneeId: '0195c1e0-0000-7000-8000-000000000002', agentMode: 'plan' },
    })

    expect(vi.mocked(createTicketForMcp).mock.calls.at(-1)?.[1]).toMatchObject({ agentMode: 'plan' })
  })

  it('get_skill_install_guide は人の経路にだけ出し、save_wiki_page もエージェントにはスキルを入れるよう勧めない', async () => {
    const skillUri = 'skill://markdown-design-doc/SKILL.md'
    const toolsOf = async (authKind: typeof auth) => (await (await connectDevuntuMcp(authKind)).listTools()).tools
    for (const humanAuth of [auth, patAuth]) {
      const tools = await toolsOf(humanAuth)
      expect(tools.map((tool) => tool.name)).toContain('get_skill_install_guide')
      expect(tools.find((tool) => tool.name === 'get_skill_install_guide')?.description).toContain(skillUri)
      expect(tools.find((tool) => tool.name === 'save_wiki_page')?.description).toContain('get_skill_install_guide')
      expect(tools.find((tool) => tool.name === 'save_wiki_page')?.description).toContain(skillUri)
    }
    const tools = await toolsOf(agentAuth)
    expect(tools.map((tool) => tool.name)).not.toContain('get_skill_install_guide')
    expect(tools.find((tool) => tool.name === 'save_wiki_page')?.description).not.toContain('get_skill_install_guide')
    // スキル自体は Skills 拡張でエージェントにも配っている
    expect(tools.find((tool) => tool.name === 'save_wiki_page')?.description).toContain(skillUri)
  })

  it('add_ticket_comment の説明: 人にはアナウンスを利用者の了承後に投稿させ、エージェントには報告で提案させる', async () => {
    const descriptionOf = async (authKind: typeof auth) => {
      const { tools } = await (await connectDevuntuMcp(authKind)).listTools()
      return tools.find((tool) => tool.name === 'add_ticket_comment')?.description ?? ''
    }
    for (const humanAuth of [auth, patAuth]) {
      expect(await descriptionOf(humanAuth)).toContain('only after the user agrees, with userApproved=true')
    }
    expect(await descriptionOf(agentAuth)).toContain('Agents cannot post type=announcement')
  })

  it('add_ticket_comment の説明にプランと報告書の Markdown 書式を載せる', async () => {
    for (const anyAuth of [auth, patAuth, agentAuth]) {
      const { tools } = await (await connectDevuntuMcp(anyAuth)).listTools()
      const description = tools.find((tool) => tool.name === 'add_ticket_comment')?.description
      expect(description).toContain('Write type=plan and type=report bodies in Markdown')
      expect(description).toContain('blank lines between sections')
      expect(description).toContain('headings and bullets for changes, verification, and open issues')
    }
  })

  it('add_ticket_comment の type に announcement を出すのは人と委任されたエージェントだけ', async () => {
    const schemaOf = async (as: typeof auth) => {
      const client = await connectDevuntuMcp(as)
      const { tools } = await client.listTools()
      return JSON.stringify(tools.find((tool) => tool.name === 'add_ticket_comment')?.inputSchema.properties?.type)
    }
    expect(await schemaOf(auth)).toContain('"announcement"')
    expect(await schemaOf({ ...agentAuth, delegations: ['announcement'] })).toContain('"announcement"')
    const schema = await schemaOf(agentAuth)
    expect(schema).toContain('"plan"')
    expect(schema).toContain('"report"')
    expect(schema).not.toContain('"announcement"')

    const client = await connectDevuntuMcp(agentAuth)
    const result = await client.callTool({
      name: 'add_ticket_comment',
      arguments: { ticketId: 'ABC-1', content: '本文', type: 'announcement' },
    })
    expect(result.isError).toBe(true)
    expect(addTicketCommentForMcp).not.toHaveBeenCalled()
  })

  it('引数を取るツールは inputSchema で未知の引数を許さない', async () => {
    for (const anyAuth of [auth, agentAuth]) {
      const { tools } = await (await connectDevuntuMcp(anyAuth)).listTools()
      const withArgs = tools.filter((tool) => Object.keys(tool.inputSchema.properties ?? {}).length > 0)
      expect(withArgs.length).toBeGreaterThan(0)
      withArgs.forEach((tool) => expect(tool.inputSchema, tool.name).toHaveProperty('additionalProperties', false))
    }
  })

  it('未知の引数は黙って捨てずにエラーにする(本文を description で渡すと空のチケットができてしまうため)', async () => {
    vi.mocked(createTicketForMcp).mockClear()

    const result = await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'create_ticket',
      arguments: { boardId: 'b1', title: '新規チケット', description: '本文' },
    })

    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('description')
    expect(createTicketForMcp).not.toHaveBeenCalled()
  })

  it('ping は認可済みユーザーの情報を返す', async () => {
    const result = await (await connectDevuntuMcp()).callTool({ name: 'ping', arguments: {} })
    expect(result.content).toEqual([{ type: 'text', text: `pong: ${auth.user.email}` }])
  })

  it('echo は入力をそのまま返す', async () => {
    const result = await (await connectDevuntuMcp()).callTool({ name: 'echo', arguments: { message: 'hello' } })
    expect(result.content).toEqual([{ type: 'text', text: 'hello' }])
  })

  it('list_boards は auth を渡し、結果をJSONテキストとして返す', async () => {
    vi.mocked(listBoardsForMcp).mockResolvedValueOnce([{ key: 'ABC', name: 'テストボード' } as never])

    const result = await (await connectDevuntuMcp()).callTool({ name: 'list_boards', arguments: {} })

    expect(listBoardsForMcp).toHaveBeenCalledWith(auth, { includeArchived: undefined })
    expect(result.content).toEqual([
      { type: 'text', text: JSON.stringify([{ key: 'ABC', name: 'テストボード' }], null, 2) },
    ])
  })

  it('list_boards は includeArchived を渡す', async () => {
    vi.mocked(listBoardsForMcp).mockResolvedValueOnce([])

    await (await connectDevuntuMcp()).callTool({ name: 'list_boards', arguments: { includeArchived: true } })

    expect(listBoardsForMcp).toHaveBeenCalledWith(auth, { includeArchived: true })
  })

  it('get_board は boardId をそのまま渡す(ボードキーの解決はMCPロジック側)', async () => {
    vi.mocked(getBoardForMcp).mockResolvedValueOnce({ key: 'ABC', members: [], tags: [] } as never)

    const result = await (await connectDevuntuMcp()).callTool({ name: 'get_board', arguments: { boardId: 'ABC' } })

    expect(getBoardForMcp).toHaveBeenCalledWith(auth, 'ABC')
    expect(result.content).toEqual([
      { type: 'text', text: JSON.stringify({ key: 'ABC', members: [], tags: [] }, null, 2) },
    ])
  })

  it('get_ticket は auth と ticketId を渡し、結果をJSONテキストとして返す', async () => {
    vi.mocked(getTicketForMcp).mockResolvedValueOnce({ title: 'テストチケット' } as never)

    const result = await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'get_ticket',
      arguments: { ticketId: 'ABC-1' },
    })

    expect(getTicketForMcp).toHaveBeenCalledWith(auth, 'ABC-1')
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ title: 'テストチケット' }, null, 2) }])
  })

  it('ツールの想定外の例外は内部の文言を返さず、固定の文言にする', async () => {
    const logError = vi.spyOn(logger, 'error').mockImplementation(() => {})
    vi.mocked(getTicketForMcp).mockRejectedValueOnce(new Error('Invalid `prisma.ticket.findFirst()` invocation'))

    const result = await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'get_ticket',
      arguments: { ticketId: 'ABC-1' },
    })

    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{ type: 'text', text: MCP_INTERNAL_ERROR_MESSAGE }])
    expect(logError).toHaveBeenCalledTimes(1)
  })

  it('search_tickets の boardId は省略でき、省略時の対象が説明から分かる', async () => {
    const { tools } = await (await connectDevuntuMcp()).listTools()
    const schema = tools.find((tool) => tool.name === 'search_tickets')?.inputSchema
    const properties = schema?.properties as Record<string, { description?: string }>

    expect(properties.boardId.description).toContain('Omit to search all accessible boards')
    expect(schema?.required ?? []).not.toContain('boardId')
  })

  it('search_tickets は検索条件を渡し、結果をJSONテキストとして返す', async () => {
    vi.mocked(searchTicketsForMcp).mockResolvedValueOnce([{ title: 'テストチケット' } as never])

    const result = await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'search_tickets',
      arguments: { keyword: 'テスト', status: ['todo'] },
    })

    // 未指定の条件は Web の検索スキーマ(scTicketSearch)の既定値で埋まる
    expect(searchTicketsForMcp).toHaveBeenCalledWith(auth, {
      keyword: 'テスト',
      status: ['todo'],
      priority: [],
      tags: [],
    })
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify([{ title: 'テストチケット' }], null, 2) }])
  })

  it('search_tickets は担当者の指定も渡す(エージェントが自分の担当を引く経路)', async () => {
    vi.mocked(searchTicketsForMcp).mockResolvedValueOnce([])

    await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({
      name: 'search_tickets',
      arguments: { assignee: 'me' },
    })

    expect(searchTicketsForMcp).toHaveBeenCalledWith(agentAuth, {
      assignee: 'me',
      keyword: '',
      status: [],
      priority: [],
      tags: [],
    })
  })

  it('search_tickets の担当者はセンチネルか userId のみ受け付ける', async () => {
    vi.mocked(searchTicketsForMcp).mockClear()

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({
      name: 'search_tickets',
      arguments: { assignee: 'anyone' },
    })

    expect(result.isError).toBe(true)
    expect(searchTicketsForMcp).not.toHaveBeenCalled()
  })

  it('search_tickets は offset を渡し、負数・小数・範囲外は受け付けない', async () => {
    vi.mocked(searchTicketsForMcp).mockResolvedValueOnce([])
    const client = await connectDevuntuMcp()

    await client.callTool({ name: 'search_tickets', arguments: { limit: 50, offset: 50 } })
    expect(searchTicketsForMcp).toHaveBeenLastCalledWith(auth, expect.objectContaining({ limit: 50, offset: 50 }))

    vi.mocked(searchTicketsForMcp).mockClear()
    for (const offset of [-1, 1.5, 2 ** 31]) {
      const result = await client.callTool({ name: 'search_tickets', arguments: { offset } })
      expect(result.isError).toBe(true)
    }
    expect(searchTicketsForMcp).not.toHaveBeenCalled()
  })

  it('create_ticket は入力をそのまま渡し、結果をJSONテキストとして返す', async () => {
    vi.mocked(createTicketForMcp).mockResolvedValueOnce({
      id: 't1',
      displayId: 'ABC-1',
      title: '新規チケット',
    } as never)

    const result = await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'create_ticket',
      arguments: { boardId: 'b1', title: '新規チケット' },
    })

    // priority / tagIds はテンプレートで埋めるかを決めるため、未指定のまま渡す
    expect(createTicketForMcp).toHaveBeenCalledWith(auth, {
      boardId: 'b1',
      title: '新規チケット',
      status: 'todo',
    })
    expect(vi.mocked(createTicketForMcp).mock.calls[0][1]).not.toHaveProperty('priority')
    expect(result.content).toEqual([
      { type: 'text', text: JSON.stringify({ id: 't1', displayId: 'ABC-1', title: '新規チケット' }, null, 2) },
    ])
  })

  it('create_ticket は templateId をMCPロジックへ渡す', async () => {
    vi.mocked(createTicketForMcp).mockResolvedValueOnce({ id: 't1' } as never)

    await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'create_ticket',
      arguments: { boardId: 'b1', title: '新規チケット', templateId: '不具合', priority: 'low' },
    })

    expect(createTicketForMcp).toHaveBeenCalledWith(auth, {
      boardId: 'b1',
      title: '新規チケット',
      status: 'todo',
      templateId: '不具合',
      priority: 'low',
    })
  })

  it('update_ticket は ticketId を分離して残りをMCPロジックへ渡す', async () => {
    vi.mocked(updateTicketForMcp).mockResolvedValueOnce({ id: 't1', title: '更新後' } as never)

    const result = await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'update_ticket',
      arguments: { ticketId: 'ABC-1', title: '更新後' },
    })

    expect(updateTicketForMcp).toHaveBeenCalledWith(auth, 'ABC-1', { title: '更新後' })
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ id: 't1', title: '更新後' }, null, 2) }])
  })

  it("create_ticket / update_ticket の assigneeId は 'me'(自分)も受け付ける", async () => {
    vi.mocked(createTicketForMcp).mockResolvedValueOnce({ id: 't1' } as never)
    vi.mocked(updateTicketForMcp).mockResolvedValueOnce({ id: 't1' } as never)
    const client = await connectDevuntuMcp()

    await client.callTool({ name: 'create_ticket', arguments: { boardId: 'b1', title: '新規', assigneeId: 'me' } })
    await client.callTool({ name: 'update_ticket', arguments: { ticketId: 'ABC-1', assigneeId: 'me' } })

    expect(createTicketForMcp).toHaveBeenCalledWith(auth, expect.objectContaining({ assigneeId: 'me' }))
    expect(updateTicketForMcp).toHaveBeenCalledWith(auth, 'ABC-1', { assigneeId: 'me' })
  })

  it("create_ticket / update_ticket の assigneeId は userId か 'me' のみ受け付ける", async () => {
    vi.mocked(createTicketForMcp).mockClear()
    vi.mocked(updateTicketForMcp).mockClear()
    const client = await connectDevuntuMcp()

    const created = await client.callTool({
      name: 'create_ticket',
      arguments: { boardId: 'b1', title: '新規', assigneeId: 'anyone' },
    })
    const updated = await client.callTool({
      name: 'update_ticket',
      arguments: { ticketId: 'ABC-1', assigneeId: 'none' },
    })

    expect(created.isError).toBe(true)
    expect(updated.isError).toBe(true)
    expect(createTicketForMcp).not.toHaveBeenCalled()
    expect(updateTicketForMcp).not.toHaveBeenCalled()
  })

  it('受け入れ条件は acceptanceCriteria で受け、criteria として渡す', async () => {
    vi.mocked(createTicketForMcp).mockResolvedValueOnce({ id: 't1' } as never)
    vi.mocked(updateTicketForMcp).mockResolvedValueOnce({ id: 't1' } as never)
    const client = await connectDevuntuMcp()

    await client.callTool({
      name: 'create_ticket',
      arguments: { boardId: 'b1', title: '新規', acceptanceCriteria: ['条件1', '条件2'] },
    })
    await client.callTool({
      name: 'update_ticket',
      arguments: { ticketId: 'ABC-1', acceptanceCriteria: [{ text: '条件3' }] },
    })

    expect(createTicketForMcp).toHaveBeenCalledWith(auth, expect.objectContaining({ criteria: ['条件1', '条件2'] }))
    expect(vi.mocked(createTicketForMcp).mock.calls[0][1]).not.toHaveProperty('acceptanceCriteria')
    expect(updateTicketForMcp).toHaveBeenCalledWith(auth, 'ABC-1', { criteria: [{ text: '条件3' }] })
  })

  it('delete_ticket は ticketId を渡し、結果をJSONテキストとして返す', async () => {
    vi.mocked(deleteTicketForMcp).mockResolvedValueOnce({ id: 't1' } as never)

    const result = await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'delete_ticket',
      arguments: { ticketId: 'ABC-1' },
    })

    expect(deleteTicketForMcp).toHaveBeenCalledWith(auth, 'ABC-1')
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ id: 't1' }, null, 2) }])
  })

  it('add_ticket_comment は ticketId と content を渡す', async () => {
    vi.mocked(addTicketCommentForMcp).mockResolvedValueOnce({ id: 'c1' } as never)

    const result = await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'add_ticket_comment',
      arguments: { ticketId: 'ABC-1', content: 'コメント' },
    })

    expect(addTicketCommentForMcp).toHaveBeenCalledWith(auth, 'ABC-1', 'コメント', undefined, undefined, undefined)
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ id: 'c1' }, null, 2) }])
  })

  it('add_ticket_comment は改行付き Markdown と type、parentId を渡す', async () => {
    vi.mocked(addTicketCommentForMcp).mockResolvedValueOnce({ id: 'c1' } as never)
    const content = '## 手順\n\n1. 調査する\n2. 確認する'

    await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'add_ticket_comment',
      arguments: {
        ticketId: 'ABC-1',
        content,
        type: 'plan',
        parentId: '0195c1e0-0000-7000-8000-000000000001',
      },
    })

    expect(addTicketCommentForMcp).toHaveBeenCalledWith(
      auth,
      'ABC-1',
      content,
      'plan',
      '0195c1e0-0000-7000-8000-000000000001',
      undefined,
    )
  })

  it('add_ticket_comment はアナウンスの userApproved も渡す', async () => {
    vi.mocked(addTicketCommentForMcp).mockResolvedValueOnce({ id: 'c1', announced: true } as never)

    const result = await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'add_ticket_comment',
      arguments: { ticketId: 'ABC-1', content: 'v1.0.0 をリリースしました', type: 'announcement', userApproved: true },
    })

    expect(addTicketCommentForMcp).toHaveBeenCalledWith(
      auth,
      'ABC-1',
      'v1.0.0 をリリースしました',
      'announcement',
      undefined,
      true,
    )
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ id: 'c1', announced: true }, null, 2) }])
  })

  it('update_ticket_comment は commentId と content を渡す', async () => {
    vi.mocked(updateTicketCommentForMcp).mockResolvedValueOnce({ id: 'c1' } as never)

    const result = await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'update_ticket_comment',
      arguments: { commentId: '0195c1e0-0000-7000-8000-000000000001', content: 'コメント編集後' },
    })

    expect(updateTicketCommentForMcp).toHaveBeenCalledWith(
      auth,
      '0195c1e0-0000-7000-8000-000000000001',
      'コメント編集後',
    )
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ id: 'c1' }, null, 2) }])
  })

  it('delete_ticket_comment は commentId を渡す', async () => {
    vi.mocked(deleteTicketCommentForMcp).mockResolvedValueOnce({ id: 'c1' } as never)

    const result = await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'delete_ticket_comment',
      arguments: { commentId: '0195c1e0-0000-7000-8000-000000000001' },
    })

    expect(deleteTicketCommentForMcp).toHaveBeenCalledWith(auth, '0195c1e0-0000-7000-8000-000000000001')
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ id: 'c1' }, null, 2) }])
  })

  it('link_ticket_artifact は ticketId と url を渡す', async () => {
    vi.mocked(linkTicketArtifactForMcp).mockResolvedValueOnce({ id: 'l1' })

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({
      name: 'link_ticket_artifact',
      arguments: { ticketId: 'ABC-1', url: 'https://github.com/owner/repo/pull/12' },
    })

    expect(linkTicketArtifactForMcp).toHaveBeenCalledWith(agentAuth, 'ABC-1', 'https://github.com/owner/repo/pull/12')
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ id: 'l1' }, null, 2) }])
  })

  it('link_ticket_artifact は GitHub / GitLab 以外の URL を受け付けない', async () => {
    const result = await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'link_ticket_artifact',
      arguments: { ticketId: 'ABC-1', url: 'https://example.com/owner/repo/pull/12' },
    })

    expect(result.isError).toBe(true)
    expect(linkTicketArtifactForMcp).not.toHaveBeenCalled()
  })

  it('unlink_ticket_artifact は linkId を渡す', async () => {
    vi.mocked(unlinkTicketArtifactForMcp).mockResolvedValueOnce({ id: 'l1' })

    await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'unlink_ticket_artifact',
      arguments: { linkId: '0195c1e0-0000-7000-8000-000000000001' },
    })

    expect(unlinkTicketArtifactForMcp).toHaveBeenCalledWith(auth, '0195c1e0-0000-7000-8000-000000000001')
  })

  it('search_tickets は関係するチケットの絞り込みを渡し、表示IDでない指定は受け付けない', async () => {
    vi.mocked(searchTicketsForMcp).mockResolvedValueOnce([])
    const client = await connectDevuntuMcp()

    await client.callTool({ name: 'search_tickets', arguments: { relatedTo: 'ABC-1', relation: 'child' } })
    expect(searchTicketsForMcp).toHaveBeenLastCalledWith(
      auth,
      expect.objectContaining({ relatedTo: 'ABC-1', relation: 'child' }),
    )

    vi.mocked(searchTicketsForMcp).mockClear()
    const result = await client.callTool({ name: 'search_tickets', arguments: { relatedTo: '12' } })
    expect(result.isError).toBe(true)
    expect(searchTicketsForMcp).not.toHaveBeenCalled()
  })

  it('create_ticket / update_ticket は親チケットと順番を渡す(update は null で親を外せる)', async () => {
    vi.mocked(createTicketForMcp).mockResolvedValueOnce({ id: 't1' } as never)
    vi.mocked(updateTicketForMcp).mockResolvedValueOnce({ id: 't1' } as never)
    const client = await connectDevuntuMcp()

    await client.callTool({
      name: 'create_ticket',
      arguments: { boardId: 'b1', title: '子', parentId: 'ABC-1', childOrder: 2 },
    })
    expect(createTicketForMcp).toHaveBeenLastCalledWith(
      auth,
      expect.objectContaining({ parentId: 'ABC-1', childOrder: 2 }),
    )

    await client.callTool({ name: 'update_ticket', arguments: { ticketId: 'ABC-2', parentId: null } })
    expect(updateTicketForMcp).toHaveBeenLastCalledWith(auth, 'ABC-2', { parentId: null })
  })

  it('link_related_ticket / unlink_ticket_relation は相手と relationId を渡す', async () => {
    vi.mocked(linkRelatedTicketForMcp).mockResolvedValueOnce({ ticketId: 't1', relatedTicketId: 't2' })
    vi.mocked(unlinkTicketRelationForMcp).mockResolvedValueOnce({ id: 'r1' })
    const client = await connectDevuntuMcp()

    await client.callTool({ name: 'link_related_ticket', arguments: { ticketId: 'ABC-1', relatedTicketId: 'ABC-2' } })
    expect(linkRelatedTicketForMcp).toHaveBeenCalledWith(auth, 'ABC-1', 'ABC-2')

    await client.callTool({
      name: 'unlink_ticket_relation',
      arguments: { relationId: '0195c1e0-0000-7000-8000-000000000001' },
    })
    expect(unlinkTicketRelationForMcp).toHaveBeenCalledWith(auth, '0195c1e0-0000-7000-8000-000000000001')
  })

  it('report_acceptance_criteria は条件ごとの申告をそのまま渡す', async () => {
    vi.mocked(reportTicketCriteriaForMcp).mockResolvedValueOnce({ acceptanceCriteria: [] })
    const criteria = [{ id: '0195c1e0-0000-7000-8000-0000000000c1', met: true, evidence: 'checked by tests' }]

    await (
      await connectDevuntuMcp()
    ).callTool({
      name: 'report_acceptance_criteria',
      arguments: { ticketId: 'ABC-1', criteria },
    })
    expect(reportTicketCriteriaForMcp).toHaveBeenCalledWith(auth, 'ABC-1', criteria)
  })
})
