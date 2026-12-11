/**
 * チケット / コメントの変更処理(サーバー専用)
 *
 * Web(Server Action)と MCP の両方がここを通る。経路ごとに持つのは入力の変換と
 * 経路固有の追加制限(`authorize`)だけにして、権限判定・メンション・添付・通知の扱いを揃える。
 */

import type { Prisma } from '@/generated/prisma/client'
import type {
  MergeCriteriaCheck,
  TicketChildAdvance,
  TicketCommentDecision,
  TicketCommentType,
  TicketPriority,
  TicketStatus,
} from '@/generated/prisma/enums'
import { discardAutoReviseTriggers } from '../agent/agent-auto-revise'
import type { ResolveWriteDelegate } from '../agent/agent-proxy'
import { writeAgentState } from '../agent/agent-state'
import { type Actor, assertBoardAccess, assertTicketAccess, type TicketAccess } from '../board/board-access'
import { assertBoardAssignee, getBoardMentionCandidates, getTicketMentionCandidates } from '../board/board-member'
import { extractMentionEmails, resolveMentionUserIds } from '../board/mention'
import { lockTicketBoardRow, lockTicketCommentRow, lockTicketRow } from '../board/row-lock'
import { assertTagIdsInBoard, syncTicketTags } from '../board/tag'
import { nextOrder } from '../board/tag-rule'
import { dateOnlyToUtc, nowDate, utcToDateOnly } from '../day'
import { ClientError, errInvalidOperation } from '../error'
import { unmetMergeCriteria } from '../git/git'
import {
  enqueueTicketCommented,
  enqueueTicketCompletedByMerge,
  enqueueTicketCreated,
  enqueueTicketMergeHeld,
  enqueueTicketMoved,
  enqueueTicketUpdated,
} from '../notify/notify-trigger'
import { prisma } from '../prisma'
import type { ChildProposal, CriterionItem } from '../schema/schema-ticket'
import { recordTicketEvents } from '../ticket-event/ticket-event'
import { hasMergeHeld, recordTicketActivities } from './ticket-activity'
import { agentModeActivity, criteriaActivity, diffTicketSnapshot, mergeHeldActivity } from './ticket-activity-rule'
import { syncTicketCriteria } from './ticket-criterion'
import { ticketDisplayId } from './ticket-id'
import { COMMENT_HAS_OTHERS_REPLIES } from './ticket-permission'
import { assignTicketParent, writeOwnChildOrder } from './ticket-relation'
import {
  assertReplyTarget,
  lockKanbanLane,
  moveTicketToLane,
  nextTicketNumber,
  reassignContentAttachments,
} from './ticket-write'

/** 経路固有の追加制限。`assertTicketAccess` を通った直後に同じトランザクション内で呼ぶ。NG なら `ClientError` を throw する */
export type TicketAuthorize = (access: TicketAccess) => void

export type CreateTicketInput = {
  boardId: string
  title: string
  content?: string
  status: TicketStatus
  priority: TicketPriority
  dueDate?: string | null
  assigneeId?: string | null
  tagIds: string[]
  /** 受け入れ条件の文言。作成時は新規の項目だけなので id は持たない */
  criteria?: string[]
  /** 親チケット(チケットID / 表示ID / 番号)。同じボードのチケットだけ */
  parentId?: string | null
  /** 親の下での順番。未指定なら兄弟の末尾 */
  childOrder?: number
}

/**
 * チケット作成。
 * 担当者・タグがそのボードに属することは DB 制約では防げないのでここで検証する。
 */
export const createTicket = async (actor: Actor, input: CreateTicketInput) =>
  prisma.$transaction(async (tx) => insertTicket(tx, actor, input))

/**
 * チケット作成の本体。ボードの 'write' の判定も含むので、他の書き込み(承認による子チケットの起票など)と
 * 同じトランザクションで作りたい場合はこちらを呼ぶ
 */
