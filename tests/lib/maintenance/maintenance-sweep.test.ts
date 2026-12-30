/**
 * 期限切れ行の掃除の単体テスト
 *
 * 危ないのは条件そのもの(生きている行を巻き込まないか)なので、
 * prisma を差し替えて `deleteMany` へ渡る `where` の形を検証する。
 */

import { DAY_MS, msBefore } from '@/lib/day'
import {
  DUE_REMINDER_RETENTION_MS,
  GIT_CHECK_SUITE_RETENTION_MS,
  MAINTENANCE_DELETE_BATCH,
  OAUTH_TOKEN_RETENTION_MS,
  SESSION_RETENTION_MS,
  VERIFICATION_RETENTION_MS,
} from '@/lib/maintenance/maintenance'
import {
  runMaintenanceSweep,
  sweepAgentRuns,
  sweepBoardNoteRevisions,
  sweepCommandRuns,
  sweepDeletedWikiPages,
  sweepDueReminders,
  sweepGitCheckSuites,
  sweepMcpEventSubscriptions,
  sweepOauthAccessTokens,
  sweepOauthClientAssertions,
  sweepOauthRefreshTokens,
  sweepSessions,
  sweepTicketActivities,
  sweepTicketEvents,
  sweepUploadNonces,
  sweepVerifications,
  sweepWikiPageRevisions,
} from '@/lib/maintenance/maintenance-sweep'
import { prisma } from '@/lib/prisma'
import { TICKET_EVENT_RETENTION_DAYS } from '@/lib/ticket-event/ticket-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 保持の設定は環境変数から読むので、既定値に引きずられないよう固定値を入れる
const AGENT_RETENTION_DAYS = 30
const AGENT_KEEP = 200
const COMMAND_RETENTION_DAYS = 10
const COMMAND_KEEP = 50
const TICKET_ACTIVITY_DAYS = 60
const BOARD_NOTE_REVISION_DAYS = 90
// 版の保持期間はテストごとに変える(既定値の 7 は env-util.test.ts で確かめている)
const wiki = { retentionDays: 7, keepRecent: 2 }

vi.mock('@/lib/env-util', () => ({
  envu: {
    server: {
      get AGENT_RUN_RETENTION_DAYS() {
        return AGENT_RETENTION_DAYS
      },
      get AGENT_RUN_KEEP() {
        return AGENT_KEEP
      },
      get COMMAND_RUN_RETENTION_DAYS() {
        return COMMAND_RETENTION_DAYS
      },
      get COMMAND_RUN_KEEP() {
        return COMMAND_KEEP
      },
      get TICKET_ACTIVITY_RETENTION_DAYS() {
        return TICKET_ACTIVITY_DAYS
      },
      get BOARD_NOTE_REVISION_RETENTION_DAYS() {
        return BOARD_NOTE_REVISION_DAYS
      },
      get WIKI_REVISION_RETENTION_DAYS() {
        return wiki.retentionDays
      },
      get WIKI_REVISION_KEEP_RECENT() {
        return wiki.keepRecent
      },
    },
  },
}))

vi.mock('@/lib/prisma', async () =>
  (await import('../../helpers/prisma')).mockPrisma({
    session: ['deleteMany'],
    verification: ['deleteMany'],
    oauthRefreshToken: ['deleteMany'],
    oauthAccessToken: ['deleteMany'],
    oauthClientAssertion: ['deleteMany'],
    uploadNonce: ['deleteMany'],
    agentRun: ['deleteMany', 'findMany'],
    agentRunner: ['findMany'],
    commandRun: ['deleteMany', 'findMany'],
    gitCheckSuite: ['deleteMany'],
    ticketActivity: ['deleteMany'],
    ticketEvent: ['deleteMany'],
    mcpEventSubscription: ['deleteMany'],
    boardNoteRevision: ['deleteMany'],
    ticketDueReminder: ['deleteMany'],
  }),
)

// 添付の掃除はストレージを触るので、条件の検証では止めておく
vi.mock('@/lib/maintenance/maintenance-attachment', () => ({
  sweepOrphanAttachments: vi.fn(async () => 0),
}))

const now = new Date('2026-09-08T10:00:00.000Z')

