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
import { waitForSignal } from '../signal-wait'

const CHANNEL = 'ticket-event'

/**
 * instrumentation から起動するワーカーとリクエストの処理は、同じプロセスでも別々にモジュールが評価されうる。
 * どちらからも同じ emitter に届くよう globalThis に置く
 */
const shared = globalThis as typeof globalThis & { __devuntuTicketEventEmitter?: EventEmitter }
const emitter = (shared.__devuntuTicketEventEmitter ??= new EventEmitter())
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

/** イベントの合図を待つ(`waitForSignal`) */
export const waitForTicketEvents = (timeoutMs: number, signal: AbortSignal): Promise<void> =>
  waitForSignal(emitter, CHANNEL, timeoutMs, signal)

/** イベントの合図のたびに呼ばせる(Webhook の配送ワーカー用) */
export const onTicketEvents = (listener: () => void): void => {
  emitter.on(CHANNEL, listener)
}
