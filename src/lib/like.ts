/**
 * LIKE / ILIKE のパターンに埋め込む語をエスケープし、`%` `_` `\` を文字どおりに一致させる。
 * Prisma の `contains` / `startsWith` / `endsWith` と、`mode: 'insensitive'` の `equals`(ILIKE になる)も
 * ワイルドカードをエスケープしないので、これを通す。エスケープ文字は PostgreSQL の既定(`\`)
 */
export const escapeLike = (text: string): string => text.replace(/[\\%_]/g, '\\$&')

/**
 * Markdown の本文から語を探すときの、本文での書かれ方。
 * 画面のエディタは、語の端の `_` を `\_` にして保存する(`__dirname` は `\_\_dirname`、`get_ticket` はそのまま)ので、
 * 元の語の部分一致では当たらないときだけ、その形も返す
 */
export const markdownSpellings = (word: string): string[] => {
  const escaped = word.replace(/(?<![\p{L}\p{N}_])_+|_+(?![\p{L}\p{N}_])/gu, (run) => run.replaceAll('_', '\\_'))
  return escaped.includes(word) ? [word] : [word, escaped]
}