beforeEach(() => {
  vi.clearAllMocks()
  for (const model of [
    prisma.session,
    prisma.verification,
    prisma.oauthRefreshToken,
    prisma.oauthAccessToken,
    prisma.oauthClientAssertion,
    prisma.uploadNonce,
    prisma.agentRun,
    prisma.commandRun,
    prisma.gitCheckSuite,
    prisma.ticketActivity,
    prisma.ticketEvent,
    prisma.mcpEventSubscription,
    prisma.boardNoteRevision,
    prisma.ticketDueReminder,
  ]) {
    vi.mocked(model.deleteMany).mockResolvedValue({ count: 0 })
  }
  wiki.retentionDays = 7
  wiki.keepRecent = 2
  vi.mocked(prisma.$executeRaw).mockResolvedValue(0 as never)
  vi.mocked(prisma.agentRunner.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.agentRun.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.commandRun.findMany).mockResolvedValue([] as never)
})

describe('sweepGitCheckSuites', () => {
  it('保持期間より前から更新の無いものだけを消す', async () => {
    await sweepGitCheckSuites(now)
    expect(vi.mocked(prisma.gitCheckSuite.deleteMany).mock.calls[0][0]).toEqual({
      where: { updatedAt: { lt: msBefore(now, GIT_CHECK_SUITE_RETENTION_MS) } },
    })
  })
})

describe('sweepDueReminders', () => {
  it('期限が保持期間より前の送信記録だけを消す', async () => {
    await sweepDueReminders(now)
    expect(vi.mocked(prisma.ticketDueReminder.deleteMany).mock.calls[0][0]).toEqual({
      where: { dueDate: { lt: msBefore(now, DUE_REMINDER_RETENTION_MS) } },
    })
  })
})

describe('sweepTicketActivities', () => {
  it('保持期間より前に記録された履歴だけを消す', async () => {
    await sweepTicketActivities(now)
    expect(vi.mocked(prisma.ticketActivity.deleteMany).mock.calls[0][0]).toEqual({
      where: { createdAt: { lt: msBefore(now, TICKET_ACTIVITY_DAYS * DAY_MS) } },
    })
  })
})

describe('sweepTicketEvents', () => {
  it('保持期間(7日)より前に記録されたイベントだけを消す', async () => {
    await sweepTicketEvents(now)
    expect(vi.mocked(prisma.ticketEvent.deleteMany).mock.calls[0][0]).toEqual({
      where: { createdAt: { lt: msBefore(now, TICKET_EVENT_RETENTION_DAYS * DAY_MS) } },
    })
  })
})

describe('sweepMcpEventSubscriptions', () => {
  it('期限を過ぎた Webhook 購読だけを消す', async () => {
    await sweepMcpEventSubscriptions(now)
    expect(vi.mocked(prisma.mcpEventSubscription.deleteMany).mock.calls[0][0]).toEqual({
      where: { expiresAt: { lt: now } },
    })
  })
})

describe('sweepBoardNoteRevisions', () => {
  it('保持期間より前に記録された版だけを消す', async () => {
    await sweepBoardNoteRevisions(now)
    expect(vi.mocked(prisma.boardNoteRevision.deleteMany).mock.calls[0][0]).toEqual({
      where: { createdAt: { lt: msBefore(now, BOARD_NOTE_REVISION_DAYS * DAY_MS) } },
    })
  })
})

describe('sweepSessions', () => {
  it('保持期間を過ぎた期限切れだけを消す', async () => {
    await sweepSessions(now)
    expect(vi.mocked(prisma.session.deleteMany).mock.calls[0][0]).toEqual({
      where: { expiresAt: { lt: msBefore(now, SESSION_RETENTION_MS) } },
    })
  })

  it('境界は現在時刻ではなく保持期間ぶん過去(処理中のリクエストを巻き込まない)', async () => {
    await sweepSessions(now)
    const where = vi.mocked(prisma.session.deleteMany).mock.calls[0][0]?.where as {
      expiresAt: { lt: Date }
    }
    expect(where.expiresAt.lt.getTime()).toBeLessThan(now.getTime())
  })
})

