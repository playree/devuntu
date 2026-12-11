/**
 * 自動運用(Devuntu Agent)のための MCP ツール(サーバー専用)
 *
 * ランナーが Claude を起動したあと、Claude 自身が「処理してよいか」「何をするか」を確かめ、
 * 結果を書き戻すための口。エージェント用の長期トークンで接続した場合だけ登録するので、
 * 人間の MCP クライアントからは見えない(`createDevuntuMcpServer`)。
 *
 * 稼働条件はランナー側(`/api/agent/status`)でも見ているが、起動してから時間が経つこともあるので
 * `get_agent_task` でもう一度判定する。処理を見送る判断は Claude に委ねる。
 */

import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { AGENT_CLI_KINDS } from '../agent/agent'
import { activeWindowLabel, evaluateRunnerActivity } from '../agent/agent-activity'
import { listRunAutoRevise } from '../agent/agent-auto-revise'
import { findLatestAgentDecision } from '../agent/agent-decision'
import { postChildProposal } from '../agent/agent-proposal'
import { AGENT_OUTCOMES, finishAgentTask } from '../agent/agent-run'
import { findRunningAgentRunId } from '../agent/agent-run-recovery'
import { findAgentRunner } from '../agent/agent-runner'
import { agentSetupCliPrompt, agentSetupGuide } from '../agent/agent-setup'
import { findAgentReportDisplayId, findAgentTicket, pickAgentTasks, resolveAgentTask } from '../agent/agent-task'
import { findBoardNoteIndex } from '../board-note/board-note'
import type { BoardNoteIndex } from '../board-note/board-note-rule'
import { assertTicketAccess, getTicketAccess } from '../board/board-access'
import { findBoardAiContext } from '../board/board-setting'
import { errInvalidOperation } from '../error'
import type { ResourceAuth } from '../oauth/oauth-resource'
import { zChildProposal, zCommentContent, zCriterionReports } from '../schema/schema-ticket'
import { listTicketCriteria } from '../ticket/ticket-criterion'
import { findBoardWikiSpaceIndex } from '../wiki/wiki-space'
import { jsonResult, TOOL_ANNOTATIONS } from './mcp'
import { resolveTicketId } from './mcp-ticket'

/** 稼働条件を満たさないときに Claude へ返す指示。判断の余地を残さない文にする */
const INACTIVE_NOTE = 'Run conditions are not met. Exit without processing any ticket. Do not post any comments either.'

/**
 * plan のときに返す指示。plan の制約はランナーの指示文にもあるが、守られないことがあるので念を押す
 * (サーバー側の指示なので、更新前のランナーにも効く)
 */
const PLAN_NOTE =
  'This run is a plan: read and investigate only, then post the plan with add_ticket_comment type=plan ' +
  '(or propose_child_tickets) and finish with outcome=planned. Do not change files, branches or pull requests, ' +
  'do not post a report, and do not finish with outcome=completed. The work starts in a later run after a human replies to the plan'

/** 自動運用の設定と稼働条件をまとめて引く。3ツールとも入口はこれ */
const loadContext = async (auth: ResourceAuth) => {
  const runner = await findAgentRunner(auth.user.id)
  return { runner, activity: await evaluateRunnerActivity(runner) }
}

/**
 * ボードの AI 向けコンテキスト、ボードノートと Wiki スペースの索引。get_ticket と同じく、ボードのメンバーでなければ返さない
 */
const findMemberBoardContext = async (
  auth: ResourceAuth,
  ticketId: string,
): Promise<{
  boardContext: string | null
  noteIndex: BoardNoteIndex
  wikiIndex: Awaited<ReturnType<typeof findBoardWikiSpaceIndex>>
}> => {
  const access = await getTicketAccess(auth.user, ticketId)
  if (!access?.boardRole) {
    return { boardContext: null, noteIndex: {}, wikiIndex: {} }
  }
  const [boardContext, noteIndex, wikiIndex] = await Promise.all([
    findBoardAiContext(access.boardId),
    findBoardNoteIndex(access.boardId),
    findBoardWikiSpaceIndex(auth.user, access.boardId),
  ])
  return { boardContext, noteIndex, wikiIndex }
}

/**
 * セットアップ手順を返すツール。
 *
 * ランナーを仕込むのは人の作業なので、エージェント用トークンだけでなく通常の MCP 接続からも使える。
 * 手順の本文は `agent-setup.ts` にあり、URL はこのサーバーのものが埋め込まれる。
 */