export const insertTicket = async (tx: Prisma.TransactionClient, actor: Actor, input: CreateTicketInput) => {
  const { boardId, status, assigneeId, tagIds, dueDate, criteria, parentId, childOrder, ...rest } = input

  await assertBoardAccess(actor, boardId, 'write', tx)
  await assertBoardAssignee(tx, boardId, assigneeId)
  const ids = await assertTagIdsInBoard(tx, boardId, tagIds)

  // 採番はボード行をロックする。レーンの読み取りより先に取ることで、同一ボードへの同時作成は
  // 先行トランザクションのコミット後にレーンを読み直すことになり、order の重複も防げる
  const number = await nextTicketNumber(tx, boardId)
  // 対象レーンの末尾へ追加する。必要なのは最大値だけなので全行は読まない
  const lane = await tx.ticket.aggregate({ where: { boardId, status }, _max: { order: true } })

  const candidates = await getBoardMentionCandidates(boardId, tx)
  const mentionedUserIds = resolveMentionUserIds(extractMentionEmails(rest.content ?? ''), candidates)

  const created = await tx.ticket.create({
    data: {
      ...rest,
      number,
      status,
      boardId,
      dueDate: dateOnlyToUtc(dueDate),
      // 最初から完了で作ることもできるので、その場合はここで完了日時を入れる
      completedAt: status === 'done' ? nowDate() : null,
      createdById: actor.id,
      assigneeId: assigneeId ?? null,
      mentionedUserIds,
      tags: { create: ids.map((tagId) => ({ tagId })) },
      criteria: { create: (criteria ?? []).map((text, order) => ({ text, order })) },
      order: nextOrder(lane._max.order === null ? [] : [lane._max.order]),
    },
    select: { id: true, title: true, number: true, board: { select: { key: true } } },
  })

  // 本文の画像はボードを選び直す前にアップロードされている場合があるので、作成先へ付け替える。
  // 作成直後に呼ぶので、いま作ったチケット自身は「使用中」から除く
  await reassignContentAttachments(tx, rest.content, boardId, actor, created.id)
  if (parentId) {
    await assignTicketParent(tx, { id: created.id, boardId }, parentId, childOrder)
  } else if (childOrder !== undefined) {
    // 親が無いのに順番だけを渡されても置き場が無いので、黙って捨てずに弾く
    throw errInvalidOperation()
  }

  await recordTicketActivities(tx, created.id, { actorId: actor.id }, [
    { field: 'created', before: null, after: created.title },
  ])
  await recordTicketEvents(tx, [{ kind: 'created', ticketId: created.id, boardId, actorId: actor.id, after: status }])

  const ticket = {
    id: created.id,
    title: created.title,
    displayId: ticketDisplayId({ key: created.board.key, number: created.number }),
  }

  // 作成と同じトランザクションで投入する(コミット後に落ちると通知だけが消える)
  await enqueueTicketCreated(
    {
      actorId: actor.id,
      ticket: { id: ticket.id, boardId, displayId: ticket.displayId, title: ticket.title },
      assigneeId: assigneeId ?? null,
      status,
      mentionedUserIds,
    },
    tx,
  )

  return ticket
}

/** 変更履歴に残す担当者名。担当を外したときは null */
const findUserName = async (tx: Prisma.TransactionClient, userId: string | null): Promise<string | null> =>
  userId ? ((await tx.user.findUnique({ where: { id: userId }, select: { name: true } }))?.name ?? null) : null

/** 変更履歴に残すタグ名(タグの表示順) */
const findTagNames = async (tx: Prisma.TransactionClient, tagIds: string[]): Promise<string[]> =>
  tagIds.length > 0
    ? (await tx.tag.findMany({ where: { id: { in: tagIds } }, select: { name: true }, orderBy: { order: 'asc' } })).map(
        ({ name }) => name,
      )
    : []

/** undefined = 変更しない / null = クリア */
export type UpdateTicketInput = {
  title?: string
  content?: string
  priority?: TicketPriority
  dueDate?: string | null
  assigneeId?: string | null
  tagIds?: string[]
  /** 指定するとレーンの末尾へ移す。Web の詳細画面は changeTicketStatus を別に呼ぶので渡さない */
  status?: TicketStatus
  /** 受け入れ条件の全件置き換え(syncTicketCriteria) */
  criteria?: CriterionItem[]
  /** 親チケット(チケットID / 表示ID / 番号)。同じボードのチケットだけ */
  parentId?: string | null
  /** 親の下での順番。parentId と一緒に渡さない場合は今の親の下での順番を変える */
  childOrder?: number
  /** 子が次の順番へ進む条件(親として持つ) */
  childAdvance?: TicketChildAdvance
}

