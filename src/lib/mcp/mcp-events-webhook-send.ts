/**
 * MCP Events の Webhook の署名と送信(サーバー専用)
 *
 * 署名は Standard Webhooks(HMAC-SHA256)。送信は SDK の `nodeWebhookSender` に任せる。
 * 名前解決した先が非公開のアドレスなら繋がず、確かめたアドレスにだけ繋ぎ、リダイレクトは追わない。
 * SDK の Events の API は experimental なので、使うのはこのファイルだけにする。
 */

import type { WebhookSender } from '@modelcontextprotocol/server/ext/events'
import { nodeWebhookSender } from '@modelcontextprotocol/server/ext/events/node'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const SECRET_PREFIX = 'whsec_'
const SECRET_MIN_BYTES = 24
const SECRET_MAX_BYTES = 64

export type WebhookFailure =
  'connection_refused' | 'timeout' | 'tls_error' | 'http_4xx' | 'http_5xx' | 'challenge_failed'

/** `whsec_` に続く base64 の鍵。長さや形式が仕様に合わなければ null */
const decodeSecret = (secret: string): Buffer | null => {
  const encoded = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : ''
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    return null
  }
  const key = Buffer.from(encoded, 'base64')
  // Buffer.from は読めない部分を黙って捨てるので、戻して同じになるかで確かめる
  return key.toString('base64').replace(/=+$/, '') === encoded.replace(/=+$/, '') &&
    key.length >= SECRET_MIN_BYTES &&
    key.length <= SECRET_MAX_BYTES
    ? key
    : null
}

export const isValidWebhookSecret = (secret: string): boolean => decodeSecret(secret) !== null

/** 送信先として受け付ける URL の形か。解決先のアドレスは送信のたびに送信側が確かめる */
export const isAllowedWebhookUrl = (raw: string): boolean => {
  if (!URL.canParse(raw)) {
    return false
  }
  const url = new URL(raw)
  return url.protocol === 'https:' && !url.username && !url.password && !raw.includes('#')
}

/** 鍵の数だけ署名を並べる(入れ替えの間は新旧どちらの鍵でも検証できる) */
export const signWebhook = (secrets: string[], id: string, timestamp: number, body: string): string =>
  secrets
    .flatMap((secret) => decodeSecret(secret) ?? [])
    .map((key) => `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`)
    .join(' ')

/**
 * 1 つの購読に送る 1 件のイベントの ID。`webhook-id` と body の `eventId` の両方に使う。
 *
 * Beta 仕様は `webhook-id` を購読ごとに一意にするよう求め、ChatGPT は body の `eventId` と同じ値を求める。
 * 購読とイベントの両方から作れば両立し、再送や送り直しでも同じ値になる
 */
export const webhookEventId = (subscriptionId: string, eventId: string): string =>
  `msg_${createHash('sha256').update(`${subscriptionId}.${eventId}`).digest('hex').slice(0, 32)}`

type WebhookTarget = { subscriptionId: string; url: string; secrets: string[] }

type PostResult = { status: number; body: string } | { error: 'connection_refused' | 'timeout' | 'tls_error' }

const post = (
  { subscriptionId, url, secrets }: WebhookTarget,
  webhookId: string,
  payload: unknown,
  send: WebhookSender,
): Promise<PostResult> => {
  // 署名した文字列と送る文字列を一致させるため、直列化は 1 回だけにする
  const body = JSON.stringify(payload)
  const timestamp = Math.floor(Date.now() / 1000)
  return send({
    url,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(body)),
      'webhook-id': webhookId,
      'webhook-timestamp': String(timestamp),
      'webhook-signature': signWebhook(secrets, webhookId, timestamp, body),
      'X-MCP-Subscription-Id': subscriptionId,
    },
    body,
    trusted: false,
    signal: new AbortController().signal,
  })
}

const isSuccess = (status: number) => status >= 200 && status < 300

/** 失敗の分類。応答の中身は出さない(任意の URL の応答を覗く手段にしない) */
const failureOf = (result: PostResult): WebhookFailure =>
  'error' in result ? result.error : result.status >= 500 ? 'http_5xx' : 'http_4xx'

export type WebhookDelivery =
  | { ok: true }
  /** `retryable` が false なら送り直しても受け取られない。`rejected` は、受け取る側が要らないと答えたもの(410) */
  | { ok: false; retryable: boolean; rejected: boolean; reason: WebhookFailure }

/** 1 回だけ送る。再送は呼び出し側が決める */
export const sendWebhook = async (
  target: WebhookTarget,
  webhookId: string,
  payload: unknown,
  send: WebhookSender = nodeWebhookSender(),
): Promise<WebhookDelivery> => {
  const result = await post(target, webhookId, payload, send)
  if (!('error' in result) && isSuccess(result.status)) {
    return { ok: true }
  }
  const status = 'error' in result ? null : result.status
  return {
    ok: false,
    retryable: status !== 410 && status !== 413,
    rejected: status === 410,
    reason: failureOf(result),
  }
}

/** 制御用のメッセージの ID */
export const controlWebhookId = (type: 'verification' | 'terminated'): string =>
  `msg_${type}_${randomBytes(16).toString('hex')}`

const challengeOf = (body: string): string | null => {
  try {
    const parsed: unknown = JSON.parse(body)
    const challenge = (parsed as { challenge?: unknown } | null)?.challenge
    return typeof challenge === 'string' ? challenge : null
  } catch {
    return null
  }
}

/** 送信先が受け取る意思を確かめる(他人の URL を登録して送りつけるのを防ぐ)。失敗ならその分類を返す */
export const verifyWebhookEndpoint = async (
  target: WebhookTarget,
  send: WebhookSender = nodeWebhookSender(),
): Promise<WebhookFailure | null> => {
  const challenge = randomBytes(32).toString('base64url')
  const result = await post(target, controlWebhookId('verification'), { type: 'verification', challenge }, send)
  if ('error' in result || result.status >= 400) {
    return failureOf(result)
  }
  const answered = Buffer.from((isSuccess(result.status) && challengeOf(result.body)) || '')
  const expected = Buffer.from(challenge)
  return answered.length === expected.length && timingSafeEqual(answered, expected) ? null : 'challenge_failed'
}
