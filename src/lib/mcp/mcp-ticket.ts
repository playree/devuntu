import type { AgentTaskMode, TicketCommentType, TicketPriority, TicketStatus } from '@/generated/prisma/enums'
import { canProxyEditAgentMode, setTicketAgentMode } from '@/lib/agent/agent-mode'
import { assertAgentReportAllowed } from '@/lib/agent/agent-plan-guard'
import {
  assertDelegateAccess,
  hasDelegation,
  isHumanOrDelegated,
  requireDelegateIfAgent,
  resolveDelegateForWrite,
  resolveHumanActor,
} from '@/lib/agent/agent-proxy'
import { findBoardNoteIndex } from '@/lib/board-note/board-note'
import {
  assertBoardAccess,
  assertTicketAccess,
  findTicketIdByDisplayId,
  getAccessibleBoardIds,
  getTicketAccess,
  type TicketAccess,
} from '@/lib/board/board-access'
import { ClientError, errInvalidOperation } from '@/lib/error'
import { MERGE_COMPLETION_SELECT, mergeCompletionOf } from '@/lib/git/git'
import { logger } from '@/lib/logger'
import { resolveBoardId } from '@/lib/mcp/mcp-board'
import { ticketBoardForMcp } from '@/lib/mcp/mcp-board-name'
import { ticketWorkflowFor } from '@/lib/mcp/mcp-instructions'
import { isChannelNotifyEnabled } from '@/lib/notify/notify-board-setting'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import { prisma } from '@/lib/prisma'
import { parseChildProposal } from '@/lib/schema/schema-ticket'
import { makeUrl } from '@/lib/server-utils'
import { listContentAttachments } from '@/lib/storage/attachment'
import { extractUploadKeys } from '@/lib/storage/upload'
import { listTicketActivities } from '@/lib/ticket/ticket-activity'
import { TICKET_ACTIVITY_MCP_LIMIT } from '@/lib/ticket/ticket-activity-rule'
import {
  type AgentCriterionReport,
  assertAgentCriteria,
  listTicketCriteria,
  writeAgentCriteria,
} from '@/lib/ticket/ticket-criterion'
import { parseTicketDisplayId, ticketDisplayId, ticketShortPath } from '@/lib/ticket/ticket-id'
import { addTicketLink, listTicketLinks, removeTicketLink } from '@/lib/ticket/ticket-link'
import {
  addComment,
  type CreateTicketInput,
  deleteComment,
  deleteTicket,
  insertTicket,
  type TicketAuthorize,
  updateComment,
  updateTicket,
  type UpdateTicketInput,
} from '@/lib/ticket/ticket-mutation'
import { canMcpDeleteTicket, canMcpUpdateTicket } from '@/lib/ticket/ticket-permission'
import {
  addTicketRelation,
  EMPTY_TICKET_RELATIONS,
  listTicketRelations,
  removeTicketRelation,
} from '@/lib/ticket/ticket-relation'
import type { TicketRelationFilter } from '@/lib/ticket/ticket-relation-rule'
import {
  buildTicketWhere,
  DEFAULT_TICKET_SEARCH_LIMIT,
  MAX_TICKET_SEARCH_LIMIT,
  ticketListOrderBy,
} from '@/lib/ticket/ticket-search'
import { findWaitingTicketIds } from '@/lib/ticket/ticket-sequence'
import { findTicketTemplate } from '@/lib/ticket/ticket-template'
import { applyTicketTemplate } from '@/lib/ticket/ticket-template-rule'
import { findBoardWikiSpaceIndex } from '@/lib/wiki/wiki-space'

/** 表示ID(ABC-42)でもチケットIDでも受け取れるようにする。エージェント向けツールからも使う */
export const resolveTicketId = async (auth: ResourceAuth, ticketIdOrDisplayId: string): Promise<string> => {
  if (!parseTicketDisplayId(ticketIdOrDisplayId)) {
    return ticketIdOrDisplayId
  }
  const id = await findTicketIdByDisplayId(auth.user, ticketIdOrDisplayId)
  if (!id) {
    throw errInvalidOperation()
  }
  return id
}

/**
 * `canSetAgentMode` の判定。人は画面と同じ値、委任されたエージェントは代理ユーザーが承認者か、set_agent_mode を持たないエージェントは null
 */
