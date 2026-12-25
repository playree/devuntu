/**
 * LIKE / ILIKE のパターンに埋め込む語をエスケープし、`%` `_` `\` を文字どおりに一致させる。
 * Prisma の `contains` / `startsWith` / `endsWith` と、`mode: 'insensitive'` の `equals`(ILIKE になる)も
 * ワイルドカードをエスケープしないので、これを通す。エスケープ文字は PostgreSQL の既定(`\`)
 */
export const escapeLike = (text: string): string => text.replace(/[\\%_]/g, '\\$&')