describe('sweepVerifications', () => {
  it('expiresAt だけで判断する(用途で絞らない)', async () => {
    await sweepVerifications(now)
    expect(vi.mocked(prisma.verification.deleteMany).mock.calls[0][0]).toEqual({
      where: { expiresAt: { lt: msBefore(now, VERIFICATION_RETENTION_MS) } },
    })
  })
})

describe('sweepOauthRefreshTokens', () => {
  const whereOf = () =>
    vi.mocked(prisma.oauthRefreshToken.deleteMany).mock.calls[0][0]?.where as {
      AND: { OR: Record<string, unknown>[] }[]
      oauthaccesstokens: { none: Record<string, unknown> }
    }

  it('生きているアクセストークンを持つ行は対象外にする', async () => {
    // Cascade で有効なトークンまで道連れにしないための歯止め
    await sweepOauthRefreshTokens(now)
    expect(whereOf().oauthaccesstokens).toEqual({ none: { expiresAt: { gte: now }, revoked: null } })
  })

  it('ローテーション再提示の検出期間が終わるまで消さない', async () => {
    await sweepOauthRefreshTokens(now)
    expect(whereOf().AND[1].OR).toEqual([{ rotationReplayExpiresAt: null }, { rotationReplayExpiresAt: { lt: now } }])
  })

  it('期限切れか失効済みのどちらかを対象にする', async () => {
    await sweepOauthRefreshTokens(now)
    const before = msBefore(now, OAUTH_TOKEN_RETENTION_MS)
    expect(whereOf().AND[0].OR).toEqual([{ expiresAt: { lt: before } }, { revoked: { lt: before } }])
  })
})

describe('sweepOauthAccessTokens', () => {
  it('期限切れか失効済みを消す', async () => {
    await sweepOauthAccessTokens(now)
    const before = msBefore(now, OAUTH_TOKEN_RETENTION_MS)
    expect(vi.mocked(prisma.oauthAccessToken.deleteMany).mock.calls[0][0]).toEqual({
      where: { OR: [{ expiresAt: { lt: before } }, { revoked: { lt: before } }] },
    })
  })
})

describe('sweepOauthClientAssertions / sweepUploadNonces', () => {
  it('猶予なしで期限切れを消す', async () => {
    await sweepOauthClientAssertions(now)
    await sweepUploadNonces(now)
    expect(vi.mocked(prisma.oauthClientAssertion.deleteMany).mock.calls[0][0]).toEqual({
      where: { expiresAt: { lt: now } },
    })
    expect(vi.mocked(prisma.uploadNonce.deleteMany).mock.calls[0][0]).toEqual({
      where: { expiresAt: { lt: now } },
    })
  })
})

describe('sweepAgentRuns', () => {
  it('実行中の行には触らない(時間切れの回収が持ち主)', async () => {
    await sweepAgentRuns(now)
    const where = vi.mocked(prisma.agentRun.deleteMany).mock.calls[0][0]?.where as { status: unknown }
    expect(where.status).toEqual({ not: 'running' })
  })

  it('保持期間は環境変数の日数から算出する', async () => {
    await sweepAgentRuns(now)
    const where = vi.mocked(prisma.agentRun.deleteMany).mock.calls[0][0]?.where as { startedAt: { lt: Date } }
    expect(where.startedAt.lt).toEqual(msBefore(now, AGENT_RETENTION_DAYS * DAY_MS))
  })

  it('ランナーごとに上限を超えた古い分を消す', async () => {
    vi.mocked(prisma.agentRunner.findMany).mockResolvedValue([{ id: 'runner-1' }] as never)
    vi.mocked(prisma.agentRun.findMany).mockResolvedValue([{ id: 'run-old' }] as never)
    vi.mocked(prisma.agentRun.deleteMany).mockResolvedValue({ count: 1 })

    const removed = await sweepAgentRuns(now)

    const args = vi.mocked(prisma.agentRun.findMany).mock.calls[0][0]
    expect(args?.skip, '新しい方から上限件を残す').toBe(AGENT_KEEP)
    expect(args?.orderBy).toEqual([{ startedAt: 'desc' }, { id: 'desc' }])
    // 期間ぶん + 上限超過ぶん
    expect(removed).toBe(2)
  })

  it('上限を超えていなければ削除しない', async () => {
    vi.mocked(prisma.agentRunner.findMany).mockResolvedValue([{ id: 'runner-1' }] as never)
    vi.mocked(prisma.agentRun.findMany).mockResolvedValue([] as never)
    await sweepAgentRuns(now)
    expect(vi.mocked(prisma.agentRun.deleteMany)).toHaveBeenCalledTimes(1)
  })
})

