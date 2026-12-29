/**
 * チケット系の MCP ツールの登録。処理の本体は `mcp-ticket.ts` に置き、ここは入力スキーマと説明文だけを持つ
 */

import { isHumanOrDelegated } from '@/lib/agent/agent-proxy'
import {
  ACCEPTANCE_CRITERIA_GUIDE,
  agentAnnouncementGuide,
  ANNOUNCEMENT_GUIDE,
  PLAN_REPORT_FORMAT_GUIDE,
} from '@/lib/mcp/mcp-instructions'
import {
  addTicketCommentForMcp,
  createTicketForMcp,
  deleteTicketCommentForMcp,
  deleteTicketForMcp,
  getTicketForMcp,
  linkRelatedTicketForMcp,
  linkTicketArtifactForMcp,
  MCP_ASSIGNEE_ME,
  reportTicketCriteriaForMcp,
  searchTicketsForMcp,
  setAgentModeForMcp,
  unlinkTicketArtifactForMcp,
  unlinkTicketRelationForMcp,
  updateTicketCommentForMcp,
  updateTicketForMcp,
} from '@/lib/mcp/mcp-ticket'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import { zAgentMode } from '@/lib/schema/schema-agent'
import {
  MAX_TICKET_CRITERIA,
  scCreateTicket,
  scPatchTicket,
  scTicketSearch,
  zChildOrder,
  zCommentContent,
  zCriterionItems,
  zCriterionReports,
  zCriterionText,
  zGitUrl,
  zRelatedTo,
  zRelationTarget,
  zTagIds,
  zTicketCommentType,
  zTicketContent,
  zTicketPriority,
  zTicketStatus,
} from '@/lib/schema/schema-ticket'
import { TICKET_CHILD_ADVANCES, TICKET_RELATION_FILTERS } from '@/lib/ticket/ticket-relation-rule'
import { ASSIGNEE_NONE, DEFAULT_TICKET_SEARCH_LIMIT, MAX_TICKET_SEARCH_LIMIT } from '@/lib/ticket/ticket-search'
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { jsonResult, TOOL_ANNOTATIONS } from './mcp'
import { zMcpBoardRef } from './mcp-schema'

/**
 * チケット系ツールの入力。Web のスキーマから派生させ、MCP で違うところだけを差し替える。
 * - ボードは ID に加えてボードキーでも受ける(`resolveBoardId` が解決する)
 * - チケットは表示ID(ABC-42)でも受ける(`resolveTicketId` が解決する)
 */
const PARENT_ID_DESCRIPTION =
  'Display ID (e.g. ABC-42) or ticket ID of the parent ticket. Must be a ticket on the same board'
const zMcpChildOrder = zChildOrder.describe(
  'Position under the parent (1-based). Children with the same value are ordered by number. Defaults to the end of the siblings',
)

const zMcpTicketContent = zTicketContent
  .optional()
  .describe('Ticket description (Markdown). Do not write completion conditions here; use acceptanceCriteria')

const ACCEPTANCE_CRITERIA_DESCRIPTION =
  'Acceptance criteria: where completion conditions / definition of done go. One verifiable sentence per item. Do not duplicate them in content. ' +
  'Include work that remains after the pull request is merged (e.g. tagging a release): ' +
  'while it is unmet, merging does not complete the ticket unless mergeCompletion in get_ticket is absent or its criteriaCheck is none'

const ASSIGNEE_ID_DESCRIPTION = `Assignee. User ID from get_board members, or '${MCP_ASSIGNEE_ME}' to assign yourself`

const AGENT_MODE_DESCRIPTION =
  'How the assigned agent works on the ticket: plan=posts a plan and waits for a reply / auto=works without a plan and reports. ' +
  'An agent works only on tickets with an agent mode. Setting it approves the agent to work, ' +
  'so only approvers of the assigned agent can set it (canSetAgentMode in get_board members / get_ticket)'

/** 担当者。自分を担当にするのにユーザーIDを引かなくて済むよう、自分の別名も受ける */
const zMcpAssigneeId = z.union([z.uuidv7(), z.literal(MCP_ASSIGNEE_ME)]).nullish()

