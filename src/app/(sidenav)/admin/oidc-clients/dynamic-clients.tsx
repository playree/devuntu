'use client'

import { ActionCell } from '@/components/action-cell'
import { createEnumChip } from '@/components/enum-chip'
import { OnOffChip } from '@/components/general/chip'
import { FlexCol } from '@/components/general/flex'
import { usePagingList } from '@/components/general/paging'
import { NoticePanel } from '@/components/general/panel'
import { MultiTable } from '@/components/general/table'
import { ContentHeader } from '@/components/header'
import { BoltSlashIcon, CheckIcon } from '@/components/icon'
import { notify } from '@/components/notify'
import { ReloadButton } from '@/components/reload-button'
import { parseAction } from '@/lib/action/action-client'
import { useUserTimezone } from '@/lib/auth/use-timezone'
import { dayformat } from '@/lib/day'
import { useLocale } from '@/locale/client'
import { Table } from '@heroui/react'
import { FC } from 'react'
import { deleteOidcClient, getDynamicOidcClients, setOidcClientDisabled } from './server'

const { EnumChip: RegistrationMethodChip } = createEnumChip({
  dcr: { item: 'oidc_registration_dcr', color: 'default' },
  cimd: { item: 'oidc_registration_cimd', color: 'accent' },
})

export const DynamicOidcClients: FC = () => {
  const { t } = useLocale()
  const tz = useUserTimezone()

  const list = usePagingList({
    load: async () => {
      return await parseAction(getDynamicOidcClients())
    },
    sort: {
      init: { column: 'createdAt', direction: 'descending' },
    },
  })

  return (
    <FlexCol>
      <ContentHeader className='text-foreground'>
        <ReloadButton onReload={list.reload} hasSeparator={false} />
      </ContentHeader>

      <MultiTable
        isSmart
        aria-label='dynamic oidc client list'
        pagingList={list}
        columns={[
          {
            id: 'clientName',
            name: t('client_name'),
            isRowHeader: true,
            allowsSorting: true,
            minWidth: 160,
            defaultWidth: '2fr',
          },
          { id: 'clientId', name: t('client_id'), allowsSorting: true, minWidth: 100 },
          { id: 'registrationMethod', name: t('oidc_registration_method'), allowsSorting: true, minWidth: 94 },
          { id: 'redirectUri', name: t('redirect_uri'), allowsSorting: false, minWidth: 100 },
          { id: 'enabled', name: t('enabled'), allowsSorting: false, minWidth: 100 },
          { id: 'createdAt', name: t('created_at'), allowsSorting: true, minWidth: 110 },
          { id: 'action', name: t('action'), allowsSorting: false, defaultWidth: 100 },
        ]}
      >
        {(item) => (
          <Table.Row key={item.clientId} id={item.clientId}>
            <Table.Cell>{item.clientName}</Table.Cell>
            <Table.Cell className='font-mono text-xs'>
              <div className='truncate' title={item.clientId}>
                {item.clientId}
              </div>
            </Table.Cell>
            <Table.Cell>
              <RegistrationMethodChip value={item.registrationMethod} />
            </Table.Cell>
            <Table.Cell className='font-mono text-xs'>{item.redirectUri}</Table.Cell>
            <Table.Cell>
              <OnOffChip isState={item.enabled} />
            </Table.Cell>
            <Table.Cell className='font-mono text-xs'>{dayformat(item.createdAt, 'tz-minute', tz)}</Table.Cell>
            <ActionCell
              items={[
                {
                  template: 'none',
                  key: 'toggle',
                  icon: item.enabled ? <BoltSlashIcon /> : <CheckIcon />,
                  tooltip: item.enabled ? t('disable') : t('enable'),
                  onPress: async () => {
                    await parseAction(setOidcClientDisabled({ clientId: item.clientId, disabled: item.enabled }))
                    notify.success(t('msg_updated_target', { target: item.clientName || item.clientId }))
                    list.reload()
                  },
                },
                {
                  template: 'delete',
                  target: item.clientName || item.clientId,
                  action: async () => {
                    await parseAction(deleteOidcClient({ clientId: item.clientId }))
                    notify.success(t('msg_deleted_target', { target: item.clientName || item.clientId }))
                    list.reload()
                  },
                },
              ]}
            />
          </Table.Row>
        )}
      </MultiTable>
      {list.total > 0 && <NoticePanel className='text-xs'>{t('msg_dynamic_oidc_clients')}</NoticePanel>}
    </FlexCol>
  )
}