/**
 * チケットの部分更新。
 * agentMode は承認者だけが設定できるので受け取らない。担当が変わったときに消すだけ。
 */
export const updateTicket = async (
  actor: Actor,
  id: string,
  input: UpdateTicketInput,
  opts?: { authorize?: TicketAuthorize },
) => {
  const { assigneeId, tagIds, dueDate, status, criteria, parentId, childOrder, ...rest } = input

  return prisma.$transaction(async (tx) => {
    // 同じレーンへの並べ替えを直列にする。チケット行より先に取る(lockKanbanLane を参照)
    if (status !== undefined) {
      await lockKanbanLane(tx, id, status)
    }
    await lockTicketRow(tx, id)
    const access = await assertTicketAccess(actor, id, 'edit', tx)
    opts?.authorize?.(access)
    // 通知の判断に使う変更前の状態。認可の問い合わせで既に読めているので追加の SELECT は要らない
    const before = { assigneeId: access.assigneeId, status: access.status }

    if (assigneeId !== undefined) {
      await assertBoardAssignee(tx, access.boardId, assigneeId)
    }
    const ids = tagIds !== undefined ? await assertTagIdsInBoard(tx, access.boardId, tagIds) : undefined
    const nextAssigneeId = assigneeId !== undefined ? (assigneeId ?? null) : before.assigneeId

    // 変更履歴とメンションの差分に使う変更前の値
    const current = await tx.ticket.findUniqueOrThrow({
      where: { id },
      select: {
        title: true,
        content: true,
        priority: true,
        dueDate: true,
        mentionedUserIds: true,
        agentMode: true,
        assignee: { select: { name: true } },
        tags: { select: { tag: { select: { name: true } } }, orderBy: { tag: { order: 'asc' } } },
      },
    })

    // 本文を書き換えるときだけメンションを解き直す
    let mentionedUserIds: string[] | undefined
    let addedMentionUserIds: string[] = []
    if (rest.content !== undefined) {
      const candidates = await getTicketMentionCandidates(access, tx)
      mentionedUserIds = resolveMentionUserIds(extractMentionEmails(rest.content), candidates)
      // 本文を編集し直すたびに同じ相手へ通知しないよう、増えた分だけを通知対象にする
      addedMentionUserIds = mentionedUserIds.filter((userId) => !current.mentionedUserIds.includes(userId))
      await reassignContentAttachments(tx, rest.content, access.boardId, actor, id)
    }

    const updated = await tx.ticket.update({
      where: { id },
      data: {
        ...rest,
        ...(dueDate !== undefined && { dueDate: dateOnlyToUtc(dueDate) }),
        ...(assigneeId !== undefined && { assigneeId: nextAssigneeId }),
        /**
         * 承認は「そのエージェントに任せる」判断なので、担当が変わったら付け替え先が何であっても消す。
         * 残すとランナーが別のエージェントで、前の承認のまま自動実行してしまう
         */
        ...(nextAssigneeId !== before.assigneeId && { agentMode: null, agentAutoReviseCount: 0 }),
        mentionedUserIds,
      },
      select: { id: true, title: true, number: true, status: true, board: { select: { key: true } } },
    })
    if (nextAssigneeId !== before.assigneeId) {
      await writeAgentState(tx, { ticketIds: [id] }, null, { at: nowDate(), actorId: actor.id })
      await discardAutoReviseTriggers(tx, id)
      await recordTicketEvents(tx, [
        {
          kind: 'assignee_changed',
          ticketId: id,
          boardId: access.boardId,
          actorId: actor.id,
          before: before.assigneeId,
          after: nextAssigneeId,
        },
      ])
    }
    if (ids) {
      await syncTicketTags(tx, id, ids)
    }
    const criteriaDiff = criteria ? criteriaActivity(await syncTicketCriteria(tx, id, criteria)) : null
    await recordTicketActivities(tx, id, { actorId: actor.id }, [
      ...diffTicketSnapshot(
        {
          title: current.title,
          content: current.content,
          priority: current.priority,
          dueDate: utcToDateOnly(current.dueDate),
          assignee: { id: before.assigneeId, name: current.assignee?.name ?? null },
          tagNames: current.tags.map(({ tag }) => tag.name),
        },
        {
          title: rest.title,
          content: rest.content,
          priority: rest.priority,
          dueDate: dueDate !== undefined ? utcToDateOnly(dateOnlyToUtc(dueDate)) : undefined,
          assignee:
            nextAssigneeId !== before.assigneeId
              ? { id: nextAssigneeId, name: await findUserName(tx, nextAssigneeId) }
              : undefined,
          tagNames: ids ? await findTagNames(tx, ids) : undefined,
        },
      ),
      ...(criteriaDiff ? [criteriaDiff] : []),
      // 担当の付け替えで消えたエージェントモードも、変更の事実として残す
      ...(nextAssigneeId !== before.assigneeId && current.agentMode !== null
        ? [agentModeActivity(current.agentMode, null)]
        : []),
    ])
    if (parentId !== undefined) {
      await assignTicketParent(tx, { id, boardId: access.boardId }, parentId, childOrder)
    } else if (childOrder !== undefined) {
      await writeOwnChildOrder(tx, id, childOrder)
    }

    const moved =
      status !== undefined && status !== access.status
        ? await moveTicketToLane(tx, { access, status, by: { actorId: actor.id } })
        : null
    const displayId = ticketDisplayId({ key: updated.board.key, number: updated.number })
    const ticket = { id: updated.id, title: updated.title, displayId, status: moved?.status ?? updated.status }

    // 更新と同じトランザクションで投入する(コミット後に落ちると通知だけが消える)
    await enqueueTicketUpdated(
      {
        actorId: actor.id,
        ticket: { id, boardId: access.boardId, displayId, title: ticket.title },
        before,
        after: { assigneeId: nextAssigneeId, status: ticket.status },
        addedMentionUserIds,
      },
      tx,
    )

    return ticket
  })
}