/** priority / tagIds はテンプレートで埋めるかを決めるため、既定値を外して未指定を区別する */
const mcpCreateTicketSchema = scCreateTicket.omit({ criteria: true }).extend({
  boardId: zMcpBoardRef.describe('Board ID or board key (e.g. ABC). Find it with list_boards'),
  templateId: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe(
      'ID or name of a ticket template from get_board templates. Fields you pass explicitly take precedence; ' +
        'content / acceptanceCriteria / tagIds / priority you omit are filled from the template',
    ),
  content: zMcpTicketContent,
  priority: zTicketPriority.optional().describe('Defaults to the template priority, or medium'),
  tagIds: zTagIds.optional(),
  acceptanceCriteria: z
    .array(zCriterionText)
    .max(MAX_TICKET_CRITERIA)
    .optional()
    .describe(ACCEPTANCE_CRITERIA_DESCRIPTION),
  parentId: zRelationTarget.optional().describe(PARENT_ID_DESCRIPTION),
  childOrder: zMcpChildOrder.optional(),
  assigneeId: zMcpAssigneeId.describe(ASSIGNEE_ID_DESCRIPTION),
  agentMode: zAgentMode
    .optional()
    .describe(
      `${AGENT_MODE_DESCRIPTION}. Requires an agent as assigneeId; if it cannot be set, the ticket is not created`,
    ),
})

/** Web の詳細画面と違い、ステータスと受け入れ条件の変更も同じツールで受ける */
const mcpUpdateTicketSchema = scPatchTicket.omit({ id: true }).extend({
  ticketId: z.string().min(1),
  status: zTicketStatus.optional(),
  content: zMcpTicketContent,
  assigneeId: zMcpAssigneeId.describe(`${ASSIGNEE_ID_DESCRIPTION}. Pass null to unassign`),
  acceptanceCriteria: zCriterionItems
    .optional()
    .describe(
      `${ACCEPTANCE_CRITERIA_DESCRIPTION}. Replaces all acceptance criteria. ` +
        'Pass existing items with their id from get_ticket acceptanceCriteria to keep their checked state ' +
        '(items whose text changes are reset to unchecked). Items not included in the list are deleted',
    ),
  parentId: zRelationTarget.nullish().describe(`${PARENT_ID_DESCRIPTION}. Pass null to remove the parent`),
  childOrder: zMcpChildOrder.optional(),
  childAdvance: z
    .enum(TICKET_CHILD_ADVANCES)
    .optional()
    .describe(
      'As a parent: when its children move on to the next order. done=when the previous siblings are done / reported=also when the agent has reported them',
    ),
})

const mcpTicketSearchSchema = scTicketSearch.extend({
  boardId: zMcpBoardRef
    .optional()
    .describe('Board ID or board key (e.g. ABC). Omit to search all accessible boards. Archived boards are excluded'),
  assignee: z
    .union([z.uuidv7(), z.literal(MCP_ASSIGNEE_ME), z.literal(ASSIGNEE_NONE)])
    .optional()
    .describe(`Assignee. User ID / '${MCP_ASSIGNEE_ME}' (yourself) / '${ASSIGNEE_NONE}' (unassigned)`),
  relatedTo: zRelatedTo.optional().describe('Filter by the display ID (e.g. ABC-42) of a related ticket'),
  relation: z
    .enum(TICKET_RELATION_FILTERS)
    .optional()
    .describe(
      'Relation as seen from the relatedTo ticket. child=direct children / related=related tickets / all=both (default)',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_TICKET_SEARCH_LIMIT)
    .optional()
    .describe(`Number of tickets to return. Defaults to ${DEFAULT_TICKET_SEARCH_LIMIT}`),
  offset: z
    .int32()
    .min(0)
    .optional()
    .describe(
      'Number of tickets to skip, to read the next page: add limit to it until fewer than limit tickets are returned. ' +
        'Tickets updated in the meantime can be repeated or missed',
    ),
})

