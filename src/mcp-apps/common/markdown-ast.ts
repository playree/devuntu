/** Markdown の解析の入口(DOM に依存しない) */

import type { MdastLike } from '@/lib/markdown-reference'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote'
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table'
import { gfmFootnote } from 'micromark-extension-gfm-footnote'
import { gfmTable } from 'micromark-extension-gfm-table'
import { hasTooComplexText, hasTooManyBlocks } from './markdown-limit'

export type Mdast = MdastLike & {
  children?: Mdast[]
  value?: string
  alt?: string | null
  depth?: number
  ordered?: boolean | null
  start?: number | null
  position?: { start: { offset?: number }; end: { offset?: number } }
}

/** 文の中の記法。無効にすると、ブロックに分けるだけの軽い解析になる */
const TEXT_CONSTRUCTS = [
  'attention',
  'autolink',
  'characterEscape',
  'characterReference',
  'codeText',
  'gfmFootnoteCall',
  'gfmPotentialFootnoteCall',
  'hardBreakEscape',
  'htmlText',
  'labelEnd',
  'labelStartImage',
  'labelStartLink',
]

const parse = (source: string, disabled: string[] = []) =>
  fromMarkdown(source, {
    // 脚注は、描かなくても読む。読まないと `[^1]: …` がリンクの定義とみなされる
    extensions: [gfmTable(), gfmFootnote(), { disable: { null: disabled } }],
    mdastExtensions: [gfmTableFromMarkdown(), gfmFootnoteFromMarkdown()],
  }) as Mdast

/** 解析した木を `convert` で変える。画面が固まるほど複雑な本文と、変えられなかった本文は undefined */
export const convertMarkdown = <T>(source: string, convert: (root: Mdast) => T): T | undefined => {
  if (hasTooManyBlocks(source)) {
    return undefined
  }
  try {
    // コードブロックかどうかを行の見た目で決めると、解析と食い違った所が制限の抜け道になるので、解析の結果で見分ける
    return hasTooComplexText(parse(source, TEXT_CONSTRUCTS), source) ? undefined : convert(parse(source))
  } catch {
    // 入れ子が極端に深いと、解析や変換の再帰でスタックが足りなくなる
    return undefined
  }
}
