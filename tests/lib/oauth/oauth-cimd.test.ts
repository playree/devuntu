import { envu } from '@/lib/env-util'
import { cimdClientHost, isAllowedCimdClientId } from '@/lib/oauth/oauth-cimd'
import { isCimdClientEnabled } from '@/lib/oauth/oauth-cimd-policy'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllEnvs())

describe('認可サーバーメタデータ', () => {
  it.each([true, false])('CIMD が有効な場合だけ対応を広告する (enabled=%s)', async (enabled) => {
    vi.stubEnv('OIDC_CIMD_ENABLED', String(enabled))
    vi.stubEnv('OIDC_DCR_ENABLED', 'false')
    vi.resetModules()
    const { authServerMetadataHandler } = await import('@/lib/oauth/oauth-metadata')
    const response = await authServerMetadataHandler(
      new Request('http://localhost:3000/.well-known/oauth-authorization-server/api/auth'),
    )
    const metadata = await response.json()

    expect(response.status).toBe(200)
    expect(metadata).not.toHaveProperty('registration_endpoint')
    if (enabled) {
      expect(metadata).toHaveProperty('client_id_metadata_document_supported', true)
    } else {
      expect(metadata).not.toHaveProperty('client_id_metadata_document_supported')
    }
  })
})

describe('CIMD の許可ホスト', () => {
  it('ホスト名は小文字化して完全一致で判定し、ポートやパスは照合に使わない', () => {
    vi.stubEnv('OIDC_CIMD_ALLOWED_HOSTS', ' CLIENT.example.test , another.example.test ')
    const allowedHosts = envu.server.OIDC_CIMD_ALLOWED_HOSTS
    expect(allowedHosts).toEqual(['client.example.test', 'another.example.test'])
    expect(cimdClientHost('https://CLIENT.example.test:8443/metadata.json')).toBe('client.example.test')
    expect(isAllowedCimdClientId('https://client.example.test:8443/metadata.json', allowedHosts)).toBe(true)
    expect(isAllowedCimdClientId('https://sub.client.example.test/metadata.json', allowedHosts)).toBe(false)
  })

  it('許可リスト未設定では HTTPS の client_id を許可する', () => {
    vi.stubEnv('OIDC_CIMD_ENABLED', 'true')
    vi.stubEnv('OIDC_CIMD_ALLOWED_HOSTS', '')
    expect(isCimdClientEnabled('https://client.example.test/metadata.json')).toBe(true)
    expect(isCimdClientEnabled('http://client.example.test/metadata.json')).toBe(false)
    expect(cimdClientHost('invalid')).toBeUndefined()
  })

  it.each(['https://client.example.test', 'client.example.test:8443', 'client.example.test/path', ','])(
    '不正な設定 %s は許可リスト全体の誤開放を防ぐ',
    (entry) => {
      vi.stubEnv('OIDC_CIMD_ENABLED', 'true')
      vi.stubEnv('OIDC_CIMD_ALLOWED_HOSTS', entry)
      expect(() => envu.server.OIDC_CIMD_ALLOWED_HOSTS).toThrow()
      expect(isCimdClientEnabled('https://client.example.test/metadata.json')).toBe(false)
    },
  )
})
