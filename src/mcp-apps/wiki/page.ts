/** Wiki のページ(`get_wiki_page` の結果) */

import { wikiSpacePath } from '@/lib/wiki/wiki-rule'
import { button, el } from '../common/dom'
import { formatDateTime } from '../common/format'
import { urlOfCall } from '../common/url'
import type { ViewContext } from '../common/view'
import type { WikiPage, WikiPageLink } from './data'
import { createWikiDocument } from './document'

export const createPage = (page: WikiPage, context: ViewContext): HTMLElement => {
  const { ref, space, title, type, breadcrumbs, children, tags, content, section, updatedAt, updatedByName } = page
  const { text, timeZone, origin } = context

  const pageLink = ({ ref: target, title: name }: WikiPageLink) => {
    const call = { name: 'get_wiki_page', arguments: { ref: target } }
    const label = name || target
    return context.canCallTool
      ? button({ class: 'link' }, () => context.open(call), label)
      : context.link(urlOfCall(origin, call), label)
  }

  const crumbs = [
    // スペースのトップはページではないので、画面の中では開けない
    space && context.link(new URL(wikiSpacePath(space.key), origin).toString(), space.name || space.key),
    ...(breadcrumbs ?? []).map(pageLink),
  ].filter((crumb) => crumb !== undefined)

  return el(
    'article',
    {},
    el(
      'section',
      {},
      crumbs.length > 0 &&
        el(
          'div',
          { class: 'row crumbs' },
          ...crumbs.flatMap((crumb, i) => (i ? [el('span', {}, '›'), crumb] : [crumb])),
        ),
      el('h1', { class: 'title', title }, title || ref),
      el(
        'div',
        { class: 'row muted' },
        type === 'design_doc' && el('span', { class: 'chip accent' }, text('wiki_page_type_design_doc')),
        ...(tags ?? []).map((tag) => el('span', {}, `#${tag}`)),
        updatedAt !== undefined &&
          el(
            'span',
            {},
            [`${text('updated_at')}: ${formatDateTime(updatedAt, timeZone)}`, updatedByName].filter(Boolean).join(' '),
          ),
      ),
      section !== undefined &&
        el(
          'div',
          { class: 'section-only' },
          text('section_only').replace('{name}', () => section),
        ),
    ),
    content !== undefined && el('section', {}, content ? createWikiDocument(page, context) : '-'),
    children?.length
      ? el(
          'section',
          {},
          el('h2', { class: 'heading' }, text('wiki_child_pages')),
          el('ul', { class: 'rows' }, ...children.map((child) => el('li', {}, pageLink(child)))),
        )
      : undefined,
  )
}
