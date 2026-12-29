/**
 * MCP のボード参照(サーバー専用)
 *
 * チケットを作るには boardId / assigneeId / tagIds の3種のIDが要るが、MCP から引く口が無いと
 * 利用者が UUID を手で渡すしかない。`list_boards` でボードを特定し、`get_board` で担当者候補と
 * タグを引けるようにして、MCP だけで作成まで辿り着けるようにする。
 *
 * 権限判定は画面と同じ関数(assertBoardAccess / listAccessibleBoards)へそのまま委ねること。
 */

import { listApprovableAgents } from '@/lib/agent/agent-approver'
import { isHumanOrDelegated, resolveHumanActor } from '@/lib/agent/agent-proxy'
import { findBoardNoteIndex } from '@/lib/board-note/board-note'
import { countTicketsByBoard, listAccessibleBoards } from '@/lib/board/board'
import { assertBoardAccess } from '@/lib/board/board-access'
import { getBoardMemberUsers } from '@/lib/board/board-member'
import { listBoardTags } from '@/lib/board/tag'
import { errInvalidOperation } from '@/lib/error'
import { MERGE_COMPLETION_SELECT, mergeCompletionOf } from '@/lib/git/git'
import { isChannelNotifyEnabled } from '@/lib/notify/notify-board-setting'
import type { ResourceAuth } from '@/lib/oauth/oauth-resource'
import { prisma } from '@/lib/prisma'
import { makeUrl } from '@/lib/server-utils'
import { BOARD_KEY_PATTERN } from '@/lib/ticket/ticket-id'
import { listTicketTemplates } from '@/lib/ticket/ticket-template'
import { findBoardWikiSpaceIndex } from '@/lib/wiki/wiki-space'
import { mcpBoardName } from './mcp-board-name'

/**
 * ボードID でもボードキー(例: ABC)でも受け取れるようにする。`resolveTicketId` と同じ役割。
 *
 * キーは全ボード一意で、UUIDv7 は BOARD_KEY_PATTERN(大文字英数)に一致しないため取り違えない。
 * 認可はここでは見ない(呼び出し側の assertBoardAccess / buildTicketWhere が可視スコープで弾く)。
 *
 * `allowUnknownKey` は絞り込み条件としてキーを受ける経路向け。既定では未知キーをエラーにするが、
 * 「エラー = 存在しない / 0 件 = 存在するがアクセス外」という応答差でボードの存在を
 * 推測できてしまう経路では、未知キーも解決せずに返してアクセス外と同じ結果へ寄せる。
 */
export const resolveBoardId = async (boardIdOrKey: string, opts?: { allowUnknownKey?: boolean }): Promise<string> => {
  if (!BOARD_KEY_PATTERN.test(boardIdOrKey)) {
    return boardIdOrKey
  }
  const board = await prisma.board.findUnique({ where: { key: boardIdOrKey }, select: { id: true } })
  if (!board) {
    if (opts?.allowUnknownKey) {
      // 未解決のキーは可視ボードのどのIDとも一致しないため、呼び出し側で 0 件になる
      return boardIdOrKey
    }
    throw errInvalidOperation()
  }
  return board.id
}

export const boardUrl = (id: string) => makeUrl(`/boards/${id}`).toString()

export const listBoardsForMcp = async (auth: ResourceAuth, opts?: { includeArchived?: boolean }) => {
  const boards = await listAccessibleBoards(auth.user.id, { includeArchived: opts?.includeArchived })
  return boards.map((board) => ({
    id: board.id,
    key: board.key,
    name: mcpBoardName(board),
    description: board.description,
    kind: board.kind,
    archived: board.archived,
    role: board.role,
    via: board.via,
  }))
}

/** agentMode を付けられる担当エージェント。人は自分が承認者のもの、委任されたエージェントは代理ユーザーが承認者のもの */
const approvableAgentsFor = async (auth: ResourceAuth) => {
  const approver = await resolveHumanActor(auth, 'agentMode')
  return approver ? listApprovableAgents(approver.id) : []
}

export const getBoardForMcp = async (auth: ResourceAuth, boardIdOrKey: string) => {
  const id = await resolveBoardId(boardIdOrKey)
  const access = await assertBoardAccess(auth.user, id, 'view')

  const board = await prisma.board.findUnique({
    where: { id },
    select: {
      key: true,
      name: true,
      description: true,
      aiContext: true,
      gitSettings: { select: MERGE_COMPLETION_SELECT },
    },
  })
  if (!board) {
    throw errInvalidOperation()
  }

  const [members, tags, templates, counts, noteIndex, wikiIndex, announcementEnabled, approvable] = await Promise.all([
    getBoardMemberUsers(id),
    listBoardTags(id),
    listTicketTemplates(id),
    countTicketsByBoard([id]),
    findBoardNoteIndex(id),
    findBoardWikiSpaceIndex(auth.user, id),
    // アナウンスを投稿できないエージェントには返さない
    isHumanOrDelegated(auth, 'announcement') ? isChannelNotifyEnabled(id, 'announcement') : false,
    // エージェントモードを付けられるのは承認者(人)だけ。委任されたエージェントは代理ユーザーで引く
    approvableAgentsFor(auth),
  ])
  const showCanSetAgentMode = isHumanOrDelegated(auth, 'agentMode')
  const approvableIds = new Set(approvable.map((agent) => agent.id))

  const mergeCompletion = mergeCompletionOf(board.gitSettings)

  return {
    id,
    key: board.key,
    name: mcpBoardName({ name: board.name, kind: access.kind }),
    description: board.description ?? '',
    /** ボードの AI 向けコンテキスト。未設定なら項目ごと載せない */
    ...(board.aiContext ? { boardContext: board.aiContext } : {}),
    /** ボードノートの索引(boardKnowledge / boardMemory)。本文は get_board_notes で読む */
    ...noteIndex,
    /** ボードに割り当てられた Wiki スペースの索引(wikiSpaces)。ページは search_wiki / get_wiki_page で読む */
    ...wikiIndex,
    /** マージで自動完了する provider と、その前に見る受け入れ条件の判定。自動完了が無ければ項目ごと載せない */
    ...(mergeCompletion ? { mergeCompletion } : {}),
    /** アナウンス(type=announcement のコメント)が Slack チャンネルへ投稿されるか。されないなら項目ごと載せない */
    ...(announcementEnabled ? { announcementEnabled } : {}),
    kind: access.kind,
    archived: access.archived,
    role: access.role,
    /**
     * チケットの担当者(assigneeId)とメンション(@[アドレス])の宛先に指定できる面々。
     * エージェントには、その担当チケットへ agentMode を付けられるか(承認者か)を canSetAgentMode で添える
     */
    members: members.map(({ id, name, email, isAgent, role, via }) => ({
      id,
      name,
      email,
      isAgent,
      ...(isAgent && showCanSetAgentMode
        ? { canSetAgentMode: !auth.readOnly && approvableIds.has(id) && !access.archived }
        : {}),
      role,
      via,
    })),
    /** チケットの tagIds に指定できるタグ。他ボードのタグは付けられない */
    tags: tags.map(({ id, name, color }) => ({ id, name, color })),
    /** create_ticket の templateId に指定できる雛形。無いボードでは項目ごと載せない */
    ...(templates.length > 0
      ? {
          templates: templates.map(({ id, name, content, criteria, tagIds, priority }) => ({
            id,
            name,
            content,
            acceptanceCriteria: criteria,
            tagIds,
            priority,
          })),
        }
      : {}),
    ticketCounts: counts[id] ?? {},
  }
}