export const registerAgentSetupTool = (server: McpServer) => {
  server.registerTool(
    'get_agent_setup_guide',
    {
      title: 'Agent setup guide',
      annotations: TOOL_ANNOTATIONS.readOnly,
      description:
        'Returns the steps to set up automated AI agent operation (Devuntu Agent) on your machine, ' +
        'from preparing the working directory to fetching and configuring the runner, registering cron, and verifying it works. ' +
        'The user chooses which CLI to run it with, so when called without cli it returns an instruction to ask the user instead of the steps',
      inputSchema: z.strictObject({
        cli: z
          .enum(AGENT_CLI_KINDS)
          .optional()
          .describe(
            'CLI to set up. claude=Claude Code / codex=Codex CLI / opencode=OpenCode. Ask the user before specifying',
          ),
      }),
    },
    async ({ cli }) => ({
      content: [{ type: 'text' as const, text: cli ? agentSetupGuide(cli) : agentSetupCliPrompt() }],
    }),
  )
}

export const registerAgentTools = (server: McpServer, auth: ResourceAuth) => {
  server.registerTool(
    'get_agent_task',
    {
      title: 'Get rule and tasks',
      annotations: TOOL_ANNOTATIONS.readOnly,
      description:
        'Always call this before processing a ticket. Returns the run conditions (whether active and the allowed hours), the tickets to process, ' +
        'the action to perform, and the rule instructions. Follow the rule throughout the whole run. ' +
        'When a ticketId is given, task.boardContext (only when set) holds premises shared by every ticket on its board: read it before working. ' +
        'task.boardKnowledge / task.boardMemory (only when set) index shared notes: read the relevant ones with get_board_notes. ' +
        "task.wikiSpaces (only when set) lists the board's Wiki spaces: find related documents with search_wiki. " +
        'On revise, task.autoRevise lists CI failures and pull request reviews that sent the ticket back automatically: ' +
        'read the details from the pull request, address them, and report what you changed (or why no change is needed). ' +
        'task.acceptanceCriteria holds the completion conditions. If it is empty, set them with update_ticket acceptanceCriteria ' +
        'when posting the plan (or when starting on execute), one verifiable sentence per item. ' +
        'Never delete or rewrite existing items: only add missing ones, passing the existing items with their id. ' +
        'If active is false, exit without doing anything',
      inputSchema: z.strictObject({
        ticketId: z
          .string()
          .min(1)
          .optional()
          .describe('Target ticket (display ID allowed). Omit to get the list of tickets waiting to be processed'),
      }),
    },
    async ({ ticketId }) => {
      const { runner, activity } = await loadContext(auth)
      const base = {
        agent: { name: auth.user.name, email: auth.user.email },
        ...activity,
        activeWindow: runner ? activeWindowLabel(runner) : null,
      }
      if (!runner || !activity.active) {
        return jsonResult({ ...base, task: null, tasks: [], note: INACTIVE_NOTE })
      }

      const rule = runner.rule ?? null
      if (!ticketId) {
        return jsonResult({ ...base, rule, tasks: await pickAgentTasks(runner) })
      }

      // ランナーは起動前に実行を開始するので、名指しのチケットは待ち行列には載っていない
      const id = await resolveTicketId(auth, ticketId)
      const task = await resolveAgentTask(runner, id)
      if (!task) {
        return jsonResult({
          ...base,
          rule,
          task,
          note: 'This ticket is not a current processing target. Exit without processing it',
        })
      }

      const [criteria, decision, autoRevise, runId, { boardContext, noteIndex, wikiIndex }] = await Promise.all([
        listTicketCriteria(id),
        task.action === 'revise' ? findLatestAgentDecision(id, auth.user.id) : null,
        task.action === 'revise' ? listRunAutoRevise(runner.id, id) : [],
        task.state === 'running' ? findRunningAgentRunId(id, runner.id) : null,
        findMemberBoardContext(auth, id),
      ])
      return jsonResult({
        ...base,
        rule,
        task: {
          ...task,
          /**
           * 完了の基準。completed で終えるときは finish_agent_task の criteria で各項目の充足を報告する。
           * 空なら plan の投稿時(execute は着手時)にエージェントが設定する(description で指示している)
           */
          acceptanceCriteria: criteria.map(({ id: criterionId, text }) => ({ id: criterionId, text })),
          /** revise のきっかけになった承認 / 差し戻し。ボタンを使わない返信だけなら null */
          decision: decision ? { kind: decision.decision, commentId: decision.id, content: decision.content } : null,
          /** revise のきっかけになった CI の失敗・PR / MR のレビュー指摘(自動差し戻し)。無ければ空 */
          autoRevise,
          /** 実行中の実行。finish_agent_task の runId に渡す(ランナーを介さず動かしている場合は null) */
          runId,
          /** チケットが属するボードの AI 向けコンテキスト。未設定なら項目ごと載せない */
          ...(boardContext ? { boardContext } : {}),
          /** ボードノートの索引(boardKnowledge / boardMemory)。本文は get_board_notes で読む */
          ...noteIndex,
          /** ボードに割り当てられた Wiki スペースの索引(wikiSpaces)。ページは search_wiki / get_wiki_page で読む */
          ...wikiIndex,
        },
        note: task.action === 'plan' ? PLAN_NOTE : null,
      })
    },
  )

  server.registerTool(
    'finish_agent_task',
    {
      title: 'Report task result',
      annotations: TOOL_ANNOTATIONS.destructive,
      description:
        'Reports the result of processing a ticket and closes the run. ' +
        'planned=plan posted and waiting for a reply, completed=done, skipped=skipped, failed=failed. ' +
        'If the ticket has acceptance criteria, completed must report every item as met with evidence in criteria. ' +
        'A plan run cannot finish with completed: finish it with planned (or skipped / failed). ' +
        'When the runner gave you a run ID (DEVUNTU_AGENT_RUN_ID or the prompt), always pass it as runId. ' +
        'If an approver clears the mode during your run, this ID lets you finish that run. ' +
        'If that run is already closed (canceled or timed out), the result is not recorded and stale=true is returned: stop working',
      inputSchema: z.strictObject({
        ticketId: z.string().min(1),
        outcome: z.enum(AGENT_OUTCOMES),
        summary: z.string().max(2000).optional().describe('Summary of the result recorded in the run history'),
        criteria: zCriterionReports('id from acceptanceCriteria in get_agent_task')
          .optional()
          .describe('Self-check result for each acceptance criterion'),
        runId: z
          .string()
          .min(1)
          .max(100)
          .optional()
          .describe('Run ID given by the runner (task.runId in get_agent_task). Only that run is closed'),
      }),
    },
    async ({ ticketId, outcome, summary, criteria, runId }) => {
      const { runner } = await loadContext(auth)
      const id = await resolveTicketId(auth, ticketId)
      await assertTicketAccess(auth.user, id, 'edit')

      const run = runner && runId ? { id: runId, runnerId: runner.id } : undefined
      const displayId = await findAgentReportDisplayId(auth.user.id, id, run)
      if (!displayId) {
        throw errInvalidOperation()
      }

      const { state, stale } = await finishAgentTask(runner, id, outcome, summary, criteria, runId, auth.user.id)
      return jsonResult({ displayId, outcome, state, ...(stale && { stale }) })
    },
  )
  server.registerTool(
    'propose_child_tickets',
    {
      title: 'Propose child tickets',
      annotations: TOOL_ANNOTATIONS.additive,
      description:
        'Posts a plan (type=plan comment) that splits the ticket into child tickets. ' +
        'When a human approves it, the children are created under this ticket with the given order, ' +
        'and this ticket is considered processed (do not implement it yourself). ' +
        'The orders share one sequence with the existing children of this ticket (see children in get_ticket), ' +
        'so a child waits for any existing sibling with a smaller order. ' +
        'Splitting is optional: post a normal plan with add_ticket_comment unless the ticket or the conversation asks for a split, ' +
        'or the work clearly consists of several independently reviewable deliverables that do not fit in one run. ' +
        'When you do split, use this instead of add_ticket_comment and finish with outcome=planned. ' +
        'If it is rejected, revise the proposal and post it again with this tool',
      inputSchema: z.strictObject({
        ticketId: z.string().min(1),
        content: zCommentContent.describe(
          'Plan body in Markdown with real line breaks and one list item per line. Explain why and how the work is split using headings and lists',
        ),
        ...zChildProposal.shape,
      }),
    },
    async ({ ticketId, content, children, advance }) => {
      const id = await resolveTicketId(auth, ticketId)
      const ticket = await findAgentTicket(auth.user.id, id)
      if (!ticket) {
        throw errInvalidOperation()
      }

      const comment = await postChildProposal(auth.user, id, content, { children, advance })
      return jsonResult({ displayId: ticket.displayId, commentId: comment.id, children: children.length })
    },
  )
}
