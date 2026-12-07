'use client'

import { AgentCustomInstruction } from '@/components/agent/agent-custom-instruction'
import { AgentRunHistory } from '@/components/agent/agent-run-history'
import { AgentRunner } from '@/components/agent/agent-runner'
import { AgentUsage } from '@/components/agent/agent-usage'
import { AccordionSection } from '@/components/general/accordion'
import { MultiButton } from '@/components/general/button'
import { FlexCol } from '@/components/general/flex'
import { usePagingList } from '@/components/general/paging'
import { NoticePanel, PanelSkeleton } from '@/components/general/panel'
import { ContentHeader } from '@/components/header'
import {
  ArrowLeftCircleIcon,
  ChartBarIcon,
  ClipboardDocumentIcon,
  ClockIcon,
  Cog6ToothIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  KeyIcon,
  RocketLaunchIcon,
  ShieldCheckIcon,
  UserCircleIcon,
} from '@/components/icon'
import { NoAccessView } from '@/components/no-access-view'
import { ReloadButton } from '@/components/reload-button'
import { parseAction, useActionData } from '@/lib/action/action-client'
import { useLocale } from '@/locale/client'
import { Accordion } from '@heroui/react'
import { useRouter } from 'next/navigation'
import { FC } from 'react'
import { getAgentGroupOptions, getApproverUserOptions } from '../server'
import { AgentApprover } from './agent-approver'
import { AgentProfile } from './agent-profile'
import { AgentProxy } from './agent-proxy'
import { AgentToken } from './agent-token'
import { DangerZone } from './danger-zone'
import {
  getAgent,
  getAgentApprovers,
  getAgentProxy,
  getAgentRunner,
  getAgentRuns,
  getAgentToken,
  getAgentUsage,
  saveAgentRunner,
  saveAgentRunnerRule,
} from './server'

/** デンジャーゾーンは誤操作を避けるため初期状態で閉じておく */
const defaultExpandedKeys = new Set(['agent_profile'])

export const AdminAgentDetailClient: FC<{ agentId: string; baseUrl: string }> = ({ agentId, baseUrl }) => {
  const { t } = useLocale()
  const router = useRouter()

  const { data: agent, reload, refresh, isLoading } = useActionData(() => getAgent({ id: agentId }))
  const {
    data: runner,
    reload: reloadRunner,
    refresh: refreshRunner,
    isLoading: isRunnerLoading,
  } = useActionData(() => getAgentRunner({ id: agentId }))
  const {
    data: token,
    reload: reloadToken,
    refresh: refreshToken,
    isLoading: isTokenLoading,
  } = useActionData(() => getAgentToken({ id: agentId }))
  const {
    data: approvers,
    reload: reloadApprovers,
    refresh: refreshApprovers,
    isLoading: isApproversLoading,
  } = useActionData(() => getAgentApprovers({ id: agentId }))
  const {
    data: proxy,
    reload: reloadProxy,
    refresh: refreshProxy,
    isLoading: isProxyLoading,
  } = useActionData(() => getAgentProxy({ id: agentId }))
  const { data: groupOptions } = useActionData(getAgentGroupOptions)
  const { data: approverUserOptions } = useActionData(getApproverUserOptions)
  const {
    data: usage,
    reload: reloadUsage,
    isLoading: isUsageLoading,
  } = useActionData(() => getAgentUsage({ id: agentId }))
  const runHistoryList = usePagingList({
    load: () => parseAction(getAgentRuns({ id: agentId }), { handled: 'all' }),
    sort: { init: { column: 'startedAt', direction: 'descending' } },
  })

  if (isLoading) {
    return <PanelSkeleton />
  }

  // useActionData は ClientError を通知しないため、取得できなかったことをここで表示する
  if (!agent) {
    return <NoAccessView icon={<Cog6ToothIcon />} title={t('agent_settings')} backHref='/admin/agents' />
  }

  return (
    <FlexCol>
      <ContentHeader icon={<Cog6ToothIcon />} title={agent.name}>
        <MultiButton
          isIconOnly
          tooltip={t('back')}
          icon={<ArrowLeftCircleIcon />}
          onPress={() => router.push('/admin/agents')}
        />
        <ReloadButton
          onReload={() => {
            reload()
            reloadApprovers()
            reloadProxy()
            reloadRunner()
            reloadToken()
            reloadUsage()
            runHistoryList.reload()
          }}
        />
      </ContentHeader>

      <Accordion allowsMultipleExpanded defaultExpandedKeys={defaultExpandedKeys}>
        <AccordionSection id='agent_profile' icon={<InformationCircleIcon />} title={t('agent_profile')}>
          <AgentProfile agent={agent} groupOptions={groupOptions ?? {}} refresh={refresh} />
        </AccordionSection>

        <AccordionSection id='agent_approver' icon={<ShieldCheckIcon />} title={t('agent_approver')}>
          {isApproversLoading ? (
            <PanelSkeleton />
          ) : (
            <AgentApprover
              agentId={agentId}
              current={approvers}
              userOptions={approverUserOptions ?? []}
              groupOptions={groupOptions ?? {}}
              refresh={refreshApprovers}
            />
          )}
        </AccordionSection>

        <AccordionSection id='agent_proxy' icon={<UserCircleIcon />} title={t('agent_proxy')}>
          {isProxyLoading ? (
            <PanelSkeleton />
          ) : proxy === undefined ? (
            <NoticePanel status='danger'>{t('msg_agent_proxy_load_failed')}</NoticePanel>
          ) : (
            <AgentProxy
              // 保存後の取り直しで既定値を入れ直す
              key={proxy?.updatedAt.toISOString() ?? 'none'}
              agentId={agentId}
              current={proxy}
              userOptions={approverUserOptions ?? []}
              refresh={refreshProxy}
            />
          )}
        </AccordionSection>

        <AccordionSection id='agent_runner' icon={<RocketLaunchIcon />} title={t('agent_runner')}>
          <AgentRunner
            agentId={agentId}
            current={runner}
            isLoading={isRunnerLoading}
            refresh={refreshRunner}
            save={saveAgentRunner}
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
            saveRule={saveAgentRunnerRule}
          />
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

        <AccordionSection id='agent_token' icon={<KeyIcon />} title={t('agent_token')}>
          <AgentToken
            agentId={agentId}
            baseUrl={baseUrl}
            current={token}
            isLoading={isTokenLoading}
            refresh={refreshToken}
          />
        </AccordionSection>

        <AccordionSection
          id='danger_zone'
          icon={<ExclamationTriangleIcon className='text-danger' />}
          title={t('danger_zone')}
        >
          <DangerZone agent={agent} />
        </AccordionSection>
      </Accordion>
    </FlexCol>
  )
}
