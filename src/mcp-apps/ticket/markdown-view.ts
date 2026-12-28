import { el } from '../common/dom'
import type { ViewContext } from '../common/view-context'
import { parseMarkdown, type MarkdownNode } from './markdown'

/** 解析の結果。再読み込みなどで描き直すたびに、同じ本文を解析し直さない */
const parsed = new Map<string, MarkdownNode[]>()
const MAX_PARSED = 50

const parse = (source: string, origin: string): MarkdownNode[] => {
  const nodes = parsed.get(source) ?? parseMarkdown(source, origin)
  if (!parsed.has(source) && parsed.size >= MAX_PARSED) {
    parsed.clear()
  }
  parsed.set(source, nodes)
  return nodes
}

/** 本文とコメントの Markdown を描く */
export const createMarkdown = (source: string, { origin, link, image }: ViewContext): HTMLElement => {
  const render = (node: MarkdownNode): Node | string => {
    if (typeof node === 'string') {
      return node
    }
    switch (node.type) {
      case 'link':
        return link(node.url, node.label)
      case 'image':
        return image(node.url, node.alt)
      case 'element': {
        const element = el(node.tag, {}, ...node.children.map(render))
        if (element instanceof HTMLOListElement && node.start !== undefined) {
          element.start = node.start
        }
        // 幅の広い表は、画面ではなく表だけを横にスクロールさせる
        return node.tag === 'table' ? el('div', { class: 'table' }, element) : element
      }
    }
  }
  return el('div', { class: 'markdown' }, ...parse(source, origin).map(render))
}
