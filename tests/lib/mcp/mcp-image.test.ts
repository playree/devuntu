/**
 * 画像ツールの単体テスト
 *
 * HTTP/OAuth を経由せず SDK の InMemoryTransport で入出力だけを見る。
 * ストレージとDBはモックし、添付先ボードの決め方・入力の正規化・認可の落とし方を検証する。
 */

import { assertBoardAccess, assertTicketAccess } from '@/lib/board/board-access'
import { errInvalidOperation } from '@/lib/error'
import { registerImageTools, registerViewImageTool } from '@/lib/mcp/mcp-image'
import { resolveTicketId } from '@/lib/mcp/mcp-ticket'
import { saveContentImage } from '@/lib/storage/attachment'
import { findViewableAttachment } from '@/lib/storage/attachment-access'
import { resizeWebp } from '@/lib/storage/image'
import { getObject } from '@/lib/storage/storage'
import { resolveWikiPageRef } from '@/lib/wiki/wiki-page-ref'
import { McpServer } from '@modelcontextprotocol/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { connectMcpServer, jsonOf } from '../../helpers/mcp-client'
import { oauthAuth } from '../../helpers/resource-auth'

vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({}, { stubOthers: true }))

vi.mock('@/lib/board/board-access', () => ({
  assertBoardAccess: vi.fn(),
  assertTicketAccess: vi.fn(),
}))

vi.mock('@/lib/mcp/mcp-ticket', () => ({ resolveTicketId: vi.fn() }))
vi.mock('@/lib/wiki/wiki-page-ref', () => ({ resolveWikiPageRef: vi.fn() }))
vi.mock('@/lib/storage/attachment', () => ({ saveContentImage: vi.fn() }))
vi.mock('@/lib/storage/attachment-access', () => ({ findViewableAttachment: vi.fn() }))
vi.mock('@/lib/storage/storage', () => ({ getObject: vi.fn() }))
vi.mock('@/lib/storage/image', () => ({ resizeWebp: vi.fn(), WEBP_MIME: 'image/webp' }))

const BOARD_ID = '019eef64-6cc1-78f1-8f50-1ef869860002'
const TICKET_BOARD_ID = '019eef64-6cc1-78f1-8f50-1ef869860003'
const SPACE_ID = '019eef64-6cc1-78f1-8f50-1ef869860004'
const KEY = '019eef64-6cc1-78f1-8f50-1ef86986289a.webp'

const auth = oauthAuth()

const connectClient = () => {
  const server = new McpServer({ name: 'devuntu', version: '1.0.0' })
  registerImageTools(server, auth)
  return connectMcpServer(server)
}

/** 画面(MCP Apps)を載せる接続。回数の枠はテストの間で共有されるので、使い切るテストは利用者を分ける */
const connectViewClient = (userId = auth.user.id) => {
  const server = new McpServer({ name: 'devuntu', version: '1.0.0' })
  const viewAuth = oauthAuth({ user: { id: userId } })
  registerImageTools(server, viewAuth)
  registerViewImageTool(server, viewAuth)
  return connectMcpServer(server)
}

/** 配信してよい添付を引く(可否の判定は attachment-access のテストで確かめる) */
const findAttachment = vi.mocked(findViewableAttachment)

const pngBase64 = Buffer.from('dummy-png-bytes').toString('base64')

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(assertBoardAccess).mockResolvedValue({ boardId: BOARD_ID, archived: false } as never)
  vi.mocked(assertTicketAccess).mockResolvedValue({ boardId: TICKET_BOARD_ID } as never)
  vi.mocked(resolveTicketId).mockResolvedValue('ticket-1')
  vi.mocked(saveContentImage).mockResolvedValue({ url: `/api/upload/${KEY}`, key: KEY, size: 100 })
  vi.mocked(resizeWebp).mockResolvedValue(Buffer.from('resized'))
  findAttachment.mockResolvedValue({
    boardId: BOARD_ID,
    originalName: 'shot.png',
    size: 100,
    mimeType: 'image/webp',
  } as never)
  // ストリームは一度しか読めないので呼び出しごとに作り直す
  vi.mocked(getObject).mockImplementation(async () => ({
    body: new Blob([new Uint8Array([1, 2, 3])]).stream(),
    contentLength: 3,
  }))
})

