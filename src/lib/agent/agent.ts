/**
 * AIエージェント用ユーザーの共通定義(クライアント / サーバー共用)
 *
 * トークンの生成・検証は prisma と `node:crypto` に依存するため `agent-token.ts` に分けてある。
 * 接頭辞は一覧表示からも読むのでここに置く。
 * 有効期限の選択肢はユーザー用の MCP トークンと共通なので `../token-expires.ts` にある。
 * 自動運用(Devuntu Agent)の判定ロジックも DB を引くので `agent-activity.ts` / `agent-task.ts` / `agent-run.ts` に分けてある。
 * ここはフォームのバリデーションや一覧表示からも読むので、純粋な値と関数だけを置くこと。
 */

import type {
  AgentDelegation,
  AgentRunAction,
  AgentRunStatus,
  AgentTaskMode,
  AgentTaskState,
} from '@/generated/prisma/enums'
import type { TicketWhereInput } from '@/generated/prisma/models'
import type { LocaleItemBase } from '@/locale'

/**
 * エージェントのメールアドレスに使うドメイン。
 *
 * `User.email` は better-auth の必須列であり、メンションの突き合わせキー(`resolveMentionUserIds`)
 * でもあるため、エージェントにもアドレスを持たせる必要がある。一方で実在アドレスを持たせると、
 * accountLinking により人間の Google / OIDC ログインがエージェントのユーザーへ吸い寄せられてしまう。
 * RFC 2606 の予約 TLD `.invalid` は名前解決されないので、その取り違えとメール誤送信の両方を防げる。
 */
export const AGENT_EMAIL_DOMAIN = 'agents.invalid'

/** 識別子。メールアドレスのローカル部になるので、記号は先頭末尾に置けないハイフンだけに絞る */
export const AGENT_HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/

export const agentEmail = (handle: string): string => `${handle}@${AGENT_EMAIL_DOMAIN}`

export const agentHandle = (email: string): string | null => {
  const suffix = `@${AGENT_EMAIL_DOMAIN}`
  return email.endsWith(suffix) ? email.slice(0, -suffix.length) : null
}

/** 識別子の重複。Server Action は非同期関数しか export できないため定数はここに置く */
export const DUPLICATED_AGENT_HANDLE = 'DUPLICATED_AGENT_HANDLE'

/** ユーザー用の MCP トークンや OAuth のアクセストークン(JWT)と取り違えないための接頭辞 */
export const AGENT_TOKEN_PREFIX = 'devuntu_agent_'

/**
 * 自動運用のランナーが CLI へ渡す環境変数名(`public/agent/devuntu_agent.py` の `AGENT_TOKEN_ENV` と対)。
 * MCP の設定ファイルはトークンをここから読むので、設定ファイル側に平文のトークンが残らない。
 */
export const AGENT_TOKEN_ENV = 'DEVUNTU_AGENT_TOKEN'

/** MCP の設定ファイルへ書くトークンの参照 */
export const AGENT_TOKEN_REF = `\${${AGENT_TOKEN_ENV}}`

/** OpenCode の設定ファイルへ書くトークンの参照(OpenCode は `${...}` を展開せず `{env:...}` で参照する) */
export const AGENT_TOKEN_OPENCODE_REF = `{env:${AGENT_TOKEN_ENV}}`

/** ランナーが起動できる CLI(`public/agent/devuntu_agent.py` の `CLI_DEFAULTS` と対) */
export const AGENT_CLI_KINDS = ['claude', 'codex', 'opencode'] as const

export type AgentCliKind = (typeof AGENT_CLI_KINDS)[number]

export const AGENT_CLI_LABEL = {
  claude: 'Claude Code',
  codex: 'Codex CLI',
  opencode: 'OpenCode',
} as const satisfies Record<AgentCliKind, string>

/**
 * 代理ユーザーに委任できる機能グループ。定義順は設定画面の表示順になる。
 * 判定の仕組みは `agent-proxy.ts` を参照
 */
export const AGENT_DELEGATIONS = [
  'createBoard',
  'manageBoard',
  'agentMode',
  'boardKnowledge',
  'announcement',
  'wikiRecursiveDelete',
] as const satisfies readonly AgentDelegation[]

