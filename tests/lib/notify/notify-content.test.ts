/**
 * 通知の文面の単体テスト
 *
 * イベントを足しても配信側が変わらないことを支えているのがこの層なので、
 * 「何が載るか」と「リンク先がどこか」をイベントごとに固定する。
 */

import { buildNotifyContent } from '@/lib/notify/notify-content'
import { AGENT_RUN_NOTIFY_STATES, type NotifyPayload } from '@/lib/notify/notify-payload'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/server-utils', () => ({
  makeUrl: (path: string) => new URL(path, 'https://devuntu.example.com'),
}))

const ticketRef = {
  ticketId: '0198c0de-0000-7000-8000-000000000001',
  boardId: '0198c0de-0000-7000-8000-0000000000b1',
  displayId: 'ABC-42',
  ticketTitle: 'ログイン画面のレイアウト崩れ',
}

const mention = (override: Partial<NotifyPayload<'mention'>> = {}): NotifyPayload<'mention'> => ({
  ...ticketRef,
  fromName: 'テストユーザー',
  ...override,
})

const assigned = (override: Partial<NotifyPayload<'ticket_assigned'>> = {}): NotifyPayload<'ticket_assigned'> => ({
  ...ticketRef,
  fromName: 'テストユーザー',
  assigneeName: '担当になった人',
  ...override,
})

const changed = (override: Partial<NotifyPayload<'ticket_created'>> = {}): NotifyPayload<'ticket_created'> => ({
  ...ticketRef,
  fromName: 'テストユーザー',
  ...override,
})

const mergeHeld = (override: Partial<NotifyPayload<'ticket_merge_held'>> = {}): NotifyPayload<'ticket_merge_held'> => ({
  ...ticketRef,
  pullRequest: 'owner/repo#12',
  unmetCount: 2,
  ...override,
})

const due = (override: Partial<NotifyPayload<'ticket_due'>> = {}): NotifyPayload<'ticket_due'> => ({
  ...ticketRef,
  kind: 'day_before',
  dueDate: '2026-10-20',
  ...override,
})

const announcement = (override: Partial<NotifyPayload<'announcement'>> = {}): NotifyPayload<'announcement'> => ({
  ...ticketRef,
  commentId: 'comment-1',
  fromName: 'テストユーザー',
  excerpt: 'v1.0.0\n• 機能A',
  ...override,
})

const startedAt = new Date('2026-08-25T00:00:00Z')

const agentRun = (override: Partial<NotifyPayload<'agent_run'>> = {}): NotifyPayload<'agent_run'> => ({
  ...ticketRef,
  runId: 'run1',
  agentName: 'テストエージェント',
  action: 'execute',
  status: 'succeeded',
  startedAt,
  finishedAt: new Date(startedAt.getTime() + 90_000),
  ...override,
})

describe('buildNotifyContent: 見出しは表示IDとチケット名', () => {
  it('mention', () => {
    expect(buildNotifyContent('mention', mention(), 'ja', 'dm').subject).toBe('[ABC-42] ログイン画面のレイアウト崩れ')
  })

  it('agent_run', () => {
    expect(buildNotifyContent('agent_run', agentRun(), null, 'dm').subject).toBe(
      '[ABC-42] ログイン画面のレイアウト崩れ',
    )
  })

  it('ticket_assigned', () => {
    expect(buildNotifyContent('ticket_assigned', assigned(), 'ja', 'dm').subject).toBe(
      '[ABC-42] ログイン画面のレイアウト崩れ',
    )
  })
})

describe('buildNotifyContent: ticket_assigned', () => {
  it('短縮URLへリンクする', () => {
    expect(buildNotifyContent('ticket_assigned', assigned(), 'ja', 'dm').url).toBe(
      'https://devuntu.example.com/t/ABC-42',
    )
  })

  it('DM は本人へ送るので「あなたを」と書ける', () => {
    const { body } = buildNotifyContent('ticket_assigned', assigned(), 'ja', 'dm')
    expect(body).toContain('テストユーザー')
    expect(body, 'DM に担当者の名前は出さない(読んでいる本人なので)').not.toContain('担当になった人')
  })

  it('チャンネルは第三者が読むので担当者の名前を出す', () => {
    const { body } = buildNotifyContent('ticket_assigned', assigned(), null, 'channel')
    expect(body).toContain('テストユーザー')
    expect(body).toContain('担当になった人')
  })

  it('抜粋は持たない(担当変更に引用する本文が無い)', () => {
    expect(buildNotifyContent('ticket_assigned', assigned(), 'ja', 'dm')).not.toHaveProperty('excerpt')
  })
})

