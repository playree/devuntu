/** 列挙値の Chip。色の意味は Devuntu の画面(`ticket-options.ts` / `ticket-link-chip.tsx`)に揃える */

import type { AgentTaskState, PullRequestState, TicketPriority, TicketStatus } from '@/generated/prisma/enums'
import type { CiStatus } from '@/lib/git/git'
import { el } from '../common/dom'
import type { TextKey } from '../common/text'

type Color = 'default' | 'accent' | 'warning' | 'success' | 'danger'
type ChipMap<K extends string> = Record<K, { key: TextKey; color: Color }>

const status: ChipMap<TicketStatus> = {
  backlog: { key: 'status_backlog', color: 'default' },
  todo: { key: 'status_todo', color: 'accent' },
  doing: { key: 'status_doing', color: 'warning' },
  done: { key: 'status_done', color: 'success' },
}

const priority: ChipMap<TicketPriority> = {
  urgent: { key: 'priority_urgent', color: 'danger' },
  high: { key: 'priority_high', color: 'warning' },
  medium: { key: 'priority_medium', color: 'accent' },
  low: { key: 'priority_low', color: 'default' },
}

const agentState: ChipMap<AgentTaskState | 'waiting'> = {
  queued: { key: 'agent_state_queued', color: 'default' },
  running: { key: 'agent_state_running', color: 'accent' },
  planned: { key: 'agent_state_planned', color: 'warning' },
  done: { key: 'agent_state_done', color: 'success' },
  failed: { key: 'agent_state_failed', color: 'danger' },
  skipped: { key: 'agent_state_skipped', color: 'default' },
  waiting: { key: 'agent_state_waiting', color: 'default' },
}

const prState: ChipMap<PullRequestState> = {
  open: { key: 'pr_state_open', color: 'success' },
  draft: { key: 'pr_state_draft', color: 'default' },
  merged: { key: 'pr_state_merged', color: 'accent' },
  closed: { key: 'pr_state_closed', color: 'danger' },
}

const ci: ChipMap<CiStatus> = {
  pending: { key: 'ci_status_pending', color: 'warning' },
  success: { key: 'ci_status_success', color: 'success' },
  failure: { key: 'ci_status_failure', color: 'danger' },
  cancelled: { key: 'ci_status_cancelled', color: 'default' },
}

const commentType: ChipMap<'plan' | 'report' | 'announcement'> = {
  plan: { key: 'comment_type_plan', color: 'accent' },
  report: { key: 'comment_type_report', color: 'success' },
  announcement: { key: 'comment_type_announcement', color: 'warning' },
}

const MAPS = { status, priority, agentState, prState, ci, commentType }
export type ChipKind = keyof typeof MAPS

/** 値の表示名と色。画面より新しい Devuntu が足した値は、値のまま既定の色で出す */
export const chipOf = (kind: ChipKind, value: string, text: (key: TextKey) => string) => {
  const map: Partial<ChipMap<string>> = MAPS[kind]
  const item = Object.hasOwn(map, value) ? map[value] : undefined
  return { label: item ? text(item.key) : value, color: item?.color ?? 'default' }
}

/** 値が無ければ出さない */
export const chip = (kind: ChipKind, value: string | null | undefined, text: (key: TextKey) => string) => {
  if (!value) {
    return undefined
  }
  const { label, color } = chipOf(kind, value, text)
  return el('span', { class: `chip ${color}` }, label)
}
