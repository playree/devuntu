/**
 * エージェントの実行の開始・終了の記録と、実行結果の通知(サーバー専用)
 *
 * 実行を閉じる経路は 3 つ(時間切れ / ランナーの終了報告 / エージェント自身の結果報告)で、
 * いずれも `status: 'running'` の条件付き更新で掴めたときだけ通知する。
 */

import { Prisma } from '@/generated/prisma/client'
import type { AgentRunAction, AgentRunStatus, AgentTaskState, TicketStatus } from '@/generated/prisma/enums'
import { lockTicketRow } from '../board/row-lock'
import { MINUTE_MS, msBefore, nowDate } from '../day'
import { envu } from '../env-util'
import { errInvalidOperation } from '../error'
import { logger } from '../logger'
import { MAX_NOTIFY_RECIPIENTS } from '../notify/notify'
import type { AgentRunNotifyState } from '../notify/notify-payload'
import { type AgentRunNotification, enqueueAgentRunFinished, enqueueTicketMoved } from '../notify/notify-trigger'
import { isUniqueViolation, prisma } from '../prisma'
import { type AgentCriterionReport, assertAgentCriteria, writeAgentCriteria } from '../ticket/ticket-criterion'
import { ticketDisplayId } from '../ticket/ticket-id'
import { lockKanbanLane, moveTicketToLane } from '../ticket/ticket-write'
import { AGENT_UNLIMITED_DAILY_RUNS } from './agent'
import {
  type AgentBudgetUsage,
  type AgentRunUsage,
  computeAgentBudgetUsage,
  computeAgentRunUsage,
  hasMonthlyBudget,
} from './agent-activity'
import { consumeAutoReviseTriggers, hasUnsettledAutoRevise } from './agent-auto-revise'
import { awaitsPlanReply, errAgentPlanOnly, findAwaitsPlanReply } from './agent-plan-guard'
import type { AgentRunnerRow } from './agent-runner'
import { writeAgentState } from './agent-state'
import { type AgentTicket, findAgentTicket } from './agent-task'
import { type AgentRunMetrics, lockAgentRunner, recordAgentRunMetrics } from './agent-usage'

/**
 * 時間切れで閉じた後も、遅れて届いた報告で `failed` を上書きさせない期間の下限(分)。
 * `AGENT_RUN_TIMEOUT_MIN` を短くしても、閉じた直後に CLI が動き続けている間の保護は短くしない。
 */
const LATE_REPORT_GUARD_MIN = 60

/** 時間切れで閉じた実行の要約。ランナーが何も報告せずに消えたことを履歴と通知で示す */
const TIMEOUT_SUMMARY = 'timeout'

/** 停止(`cancelAgentRun`)で閉じた実行の要約。状態は時間切れと同じく failed で持つ */
export const CANCELED_SUMMARY = 'canceled'

/** サーバー側の判断(時間切れ・停止)で閉じた実行の要約。遅れて届いた報告で結果を上書きさせない */
const FORCE_CLOSED_SUMMARIES: ReadonlySet<string> = new Set([TIMEOUT_SUMMARY, CANCELED_SUMMARY])

/**
 * 実行結果の通知に要るチケットの項目。宛先(ボードのチャンネル)もここから引く。
 * 実行を閉じる 3 経路で形がずれないよう共通化する。
 */
const agentRunNotifySelect = {
  id: true,
  boardId: true,
  number: true,
  title: true,
  board: { select: { key: true } },
} as const satisfies Prisma.TicketSelect

type AgentRunNotifyTicket = Prisma.TicketGetPayload<{ select: typeof agentRunNotifySelect }>

/**
 * 閉じた実行から通知の内容を組み立てる。
 *
 * チケットが削除済み(ticket が null)の実行は宛先のボードを辿れないので通知しない。
 * 送るかどうかの最終判断(通知設定 / ボードの通知先 / Slack 無効)は配信側に任せる。
 */
const buildAgentRunNotification = (param: {
  runId: string
  agentName: string
  ticket: AgentRunNotifyTicket | null
  action: AgentRunAction
  status: Exclude<AgentRunStatus, 'running'>
  state: AgentRunNotifyState
  summary: string | null
  startedAt: Date
  finishedAt: Date
}): AgentRunNotification | null => {
  const { ticket, ...rest } = param
  if (!ticket) {
    return null
  }
  return {
    ...rest,
    ticket: {
      id: ticket.id,
      boardId: ticket.boardId,
      displayId: ticketDisplayId({ key: ticket.board.key, number: ticket.number }),
      title: ticket.title,
    },
  }
}