describe('buildNotifyContent: ticket_created / ticket_completed', () => {
  for (const event of ['ticket_created', 'ticket_completed'] as const) {
    it(`${event}: 短縮URLへリンクし、操作した人の名前を出す`, () => {
      const content = buildNotifyContent(event, changed(), null, 'channel')
      expect(content.subject).toBe('[ABC-42] ログイン画面のレイアウト崩れ')
      expect(content.url).toBe('https://devuntu.example.com/t/ABC-42')
      expect(content.body).toContain('テストユーザー')
    })

    it(`${event}: 作成と完了で文面を出し分ける`, () => {
      const created = buildNotifyContent('ticket_created', changed(), null, 'channel').body
      const completed = buildNotifyContent('ticket_completed', changed(), null, 'channel').body
      expect(created).not.toBe(completed)
    })
  }
})

describe('buildNotifyContent: ticket_created の担当者', () => {
  it('作成と同時に付けた担当者がいれば、作成の文面に担当者の名前を出す', () => {
    const { body } = buildNotifyContent('ticket_created', changed({ assigneeName: '担当になった人' }), 'ja', 'channel')
    expect(body).toBe('テストユーザーさんが担当になった人さんを担当者にしてチケットを作成しました')
  })

  it('担当者がいなければ作成だけの文面にする', () => {
    const { body } = buildNotifyContent('ticket_created', changed(), 'ja', 'channel')
    expect(body).toBe('テストユーザーさんがチケットを作成しました')
  })
})

describe('buildNotifyContent: ticket_merge_held', () => {
  it('短縮URLへリンクし、PR / MR と未達の受け入れ条件の件数を出す', () => {
    const content = buildNotifyContent('ticket_merge_held', mergeHeld(), 'ja', 'dm')
    expect(content.subject).toBe('[ABC-42] ログイン画面のレイアウト崩れ')
    expect(content.url).toBe('https://devuntu.example.com/t/ABC-42')
    expect(content.body).toBe(
      'PR / MR owner/repo#12 は完了しましたが、未達の受け入れ条件が 2 件あるため完了にしていません',
    )
  })
})

describe('buildNotifyContent: ticket_due', () => {
  it('短縮URLへリンクし、前日 / 当日で文面を分けて期日を出す', () => {
    const before = buildNotifyContent('ticket_due', due(), 'ja', 'dm')
    expect(before.subject).toBe('[ABC-42] ログイン画面のレイアウト崩れ')
    expect(before.url).toBe('https://devuntu.example.com/t/ABC-42')
    expect(before.body).toBe('明日(2026-10-20)が期日です')
    expect(buildNotifyContent('ticket_due', due({ kind: 'due_day' }), 'ja', 'dm').body).toBe(
      '今日(2026-10-20)が期日です',
    )
  })
})

describe('buildNotifyContent: announcement', () => {
  it('アナウンスしたコメントの位置へリンクし、改行を残した本文を抜粋に出す', () => {
    const content = buildNotifyContent('announcement', announcement(), 'ja', 'channel')
    expect(content.subject).toBe('[ABC-42] ログイン画面のレイアウト崩れ')
    expect(content.url).toBe('https://devuntu.example.com/t/ABC-42#comment-comment-1')
    expect(content.body).toBe('テストユーザーさんがアナウンスしました')
    expect(content.excerpt).toBe('v1.0.0\n• 機能A')
  })
})

const wikiAnnouncement = (
  override: Partial<NotifyPayload<'wiki_announcement'>> = {},
): NotifyPayload<'wiki_announcement'> => ({
  spaceId: 'space-1',
  spaceKey: 'NEWS',
  pageId: 'page-1',
  pageNumber: 12,
  pageTitle: '年末年始の休業について',
  kind: 'published',
  fromName: 'テストユーザー',
  excerpt: '12/29〜1/3 は休業です',
  ...override,
})

