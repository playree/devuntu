/** チケットのカードの、表示する値の選び方 */

import {
  AgentTaskState,
  PullRequestState,
  TicketCommentType,
  TicketPriority,
  TicketStatus,
} from '@/generated/prisma/enums'
import { CI_STATUSES } from '@/lib/git/git'
import { en as localeEn } from '@/locale/lang-en'
import { ja as localeJa } from '@/locale/lang-ja'
import { textOf, type Lang, type TextKey } from '@/mcp-apps/common/text'
import { chipOf, type ChipKind } from '@/mcp-apps/ticket/chip'
import { agentStateOf, isFoldedComment, isTicket, latestComments } from '@/mcp-apps/ticket/data'
import { describe, expect, it } from 'vitest'

const VALUES: Record<ChipKind, readonly string[]> = {
  status: Object.values(TicketStatus),
  priority: Object.values(TicketPriority),
  agentState: [...Object.values(AgentTaskState), 'waiting'],
  prState: Object.values(PullRequestState),
  ci: CI_STATUSES,
  commentType: Object.values(TicketCommentType),
}

const PREFIX: Record<ChipKind, string> = {
  status: 'status',
  priority: 'priority',
  agentState: 'agent_state',
  prState: 'pr_state',
  ci: 'ci_status',
  commentType: 'comment_type',
}

const LOCALES = { ja: localeJa, en: localeEn } as Record<Lang, Record<string, string>>

describe('Chip', () => {
  it.each(['ja', 'en'] as const)('列挙値の文言が Devuntu の画面と同じ(%s)', (lang) => {
    for (const kind of Object.keys(VALUES) as ChipKind[]) {
      for (const value of VALUES[kind]) {
        const { label } = chipOf(kind, value, (key) => textOf(lang, key))
        expect(label, `${kind} ${value}`).toBe(LOCALES[lang][`${PREFIX[kind]}_${value}`])
      }
    }
  })

  it('知らない値は、値のまま既定の色で出す', () => {
    for (const value of ['paused', 'constructor', '__proto__']) {
      expect(chipOf('status', value, (key) => key)).toEqual({ label: value, color: 'default' })
    }
  })
})

describe('文言', () => {
  it.each(['ja', 'en'] as const)('Devuntu の画面と同じものを指す文言が揃っている(%s)', (lang) => {
    const keys: TextKey[] = [
      'assignee',
      'due_date',
      'overdue',
      'completed_at',
      'private',
      'updated_at',
      'acceptance_criteria',
      'criterion_agent_met',
      'criterion_agent_unmet',
      'criterion_self_report',
      'parent_ticket',
      'child_tickets',
      'related_tickets',
      'ticket_links',
      'comment',
      'wiki_page_type_design_doc',
      'wiki_child_pages',
    ]
    for (const key of keys) {
      expect(textOf(lang, key), key).toBe(LOCALES[lang][key])
    }
  })
})

describe('コメント', () => {
  const comments = (count: number) => Array.from({ length: count }, (_, i) => ({ id: String(i + 1), content: '' }))

  it('古い順の全件から、新しい順に 5 件を選ぶ', () => {
    expect(latestComments(comments(7)).map(({ id }) => id)).toEqual(['7', '6', '5', '4', '3'])
    expect(latestComments(comments(2)).map(({ id }) => id)).toEqual(['2', '1'])
    expect(latestComments([])).toEqual([])
  })

  it('プランと報告だけを畳む', () => {
    const folded = [null, undefined, 'plan', 'report', 'announcement'].filter((type) =>
      isFoldedComment({ id: '1', content: '', type }),
    )
    expect(folded).toEqual(['plan', 'report'])
  })
})

describe('エージェントの処理状態', () => {
  const agent = { displayId: 'ABC-1', status: 'doing', agentMode: 'plan', agentState: null, waitingForSiblings: false }

  it.each([
    ['未着手は処理待ち', {}, 'queued'],
    ['処理中', { agentState: 'running' }, 'running'],
    ['兄弟を待っている', { waitingForSiblings: true }, 'waiting'],
    ['着手済みなら順番待ちにしない', { agentState: 'running', waitingForSiblings: true }, 'running'],
    ['任せていない', { agentMode: null }, undefined],
    ['完了している', { status: 'done', agentState: 'done' }, undefined],
    ['担当が人', { agentMode: undefined, agentState: undefined }, undefined],
  ])('%s', (_, override, expected) => {
    expect(agentStateOf({ ...agent, ...override })).toBe(expected)
  })
})

describe('isTicket', () => {
  it('表示 ID があれば、ほかの項目が無くても受け取る', () => {
    expect(isTicket({ displayId: 'ABC-1' })).toBe(true)
    expect([null, 'x', {}, { ref: 'DOCS/1' }, { displayId: 1 }].some(isTicket)).toBe(false)
  })
})
