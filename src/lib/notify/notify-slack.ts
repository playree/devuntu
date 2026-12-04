/**
 * Slack への配信(サーバー専用)
 *
 * DM(`U...`)とチャンネル(`C...`)は `chat.postMessage` の宛先が違うだけなので、
 * 同じ投稿処理で扱う。宛先の絞り込みは展開時(`notify-fanout.ts`)に済んでいる。
 */

import { logger } from '../logger'
import { prisma } from '../prisma'
import { buildLinkMessage, SLACK_PROVIDER_ID } from '../slack/slack'
import { postSlackMessage } from '../slack/slack-server'
import type { NotifyContent } from './notify-content'
import type { DeliveryOutcome } from './notify-outcome'

/**
 * 宛先の Slack ユーザーID を引く。
 * 連携が外れていれば送る先が無いので、その配信だけを諦めさせる。
 * 複数連携している場合は、配信ごとに宛先が変わらないよう最後に連携(更新)したものに固定する。
 */
const slackAccountId = async (userId: string): Promise<string | null> => {
  const account = await prisma.account.findFirst({
    where: { userId, providerId: SLACK_PROVIDER_ID },
    select: { accountId: true },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
  })
  return account?.accountId ?? null
}

/**
 * 1 配信ぶんを Slack へ投稿する。
 *
 * `channel` はチャンネルID でもユーザーID でもよく、後者は Bot との DM になる。
 */
export const deliverSlack = async (param: {
  userId: string | null
  slackChannelId: string | null
  content: NotifyContent
}): Promise<DeliveryOutcome> => {
  const { userId, slackChannelId, content } = param

  const channel = slackChannelId ?? (userId ? await slackAccountId(userId) : null)
  if (!channel) {
    logger.warn({ userId }, 'slack notify skipped by unlinked account')
    return 'unlinked'
  }

  const { subject, url, body, excerpt, markdown, openLabel } = content
  const plain = () => postSlackMessage(channel, buildLinkMessage({ subject, url, body, excerpt, openLabel }))
  if (!markdown) {
    return plain()
  }
  const outcome = await postSlackMessage(
    channel,
    buildLinkMessage({ subject, url, body, excerpt, markdown, openLabel }),
  )
  if (outcome !== 'failed') {
    return outcome
  }
  // 変換後のブロックが Slack の上限(ブロック数・テーブルなど)を超えた本文でも届くよう、抜粋の引用で送り直す
  logger.warn({ channel }, 'slack markdown message failed, retrying with excerpt')
  return plain()
}
