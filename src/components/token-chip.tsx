'use client'

import { createEnumChip } from '@/components/enum-chip'
import type { McpTokenPermission } from '@/generated/prisma/enums'
import { useUserTimezone } from '@/lib/auth/use-timezone'
import { dayformat, nowDate } from '@/lib/day'
import { useLocale } from '@/locale/client'
import { Chip } from '@heroui/react'
import { FC } from 'react'

export const { EnumChip: TokenPermissionChip, useOptions: useTokenPermissionOptions } =
  createEnumChip<McpTokenPermission>({
    readWrite: { item: 'token_read_write', color: 'default' },
    readOnly: { item: 'token_read_only', color: 'success' },
  })

/** トークンの有効期限。期限切れは検証側で弾かれるので、削除を促すために一覧で見えるようにする */
export const TokenExpiry: FC<{ expiresAt: Date | null }> = ({ expiresAt }) => {
  const { t } = useLocale()
  const tz = useUserTimezone()

  if (!expiresAt) {
    return <span className='text-xs opacity-70'>{t('no_expiration')}</span>
  }
  const isExpired = expiresAt <= nowDate()
  return (
    <div className='flex flex-wrap items-center gap-x-2 gap-y-1'>
      <span className='font-mono text-xs'>{dayformat(expiresAt, 'tz-minute', tz)}</span>
      {isExpired && (
        <Chip color='warning' variant='soft'>
          {t('token_expired')}
        </Chip>
      )}
    </div>
  )
}