describe('sweepCommandRuns', () => {
  it('終了済みだけを消す(実行中は実行側が持ち主)', async () => {
    // 掃除が先に消すと、実行中のワーカーが書き込み先を失う
    await sweepCommandRuns(now)
    expect(vi.mocked(prisma.commandRun.deleteMany).mock.calls[0][0]).toEqual({
      where: {
        queuedAt: { lt: msBefore(now, COMMAND_RETENTION_DAYS * DAY_MS) },
        status: { in: ['succeeded', 'failed', 'canceled'] },
      },
    })
  })

  it('コマンドごとに上限件だけ残す', async () => {
    vi.mocked(prisma.commandRun.findMany)
      .mockResolvedValueOnce([{ commandKey: 'deploy-web' }] as never)
      .mockResolvedValueOnce([{ id: 'run-old' }] as never)
    vi.mocked(prisma.commandRun.deleteMany).mockResolvedValue({ count: 1 })

    const removed = await sweepCommandRuns(now)

    const args = vi.mocked(prisma.commandRun.findMany).mock.calls[1][0]
    expect(args?.skip, '新しい方から上限件を残す').toBe(COMMAND_KEEP)
    expect(args?.orderBy).toEqual([{ queuedAt: 'desc' }, { id: 'desc' }])
    // 期間ぶん + 上限超過ぶん
    expect(removed).toBe(2)
  })

  it('定義ファイルではなく履歴側からキーを引く', async () => {
    // 定義から消えたコマンドの履歴も掃除の対象にする
    await sweepCommandRuns(now)
    expect(vi.mocked(prisma.commandRun.findMany).mock.calls[0][0]).toMatchObject({
      distinct: ['commandKey'],
    })
  })
})

describe('sweepWikiPageRevisions', () => {
  /** 掃除の DELETE 文(テンプレートの文字列と埋め込んだ値) */
  const deleteSql = () => {
    const [strings, ...values] = vi.mocked(prisma.$executeRaw).mock.calls[0] as unknown as [
      TemplateStringsArray,
      ...unknown[],
    ]
    return { sql: strings.join('?').replace(/\s+/g, ' '), values }
  }

  it('消す版の選択と削除を 1 文で行い、消した件数を返す(版はアプリへ読み込まない)', async () => {
    vi.mocked(prisma.$executeRaw).mockResolvedValue(3 as never)
    expect(await sweepWikiPageRevisions(now)).toBe(3)
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1)
    expect(deleteSql().sql).toMatch(
      /^ ?WITH .* DELETE FROM "wiki_page_revision" WHERE "id" IN \(SELECT "id" FROM doomed\)/,
    )
  })

  it('最後の保存が保持期間(既定7日)より前の版を対象にし、期限内の版を同じ境界で数える', async () => {
    await sweepWikiPageRevisions(now)
    const { sql, values } = deleteSql()
    expect(sql).toContain('WHERE r."updatedAt" < ?')
    expect(sql).toContain('WHERE "updatedAt" >= ? AND "pageId" IN (SELECT "pageId" FROM expired WHERE "rank" > 1)')
    expect(values.slice(0, 2)).toEqual([msBefore(now, 7 * DAY_MS), msBefore(now, 7 * DAY_MS)])
  })

  it('WIKI_REVISION_RETENTION_DAYS で保持期間を変えられる', async () => {
    wiki.retentionDays = 30
    await sweepWikiPageRevisions(now)
    expect(deleteSql().values[0]).toEqual(msBefore(now, 30 * DAY_MS))
  })

  it('ページ(削除済みを含む)ごとに、期限より古い版の新しい順に max(1, 1 + keepRecent - 期限内の版の数) を残して消す', async () => {
    await sweepWikiPageRevisions(now)
    const { sql, values } = deleteSql()
    expect(sql).toContain('ROW_NUMBER() OVER (PARTITION BY r."pageId" ORDER BY r."updatedAt" DESC, r."id" DESC)')
    expect(sql).toContain('WHERE e."rank" > GREATEST(1, 1 + ?::int - COALESCE(c."count", 0))')
    expect(sql, '削除済みのページの版も一律には消さない(ページの物理削除で消える)').not.toContain('"wiki_page" AS p')
    expect(values[2]).toBe(2)
  })

  it('WIKI_REVISION_KEEP_RECENT で残す版の数を変えられる', async () => {
    wiki.keepRecent = 0
    await sweepWikiPageRevisions(now)
    expect(deleteSql().values[2]).toBe(0)
  })

  it('1回に消すのは、残す版を除いたうえで古い順にバッチの上限まで(残す版で上限が埋まらない)', async () => {
    await sweepWikiPageRevisions(now)
    const { sql, values } = deleteSql()
    expect(sql).toMatch(/WHERE e\."rank" > .* ORDER BY e\."updatedAt", e\."id" LIMIT \?/)
    expect(values[3]).toBe(MAINTENANCE_DELETE_BATCH)
  })
})

