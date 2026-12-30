/** MCP Events の Webhook の署名・送信先の確認・送信(mcp-events-webhook-send.ts) */

import {
  isAllowedWebhookUrl,
  isValidWebhookSecret,
  sendWebhook,
  verifyWebhookEndpoint,
  webhookEventId,
} from '@/lib/mcp/mcp-events-webhook-send'
import type { WebhookSender, WebhookSendRequest } from '@modelcontextprotocol/server/ext/events'
import { nodeWebhookSender } from '@modelcontextprotocol/server/ext/events/node'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, vi } from 'vitest'

const secretOf = (bytes: number, fill = 1) => `whsec_${Buffer.alloc(bytes, fill).toString('base64')}`
const SECRET = secretOf(32)
const OLD_SECRET = secretOf(32, 2)
const target = { subscriptionId: 'sub_1', url: 'https://receiver.example.com/cb', secrets: [SECRET] }

/** 受信側の検証(Standard Webhooks)。並んだ署名のどれかが合えばよい */
const verifies = ({ headers, body }: WebhookSendRequest, secret: string) => {
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64')
  const expected = createHmac('sha256', key)
    .update(`${headers['webhook-id']}.${headers['webhook-timestamp']}.${body}`)
    .digest('base64')
  return headers['webhook-signature'].split(' ').includes(`v1,${expected}`)
}

const responding = (response: Awaited<ReturnType<WebhookSender>>) => vi.fn<WebhookSender>(async () => response)

describe('入力の検査', () => {
  it.each([
    [secretOf(24), true],
    [secretOf(64), true],
    [secretOf(23), false],
    [secretOf(65), false],
    [Buffer.alloc(32).toString('base64'), false],
    [`${SECRET}!!`, false],
    ['whsec_', false],
  ])('鍵 %s → %s', (secret, valid) => {
    expect(isValidWebhookSecret(secret)).toBe(valid)
  })

  it.each([
    ['https://receiver.example.com/cb?x=1', true],
    ['http://receiver.example.com/cb', false],
    ['https://user:pass@receiver.example.com/', false],
    ['https://receiver.example.com/#frag', false],
    ['not a url', false],
  ])('送信先 %s → %s', (url, allowed) => {
    expect(isAllowedWebhookUrl(url)).toBe(allowed)
  })
})

describe('sendWebhook', () => {
  it('Standard Webhooks の署名と必須のヘッダーを付ける', async () => {
    const send = responding({ status: 204, body: '' })
    expect(await sendWebhook(target, 'msg_1', { eventId: 'msg_1' }, send)).toEqual({ ok: true })

    const request = send.mock.calls[0][0]
    expect(request).toMatchObject({ url: target.url, trusted: false, body: '{"eventId":"msg_1"}' })
    expect(request.headers).toMatchObject({
      'Content-Type': 'application/json',
      'webhook-id': 'msg_1',
      'X-MCP-Subscription-Id': 'sub_1',
    })
    expect(verifies(request, SECRET)).toBe(true)
    expect(verifies(request, OLD_SECRET)).toBe(false)
  })

  it('鍵の入れ替え中は、新旧どちらの鍵でも検証できる', async () => {
    const send = responding({ status: 200, body: '' })
    await sendWebhook({ ...target, secrets: [SECRET, OLD_SECRET] }, 'msg_1', {}, send)
    expect(verifies(send.mock.calls[0][0], SECRET)).toBe(true)
    expect(verifies(send.mock.calls[0][0], OLD_SECRET)).toBe(true)
  })

  it.each([
    [{ status: 500, body: '' }, true, 'http_5xx'],
    [{ status: 404, body: '' }, true, 'http_4xx'],
    [{ status: 410, body: '' }, false, 'http_4xx'],
    [{ status: 413, body: '' }, false, 'http_4xx'],
    [{ error: 'timeout' as const }, true, 'timeout'],
  ])('応答 %o は、再送するか=%s・分類=%s', async (response, retryable, reason) => {
    expect(await sendWebhook(target, 'msg_1', {}, responding(response))).toEqual({
      ok: false,
      retryable,
      rejected: 'status' in response && response.status === 410,
      reason,
    })
  })

  it.each(['https://127.0.0.1/cb', 'https://[::1]/cb', 'https://10.0.0.1/cb', 'https://169.254.169.254/cb'])(
    '非公開のアドレス %s へは繋がない',
    async (url) => {
      expect(await sendWebhook({ ...target, url }, 'msg_1', {})).toMatchObject({
        ok: false,
        reason: 'connection_refused',
      })
    },
  )

  it('リダイレクトを追わず、失敗として扱う', async () => {
    const paths: string[] = []
    const server = createServer((req, res) => {
      paths.push(req.url ?? '')
      res.writeHead(302, { Location: '/internal' }).end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/cb`
      const trusted: WebhookSender = (request) => nodeWebhookSender()({ ...request, trusted: true })
      expect(await sendWebhook({ ...target, url }, 'msg_1', {}, trusted)).toMatchObject({ ok: false })
      expect(paths).toEqual(['/cb'])
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })
})

describe('verifyWebhookEndpoint', () => {
  it('署名付きの challenge をそのまま返した送信先だけを認める', async () => {
    const echo = vi.fn<WebhookSender>(async ({ body }) => ({
      status: 200,
      body: JSON.stringify({ challenge: (JSON.parse(body) as { challenge: string }).challenge }),
    }))
    expect(await verifyWebhookEndpoint(target, echo)).toBeNull()

    const request = echo.mock.calls[0][0]
    expect(JSON.parse(request.body)).toMatchObject({ type: 'verification' })
    expect(request.headers['webhook-id']).toMatch(/^msg_verification_/)
    expect(verifies(request, SECRET)).toBe(true)
  })

  it.each([
    [{ status: 200, body: '{"challenge":"other"}' }, 'challenge_failed'],
    [{ status: 200, body: 'ok' }, 'challenge_failed'],
    [{ status: 200, body: 'null' }, 'challenge_failed'],
    [{ status: 302, body: '' }, 'challenge_failed'],
    [{ status: 404, body: '' }, 'http_4xx'],
    [{ error: 'tls_error' as const }, 'tls_error'],
  ])('応答 %o は %s', async (response, reason) => {
    expect(await verifyWebhookEndpoint(target, responding(response))).toBe(reason)
  })
})

describe('webhookEventId', () => {
  it('同じ購読と同じイベントなら同じ値、購読が違えば別の値になる', () => {
    expect(webhookEventId('sub_1', 'e1')).toBe(webhookEventId('sub_1', 'e1'))
    expect(webhookEventId('sub_1', 'e1')).not.toBe(webhookEventId('sub_2', 'e1'))
    expect(webhookEventId('sub_1', 'e1')).toMatch(/^msg_[0-9a-f]{32}$/)
  })
})
