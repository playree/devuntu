/**
 * 自動運用の MCP ツール。
 *
 * mcp-server.test.ts と同じく InMemoryTransport でツールの入出力だけを見る。
 * 稼働条件やチケットの状態遷移そのものは agent-runner.test.ts の担当なので、ここでは
 * 「エージェント接続でしか登録されないこと」と「稼働条件・対象外チケットの扱い」を確かめる。
 */

import { activeWindowLabel, evaluateRunnerActivity } from '@/lib/agent/agent-activity'
import { listRunAutoRevise } from '@/lib/agent/agent-auto-revise'
import { findLatestAgentDecision } from '@/lib/agent/agent-decision'
import { postChildProposal } from '@/lib/agent/agent-proposal'
import { finishAgentTask } from '@/lib/agent/agent-run'
import { findRunningAgentRunId } from '@/lib/agent/agent-run-recovery'
import { findAgentRunner } from '@/lib/agent/agent-runner'
import { findAgentTicket, pickAgentTasks, resolveAgentTask } from '@/lib/agent/agent-task'
import { findBoardNoteIndex } from '@/lib/board-note/board-note'
import { assertTicketAccess, getTicketAccess } from '@/lib/board/board-access'
import { findBoardAiContext } from '@/lib/board/board-setting'
import { errInvalidOperation } from '@/lib/error'
import { resolveTicketId } from '@/lib/mcp/mcp-ticket'
import { prisma } from '@/lib/prisma'
import { listTicketCriteria } from '@/lib/ticket/ticket-criterion'
import { findBoardWikiSpaceIndex } from '@/lib/wiki/wiki-space'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { connectDevuntuMcp } from '../../helpers/mcp-client'
import * as fakeAuth from '../../helpers/resource-auth'

vi.mock('@/lib/agent/agent-runner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/agent-runner')>()),
  findAgentRunner: vi.fn(),
}))

vi.mock('@/lib/agent/agent-activity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/agent-activity')>()),
  evaluateRunnerActivity: vi.fn(),
  activeWindowLabel: vi.fn(),
}))

vi.mock('@/lib/agent/agent-task', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/agent-task')>()),
  pickAgentTasks: vi.fn(),
  findAgentTicket: vi.fn(),
  resolveAgentTask: vi.fn(),
}))

vi.mock('@/lib/agent/agent-run', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/agent-run')>()),
  finishAgentTask: vi.fn(),
}))

vi.mock('@/lib/agent/agent-run-recovery', () => ({
  findRunningAgentRunId: vi.fn(async () => 'run-1'),
}))

vi.mock('@/lib/board/board-access', () => ({
  assertTicketAccess: vi.fn(),
  getTicketAccess: vi.fn(),
}))

vi.mock('@/lib/board/board-setting', () => ({
  findBoardAiContext: vi.fn(),
}))

vi.mock('@/lib/board-note/board-note', () => ({
  findBoardNoteIndex: vi.fn(),
}))

vi.mock('@/lib/wiki/wiki-space', () => ({
  findBoardWikiSpaceIndex: vi.fn(),
}))

vi.mock('@/lib/ticket/ticket-criterion', () => ({
  listTicketCriteria: vi.fn(),
}))

vi.mock('@/lib/agent/agent-decision', () => ({
  findLatestAgentDecision: vi.fn(),
}))

vi.mock('@/lib/agent/agent-auto-revise', () => ({
  listRunAutoRevise: vi.fn(async () => []),
}))

vi.mock('@/lib/agent/agent-proposal', () => ({
  postChildProposal: vi.fn(),
}))

vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({ ticket: ['findFirst'] }))

vi.mock('@/lib/mcp/mcp-ticket', () => ({
  MCP_ASSIGNEE_ME: 'me',
  resolveTicketId: vi.fn(),
  getTicketForMcp: vi.fn(),
  searchTicketsForMcp: vi.fn(),
  createTicketForMcp: vi.fn(),
  updateTicketForMcp: vi.fn(),
  deleteTicketForMcp: vi.fn(),
  addTicketCommentForMcp: vi.fn(),
  updateTicketCommentForMcp: vi.fn(),
  deleteTicketCommentForMcp: vi.fn(),
}))

const agentAuth = fakeAuth.agentAuth()

const humanAuth = fakeAuth.agentAuth({ kind: 'oauth', clientId: 'client-1' })

/** ユーザーが自分で発行した MCP トークンでの接続。`clientId` は McpToken の id */
const patAuth = fakeAuth.agentAuth({ kind: 'pat', clientId: 'mcp-token-1' })

