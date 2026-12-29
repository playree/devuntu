/**
 * MCP クライアント(Claude / Codex / OpenCode など)へ伝える、チケット対応の作法
 *
 * 利用者がルールを書かなくても、plan / report のコメントと成果物の紐付けを使ってもらうための既定値。
 * クライアントによって届く経路が違うので、同じ手順を3か所に載せる。文言はこのファイルだけで持つ。
 * - 初期化応答の `instructions`: Claude Code はシステムプロンプトに取り込む
 * - ツールの description: どのクライアントでも読まれる
 * - `get_ticket` の応答の `workflow`: 作業の直前に必ず読まれる(instructions を使わないクライアント向け)
 *
 * instructions は「ボードの前提 / 情報の残し先 / 手順 / 優先順位」の節に分け、同じ案内を2か所に書かない。
 */

import type { AgentDelegation } from '@/generated/prisma/enums'
import type { ResourceAuth } from '../oauth/oauth-resource'

/** チケットに対応するときの手順(人の経路の既定)。instructions の文字数の上限(2000字未満)に余裕が少ないので短く保つ */
export const TICKET_WORKFLOW = [
  'Start: set status to doing with update_ticket (unless already doing / done)',
  'Plan: add_ticket_comment type=plan as numbered Markdown steps; questions as regular comments',
  'Branch / PR / commit: link the URL with link_ticket_artifact (feature/<display ID> branches link automatically)',
  'Done: record whether each acceptance criterion is met, with evidence, via report_acceptance_criteria (not in the report)',
  'Report: add_ticket_comment type=report with Markdown sections: changes, verification, open issues (attach via create_image_upload_token / create_file_upload_token)',
] as const

/**
 * プラン・報告書の書式。改行の無い文章で投稿するクライアントがあるため、どのクライアントも読む add_ticket_comment の description と
 * エージェントの instructions に載せる(人の経路の instructions は手順2・5の短い形で伝える)
 */
export const PLAN_REPORT_FORMAT_GUIDE =
  'Write type=plan and type=report bodies in Markdown with real line breaks, blank lines between sections, and one list item per line. ' +
  'For a plan, list the steps as a numbered list and say how you will verify the work. ' +
  'For a report, use headings and bullets for changes, verification, and open issues.'

/**
 * 結果の告知(アナウンス)の手順。instructions は文字数の上限に余裕が無いので `get_ticket` の workflow にだけ載せ、
 * 使い方の詳細は add_ticket_comment の description(ANNOUNCEMENT_GUIDE)に持たせる
 */
export const ANNOUNCE_STEP =
  'Announce: if the result is worth telling all board members (e.g. a release), propose an announcement text to the user. ' +
  'Post it with add_ticket_comment type=announcement and userApproved=true only after the user agrees'

/**
 * アナウンスの使い方(add_ticket_comment の description)。ボードメンバー全員へ届くので、投稿するかは利用者が決める。
 * 人の経路は提案して了承を得てから投稿させ、確認する相手のいないエージェントには報告で提案させる
 */
export const ANNOUNCEMENT_GUIDE =
  "type=announcement posts to all board members (and the board's Slack channel when announcementEnabled). " +
  "Posting it is the user's decision: propose the text and post it only after the user agrees, with userApproved=true. " +
  'The response has announced=true when it was sent to Slack; otherwise tell the user it was only recorded on the ticket'

/** エージェントの経路はアナウンスを投稿できない(add_ticket_comment で拒否する)ので、報告で提案させる */
export const AGENT_ANNOUNCEMENT_GUIDE =
  'Agents cannot post type=announcement: if the result is worth telling all board members (e.g. a release), propose an announcement text in your report'

/** 管理者がアナウンスを委任したエージェント。確認する相手がいないので、チケット・指示で求められたときだけ投稿させる */
const DELEGATED_ANNOUNCEMENT_GUIDE =
  "type=announcement posts to all board members (and the board's Slack channel when announcementEnabled). " +
  'Post one on behalf of your proxy user only when the ticket or instructions ask for it; otherwise propose the text in your report'

/** エージェントの経路のアナウンスの案内。委任の有無で変える */
export const agentAnnouncementGuide = (delegations: readonly AgentDelegation[] = []): string =>
  delegations.includes('announcement') ? DELEGATED_ANNOUNCEMENT_GUIDE : AGENT_ANNOUNCEMENT_GUIDE

/** 完了条件を本文に書かれると受け入れ条件が使われないため、置き場所を伝える(create_ticket / update_ticket の description) */
export const ACCEPTANCE_CRITERIA_GUIDE =
  'Put completion conditions (acceptance criteria / definition of done / checklist) in acceptanceCriteria as one verifiable sentence per item, not in content.'

const PRODUCT_INTRO = 'devuntu is a kanban-style ticket management tool. ticketId accepts a display ID (e.g. ABC-42).'

/** ACCEPTANCE_CRITERIA_GUIDE の instructions 向けの短い形(文字数の上限があるため) */
const TICKET_GUIDE =
  'Tickets: put completion conditions (definition of done / checklist) in acceptanceCriteria, one verifiable sentence each, not in content.'

/**
 * get_ticket / get_board / get_agent_task に載るボードの前提(boardContext)と、ボードノート・Wiki スペースの索引の読み方。
 * Wiki は参照の案内だけにし、書き込みの作法は save_wiki_page の description に持たせる
 */
