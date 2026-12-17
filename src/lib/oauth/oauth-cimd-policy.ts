import { envu } from '../env-util'
import { logger } from '../logger'
import { cimdClientHost, isAllowedCimdClientId } from './oauth-cimd'

export const isCimdClientEnabled = (clientId: string): boolean => {
  if (!envu.server.OIDC_CIMD_ENABLED) {
    return false
  }

  const host = cimdClientHost(clientId)
  try {
    if (isAllowedCimdClientId(clientId, envu.server.OIDC_CIMD_ALLOWED_HOSTS)) {
      return true
    }
  } catch (error) {
    logger.error({ error }, 'OIDC_CIMD_ALLOWED_HOSTS is invalid')
    return false
  }

  logger.info({ host, reason: host ? 'host not allowed' : 'invalid client ID' }, 'cimd rejected')
  return false
}
