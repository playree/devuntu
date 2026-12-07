'use client'

import { AgentCustomInstruction } from '@/components/agent/agent-custom-instruction'
import { AgentProxySummary } from '@/components/agent/agent-proxy-summary'
import { AgentRunHistory } from '@/components/agent/agent-run-history'
import { AgentRunner } from '@/components/agent/agent-runner'
import { AgentUsage } from '@/components/agent/agent-usage'
import { AccordionSection } from '@/components/general/accordion'
import { usePagingList } from '@/components/general/paging'
import { ChartBarIcon, ClipboardDocumentIcon, ClockIcon, TruckIcon, UserCircleIcon } from '@/components/icon'
import { parseAction, useActionData } from '@/lib/action/action-client'
import { useLocale } from '@/locale/client'
import { Accordion } from '@heroui/react'
import { ComponentProps, FC } from 'react'
import {
  getApprovableAgentProxy,
  getApprovableAgentRunner,
  getApprovableAgentRuns,
  getApprovableAgentUsage,
  saveApprovableAgentRunner,
  saveApprovableAgentRunnerRule,
} from './server'

/** 開閉状態はエージェントの切り替え(= リマウント)を跨いで保つため、呼び出し側の state で持つ */
export type AgentSectionKeys = NonNullable<ComponentProps<typeof Accordion>['expandedKeys']>

/**
 * 承認画面から触れるエージェントの設定セクション(エージェント管理と同じ内容)。
 *
 * `useActionData` は参照している値が変わっても再取得しないため、対象エージェントの切り替えは
 * 呼び出し側の `key` によるリマウントで行う。ここでは `agentId` を props から読むだけにする。
 */
export const AgentSections: FC<{
  agentId: string
  expandedKeys: AgentSectionKeys
  onExpandedChange: (keys: Set<string | number>) => void
}> = ({ agentId, expandedKeys, onExpandedChange }) => {
  const { t } = useLocale()

  const {
    data: runner,
    refresh: refreshRunner,
    isLoading: isRunnerLoading,
  } = useActionData(() => getApprovableAgentRunner({ id: agentId }))
  const { data: usage, isLoading: isUsageLoading } = useActionData(() => getApprovableAgentUsage({ id: agentId }))
  const { data: proxy, isLoading: isProxyLoading } = useActionData(() => getApprovableAgentProxy({ id: agentId }))
  const runHistoryList = usePagingList({
    load: () => parseAction(getApprovableAgentRuns({ id: agentId }), { handled: 'all' }),
    sort: { init: { column: 'startedAt', direction: 'descending' } },
  })

  return (
    <Accordion allowsMultipleExpanded expandedKeys={expandedKeys} onExpandedChange={onExpandedChange}>
      <AccordionSection id='agent_runner' icon={<TruckIcon />} title={t('agent_runner')}>
        <AgentRunner
          agentId={agentId}
          current={runner}
          isLoading={isRunnerLoading}
          refresh={refreshRunner}
          save={saveApprovableAgentRunner}
        />
      </AccordionSection>

      <AccordionSection
        id='agent_custom_instruction'
        icon={<ClipboardDocumentIcon />}
        title={t('agent_custom_instruction')}
      >
        <AgentCustomInstruction
          agentId={agentId}
          current={runner}
          isLoading={isRunnerLoading}
          refresh={refreshRunner}
          saveRule={saveApprovableAgentRunnerRule}
        />
      </AccordionSection>

      <AccordionSection id='agent_proxy' icon={<UserCircleIcon />} title={t('agent_proxy')}>
        <AgentProxySummary current={proxy} isLoading={isProxyLoading} />
      </AccordionSection>

      <AccordionSection id='agent_usage' icon={<ChartBarIcon />} title={t('agent_usage')}>
        <AgentUsage usage={usage} budgetUsd={runner?.monthlyBudgetUsd} isLoading={isUsageLoading} />
      </AccordionSection>

      <AccordionSection // 履歴表は行数が多く、Popover を含むので開くまで作らない
        isLazyBody
        id='agent_run_history'
        icon={<ClockIcon />}
        title={t('agent_run_history')}
      >
        <AgentRunHistory pagingList={runHistoryList} />
      </AccordionSection>
    </Accordion>
  )
}