const runnerRow = { id: 'r1', userId: 'a1', rule: 'ルール' }

/** ツールの返り値はJSONテキスト1件なので、そのままオブジェクトへ戻す */
const parseResult = (content: unknown) => JSON.parse((content as { text: string }[])[0].text)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(findAgentRunner).mockResolvedValue(runnerRow as never)
  vi.mocked(evaluateRunnerActivity).mockResolvedValue({ active: true, reason: null })
  vi.mocked(activeWindowLabel).mockReturnValue(null)
  vi.mocked(pickAgentTasks).mockResolvedValue([])
  vi.mocked(listTicketCriteria).mockResolvedValue([])
  vi.mocked(findLatestAgentDecision).mockResolvedValue(null)
  vi.mocked(getTicketAccess).mockResolvedValue({ boardId: 'b1', boardRole: 'member' } as never)
  vi.mocked(findBoardAiContext).mockResolvedValue(null)
  vi.mocked(findBoardNoteIndex).mockResolvedValue({})
  vi.mocked(findBoardWikiSpaceIndex).mockResolvedValue({})
})

describe('自動運用ツールの登録', () => {
  const AGENT_TOOLS = ['get_agent_task', 'finish_agent_task', 'propose_child_tickets']

  it('エージェント用トークンの接続では登録される', async () => {
    const { tools } = await (await connectDevuntuMcp(agentAuth)).listTools()
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(AGENT_TOOLS))
  })

  it('人間の OAuth 接続では登録されない', async () => {
    const { tools } = await (await connectDevuntuMcp(humanAuth)).listTools()
    const names = tools.map((tool) => tool.name)
    AGENT_TOOLS.forEach((name) => expect(names).not.toContain(name))
  })

  it('ユーザーが自分で発行した MCP トークンの接続でも登録されない', async () => {
    const { tools } = await (await connectDevuntuMcp(patAuth)).listTools()
    const names = tools.map((tool) => tool.name)
    AGENT_TOOLS.forEach((name) => expect(names).not.toContain(name))
  })
})

describe('get_agent_setup_guide', () => {
  it('人間の OAuth 接続でも使える(ランナーを仕込むのは人の作業)', async () => {
    const { tools } = await (await connectDevuntuMcp(humanAuth)).listTools()
    expect(tools.map((tool) => tool.name)).toContain('get_agent_setup_guide')
  })

  it('指定した CLI の手順を返す', async () => {
    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({
      name: 'get_agent_setup_guide',
      arguments: { cli: 'codex' },
    })
    const text = (result.content as { text: string }[])[0].text

    expect(text).toContain('http://localhost:3000/agent/devuntu_agent.py')
    expect(text).toContain('http://localhost:3000/api/mcp')
    expect(text).not.toContain('claude')
  })

  it('opencode の手順も返す', async () => {
    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({
      name: 'get_agent_setup_guide',
      arguments: { cli: 'opencode' },
    })
    const text = (result.content as { text: string }[])[0].text

    expect(text).toContain('"kind": "opencode"')
    expect(text).not.toContain('codex')
  })

  it('CLI 未指定では手順を返さず、利用者に選ばせる', async () => {
    const result = await (await connectDevuntuMcp(agentAuth)).callTool({ name: 'get_agent_setup_guide', arguments: {} })
    const text = (result.content as { text: string }[])[0].text

    expect(text).not.toContain('# Devuntu Agent Setup')
    expect(text).toContain('Ask the user')
  })
})

