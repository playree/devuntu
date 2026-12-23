/**
 * 動的クライアント登録で受け付けるリダイレクトURIの単体テスト
 *
 * `POST /oauth2/register` は未認証で叩けるため、認可コードの戻り先をローカルに閉じておく
 * この判定が、外部へコードを流すクライアントを登録させないための門番になる。
 */

import { isAllowableRedirectUri, isAllowedRegistration, isLocalRedirectUri } from '@/lib/oauth/oauth-registration'
import { describe, expect, it } from 'vitest'

describe('isLocalRedirectUri', () => {
  it.each(['http://localhost:8080/callback', 'http://127.0.0.1:0/cb', 'http://[::1]:1/cb', 'http://localhost/cb'])(
    'ループバックの http を受け入れる: %s',
    (uri) => {
      expect(isLocalRedirectUri(uri)).toBe(true)
    },
  )

  it('逆ドメイン形式の private-use スキームを受け入れる', () => {
    expect(isLocalRedirectUri('com.example.app:/oauth')).toBe(true)
  })

  it.each([
    'https://evil.example/cb',
    'http://evil.example/cb',
    // ループバックに見せかけたホスト名を通さない
    'http://localhost.evil.example/cb',
    'http://localhost./cb',
    // https はループバックでも native クライアントとしては認められない
    'https://localhost:8080/cb',
  ])('外部に戻る URI を拒否する: %s', (uri) => {
    expect(isLocalRedirectUri(uri)).toBe(false)
  })

  it.each(['javascript:alert(1)', 'data:text/html,x', 'file:///tmp/cb', 'mailto:a@example.com'])(
    '危険なスキームを拒否する: %s',
    (uri) => {
      expect(isLocalRedirectUri(uri)).toBe(false)
    },
  )

  it('ドットを含まないスキームは private-use とみなさない', () => {
    expect(isLocalRedirectUri('myapp:/oauth')).toBe(false)
  })

  it('URL としてパースできない文字列を拒否する', () => {
    expect(isLocalRedirectUri('not a url')).toBe(false)
  })
})

describe('isAllowedRegistration', () => {
  const allowed = ['https://claude.ai/api/mcp/auth_callback']

  it('すべてローカルなら受け入れる', () => {
    expect(isAllowedRegistration(['http://localhost:1/cb', 'com.example.app:/oauth'])).toBe(true)
  })

  it('1つでも外部に戻るものが混ざれば拒否する', () => {
    expect(isAllowedRegistration(['http://localhost:1/cb', 'https://evil.example/cb'])).toBe(false)
  })

  it('空配列と未指定を拒否する', () => {
    expect(isAllowedRegistration([])).toBe(false)
    expect(isAllowedRegistration(undefined)).toBe(false)
  })

  it('許可リストに完全一致する https を受け入れる', () => {
    expect(isAllowedRegistration(['https://claude.ai/api/mcp/auth_callback'], allowed)).toBe(true)
  })

  it('許可リストの URI とローカルの URI の混在を受け入れる', () => {
    expect(isAllowedRegistration(['https://claude.ai/api/mcp/auth_callback', 'http://localhost:1/cb'], allowed)).toBe(
      true,
    )
  })

  it.each([
    'https://claude.ai/api/mcp/auth_callback/',
    'https://claude.ai/api/mcp/auth_callback?x=1',
    'https://claude.ai.evil.example/api/mcp/auth_callback',
    'https://evil.example/cb',
  ])('許可リストに完全一致しない https を拒否する: %s', (uri) => {
    expect(isAllowedRegistration([uri], allowed)).toBe(false)
  })

  it('許可リストの URI に許可外の URI が混ざれば拒否する', () => {
    expect(isAllowedRegistration(['https://claude.ai/api/mcp/auth_callback', 'https://evil.example/cb'], allowed)).toBe(
      false,
    )
  })

  it('VS Code の登録は、vscode.dev の戻り先を 2 つとも許可したときだけ受け入れる', () => {
    const external = ['https://insiders.vscode.dev/redirect', 'https://vscode.dev/redirect']
    const uris = [...external, 'http://127.0.0.1/', 'http://127.0.0.1:33418/']
    expect(isAllowedRegistration(uris)).toBe(false)
    expect(isAllowedRegistration(uris, external.slice(0, 1))).toBe(false)
    expect(isAllowedRegistration(uris, external.slice(1))).toBe(false)
    expect(isAllowedRegistration(uris, external)).toBe(true)
  })

  it('許可リストが無ければ https を拒否する', () => {
    expect(isAllowedRegistration(['https://claude.ai/api/mcp/auth_callback'])).toBe(false)
  })

  it.each(['https://claude.ai/api/mcp/auth_callback', { length: 1 }, [1]])(
    '配列の文字列でない値を拒否する: %j',
    (value) => {
      expect(isAllowedRegistration(value, allowed)).toBe(false)
    },
  )
})

describe('isAllowableRedirectUri', () => {
  it('ループバック以外の https を受け入れる', () => {
    expect(isAllowableRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true)
  })

  it.each([
    'http://mcp.example/cb',
    'https://localhost/cb',
    'https://localhost./cb',
    'https://app.localhost/cb',
    'https://127.0.0.1/cb',
    'https://127.0.0.2/cb',
    'https://127.1/cb',
    'https://[::1]/cb',
    'https://[::ffff:127.0.0.1]/cb',
    'https://user:pass@mcp.example/cb',
    'https://mcp.example/cb#frag',
    'com.example.app:/oauth',
    'not a url',
  ])('native として登録できない URI を拒否する: %s', (uri) => {
    expect(isAllowableRedirectUri(uri)).toBe(false)
  })
})