export const AGENT_DELEGATION_LOCALE = {
  createBoard: 'agent_delegation_create_board',
  manageBoard: 'agent_delegation_manage_board',
  agentMode: 'agent_delegation_agent_mode',
  boardKnowledge: 'agent_delegation_board_knowledge',
  announcement: 'agent_delegation_announcement',
  wikiRecursiveDelete: 'agent_delegation_wiki_recursive_delete',
} as const satisfies Record<AgentDelegation, LocaleItemBase>

/* -------------------------------------------------------------------------------------------------
 * 自動運用(Devuntu Agent)
 * ---------------------------------------------------------------------------------------------- */

/** チケットの処理方式。定義順は選択肢の表示順になる */
export const AGENT_TASK_MODES = ['plan', 'auto'] as const satisfies readonly AgentTaskMode[]

export const isAgentTaskMode = (value: string): value is AgentTaskMode =>
  (AGENT_TASK_MODES as readonly string[]).includes(value)

export const AGENT_TASK_MODE_LOCALE = {
  plan: 'agent_mode_plan',
  auto: 'agent_mode_auto',
} as const satisfies Record<AgentTaskMode, LocaleItemBase>

/** チケットの処理状態。定義順は選択肢の表示順になる */
export const AGENT_TASK_STATES = [
  'queued',
  'running',
  'planned',
  'done',
  'failed',
  'skipped',
] as const satisfies readonly AgentTaskState[]

/**
 * 処理状態による絞り込み条件。空配列は絞り込みなし。
 *
 * `agentState` が null のチケットは未着手(queued)として扱う(`agent-task.ts` のポーリング条件と同じ規約)。
 */
export const agentStateWhere = (states: readonly AgentTaskState[]): TicketWhereInput => {
  if (states.length === 0) {
    return {}
  }
  return states.includes('queued')
    ? { OR: [{ agentState: null }, { agentState: { in: [...states] } }] }
    : { agentState: { in: [...states] } }
}

/** 承認者が再実行(処理待ちへ戻す)できる処理状態。画面のボタンの出し分けとサーバーの判定で共通に使う */
export const AGENT_RETRYABLE_STATES: ReadonlySet<AgentTaskState> = new Set(['failed', 'skipped'])

/**
 * 処理状態を変えても `agentStateAt` を動かさない状態。実行の開始と、実行の失敗・見送り。
 * 返答待ちに入った時刻を残しておき、その実行(revise)や再実行で、返答待ちの間に付いた返信・返答を拾えるようにする
 */
const AGENT_STATE_AT_KEPT: ReadonlySet<AgentTaskState> = new Set(['running', 'failed', 'skipped'])

/**
 * 処理状態の書き込み内容。返答待ち・再開判定の起点(`findAgentReplyAnchor`)に使う `agentStateAt` も一緒に書く
 * ({@link AGENT_STATE_AT_KEPT} の状態へ移すときは書かない)。書き込みは `writeAgentState`(`agent-state.ts`)が行う
 */
export const agentStateData = (
  agentState: AgentTaskState | null,
  at: Date,
): { agentState: AgentTaskState | null; agentStateAt?: Date } =>
  agentState && AGENT_STATE_AT_KEPT.has(agentState) ? { agentState } : { agentState, agentStateAt: at }

export const AGENT_TASK_STATE_LOCALE = {
  queued: 'agent_state_queued',
  running: 'agent_state_running',
  planned: 'agent_state_planned',
  done: 'agent_state_done',
  failed: 'agent_state_failed',
  skipped: 'agent_state_skipped',
} as const satisfies Record<AgentTaskState, LocaleItemBase>

export const AGENT_RUN_ACTION_LOCALE = {
  plan: 'agent_action_plan',
  execute: 'agent_action_execute',
  revise: 'agent_action_revise',
} as const satisfies Record<AgentRunAction, LocaleItemBase>

export const AGENT_RUN_STATUS_LOCALE = {
  running: 'agent_run_running',
  succeeded: 'agent_run_succeeded',
  failed: 'agent_run_failed',
  skipped: 'agent_run_skipped',
} as const satisfies Record<AgentRunStatus, LocaleItemBase>

