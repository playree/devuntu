/**
 * 画像の添付・取得のための MCP ツール(サーバー専用)
 *
 * 本文(チケット/コメント)へ画像を貼るには、まず画像を保存して `/api/upload/<キー>` を得てから、
 * その URL を Markdown 記法で `content` へ書く。ここではその「保存」と「読み取り」だけを担い、
 * 本文の更新は既存のチケット系ツールに任せる。
 *
 * 保存の経路は 2 つある。ファイルを直接 POST させる短命トークン方式が主で、base64 を引数で渡す
 * 方式はシェルを実行できないクライアント向けの退避手段。base64 はモデルが文字列として生成する
 * ことになりコンテキストを激しく消費するため、ツールの説明でも直接 POST へ誘導している。
 */

import { LocaleItem } from '@/locale'
import { t } from '@/locale/server'
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { assertBoardAccess, assertTicketAccess } from '../board/board-access'
import { errInvalidOperation, errValidation } from '../error'
import { logger } from '../logger'
import type { ResourceAuth } from '../oauth/oauth-resource'
import { assertRateLimit } from '../rate-limit'
import { ACCEPTED_IMAGE_TYPES, zImageFile } from '../schema/schema'
import { makeUrl } from '../server-utils'
import { saveContentImage } from '../storage/attachment'
import { findViewableAttachment } from '../storage/attachment-access'
import { attachmentTargetFields, type AttachmentTarget } from '../storage/attachment-owner'
import { resizeWebp, WEBP_MIME } from '../storage/image'
import { getObject } from '../storage/storage'
import { isValidUploadKey, toUploadKey, UPLOAD_URL_PREFIX } from '../storage/upload'
import { signUploadToken, UPLOAD_TOKEN_TTL_SECONDS } from '../storage/upload-token'
import { resolveWikiPageRef } from '../wiki/wiki-page-ref'
import { jsonResult, TOOL_ANNOTATIONS } from './mcp'
import { resolveBoardId } from './mcp-board'
import { zMcpBoardRef } from './mcp-schema'
import { resolveTicketId } from './mcp-ticket'
import { zWikiPageRef } from './mcp-wiki'

/**
 * base64 で受け取れる文字列長の上限。
 *
 * デコード後は `zImageFile` の 5MB がさらに効くが、ここはモデルが生成する文字列量そのものの
 * 歯止めなので、はるかに手前で切ってデコード前に弾く。
 */
const MAX_BASE64_LENGTH = 512 * 1024

/** 読み取りで返す画像の長辺。Claude 側で 1568px を超える画像は縮小されるのでそれ以上は無駄になる */
const DEFAULT_READ_SIZE = 1024
const MIN_READ_SIZE = 256
const MAX_READ_SIZE = 1568

/** 縮小してもなお大きい場合の再縮小のしきい値と長辺(多フレームの webp が該当しうる) */
const READ_FALLBACK_THRESHOLD = 1_500_000
const READ_FALLBACK_SIZE = 512

const UPLOAD_TOKEN_RATE_LIMIT = { limit: 20, windowMs: 10 * 60 * 1000 }
/** sharp の変換で CPU を使うため、読み取りは書き込みより短い窓で絞る */
const READ_RATE_LIMIT = { limit: 30, windowMs: 60 * 1000 }
/** 画面(MCP Apps)は見えた画像を自動で読む。AI の `get_image` を断らせないよう、枠を分ける */
const VIEW_READ_RATE_LIMIT = { limit: 60, windowMs: 60 * 1000 }

/** 添付先の指定。新規作成前は ticketId が無いので boardId も受ける。Wiki ページは ref で受ける */
export const targetSchema = {
  ticketId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Display ID (e.g. ABC-42) or ticket ID of the ticket to attach to. Specify exactly one of ticketId, boardId or wikiPage',
    ),
  boardId: zMcpBoardRef
    .optional()
    .describe('Board ID or board key (e.g. ABC) to attach to. For tickets not created yet'),
  wikiPage: zWikiPageRef
    .optional()
    .describe('ref KEY/number (e.g. DOCS/12) of the Wiki page to attach to. To create a page, create it first'),
}

export type UploadTargetInput = { ticketId?: string; boardId?: string; wikiPage?: string }

/**
 * 添付先(ボード / Wiki スペース)を決める。
 *
 * 画像・ファイルは本文へ貼る前提なので、閲覧ではなく編集できることを要求する。
 * どこにも属さない添付(全ログインユーザーが読める)は MCP からは作らせない。
 */
