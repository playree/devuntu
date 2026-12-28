/** カードとかんばんで共通の、見出し付きの値 */

import { el } from '../common/dom'
import { formatDate, formatDateTime, isOverdue } from '../common/format'
import type { ViewContext } from '../common/view-context'
import type { Ticket } from './data'

export const field = (label: string, ...value: (Node | string | undefined)[]) =>
  el('span', { class: 'field' }, el('span', { class: 'muted' }, `${label}: `), ...value)

/** 期日。完了したチケットで見たいのは期日ではなく完了日時なので、Devuntu のかんばんと同じく置き換える */
export const dateField = (
  { completedAt, dueDate }: Pick<Ticket, 'completedAt' | 'dueDate'>,
  { text, timeZone }: ViewContext,
): HTMLElement | undefined => {
  if (completedAt) {
    return field(text('completed_at'), formatDateTime(completedAt, timeZone))
  }
  if (dueDate === undefined) {
    return undefined
  }
  return field(
    text('due_date'),
    isOverdue(dueDate, timeZone)
      ? el('strong', { class: 'overdue' }, `${formatDate(dueDate)} (${text('overdue')})`)
      : formatDate(dueDate),
  )
}