describe('get_agent_task', () => {
  it('稼働条件を満たさない場合は作業を返さず、処理しないよう指示する', async () => {
    vi.mocked(evaluateRunnerActivity).mockResolvedValue({ active: false, reason: 'outside_hours' })

    const result = await (await connectDevuntuMcp(agentAuth)).callTool({ name: 'get_agent_task', arguments: {} })
    const body = parseResult(result.content)

    expect(body).toMatchObject({ active: false, reason: 'outside_hours', task: null, tasks: [] })
    expect(body.note).toContain('Exit without processing')
    expect(pickAgentTasks).not.toHaveBeenCalled()
  })

  it('チケット未指定なら処理待ちの一覧とルールを返す', async () => {
    const task = { ticketId: 't1', displayId: 'ABC-42', title: 'テスト', mode: 'plan', action: 'plan', state: null }
    vi.mocked(pickAgentTasks).mockResolvedValue([task] as never)

    const result = await (await connectDevuntuMcp(agentAuth)).callTool({ name: 'get_agent_task', arguments: {} })

    expect(parseResult(result.content)).toMatchObject({ active: true, rule: 'ルール', tasks: [task] })
  })

  it('チケット指定なら待ち行列ではなくそのチケットを解決する(処理中でも見失わない)', async () => {
    const task = {
      ticketId: 't1',
      displayId: 'ABC-42',
      title: 'テスト',
      mode: 'plan',
      action: 'plan',
      state: 'running',
    }
    vi.mocked(resolveAgentTask).mockResolvedValue(task as never)
    vi.mocked(resolveTicketId).mockResolvedValue('t1')

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({ name: 'get_agent_task', arguments: { ticketId: 'ABC-42' } })

    expect(resolveAgentTask).toHaveBeenCalledWith(runnerRow, 't1')
    expect(pickAgentTasks).not.toHaveBeenCalled()
    const body = parseResult(result.content)
    expect(body).toMatchObject({ task: { ...task, acceptanceCriteria: [], decision: null, runId: 'run-1' } })
    // 実行中の実行はこのランナーのものに限る
    expect(findRunningAgentRunId).toHaveBeenCalledWith('t1', runnerRow.id)
    expect(body.note, 'plan ではプランだけ投稿して planned で終えるよう念を押す').toContain('outcome=planned')
    // revise 以外では返答を引かない
    expect(findLatestAgentDecision).not.toHaveBeenCalled()
  })

  it('受け入れ条件と、revise のきっかけになった承認/差し戻しを渡す', async () => {
    const task = {
      ticketId: 't1',
      displayId: 'ABC-42',
      title: 'テスト',
      mode: 'plan',
      action: 'revise',
      state: 'running',
    }
    vi.mocked(resolveAgentTask).mockResolvedValue(task as never)
    vi.mocked(resolveTicketId).mockResolvedValue('t1')
    vi.mocked(listTicketCriteria).mockResolvedValue([
      { id: 'c1', text: '条件1', agentMet: true, agentEvidence: '根拠' } as never,
    ])
    vi.mocked(findLatestAgentDecision).mockResolvedValue({ id: 'm1', decision: 'rejected', content: '理由' })

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({ name: 'get_agent_task', arguments: { ticketId: 'ABC-42' } })

    expect(findLatestAgentDecision).toHaveBeenCalledWith('t1', 'a1')
    const body = parseResult(result.content)
    expect(body.task).toMatchObject({
      acceptanceCriteria: [{ id: 'c1', text: '条件1' }],
      decision: { kind: 'rejected', commentId: 'm1', content: '理由' },
    })
    expect(body.note, 'plan 用の指示は plan のときだけ').toBeNull()
  })

  it('revise では、この実行が引き受けた自動差し戻しのきっかけを渡す', async () => {
    const task = {
      ticketId: 't1',
      displayId: 'ABC-42',
      title: 'テスト',
      mode: 'auto',
      action: 'revise',
      state: 'running',
    }
    vi.mocked(resolveAgentTask).mockResolvedValue(task as never)
    vi.mocked(resolveTicketId).mockResolvedValue('t1')
    const autoRevise = [
      {
        source: 'ci' as const,
        pullRequest: { provider: 'github' as const, repo: 'owner/repo', number: 12 },
        url: 'https://github.com/owner/repo/pull/12',
        checks: ['test'],
        review: null,
      },
    ]
    vi.mocked(listRunAutoRevise).mockResolvedValue(autoRevise)

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({ name: 'get_agent_task', arguments: { ticketId: 'ABC-42' } })

    expect(listRunAutoRevise).toHaveBeenCalledWith(runnerRow.id, 't1')
    expect(parseResult(result.content).task).toMatchObject({ autoRevise })
  })

  describe('ボードの AI 向けコンテキスト', () => {
    const task = {
      ticketId: 't1',
      displayId: 'ABC-42',
      title: 'テスト',
      mode: 'plan',
      action: 'plan',
      state: 'running',
    }
    const callTask = async () =>
      parseResult(
        (
          await (
            await connectDevuntuMcp(agentAuth)
          ).callTool({ name: 'get_agent_task', arguments: { ticketId: 'ABC-42' } })
        ).content,
      ).task

    beforeEach(() => {
      vi.mocked(resolveAgentTask).mockResolvedValue(task as never)
      vi.mocked(resolveTicketId).mockResolvedValue('t1')
    })

    it('設定されていれば task.boardContext に載せる', async () => {
      vi.mocked(findBoardAiContext).mockResolvedValue('## 前提')

      expect(await callTask()).toMatchObject({ boardContext: '## 前提' })
      expect(getTicketAccess).toHaveBeenCalledWith(agentAuth.user, 't1')
      expect(findBoardAiContext).toHaveBeenCalledWith('b1')
    })

    it('未設定なら項目ごと載せない', async () => {
      expect(await callTask()).not.toHaveProperty('boardContext')
    })

    it('ボードのメンバーでなければ引かない', async () => {
      vi.mocked(getTicketAccess).mockResolvedValue({ boardId: 'b1', boardRole: null } as never)
      vi.mocked(findBoardAiContext).mockResolvedValue('## 前提')

      expect(await callTask()).not.toHaveProperty('boardContext')
      expect(findBoardAiContext).not.toHaveBeenCalled()
      expect(findBoardNoteIndex).not.toHaveBeenCalled()
      expect(findBoardWikiSpaceIndex).not.toHaveBeenCalled()
    })

    it('ボードノートの索引を task に載せる', async () => {
      vi.mocked(findBoardNoteIndex).mockResolvedValue({ boardMemory: ['migrate-gotcha: 失敗する件'] })

      expect(await callTask()).toMatchObject({ boardMemory: ['migrate-gotcha: 失敗する件'] })
      expect(findBoardNoteIndex).toHaveBeenCalledWith('b1')
    })

    it('ボードに割り当てられた Wiki スペースの索引を task に載せる', async () => {
      const wikiSpaces = [{ key: 'DOCS', name: '開発ドキュメント', type: 'mixed' as const, canWrite: true }]
      vi.mocked(findBoardWikiSpaceIndex).mockResolvedValue({ wikiSpaces })

      expect(await callTask()).toMatchObject({ wikiSpaces })
      expect(findBoardWikiSpaceIndex).toHaveBeenCalledWith(agentAuth.user, 'b1')
    })
  })

  it('処理対象でないチケットを指定した場合は task が null になる', async () => {
    vi.mocked(resolveAgentTask).mockResolvedValue(null)
    vi.mocked(resolveTicketId).mockResolvedValue('t9')

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({ name: 'get_agent_task', arguments: { ticketId: 'ABC-99' } })
    const body = parseResult(result.content)

    expect(body.task).toBeNull()
    expect(body.note).toContain('not a current processing target')
  })
})

