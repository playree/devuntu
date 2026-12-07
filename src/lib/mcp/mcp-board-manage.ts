/**
 * MCP のボード作成・設定(サーバー専用)
 *
 * 壁打ちで固めた構想から、ボードの作成 → チケットの起票までを MCP だけで進められるようにする。
 * 作ったばかりのボードはタグが無く前提(boardContext)も未設定なので、作成時にまとめて設定できるようにし、
 * 作ったタグの ID を返してそのまま create_ticket に渡せるようにする。
 *
 * 権限判定は画面と同じ関数(createTeamBoard / patchBoardSettings)へ委ねる。
 * キーの変更・メンバー・アーカイブ・削除などは画面だけに残す(共有済みの表示IDやボードの公開範囲に関わるため)。
 *
 * エージェントは、管理者が委任したとき(`createBoard` / `manageBoard`)だけ使える。代理ユーザーの権限で判定し、
 * 作成したボードは代理ユーザーとエージェントの両方を owner にする(`agent-proxy.ts`)。
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { requireDelegate } from '../agent/agent-proxy'
import { createTeamBoard } from '../board/board'
import { assertBoardAccess } from '../board/board-access'
import { patchBoardSettings } from '../board/board-setting'
import { MAX_BOARD_KEY, PRIVATE_BOARD_KEY_PREFIX } from '../board/ticket-id'
import { boardVisibleWhere } from '../board/ticket-permission'
import { ClientError, errValidation } from '../error'
import { logger } from '../logger'
import type { ResourceAuth } from '../oauth/oauth-resource'
import { prisma } from '../prisma'
import { zName } from '../schema/schema'
import {
  type InitialBoardTags,
  zBoardAiContext,
  zBoardDescription,
  zInitialBoardTags,
  zMcpBoardKey,
} from '../schema/schema-board'
import { makeUrl } from '../server-utils'
import { jsonResult, TOOL_ANNOTATIONS } from './mcp'
import { resolveBoardId } from './mcp-board'

const boardUrl = (id: string) => makeUrl(`/boards/${id}`).toString()

export const BOARD_CONTEXT_APPROVAL_REQUIRED = 'BOARD_CONTEXT_APPROVAL_REQUIRED'
const errBoardContextApproval = () =>
  new ClientError(
    BOARD_CONTEXT_APPROVAL_REQUIRED,
    'Changing boardContext requires explicit user instruction or consent, because it is sent to every member and agent working on the board. ' +
      'Ask the user, then retry with userApproved=true',
  )

export type McpCreateBoardInput = {
  name: string
  key: string
  description?: string
  boardContext?: string
  tags?: InitialBoardTags
}

export const createBoardForMcp = async (auth: ResourceAuth, input: McpCreateBoardInput) => {
  // エージェントは代理ユーザーを作成者にし、自分も owner に加える(ボードを持つのは人で、作業するのはエージェント)
  const delegate = auth.kind === 'agent' ? await requireDelegate(auth, 'createBoard') : null
  const board = await createTeamBoard(
    delegate ?? auth.user,
    {
      name: input.name,
      key: input.key,
      description: input.description,
      aiContext: input.boardContext,
      tags: input.tags,
    },
    { coOwnerIds: delegate ? [auth.user.id] : [] },
  )

  logger.info({ userId: auth.user.id, onBehalfOf: delegate?.id, boardId: board.id }, 'mcp board created')
  return { ...board, url: boardUrl(board.id) }
}

export type McpUpdateBoardInput = {
  boardId: string
  name?: string
  description?: string
  boardContext?: string
  userApproved?: boolean
}

export const updateBoardForMcp = async (
  auth: ResourceAuth,
  { boardId: boardIdOrKey, name, description, boardContext, userApproved }: McpUpdateBoardInput,
) => {
  if (name === undefined && description === undefined && boardContext === undefined) {
    throw errValidation('Pass at least one of name / description / boardContext')
  }
  // 同意が無ければ、他の項目も書かずに弾く。エージェントは管理者の委任を同意とみなす
  if (auth.kind !== 'agent' && boardContext !== undefined && userApproved !== true) {
    throw errBoardContextApproval()
  }

  const id = await resolveBoardId(boardIdOrKey)
  // エージェントは自分が見られるボードだけを、代理ユーザーの権限(owner)で変える
  const delegate = auth.kind === 'agent' ? await requireDelegate(auth, 'manageBoard') : null
  if (delegate) {
    await assertBoardAccess(auth.user, id, 'view')
  }
  await patchBoardSettings(delegate ?? auth.user, id, { name, description, aiContext: boardContext })

  // 管理者の更新権限とメンバーの閲覧権限は別。応答用の取得にも get_board と同じ可視条件を掛ける
  const board = await prisma.board.findUnique({
    where: { id, AND: boardVisibleWhere(auth.user.id) },
    select: { key: true, name: true, description: true, aiContext: true },
  })

  logger.info({ userId: auth.user.id, onBehalfOf: delegate?.id, boardId: id }, 'mcp board updated')
  const result = { id, url: boardUrl(id) }
  if (!board) {
    return result
  }
  return {
    ...result,
    key: board.key,
    name: board.name,
    description: board.description ?? '',
    ...(board.aiContext ? { boardContext: board.aiContext } : {}),
  }
}

const BOARD_CONTEXT_DESCRIPTION =
  'Markdown premises shared by every ticket on the board (target repository, conventions, terms), up to 8000 characters. ' +
  'Sent to every member and agent as boardContext in get_ticket / get_board'

/**
 * ボードを作るツール。人の経路と、`createBoard` を委任されたエージェントに登録する
 */