/**
 * 応答が返らないまま時間切れ(`AGENT_RUN_TIMEOUT_MIN`)になった実行を失敗として閉じる。
 * CLI が落ちてもランナーが `PATCH /api/agent/runs/[id]` を送るが、ランナーごと落ちた場合は
 * この経路でしか `running` が解けない。チケットが `running` のまま残ると二度と拾えなくなるので、
 * ポーリングのたびに掃除する。
 */
export const failStaleAgentRuns = async (runnerId: string, now: Date = nowDate()): Promise<number> => {
  const deadline = msBefore(now, envu.server.AGENT_RUN_TIMEOUT_MIN * MINUTE_MS)
  const stale = await prisma.agentRun.findMany({
    where: { runnerId, status: 'running', startedAt: { lt: deadline } },
    select: {
      id: true,
      ticketId: true,
      action: true,
      startedAt: true,
      ticket: { select: agentRunNotifySelect },
      runner: { select: { user: { select: { name: true } } } },
    },
  })
  if (stale.length === 0) {
    return 0
  }

  // 掴めた実行だけを対象にする。読み出しから更新までの間に別経路が閉じた実行は、
  // 向こうが確定させた結果と通知を持っているのでこちらは触らない
  const claimed = await prisma.$transaction(async (tx) => {
    const closed: typeof stale = []
    for (const run of stale) {
      const { count } = await tx.agentRun.updateMany({
        where: { id: run.id, status: 'running' },
        data: { status: 'failed', finishedAt: now, summary: TIMEOUT_SUMMARY },
      })
      if (count > 0) {
        closed.push(run)
      }
    }

    const ticketIds = closed.map((run) => run.ticketId).filter((id): id is string => id !== null)
    await writeAgentState(tx, { ticketIds, onlyFrom: ['running'] }, 'failed', { at: now, actorId: null })

    // まとめて時間切れになった場合に Slack を叩き続けないよう頭打ちにする
    const notifyTo = closed.slice(0, MAX_NOTIFY_RECIPIENTS)
    if (closed.length > notifyTo.length) {
      logger.warn({ runnerId, total: closed.length, notified: notifyTo.length }, 'agent run notify truncated')
    }
    // 実行を閉じるのと同じトランザクションで投入する(コミット後に落ちると通知だけが消える)
    for (const run of notifyTo) {
      const notification = buildAgentRunNotification({
        runId: run.id,
        agentName: run.runner.user.name,
        ticket: run.ticket,
        action: run.action,
        status: 'failed',
        state: 'failed',
        summary: TIMEOUT_SUMMARY,
        startedAt: run.startedAt,
        finishedAt: now,
      })
      if (notification) {
        await enqueueAgentRunFinished(notification, tx)
      }
    }

    return closed
  })
  if (claimed.length === 0) {
    return 0
  }

  logger.warn({ runnerId, count: claimed.length }, 'agent runs timed out')
  return claimed.length
}

export type StartAgentRunResult =
  | { ok: true; run: { id: string; displayId: string; status: AgentRunStatus } }
  | { ok: false; reason: 'ticket_not_available' }
  | { ok: false; reason: 'request_id_conflict' }
  | { ok: false; reason: 'daily_limit'; usage: AgentRunUsage }
  | { ok: false; reason: 'monthly_budget'; budget: AgentBudgetUsage }

/** エージェントが処理を始めたときに対応中(doing)へ移すステータス。doing / done は触らない */
const AGENT_START_STATUSES: ReadonlySet<TicketStatus> = new Set(['backlog', 'todo'])

/**
 * 同じランナーの同じ `requestId` で開始済みの実行。開始要求の応答を失ったランナーの再送に既存の実行を返すために使う。
 * 別のチケットに使われた `requestId` なら衝突として扱う。
 */