describe('finish_agent_task', () => {
  const reportTicket = { number: 42, board: { key: 'ABC' } }

  beforeEach(() => {
    vi.mocked(resolveTicketId).mockResolvedValue('t1')
    vi.mocked(prisma.ticket.findFirst).mockResolvedValue(reportTicket as never)
  })

  it('チケットの参照権限と担当を確かめてから結果を記録する', async () => {
    vi.mocked(finishAgentTask).mockResolvedValue({ state: 'planned' })

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({ name: 'finish_agent_task', arguments: { ticketId: 'ABC-42', outcome: 'planned', summary: '要約' } })

    expect(assertTicketAccess).toHaveBeenCalledWith(agentAuth.user, 't1', 'edit')
    expect(prisma.ticket.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 't1', assigneeId: agentAuth.user.id, agentMode: { not: null } }),
      }),
    )
    expect(finishAgentTask).toHaveBeenCalledWith(runnerRow, 't1', 'planned', '要約', undefined, undefined, 'a1')
    expect(parseResult(result.content)).toEqual({ displayId: 'ABC-42', outcome: 'planned', state: 'planned' })
  })

  it('runId を実行を閉じる処理へ渡し、閉じ済みの実行への報告は stale を返す', async () => {
    vi.mocked(finishAgentTask).mockResolvedValue({ state: 'failed', stale: true })

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({ name: 'finish_agent_task', arguments: { ticketId: 'ABC-42', outcome: 'completed', runId: 'run-old' } })

    expect(finishAgentTask).toHaveBeenCalledWith(runnerRow, 't1', 'completed', undefined, undefined, 'run-old', 'a1')
    expect(parseResult(result.content)).toEqual({
      displayId: 'ABC-42',
      outcome: 'completed',
      state: 'failed',
      stale: true,
    })
  })

  const CRITERION_ID = '01a0dd3b-e65b-71aa-bec7-3412abca25f7'

  it('モード解除後も、同じ担当の開始済み実行なら結果と受け入れ条件の申告を渡す', async () => {
    // モード未設定のチケットを、該当の実行を条件に引いた場合だけ返す
    vi.mocked(prisma.ticket.findFirst).mockImplementation((args) => {
      const matchesRun = args?.where?.OR?.some(
        (condition) => condition.agentRuns?.some?.id === 'run-1' && condition.agentRuns.some.runnerId === runnerRow.id,
      )
      return (matchesRun ? reportTicket : null) as never
    })
    vi.mocked(finishAgentTask).mockResolvedValue({ state: 'done' })
    const criteria = [{ id: CRITERION_ID, met: true, evidence: 'テストが通った' }]

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({
      name: 'finish_agent_task',
      arguments: { ticketId: 'ABC-42', outcome: 'completed', criteria, runId: 'run-1' },
    })

    expect(prisma.ticket.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 't1',
          assigneeId: agentAuth.user.id,
          board: expect.objectContaining({ archived: false }),
          OR: [{ agentMode: { not: null } }, { agentRuns: { some: { id: 'run-1', runnerId: runnerRow.id } } }],
        }),
      }),
    )
    expect(finishAgentTask).toHaveBeenCalledWith(runnerRow, 't1', 'completed', undefined, criteria, 'run-1', 'a1')
    expect(parseResult(result.content)).toEqual({ displayId: 'ABC-42', outcome: 'completed', state: 'done' })
  })

  it('自己チェックの対象が誤っていればエラーを返す(エージェントが直して呼び直せる)', async () => {
    vi.mocked(finishAgentTask).mockRejectedValue(errInvalidOperation())

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({
      name: 'finish_agent_task',
      arguments: {
        ticketId: 'ABC-42',
        outcome: 'completed',
        criteria: [{ id: CRITERION_ID, met: false, evidence: '未対応' }],
      },
    })

    expect(result.isError).toBe(true)
  })

  it('根拠の無い自己チェックは受け付けない', async () => {
    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({
      name: 'finish_agent_task',
      arguments: {
        ticketId: 'ABC-42',
        outcome: 'completed',
        criteria: [{ id: CRITERION_ID, met: true, evidence: '' }],
      },
    })

    expect(result.isError).toBe(true)
    expect(finishAgentTask).not.toHaveBeenCalled()
  })

  it.each([undefined, 'run-other'])('モード未設定で対象の実行を特定できない場合は報告できない (%s)', async (runId) => {
    vi.mocked(prisma.ticket.findFirst).mockResolvedValue(null)

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({
      name: 'finish_agent_task',
      arguments: { ticketId: 'ABC-42', outcome: 'completed', runId },
    })

    expect(result.isError).toBe(true)
    expect(finishAgentTask).not.toHaveBeenCalled()
  })

  it('未知の結果は受け付けない', async () => {
    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({ name: 'finish_agent_task', arguments: { ticketId: 'ABC-42', outcome: 'unknown' } })

    expect(result.isError).toBe(true)
    expect(finishAgentTask).not.toHaveBeenCalled()
  })
})