/** チケット削除。TicketComment は onDelete: Cascade で自動削除される */
export const deleteTicket = async (actor: Actor, id: string, opts?: { authorize?: TicketAuthorize }) => {
  await prisma.$transaction(async (tx) => {
    const access = await assertTicketAccess(actor, id, 'delete', tx)
    opts?.authorize?.(access)
    await tx.ticket.delete({ where: { id } })
  })
  return { id }
}

/**
 * ステータス / レーン位置の変更(詳細画面のステータス変更・かんばんの DnD / カード内メニュー)。
 * `index` を省略すると移動先レーンの末尾へ入る。
 */
export const changeTicketStatus = async (actor: Actor, id: string, status: TicketStatus, index?: number) =>
  prisma.$transaction(async (tx) => {
    // 同じレーンへの並べ替えを直列にする。チケット行より先に取る(lockKanbanLane を参照)
    await lockKanbanLane(tx, id, status)
    await lockTicketRow(tx, id)
    const access = await assertTicketAccess(actor, id, 'edit', tx)
    const lane = await moveTicketToLane(tx, { access, status, index, by: { actorId: actor.id } })

    // 移動と同じトランザクションで投入する(コミット後に落ちると通知だけが消える)
    await enqueueTicketMoved({ actorId: actor.id, ticketId: id, before: access.status, after: lane.status }, tx)
    return lane
  })

/**
 * PR / MR のマージによる自動完了(Git 連携)。操作した人はいないのでシステムの操作として扱い、権限の判定は挟まない。
 * 対象を絞るのは呼び出し元(Webhook)の責務で、ここではアーカイブ済みのボードと完了済みのチケットだけを除く。
 *
 * 受け入れ条件の判定(criteriaCheck)で未達が残れば完了にせず、保留の履歴と通知を残す。
 * 保留済み({@link hasMergeHeld})なら何も残さない。保留後の完了は人の操作に任せる。
 * 完了へ動かしたら true。
 */