export const findRequestedAgentRun = async (
  runnerId: string,
  requestId: string,
  ticketId: string,
): Promise<StartAgentRunResult | null> => {
  const run = await prisma.agentRun.findUnique({
    where: { runnerId_requestId: { runnerId, requestId } },
    select: { id: true, ticketId: true, ticketRef: true, status: true },
  })
  if (!run) {
    return null
  }
  if (run.ticketId !== ticketId) {
    return { ok: false, reason: 'request_id_conflict' }
  }
  return { ok: true, run: { id: run.id, displayId: run.ticketRef ?? '', status: run.status } }
}

/**
 * 実行の開始を記録し、チケットを処理中にする。
 * ステータスが backlog / todo のチケットは、人が着手したときと同じく対応中(doing)へ移す。
 * 対象がエージェントの担当でない、またはオプトインされていない場合は `ticket_not_available` を返す。
 * 待ち時間の過ぎていない自動差し戻しのきっかけがある場合も、次の回で拾い直すよう `ticket_not_available` を返す。
 *
 * 上限チェックと実行作成を同一トランザクション内で行い、対象ランナーの行をロックすることで、
 * 並行リクエストが上限チェックを両方すり抜けて `dailyRunLimit` を超過するのを防ぐ。
 * 予算(`monthlyBudgetUsd`)も同じロックの中で見る。
 *
 * `requestId` の再送の照合は、稼働条件より先に呼び出し側(`POST /api/agent/runs`)が {@link findRequestedAgentRun} で行う。
 * ここでは、照合した後に先の要求が確定した場合(同時に届いて一意制約に当たった・先の実行が処理中のため開始できなかった)に、
 * 先に作られた実行を引き直して返す。
 */
export const startAgentRun = async (
  runner: AgentRunnerRow,
  ticketId: string,
  action: AgentRunAction,
  requestId: string | null = null,
  now: Date = nowDate(),
): Promise<StartAgentRunResult> => {
  const target = await findAgentTicket(runner.userId, ticketId)
  if (!target) {
    return { ok: false, reason: 'ticket_not_available' }
  }

  try {
    const started = await createAgentRun(runner, target, action, requestId, now)
    // 処理中の実行・上限(日次 / 月次予算)で開始できなかった場合も、照合の後に先の要求が確定していればそれを返す
    if (!started.ok && requestId) {
      return (await findRequestedAgentRun(runner.id, requestId, ticketId)) ?? started
    }
    return started
  } catch (e) {
    const requested =
      requestId && isUniqueViolation(e) ? await findRequestedAgentRun(runner.id, requestId, ticketId) : null
    if (requested) {
      return requested
    }
    throw e
  }
}

/** 実行を作り、チケットを処理中にする({@link startAgentRun} の本体) */
const createAgentRun = async (
  runner: AgentRunnerRow,
  target: AgentTicket,
  action: AgentRunAction,
  requestId: string | null,
  now: Date,
): Promise<StartAgentRunResult> =>
  prisma.$transaction(async (tx) => {
    /**
     * 対応中へ移すときのレーンの並べ替えを直列にする。ランナー行・チケット行より先に取る(lockKanbanLane を参照)。
     * ランナー行を握ったままレーンを待つと、レーン → チケット行(並べ替え)・チケット行 → ランナー行(終了報告)と循環して待ち合う。
     * 移すかどうかは行ロック後のステータスで決めるので、ここでは常に取る
     */
    await lockKanbanLane(tx, target.id, 'doing')
    const limitedDaily = runner.dailyRunLimit > AGENT_UNLIMITED_DAILY_RUNS
    const limitedBudget = hasMonthlyBudget(runner)
    if (limitedDaily || limitedBudget) {
      await lockAgentRunner(tx, runner.id)
    }
    if (limitedDaily) {
      const usage = await computeAgentRunUsage(tx, runner, now)
      if (usage.used >= usage.limit) {
        return { ok: false, reason: 'daily_limit', usage }
      }
    }
    if (limitedBudget) {
      const budget = await computeAgentBudgetUsage(tx, runner, now)
      if (budget.usedUsd >= budget.limitUsd) {
        return { ok: false, reason: 'monthly_budget', budget }
      }
    }

    // Webhook からのきっかけの追加と直列にし、待ち行列を作った後に届いたきっかけは次の回へ回す
    await lockTicketRow(tx, target.id)
    // 同じトークンのランナーが複数台で同じタスクを受け取っても、実行は 1 件に限る
    const running = await tx.agentRun.findFirst({
      where: { ticketId: target.id, status: 'running' },
      select: { id: true },
    })
    if (running) {
      return { ok: false, reason: 'ticket_not_available' }
    }
    if (await hasUnsettledAutoRevise(tx, target.id, now)) {
      return { ok: false, reason: 'ticket_not_available' }
    }

    const created = await tx.agentRun.create({
      data: { runnerId: runner.id, ticketId: target.id, ticketRef: target.displayId, action, requestId },
      select: { id: true, status: true },
    })
    await writeAgentState(tx, { ticketIds: [target.id] }, 'running', { at: now, actorId: runner.userId })
    await moveAgentTicketToDoing(tx, runner.userId, target.id)
    await consumeAutoReviseTriggers(tx, target.id, created.id)

    logger.info(
      { runnerId: runner.id, runId: created.id, ticketRef: target.displayId, action, requestId },
      'agent run started',
    )
    return { ok: true, run: { id: created.id, displayId: target.displayId, status: created.status } }
  })

