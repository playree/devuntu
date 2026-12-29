'use client'

import { ActionCell } from '@/components/action-cell'
import { createEnumChip } from '@/components/enum-chip'
import { FlexCol } from '@/components/general/flex'
import { usePagingList } from '@/components/general/paging'
import { NoticePanel } from '@/components/general/panel'
import { MultiTable } from '@/components/general/table'
import { ContentHeader } from '@/components/header'
import { KeyIcon, TrashIcon } from '@/components/icon'
import { notify } from '@/components/notify'
import { ReloadButton } from '@/components/reload-button'
import { TokenExpiry, TokenPermissionChip } from '@/components/token-chip'
import { parseAction } from '@/lib/action/action-client'
import { useUserTimezone } from '@/lib/auth/use-timezone'
import { dayformat } from '@/lib/day'
import type { RevokeToken } from '@/lib/schema/schema-auth'
import { STALE_TOKEN_DAYS } from '@/lib/token-expires'
import { useConfirmAction } from '@/lib/use-confirm-action'
import { useLocale } from '@/locale/client'
import { Chip, Table } from '@heroui/react'
import { FC } from 'react'
import { getTokens, revokeToken } from './server'

const TokenKindChip = createEnumChip<RevokeToken['kind']>({
  user: { item: 'token_kind_user', color: 'default' },
  agent: { item: 'agent', color: 'accent' },
}).EnumChip

/**
 * 全利用者のトークンの棚卸し。
 * 失効は行の削除で、発行し直すのは本人(エージェントは `/admin/agents/[id]`)なので、ここには発行の操作を置かない
 */
export const AdminTokensClient: FC = () => {
  const { t } = useLocale()
  const tz = useUserTimezone()
  const confirmAction = useConfirmAction()

  const list = usePagingList({
    load: async () => await parseAction(getTokens()),
    sort: {
      init: { column: 'createdAt', direction: 'descending' },
    },
  })

  return (
    <FlexCol // 列が多く、標準の幅では操作の列が枠の外に隠れる
      data-wide=''
      className='mx-auto max-w-6xl'
    >
      <ContentHeader icon={<KeyIcon />} title={t('token_manage')}>
        <ReloadButton onReload={list.reload} hasSeparator={false} />
      </ContentHeader>

      <MultiTable
        isSmart
        aria-label='token list'
        pagingList={list}
        columns={[
          {
            id: 'ownerName',
            name: t('token_owner'),
            isRowHeader: true,
            allowsSorting: true,
            minWidth: 150,
            defaultWidth: '1fr',
          },
          { id: 'kind', name: t('token_kind'), allowsSorting: true, minWidth: 100, defaultWidth: 110 },
          { id: 'name', name: t('agent_token'), allowsSorting: true, minWidth: 170, defaultWidth: '1fr' },
          { id: 'permission', name: t('token_permission'), allowsSorting: true, minWidth: 120, defaultWidth: 120 },
          { id: 'expiresAt', name: t('token_expiration'), allowsSorting: true, minWidth: 150 },
          { id: 'lastUsedAt', name: t('last_used'), allowsSorting: true, minWidth: 150 },
          { id: 'createdAt', name: t('issued_at'), allowsSorting: true, minWidth: 130 },
          { id: 'action', name: t('action'), allowsSorting: false, defaultWidth: 80 },
        ]}
      >
        {(item) => (
          <Table.Row key={item.id} id={item.id}>
            <Table.Cell>
              <div className='truncate'>{item.ownerName}</div>
              <div className='text-muted truncate font-mono text-xs' title={item.ownerEmail}>
                {item.ownerEmail}
              </div>
            </Table.Cell>
            <Table.Cell>
              <TokenKindChip value={item.kind} />
            </Table.Cell>
            <Table.Cell>
              <div className='truncate'>{item.name ?? '-'}</div>
              <div className='text-muted truncate font-mono text-xs'>{item.maskedToken}</div>
            </Table.Cell>
            <Table.Cell>
              <TokenPermissionChip value={item.permission} />
            </Table.Cell>
            <Table.Cell>
              <TokenExpiry expiresAt={item.expiresAt} />
            </Table.Cell>
            <Table.Cell>
              <div className='flex flex-wrap items-center gap-x-2 gap-y-1'>
                <span className='font-mono text-xs'>{dayformat(item.lastUsedAt, 'tz-minute', tz) || '-'}</span>
                {item.isStale && (
                  <Chip color='warning' variant='soft' size='sm' className='whitespace-nowrap'>
                    {t('token_stale')}
                  </Chip>
                )}
              </div>
            </Table.Cell>
            <Table.Cell className='font-mono text-xs'>{dayformat(item.createdAt, 'tz-minute', tz)}</Table.Cell>
            <ActionCell
              items={[
                {
                  template: 'none',
                  key: 'revoke',
                  icon: <TrashIcon />,
                  tooltip: t('revoke_token'),
                  variant: 'danger-soft',
                  onPress: () => {
                    const target = item.name ? `${item.ownerName} / ${item.name}` : item.ownerName
                    confirmAction(
                      {
                        title: t('revoke_token'),
                        text:
                          item.kind === 'agent'
                            ? t('msg_confirm_revoke_agent_token', { target })
                            : t('msg_confirm_revoke_token', { target }),
                      },
                      async () => {
                        try {
                          await parseAction(revokeToken({ kind: item.kind, id: item.id, hint: item.hint }))
                          notify.success(t('msg_revoked_token', { target }))
                        } finally {
                          // 再発行や削除で一覧が古くなっていると失敗するので、そのときも読み直す
                          list.reload()
                        }
                      },
                    )
                  },
                },
              ]}
            />
          </Table.Row>
        )}
      </MultiTable>

      <NoticePanel className='text-xs'>{t('msg_token_manage_desc', { days: STALE_TOKEN_DAYS })}</NoticePanel>
    </FlexCol>
  )
}
