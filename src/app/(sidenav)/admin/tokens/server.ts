'use server'

import { safeAuthAction } from '@/lib/action/action-server'
import { scRevokeToken } from '@/lib/schema/schema-auth'
import { listAllTokens, revokeToken as revoke } from '@/lib/token-inventory'

/** 全利用者のトークンの一覧。平文もハッシュも返さない */
export const getTokens = safeAuthAction
  .metadata({ actionName: 'getTokens', role: 'admin' })
  .action(async () => await listAllTokens())

export const revokeToken = safeAuthAction
  .metadata({ actionName: 'revokeToken', role: 'admin' })
  .inputSchema(scRevokeToken)
  .action(async ({ ctx: { user }, parsedInput }) => {
    await revoke(user.id, parsedInput)
    return { id: parsedInput.id }
  })
