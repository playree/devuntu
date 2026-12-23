/**
 * 本文とコメントの Markdown の解析(DOM に依存しない)
 *
 * 本文はほかの利用者も書けるので、描いてよい種類だけの木に変える。生の HTML は書かれた文字のまま残し、
 * リンクと画像は `http:` / `https:` だけにする。HTML の文字列を経由しないので、サニタイズに頼らない
 */

import { resolveMarkdownReferences, type MdastLike } from '@/lib/markdown-reference'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote'
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table'
import { gfmFootnote } from 'micromark-extension-gfm-footnote'
import { gfmTable } from 'micromark-extension-gfm-table'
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

type Mdast = MdastLike & {
  children?: Mdast[]
  value?: string
  alt?: string | null
  depth?: number
  ordered?: boolean | null
  start?: number | null
  position?: { start: { offset?: number }; end: { offset?: number } }
}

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

/**
 * 解析の時間は、行頭の入れ子の記号・下線形式の見出し(次の行の `===` / `---`)・段落の中の強調や角括弧の数の
 * 2 乗で伸びる。画面が固まるほど多い本文は解析しない。段落の中は、`***` のように続く記号を 1 組とした数と、総数の両方で見る
 */
const MAX_LINE_MARKERS = 100
const MAX_UNDERLINES = 200
const MAX_PARAGRAPH_MARKER_RUNS = 1000
const MAX_PARAGRAPH_MARKERS = 2000

const countOf = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

const lineMarkersOf = (line: string) =>
  countOf(/^(?:[ \t]*(?:>|[-+*](?=[ \t])|\d{1,9}[.)](?=[ \t])))+/.exec(line)?.[0] ?? '', />|[-+*.)]/g)

const isTooComplex = (source: string): boolean => {
  const lines = source.split(/\r\n|\r|\n/)
  return (
    lines.some((line) => lineMarkersOf(line) > MAX_LINE_MARKERS) ||
    lines.filter((line) => /^[ \t>]*(?:=+|-+)[ \t]*$/.test(line)).length > MAX_UNDERLINES ||
    source
      .split(/\n[ \t]*\r?\n/)
      .some(
        (block) =>
          countOf(block, /[*_[\]]+/g) > MAX_PARAGRAPH_MARKER_RUNS || countOf(block, /[*_[\]]/g) > MAX_PARAGRAPH_MARKERS,
      )
  )
}

const convertMarkdown = (source: string, origin: string): MarkdownNode[] => {
  const root = fromMarkdown(source, {
    // 脚注は書かれた文字のまま出すが、読まないと `[^1]: …` がリンクの定義とみなされて本文から消える
    extensions: [gfmTable(), gfmFootnote()],
    mdastExtensions: [gfmTableFromMarkdown(), gfmFootnoteFromMarkdown()],
  }) as Mdast
  const references = resolveMarkdownReferences(root)

  const sourceOf = ({ position }: Mdast) => source.slice(position?.start.offset, position?.end.offset)

  const urlOf = (node: Mdast) => toHttpUrl(references.get(node)?.url ?? node.url ?? '', origin)

  const convertImage = (node: Mdast): MarkdownNode => {
    const url = urlOf(node)
    return url ? { type: 'image', url, alt: node.alt ?? '' } : sourceOf(node)
  }

  const convertAll = (nodes: Mdast[] | undefined, depth: number, isBlock: boolean): MarkdownNode[] =>
    (nodes ?? []).flatMap((node) => convert(node, depth + 1, isBlock))

  const convert = (node: Mdast, depth: number, isBlock: boolean): MarkdownNode[] => {
    /** ブロックの位置にある文字は段落にする */
    const plain = (text: string) => [isBlock ? element('p', [text]) : text]
    if (depth > MAX_DEPTH) {
      return plain(sourceOf(node))
    }
    const inline = () => convertAll(node.children, depth, false)
    const blocks = () => convertAll(node.children, depth, true)

    switch (node.type) {
      case 'text':
        return [node.value ?? '']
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
        const label = collect(children, (child) => (typeof child === 'string' ? [child] : [])).join('')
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

export const parseMarkdown = (source: string, origin: string): MarkdownNode[] => {
  if (isTooComplex(source)) {
    return [element('p', [source])]
  }
  try {
    return convertMarkdown(source, origin)
  } catch {
    // 入れ子が極端に深いと、解析の再帰でスタックが足りなくなる
    return [element('p', [source])]
  }
}