describe('registerImageTools', () => {
  it('画像の3ツールが tools/list に現れる', async () => {
    const { tools } = await (await connectClient()).listTools()

    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['create_image_upload_token', 'upload_image', 'get_image']),
    )
  })
})

describe('create_image_upload_token', () => {
  it('boardId 指定でアップロードURLとトークンを返す', async () => {
    const result = await (
      await connectClient()
    ).callTool({ name: 'create_image_upload_token', arguments: { boardId: BOARD_ID } })

    expect(assertBoardAccess).toHaveBeenCalledWith(auth.user, BOARD_ID, 'write')
    const json = jsonOf(result)
    expect(json.uploadUrl).toBe('http://localhost:3000/api/upload')
    expect(json.boardId).toBe(BOARD_ID)
    expect(json.token).toEqual(expect.any(String))
    expect(json.curl).toContain(`Bearer ${json.token}`)
  })

  it('ticketId 指定ではチケットの編集権限を通してボードを決める', async () => {
    const result = await (
      await connectClient()
    ).callTool({ name: 'create_image_upload_token', arguments: { ticketId: 'ABC-42' } })

    expect(resolveTicketId).toHaveBeenCalledWith(auth, 'ABC-42')
    expect(assertTicketAccess).toHaveBeenCalledWith(auth.user, 'ticket-1', 'edit')
    expect(jsonOf(result).boardId).toBe(TICKET_BOARD_ID)
  })

  it('書き込めないボード(アーカイブ済みなど)への添付を拒否する', async () => {
    // アーカイブ済みの判定は assertBoardAccess の 'write' が受け持つ
    vi.mocked(assertBoardAccess).mockRejectedValue(errInvalidOperation())

    const result = await (
      await connectClient()
    ).callTool({ name: 'create_image_upload_token', arguments: { boardId: BOARD_ID } })

    expect(result.isError).toBe(true)
  })

  it('wikiPage 指定ではスペースの書き込み権限を通し、添付先を Wiki スペースにする', async () => {
    vi.mocked(resolveWikiPageRef).mockResolvedValue({
      access: { spaceId: SPACE_ID },
      ref: 'DOCS/12',
      page: { id: 'p1' },
    } as never)

    const result = await (
      await connectClient()
    ).callTool({ name: 'create_image_upload_token', arguments: { wikiPage: 'DOCS/12' } })

    expect(resolveWikiPageRef).toHaveBeenCalledWith(auth.user, 'DOCS/12', 'write', 'wikiPage')
    const json = jsonOf(result)
    expect(json.wikiSpaceId).toBe(SPACE_ID)
    expect(json).not.toHaveProperty('boardId')
    expect(assertBoardAccess).not.toHaveBeenCalled()
  })

  it('存在しない Wiki ページへの添付を拒否する', async () => {
    vi.mocked(resolveWikiPageRef).mockResolvedValue({
      access: { spaceId: SPACE_ID },
      ref: 'DOCS/99',
      page: null,
    } as never)

    const result = await (
      await connectClient()
    ).callTool({ name: 'create_image_upload_token', arguments: { wikiPage: 'DOCS/99' } })

    expect(result.isError).toBe(true)
  })

  it('boardId と ticketId の同時指定・両方省略を拒否する', async () => {
    const client = await connectClient()

    const both = await client.callTool({
      name: 'create_image_upload_token',
      arguments: { boardId: BOARD_ID, ticketId: 'ABC-42' },
    })
    const neither = await client.callTool({ name: 'create_image_upload_token', arguments: {} })
    const withWiki = await client.callTool({
      name: 'create_image_upload_token',
      arguments: { boardId: BOARD_ID, wikiPage: 'DOCS/12' },
    })

    expect(both.isError).toBe(true)
    expect(neither.isError).toBe(true)
    expect(withWiki.isError).toBe(true)
  })
})