describe('sweepDeletedWikiPages', () => {
  const deleteSql = () => {
    const [strings, ...values] = vi.mocked(prisma.$executeRaw).mock.calls[0] as unknown as [
      TemplateStringsArray,
      ...unknown[],
    ]
    return { sql: strings.join('?').replace(/\s+/g, ' '), values }
  }

  it('削除から保持期間(既定7日)を過ぎたページを、古い順にバッチの上限まで1文で物理削除する', async () => {
    vi.mocked(prisma.$executeRaw).mockResolvedValue(2 as never)
    expect(await sweepDeletedWikiPages(now)).toBe(2)
    const { sql, values } = deleteSql()
    expect(sql).toMatch(/DELETE FROM "wiki_page" WHERE "id" IN \( SELECT "id" FROM "wiki_page" WHERE "deletedAt" < \?/)
    expect(sql).toContain('ORDER BY "deletedAt", "id" LIMIT ? ) AND "deletedAt" < ?')
    expect(values, '候補の後に復元されたページを消さないよう、外側でも削除日時を確かめる').toEqual([
      msBefore(now, 7 * DAY_MS),
      MAINTENANCE_DELETE_BATCH,
      msBefore(now, 7 * DAY_MS),
    ])
  })

  it('WIKI_REVISION_RETENTION_DAYS で保持期間を変えられる', async () => {
    wiki.retentionDays = 30
    await sweepDeletedWikiPages(now)
    expect(deleteSql().values[0]).toEqual(msBefore(now, 30 * DAY_MS))
  })
})

describe('runMaintenanceSweep', () => {
  it('リフレッシュトークンをアクセストークンより先に処理する', async () => {
    await runMaintenanceSweep(now)
    // 逆順だと Cascade で生きたアクセストークンを消しうる
    expect(vi.mocked(prisma.oauthRefreshToken.deleteMany).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prisma.oauthAccessToken.deleteMany).mock.invocationCallOrder[0],
    )
  })

  it('1手順が失敗しても残りの手順は動く', async () => {
    vi.mocked(prisma.session.deleteMany).mockRejectedValue(new Error('boom'))
    vi.mocked(prisma.verification.deleteMany).mockResolvedValue({ count: 3 })

    const counts = await runMaintenanceSweep(now)

    expect(counts.session, '失敗した手順は -1').toBe(-1)
    expect(counts.verification).toBe(3)
    expect(vi.mocked(prisma.uploadNonce.deleteMany)).toHaveBeenCalled()
    expect(vi.mocked(prisma.commandRun.deleteMany)).toHaveBeenCalled()
    expect(counts.dueReminder).toBe(0)
  })

  it('Wiki の削除済みページの掃除を、版の掃除より先に手順に含める', async () => {
    vi.mocked(prisma.$executeRaw)
      .mockResolvedValueOnce(1 as never)
      .mockResolvedValueOnce(4 as never)
    const counts = await runMaintenanceSweep(now)
    expect(counts.wikiPage).toBe(1)
    expect(counts.wikiPageRevision).toBe(4)
  })
})
