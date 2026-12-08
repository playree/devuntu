'use client'

import { MultiButton } from '@/components/general/button'
import { CheckboxGroupField } from '@/components/general/checkbox'
import { GridBox } from '@/components/general/grid'
import { MetaRow } from '@/components/general/meta-row'
import { NoticePanel } from '@/components/general/panel'
import { CheckIcon } from '@/components/icon'
import { notify } from '@/components/notify'
import { UserSelectCtrl, type UserSelectOption } from '@/components/user-select'
import { parseAction } from '@/lib/action/action-client'
import { AGENT_DELEGATION_LOCALE, AGENT_DELEGATIONS } from '@/lib/agent/agent'
import { useUserTimezone } from '@/lib/auth/use-timezone'
import { dayformat } from '@/lib/day'
import { scSaveAgentProxy, type SaveAgentProxy } from '@/lib/schema/schema-agent'
import { useLocale } from '@/locale/client'
import { zodResolver } from '@hookform/resolvers/zod'
import { FC } from 'react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { saveAgentProxy, type GetAgentProxyReturnType } from './server'

/**
 * 代理ユーザーと委任する機能グループの設定。代理ユーザーを外して保存すると委任も消える。
 * 委任した操作はエージェントと代理ユーザーの両方の権限で判定する(`agent-proxy.ts`)
 */
export const AgentProxy: FC<{
  agentId: string
  current: Exclude<GetAgentProxyReturnType, undefined>
  userOptions: UserSelectOption[]
  refresh: () => Promise<void>
}> = ({ agentId, current, userOptions, refresh }) => {
  const { t } = useLocale()
  const tz = useUserTimezone()

  const {
    control,
    handleSubmit,
    reset,
    formState: { isSubmitting },
  } = useForm<SaveAgentProxy>({
    resolver: zodResolver(scSaveAgentProxy),
    defaultValues: {
      id: agentId,
      proxyUserId: current?.proxyUser.id ?? null,
      delegations: current?.delegations ?? [],
    },
  })
  const proxyUserId = useWatch({ control, name: 'proxyUserId' })

  return (
    <form
      onSubmit={handleSubmit(async (req) => {
        // 代理ユーザーの無い委任は意味を持たないので、外したときは委任も空にして保存する
        const data = req.proxyUserId ? req : { ...req, delegations: [] }
        await parseAction(saveAgentProxy(data))
        await refresh()
        reset(data)
        notify.success(t('msg_saved'))
      })}
    >
      <GridBox isSmart>
        <div className='col-span-12'>
          <NoticePanel className='text-xs'>{t('msg_agent_proxy_desc')}</NoticePanel>
        </div>
        {current?.proxyUser.isBanned && (
          <div className='col-span-12'>
            <NoticePanel status='danger' className='text-xs'>
              {t('msg_agent_proxy_banned')}
            </NoticePanel>
          </div>
        )}
        <div className='col-span-12 md:col-span-6'>
          <UserSelectCtrl
            control={control}
            name='proxyUserId'
            options={userOptions}
            label={t('agent_proxy_user')}
            isDisabled={isSubmitting}
            showEmail
            isClearable
          />
        </div>
        <Controller
          control={control}
          name='delegations'
          render={({ field: { value, onChange } }) => (
            <CheckboxGroupField
              className='col-span-12'
              label={t('agent_delegations')}
              options={AGENT_DELEGATIONS.map((delegation) => ({
                value: delegation,
                label: t(AGENT_DELEGATION_LOCALE[delegation]),
              }))}
              value={value}
              onChange={onChange}
              isDisabled={isSubmitting || !proxyUserId}
            />
          )}
        />
        {current && (
          <div className='col-span-12'>
            <MetaRow label={t('updated_at')}>
              <span className='font-mono text-xs'>{dayformat(current.updatedAt, 'tz-minute', tz)}</span>
              <span className='text-muted ml-2 text-xs'>{current.updatedBy?.name ?? '-'}</span>
            </MetaRow>
          </div>
        )}
        <div className='col-span-12 flex items-center gap-2'>
          <MultiButton className='ml-auto' type='submit' size='sm' icon={<CheckIcon />} isPending={isSubmitting}>
            {t('save')}
          </MultiButton>
        </div>
      </GridBox>
    </form>
  )
}