const resolveUploadTarget = async (
  auth: ResourceAuth,
  { ticketId, boardId, wikiPage }: UploadTargetInput,
): Promise<AttachmentTarget> => {
  if ([ticketId, boardId, wikiPage].filter(Boolean).length !== 1) {
    throw errValidation('Specify exactly one of ticketId, boardId or wikiPage')
  }
  if (ticketId) {
    // 'edit' は canEdit(= メンバー かつ 未アーカイブ)なので、アーカイブ済みボードはここで弾かれる
    const access = await assertTicketAccess(auth.user, await resolveTicketId(auth, ticketId), 'edit')
    return { kind: 'board', boardId: access.boardId }
  }
  if (wikiPage) {
    // 'write' は editor 以上 かつ 未アーカイブ。添付はスペースに属する(ページ単位では持たない)
    const { access, page, ref } = await resolveWikiPageRef(auth.user, wikiPage, 'write', 'wikiPage')
    if (!page) {
      throw errValidation(`No page ${ref} exists`)
    }
    return { kind: 'wikiSpace', wikiSpaceId: access.spaceId }
  }
  const board = await assertBoardAccess(auth.user, await resolveBoardId(boardId as string), 'write')
  return { kind: 'board', boardId: board.boardId }
}

/** `data:image/png;base64,...` 形式で渡されることが多いので接頭辞を許容する */
const stripDataUrl = (data: string) => data.replace(/^data:[^;,]*;base64,/, '').trim()

/** 保存済みファイルの指定は key でも `/api/upload/<key>` URL でも受ける(絶対URLも可) */
export const parseUploadKey = (value: string): string => {
  const key = toUploadKey(value.trim())
  if (!isValidUploadKey(key)) {
    throw errInvalidOperation()
  }
  return key
}

const uploadImageForMcp = async (
  auth: ResourceAuth,
  input: UploadTargetInput & { filename: string; mimeType: string; data: string },
) => {
  const target = await resolveUploadTarget(auth, input)
  assertRateLimit(`upload-image:${auth.user.id}`, UPLOAD_TOKEN_RATE_LIMIT)

  const bytes = Buffer.from(stripDataUrl(input.data), 'base64')
  const file = new File([new Uint8Array(bytes)], input.filename, { type: input.mimeType })
  const parsed = zImageFile.safeParse(file)
  if (!parsed.success) {
    throw errValidation(t('en', (parsed.error.issues[0]?.message ?? '@invalid_image_type') as LocaleItem))
  }

  const { url } = await saveContentImage(parsed.data, { userId: auth.user.id, owner: target })
  logger.info({ userId: auth.user.id, ...attachmentTargetFields(target) }, 'mcp image uploaded')
  return { url, markdown: `![${input.filename}](${url})` }
}

/**
 * 添付先を決めて、`/api/upload` 用の短命トークンを発行する(画像・ファイル共通)。
 * トークンは種類を問わず、種類はアップロード時のクエリ(`?kind=file`)で決まる。
 * 戻り値の target は応答にそのまま載せる形(boardId か wikiSpaceId)
 */
export const issueUploadToken = async (auth: ResourceAuth, input: UploadTargetInput) => {
  const target = await resolveUploadTarget(auth, input)
  assertRateLimit(`upload-token:user:${auth.user.id}`, UPLOAD_TOKEN_RATE_LIMIT)

  const token = await signUploadToken({ userId: auth.user.id, target })
  logger.info({ userId: auth.user.id, ...attachmentTargetFields(target) }, 'mcp upload token issued')
  return { target: attachmentTargetFields(target), token }
}

const createImageUploadTokenForMcp = async (auth: ResourceAuth, input: UploadTargetInput) => {
  const { target, token } = await issueUploadToken(auth, input)
  const uploadUrl = makeUrl(UPLOAD_URL_PREFIX).toString()

  return {
    uploadUrl,
    token,
    expiresIn: UPLOAD_TOKEN_TTL_SECONDS,
    ...target,
    curl: `curl -sS -X POST ${uploadUrl} -H "Authorization: Bearer ${token}" -F "file=@<path to image file>"`,
    note:
      `Running the command above returns {"url":"${UPLOAD_URL_PREFIX}/<key>.webp"}. ` +
      'Write that url as `![description](url)` in the content to display it as an image. ' +
      'The token is single-use, and the target (board or Wiki space) is fixed when it is issued.',
  }
}

/** 回数の制限は呼び出し側で掛ける */
const readImageResult = async (auth: ResourceAuth, input: { image: string; maxSize?: number }) => {
  const key = parseUploadKey(input.image)

  // アクセス不可は未存在と区別せず、キーの当たり判定を返さない(配信APIと同じ扱い)
  const attachment = await findViewableAttachment(auth.user, key)
  if (!attachment) {
    throw errInvalidOperation()
  }
  // 添付ファイル(最大 ATTACHMENT_MAX_SIZE_MB)を丸ごと読んで sharp に渡さないよう、画像以外はここで返す
  if (!ACCEPTED_IMAGE_TYPES.includes(attachment.mimeType)) {
    throw errValidation('Not an image. Use get_file to read this attachment')
  }

  const object = await getObject(key)
  if (!object) {
    throw errInvalidOperation()
  }

  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer())
  const size = input.maxSize ?? DEFAULT_READ_SIZE
  let webp = await resizeWebp(bytes, size)
  if (webp.byteLength > READ_FALLBACK_THRESHOLD && size > READ_FALLBACK_SIZE) {
    webp = await resizeWebp(bytes, READ_FALLBACK_SIZE)
  }

  const meta = {
    key,
    originalName: attachment.originalName,
    storedSize: attachment.size,
    returnedSize: webp.byteLength,
  }
  return {
    content: [
      { type: 'image' as const, data: webp.toString('base64'), mimeType: WEBP_MIME },
      { type: 'text' as const, text: JSON.stringify(meta, null, 2) },
    ],
  }
}