export const registerCreateBoardTool = (server: McpServer, auth: ResourceAuth) => {
  const agent = auth.kind === 'agent'
  server.registerTool(
    'create_board',
    {
      title: 'Create board',
      annotations: TOOL_ANNOTATIONS.additive,
      description:
        (agent
          ? 'Creates a team board on behalf of your proxy user; the proxy user and you become its owners. Create one only when the ticket or instruction asks for it. '
          : 'Creates a team board, with you as its owner. Create one only when the user asks for it. ') +
        'You can set boardContext and initial tags at the same time; the response returns the board id / key and the tag ids, ' +
        'so you can pass them to create_ticket (boardId / tagIds) right away. ' +
        'Adding members and other settings are done on the board screen (url in the response)',
      inputSchema: z.strictObject({
        name: zName.describe('Board name (2-30 characters)'),
        key: zMcpBoardKey.describe(
          `Board key: the prefix of ticket display IDs (KEY-123). An uppercase letter followed by uppercase letters or digits, 2-${MAX_BOARD_KEY} characters. ` +
            `Keys starting with ${PRIVATE_BOARD_KEY_PREFIX} are reserved. ` +
            'A key used by another board, now or before, cannot be used. It cannot be changed via MCP later',
        ),
        description: zBoardDescription.describe('Short description of the board (up to 200 characters)'),
        boardContext: zBoardAiContext.optional().describe(BOARD_CONTEXT_DESCRIPTION),
        tags: zInitialBoardTags
          .optional()
          .describe('Tags to create on the board, in display order. Names must be unique. color defaults to gray'),
      }),
    },
    async (input) => jsonResult(await createBoardForMcp(auth, input)),
  )
}

/**
 * ボードの名前・説明・boardContext を変えるツール。人の経路と、`manageBoard` を委任されたエージェントに登録する
 */
export const registerUpdateBoardTool = (server: McpServer, auth: ResourceAuth) => {
  const agent = auth.kind === 'agent'
  const shape = {
    boardId: z.string().min(1).describe('Board ID or board key (e.g. ABC)'),
    name: zName.optional().describe('Board name (2-30 characters)'),
    description: zBoardDescription.describe(
      'Short description (up to 200 characters). Pass an empty string to clear it',
    ),
    boardContext: zBoardAiContext
      .optional()
      .describe(
        `${BOARD_CONTEXT_DESCRIPTION}. Replaces the whole value; pass an empty string to clear it` +
          (agent ? '' : '. Requires userApproved=true'),
      ),
  }
  server.registerTool(
    'update_board',
    {
      title: 'Update board',
      annotations: TOOL_ANNOTATIONS.destructiveIdempotent,
      description:
        (agent
          ? 'Updates the name, description, or boardContext of a board you are a member of, on behalf of your proxy user ' +
            '(allowed only when the proxy user is an owner of the board; the name and description of a private board cannot be changed). '
          : 'Updates the name, description, or boardContext of a board (owners and administrators only; ' +
            'the name and description of a private board cannot be changed). ') +
        'Only the fields you pass change. ' +
        'The response includes the updated board details if you are a board member, and always includes the board ID and URL. ' +
        (agent
          ? 'boardContext is sent to every member and agent on the board, so change it only when the ticket or instruction asks for it. '
          : 'Changing boardContext requires userApproved=true after explicit user instruction or consent. ') +
        'The board key, members, and other settings are changed on the board screen',
      inputSchema: agent
        ? z.strictObject(shape)
        : z.strictObject({
            ...shape,
            userApproved: z
              .boolean()
              .optional()
              .describe('Set true only when the user explicitly instructed or agreed to this change of boardContext'),
          }),
    },
    async (input) => jsonResult(await updateBoardForMcp(auth, input)),
  )
}
