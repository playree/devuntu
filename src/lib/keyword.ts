/** キーワード検索の語の分解と、語を含む条件(チケット・Wiki・ボードノートで共通) */

/** AND で結合するキーワードの上限 */
const MAX_KEYWORDS = 5

/**
 * キーワードを AND 結合する語に分解する。
 * `%` `_` `\` も語に残るので、LIKE / ILIKE になる条件には `escapeLike` を通して渡す。
 * 全角の記号は区切りにする。半角にして残すと、本文に全角で書かれたものに当たらなくなるため
 */
export const splitKeywords = (raw: string, max: number = MAX_KEYWORDS): string[] =>
  raw
    .replace(/[％＿＼]/g, ' ')
    .normalize('NFKC')
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .slice(0, max)

/**
 * LIKE / ILIKE のパターンに埋め込む語をエスケープし、`%` `_` `\` を文字どおりに一致させる。
 * Prisma の `contains` / `startsWith` / `endsWith` と、`mode: 'insensitive'` の `equals`(ILIKE になる)も
 * ワイルドカードをエスケープしないので、これを通す。エスケープ文字は PostgreSQL の既定(`\`)
 */
export const escapeLike = (text: string): string => text.replace(/[\\%_]/g, '\\$&')

// エディタは ASCII 記号の直前のバックスラッシュを重ね、単語内以外の _ をエスケープする。
const editorSpelling = (text: string) =>
  text
    .replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\')
    .replace(/(?<![\p{L}\p{N}_])_+|(?<!_)_+(?![\p{L}\p{N}_])/gu, (run) => run.replaceAll('_', '\\_'))

/**
 * 部分一致では検索語の外側に文字が続くか分からない。
 * 両端の _ について、空白に接する場合と文字に接する場合を独立に試す(最大4通り)。
 */
export const markdownSpellings = (word: string): string[] => {
  const spellings = [word]
  if (!word.includes('_') && !word.includes('\\')) {
    return spellings
  }
  for (const before of word.startsWith('_') ? [' ', 'a'] : [' ']) {
    for (const after of word.endsWith('_') ? [' ', 'a'] : [' ']) {
      const saved = editorSpelling(before + word + after).slice(1, -1)
      if (!spellings.some((spelling) => saved.includes(spelling))) {
        spellings.push(saved)
      }
    }
  }
  return spellings
}

/** 語を文字どおりに含む(大文字小文字を問わない) */
export const containsWord = (word: string) => ({ contains: escapeLike(word), mode: 'insensitive' as const })

/** 本文(Markdown)が語を含む条件。いずれかを満たせばよい */
export const contentContainsWord = (word: string) =>
  markdownSpellings(word).map((spelling) => ({ content: containsWord(spelling) }))
