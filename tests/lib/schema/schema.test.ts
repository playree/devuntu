/**
 * Zod スキーマの単体テスト
 *
 * 既定値・必須の境界だけを対象にする(項目ごとの文字数制限は UI の constraintSchema が担う)。
 */

import { DM_NOTIFY_EVENTS } from '@/lib/notify/notify'
import { zPassword } from '@/lib/schema/schema'
import { scCreateUser, scUpdateIntegrationSettings, scUpdateUser } from '@/lib/schema/schema-admin'
import { scSetBoardNotifySetting, zAutoReviseReviewers, zBoardKey } from '@/lib/schema/schema-board'
import {
  DASHBOARD_COLUMN_MAX,
  DASHBOARD_WIDGET_ID_MAX,
  scCreateLinkWidget,
  scUpdateDashboard,
  scUpdateLinkWidget,
} from '@/lib/schema/schema-dashboard'
import { scUpdateNotifySetting, scUpdateNotifySettings, scWebPushSubscription } from '@/lib/schema/schema-notify'
import {
  scCreateTag,
  scCreateTicket,
  scMoveTicket,
  scPatchTicket,
  scTicketSearch,
  scUpdateTicketAgentMode,
} from '@/lib/schema/schema-ticket'
import { ASSIGNEE_NONE } from '@/lib/ticket/ticket-search'
import { describe, expect, it } from 'vitest'

const boardId = '01920000-0000-7000-8000-000000000001'
const ticketId = '01920000-0000-7000-8000-000000000002'
const userId = '01920000-0000-7000-8000-000000000003'

describe('scCreateTicket: priority は必須(既定 medium)', () => {
  it('priority 未指定なら medium になる', () => {
    const res = scCreateTicket.parse({ boardId, title: 'タイトル' })
    expect(res.priority).toBe('medium')
    expect(res.status, 'status の既定は todo').toBe('todo')
  })

  it('明示指定した優先度はそのまま通る', () => {
    expect(scCreateTicket.parse({ boardId, title: 'x', priority: 'urgent' }).priority).toBe('urgent')
  })

  it('null は受け付けない(クリア不可の項目)', () => {
    expect(scCreateTicket.safeParse({ boardId, title: 'x', priority: null }).success).toBe(false)
  })

  it('未知の値は受け付けない', () => {
    expect(scCreateTicket.safeParse({ boardId, title: 'x', priority: 'highest' }).success).toBe(false)
  })
})

describe('scCreateTicket: 親チケットはチケット ID で受ける', () => {
  it('チケット ID を渡すとそのまま通る', () => {
    expect(scCreateTicket.parse({ boardId, title: 'x', parentId: ticketId }).parentId).toBe(ticketId)
  })

  it('未指定・null は親なしとして通る', () => {
    expect(scCreateTicket.parse({ boardId, title: 'x' }).parentId).toBeUndefined()
    expect(scCreateTicket.parse({ boardId, title: 'x', parentId: null }).parentId).toBeNull()
  })

  it('表示ID は受け付けない(Web からはチケット ID を渡す)', () => {
    expect(scCreateTicket.safeParse({ boardId, title: 'x', parentId: 'ABC-1' }).success).toBe(false)
  })
})

describe('scPatchTicket: 渡された項目だけを更新する', () => {
  it('未指定の項目には既定値を入れない', () => {
    const res = scPatchTicket.parse({ id: ticketId })
    expect(res.priority, '既定値を補うと無変更のはずの項目を上書きしてしまう').toBeUndefined()
    expect(res.title).toBeUndefined()
    expect(res.tagIds).toBeUndefined()
  })

  it('null はクリアとして受け付ける(期日・担当者)', () => {
    const res = scPatchTicket.parse({ id: ticketId, dueDate: null, assigneeId: null })
    expect(res.dueDate).toBeNull()
    expect(res.assigneeId).toBeNull()
  })

  it('クリア不可の項目に null は受け付けない', () => {
    expect(scPatchTicket.safeParse({ id: ticketId, priority: null }).success, '優先度').toBe(false)
    expect(scPatchTicket.safeParse({ id: ticketId, title: null }).success, '件名').toBe(false)
  })
})