export const completeTicketByMerge = async (
  ticketId: string,
  pullRequest: string,
  criteriaCheck: MergeCriteriaCheck,
): Promise<boolean> =>
  prisma.$transaction(async (tx) => {
    // 同じレーンへの並べ替えを直列にする。チケット行より先に取る(lockKanbanLane を参照)
    await lockKanbanLane(tx, ticketId, 'done')
    await lockTicketRow(tx, ticketId)
    const ticket = await tx.ticket.findUnique({
      where: { id: ticketId },
      select: {
        id: true,
        boardId: true,
        status: true,
        board: { select: { archived: true } },
        criteria: { select: { text: true, checkedAt: true, agentMet: true }, orderBy: { order: 'asc' } },
      },
    })
    if (!ticket || ticket.board.archived || ticket.status === 'done') {
      return false
    }

    const unmet = unmetMergeCriteria(ticket.criteria, criteriaCheck)
    if (unmet.length > 0) {
      if (!(await hasMergeHeld(tx, ticketId, pullRequest))) {
        await recordTicketActivities(tx, ticketId, { actorId: null, source: 'merge' }, [
          mergeHeldActivity(pullRequest, unmet),
        ])
        await enqueueTicketMergeHeld({ ticketId, pullRequest, unmetCount: unmet.length }, tx)
      }
      return false
    }

    await moveTicketToLane(tx, {
      access: { ticketId: ticket.id, boardId: ticket.boardId, status: ticket.status },
      status: 'done',
      by: { actorId: null, source: 'merge' },
    })
    await enqueueTicketCompletedByMerge({ ticketId, pullRequest }, tx)
    return true
  })

export type AddCommentInput = {
  ticketId: string
  content: string
  type?: TicketCommentType | null
  parentId?: string | null
}

/**
 * コメントの書き込み本体(メンション・添付・通知を含む)。
 * 権限判定(`assertTicketAccess` の 'edit')を済ませた後に同じトランザクション内で呼ぶ。
 * `decision` は承認/差し戻しの返信だけが付ける(`agent-decision.ts`)。
 * `proposal` は子チケットの起票案で、エージェントの plan だけが付ける(`agent-proposal.ts`)。
 * `announced` はアナウンスを Slack チャンネルへ流す投入をしたか(アナウンス以外は false)。
 */
export const insertComment = async (
  tx: Prisma.TransactionClient,
  actor: Actor,
  access: TicketAccess,
  input: AddCommentInput & { decision?: TicketCommentDecision; proposal?: ChildProposal },
) => {
  const { ticketId, content, type, parentId, decision, proposal } = input
  if (parentId) {
    await assertReplyTarget(tx, ticketId, parentId)
  }

  const candidates = await getTicketMentionCandidates(access, tx)
  const mentionedUserIds = resolveMentionUserIds(extractMentionEmails(content), candidates)
  await reassignContentAttachments(tx, content, access.boardId, actor, ticketId)

  const comment = await tx.ticketComment.create({
    data: { ticketId, authorId: actor.id, content, type, parentId, decision, proposal, mentionedUserIds },
    select: { id: true },
  })

  // 検索(更新日時順)の観点でチケット側の updatedAt も更新する
  // 通知の見出しに使う表示ID / 件名はこの update の戻りから取る(追加の SELECT を増やさない)
  const ticket = await tx.ticket.update({
    where: { id: ticketId },
    data: { updatedAt: nowDate() },
    select: { number: true, title: true, board: { select: { key: true } } },
  })

  await recordTicketEvents(tx, [
    {
      kind: 'commented',
      ticketId,
      boardId: access.boardId,
      actorId: actor.id,
      after: type ?? null,
      commentId: comment.id,
    },
  ])

  // 投稿と同じトランザクションで投入する(コミット後に落ちると通知だけが消える)
  const announced = await enqueueTicketCommented(
    {
      actorId: actor.id,
      ticket: {
        id: ticketId,
        boardId: access.boardId,
        displayId: ticketDisplayId({ key: ticket.board.key, number: ticket.number }),
        title: ticket.title,
      },
      comment: { id: comment.id, content, type },
      addedMentionUserIds: mentionedUserIds,
    },
    tx,
  )

  return { id: comment.id, mentionedUserIds, announced }
}

