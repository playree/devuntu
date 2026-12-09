/**
 * プロセス内の EventEmitter で受ける合図の待ち(サーバー専用)
 *
 * 合図は DB を読み直す間隔を縮めるための最適化で、届かなくても `timeoutMs` で必ず戻る。
 * 呼び出し側はここを「読み直しの待ち」として扱える(`command-signal.ts` / `ticket-event-signal.ts`)
 */

import type { EventEmitter } from 'node:events'

/** 合図・タイムアウト・中断のいずれか早い方まで待つ */
export const waitForSignal = (
  emitter: EventEmitter,
  channel: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }

    const done = () => {
      clearTimeout(timer)
      emitter.off(channel, done)
      signal.removeEventListener('abort', done)
      resolve()
    }

    const timer = setTimeout(done, timeoutMs)
    // Node の終了を妨げない
    timer.unref?.()
    emitter.once(channel, done)
    signal.addEventListener('abort', done, { once: true })
  })
