/**
 * 文字列の整形ユーティリティ
 *
 * ドメインに依存しない純粋関数のみを置く。
 */

/** UTF-16 の長さの上限まで先頭を取り、サロゲートペアの途中では切らない */
export const textPrefix = (text: string, max: number) =>
  text.slice(0, Math.max(0, max)).replace(/[\uD800-\uDBFF]$/u, '')

/** 上限を超える分を切り捨てる。末尾に省略記号を付けて途中で切れたことを示す */
export const truncate = (text: string, max: number) => (text.length <= max ? text : `${textPrefix(text, max - 1)}…`)