describe('scUpdateTicketAgentMode: エージェントモードは承認者だけの専用入力', () => {
  it('null は「選択待ち」として受け付ける', () => {
    const res = scUpdateTicketAgentMode.parse({ id: ticketId, agentMode: null })
    expect(res.agentMode).toBeNull()
  })

  it('未指定は受け付けない(patchTicket と違い常に値を送る)', () => {
    expect(scUpdateTicketAgentMode.safeParse({ id: ticketId }).success).toBe(false)
  })

  it('未知のモードは受け付けない', () => {
    expect(scUpdateTicketAgentMode.safeParse({ id: ticketId, agentMode: 'yolo' }).success).toBe(false)
  })
})

describe('zDueDate: 期日は YYYY-MM-DD の実在する日付のみ', () => {
  const parseDueDate = (dueDate: string) => scPatchTicket.safeParse({ id: ticketId, dueDate }).success

  it('実在する日付は受け付ける', () => {
    expect(parseDueDate('2026-01-15')).toBe(true)
    expect(parseDueDate('2024-02-29'), '閏年の 2/29').toBe(true)
  })

  it('桁数は正しいが存在しない日付は受け付けない', () => {
    expect(parseDueDate('2026-02-31'), '2月31日').toBe(false)
    expect(parseDueDate('2026-02-29'), '平年の 2/29').toBe(false)
    expect(parseDueDate('2026-13-01'), '13月').toBe(false)
  })

  it('区切りが違う形式は受け付けない', () => {
    expect(parseDueDate('2026/01/01')).toBe(false)
    expect(parseDueDate('20260101')).toBe(false)
  })
})

describe('scTicketSearch: 担当者は未選択 / 未割り当て / userId', () => {
  const parseAssignee = (assignee: unknown) => scTicketSearch.safeParse({ assignee })

  it('未指定・null は「すべて」として通す', () => {
    expect(scTicketSearch.parse({}).assignee, '未指定').toBeUndefined()
    expect(scTicketSearch.parse({ assignee: null }).assignee, 'null').toBeNull()
  })

  it('未割り当てのセンチネルと userId を受け付ける', () => {
    expect(parseAssignee(ASSIGNEE_NONE).success, '未割り当て').toBe(true)
    expect(parseAssignee(userId).success, 'userId').toBe(true)
  })

  it('userId でもセンチネルでもない文字列は受け付けない', () => {
    expect(parseAssignee('me').success, '旧仕様の me').toBe(false)
    expect(parseAssignee('any').success, '旧仕様の any').toBe(false)
  })
})

describe('scCreateUser / scUpdateUser: エージェント専用ドメインは人間のユーザーに使わせない', () => {
  const createUser = (email: string) => scCreateUser.safeParse({ name: 'テスト', email, isAdmin: false })
  const updateUser = (email: string) =>
    scUpdateUser.safeParse({ id: userId, name: 'テスト', email, isAdmin: false, nameLocked: false, groups: [] })

  it('通常のメールアドレスは通す', () => {
    expect(createUser('user@example.com').success, '作成').toBe(true)
    expect(updateUser('user@example.com').success, '更新').toBe(true)
  })

  it('agents.invalid のアドレスは弾く', () => {
    expect(createUser('bot@agents.invalid').success, '作成').toBe(false)
    expect(updateUser('bot@agents.invalid').success, '更新').toBe(false)
  })
})

describe('scMoveTicket', () => {
  it('レーン内位置は 0 以上の整数のみ', () => {
    expect(scMoveTicket.parse({ id: ticketId, status: 'doing', index: 0 }).index).toBe(0)
    expect(scMoveTicket.safeParse({ id: ticketId, status: 'doing', index: -1 }).success, '負数').toBe(false)
    expect(scMoveTicket.safeParse({ id: ticketId, status: 'doing', index: 1.5 }).success, '小数').toBe(false)
  })

  it('未知のステータスは受け付けない', () => {
    expect(scMoveTicket.safeParse({ id: ticketId, status: 'unknown', index: 0 }).success).toBe(false)
  })
})