describe('upload_image', () => {
  const args = { boardId: BOARD_ID, filename: 'shot.png', mimeType: 'image/png' }

  it('base64 を復号して保存し、本文へ貼る Markdown を返す', async () => {
    const result = await (
      await connectClient()
    ).callTool({ name: 'upload_image', arguments: { ...args, data: pngBase64 } })

    const [file, target] = vi.mocked(saveContentImage).mock.calls[0] ?? []
    expect(target).toEqual({ owner: { kind: 'board', boardId: BOARD_ID }, userId: 'u1' })
    expect(file?.name).toBe('shot.png')
    expect(await file?.text()).toBe('dummy-png-bytes')
    expect(jsonOf(result)).toEqual({ url: `/api/upload/${KEY}`, markdown: `![shot.png](/api/upload/${KEY})` })
  })

  it('Wiki ページを添付先にすると、Wiki スペースの添付として保存する', async () => {
    vi.mocked(resolveWikiPageRef).mockResolvedValue({
      access: { spaceId: SPACE_ID },
      ref: 'DOCS/12',
      page: { id: 'p1' },
    } as never)

    await (
      await connectClient()
    ).callTool({
      name: 'upload_image',
      arguments: { wikiPage: 'DOCS/12', filename: 'shot.png', mimeType: 'image/png', data: pngBase64 },
    })

    expect(vi.mocked(saveContentImage).mock.calls[0]?.[1]).toEqual({
      owner: { kind: 'wikiSpace', wikiSpaceId: SPACE_ID },
      userId: 'u1',
    })
  })

  it('data URL 形式の接頭辞を取り除く', async () => {
    await (
      await connectClient()
    ).callTool({ name: 'upload_image', arguments: { ...args, data: `data:image/png;base64,${pngBase64}` } })

    const [file] = vi.mocked(saveContentImage).mock.calls[0] ?? []
    expect(await file?.text()).toBe('dummy-png-bytes')
  })

  it('上限を超える base64 は復号せずに拒否する', async () => {
    const result = await (
      await connectClient()
    ).callTool({ name: 'upload_image', arguments: { ...args, data: 'a'.repeat(512 * 1024 + 1) } })

    expect(result.isError).toBe(true)
    expect(saveContentImage).not.toHaveBeenCalled()
  })

  it('許可外の形式を拒否する', async () => {
    const result = await (
      await connectClient()
    ).callTool({ name: 'upload_image', arguments: { ...args, mimeType: 'image/svg+xml', data: pngBase64 } })

    expect(result.isError).toBe(true)
    expect(saveContentImage).not.toHaveBeenCalled()
  })
})

