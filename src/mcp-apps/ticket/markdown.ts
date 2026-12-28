/**
 * 本文とコメントの Markdown の解析(DOM に依存しない)
 *
 * 本文はほかの利用者も書けるので、描いてよい種類だけの木に変える。生の HTML は書かれた文字のまま残し、
 * リンクと画像は `http:` / `https:` だけにする。HTML の文字列を経由しないので、サニタイズに頼らない
 */

import { resolveMarkdownReferences } from '@/lib/markdown-reference'
import { convertMarkdown, type Mdast } from '../common/markdown-ast'
import { toHttpUrl } from '../common/url'

export type MarkdownTag =
  | 'p'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'blockquote'
  | 'ul'
  | 'ol'
  | 'li'
  | 'pre'
  | 'code'
  | 'em'
  | 'strong'
  | 'br'
  | 'hr'
  | 'table'
  | 'tr'
  | 'th'
  | 'td'

export type MarkdownNode =
  | string
  | { type: 'element'; tag: MarkdownTag; children: MarkdownNode[]; start?: number }
  | { type: 'link'; url: string; label: string }
  | { type: 'image'; url: string; alt: string }

/** これより深い入れ子は、書かれた文字のまま出す(再帰が深くなりすぎないように) */
const MAX_DEPTH = 40

const HEADINGS = ['h2', 'h3', 'h4', 'h5', 'h6', 'h6'] as const

const element = (tag: MarkdownTag, children: MarkdownNode[] = []): MarkdownNode => ({ type: 'element', tag, children })

const collect = <T>(nodes: MarkdownNode[], pick: (node: MarkdownNode) => T[]): T[] =>
  nodes.flatMap((node) => [
    ...pick(node),
    ...(typeof node === 'object' && node.type === 'element' ? collect(node.children, pick) : []),
  ])

/**
 * `<img>` だけでできた HTML の、画像の場所と代替テキスト。Devuntu のエディタは、大きさを変えた画像をこの形で保存する。
 * ほかの属性は捨てる。`<img>` のほかに何かあれば、画像とはみなさない
 */