/**
 * 処理を始めたチケットを対応中へ移す。Claude への指示に頼らず、古いランナーのままでも確実に移すためサーバー側で行う。
 * ステータス変更の共通経路を通し、変更履歴(変更者はエージェント)と通知を人の操作とそろえる。
 * ステータスはチケット行をロックした後に読む。
 */
const moveAgentTicketToDoing = async (tx: Prisma.TransactionClient, agentUserId: string, ticketId: string) => {
  const ticket = await tx.ticket.findUniqueOrThrow({
    where: { id: ticketId },
    select: { id: true, boardId: true, status: true },
  })
  if (!AGENT_START_STATUSES.has(ticket.status)) {
    return
  }
  const lane = await moveTicketToLane(tx, {
    access: { ticketId: ticket.id, boardId: ticket.boardId, status: ticket.status },
    status: 'doing',
    by: { actorId: agentUserId },
  })
  await enqueueTicketMoved({ actorId: agentUserId, ticketId, before: ticket.status, after: lane.status }, tx)
}

/**
 * ランナーからの終了報告。Claude が `finish_agent_task` を呼ばずに落ちた場合の保険も兼ねる。
 *
 * エージェントが結果を報告していれば実行は既に閉じているので、ここで開いたままなのは
 * 報告が無かった場合だけ。ランナーは Claude の終了コードしか知らず、終了コード 0 でも
 * 何をしたかは分からないため、その場合は成功と伝えられても失敗として閉じる。
 *
 * 報告とプロセス終了は数百ms差で連続するため、読み出した時点の status では判断できない。
 * `status: 'running'` の条件付き更新で閉じられたときだけ、こちらが閉じた実行として扱う。
 *
 * 計測値(トークン数・コスト)は CLI の終了後にしか分からないので、報告済みの実行にも書き込む。
 */
export const finishAgentRunById = async (
  runner: AgentRunnerRow,
  runId: string,
  status: Exclude<AgentRunStatus, 'running'>,
  summary?: string | null,
  metrics?: AgentRunMetrics,
): Promise<boolean> => {
  const runnerId = runner.id
  const run = await prisma.agentRun.findUnique({
    where: { id: runId },
    select: {
      id: true,
      runnerId: true,
      status: true,
      ticketId: true,
      action: true,
      startedAt: true,
      ticket: { select: agentRunNotifySelect },
      runner: { select: { user: { select: { name: true } } } },
    },
  })
  if (!run || run.runnerId !== runnerId) {
    return false
  }

  const now = nowDate()
  // 終了コード 0 でも報告が無ければ何をしたか分からないので、成功と伝えられても失敗として閉じる
  const finalStatus = run.status === 'running' && status === 'succeeded' ? 'failed' : status

  const unreported = await prisma.$transaction(async (tx) => {
    const { count } = await tx.agentRun.updateMany({
      where: { id: run.id, status: 'running' },
      data: { status: finalStatus, summary: summary ?? undefined, finishedAt: now },
    })
    // こちらが閉じた実行のときだけ、チケットを失敗にする。閉じ済み(報告済み・時間切れ・停止)の実行の遅れた終了報告で、
    // 後から始まった別の実行の処理中を失敗にしない
    if (count > 0 && run.ticketId) {
      // エージェントが結果を報告済みならその状態を尊重し、running のままの場合だけ失敗にする
      await writeAgentState(tx, { ticketIds: [run.ticketId], onlyFrom: ['running'] }, 'failed', {
        at: now,
        actorId: runner.userId,
      })
    }

    if (metrics) {
      await recordAgentRunMetrics(
        tx,
        runner,
        { id: run.id, startedAt: run.startedAt, boardId: run.ticket?.boardId ?? null },
        metrics,
        now,
      )
    }

    // 報告済みの実行はここでは閉じていない(finishAgentTask が既に通知している)ので二重に送らない
    const notification =
      count > 0
        ? buildAgentRunNotification({
            runId: run.id,
            agentName: run.runner.user.name,
            ticket: run.ticket,
            action: run.action,
            status: finalStatus,
            // 報告が無いまま閉じたチケットは上で failed にしている
            state: 'failed',
            summary: summary ?? null,
            startedAt: run.startedAt,
            finishedAt: now,
          })
        : null
    // 実行を閉じるのと同じトランザクションで投入する(コミット後に落ちると通知だけが消える)
    if (notification) {
      await enqueueAgentRunFinished(notification, tx)
    }

    return count > 0
  })

  logger.info({ runnerId, runId, status: finalStatus, unreported }, 'agent run finished')
  return true
}