describe('get_image', () => {
  it('URL でもキーそのものでも同じ画像を返す', async () => {
    const client = await connectClient()

    const byUrl = await client.callTool({ name: 'get_image', arguments: { image: `/api/upload/${KEY}` } })
    const byKey = await client.callTool({ name: 'get_image', arguments: { image: KEY } })

    expect(findAttachment).toHaveBeenNthCalledWith(1, expect.anything(), KEY)
    expect(findAttachment).toHaveBeenNthCalledWith(2, expect.anything(), KEY)
    expect(byUrl.content).toEqual(byKey.content)
  })

  it('画像コンテンツと付随情報を返す', async () => {
    const result = await (await connectClient()).callTool({ name: 'get_image', arguments: { image: KEY } })

    expect((result.content as unknown[])[0]).toEqual({
      type: 'image',
      mimeType: 'image/webp',
      data: Buffer.from('resized').toString('base64'),
    })
    expect(jsonOf(result)).toMatchObject({ key: KEY, originalName: 'shot.png' })
  })

  it('maxSize は既定 1024 で、指定するとそのまま縮小に渡る', async () => {
    const client = await connectClient()

    await client.callTool({ name: 'get_image', arguments: { image: KEY } })
    expect(resizeWebp).toHaveBeenLastCalledWith(expect.any(Uint8Array), 1024)

    await client.callTool({ name: 'get_image', arguments: { image: KEY, maxSize: 512 } })
    expect(resizeWebp).toHaveBeenLastCalledWith(expect.any(Uint8Array), 512)
  })

  it('キーの形式が不正なものはストレージを見ずに拒否する', async () => {
    const client = await connectClient()

    // uuidv7 + 拡張子の形式で見るので、二重拡張子や UUIDv4 も通らない
    for (const image of ['../../etc/passwd', 'not-a-key', `${KEY}.svg`, '019eef64-6cc1-48f1-8f50-1ef86986289a.webp']) {
      expect((await client.callTool({ name: 'get_image', arguments: { image } })).isError).toBe(true)
    }
    expect(getObject).not.toHaveBeenCalled()
  })

  it('画像以外の添付は中身を読まずに拒否する(get_file へ誘導する)', async () => {
    findAttachment.mockResolvedValue({
      boardId: BOARD_ID,
      originalName: 'a.zip',
      size: 100,
      mimeType: 'application/zip',
    } as never)

    const result = await (await connectClient()).callTool({ name: 'get_image', arguments: { image: KEY } })

    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('get_file')
    expect(getObject).not.toHaveBeenCalled()
  })

  it('閲覧できない添付は未存在と同じエラーにする', async () => {
    const client = await connectClient()
    findAttachment.mockResolvedValue(null)
    const denied = await client.callTool({ name: 'get_image', arguments: { image: KEY } })

    findAttachment.mockResolvedValue(null)
    const missing = await client.callTool({ name: 'get_image', arguments: { image: KEY } })

    expect(denied.isError).toBe(true)
    expect(denied.content).toEqual(missing.content)
  })

  it('閲覧の可否は配信APIと同じ判定(findViewableAttachment)に委ねる', async () => {
    const result = await (await connectClient()).callTool({ name: 'get_image', arguments: { image: KEY } })

    expect(findAttachment).toHaveBeenCalledWith(expect.objectContaining({ id: expect.any(String) }), KEY)
    expect(result.isError).toBeFalsy()
  })
})

describe('get_view_image', () => {
  const args = { image: KEY }

  it('get_image と同じ画像を、既定の大きさで返す', async () => {
    const client = await connectViewClient()
    const result = await client.callTool({ name: 'get_view_image', arguments: args })

    expect(result.isError).toBeFalsy()
    expect(resizeWebp).toHaveBeenLastCalledWith(expect.any(Uint8Array), 1024)
    expect(result.content).toEqual((await client.callTool({ name: 'get_image', arguments: args })).content)
  })

  it('閲覧の可否は get_image と同じ判定で、読めないときのエラーも同じ', async () => {
    const client = await connectViewClient('viewer')
    findAttachment.mockResolvedValue(null)
    const denied = await client.callTool({ name: 'get_view_image', arguments: args })

    expect(findAttachment).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'viewer' }), KEY)
    expect(denied.isError).toBe(true)
    expect(denied.content).toEqual((await client.callTool({ name: 'get_image', arguments: args })).content)
    expect(getObject).not.toHaveBeenCalled()
  })

  it.each([
    ['get_view_image', 60, 'get_image'],
    ['get_image', 30, 'get_view_image'],
  ])('%s は 1 分 %i 回までで、使い切っても %s は断られない', async (name, limit, other) => {
    const client = await connectViewClient(`limit-${name}`)
    for (let i = 0; i < limit; i++) {
      expect((await client.callTool({ name, arguments: args })).isError, `${i + 1} 回目`).toBeFalsy()
    }
    findAttachment.mockClear()
    expect((await client.callTool({ name, arguments: args })).isError).toBe(true)
    expect(findAttachment).not.toHaveBeenCalled()

    expect((await client.callTool({ name: other, arguments: args })).isError).toBeFalsy()
  })
})