describe('propose_child_tickets', () => {
  const children = [
    { title: '設計', order: 1, mode: 'plan' },
    { title: '実装', order: 2, mode: null, acceptanceCriteria: ['テストが通る'] },
  ]

  it('担当を確かめてから、起票案付きの plan を投稿する', async () => {
    vi.mocked(resolveTicketId).mockResolvedValue('t1')
    vi.mocked(findAgentTicket).mockResolvedValue({ id: 't1', displayId: 'ABC-42', mode: 'plan', state: 'running' })
    vi.mocked(postChildProposal).mockResolvedValue({ id: 'c1', mentionedUserIds: [], announced: false })

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({
      name: 'propose_child_tickets',
      arguments: { ticketId: 'ABC-42', content: '2 段階に分ける', children, advance: 'reported' },
    })

    expect(postChildProposal).toHaveBeenCalledWith(agentAuth.user, 't1', '2 段階に分ける', {
      children: [
        { title: '設計', order: 1, mode: 'plan', acceptanceCriteria: [] },
        { title: '実装', order: 2, mode: null, acceptanceCriteria: ['テストが通る'] },
      ],
      advance: 'reported',
    })
    expect(parseResult(result.content)).toEqual({ displayId: 'ABC-42', commentId: 'c1', children: 2 })
  })

  it('担当・オプトインから外れたチケットには投稿できない', async () => {
    vi.mocked(resolveTicketId).mockResolvedValue('t1')
    vi.mocked(findAgentTicket).mockResolvedValue(null)

    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({ name: 'propose_child_tickets', arguments: { ticketId: 'ABC-42', content: '案', children } })

    expect(result.isError).toBe(true)
    expect(postChildProposal).not.toHaveBeenCalled()
  })

  it('子の無い起票案は受け付けない', async () => {
    const result = await (
      await connectDevuntuMcp(agentAuth)
    ).callTool({ name: 'propose_child_tickets', arguments: { ticketId: 'ABC-42', content: '案', children: [] } })

    expect(result.isError).toBe(true)
    expect(postChildProposal).not.toHaveBeenCalled()
  })
})