const imageInput = z.string().min(1).describe(`A \`${UPLOAD_URL_PREFIX}/<key>.webp\` URL, or the key itself`)

/**
 * 画像ツールを登録する。接続の種類(人間 / AIエージェント)は問わない。
 */
export const registerImageTools = (server: McpServer, auth: ResourceAuth) => {
  server.registerTool(
    'create_image_upload_token',
    {
      title: 'Create image upload token',
      annotations: TOOL_ANNOTATIONS.additive,
      description:
        'Issues a single-use upload URL and token for embedding images in ticket content, comments or Wiki pages. ' +
        `POST the image file directly with the returned curl command to get \`${UPLOAD_URL_PREFIX}/<key>.webp\`, ` +
        'then embed that URL in the content with Markdown `![description](URL)` (raw <img> tags are stripped when displayed). ' +
        'Always use this when the file is available locally (upload_image consumes a large number of tokens). ' +
        `Expires in ${UPLOAD_TOKEN_TTL_SECONDS / 60} minutes and can be used only once`,
      inputSchema: z.strictObject(targetSchema),
    },
    async (input) => jsonResult(await createImageUploadTokenForMcp(auth, input)),
  )

  server.registerTool(
    'upload_image',
    {
      title: 'Upload image (base64)',
      annotations: TOOL_ANNOTATIONS.additive,
      description:
        'Uploads an image passed directly as base64 and returns a URL for embedding it in content. ' +
        'This is a fallback only for clients that cannot run a shell; base64 consumes a lot of context, ' +
        'so use create_image_upload_token when the file path is known. ' +
        `data is limited to ${Math.floor(MAX_BASE64_LENGTH / 1024)}KB (roughly an image of 100KB or less)`,
      inputSchema: z.strictObject({
        ...targetSchema,
        filename: z.string().min(1).max(255).describe('Original file name. Also used as the image alt text'),
        mimeType: z.enum(ACCEPTED_IMAGE_TYPES),
        data: z
          .string()
          .min(1)
          .max(MAX_BASE64_LENGTH)
          .describe('Base64 of the image. A `data:image/png;base64,` prefix is allowed'),
      }),
    },
    async (input) => jsonResult(await uploadImageForMcp(auth, input)),
  )

  server.registerTool(
    'get_image',
    {
      title: 'Get image',
      annotations: TOOL_ANNOTATIONS.readOnly,
      description:
        `Fetches an image embedded in ticket content, a comment or a Wiki page (a \`${UPLOAD_URL_PREFIX}/<key>\` URL, or the key) and returns it as an image. ` +
        'Use it when you need to actually see a screenshot or diagram in the content',
      inputSchema: z.strictObject({
        image: imageInput,
        maxSize: z
          .number()
          .int()
          .min(MIN_READ_SIZE)
          .max(MAX_READ_SIZE)
          .optional()
          .describe(`Long side of the returned image (px). Defaults to ${DEFAULT_READ_SIZE}`),
      }),
    },
    async (input) => {
      assertRateLimit(`get-image:${auth.user.id}`, READ_RATE_LIMIT)
      return readImageResult(auth, input)
    },
  )
}

/**
 * 画面(MCP Apps)が本文の画像を読むツールを登録する。画面を載せる接続でだけ呼ぶ。
 *
 * サーバーは呼び出し元が画面か AI かを見分けられないので、回数の枠を分けるためにツールを分けている。
 * 画面に対応しないクライアントでは AI の一覧にも出うるため、説明で `get_image` へ誘導する
 */
export const registerViewImageTool = (server: McpServer, auth: ResourceAuth) => {
  server.registerTool(
    'get_view_image',
    {
      title: 'Get image for Devuntu views',
      annotations: TOOL_ANNOTATIONS.readOnly,
      description:
        'Used only by the embedded Devuntu views (MCP Apps) to load images. To look at an image, use get_image',
      inputSchema: z.strictObject({ image: imageInput }),
    },
    async (input) => {
      assertRateLimit(`get-view-image:${auth.user.id}`, VIEW_READ_RATE_LIMIT)
      return readImageResult(auth, input)
    },
  )
}
