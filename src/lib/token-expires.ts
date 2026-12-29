/**
 * 長期トークンの有効期限(クライアント / サーバー共用)
 *
 * エージェント用トークンとユーザー用 MCP トークンで同じ選択肢を使う。
 * フォームのバリデーションからも読むので、純粋な値と関数だけを置くこと。
 */

import { DAY_MS } from './day'

/** トークンの有効期限の選択肢。`none` は無期限、それ以外は発行日からの日数 */
export const TOKEN_EXPIRES = ['none', '30', '90', '180', '365'] as const
export type TokenExpires = (typeof TOKEN_EXPIRES)[number]

/** 選択肢を実際の有効期限へ変換する。無期限は null */
export const tokenExpiresAt = (value: TokenExpires, from: Date): Date | null =>
  value === 'none' ? null : new Date(from.getTime() + Number(value) * DAY_MS)

/** 最後に使われてからこの日数がたったトークンを「長期未使用」とみなす */
export const STALE_TOKEN_DAYS = 90

/** 長く使われていないか。一度も使われていなければ発行日から数える。期限切れはもう使えないので対象にしない */
export const isStaleToken = (
  { expiresAt, lastUsedAt, createdAt }: { expiresAt: Date | null; lastUsedAt: Date | null; createdAt: Date },
  now: Date,
): boolean =>
  !(expiresAt && expiresAt <= now) && now.getTime() - (lastUsedAt ?? createdAt).getTime() >= STALE_TOKEN_DAYS * DAY_MS