describe('buildNotifyContent: チケットの通知に共通の項目', () => {
  it.each([
    ['mention', mention()],
    ['ticket_assigned', assigned()],
    ['ticket_created', changed()],
    ['ticket_merge_held', mergeHeld()],
    ['ticket_due', due()],
    ['announcement', announcement()],
  ] as const)('%s はチケット ID をまとめキーにし、リンクの文言は「チケットを開く」', (event, payload) => {
    const content = buildNotifyContent(event, payload as never, 'ja', 'dm')
    expect(content.tag).toBe(ticketRef.ticketId)
    expect(content.openLabel).toBe('チケットを開く')
  })
})

describe('buildNotifyContent: wiki_announcement', () => {
  it('見出しはページ指定(KEY/番号)、リンク先はページ、リンクの文言は「ページを開く」', () => {
    const content = buildNotifyContent('wiki_announcement', wikiAnnouncement(), 'ja', 'channel')
    expect(content.subject).toBe('[NEWS/12] 年末年始の休業について')
    expect(content.url).toBe('https://devuntu.example.com/wiki/NEWS/12')
    expect(content.body).toBe('テストユーザーさんがアナウンスを公開しました')
    expect(content.excerpt).toBe('12/29〜1/3 は休業です')
    expect(content.openLabel).toBe('ページを開く')
    expect(content.tag, '同じページの通知を端末上で畳む').toBe('wiki:page-1')
  })

  it('更新のお知らせは初回と文面を分ける', () => {
    const published = buildNotifyContent('wiki_announcement', wikiAnnouncement(), 'ja', 'channel').body
    const updated = buildNotifyContent('wiki_announcement', wikiAnnouncement({ kind: 'updated' }), 'ja', 'channel').body
    expect(updated).toBe('テストユーザーさんがアナウンスを更新しました')
    expect(updated).not.toBe(published)
  })

  it('抜粋が無ければ持たせない', () => {
    expect(
      buildNotifyContent('wiki_announcement', wikiAnnouncement({ excerpt: undefined }), 'ja', 'channel'),
    ).not.toHaveProperty('excerpt')
  })

  it('一言は文面に続けて出し、本文は抜粋に出す', () => {
    const content = buildNotifyContent(
      'wiki_announcement',
      wikiAnnouncement({ message: '日付を修正しました' }),
      'ja',
      'channel',
    )
    expect(content.body).toBe('テストユーザーさんがアナウンスを公開しました\n日付を修正しました')
    expect(content.excerpt).toBe('12/29〜1/3 は休業です')
  })

  it('markdown があれば渡す(旧形式の行には無い)', () => {
    expect(
      buildNotifyContent('wiki_announcement', wikiAnnouncement({ markdown: '## 見出し' }), 'ja', 'channel').markdown,
    ).toBe('## 見出し')
    expect(buildNotifyContent('wiki_announcement', wikiAnnouncement(), 'ja', 'channel')).not.toHaveProperty('markdown')
  })

  it('メンションがあれば Slack のメンションとして渡す(付けない行・旧形式の行には無い)', () => {
    expect(
      buildNotifyContent('wiki_announcement', wikiAnnouncement({ mention: 'channel' }), 'ja', 'channel').slackMention,
    ).toBe('channel')
    expect(buildNotifyContent('wiki_announcement', wikiAnnouncement(), 'ja', 'channel')).not.toHaveProperty(
      'slackMention',
    )
  })

  it('一言を分ける前に投入された行(一言が抜粋に入っている)は、抜粋をそのまま出す', () => {
    const content = buildNotifyContent(
      'wiki_announcement',
      wikiAnnouncement({ excerpt: '日付を修正しました' }),
      'ja',
      'channel',
    )
    expect(content.body).toBe('テストユーザーさんがアナウンスを公開しました')
    expect(content.excerpt).toBe('日付を修正しました')
  })
})

