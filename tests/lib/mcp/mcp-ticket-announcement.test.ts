/**
 * add_ticket_comment の type=announcement は、ボードメンバー全員へ届くので投稿するかを利用者が決める。
 * 人の経路は利用者の了承(userApproved)が要り、エージェントの経路は管理者が委任したときだけ投稿できる。
 * 投稿したら、Slack チャンネルへ流す投入をしたか(announced)を返す
 */

import { resolveDelegateForWrite } from '@/lib/agent/agent-proxy'
import { getTicketAccess } from '@/lib/board/board-access'
import { ClientError } from '@/lib/error'
import { addTicketCommentForMcp, ANNOUNCEMENT_DENIED } from '@/lib/mcp/mcp-ticket'
import { prisma } from '@/lib/prisma'
import { addComment } from '@/lib/ticket/ticket-mutation'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { agentAuth, oauthAuth, patAuth } from '../../helpers/resource-auth'

// エージェントの報告書はプランへの返信待ちかを引く(mcp-ticket-agent-plan.test.ts)。ここでは自動運用の設定が無い
vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({ agentRunner: ['findUnique'] }))
vi.mock('@/lib/ticket/ticket-mutation', () => ({ addComment: vi.fn() }))
vi.mock('@/lib/agent/agent-proxy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent/agent-proxy')>()),
  resolveDelegateForWrite: vi.fn(),
}))
vi.mock('@/lib/board/board-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/board/board-access')>()),
  getTicketAccess: vi.fn(),
}))

const TICKET_ID = '0195c1e0-0000-7000-8000-0000000000aa'
const COMMENT_ID = '0195c1e0-0000-7000-8000-0000000000cc'

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(addComment).mockImplementation(async (_actor, _input, opts) => {
    const delegate = await opts?.resolveDelegate?.(prisma)
    return { id: COMMENT_ID, mentionedUserIds: [], announced: true, onBehalfOf: delegate?.id }
  })
  vi.mocked(prisma.agentRunner.findUnique).mockResolvedValue(null)
  vi.mocked(resolveDelegateForWrite).mockResolvedValue(null)
})

/** 拒否されたときのエラー種別 */
const rejectedType = async (run: () => Promise<unknown>) => {
  const error = await run().catch((e: unknown) => e)
  expect(error).toBeInstanceOf(ClientError)
  return (error as ClientError).errorType
}

describe('addTicketCommentForMcp: アナウンス', () => {
  it.each([
    ['OAuth', oauthAuth()],
    ['ユーザートークン', patAuth()],
  ])('%s: 利用者の了承があれば投稿し、Slack へ流れたかを返す', async (_label, auth) => {
    const result = await addTicketCommentForMcp(auth, TICKET_ID, 'リリースしました', 'announcement', null, true)

    expect(result).toEqual({ id: COMMENT_ID, announced: true })
    expect(addComment).toHaveBeenCalledWith(
      auth.user,
      { ticketId: TICKET_ID, content: 'リリースしました', type: 'announcement', parentId: null },
      undefined,
    )
  })

  it('投稿で投入されなかった(流れる先が無い・流量制限・空の本文)なら announced=false(記録だけ残る)', async () => {
    vi.mocked(addComment).mockResolvedValue({ id: COMMENT_ID, mentionedUserIds: [], announced: false })

    expect(await addTicketCommentForMcp(oauthAuth(), TICKET_ID, 'x', 'announcement', null, true)).toEqual({
      id: COMMENT_ID,
      announced: false,
    })
  })

  it('人の経路でも了承(userApproved=true)が無ければ投稿しない', async () => {
    for (const userApproved of [undefined, false]) {
      expect(
        await rejectedType(() =>
          addTicketCommentForMcp(oauthAuth(), TICKET_ID, 'x', 'announcement', null, userApproved),
        ),
      ).toBe(ANNOUNCEMENT_DENIED)
    }
    expect(addComment).not.toHaveBeenCalled()
  })

  it('エージェントの経路は了承を申告しても投稿できない(確認する相手がいない)', async () => {
    expect(
      await rejectedType(() => addTicketCommentForMcp(agentAuth(), TICKET_ID, 'x', 'announcement', null, true)),
    ).toBe(ANNOUNCEMENT_DENIED)
    expect(addComment).not.toHaveBeenCalled()
  })

  it('アナウンス以外のコメントは了承が要らず、announced も返さない', async () => {
    for (const auth of [oauthAuth(), agentAuth()]) {
      for (const type of [null, 'plan', 'report'] as const) {
        expect(await addTicketCommentForMcp(auth, TICKET_ID, 'x', type)).toEqual({ id: COMMENT_ID })
      }
    }
  })

  describe('エージェントの代理', () => {
    const proxy = { id: 'proxy-1', role: null }
    const agent = agentAuth({ delegations: ['announcement'] })

    it('委任されていて代理ユーザーもチケットを編集できれば、了承なしで投稿する', async () => {
      vi.mocked(resolveDelegateForWrite).mockResolvedValue(proxy)
      vi.mocked(getTicketAccess).mockResolvedValue({ canEdit: true } as never)

      expect(await addTicketCommentForMcp(agent, TICKET_ID, 'リリースしました', 'announcement')).toEqual({
        id: COMMENT_ID,
        announced: true,
      })
      expect(resolveDelegateForWrite).toHaveBeenCalledWith(agent.user.id, 'announcement', prisma)
      expect(getTicketAccess).toHaveBeenCalledWith(proxy, TICKET_ID, prisma)
      expect(addComment).toHaveBeenCalledWith(agent.user, expect.objectContaining({ type: 'announcement' }), {
        resolveDelegate: expect.any(Function),
      })
    })

    it('代理ユーザーがチケットを編集できなければ投稿しない', async () => {
      vi.mocked(resolveDelegateForWrite).mockResolvedValue(proxy)
      vi.mocked(getTicketAccess).mockResolvedValue({ canEdit: false } as never)

      const error = await addTicketCommentForMcp(agent, TICKET_ID, 'x', 'announcement').catch((e: unknown) => e)
      expect((error as ClientError).errorType).toBe(ANNOUNCEMENT_DENIED)
      expect((error as ClientError).message).toMatch(/proxy user cannot edit/)
    })

    it('書き込み時に委任が無効なら代理ユーザーの編集権限を調べずに拒否する', async () => {
      await expect(addTicketCommentForMcp(agent, TICKET_ID, 'x', 'announcement')).rejects.toMatchObject({
        errorType: ANNOUNCEMENT_DENIED,
      })
      expect(resolveDelegateForWrite).toHaveBeenCalledWith(agent.user.id, 'announcement', prisma)
      expect(getTicketAccess).not.toHaveBeenCalled()
    })
  })
})
