/**
 * Slack への配信の単体テスト
 *
 * Slack API(`slack-server.ts`)は差し替え、宛先の決まり方と「何を載せるか」を検証する。
 * DM とチャンネルで同じ投稿処理を使うので、宛先の解決だけが分岐になる。
 */

import type { NotifyContent } from '@/lib/notify/notify-content'
import { deliverSlack } from '@/lib/notify/notify-slack'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({ account: ['findFirst'] }))
vi.mock('@/lib/slack/slack-server', () => ({ postSlackMessage: vi.fn(async () => 'ok') }))

const { prisma } = await import('@/lib/prisma')
const { postSlackMessage } = await import('@/lib/slack/slack-server')

const post = vi.mocked(postSlackMessage)
const findAccount = vi.mocked(prisma.account.findFirst)

const content = (override: Partial<NotifyContent> = {}): NotifyContent => ({
  subject: '[ABC-42] ログイン画面のレイアウト崩れ',
  body: 'テストエージェントが処理を終えました',
  url: 'https://devuntu.example.com/tickets/0198c0de-0000-7000-8000-000000000001',
  openLabel: 'チケットを開く',
  tag: '0198c0de-0000-7000-8000-000000000001',
  ...override,
})

/** 投稿されたペイロードのうち、通知バナーに出る text 部分 */
const postedText = () => (post.mock.calls[0]?.[1] as { text: string }).text

beforeEach(() => {
  vi.clearAllMocks()
  post.mockResolvedValue('ok')
})

describe('deliverSlack: 宛先の解決', () => {
  it('チャンネル宛はそのチャンネルIDへ投稿する', async () => {
    const outcome = await deliverSlack({
      userId: null,
      slackChannelId: 'C0123ABCD',
      content: content(),
    })
    expect(outcome).toBe('ok')
    expect(post).toHaveBeenCalledWith('C0123ABCD', expect.objectContaining({ text: expect.any(String) }))
  })

  it('DM 宛は連携済みの Slack ユーザーIDへ投稿する', async () => {
    findAccount.mockResolvedValue({ accountId: 'U0123ABCD' } as never)
    await deliverSlack({ userId: 'user-1', slackChannelId: null, content: content() })
    expect(post).toHaveBeenCalledWith('U0123ABCD', expect.anything())
  })

  it('連携が外れていれば送らず unlinked を返す(その配信だけ諦める)', async () => {
    findAccount.mockResolvedValue(null as never)
    const outcome = await deliverSlack({ userId: 'user-1', slackChannelId: null, content: content() })
    expect(outcome).toBe('unlinked')
    expect(post).not.toHaveBeenCalled()
  })

  it('チャンネルIDが指定されていればアカウントは引かない', async () => {
    await deliverSlack({ userId: 'user-1', slackChannelId: 'C0123ABCD', content: content() })
    expect(findAccount).not.toHaveBeenCalled()
  })
})

describe('deliverSlack: 送る内容', () => {
  it('見出しと本文を載せる', async () => {
    await deliverSlack({ userId: null, slackChannelId: 'C0123ABCD', content: content() })
    const text = postedText()
    expect(text).toContain('[ABC-42] ログイン画面のレイアウト崩れ')
    expect(text).toContain('テストエージェントが処理を終えました')
  })

  it('抜粋は引用として載せる', async () => {
    await deliverSlack({
      userId: null,
      slackChannelId: 'C0123ABCD',
      content: content({ excerpt: '原因を特定して修正した' }),
    })
    expect(postedText()).toContain('>原因を特定して修正した')
  })

  it('抜粋が無ければ引用行を出さない', async () => {
    await deliverSlack({ userId: null, slackChannelId: 'C0123ABCD', content: content() })
    expect(postedText()).not.toContain('\n>')
  })

  it('ボタンは文面のURLへリンクする', async () => {
    await deliverSlack({ userId: null, slackChannelId: 'C0123ABCD', content: content() })
    const { blocks } = post.mock.calls[0][1] as { blocks: { elements?: { url?: string }[] }[] }
    expect(blocks.at(-1)?.elements?.[0]?.url).toBe(
      'https://devuntu.example.com/tickets/0198c0de-0000-7000-8000-000000000001',
    )
  })

  it('ボタンの文言は文面の指定(チケットは「チケットを開く」、Wiki は「ページを開く」)を使う', async () => {
    const label = () => {
      const { blocks } = post.mock.calls.at(-1)?.[1] as { blocks: { elements?: { text?: { text: string } }[] }[] }
      return blocks.at(-1)?.elements?.[0]?.text?.text
    }
    await deliverSlack({ userId: null, slackChannelId: 'C0123ABCD', content: content() })
    expect(label()).toBe('チケットを開く')
    await deliverSlack({
      userId: null,
      slackChannelId: 'C0123ABCD',
      content: content({ openLabel: 'ページを開く' }),
    })
    expect(label()).toBe('ページを開く')
  })
})

describe('deliverSlack: markdown ブロックで送る本文', () => {
  const blockTypes = (message: unknown) => (message as { blocks: { type: string }[] }).blocks.map((block) => block.type)

  it('markdown があれば markdown ブロックで送り、抜粋の引用で組んだものを控えに渡す', async () => {
    await deliverSlack({
      userId: null,
      slackChannelId: 'C0123ABCD',
      content: content({ excerpt: '抜粋', markdown: '## 見出し' }),
    })
    expect(post).toHaveBeenCalledTimes(1)
    const [, message, fallback] = post.mock.calls[0]
    expect(blockTypes(message)).toEqual(['section', 'markdown', 'actions'])
    expect(blockTypes(fallback)).toEqual(['section', 'actions'])
    expect(JSON.stringify(fallback)).toContain('>抜粋')
  })

  it('一言と、控えの引用にある URL をリンクにする', async () => {
    await deliverSlack({
      userId: null,
      slackChannelId: 'C0123ABCD',
      content: content({
        body: '公開しました\nhttps://example.com/a を参照',
        excerpt: '手順 (https://example.com/b)',
        markdown: '[手順](https://example.com/b)',
      }),
    })
    const [, message, fallback] = post.mock.calls[0]
    for (const payload of [message, fallback]) {
      expect(JSON.stringify(payload?.blocks[0])).toContain('<https://example.com/a> を参照')
    }
    expect(JSON.stringify(fallback?.blocks[0])).toContain('>手順 (<https://example.com/b>)')
  })

  it('メンションは markdown で組んだものと控えの両方の先頭に付ける', async () => {
    await deliverSlack({
      userId: null,
      slackChannelId: 'C0123ABCD',
      content: content({ excerpt: '抜粋', markdown: '## 見出し', slackMention: 'here' }),
    })
    const [, message, fallback] = post.mock.calls[0]
    expect((message as { text: string }).text.startsWith('<!here> ')).toBe(true)
    expect((fallback as { text: string }).text.startsWith('<!here> ')).toBe(true)
    for (const payload of [message, fallback]) {
      expect(payload?.blocks[0]).toMatchObject({
        text: { type: 'mrkdwn', verbatim: true, text: expect.stringMatching(/^<!here> /) },
      })
    }
  })

  it('markdown が無ければ控えを渡さない', async () => {
    await deliverSlack({ userId: null, slackChannelId: 'C0123ABCD', content: content({ excerpt: '抜粋' }) })
    expect(post.mock.calls[0]).toHaveLength(2)
  })
})