describe('buildNotifyContent: mention', () => {
  it('チケット本文のメンションは短縮URLへリンクする', () => {
    expect(buildNotifyContent('mention', mention(), 'ja', 'dm').url).toBe('https://devuntu.example.com/t/ABC-42')
  })

  it('コメント経由はコメントの位置までフラグメントを付ける', () => {
    const { url } = buildNotifyContent('mention', mention({ commentId: 'comment-1' }), 'ja', 'dm')
    expect(url).toBe('https://devuntu.example.com/t/ABC-42#comment-comment-1')
  })

  it('本文にメンションした人の名前が入る', () => {
    expect(buildNotifyContent('mention', mention(), 'ja', 'dm').body).toContain('テストユーザー')
  })

  it('コメント経由と本文とで文面を出し分ける', () => {
    const body = buildNotifyContent('mention', mention(), 'ja', 'dm').body
    const commentBody = buildNotifyContent('mention', mention({ commentId: 'comment-1' }), 'ja', 'dm').body
    expect(commentBody).not.toBe(body)
  })

  it('抜粋があれば持たせ、無ければ持たせない(呼び出し側が引用行を出さずに済む)', () => {
    expect(buildNotifyContent('mention', mention({ excerpt: 'iOS だけで再現' }), 'ja', 'dm').excerpt).toBe(
      'iOS だけで再現',
    )
    expect(buildNotifyContent('mention', mention(), 'ja', 'dm')).not.toHaveProperty('excerpt')
  })
})

describe('buildNotifyContent: agent_run', () => {
  it('短縮URLではなくチケット詳細へリンクする(短縮URLはボードメンバーしか辿れない)', () => {
    expect(buildNotifyContent('agent_run', agentRun(), null, 'dm').url).toBe(
      'https://devuntu.example.com/tickets/0198c0de-0000-7000-8000-000000000001',
    )
  })

  it('本文にエージェント名と所要時間が入る', () => {
    const { body } = buildNotifyContent('agent_run', agentRun(), null, 'dm')
    expect(body).toContain('テストエージェント')
    expect(body, '所要時間は実行履歴と同じ mm:ss').toContain('01:30')
  })

  it('実行後の状態から次にすることを示す', () => {
    const body = (state: NotifyPayload<'agent_run'>['state']) =>
      buildNotifyContent('agent_run', agentRun({ state }), 'ja', 'dm').body
    expect(body('planned')).toContain('プランを投稿')
    expect(body('done')).toContain('承認・差し戻し')
    expect(body('failed')).toContain('失敗')
    expect(body('skipped')).toContain('見送り')
  })

  it('状態を持たない旧形式の行は結果だけを伝える', () => {
    expect(buildNotifyContent('agent_run', agentRun(), 'ja', 'dm').body).toContain('成功')
  })
})

describe('buildNotifyContent: ロケール', () => {
  for (const locale of ['ja', 'en', null] as const) {
    it(`${locale ?? '既定'}: 未置換のプレースホルダが残らない`, () => {
      for (const content of [
        buildNotifyContent('mention', mention({ commentId: 'comment-1' }), locale, 'dm'),
        buildNotifyContent('agent_run', agentRun(), locale, 'channel'),
        ...AGENT_RUN_NOTIFY_STATES.map((state) => buildNotifyContent('agent_run', agentRun({ state }), locale, 'dm')),
        buildNotifyContent('ticket_assigned', assigned(), locale, 'dm'),
        buildNotifyContent('ticket_assigned', assigned(), locale, 'channel'),
        buildNotifyContent('ticket_created', changed(), locale, 'channel'),
        buildNotifyContent('ticket_completed', changed(), locale, 'channel'),
        buildNotifyContent('ticket_merge_held', mergeHeld(), locale, 'dm'),
        buildNotifyContent('ticket_due', due(), locale, 'dm'),
        buildNotifyContent('ticket_due', due({ kind: 'due_day' }), locale, 'dm'),
        buildNotifyContent('announcement', announcement(), locale, 'channel'),
        buildNotifyContent('wiki_announcement', wikiAnnouncement(), locale, 'channel'),
        buildNotifyContent('wiki_announcement', wikiAnnouncement({ kind: 'updated' }), locale, 'channel'),
      ]) {
        expect(content.subject).not.toMatch(/\$\{/)
        expect(content.body).not.toMatch(/\$\{/)
      }
    })
  }
})
