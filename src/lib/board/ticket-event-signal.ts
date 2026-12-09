/**
 * チケットのイベントが増えたことを購読ストリームへ知らせる合図(サーバー専用)
 *
 * **これは最適化であって、正しさの担保ではない。** 購読側は DB を定期的に読むだけで完全に動作し、
 * この合図は配信の遅れを読み直しの間隔から数msへ縮めるためだけにある。
 *
 * NOTE: プロセス内の EventEmitter なので、水平スケールすると別インスタンスのストリームには届かない。
 *       届かなくても読み直しが拾うので、配信が最大で読み直しの間隔ぶん遅れるだけ。
 *       共有が必要になったら PostgreSQL の LISTEN/NOTIFY などへこのファイルだけを差し替える
 *       (`command-signal.ts` と同じ扱い)。
 */

import { after } from 'next/server'
import { EventEmitter } from 'node:events'

const CHANNEL = 'ticket-event'

const emitter = new EventEmitter()
// 購読ストリームの数だけ待ち手が付くので、既定の10件では警告が出る
emitter.setMaxListeners(0)

/**
 * イベントを記録したことを知らせる。記録と同じトランザクションの中から呼ぶので、合図はレスポンス後(コミット後)に出す。
 * リクエスト文脈の外(定期処理など)では `after()` が使えないので出さない(読み直しが拾う)
 */
export const signalTicketEvents = (): void => {
  try {
    after(() => {
      emitter.emit(CHANNEL)
    })
  } catch {
    // リクエスト文脈の外
  }
}

/**
 * 合図・タイムアウト・中断のいずれか早い方まで待つ。
 * 合図が来なくても必ず `timeoutMs` で戻るので、呼び出し側はここを「読み直しの待ち」として扱える
 */
export const waitForTicketEvents = (timeoutMs: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }

    const done = () => {
      clearTimeout(timer)
      emitter.off(CHANNEL, done)
      signal.removeEventListener('abort', done)
      resolve()
    }

    const timer = setTimeout(done, timeoutMs)
    // Node の終了を妨げない
    timer.unref?.()
    emitter.once(CHANNEL, done)
    signal.addEventListener('abort', done, { once: true })
  })
