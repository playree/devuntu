export const CIMD_DISCOVERY_ID = 'cimd'

/** URL のホスト名だけを表示・照合に使う。OAuth の client_id 自体は正規化しない。 */
export const cimdClientHost = (clientId: string): string | undefined => {
  const url = URL.parse(clientId)
  if (url?.protocol === 'https:' && !url.username && !url.password && !url.hash) {
    return url.hostname
  }
}

export const isAllowedCimdClientId = (clientId: string, allowedHosts: readonly string[]): boolean => {
  const host = cimdClientHost(clientId)
  return !!host && (allowedHosts.length === 0 || allowedHosts.includes(host))
}