const BOARD_PREMISES = [
  'In get_ticket / get_board / get_agent_task (only when set):',
  '- boardContext: premises for every ticket on the board (repository, conventions, terms). Read and follow it before working.',
  '- boardKnowledge / boardMemory: indexes ("name: description") of notes shared by all board members. Read relevant ones with get_board_notes.',
  "- wikiSpaces: the board's Wiki spaces. Look up related documents with search_wiki / get_wiki_page.",
]

/**
 * 得た情報の残し先。ボードノートは全員に共有されるので、個人・手元の環境のことはクライアント自身のメモリへ回させる。
 * 保存の規則の詳細は save_board_note の description に持たせる
 */
const NOTE_PLACEMENT = [
  'Where to keep what you learn:',
  '- Personal preferences or facts about your own machine / environment: your own memory, not board notes.',
  '- Learnings any member can use in any environment: memory via save_board_note (update, do not duplicate).',
]

/** ナレッジは利用者が管理するので、人の経路では依頼・同意があるときだけ書かせ、それ以外は提案させる */
const KNOWLEDGE_PLACEMENT = [
  '- Board-wide rules or procedures the user asks you to remember: knowledge (userApproved=true).',
  '- Confirmed memory or findings worth keeping: propose making them knowledge. Change knowledge only with user consent.',
]

/** エージェントの経路はナレッジを変更できない(knowledgeDenial)ので、報告で提案させる */
const AGENT_KNOWLEDGE_PLACEMENT =
  '- Agents cannot change knowledge: propose confirmed memory or findings worth keeping as knowledge in your report.'

/** 管理者がナレッジを委任したエージェント。アナウンスと同じく、求められたときだけ書かせる */
const DELEGATED_KNOWLEDGE_PLACEMENT =
  '- Change knowledge on behalf of your proxy user only when the ticket or instructions ask for it; otherwise propose it in your report.'

/** 指示の優先順位。手順が既定値であることを必ず添える */
const PRECEDENCE =
  'Precedence: user instructions > the ticket > project rules (CLAUDE.md / AGENTS.md) and boardContext > boardKnowledge > boardMemory > these default steps. ' +
  'If only asked to read or answer, do not comment or change the status.'

/**
 * エージェントの経路の優先順位とプラン・報告書の書式。人の経路は PRECEDENCE と手順(TICKET_WORKFLOW)で伝わるが、
 * エージェントには手順を載せないので、ここで補う。plan / report が通常コメントと分けて表示されることは add_ticket_comment の description で伝える
 */
const agentPrecedence = (delegations: readonly AgentDelegation[]) =>
  'Precedence: the ticket > boardContext > boardKnowledge > boardMemory. ' +
  `${PLAN_REPORT_FORMAT_GUIDE} ` +
  `${agentAnnouncementGuide(delegations)}.`

/**
 * `get_ticket` の応答に載せる手順。実行できる人(チケットを編集できる人の経路)にだけ返す。
 * エージェントはランナーの指示と get_agent_task の rule に従うので載せない(自動運用の流れと食い違わせない)。
 */
export const ticketWorkflowFor = (kind: ResourceAuth['kind'], canEdit: boolean): readonly string[] | undefined =>
  kind !== 'agent' && canEdit ? [...TICKET_WORKFLOW, ANNOUNCE_STEP, PRECEDENCE] : undefined

/** 読み取り専用のトークンの接続。書き込むツールが無いので、対応の手順の代わりに、頼まれたときの断り方を伝える */
const READ_ONLY_GUIDE =
  'This connection is read-only: tools that create, update or delete anything are not available. ' +
  'If the user asks for such a change, tell them it needs a read-write MCP token, which they can issue on the devuntu account page (/account).'

/**
 * 初期化応答に載せる instructions。エージェントは管理者から委任された機能グループで案内を変える。
 * 読み取り専用の接続には、書き込みを前提にした案内(手順・ノートの残し先)を載せない
 */
export const mcpInstructions = (
  kind: ResourceAuth['kind'],
  delegations: readonly AgentDelegation[] = [],
  readOnly = false,
): string => {
  if (readOnly) {
    return [PRODUCT_INTRO, '', READ_ONLY_GUIDE, '', ...BOARD_PREMISES].join('\n')
  }
  const intro = [PRODUCT_INTRO, TICKET_GUIDE, '', ...BOARD_PREMISES, '', ...NOTE_PLACEMENT]
  if (kind === 'agent') {
    return [
      ...intro,
      delegations.includes('boardKnowledge') ? DELEGATED_KNOWLEDGE_PLACEMENT : AGENT_KNOWLEDGE_PLACEMENT,
      '',
      'In automated operation, follow the rule returned by get_agent_task and the runner instructions, and finally report the result with finish_agent_task.',
      'Link GitHub / GitLab branches, PRs (MRs) and commits with link_ticket_artifact to show their state and CI results on the ticket.',
      agentPrecedence(delegations),
    ].join('\n')
  }
  return [
    ...intro,
    ...KNOWLEDGE_PLACEMENT,
    '',
    'Default steps when working on a ticket (no need to confirm each time):',
    ...TICKET_WORKFLOW.map((step, i) => `${i + 1}. ${step}`),
    '',
    PRECEDENCE,
  ].join('\n')
}