/** コメント投稿(メンションの解決を含む) */
export const addComment = async (
  actor: Actor,
  input: AddCommentInput,
  opts?: { resolveDelegate?: ResolveWriteDelegate },
) =>
  prisma.$transaction(async (tx) => {
    if (opts?.resolveDelegate) {
      await lockTicketBoardRow(tx, input.ticketId)
    }
    const access = await assertTicketAccess(actor, input.ticketId, 'edit', tx)
    const delegate = await opts?.resolveDelegate?.(tx)
    const comment = await insertComment(tx, actor, access, input)
    return { ...comment, ...(delegate ? { onBehalfOf: delegate.id } : {}) }
  })

/** コメント更新(投稿者本人のみ) */
export const updateComment = async (actor: Actor, id: string, content: string) =>
  prisma.$transaction(async (tx) => {
    const target = await tx.ticketComment.findUnique({
      where: { id },
      select: {
        ticketId: true,
        authorId: true,
        mentionedUserIds: true,
        // 通知の見出しに使う表示ID / 件名。この SELECT で併せて取り、追加の問い合わせを増やさない
        ticket: { select: { number: true, title: true, board: { select: { key: true } } } },
      },
    })
    if (!target || target.authorId !== actor.id) {
      throw errInvalidOperation()
    }

    const access = await assertTicketAccess(actor, target.ticketId, 'edit', tx)
    const candidates = await getTicketMentionCandidates(access, tx)
    const mentionedUserIds = resolveMentionUserIds(extractMentionEmails(content), candidates)
    await reassignContentAttachments(tx, content, access.boardId, actor, target.ticketId)

    await tx.ticketComment.update({ where: { id }, data: { content, mentionedUserIds } })
    // 検索(更新日時順)の観点でチケット側の updatedAt も更新する
    await tx.ticket.update({ where: { id: target.ticketId }, data: { updatedAt: nowDate() } })

    // 更新と同じトランザクションで投入する(コミット後に落ちると通知だけが消える)
    await enqueueTicketCommented(
      {
        actorId: actor.id,
        ticket: {
          id: target.ticketId,
          boardId: access.boardId,
          displayId: ticketDisplayId({ key: target.ticket.board.key, number: target.ticket.number }),
          title: target.ticket.title,
        },
        comment: { id, content },
        // コメントを編集し直すたびに同じ相手へ通知しないよう、増えた分だけを通知対象にする
        addedMentionUserIds: mentionedUserIds.filter((userId) => !target.mentionedUserIds.includes(userId)),
      },
      tx,
    )

    return { id, mentionedUserIds }
  })

/** MCP のエージェントが理由を読めるよう、メッセージに制限の内容を書く */
const errCommentHasOthersReplies = () =>
  new ClientError(
    COMMENT_HAS_OTHERS_REPLIES,
    'Cannot delete a comment that has replies from others, because the replies would be deleted with it (users who can delete the ticket are allowed)',
  )

/**
 * コメント削除(投稿者本人、またはチケットを削除できる権限を持つ人)。
 * 返信は親と一緒に消えるため、チケットを削除できない人は他人の返信が付いたコメントを削除できない(`canDeleteComment`)
 */
export const deleteComment = async (actor: Actor, id: string) => {
  await prisma.$transaction(async (tx) => {
    const target = await tx.ticketComment.findUnique({ where: { id }, select: { ticketId: true, authorId: true } })
    if (!target) {
      throw errInvalidOperation()
    }

    const access = await assertTicketAccess(actor, target.ticketId, 'edit', tx)
    if (target.authorId !== actor.id && !access.canDelete) {
      throw errInvalidOperation()
    }

    if (!access.canDelete) {
      // 数えてから削除するまでの間に返信が付くと、それも一緒に消えるため先にロックする
      await lockTicketCommentRow(tx, id)
      const othersReplies = await tx.ticketComment.count({
        // 退会者の返信(authorId = null)も他人の返信として残す。`not` だけでは NULL が外れる
        where: { parentId: id, OR: [{ authorId: null }, { authorId: { not: actor.id } }] },
      })
      if (othersReplies > 0) {
        throw errCommentHasOthersReplies()
      }
    }

    await tx.ticketComment.delete({ where: { id } })
  })
  return { id }
}