/**
 * 時間切れ・停止で閉じられたばかりの実行がまだ結果を確定させている場合、その状態を返す。
 *
 * 時間切れ・停止の後も Claude は動き続けていることがあり、遅れて届いた報告で `failed` を黙って
 * 上書きしないようにする。人が待ち行列へ戻した(状態が変わった)後の報告や、閉じてから
 * 十分経った後に MCP だけで動かした報告は従来どおり受け付ける。
 */
const findForceClosedAgentState = async (
  tx: Prisma.TransactionClient,
  runnerId: string,
  ticketId: string,
  now: Date,
): Promise<AgentTaskState | null> => {
  const [latest, ticket] = await Promise.all([
    tx.agentRun.findFirst({
      where: { runnerId, ticketId },
      orderBy: { startedAt: 'desc' },
      select: { status: true, summary: true, finishedAt: true },
    }),
    tx.ticket.findUnique({ where: { id: ticketId }, select: { agentState: true } }),
  ])
  const forceClosed =
    latest?.status === 'failed' &&
    FORCE_CLOSED_SUMMARIES.has(latest.summary ?? '') &&
    !!latest.finishedAt &&
    latest.finishedAt > msBefore(now, Math.max(envu.server.AGENT_RUN_TIMEOUT_MIN, LATE_REPORT_GUARD_MIN) * MINUTE_MS)
  return forceClosed && ticket?.agentState === 'failed' ? 'failed' : null
}

/** エージェントが報告する処理結果 */
export const AGENT_OUTCOMES = ['planned', 'completed', 'skipped', 'failed'] as const
export type AgentOutcome = (typeof AGENT_OUTCOMES)[number]

const OUTCOME_MAP: Record<AgentOutcome, { state: AgentRunNotifyState; run: Exclude<AgentRunStatus, 'running'> }> = {
  planned: { state: 'planned', run: 'succeeded' },
  completed: { state: 'done', run: 'succeeded' },
  skipped: { state: 'skipped', run: 'skipped' },
  failed: { state: 'failed', run: 'failed' },
}

/**
 * 実行に記録するアクション。
 *
 * `revise` はプラン修正と実装への移行の両方を含み、開始時点ではどちらか決まらない。
 * 完了報告で閉じるときだけ、実際に行った処理へ寄せる。変更が不要なら undefined を返す。
 */
const settleAction = (action: AgentRunAction, outcome: AgentOutcome): AgentRunAction | undefined =>
  action === 'revise' && outcome === 'completed' ? 'execute' : undefined