describe('zBoardKey: ボードキーの入力チェック', () => {
  it('英大文字と数字の2〜8文字を通し、小文字は大文字へ寄せる', () => {
    expect(zBoardKey.parse('DEV')).toBe('DEV')
    expect(zBoardKey.parse(' dev1 '), 'trim + 大文字化').toBe('DEV1')
    expect(zBoardKey.parse('ABCDEFGH'), '上限ちょうど').toBe('ABCDEFGH')
  })

  it('形式外は受け付けない', () => {
    expect(zBoardKey.safeParse('D').success, '短すぎる').toBe(false)
    expect(zBoardKey.safeParse('ABCDEFGHI').success, '長すぎる').toBe(false)
    expect(zBoardKey.safeParse('1DEV').success, '数字始まり').toBe(false)
    expect(zBoardKey.safeParse('DE-V').success, '記号').toBe(false)
  })

  it('PRV で始まるキーは予約済みなので弾く', () => {
    // 通してしまうと nextSequentialKey が採番不能になり、プライベートボード未作成の
    // 全ユーザーで ensurePrivateBoard が恒久的に失敗する
    expect(zBoardKey.safeParse('PRV99999').success).toBe(false)
    expect(zBoardKey.safeParse('prv1').success, '小文字で入力しても弾く').toBe(false)
    expect(zBoardKey.safeParse('PRVX').success).toBe(false)
    expect(zBoardKey.safeParse('PR1').success, '接頭辞が一致しなければ通る').toBe(true)
  })

  it('予約キーのエラーメッセージは専用のロケールキーになる', () => {
    const res = zBoardKey.safeParse('PRV1')
    expect(res.error?.issues[0]?.message).toBe('@reserved_board_key')
  })
})

describe('zAutoReviseReviewers: 自動差し戻しのきっかけにする GitLab のユーザー名', () => {
  it('小文字へ寄せて重複を除く', () => {
    expect(zAutoReviseReviewers.parse(['CodeRabbitAI', ' coderabbitai ', 'user.name_1-x'])).toEqual([
      'coderabbitai',
      'user.name_1-x',
    ])
    expect(zAutoReviseReviewers.parse([]), '空は許可(コメントでは差し戻さない)').toEqual([])
  })

  it('ユーザー名の形でない値と、上限を超える件数は受け付けない', () => {
    expect(zAutoReviseReviewers.safeParse(['user name']).success, '空白').toBe(false)
    expect(zAutoReviseReviewers.safeParse(['@user']).success, '記号').toBe(false)
    expect(zAutoReviseReviewers.safeParse(['']).success, '空文字').toBe(false)
    expect(zAutoReviseReviewers.safeParse(Array.from({ length: 51 }, (_, i) => `user${i}`)).success).toBe(false)
    expect(
      zAutoReviseReviewers.safeParse([...Array.from({ length: 50 }, (_, i) => `user${i}`), 'USER0']).success,
      '重複を除いて上限以内なら通す',
    ).toBe(true)
  })
})

describe('zPassword: 長さのみで判定する', () => {
  it('8〜128文字を受け付ける', () => {
    expect(zPassword.safeParse('a'.repeat(8)).success).toBe(true)
    expect(zPassword.safeParse('a'.repeat(128)).success).toBe(true)
  })

  it('境界外は受け付けない', () => {
    expect(zPassword.safeParse('a'.repeat(7)).success).toBe(false)
    expect(zPassword.safeParse('a'.repeat(129)).success, 'better-auth の上限に合わせる').toBe(false)
  })

  it('パスフレーズやパスワードマネージャの生成値を文字種で弾かない', () => {
    expect(zPassword.safeParse('correct horse battery staple').success).toBe(true)
    expect(zPassword.safeParse('パスフレーズを使いたい').success).toBe(true)
    expect(zPassword.safeParse('Xk#9vQ2~mL8•pR4').success).toBe(true)
  })
})

describe('scCreateTag: 表示順は未指定と 0 を区別する', () => {
  it('未指定なら undefined のまま(サーバー側で末尾へ採番する)', () => {
    expect(scCreateTag.parse({ boardId, name: 'タグ' }).order).toBeUndefined()
  })

  it('0 を明示したら 0 のまま通す', () => {
    // 既定値を持たせると 0 が採番へ流れて先頭固定にできなくなる
    expect(scCreateTag.parse({ boardId, name: 'タグ', order: 0 }).order).toBe(0)
  })

  it('色は未指定なら gray', () => {
    expect(scCreateTag.parse({ boardId, name: 'タグ' }).color).toBe('gray')
  })
})

