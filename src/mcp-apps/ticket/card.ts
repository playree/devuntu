/** チケットのカード(`get_ticket` の結果) */

import { ticketLinkLabel } from '@/lib/git/git'
import { PRIVATE_BOARD_NAME } from '@/lib/ticket/ticket-id'
import { button, el } from '../common/dom'
import { formatDate, formatDateTime, isOverdue } from '../common/format'
import { urlOfCall } from '../common/url'
import type { ViewContext } from '../common/view'
import { chip } from './chip'
import {
  agentStateOf,
  isFoldedComment,
  latestComments,
  type ArtifactLink,
  type Criterion,
  type RelatedTicket,
  type Ticket,
  type TicketComment,
} from './data'
import { createMarkdown } from './markdown-view'

/** 畳んだ本文の高さ(文字の大きさに対する倍率)。行の高さ 1.5 で 12 行分。`style.css` の `.fold` と揃える */
const FOLD_EM = 18

/** 利用者が開いた所。再読み込みやテーマの変更で描き直しても、開いたままにする */
const opened = new Set<string>()

const setOpened = (key: string, isOpen: boolean) => {
  if (isOpen) {
    opened.add(key)
  } else {
    opened.delete(key)
  }
}

/** 長い本文を先頭だけにして、続きを開けるようにする */
const foldable = (key: string, content: HTMLElement, { text }: ViewContext): HTMLElement => {
  const box = el('div', { class: 'fold' }, content)
  const toggle = button({ class: 'link' }, () => {
    setOpened(key, !opened.has(key))
    update()
  })
  const show = (isOpen: boolean) => {
    box.classList.toggle('open', isOpen)
    toggle.textContent = text(isOpen ? 'fold' : 'read_more')
    toggle.ariaExpanded = String(isOpen)
  }
  const update = () => {
    show(opened.has(key))
    toggle.hidden = content.offsetHeight <= parseFloat(getComputedStyle(box).fontSize) * FOLD_EM + 1
  }
  // 開いていたものを畳んだ高さで作ると、描き直しのたびに読んでいた位置が失われる
  show(opened.has(key))
  toggle.hidden = !opened.has(key)
  box.addEventListener('focusin', ({ target }) => {
    if (opened.has(key) || !(target instanceof HTMLElement)) {
      return
    }
    if (target.getBoundingClientRect().bottom > box.getBoundingClientRect().bottom) {
      setOpened(key, true)
      update()
      target.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
  })
  // 画面に入れるまで高さが分からず、画像が後から入って伸びることもある
  new ResizeObserver(update).observe(content)
  return el('div', {}, box, toggle)
}

/** 押すと開く欄。中身は最初に開いたときに作る */
const details = (key: string, summary: (Node | string | undefined)[], build: () => Node): HTMLElement => {
  const element = el('details', {}, el('summary', {}, ...summary))
  let isBuilt = false
  const fill = () => {
    if (!isBuilt) {
      isBuilt = true
      element.append(build())
    }
  }
  if (opened.has(key)) {
    fill()
    element.open = true
  }
  element.addEventListener('toggle', () => {
    setOpened(key, element.open)
    if (element.open) {
      fill()
    }
  })
  return element
}

const section = (heading: string, ...children: (Node | undefined)[]) =>
  el('section', {}, el('h2', {}, heading), ...children)

const listSection = <T>(heading: string, items: T[] | undefined, render: (item: T) => Node) =>
  items?.length
    ? section(heading, el('ul', { class: 'rows' }, ...items.map((item) => el('li', {}, render(item)))))
    : undefined

const field = (label: string, ...value: (Node | string | undefined)[]) =>
  el('span', { class: 'field' }, el('span', { class: 'muted' }, `${label}: `), ...value)

export const createCard = (ticket: Ticket, context: ViewContext): HTMLElement => {
  const { displayId, boardName, title, content, status, priority, dueDate, completedAt, tags, assigneeName } = ticket
  const { updatedAt, acceptanceCriteria, parent, children, childProgress, related, links, comments } = ticket
  const { text, timeZone, origin } = context
  const keyOf = (name: string) => `${displayId}/${name}`

  const relatedRow = ({ displayId: ticketId, title: name, status: state }: RelatedTicket) => {
    const call = { name: 'get_ticket', arguments: { ticketId } }
    const label = [ticketId, name].filter(Boolean).join(' ')
    return el(
      'div',
      { class: 'row related' },
      chip('status', state, text),
      context.canCallTool
        ? button({ class: 'link' }, () => context.open(call), label)
        : context.link(urlOfCall(origin, call), label),
    )
  }

  const criterionRow = ({ id, text: name, checked, agentMet, agentEvidence }: Criterion) => {
    const result =
      typeof agentMet === 'boolean'
        ? `${text('criterion_self_report')}: ${text(agentMet ? 'criterion_agent_met' : 'criterion_agent_unmet')}`
        : undefined
    return el(
      'div',
      { class: 'criterion' },
      el(
        'span',
        {
          class: checked ? 'check checked' : 'check',
          role: 'img',
          'aria-label': text(checked ? 'checked' : 'unchecked'),
        },
        checked ? '☑' : '☐',
      ),
      el(
        'div',
        {},
        name,
        result &&
          (agentEvidence
            ? details(keyOf(`criterion/${id}`), [result], () => el('div', { class: 'evidence' }, agentEvidence))
            : el('div', { class: 'muted' }, result)),
      ),
    )
  }

  const linkRow = (link: ArtifactLink) =>
    el(
      'div',
      { class: 'row' },
      context.link(link.url, [ticketLinkLabel(link), link.title].filter(Boolean).join(' ')),
      chip('prState', link.prState, text),
      chip('ci', link.ci, text),
    )

  const commentRow = (comment: TicketComment) => {
    const head = [
      chip('commentType', comment.type, text),
      el('span', {}, comment.authorName || '-'),
      el('span', { class: 'muted' }, formatDateTime(comment.createdAt, timeZone)),
    ]
    const key = keyOf(`comment/${comment.id}`)
    const body = () => createMarkdown(comment.content, context)
    return isFoldedComment(comment)
      ? details(key, head, body)
      : el('div', {}, el('div', { class: 'row' }, ...head), foldable(key, body(), context))
  }

  const agentState = agentStateOf(ticket)
  const checkedCount = acceptanceCriteria?.filter(({ checked }) => checked).length
  const shownComments = latestComments(comments ?? [])
  const isMoreComments = shownComments.length < (comments?.length ?? 0)

  return el(
    'article',
    {},
    el(
      'section',
      {},
      el(
        'div',
        { class: 'muted' },
        [displayId, boardName === PRIVATE_BOARD_NAME ? text('private') : boardName].filter(Boolean).join(' · '),
      ),
      title !== undefined && el('h1', { class: 'title', title }, title),
      el(
        'div',
        { class: 'row' },
        chip('status', status, text),
        chip('priority', priority, text),
        assigneeName !== undefined &&
          field(text('assignee'), assigneeName || '-', agentState && ' ', chip('agentState', agentState, text)),
        // 完了したチケットで見たいのは期日ではなく完了日時なので、かんばんと同じく置き換える
        completedAt
          ? field(text('completed_at'), formatDateTime(completedAt, timeZone))
          : dueDate !== undefined &&
              field(
                text('due_date'),
                isOverdue(dueDate, timeZone)
                  ? el('strong', { class: 'overdue' }, `${formatDate(dueDate)} (${text('overdue')})`)
                  : formatDate(dueDate),
              ),
        updatedAt !== undefined && field(text('updated_at'), formatDateTime(updatedAt, timeZone)),
      ),
      tags?.length ? el('div', { class: 'row muted' }, ...tags.map((tag) => el('span', {}, `#${tag}`))) : undefined,
    ),
    content !== undefined &&
      el('section', {}, content ? foldable(keyOf('content'), createMarkdown(content, context), context) : '-'),
    listSection(
      `${text('acceptance_criteria')} ${checkedCount}/${acceptanceCriteria?.length}`,
      acceptanceCriteria,
      criterionRow,
    ),
    listSection(text('parent_ticket'), parent ? [parent] : [], relatedRow),
    listSection(
      [text('child_tickets'), childProgress && `${childProgress.done}/${childProgress.total}`]
        .filter(Boolean)
        .join(' '),
      children,
      relatedRow,
    ),
    listSection(text('related_tickets'), related, relatedRow),
    listSection(text('ticket_links'), links, linkRow),
    comments?.length
      ? section(
          [
            `${text('comment')} ${comments.length}`,
            isMoreComments && `(${text('latest_comments').replace('{n}', String(shownComments.length))})`,
          ]
            .filter(Boolean)
            .join(' '),
          el('ul', { class: 'rows comments' }, ...shownComments.map((comment) => el('li', {}, commentRow(comment)))),
          isMoreComments
            ? context.link(
                ticket.shortUrl ?? urlOfCall(origin, { name: 'get_ticket', arguments: { ticketId: displayId } }),
                text('more_comments'),
              )
            : undefined,
        )
      : undefined,
  )
}