/**
 * エージェント自身による結果の報告。チケットの状態と、開始済みの実行の両方を閉じる。
 * ランナーを介さず MCP だけで動かした場合は実行の行が無いので、その場合は状態だけ更新する。
 *
 * 実行を閉じるのは `status: 'running'` の条件付き更新で、掴めたときだけチケットの状態を進める。
 * 時間切れ(`failStaleAgentRuns`)などが先に閉じていた場合は、向こうが確定させた状態を尊重して
 * 報告どおりの状態へ巻き戻さず、通知も送らない(向こうが既に送っている)。
 *
 * 受け入れ条件の自己申告(`criteria`)も、状態を進めたときだけ同じトランザクションで記録する。
 * 失敗として閉じられた実行の申告が「充足」として残ると、画面上は満たしたように見えてしまうため。
 * そのチケットに無い項目が混ざっていたら、何も閉じずに throw する(エージェントが直して呼び直せる)。
 * プランへの返信を待つべきとき(`awaitsPlanReply`)に `completed` を報告した場合も同じく throw する。
 * `planned` で閉じた後の返信待ちでは、`skipped` / `failed` で返信待ちを解くこともできない。
 *
 * `runId`(ランナーが CLI に渡した実行)を指定した場合は、その実行だけを閉じる。既に閉じた実行・別のチケットの実行なら、
 * チケットの状態も実行も変えずに今の状態を返す(`stale: true`)。中断後に始めた新しい実行を、生き残った古い CLI の
 * 遅れた報告が閉じてしまわないようにするため。
 */
export const finishAgentTask = async (
  runner: AgentRunnerRow | null,
  ticketId: string,
  outcome: AgentOutcome,
  summary?: string | null,
  criteria: AgentCriterionReport[] = [],
  runId?: string | null,
  /** 報告したエージェント。ランナーを介さない MCP だけの運用ではランナーが無いので、接続したユーザーを渡す */
  actorId: string | null = runner?.userId ?? null,
): Promise<{ state: AgentTaskState; stale?: true }> => {
  const { state, run } = OUTCOME_MAP[outcome]
  const now = nowDate()
  const stateOptions = { at: now, actorId, ...(outcome === 'planned' && { awaitingDecision: true }) }

  const result = await prisma.$transaction(async (tx) => {
    await assertAgentCriteria(tx, ticketId, criteria)

    // 自動運用の設定が無い(ランナーを介さず MCP だけで動かした)場合は閉じる実行が無い
    const open = runner
      ? await tx.agentRun.findFirst({
          where: { runnerId: runner.id, ticketId, status: 'running', ...(runId && { id: runId }) },
          orderBy: { startedAt: 'desc' },
          select: { id: true, action: true, startedAt: true },
        })
      : null
    // runId を指定した報告は、その実行を閉じられないなら何も変えない(自動運用の設定が消えていても同じ)
    if (runId && !open) {
      return { state: await currentAgentState(tx, ticketId, state), stale: true as const }
    }
    if (!open || !runner) {
      // ランナーが開始した実行を時間切れ・停止が先に閉じていた場合は、向こうが確定させた状態を尊重する
      const forceClosed = runner ? await findForceClosedAgentState(tx, runner.id, ticketId, now) : null
      if (forceClosed) {
        return { state: forceClosed }
      }
      // planned で閉じた後は、返信を待たずに完了へ進むのも、別の結果で返信待ちを解くのも止める
      if (runner && outcome !== 'planned' && (await findAwaitsPlanReply(tx, runner.id, ticketId))) {
        throw errAgentPlanOnly()
      }
      // 実行履歴が無いので通知もしない。チケットが無ければここで例外になる
      const written = await writeAgentState(tx, { ticketIds: [ticketId] }, state, stateOptions)
      if (written.length === 0) {
        throw errInvalidOperation()
      }
      await writeAgentCriteria(tx, criteria)
      return { state }
    }

    // プランへの返信を待たずに完了させない(例外でトランザクションごと戻る)
    if (outcome === 'completed' && awaitsPlanReply({ action: open.action, status: 'running' }, null)) {
      throw errAgentPlanOnly()
    }

    const settled = settleAction(open.action, outcome)
    const { count } = await tx.agentRun.updateMany({
      where: { id: open.id, status: 'running' },
      data: {
        status: run,
        summary: summary ?? undefined,
        finishedAt: now,
        action: settled,
      },
    })
    if (count === 0) {
      const current = await currentAgentState(tx, ticketId, state)
      // runId を指定した報告は、読み出しから更新までの間に停止・時間切れで閉じられた場合も止めさせる
      return runId ? { state: current, stale: true as const } : { state: current }
    }

    // 実行を引いた後にチケットが消えていたら、閉じた実行ごと戻す
    if ((await writeAgentState(tx, { ticketIds: [ticketId] }, state, stateOptions)).length === 0) {
      throw errInvalidOperation()
    }
    // 状態の更新でチケット行をロックした後に読み、先に確定したタイトル編集を通知に反映する
    const ticket = await tx.ticket.findUniqueOrThrow({ where: { id: ticketId }, select: agentRunNotifySelect })
    await writeAgentCriteria(tx, criteria)

    const notification = buildAgentRunNotification({
      runId: open.id,
      agentName: runner.user.name,
      ticket,
      // 実際に記録した処理へ寄せる(revise のまま通知すると履歴と食い違う)
      action: settled ?? open.action,
      status: run,
      state,
      summary: summary ?? null,
      startedAt: open.startedAt,
      finishedAt: now,
    })
    // 実行を閉じるのと同じトランザクションで投入する(コミット後に落ちると通知だけが消える)
    if (notification) {
      await enqueueAgentRunFinished(notification, tx)
    }

    return { state }
  })

  logger.info(
    { runnerId: runner?.id ?? null, ticketId, runId: runId ?? null, outcome, ...result },
    'agent task finished',
  )
  return result
}

