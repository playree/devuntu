/**
 * MCP Events の Webhook 配送ワーカーの起動(サーバー専用)
 *
 * イベントが記録された合図ですぐに回し、合図の無いもの(リクエスト文脈の外での記録・別インスタンスでの記録)と
 * 再送は定期実行で拾う。多重に走っても、購読ごとに確保してから送るので同じイベントを並行して送らない。
 */

import { envu } from '../env-util'
import { onTicketEvents } from '../ticket-event/ticket-event-signal'
import { createWorkerLoop } from '../worker-loop'
import { isMcpEventWebhookBusy, runMcpEventWebhookDispatch } from './mcp-events-webhook-dispatch'

const TICK_MS = 3_000

const loop = createWorkerLoop({
  name: 'mcp-events-webhook',
  run: () => runMcpEventWebhookDispatch(),
  failedMessage: 'mcp webhook dispatch failed',
  intervalMs: TICK_MS,
  rerunPending: true,
  isEnabled: () => envu.server.MCP_EVENTS_WEBHOOK_ENABLED,
  isBusy: isMcpEventWebhookBusy,
  onStart: (tick) => onTicketEvents(() => void tick()),
})

/** 定期実行を開始する。サーバーインスタンスの起動時に1度だけ呼ぶ */
export const startMcpEventsWebhookWorker = loop.start
