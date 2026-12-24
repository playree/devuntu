/** Markdown の解析の入口(DOM に依存しない) */

import type { MdastLike } from '@/lib/markdown-reference'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote'
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table'
import { gfmFootnote } from 'micromark-extension-gfm-footnote'
import { gfmTable } from 'micromark-extension-gfm-table'
import { isTooComplex } from './markdown-limit'

export type Mdast = MdastLike & {
  children?: Mdast[]
  value?: string
  alt?: string | null
  depth?: number
  ordered?: boolean | null
  start?: number | null
  position?: { start: { offset?: number }; end: { offset?: number } }
}

/** 解析した木を `convert` で変える。画面が固まるほど複雑な本文と、変えられなかった本文は undefined */
export const convertMarkdown = <T>(source: string, convert: (root: Mdast) => T): T | undefined => {
  if (isTooComplex(source)) {
    return undefined
  }
  try {
    return convert(
      fromMarkdown(source, {
        // 脚注は、描かなくても読む。読まないと `[^1]: …` がリンクの定義とみなされる
        extensions: [gfmTable(), gfmFootnote()],
        mdastExtensions: [gfmTableFromMarkdown(), gfmFootnoteFromMarkdown()],
      }) as Mdast,
    )
  } catch {
    // 入れ子が極端に深いと、解析や変換の再帰でスタックが足りなくなる
    return undefined
  }
}