/** 報告を反映しなかったときに返す、いまのチケットの状態。読めなければ報告どおりの状態を返す */
const currentAgentState = async (
  tx: Prisma.TransactionClient,
  ticketId: string,
  fallback: AgentTaskState,
): Promise<AgentTaskState> => {
  const current = await tx.ticket.findUnique({ where: { id: ticketId }, select: { agentState: true } })
  return current?.agentState ?? fallback
}

/**
 * 実行中の実行を停止する(ランナーの `POST /api/agent/runs/:id/cancel`、承認者のチケット詳細の「停止」)。
 *
 * 時間切れと同じく `status: 'running'` の条件付き更新で掴めたときだけ、`failed`(要約 `canceled`)で閉じ、
 * チケットを `running → failed` にして通知する。ランナー側の CLI プロセスは止めない(止めるのはランナーの役割)。
 * 停止後に届いた報告は {@link findForceClosedAgentState} で受け付けない。
 *
 * `runnerId` / `ticketId` を指定した場合、それに一致しない実行は `not_found` として扱う(他のランナーの実行を見せない)。
 */
export const cancelAgentRun = async (
  /** `actorId` は停止した人(ランナーの停止ならランナーのエージェント) */
  target: { runId: string; runnerId?: string; ticketId?: string; actorId?: string },
  now: Date = nowDate(),
): Promise<'canceled' | 'not_running' | 'not_found'> => {
  const run = await prisma.agentRun.findUnique({
    where: { id: target.runId },
    select: {
      id: true,
      runnerId: true,
      ticketId: true,
      action: true,
      startedAt: true,
      ticket: { select: agentRunNotifySelect },
      runner: { select: { user: { select: { name: true } } } },
    },
  })
  if (
    !run ||
    (target.runnerId !== undefined && run.runnerId !== target.runnerId) ||
    (target.ticketId !== undefined && run.ticketId !== target.ticketId)
  ) {
    return 'not_found'
  }

  const canceled = await prisma.$transaction(async (tx) => {
    const { count } = await tx.agentRun.updateMany({
      where: { id: run.id, status: 'running' },
      data: { status: 'failed', finishedAt: now, summary: CANCELED_SUMMARY },
    })
    if (count === 0) {
      return false
    }
    if (run.ticketId) {
      await writeAgentState(tx, { ticketIds: [run.ticketId], onlyFrom: ['running'] }, 'failed', {
        at: now,
        actorId: target.actorId ?? null,
      })
    }
    const notification = buildAgentRunNotification({
      runId: run.id,
      agentName: run.runner.user.name,
      ticket: run.ticket,
      action: run.action,
      status: 'failed',
      state: 'failed',
      summary: CANCELED_SUMMARY,
      startedAt: run.startedAt,
      finishedAt: now,
    })
    // 実行を閉じるのと同じトランザクションで投入する(コミット後に落ちると通知だけが消える)
    if (notification) {
      await enqueueAgentRunFinished(notification, tx)
    }
    return true
  })

  logger.info({ runnerId: run.runnerId, runId: run.id, canceled }, 'agent run cancel')
  return canceled ? 'canceled' : 'not_running'
}
