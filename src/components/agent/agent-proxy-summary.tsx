'use client'

import { FlexCol } from '@/components/general/flex'
import { MetaRow } from '@/components/general/meta-row'
import { NoticePanel, PanelSkeleton } from '@/components/general/panel'
import type { AgentDelegation } from '@/generated/prisma/enums'
import { AGENT_DELEGATION_LOCALE, AGENT_DELEGATIONS } from '@/lib/agent/agent'
import { useLocale } from '@/locale/client'
import { FC } from 'react'

export type AgentProxySummaryValue = {
  delegations: AgentDelegation[]
  proxyUser: { name: string; email: string; banned: boolean | null }
} | null

/** 代理ユーザーと委任の表示(読み取り専用)。設定は管理者のエージェント詳細で行う */
export const AgentProxySummary: FC<{ current: AgentProxySummaryValue | undefined; isLoading: boolean }> = ({
  current,
  isLoading,
}) => {
  const { t } = useLocale()

  if (isLoading) {
    return <PanelSkeleton />
  }
  if (current === undefined) {
    return <NoticePanel status='danger'>{t('msg_agent_proxy_load_failed')}</NoticePanel>
  }
  if (current === null) {
    return <p className='text-muted text-sm'>{t('msg_agent_proxy_none')}</p>
  }

  // 表示順は設定画面と揃える
  const delegations = AGENT_DELEGATIONS.filter((delegation) => current.delegations.includes(delegation))
  return (
    <FlexCol className='gap-2'>
      {current.proxyUser.banned && (
        <NoticePanel status='danger' className='text-xs'>
          {t('msg_agent_proxy_banned')}
        </NoticePanel>
      )}
      <MetaRow label={t('agent_proxy_user')}>
        {current.proxyUser.name}
        <span className='text-muted ml-2 text-xs'>{current.proxyUser.email}</span>
      </MetaRow>
      <MetaRow label={t('agent_delegations')}>
        {delegations.length > 0 ? (
          <ul className='list-inside list-disc'>
            {delegations.map((delegation) => (
              <li key={delegation}>{t(AGENT_DELEGATION_LOCALE[delegation])}</li>
            ))}
          </ul>
        ) : (
          '-'
        )}
      </MetaRow>
    </FlexCol>
  )
}