/** ランナーへ返すポーリング間隔(秒)の既定値と許容範囲 */
export const DEFAULT_POLL_INTERVAL_SEC = 300
export const MIN_POLL_INTERVAL_SEC = 60
export const MAX_POLL_INTERVAL_SEC = 3600

/**
 * 実行の所要時間。分と秒だけで足りるので `mm:ss` で出す。
 * 履歴の一覧と Slack 通知で同じ見え方に揃えるため、ここで共有する。
 */
export const agentRunDuration = (startedAt: Date, finishedAt: Date | null): string => {
  if (!finishedAt) {
    return '-'
  }
  const sec = Math.max(0, Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000))
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`
}

/** コスト(USD)の表示。1ドル未満は桁が消えないよう小数4桁まで出す。値が無ければ `-` */
export const formatUsd = (value: number | null | undefined): string => {
  if (value === null || value === undefined) {
    return '-'
  }
  return `$${value.toFixed(value === 0 || value >= 1 ? 2 : 4)}`
}

/** トークン数の表示。桁の大きい値は k / M に丸める。値が無ければ `-` */
export const formatTokens = (value: number | null | undefined): string => {
  if (value === null || value === undefined) {
    return '-'
  }
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}k`
  }
  return String(value)
}

/** ポーリング間隔(秒)の選択肢 */
export const AGENT_POLL_INTERVAL_OPTIONS = [60, 180, 300, 600, 900, 1800, 3600]

/** 稼働許可時間帯の刻み(分)。選択肢と入力検証で共有する */
export const AGENT_WINDOW_STEP_MIN = 30

/** 稼働許可時間帯に指定できる最大値(23:30) */
export const AGENT_WINDOW_MAX_MIN = 24 * 60 - AGENT_WINDOW_STEP_MIN

/** 1日の処理上限として無制限を表す値 */
export const AGENT_UNLIMITED_DAILY_RUNS = 0

/** ボードで設定できる、1チケットあたりの自動差し戻し(CI の失敗・レビュー指摘)回数の上限 */
export const AUTO_REVISE_LIMIT_MIN = 1
export const AUTO_REVISE_LIMIT_MAX = 20

/** 自動差し戻しのきっかけにする GitLab のユーザー名の登録数の上限 */
export const AUTO_REVISE_REVIEWERS_MAX = 50

/**
 * 1日の処理上限に指定できる最大値。
 * ポーリング間隔が最短(60秒)でも1日で到達できない回数を上限にし、入力ミスの歯止めだけを掛ける。
 */
export const MAX_AGENT_DAILY_LIMIT = 999

/** 月の予算上限として無制限を表す値 */
export const AGENT_UNLIMITED_MONTHLY_BUDGET = 0

/** 月の予算上限(USD)の最大値。`AgentRunner.monthlyBudgetUsd` の桁(Decimal(10, 2))に収まる範囲 */
export const MAX_AGENT_MONTHLY_BUDGET_USD = 100_000

/** 処理上限のカウントをリセットする時刻の既定値(5:00) */
export const DEFAULT_AGENT_DAILY_RESET_MIN = 5 * 60

/**
 * ランナーの状態。一覧の表示にだけ使う。
 *
 * `offline` はポーリング間隔の何倍まで待つかで決まる。1回の取りこぼしで落ちた扱いにしないよう
 * 余裕を持たせる。
 */
export const AGENT_OFFLINE_INTERVAL_FACTOR = 3

export type AgentRunnerStatus = 'none' | 'disabled' | 'online' | 'offline'

export const agentRunnerStatus = (
  runner: { enabled: boolean; pollIntervalSec: number; lastPolledAt: Date | null } | null,
  now: Date,
): AgentRunnerStatus => {
  if (!runner) {
    return 'none'
  }
  if (!runner.enabled) {
    return 'disabled'
  }
  const deadline = runner.pollIntervalSec * AGENT_OFFLINE_INTERVAL_FACTOR * 1000
  return runner.lastPolledAt && now.getTime() - runner.lastPolledAt.getTime() <= deadline ? 'online' : 'offline'
}