/** エージェントモードの変更は自動実行の承認を兼ねるので、承認者(人)の経路と、委任されたエージェントにだけ出す */
export const registerSetAgentModeTool = (server: McpServer, auth: ResourceAuth) => {
  server.registerTool(
    'set_agent_mode',
    {
      title: 'Set agent mode',
      annotations: TOOL_ANNOTATIONS.destructiveIdempotent,
      description:
        `Sets the agent mode of a ticket assigned to an agent. ${AGENT_MODE_DESCRIPTION}. ` +
        (auth.kind === 'agent'
          ? 'You set it on behalf of your proxy user: allowed only on tickets you can view whose assigned agent the proxy user approves. '
          : '') +
        'Switching from plan to auto while waiting for a reply queues the ticket for execution without a reply. ' +
        'Pass null to clear the mode and remove the ticket from the agent queue. An active run can report with its runId; ' +
        'pass null again after it ends to clear the state it left',
      inputSchema: z.strictObject({
        ticketId: z.string().min(1),
        mode: zAgentMode.nullable().describe('plan / auto, or null to clear'),
      }),
    },
    async ({ ticketId, mode }) => jsonResult(await setAgentModeForMcp(auth, ticketId, mode)),
  )
}

/** 人の経路もエージェントも使うチケットのツール */
export const registerTicketTools = (server: McpServer, auth: ResourceAuth) => {
  server.registerTool(
    'get_ticket',
    {
      title: 'Get ticket',
      annotations: TOOL_ANNOTATIONS.readOnly,
      description:
        'Gets ticket details by display ID (e.g. ABC-42) or ticket ID, including content, status, assignee, tags, comments, linked artifacts, ' +
        'parent/children, related tickets, and recent change history (activities, newest first). ' +
        (auth.readOnly
          ? ''
          : 'canDelete indicates whether you have permission to call delete_ticket on this ticket. ') +
        'boardContext (only when set) holds premises shared by every ticket on the board, such as the target repository and conventions: read it before working. ' +
        'boardKnowledge / boardMemory (only when set) index shared notes: read the relevant ones with get_board_notes. ' +
        "wikiSpaces (only when set) lists the board's Wiki spaces: find related documents with search_wiki. " +
        'mergeCompletion (only when set) lists the git providers whose merges complete the ticket; ' +
        'with criteriaCheck checked / checkedOrReported, unmet acceptance criteria hold it back (none does not check them). ' +
        "announcementEnabled (only when set) means type=announcement comments are also sent to the board's Slack channel" +
        (auth.readOnly
          ? ''
          : '. When working on the ticket, follow the steps in the workflow field of the response (doing when starting, posting plan / report, linking artifacts)'),
      inputSchema: z.strictObject({ ticketId: z.string().min(1) }),
    },
    async ({ ticketId }) => jsonResult(await getTicketForMcp(auth, ticketId)),
  )

  server.registerTool(
    'search_tickets',
    {
      title: 'Search tickets',
      annotations: TOOL_ANNOTATIONS.readOnly,
      description:
        'Searches accessible tickets by keyword, status, priority, tag, board, assignee, and related ticket. ' +
        'Returns an array, most recently updated first. Read the rest with offset',
      inputSchema: z.strictObject(mcpTicketSearchSchema.shape),
    },
    async (input) => jsonResult(await searchTicketsForMcp(auth, input)),
  )

  server.registerTool(
    'create_ticket',
    {
      title: 'Create ticket',
      annotations: TOOL_ANNOTATIONS.additive,
      description: `Creates a new ticket on a board. Specify parentId to create it as a child ticket. ${ACCEPTANCE_CRITERIA_GUIDE}`,
      // エージェントは承認者になれないので、委任が無ければ付けられない agentMode は見せない
      inputSchema: z.strictObject(
        isHumanOrDelegated(auth, 'agentMode')
          ? mcpCreateTicketSchema.shape
          : mcpCreateTicketSchema.omit({ agentMode: true }).shape,
      ),
    },
    async ({ acceptanceCriteria, ...input }) =>
      jsonResult(await createTicketForMcp(auth, { ...input, criteria: acceptanceCriteria })),
  )

  server.registerTool(
    'update_ticket',
    {
      title: 'Update ticket',
      annotations: TOOL_ANNOTATIONS.destructive,
      description:
        'Updates ticket fields (title / content / priority / due date / assignee / tags / acceptance criteria / parent / child advance rule) and status. Set status to doing when you start working on it. ' +
        'Members cannot update tickets assigned to someone else (unassigned tickets are allowed; owners have no restriction). ' +
        'Changing the assignee clears the agent mode' +
        (auth.kind === 'agent' ? '. ' : '; set it with set_agent_mode. ') +
        ACCEPTANCE_CRITERIA_GUIDE,
      inputSchema: z.strictObject(mcpUpdateTicketSchema.shape),
    },
    async ({ ticketId, acceptanceCriteria, ...input }) =>
      jsonResult(await updateTicketForMcp(auth, ticketId, { ...input, criteria: acceptanceCriteria })),
  )

  server.registerTool(
    'delete_ticket',
    {
      title: 'Delete ticket',
      annotations: TOOL_ANNOTATIONS.destructiveIdempotent,
      description: 'Deletes a ticket. Both owners and members can delete only tickets they created',
      inputSchema: z.strictObject({ ticketId: z.string().min(1) }),
    },
    async ({ ticketId }) => jsonResult(await deleteTicketForMcp(auth, ticketId)),
  )

  const canAnnounce = isHumanOrDelegated(auth, 'announcement')
  server.registerTool(
    'add_ticket_comment',
    {
      title: 'Add comment',
      annotations: TOOL_ANNOTATIONS.additive,
      description:
        'Adds a comment to a ticket. Post with type=plan once you have a plan and type=report when you finish ' +
        '(record acceptance criteria results with report_acceptance_criteria, not in the report); ' +
        'these are shown collapsed on the detail screen, distinct from regular comments. ' +
        `${PLAN_REPORT_FORMAT_GUIDE} ` +
        (auth.kind === 'agent' ? agentAnnouncementGuide(auth.delegations) : ANNOUNCEMENT_GUIDE) +
        '. Reply to an existing comment with parentId (one level only)',
      inputSchema: z.strictObject({
        ticketId: z.string().min(1),
        content: zCommentContent.describe('Comment body (Markdown)'),
        type: (canAnnounce ? zTicketCommentType : zTicketCommentType.exclude(['announcement']))
          .nullish()
          .describe(
            'plan=work plan, report=work report' +
              (canAnnounce ? ', announcement=announcement for all board members' : '') +
              '. Omit for a regular comment',
          ),
        parentId: z
          .uuidv7()
          .nullish()
          .describe(
            'ID of the parent comment to reply to. Cannot be a comment that is itself a reply (one level only)',
          ),
        userApproved: z
          .boolean()
          .optional()
          .describe('Set true only when the user explicitly instructed or agreed to post this announcement'),
      }),
    },
    async ({ ticketId, content, type, parentId, userApproved }) =>
      jsonResult(await addTicketCommentForMcp(auth, ticketId, content, type, parentId, userApproved)),
  )

  server.registerTool(
    'update_ticket_comment',
    {
      title: 'Update comment',
      annotations: TOOL_ANNOTATIONS.destructiveIdempotent,
      description: 'Edits a comment you posted',
      inputSchema: z.strictObject({
        commentId: z.uuidv7(),
        content: zCommentContent.describe('Comment body (Markdown)'),
      }),
    },
    async ({ commentId, content }) => jsonResult(await updateTicketCommentForMcp(auth, commentId, content)),
  )

  server.registerTool(
    'delete_ticket_comment',
    {
      title: 'Delete comment',
      annotations: TOOL_ANNOTATIONS.destructiveIdempotent,
      description:
        'Deletes your own comment on an editable ticket if it has no replies from other users. ' +
        'The board owner or ticket creator can delete any comment on an editable ticket. Replies are deleted with the parent comment',
      inputSchema: z.strictObject({ commentId: z.uuidv7() }),
    },
    async ({ commentId }) => jsonResult(await deleteTicketCommentForMcp(auth, commentId)),
  )

  server.registerTool(
    'link_ticket_artifact',
    {
      title: 'Link artifact',
      annotations: TOOL_ANNOTATIONS.additiveIdempotent,
      description:
        'Links a GitHub / GitLab branch / pull request (merge request) / commit URL to a ticket. ' +
        'The kind is detected from the URL. Link a pull request once created so its state and CI results appear on the ticket detail. ' +
        'For GitLab, only URLs of instances allowed by the server are accepted',
      inputSchema: z.strictObject({
        ticketId: z.string().min(1),
        url: zGitUrl.describe(
          'e.g. https://github.com/owner/repo/pull/123 / https://gitlab.com/group/project/-/merge_requests/12',
        ),
      }),
    },
    async ({ ticketId, url }) => jsonResult(await linkTicketArtifactForMcp(auth, ticketId, url)),
  )

  server.registerTool(
    'unlink_ticket_artifact',
    {
      title: 'Unlink artifact',
      annotations: TOOL_ANNOTATIONS.destructiveIdempotent,
      description:
        'Unlinks a branch / pull request (merge request) / commit from a ticket. Get linkId from links in get_ticket',
      inputSchema: z.strictObject({ linkId: z.uuidv7() }),
    },
    async ({ linkId }) => jsonResult(await unlinkTicketArtifactForMcp(auth, linkId)),
  )

  server.registerTool(
    'link_related_ticket',
    {
      title: 'Link related ticket',
      annotations: TOOL_ANNOTATIONS.additiveIdempotent,
      description:
        'Links two tickets on the same board as related (undirected; visible from both tickets). ' +
        'Members can link a ticket assigned to someone else as long as the other ticket is assigned to them or unassigned. ' +
        'Set parent/child with parentId in update_ticket / create_ticket',
      inputSchema: z.strictObject({
        ticketId: z.string().min(1),
        relatedTicketId: zRelationTarget.describe('Display ID (e.g. ABC-42) or ticket ID of the ticket to link'),
      }),
    },
    async ({ ticketId, relatedTicketId }) => jsonResult(await linkRelatedTicketForMcp(auth, ticketId, relatedTicketId)),
  )

  server.registerTool(
    'unlink_ticket_relation',
    {
      title: 'Unlink relation',
      annotations: TOOL_ANNOTATIONS.destructiveIdempotent,
      description:
        'Removes a parent/child or related link. Get relationId from parent / children / related in get_ticket. ' +
        'Members can remove a related link if either ticket is assigned to them or unassigned, and a parent/child link if the child ticket is assigned to them or unassigned',
      inputSchema: z.strictObject({ relationId: z.uuidv7() }),
    },
    async ({ relationId }) => jsonResult(await unlinkTicketRelationForMcp(auth, relationId)),
  )
}

/** 受け入れ条件の自己申告。人の経路だけのツール(エージェントは finish_agent_task の criteria で申告する) */
export const registerReportCriteriaTool = (server: McpServer, auth: ResourceAuth) => {
  server.registerTool(
    'report_acceptance_criteria',
    {
      title: 'Report acceptance criteria',
      annotations: TOOL_ANNOTATIONS.destructiveIdempotent,
      description:
        'Records whether each acceptance criterion is met, with evidence, as a self-check shown on the ticket detail. ' +
        'Call it when you finish working on a ticket that has acceptance criteria, instead of listing the results in the type=report comment. ' +
        'Report work you have not done yet (e.g. steps after merge) as met=false. ' +
        'Items not included keep their previous result',
      inputSchema: z.strictObject({
        ticketId: z.string().min(1),
        criteria: zCriterionReports('id from acceptanceCriteria in get_ticket')
          .min(1)
          .describe('Self-check result for each acceptance criterion'),
      }),
    },
    async ({ ticketId, criteria }) => jsonResult(await reportTicketCriteriaForMcp(auth, ticketId, criteria)),
  )
}
