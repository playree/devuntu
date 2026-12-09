/**
 * エージェントの代理ユーザーと委任(サーバー専用)
 *
 * 人の MCP にだけ開いている操作(ボードの作成・設定、エージェントモード、ナレッジ、アナウンス、Wiki の配下ごとの削除)を、
 * 管理者が機能グループ単位でエージェントへ委任する。委任した操作は、エージェント自身の判定に加えて
 * 代理ユーザーの判定も満たすときだけ通す。代理ユーザーは管理者でも一般ユーザーとして判定する(`role: null`)。
 *
 * 代理ユーザーの状態(BAN・人のユーザーか・2FA 必須なら設定済みか)と委任の有無は、使うたびに DB で確かめる。
 * 設定画面の読み書きに認可は持ち込まない(呼び出し元の Server Action の責務。`agent-runner-config.ts` と同じ切り分け)。
 */

import type { Prisma } from '@/generated/prisma/client'
import type { AgentDelegation } from '@/generated/prisma/enums'
import { requiresTwoFaSetup } from '../auth/two-fa'
import { isUserBanned, type UserBanStatus } from '../auth/user-access'
import type { Actor } from '../board/board-access'
import { ClientError, errValidation, INVALID_OPERATION } from '../error'
import { logger } from '../logger'
import type { ResourceAuth } from '../oauth/oauth-resource'
import { prisma, type Db } from '../prisma'
import type { SaveAgentProxy } from '../schema/schema-agent'

/**
 * 2FA 必須の運用で 2FA を設定していない人は、自分のトークンも使えない(oauth-resource.ts / bearer-token.ts)。
 * エージェントを通してその人の権限を使わせないよう、代理ユーザーにも同じ条件を課す
 */
const proxyUserSelect = { proxyUser: { select: { twoFactorEnabled: true, banned: true, banExpires: true } } } as const

type ProxyUserStatus = UserBanStatus & { twoFactorEnabled: boolean | null }

const isProxyUserAvailable = (user: ProxyUserStatus): boolean => !isUserBanned(user) && !requiresTwoFaSetup(user)

/** 理由を MCP の AI へ伝えるため message に書く */
const errDelegationUnavailable = (delegation: AgentDelegation) =>
  new ClientError(
    INVALID_OPERATION,
    `This operation requires the "${delegation}" delegation from an administrator, ` +
      'and the proxy user must be an active human user (not banned, with two-factor authentication set up when required)',
  )

/** 設定画面に出す代理の設定。行が無ければ null */
export const findAgentProxy = async (agentId: string) => {
  const proxy = await prisma.agentProxy.findUnique({
    where: { agentId },
    select: {
      delegations: true,
      updatedAt: true,
      proxyUser: { select: { id: true, name: true, email: true, image: true, banned: true, banExpires: true } },
      updatedBy: { select: { name: true } },
    },
  })
  if (!proxy) {
    return null
  }
  const { banned, banExpires, ...proxyUser } = proxy.proxyUser
  return { ...proxy, proxyUser: { ...proxyUser, isBanned: isUserBanned({ banned, banExpires }) } }
}
export type AgentProxySetting = NonNullable<Awaited<ReturnType<typeof findAgentProxy>>>

/** 保存する。代理ユーザーを外すと委任も消す(代理ユーザーの無い委任は意味を持たない) */
export const saveAgentProxy = async (
  { id: agentId, proxyUserId, delegations }: SaveAgentProxy,
  updatedById: string,
): Promise<void> => {
  if (!proxyUserId) {
    await prisma.agentProxy.deleteMany({ where: { agentId } })
    logger.info({ agentId, updatedById }, 'agent proxy removed')
    return
  }

  // 代理ユーザーにできるのは人のユーザーだけ(エージェント同士で権限を渡し合わせない)
  const proxyUser = await prisma.user.findFirst({ where: { id: proxyUserId, isAgent: false }, select: { id: true } })
  if (!proxyUser) {
    throw errValidation('proxyUserId')
  }

  const data = { proxyUserId, delegations: [...new Set(delegations)], updatedById }
  await prisma.agentProxy.upsert({
    where: { agentId },
    create: { agentId, ...data },
    update: data,
    select: { id: true },
  })
  logger.info({ agentId, proxyUserId, delegations: data.delegations, updatedById }, 'agent proxy saved')
}

/** 代理ユーザーが使える状態の代理の設定。delegation を渡すと、その委任を含むものに限る */
const findAvailableProxy = async (agentId: string, tx: Db, delegation?: AgentDelegation) => {
  const row = await tx.agentProxy.findFirst({
    where: { agentId, proxyUser: { isAgent: false }, ...(delegation && { delegations: { has: delegation } }) },
    select: { proxyUserId: true, delegations: true, ...proxyUserSelect },
  })
  return row && isProxyUserAvailable(row.proxyUser) ? row : null
}