const agentModeCheckerFor = (auth: ResourceAuth): ((access: TicketAccess) => Promise<boolean>) | null => {
  if (auth.kind !== 'agent') {
    return async (access) => !auth.readOnly && access.canEditAgentMode
  }
  if (!hasDelegation(auth, 'agentMode')) {
    return null
  }
  return async (access) => {
    const delegate = await resolveHumanActor(auth, 'agentMode')
    return !!delegate && (await canProxyEditAgentMode(access, delegate.id))
  }
}

export const getTicketForMcp = async (auth: ResourceAuth, ticketIdOrDisplayId: string) => {
  const id = await resolveTicketId(auth, ticketIdOrDisplayId)
  const access = await assertTicketAccess(auth.user, id, 'view')

  const ticket = await prisma.ticket.findUnique({
    where: { id },
    select: {
      number: true,
      board: {
        select: {
          name: true,
          kind: true,
          key: true,
          aiContext: true,
          gitSettings: { select: MERGE_COMPLETION_SELECT },
        },
      },
      title: true,
      content: true,
      status: true,
      priority: true,
      dueDate: true,
      completedAt: true,
      tags: { select: { tag: { select: { id: true, name: true } } }, orderBy: { tag: { order: 'asc' } } },
      assigneeId: true,
      assignee: { select: { name: true } },
      createdBy: { select: { name: true } },
      agentMode: true,
      agentState: true,
      childAdvance: true,
      createdAt: true,
      updatedAt: true,
      comments: {
        select: {
          id: true,
          content: true,
          type: true,
          decision: true,
          proposal: true,
          parentId: true,
          author: { select: { name: true } },
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      },
    },
  })
  if (!ticket) {
    throw errInvalidOperation()
  }

  const displayId = ticketDisplayId({ key: ticket.board.key, number: ticket.number })
  const attachmentKeys = extractUploadKeys([ticket.content ?? '', ...ticket.comments.map((c) => c.content)].join('\n'))
  const mergeCompletion = access.boardRole ? mergeCompletionOf(ticket.board.gitSettings) : undefined
  const [links, criteria, activities, relations, waiting, noteIndex, wikiIndex, announcementEnabled, attachments] =
    await Promise.all([
      listTicketLinks(id),
      listTicketCriteria(id),
      listTicketActivities(id, TICKET_ACTIVITY_MCP_LIMIT),
      // 関係の相手は同じボードのチケットなので、ボードのメンバーでない承認者には見せない
      access.boardRole ? listTicketRelations(id) : EMPTY_TICKET_RELATIONS,
      // 順番待ちは兄弟の状態から出すので、関係と同じくボードのメンバーでない承認者には見せない
      findWaitingTicketIds(access.boardRole ? [id] : []),
      // ボードノートも boardContext と同じくボード内の情報なので承認者には見せない
      access.boardRole ? findBoardNoteIndex(access.boardId) : {},
      // ボードに割り当てられた Wiki スペースも同じくボード内の情報なので承認者には見せない
      access.boardRole ? findBoardWikiSpaceIndex(auth.user, access.boardId) : {},
      // ボードの通知設定もボード内の情報なので承認者には見せない。アナウンスを投稿できないエージェントにも返さない
      access.boardRole && isHumanOrDelegated(auth, 'announcement')
        ? isChannelNotifyEnabled(access.boardId, 'announcement')
        : false,
      listContentAttachments(attachmentKeys, access.boardId),
    ])

  const canSetAgentModeOf = agentModeCheckerFor(auth)
  const canEdit = !auth.readOnly && access.canEdit
  return {
    displayId,
    /** 本文・コメントに貼られた画像・ファイルのキー。`get_image` / `get_file` で中身を見られることに気づけるよう返す */
    attachmentKeys,
    /** 添付の名前・サイズ・形式。画像(image/*)は get_image、それ以外は get_file で読む */
    ...(attachments.length > 0
      ? {
          attachments: attachments.map(({ key, originalName, size, mimeType }) => ({
            key,
            name: originalName,
            size,
            mimeType,
          })),
        }
      : {}),
    ...ticketBoardForMcp(ticket.board),
    /** get_board_notes / save_board_note の boardId に渡せる */
    boardKey: ticket.board.key,
    /**
     * ボードの AI 向けコンテキスト(対象リポジトリ・規約など、チケット共通の前提)。
     * ボード内の情報なので承認者には見せず、未設定なら項目ごと載せない
     */
    ...(access.boardRole && ticket.board.aiContext ? { boardContext: ticket.board.aiContext } : {}),
    /** ボードノートの索引(boardKnowledge / boardMemory)。本文は get_board_notes で読む */
    ...noteIndex,
    /** ボードに割り当てられた Wiki スペースの索引(wikiSpaces)。ページは search_wiki / get_wiki_page で読む */
    ...wikiIndex,
    /** マージによる自動完了の設定。boardContext と同じくボード内の情報なので承認者には見せない */
    ...(mergeCompletion ? { mergeCompletion } : {}),
    /** アナウンス(type=announcement のコメント)がボードの Slack チャンネルへ投稿されるか。されないなら項目ごと載せない */
    ...(announcementEnabled ? { announcementEnabled } : {}),
    title: ticket.title,
    content: ticket.content,
    status: ticket.status,
    priority: ticket.priority,
    dueDate: ticket.dueDate,
    completedAt: ticket.completedAt,
    tags: ticket.tags.map(({ tag }) => tag.name),
    /** tags と同じ並び。`update_ticket` の `tagIds` に渡せる */
    tagIds: ticket.tags.map(({ tag }) => tag.id),
    assigneeId: ticket.assigneeId,
    assigneeName: ticket.assignee?.name ?? '',
    createdByName: ticket.createdBy?.name ?? '',
    /** この接続でできるか。読み取り専用の接続では、権限のある人でも false */
    canEdit,
    canDelete:
      !auth.readOnly &&
      access.canDelete &&
      canMcpDeleteTicket({ userId: auth.user.id, createdById: access.createdById }),
    /**
     * 担当エージェントの処理方式。plan=プランを投稿して返信を待つ / auto=プランなしで実行して報告する / null=未選択(エージェントは処理しない)。
     * 担当がエージェントのときだけ載せる
     */
    ...(access.assigneeIsAgent ? { agentMode: ticket.agentMode, agentState: ticket.agentState } : {}),
    /**
     * set_agent_mode を呼べるか(担当エージェントの承認者で、アーカイブ済みでない。エージェントは代理ユーザーで判定)。
     * set_agent_mode を持たないエージェントには載せない
     */
    ...(access.assigneeIsAgent && canSetAgentModeOf !== null
      ? { canSetAgentMode: await canSetAgentModeOf(access) }
      : {}),
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    shortUrl: makeUrl(ticketShortPath(displayId)).toString(),
    /** 受け入れ条件。checked は人の最終確認、agentMet はエージェントの自己申告(null は未報告) */
    acceptanceCriteria: criteria.map((criterion) => ({
      id: criterion.id,
      text: criterion.text,
      checked: criterion.checkedAt !== null,
      agentMet: criterion.agentMet,
      agentEvidence: criterion.agentEvidence,
    })),
    comments: ticket.comments.map((comment) => ({
      id: comment.id,
      authorName: comment.author?.name ?? '',
      content: comment.content,
      /** plan=対応プラン / report=対応報告 / announcement=アナウンス / null=通常コメント */
      type: comment.type,
      /** plan / report への返答。approved=承認 / rejected=差し戻し / null=通常の返信 */
      decision: comment.decision,
      /** plan に付いた子チケットの起票案。承認すると子チケットとして起票される */
      proposal: parseChildProposal(comment.proposal),
      parentId: comment.parentId,
      createdAt: comment.createdAt,
    })),
    /** このチケットに対応するときの手順。instructions を読まないクライアントにも届くよう、応答にも載せる */
    workflow: ticketWorkflowFor(auth.kind, canEdit),
    /** 親チケット。参照は 1 階層だけ(親の親は返さない) */
    parent: relations.parent,
    /** 直下の子チケット。order は親の下での順番で、同じ値の子は番号順に並ぶ */
    children: relations.children,
    /** 子の進み具合(完了した子の数 / 子の数) */
    childProgress: relations.childProgress,
    /** 子が次の順番へ進む条件。done=前の兄弟が完了したら / reported=エージェントの報告済みでも進む */
    childAdvance: ticket.childAdvance,
    /** 前の順番の兄弟が済んでおらず、順番待ちか(エージェントはこの間このチケットを拾わない) */
    waitingForSiblings: waiting.has(id),
    /** 関連チケット。向きは無い */
    related: relations.related,
    /** 紐付けたブランチ / PR(MR) / コミット。prState と ci は GitHub / GitLab の Webhook で更新される */
    links: links.map(({ id: linkId, provider, kind, repo, ref, url, title, prState, ci }) => ({
      id: linkId,
      provider,
      kind,
      repo,
      ref,
      url,
      title,
      prState,
      ci,
    })),
    /**
     * 直近の変更履歴(新しい順)。actorName が空で source=merge なら PR / MR のマージによる自動完了。
     * before / after は要約で、担当・タグは名前、本文は先頭の抜粋、受け入れ条件は消した / 足した文言(改行区切り)、
     * エージェントモードは plan / auto(未選択は null)
     */
    activities: activities.map(({ field, source, before, after, actorName, onBehalfOfName, createdAt }) => ({
      field,
      source,
      actorName,
      /** エージェントが代理ユーザーの権限で変更したときの代理ユーザー */
      ...(onBehalfOfName !== null ? { onBehalfOfName } : {}),
      before,
      after,
      createdAt,
    })),
  }
}

/**
 * 自分自身の別名。`search_tickets` の `assignee`(担当チケットの巡回)と、
 * `create_ticket` / `update_ticket` の `assigneeId`(自分のユーザーIDを引かずに担当になる)に指定できる
 */
export const MCP_ASSIGNEE_ME = 'me'

/** `assigneeId` の `me` を自分のユーザーIDへ。未指定(変更しない)と null(外す)はそのまま */
const resolveAssigneeId = <T extends string | null | undefined>(assigneeId: T, userId: string): T | string =>
  assigneeId === MCP_ASSIGNEE_ME ? userId : assigneeId

export type McpTicketSearchInput = {
  keyword?: string
  status?: TicketStatus[]
  priority?: TicketPriority[]
  tags?: string[]
  /** ボードID またはボードキー(例: ABC) */
  boardId?: string
  /** ユーザーID / `me`(自分) / `none`(未割り当て) */
  assignee?: string
  /** 関係するチケットの表示ID */
  relatedTo?: string
  relation?: TicketRelationFilter
  limit?: number
  /** 読み飛ばす件数 */
  offset?: number
}

/** `assignee` の指定を buildTicketWhere が解釈する形へ揃える */
const resolveAssignee = (assignee: string | undefined, userId: string): string | null =>
  assignee === MCP_ASSIGNEE_ME ? userId : (assignee ?? null)

export const searchTicketsForMcp = async (auth: ResourceAuth, input: McpTicketSearchInput) => {
  const accessibleBoardIds = await getAccessibleBoardIds(auth.user.id)
  // 未知キーもアクセス外と同じ 0 件に寄せる(応答差でボードの存在を推測させない)
  const boardId = input.boardId ? await resolveBoardId(input.boardId, { allowUnknownKey: true }) : null
  const where = buildTicketWhere(
    {
      keyword: input.keyword ?? '',
      status: input.status ?? [],
      priority: input.priority ?? [],
      tags: input.tags ?? [],
      boardId,
      assignee: resolveAssignee(input.assignee, auth.user.id),
      relatedTo: input.relatedTo,
      relation: input.relation,
    },
    { accessibleBoardIds },
  )

  const tickets = await prisma.ticket.findMany({
    where,
    select: {
      number: true,
      title: true,
      status: true,
      priority: true,
      board: { select: { name: true, kind: true, key: true } },
      tags: { select: { tag: { select: { id: true, name: true } } }, orderBy: { tag: { order: 'asc' } } },
      assigneeId: true,
      assignee: { select: { name: true } },
      _count: { select: { comments: true } },
      updatedAt: true,
    },
    orderBy: ticketListOrderBy('updatedAt', 'descending'),
    skip: input.offset ?? 0,
    take: Math.min(input.limit ?? DEFAULT_TICKET_SEARCH_LIMIT, MAX_TICKET_SEARCH_LIMIT),
  })

  return tickets.map((ticket) => ({
    displayId: ticketDisplayId({ key: ticket.board.key, number: ticket.number }),
    ...ticketBoardForMcp(ticket.board),
    title: ticket.title,
    status: ticket.status,
    priority: ticket.priority,
    tags: ticket.tags.map(({ tag }) => tag.name),
    /** tags と同じ並び */
    tagIds: ticket.tags.map(({ tag }) => tag.id),
    assigneeId: ticket.assigneeId,
    assigneeName: ticket.assignee?.name ?? '',
    commentCount: ticket._count.comments,
    updatedAt: ticket.updatedAt,
  }))
}

export type McpCreateTicketInput = Omit<CreateTicketInput, 'boardId' | 'priority' | 'tagIds'> &
  Partial<Pick<CreateTicketInput, 'priority' | 'tagIds'>> & {
    /** ボードID またはボードキー(例: ABC) */
    boardId: string
    /** テンプレートの ID または名前。明示した項目を優先し、指定の無い項目だけをテンプレートで埋める */
    templateId?: string
    /** 担当エージェントの処理方式。担当エージェントの承認者だけが指定できる */
    agentMode?: AgentTaskMode
  }

/**
 * MCP経由のチケット作成。追加制限は無く、Web版の createTicket アクションと同じ権限判定を使う。
 * テンプレートはボードの閲覧権限で引けるものなので、書き込み権限の判定は insertTicket に任せる
 */
export const createTicketForMcp = async (
  auth: ResourceAuth,
  { templateId, agentMode, ...input }: McpCreateTicketInput,
) => {
  const boardId = await resolveBoardId(input.boardId)
  if (templateId) {
    await assertBoardAccess(auth.user, boardId, 'view')
  }
  const template = templateId ? await findTicketTemplate(boardId, templateId) : null
  // 処理方式を付けられないなら作成ごと失敗させる(付かないまま作られると、自動実行が始まらないことに気づけない)
  const ticket = await prisma.$transaction(async (tx) => {
    const created = await insertTicket(tx, auth.user, {
      ...applyTicketTemplate(input, template),
      boardId,
      assigneeId: resolveAssigneeId(input.assigneeId, auth.user.id),
    })
    if (agentMode) {
      const delegate = await requireDelegateIfAgent(auth, 'agentMode', tx)
      await setTicketAgentMode(auth.user, created.id, agentMode, tx, delegate)
    }
    return created
  })

  logger.info({ userId: auth.user.id, ticket }, 'mcp ticket created')
  return ticket
}

/**
 * エージェントモードの変更。画面と同じく担当エージェントの承認者だけ(ボードのメンバーでなくてよい)。
 * 委任されたエージェントは、自分が見られるチケットを代理ユーザーの承認で変える
 */
export const setAgentModeForMcp = async (
  auth: ResourceAuth,
  ticketIdOrDisplayId: string,
  agentMode: AgentTaskMode | null,
) => {
  const id = await resolveTicketId(auth, ticketIdOrDisplayId)
  return await prisma.$transaction(async (tx) => {
    const delegate = await requireDelegateIfAgent(auth, 'agentMode', tx)
    return setTicketAgentMode(auth.user, id, agentMode, tx, delegate)
  })
}

export type McpUpdateTicketInput = UpdateTicketInput

/** canMcpUpdateTicket で弾いた。エージェントが理由を読めるよう、メッセージに制限の内容を書く */
export const TICKET_ASSIGNED_TO_OTHER = 'TICKET_ASSIGNED_TO_OTHER'
const errTicketAssignedToOther = () =>
  new ClientError(
    TICKET_ASSIGNED_TO_OTHER,
    'Board members cannot update a ticket assigned to someone else via MCP (unassigned tickets and your own are allowed)',
  )

/** MCP限定の追加制限: メンバーは他人が担当のチケットを更新できない(canMcpUpdateTicket)。親子・関連の変更にも掛ける */
const mcpUpdateAuthorize =
  (auth: ResourceAuth): TicketAuthorize =>
  (access) => {
    if (!canMcpUpdateTicket({ userId: auth.user.id, boardRole: access.boardRole, assigneeId: access.assigneeId })) {
      throw errTicketAssignedToOther()
    }
  }

/**
 * MCP経由のチケット更新(フィールド編集 + ステータス変更)。
 * メンバーは他人が担当のチケットを更新できない(canMcpUpdateTicket)という追加制限を挟む。
 */
export const updateTicketForMcp = async (
  auth: ResourceAuth,
  ticketIdOrDisplayId: string,
  input: McpUpdateTicketInput,
) => {
  const id = await resolveTicketId(auth, ticketIdOrDisplayId)
  const ticket = await updateTicket(
    auth.user,
    id,
    { ...input, assigneeId: resolveAssigneeId(input.assigneeId, auth.user.id) },
    { authorize: mcpUpdateAuthorize(auth) },
  )

  logger.info({ userId: auth.user.id, id }, 'mcp ticket updated')
  return ticket
}

/**
 * MCP経由のチケット削除。オーナー・メンバーいずれも自分が作成したチケットのみ削除できる
 * (canMcpDeleteTicket)。Web版の canDelete(owner または作成者)より厳しい。
 */
export const deleteTicketForMcp = async (auth: ResourceAuth, ticketIdOrDisplayId: string) => {
  const id = await resolveTicketId(auth, ticketIdOrDisplayId)
  await deleteTicket(auth.user, id, {
    authorize: (access) => {
      if (!canMcpDeleteTicket({ userId: auth.user.id, createdById: access.createdById })) {
        throw errInvalidOperation()
      }
    },
  })

  logger.info({ userId: auth.user.id, id }, 'mcp ticket deleted')
  return { id }
}

/** アナウンスを弾いた。AI が次の手を選べるよう、メッセージに理由と対処を書く */
export const ANNOUNCEMENT_DENIED = 'ANNOUNCEMENT_DENIED'
const ANNOUNCEMENT_DENIED_MESSAGE = {
  agent: 'Agents cannot post announcements. Propose the announcement text in your report instead',
  proxy:
    'Your proxy user cannot edit this ticket, so you cannot post an announcement on it. Propose the announcement text in your report instead',
  approval:
    'Posting an announcement requires the user to decide. Propose the text to the user, then retry with userApproved=true',
} as const
const errAnnouncementDenied = (reason: keyof typeof ANNOUNCEMENT_DENIED_MESSAGE) =>
  new ClientError(ANNOUNCEMENT_DENIED, ANNOUNCEMENT_DENIED_MESSAGE[reason])

/**
 * コメント投稿。Web版の addTicketComment と同じ権限判定を使う。
 *
 * MCP限定の追加制限はアナウンスと、プランへの返信を待つべきチケットへのエージェントの報告書。
 * アナウンスはボードメンバー全員へ届くので投稿するかは利用者が決める:
 * 人の経路は利用者の了承(userApproved)を申告したときだけ通し、確認する相手のいないエージェント経路は通さない。
 * ただし管理者がアナウンスを委任したエージェントは、代理ユーザーもチケットを編集できるときだけ通す(委任を了承とみなす)。
 * アナウンスの応答には、チャンネルへ流す投入をしたか(announced)を返す。
 * 届かないのに「告知した」と報告させないため。
 */
export const addTicketCommentForMcp = async (
  auth: ResourceAuth,
  ticketIdOrDisplayId: string,
  content: string,
  type?: TicketCommentType | null,
  parentId?: string | null,
  userApproved?: boolean,
) => {
  const isAnnouncement = type === 'announcement'
  const agent = auth.kind === 'agent'
  if (isAnnouncement && agent && !hasDelegation(auth, 'announcement')) {
    throw errAnnouncementDenied('agent')
  }
  if (isAnnouncement && !agent && userApproved !== true) {
    throw errAnnouncementDenied('approval')
  }

  const ticketId = await resolveTicketId(auth, ticketIdOrDisplayId)
  if (type === 'report' && auth.kind === 'agent') {
    await assertAgentReportAllowed(auth.user.id, ticketId)
  }
  const comment = await addComment(
    auth.user,
    { ticketId, content, type, parentId },
    isAnnouncement && agent
      ? {
          resolveDelegate: async (tx) =>
            assertDelegateAccess(
              await resolveDelegateForWrite(auth.user.id, 'announcement', tx),
              async (delegate) => (await getTicketAccess(delegate, ticketId, tx))?.canEdit ?? false,
              errAnnouncementDenied,
            ),
        }
      : undefined,
  )

  logger.info(
    { userId: auth.user.id, onBehalfOf: comment.onBehalfOf, ticketId, commentId: comment.id },
    'mcp ticket comment added',
  )
  return isAnnouncement ? { id: comment.id, announced: comment.announced } : { id: comment.id }
}

/**
 * コメント更新(投稿者本人のみ)。MCP限定の追加制限は無く、Web版の updateTicketComment と同じ。
 */
export const updateTicketCommentForMcp = async (auth: ResourceAuth, commentId: string, content: string) => {
  await updateComment(auth.user, commentId, content)

  logger.info({ userId: auth.user.id, commentId }, 'mcp ticket comment updated')
  return { id: commentId }
}

/**
 * コメント削除(投稿者本人、またはチケットを削除できる権限を持つ人)。
 * 他人の返信が付いたコメントは、チケットを削除できる人だけが削除できる。
 * MCP限定の追加制限(canMcpDeleteTicket)は挟まず、Web版の deleteTicketComment と同じ。
 */
export const deleteTicketCommentForMcp = async (auth: ResourceAuth, commentId: string) => {
  await deleteComment(auth.user, commentId)

  logger.info({ userId: auth.user.id, commentId }, 'mcp ticket comment deleted')
  return { id: commentId }
}

/**
 * ブランチ / PR / コミットの URL をチケットに紐付ける。コメントの投稿と同じく、チケットを編集できれば登録できる。
 */
export const linkTicketArtifactForMcp = async (auth: ResourceAuth, ticketIdOrDisplayId: string, url: string) => {
  const ticketId = await resolveTicketId(auth, ticketIdOrDisplayId)
  const link = await addTicketLink(auth.user, ticketId, url)

  logger.info({ userId: auth.user.id, ticketId, linkId: link.id }, 'mcp ticket link added')
  return { id: link.id }
}

/** 紐付けを外す。linkId は get_ticket の links から得る */
export const unlinkTicketArtifactForMcp = async (auth: ResourceAuth, linkId: string) => {
  const { ticketId } = await removeTicketLink(auth.user, linkId)

  logger.info({ userId: auth.user.id, ticketId, linkId }, 'mcp ticket link removed')
  return { id: linkId }
}

/**
 * 関連チケットを付ける。相手は同じボードのチケットだけ。親子は update_ticket の parentId で扱う
 */
export const linkRelatedTicketForMcp = async (
  auth: ResourceAuth,
  ticketIdOrDisplayId: string,
  relatedTicketIdOrDisplayId: string,
) => {
  const ticketId = await resolveTicketId(auth, ticketIdOrDisplayId)
  const result = await addTicketRelation(
    auth.user,
    { ticketId, target: relatedTicketIdOrDisplayId, kind: 'related' },
    { authorize: mcpUpdateAuthorize(auth) },
  )

  logger.info({ userId: auth.user.id, ...result }, 'mcp related ticket linked')
  return { ticketId, relatedTicketId: result.targetId }
}

/** 親子・関連を外す。relationId は get_ticket の parent / children / related から得る */
export const unlinkTicketRelationForMcp = async (auth: ResourceAuth, relationId: string) => {
  const result = await removeTicketRelation(auth.user, relationId, { authorize: mcpUpdateAuthorize(auth) })

  logger.info({ userId: auth.user.id, ...result }, 'mcp ticket relation removed')
  return { id: relationId }
}

/**
 * 受け入れ条件ごとの充足と根拠を自己申告として記録する(人の経路の MCP クライアント向け)。
 * `update_ticket` と同じ制限を掛ける。他のチケットの項目が混ざっていたら何も記録しない
 */
export const reportTicketCriteriaForMcp = async (
  auth: ResourceAuth,
  ticketIdOrDisplayId: string,
  reports: AgentCriterionReport[],
) => {
  const ticketId = await resolveTicketId(auth, ticketIdOrDisplayId)
  await prisma.$transaction(async (tx) => {
    mcpUpdateAuthorize(auth)(await assertTicketAccess(auth.user, ticketId, 'edit', tx))
    await assertAgentCriteria(tx, ticketId, reports)
    await writeAgentCriteria(tx, reports)
  })

  logger.info({ userId: auth.user.id, ticketId, count: reports.length }, 'mcp ticket criteria reported')
  const criteria = await listTicketCriteria(ticketId)
  return {
    acceptanceCriteria: criteria.map(({ id, text, agentMet, agentEvidence }) => ({
      id,
      text,
      agentMet,
      agentEvidence,
    })),
  }
}