const htmlImagesOf = (html: string): { src: string; alt: string }[] => {
  if (!/^(?:\s*<img\s[^<>]*>)+\s*$/i.test(html)) {
    return []
  }
  const images = (html.match(/<img\s[^<>]*>/gi) ?? []).map((tag) => {
    // 値を省略可にして、値の無い長い名前も 1 回で読み進める(必須にすると、1 文字ずつずらして読み直す)
    const attributes = [...tag.matchAll(/([^\s=<>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)]
    const valueOf = (name: string) => {
      const attribute = attributes.find(
        ([, key, double, single]) => key.toLowerCase() === name && (double ?? single) !== undefined,
      )
      return (attribute?.[2] ?? attribute?.[3])?.replaceAll('&quot;', '"').replaceAll('&amp;', '&')
    }
    return { src: valueOf('src'), alt: valueOf('alt') ?? '' }
  })
  return images.every((image): image is { src: string; alt: string } => image.src !== undefined) ? images : []
}

/** 文に直接書かれた URL。日本語の文が続いても URL に含めないよう、ASCII の文字だけにする。`,` などで並べた次の URL の手前で止める */
const BARE_URL = /(?<![a-z0-9])https?:\/\/[a-z0-9[](?:(?![,;]https?:\/\/)[\w\-.~:/?#[\]@!$&'()*+,;=%])*/gi

/** 文の区切りとして URL の直後に書かれた記号と、対になっていない閉じ括弧を除く */
const trimUrl = (url: string): string => {
  const countOf = (char: string) => url.split(char).length - 1
  const surplus = new Map([
    [')', countOf(')') - countOf('(')],
    [']', countOf(']') - countOf('[')],
  ])
  let end = url.length
  for (; end > 0; end--) {
    const last = url[end - 1]
    const rest = surplus.get(last) ?? 0
    if (rest > 0) {
      surplus.set(last, rest - 1)
    } else if (!/[.,:;!?'*_~]/.test(last)) {
      break
    }
  }
  return url.slice(0, end)
}

/**
 * 文の中の URL をリンクにする(Devuntu の画面と同じ)。リンクの文字の中では、リンクを組み立てる側が文字に戻す。
 * 途中で切れたと分かる URL は、別のページを開かないよう文字のまま残す:
 * - `/` か `=` の後に日本語などの文字が続くもの(`…/wiki/日本`)
 * - 強調などとして読まれた記号が続くもの(`…/__init__.py`)。`isCut` は、`text` の直後に文の続きがあるか
 */
const linkUrls = (text: string, origin: string, isCut: boolean): MarkdownNode[] => {
  const nodes: MarkdownNode[] = []
  let end = 0
  for (const { 0: matched, index } of text.matchAll(BARE_URL)) {
    const next = index + matched.length
    if (next === text.length ? isCut : /[/=]$/.test(matched) && /^[\p{L}\p{N}]/u.test(text.slice(next, next + 2))) {
      continue
    }
    const label = trimUrl(matched)
    const url = toHttpUrl(label, origin)
    if (url) {
      nodes.push(text.slice(end, index), { type: 'link', url, label })
      end = index + label.length
    }
  }
  return [...nodes, text.slice(end)].filter((node) => node !== '')
}

const toNodes = (root: Mdast, source: string, origin: string): MarkdownNode[] => {
  const references = resolveMarkdownReferences(root)

  const sourceOf = ({ position }: Mdast) => source.slice(position?.start.offset, position?.end.offset)

  const urlOf = (node: Mdast) => toHttpUrl(references.get(node)?.url ?? node.url ?? '', origin)

  const convertImage = (node: Mdast): MarkdownNode => {
    const url = urlOf(node)
    return url ? { type: 'image', url, alt: node.alt ?? '' } : sourceOf(node)
  }

  const convertAll = (nodes: Mdast[] | undefined, depth: number, isBlock: boolean): MarkdownNode[] =>
    (nodes ?? []).flatMap((node, index, { [index + 1]: next }) => convert(node, depth + 1, isBlock, next))

  const isLineBreak = ({ type, value }: Mdast) => type === 'break' || (type === 'html' && /^<br\b/i.test(value ?? ''))

  const convert = (node: Mdast, depth: number, isBlock: boolean, next?: Mdast): MarkdownNode[] => {
    /** ブロックの位置にある文字は段落にする */
    const plain = (text: string) => [isBlock ? element('p', [text]) : text]
    if (depth > MAX_DEPTH) {
      return plain(sourceOf(node))
    }
    const inline = () => convertAll(node.children, depth, false)
    const blocks = () => convertAll(node.children, depth, true)

    switch (node.type) {
      case 'text':
        return linkUrls(node.value ?? '', origin, next !== undefined && !isLineBreak(next))
      case 'paragraph':
        return [element('p', inline())]
      case 'heading':
        return [element(HEADINGS[(node.depth ?? 1) - 1], inline())]
      case 'emphasis':
        return [element('em', inline())]
      case 'strong':
        return [element('strong', inline())]
      case 'inlineCode':
        return [element('code', [node.value ?? ''])]
      case 'code':
        return [element('pre', [element('code', [node.value ?? ''])])]
      case 'break':
        return [element('br')]
      case 'thematicBreak':
        return [element('hr')]
      case 'blockquote':
        return [element('blockquote', blocks())]
      case 'list':
        return node.ordered
          ? [{ type: 'element', tag: 'ol', children: blocks(), start: node.start ?? 1 }]
          : [element('ul', blocks())]
      case 'listItem':
        return [element('li', blocks())]
      case 'table':
        return [
          element(
            'table',
            (node.children ?? []).map((row, index) =>
              element(
                'tr',
                (row.children ?? []).map((cell) =>
                  element(index === 0 ? 'th' : 'td', convertAll(cell.children, depth, false)),
                ),
              ),
            ),
          ),
        ]
      case 'link':
      case 'linkReference': {
        const url = urlOf(node)
        const children = inline()
        if (!url) {
          return children
        }
        // 画像は押すと画像を読み込むので、リンクは画像の後に分けて出す
        const images = collect(children, (child) =>
          typeof child === 'object' && child.type === 'image' ? [child] : [],
        )
        const label = collect(children, (child) =>
          typeof child === 'string' ? [child] : child.type === 'link' ? [child.label] : [],
        ).join('')
        const alt = images.map((image) => image.alt).join(' ')
        return [...images, { type: 'link', url, label: label.trim() || alt.trim() || url }]
      }
      case 'image':
      case 'imageReference':
        return [convertImage(node)]
      case 'definition':
        return []
      case 'html': {
        const sources = htmlImagesOf(node.value ?? '')
        const images = sources.flatMap(({ src, alt }): MarkdownNode[] => {
          const url = toHttpUrl(src, origin)
          return url ? [{ type: 'image', url, alt }] : []
        })
        // 読めない場所の画像が混ざっていたら、その記述が消えないよう、まとめて文字のまま出す
        if (images.length > 0 && images.length === sources.length) {
          return isBlock ? [element('p', images)] : images
        }
        return plain(sourceOf(node))
      }
      default:
        // 脚注など
        return plain(sourceOf(node))
    }
  }

  return convertAll(root.children, 0, true)
}

/** 解析できない本文は、書かれた文字のまま出す */
export const parseMarkdown = (source: string, origin: string): MarkdownNode[] =>
  convertMarkdown(source, (root) => toNodes(root, source, origin)) ?? [element('p', [source])]
