/** `get_wiki_page` の結果のうち画面が使う項目と、本文のリンクの振り分け(DOM に依存しない) */

import { parseWikiPageRef, WIKI_TOP_PATH, wikiPageRef } from '@/lib/wiki/wiki-rule'
import { toHttpUrl } from '../common/url'

export type WikiPageLink = { ref: string; title?: string }

/** 会話に保存された古い結果や、画面より新しい Devuntu の結果も届くので、`ref` のほかは無いことがある */
export type WikiPage = {
  ref: string
  url?: string
  space?: { key: string; name?: string }
  title?: string
  type?: string
  /** 空なら項目ごと無い */
  breadcrumbs?: WikiPageLink[]
  children?: WikiPageLink[]
  tags?: string[]
  content?: string
  /** 節を指定して呼んだときだけ項目がある。`content` もその節だけになる */
  section?: string
  updatedAt?: string
  updatedByName?: string
}

export const isWikiPage = (json: unknown): json is WikiPage => typeof (json as WikiPage | null)?.ref === 'string'

/** `ref` があれば Wiki のページ。画面の中で開ける */
export type WikiLink = { url: string; ref?: string }

/** 本文のリンク先。相対 URL はページの URL を基準にする。`http:` / `https:` でないものは undefined(開かない) */
export const wikiLinkOf = (href: string, pageUrl: string): WikiLink | undefined => {
  const url = toHttpUrl(href, pageUrl)
  if (!url) {
    return undefined
  }
  const { origin, pathname, search } = new URL(url)
  const prefix = `${WIKI_TOP_PATH}/`
  // クエリの付いたものは編集画面などを指すので、Devuntu で開く
  if (origin !== new URL(pageUrl).origin || search || !pathname.startsWith(prefix)) {
    return { url }
  }
  const page = parseWikiPageRef(pathname.slice(prefix.length).replace(/\/$/, ''))
  return page ? { url, ref: wikiPageRef(page) } : { url }
}

/** 代替の画像。`#` の後に元の `src` を持たせ、描いた後にどの画像かを見分ける */
const PLACEHOLDER =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='40'%3E" +
  "%3Crect width='120' height='40' fill='%23888' fill-opacity='.2'/%3E%3C/svg%3E#"

export const placeholderOf = (src: string): string => PLACEHOLDER + encodeURIComponent(src.toWellFormed())

/** 代替の画像なら元の `src` */
export const placeholderSrcOf = (src: string): string | undefined =>
  src.startsWith(PLACEHOLDER) ? decodeURIComponent(src.slice(PLACEHOLDER.length)) : undefined