describe('scUpdateIntegrationSettings: 許可グループはグループIDの配列', () => {
  it('空配列(全ユーザー許可)を通す', () => {
    expect(scUpdateIntegrationSettings.safeParse({ enabled: true, allowedGroupIds: [] }).success).toBe(true)
  })

  it('uuidv7 でない値は弾く', () => {
    expect(scUpdateIntegrationSettings.safeParse({ enabled: true, allowedGroupIds: ['not-a-uuid'] }).success).toBe(
      false,
    )
  })
})

describe('scUpdateNotifySetting: 通知イベントは enum で受ける', () => {
  const setting = (override: object) => ({ event: 'mention', email: true, slack: false, webpush: false, ...override })

  it('既知のイベントを通す', () => {
    expect(scUpdateNotifySetting.safeParse(setting({})).success).toBe(true)
  })

  it('未知のイベントは弾く', () => {
    // DM_NOTIFY_EVENTS から生成しているので、対象を増やせば自動で追従する
    expect(scUpdateNotifySetting.safeParse(setting({ event: 'assigned' })).success).toBe(false)
  })

  it('チャネル通知だけのイベントは弾く(個人設定では表せない)', () => {
    expect(scUpdateNotifySetting.safeParse(setting({ event: 'ticket_created' })).success).toBe(false)
  })

  it('チャネルの指定漏れは弾く', () => {
    // 部分更新を許すとサーバー側に「未指定なら据え置き」の分岐が必要になるので全部必須にしている
    expect(scUpdateNotifySetting.safeParse({ event: 'mention', slack: true, webpush: true }).success).toBe(false)
    expect(scUpdateNotifySetting.safeParse({ event: 'mention', email: true, webpush: true }).success).toBe(false)
    expect(scUpdateNotifySetting.safeParse({ event: 'mention', email: true, slack: true }).success).toBe(false)
  })
})

describe('scUpdateNotifySettings: 一括保存はイベントごとにちょうど1件', () => {
  const all = DM_NOTIFY_EVENTS.map((event) => ({ event, email: true, slack: false, webpush: false }))

  it('全イベントそろっていれば通す', () => {
    expect(scUpdateNotifySettings.safeParse({ settings: all }).success).toBe(true)
  })

  it('空配列は弾く', () => {
    expect(scUpdateNotifySettings.safeParse({ settings: [] }).success).toBe(false)
  })

  it('一部のイベントだけは弾く', () => {
    expect(scUpdateNotifySettings.safeParse({ settings: all.slice(1) }).success).toBe(false)
  })

  it('同じイベントの重複は弾く(件数が合っていても)', () => {
    const duped = [all[0], ...all.slice(0, -1)]
    expect(duped).toHaveLength(all.length)
    expect(scUpdateNotifySettings.safeParse({ settings: duped }).success).toBe(false)
  })
})

describe('scWebPushSubscription: Web プッシュの購読', () => {
  const subscription = (override: object) => ({
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
    p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkTVHVBtE3P4',
    auth: 'k8JV6sjdbhAi5ZoLmB0Vsw',
    ...override,
  })

  it('ブラウザが返す形を通す', () => {
    expect(scWebPushSubscription.safeParse(subscription({})).success).toBe(true)
  })

  it('端末名は任意', () => {
    expect(scWebPushSubscription.safeParse(subscription({ label: 'Mac / Chrome' })).success).toBe(true)
  })

  it('エンドポイントが URL でなければ弾く', () => {
    expect(scWebPushSubscription.safeParse(subscription({ endpoint: 'not-a-url' })).success).toBe(false)
  })

  it('鍵が base64url でなければ弾く', () => {
    // 標準 base64 の `+` `/` `=` は base64url では使わない
    expect(scWebPushSubscription.safeParse(subscription({ p256dh: 'BEl62iUY+gUivxIkv/69yViE=' })).success).toBe(false)
    expect(scWebPushSubscription.safeParse(subscription({ auth: '' })).success).toBe(false)
  })
})

