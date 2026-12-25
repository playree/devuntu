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