/** 今使える委任の一覧。代理ユーザーが使えない状態なら空にする */
export const listAgentDelegations = async (agentId: string, tx: Db = prisma): Promise<AgentDelegation[]> =>
  (await findAvailableProxy(agentId, tx))?.delegations ?? []

/** 接続時点で委任されているか(ツールの出し分け用)。実行時の判定は `requireDelegate` で行い直す */
export const hasDelegation = (auth: ResourceAuth, delegation: AgentDelegation): boolean =>
  auth.kind === 'agent' && (auth.delegations?.includes(delegation) ?? false)

/** 人、または接続時点で委任されているエージェントか(人の MCP にだけ開いている操作の、ツールと応答の出し分け用) */
export const isHumanOrDelegated = (auth: ResourceAuth, delegation: AgentDelegation): boolean =>
  auth.kind !== 'agent' || hasDelegation(auth, delegation)

/**
 * 委任された操作の代理ユーザーを、判定に使う Actor として返す。委任が無い・代理ユーザーが使えなければ null。
 * 管理者の権限は引き継がないので role は常に null にする
 */
export const resolveDelegate = async (
  agentId: string,
  delegation: AgentDelegation,
  tx: Db = prisma,
): Promise<Actor | null> => {
  const row = await findAvailableProxy(agentId, tx, delegation)
  return row && { id: row.proxyUserId, role: null }
}

/** 人の MCP にだけ開いている操作を、誰の権限で判定するか。人は本人、委任されたエージェントは代理ユーザー、それ以外は null */
export const resolveHumanActor = async (auth: ResourceAuth, delegation: AgentDelegation): Promise<Actor | null> => {
  if (auth.kind !== 'agent') {
    return auth.user
  }
  return hasDelegation(auth, delegation) ? await resolveDelegate(auth.user.id, delegation) : null
}

/**
 * 書き込みが終わるまで、委任の解除・変更と代理ユーザーの BAN・2FA の変更を待たせる。
 * ユーザー削除時の Cascade と同じ順でユーザーを先にロックし、次にそのユーザーへの委任を確認してロックする。
 */
export const resolveDelegateForWrite = async (
  agentId: string,
  delegation: AgentDelegation,
  tx: Prisma.TransactionClient,
): Promise<Actor | null> => {
  const [user] = await tx.$queryRaw<(ProxyUserStatus & { id: string })[]>`
    SELECT "id", "twoFactorEnabled", "banned", "banExpires" FROM "user"
    WHERE "id" = (SELECT "proxyUserId" FROM "agent_proxy" WHERE "agentId" = ${agentId})
      AND NOT "isAgent"
    FOR SHARE
  `
  if (!user || !isProxyUserAvailable(user)) {
    return null
  }
  const [proxy] = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "agent_proxy"
    WHERE "agentId" = ${agentId} AND "proxyUserId" = ${user.id}
      AND ${delegation}::"AgentDelegation" = ANY("delegations")
    FOR SHARE
  `
  return proxy ? { id: user.id, role: null } : null
}

export type ResolveWriteDelegate = (tx: Prisma.TransactionClient) => Promise<Actor>

/** 委任が無ければ書き込みトランザクションを中断する */
export const requireDelegate = async (
  auth: ResourceAuth,
  delegation: AgentDelegation,
  tx: Prisma.TransactionClient,
) => {
  const delegate = auth.kind === 'agent' ? await resolveDelegateForWrite(auth.user.id, delegation, tx) : null
  if (!delegate) {
    throw errDelegationUnavailable(delegation)
  }
  return delegate
}

export const requireDelegateIfAgent = async (
  auth: ResourceAuth,
  delegation: AgentDelegation,
  tx: Prisma.TransactionClient,
): Promise<Actor | undefined> => (auth.kind === 'agent' ? await requireDelegate(auth, delegation, tx) : undefined)

/**
 * 解決した代理ユーザーが、操作の対象に対しても権限を持つか確かめる。
 * 代理ユーザーが無ければ denied('agent')、check が false を返すか ClientError を投げれば denied('proxy') を投げる。
 * check は真偽値か、assert 系の関数が返す権限の情報を返す(null を「権限なし」として返す取得関数は false に変換して渡す)。
 * 代理ユーザーの解決(`resolveDelegateForWrite` のロック)は呼び出し側で先に済ませる
 */
export const assertDelegateAccess = async (
  delegate: Actor | null,
  check: (delegate: Actor) => Promise<boolean | object>,
  denied: (reason: 'agent' | 'proxy') => Error,
): Promise<Actor> => {
  if (!delegate) {
    throw denied('agent')
  }
  const allowed = await check(delegate).catch((error: unknown) => {
    if (error instanceof ClientError) {
      return false
    }
    throw error
  })
  if (!allowed) {
    throw denied('proxy')
  }
  return delegate
}