describe('scSetBoardNotifySetting: ボードのチャネル通知', () => {
  const setting = (override: object) => ({ id: boardId, slackChannelId: 'C0123ABCD', events: [], ...override })

  it('空文字は「通知しない」として通す(Server Action 側で null へ正規化する)', () => {
    expect(scSetBoardNotifySetting.safeParse(setting({ slackChannelId: '' })).success).toBe(true)
  })

  it('チャンネルIDを通す', () => {
    expect(scSetBoardNotifySetting.safeParse(setting({})).success).toBe(true)
  })

  it('チャンネル名やユーザーIDは弾く', () => {
    // 実在の確認は一覧との突き合わせで行うが、明らかに宛先の種類が違うものは入口で落とす
    expect(scSetBoardNotifySetting.safeParse(setting({ slackChannelId: '#general' })).success).toBe(false)
    expect(scSetBoardNotifySetting.safeParse(setting({ slackChannelId: 'U0123ABCD' })).success).toBe(false)
  })

  it('チャネル通知を持つイベントを通す', () => {
    expect(scSetBoardNotifySetting.safeParse(setting({ events: ['ticket_created', 'agent_run'] })).success).toBe(true)
  })

  it('DM だけのイベントは弾く(チャンネルへ出せない)', () => {
    // CHANNEL_NOTIFY_EVENTS から生成しているので、対象を増やせば自動で追従する
    expect(scSetBoardNotifySetting.safeParse(setting({ events: ['mention'] })).success).toBe(false)
  })

  it('イベントの指定漏れは弾く', () => {
    // 部分更新を許すとサーバー側に「未指定なら据え置き」の分岐が必要になるので必須にしている
    expect(scSetBoardNotifySetting.safeParse({ id: boardId, slackChannelId: 'C0123ABCD' }).success).toBe(false)
  })
})

describe('scUpdateDashboard: レイアウトの大きさに上限がある', () => {
  const layout = (left: (string | null)[], right: (string | null)[] = []) => ({ layout: { left, right } })

  it('既定レイアウトの形(各列10枠・リンクウィジェットのID)は受け付ける', () => {
    const left = ['my_tickets', 'link:019eef64-6cc1-78f1-8f50-1ef869860001', ...Array(8).fill(null)]
    expect(scUpdateDashboard.safeParse(layout(left, Array(10).fill(null))).success).toBe(true)
  })

  it('上限ちょうどまでは受け付ける', () => {
    const column = Array(DASHBOARD_COLUMN_MAX).fill('x'.repeat(DASHBOARD_WIDGET_ID_MAX))
    expect(scUpdateDashboard.safeParse(layout(column, column)).success).toBe(true)
  })

  it.each([
    ['left', layout(Array(DASHBOARD_COLUMN_MAX + 1).fill(null))],
    ['right', layout([], Array(DASHBOARD_COLUMN_MAX + 1).fill(null))],
  ])('%s の枠数が上限を超えると拒否する', (_, input) => {
    expect(scUpdateDashboard.safeParse(input).success).toBe(false)
  })

  it('ウィジェットIDが上限の長さを超えると拒否する', () => {
    expect(scUpdateDashboard.safeParse(layout(['x'.repeat(DASHBOARD_WIDGET_ID_MAX + 1)])).success).toBe(false)
  })
})

describe('scCreateLinkWidget: リンクは http(s) だけ', () => {
  const input = (url: string) => ({ name: 'リンク', url, description: '' })

  it.each(['https://example.com', 'http://intranet.local/path'])('%s は受け付ける', (url) => {
    expect(scCreateLinkWidget.safeParse(input(url)).success).toBe(true)
  })

  it.each(['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com'])('%s は拒否する', (url) => {
    expect(scCreateLinkWidget.safeParse(input(url)).success).toBe(false)
  })

  it.each([
    ['https://example.com', true],
    ['javascript:alert(1)', false],
  ])('更新でも同じ制約: %s', (url, ok) => {
    const update = { id: '019eef64-6cc1-78f1-8f50-1ef869860001', ...input(url) }
    expect(scUpdateLinkWidget.safeParse(update).success).toBe(ok)
  })
})
