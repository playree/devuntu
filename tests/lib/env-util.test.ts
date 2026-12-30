/**
 * 環境変数の読み取りの単体テスト
 *
 * 値の綴り違いが不可逆な操作へ落ちないことを確認する。
 */

import { AGENT_RUN_HISTORY_LIMIT, envu } from '@/lib/env-util'
import { afterEach, describe, expect, it, vi } from 'vitest'

const original = process.env.MAINTENANCE_ATTACHMENT_MODE

afterEach(() => {
  if (original === undefined) {
    delete process.env.MAINTENANCE_ATTACHMENT_MODE
  } else {
    process.env.MAINTENANCE_ATTACHMENT_MODE = original
  }
})

describe('MAINTENANCE_ATTACHMENT_MODE', () => {
  it('未設定なら delete', () => {
    delete process.env.MAINTENANCE_ATTACHMENT_MODE
    expect(envu.server.MAINTENANCE_ATTACHMENT_MODE).toBe('delete')
  })

  it.each(['off', 'dry-run', 'delete'])('許可された値はそのまま返す (%s)', (value) => {
    process.env.MAINTENANCE_ATTACHMENT_MODE = value
    expect(envu.server.MAINTENANCE_ATTACHMENT_MODE).toBe(value)
  })

  it('綴り違いは起動時に弾く', () => {
    // 黙って既定へ倒すと、止めたつもりの設定で実体が消える
    process.env.MAINTENANCE_ATTACHMENT_MODE = 'dry_run'
    expect(() => envu.server.MAINTENANCE_ATTACHMENT_MODE).toThrow()
  })
})

describe('SEARCH_ENGINE_INDEXING', () => {
  const originalIndexing = process.env.SEARCH_ENGINE_INDEXING

  afterEach(() => {
    if (originalIndexing === undefined) {
      delete process.env.SEARCH_ENGINE_INDEXING
    } else {
      process.env.SEARCH_ENGINE_INDEXING = originalIndexing
    }
  })

  it('未設定なら false', () => {
    // 設定を書き忘れた環境が検索結果へ載らないよう、既定はインデックス拒否側に倒す
    delete process.env.SEARCH_ENGINE_INDEXING
    expect(envu.server.SEARCH_ENGINE_INDEXING).toBe(false)
  })

  it('true でインデックスを許可する', () => {
    process.env.SEARCH_ENGINE_INDEXING = 'true'
    expect(envu.server.SEARCH_ENGINE_INDEXING).toBe(true)
  })

  it('false でインデックスを拒否する', () => {
    process.env.SEARCH_ENGINE_INDEXING = 'false'
    expect(envu.server.SEARCH_ENGINE_INDEXING).toBe(false)
  })

  it.each(['TRUE', 'False'])('大文字小文字は問わない (%s)', (value) => {
    process.env.SEARCH_ENGINE_INDEXING = value
    expect(envu.server.SEARCH_ENGINE_INDEXING).toBe(value.toLowerCase() === 'true')
  })

  it('空文字は未設定と同じ扱い', () => {
    process.env.SEARCH_ENGINE_INDEXING = ''
    expect(envu.server.SEARCH_ENGINE_INDEXING).toBe(false)
  })

  it.each(['ture', '1', 'yes', 'on'])('綴り違いは起動時に弾く (%s)', (value) => {
    // 黙って true 側へ倒すと、社内向けに立てた環境が検索結果へ載る
    process.env.SEARCH_ENGINE_INDEXING = value
    expect(() => envu.server.SEARCH_ENGINE_INDEXING).toThrow()
  })
})

describe('SEARCH_ENGINE_ROBOTS_ALLOW', () => {
  const originalRobotsAllow = process.env.SEARCH_ENGINE_ROBOTS_ALLOW

  afterEach(() => {
    if (originalRobotsAllow === undefined) {
      delete process.env.SEARCH_ENGINE_ROBOTS_ALLOW
    } else {
      process.env.SEARCH_ENGINE_ROBOTS_ALLOW = originalRobotsAllow
    }
  })

  it('未設定なら false', () => {
    // 書き忘れた環境の robots.txt を開けないよう、既定はクロール拒否側に倒す
    delete process.env.SEARCH_ENGINE_ROBOTS_ALLOW
    expect(envu.server.SEARCH_ENGINE_ROBOTS_ALLOW).toBe(false)
  })

  it('true でクロールを許可する', () => {
    process.env.SEARCH_ENGINE_ROBOTS_ALLOW = 'true'
    expect(envu.server.SEARCH_ENGINE_ROBOTS_ALLOW).toBe(true)
  })

  it('空文字は未設定と同じ扱い', () => {
    process.env.SEARCH_ENGINE_ROBOTS_ALLOW = ''
    expect(envu.server.SEARCH_ENGINE_ROBOTS_ALLOW).toBe(false)
  })

  it.each(['ture', '1', 'yes', 'on'])('綴り違いは起動時に弾く (%s)', (value) => {
    process.env.SEARCH_ENGINE_ROBOTS_ALLOW = value
    expect(() => envu.server.SEARCH_ENGINE_ROBOTS_ALLOW).toThrow()
  })
})

describe('TWO_FA_REQUIRED', () => {
  const originalTwoFa = process.env.TWO_FA_REQUIRED

  afterEach(() => {
    if (originalTwoFa === undefined) {
      delete process.env.TWO_FA_REQUIRED
    } else {
      process.env.TWO_FA_REQUIRED = originalTwoFa
    }
  })

  it('未設定なら true', () => {
    delete process.env.TWO_FA_REQUIRED
    expect(envu.server.TWO_FA_REQUIRED).toBe(true)
  })

  it('false で無効になる', () => {
    process.env.TWO_FA_REQUIRED = 'false'
    expect(envu.server.TWO_FA_REQUIRED).toBe(false)
  })

  it('綴り違いは起動時に弾く', () => {
    // 既定が true の変数でも、黙って既定へ倒すと止めたつもりの 2FA が有効なままになる
    process.env.TWO_FA_REQUIRED = 'flase'
    expect(() => envu.server.TWO_FA_REQUIRED).toThrow()
  })
})

/** 実行履歴の保持は運用者が変える値なので、読み取りのたびに元へ戻す */
const restoreEnv = (key: string): void => {
  const before = process.env[key]
  afterEach(() => {
    if (before === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = before
    }
  })
}

describe('MCP_TOKEN_EXPIRATION_REQUIRED', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('既定では無期限のトークンも発行でき、true のときだけ期限を必須にする', () => {
    vi.stubEnv('MCP_TOKEN_EXPIRATION_REQUIRED', undefined)
    expect(envu.server.MCP_TOKEN_EXPIRATION_REQUIRED).toBe(false)
    vi.stubEnv('MCP_TOKEN_EXPIRATION_REQUIRED', 'true')
    expect(envu.server.MCP_TOKEN_EXPIRATION_REQUIRED).toBe(true)
  })
})

describe('PASSWORDLESS_AUTH_ENABLED', () => {
  restoreEnv('PASSWORDLESS_AUTH_ENABLED')
  restoreEnv('DISABLE_PASSWORD_AUTH')

  it('新旧どちらも未設定なら false(パスワード認証)', () => {
    delete process.env.PASSWORDLESS_AUTH_ENABLED
    delete process.env.DISABLE_PASSWORD_AUTH
    expect(envu.server.PASSWORDLESS_AUTH_ENABLED).toBe(false)
    expect(envu.server.DEPRECATED_PASSWORDLESS_AUTH_SET).toBe(false)
  })

  it.each([
    ['true', true],
    ['false', false],
  ])('新名の値を使う (%s)', (value, expected) => {
    process.env.PASSWORDLESS_AUTH_ENABLED = value
    delete process.env.DISABLE_PASSWORD_AUTH
    expect(envu.server.PASSWORDLESS_AUTH_ENABLED).toBe(expected)
  })

  it('新名が未設定なら旧名 DISABLE_PASSWORD_AUTH を読む', () => {
    // 旧名を無視すると、更新しただけでパスワードを持たない利用者がサインインできなくなる
    delete process.env.PASSWORDLESS_AUTH_ENABLED
    process.env.DISABLE_PASSWORD_AUTH = 'true'
    expect(envu.server.PASSWORDLESS_AUTH_ENABLED).toBe(true)
    expect(envu.server.DEPRECATED_PASSWORDLESS_AUTH_SET).toBe(true)
  })

  it('新旧両方あれば新名を優先する', () => {
    process.env.PASSWORDLESS_AUTH_ENABLED = 'false'
    process.env.DISABLE_PASSWORD_AUTH = 'true'
    expect(envu.server.PASSWORDLESS_AUTH_ENABLED).toBe(false)
    expect(envu.server.DEPRECATED_PASSWORDLESS_AUTH_SET).toBe(true)
  })

  it.each(['PASSWORDLESS_AUTH_ENABLED', 'DISABLE_PASSWORD_AUTH'])('綴り違いは起動時に弾く (%s)', (key) => {
    delete process.env.PASSWORDLESS_AUTH_ENABLED
    delete process.env.DISABLE_PASSWORD_AUTH
    process.env[key] = '1'
    expect(() => envu.server.PASSWORDLESS_AUTH_ENABLED).toThrow()
  })
})

describe('AGENT_RUN_RETENTION_DAYS / COMMAND_RUN_RETENTION_DAYS', () => {
  restoreEnv('AGENT_RUN_RETENTION_DAYS')
  restoreEnv('COMMAND_RUN_RETENTION_DAYS')

  it('未設定なら90日', () => {
    delete process.env.AGENT_RUN_RETENTION_DAYS
    delete process.env.COMMAND_RUN_RETENTION_DAYS
    expect(envu.server.AGENT_RUN_RETENTION_DAYS).toBe(90)
    expect(envu.server.COMMAND_RUN_RETENTION_DAYS).toBe(90)
  })

  it('設定した日数を返す', () => {
    process.env.AGENT_RUN_RETENTION_DAYS = '7'
    process.env.COMMAND_RUN_RETENTION_DAYS = '365'
    expect(envu.server.AGENT_RUN_RETENTION_DAYS).toBe(7)
    expect(envu.server.COMMAND_RUN_RETENTION_DAYS).toBe(365)
  })

  it.each(['0', '-1', '1.5', 'ninety'])('1以上の整数でなければ起動時に弾く (%s)', (value) => {
    // 0 や負数を通すと、掃除が「すべての履歴」を対象にしてしまう
    process.env.AGENT_RUN_RETENTION_DAYS = value
    process.env.COMMAND_RUN_RETENTION_DAYS = value
    expect(() => envu.server.AGENT_RUN_RETENTION_DAYS).toThrow()
    expect(() => envu.server.COMMAND_RUN_RETENTION_DAYS).toThrow()
  })

  it.each(['1e100', '100000001'])('Date の範囲を超える日数は起動時に弾く (%s)', (value) => {
    // 境界が Invalid Date になると Prisma が受け付けず、掃除が丸ごと止まる
    process.env.AGENT_RUN_RETENTION_DAYS = value
    process.env.COMMAND_RUN_RETENTION_DAYS = value
    expect(() => envu.server.AGENT_RUN_RETENTION_DAYS).toThrow()
    expect(() => envu.server.COMMAND_RUN_RETENTION_DAYS).toThrow()
  })

  it('上限ちょうどは通り、境界が Date として有効', () => {
    process.env.AGENT_RUN_RETENTION_DAYS = '100000000'
    process.env.COMMAND_RUN_RETENTION_DAYS = '100000000'
    expect(envu.server.AGENT_RUN_RETENTION_DAYS).toBe(100_000_000)
    expect(envu.server.COMMAND_RUN_RETENTION_DAYS).toBe(100_000_000)
    const before = new Date(Date.now() - envu.server.COMMAND_RUN_RETENTION_DAYS * 24 * 60 * 60 * 1000)
    expect(Number.isNaN(before.getTime())).toBe(false)
  })
})

describe('AGENT_RUN_TIMEOUT_MIN', () => {
  restoreEnv('AGENT_RUN_TIMEOUT_MIN')

  it('未設定なら60分', () => {
    delete process.env.AGENT_RUN_TIMEOUT_MIN
    expect(envu.server.AGENT_RUN_TIMEOUT_MIN).toBe(60)
  })

  it.each(['10', '210', '1440'])('10分から24時間までは設定できる (%s)', (value) => {
    process.env.AGENT_RUN_TIMEOUT_MIN = value
    expect(envu.server.AGENT_RUN_TIMEOUT_MIN).toBe(Number(value))
  })

  it.each(['9', '1441', '60.5', 'long'])('範囲外や整数でなければ起動時に弾く (%s)', (value) => {
    process.env.AGENT_RUN_TIMEOUT_MIN = value
    expect(() => envu.server.AGENT_RUN_TIMEOUT_MIN).toThrow()
  })
})

describe('AGENT_RUN_KEEP', () => {
  restoreEnv('AGENT_RUN_KEEP')

  it('未設定なら500件', () => {
    delete process.env.AGENT_RUN_KEEP
    expect(envu.server.AGENT_RUN_KEEP).toBe(500)
  })

  it('画面が出せる件数までは下げられる', () => {
    process.env.AGENT_RUN_KEEP = String(AGENT_RUN_HISTORY_LIMIT)
    expect(envu.server.AGENT_RUN_KEEP).toBe(AGENT_RUN_HISTORY_LIMIT)
  })

  it('画面が出せる件数を下回ると起動時に弾く', () => {
    // 下回ると「一覧に出ているのに実体が無い」履歴が生まれる
    process.env.AGENT_RUN_KEEP = String(AGENT_RUN_HISTORY_LIMIT - 1)
    expect(() => envu.server.AGENT_RUN_KEEP).toThrow()
  })

  it.each(['0', '-1', '500.5', 'many'])('整数でなければ起動時に弾く (%s)', (value) => {
    process.env.AGENT_RUN_KEEP = value
    expect(() => envu.server.AGENT_RUN_KEEP).toThrow()
  })
})

describe('COMMAND_RUN_KEEP', () => {
  restoreEnv('COMMAND_RUN_KEEP')

  it('未設定なら300件', () => {
    delete process.env.COMMAND_RUN_KEEP
    expect(envu.server.COMMAND_RUN_KEEP).toBe(300)
  })

  it('設定した件数を返す', () => {
    process.env.COMMAND_RUN_KEEP = '10'
    expect(envu.server.COMMAND_RUN_KEEP).toBe(10)
  })

  it.each(['0', '-1', '10.5', 'ten'])('1以上の整数でなければ起動時に弾く (%s)', (value) => {
    process.env.COMMAND_RUN_KEEP = value
    expect(() => envu.server.COMMAND_RUN_KEEP).toThrow()
  })
})

describe('RELEASE_NOTES_REPO', () => {
  const originalRepo = process.env.RELEASE_NOTES_REPO

  afterEach(() => {
    if (originalRepo === undefined) {
      delete process.env.RELEASE_NOTES_REPO
    } else {
      process.env.RELEASE_NOTES_REPO = originalRepo
    }
  })

  it('未設定なら上流リポジトリ', () => {
    delete process.env.RELEASE_NOTES_REPO
    expect(envu.server.RELEASE_NOTES_REPO).toBe('playree/devuntu')
  })

  it('設定したリポジトリを返す', () => {
    process.env.RELEASE_NOTES_REPO = ' example-org/devuntu.fork '
    expect(envu.server.RELEASE_NOTES_REPO).toBe('example-org/devuntu.fork')
  })

  it.each([
    'https://github.com/example/devuntu',
    'devuntu',
    'example/devuntu/releases',
    'example/dev untu',
    '../repo',
    './repo',
    'owner/..',
    'owner/.',
  ])('owner/repo 形式以外は起動時に弾く (%s)', (value) => {
    // 黙って取得に失敗すると、リリースノートが空になった理由に気づけない
    process.env.RELEASE_NOTES_REPO = value
    expect(() => envu.server.RELEASE_NOTES_REPO).toThrow()
  })
})

describe('GITLAB_URLS', () => {
  const originalUrls = process.env.GITLAB_URLS

  afterEach(() => {
    if (originalUrls === undefined) {
      delete process.env.GITLAB_URLS
    } else {
      process.env.GITLAB_URLS = originalUrls
    }
  })

  it('未設定なら空(GitLab 連携は無効)', () => {
    delete process.env.GITLAB_URLS
    expect(envu.server.GITLAB_URLS).toEqual([])
  })

  it('カンマ区切りを正規化し、重複を除く', () => {
    process.env.GITLAB_URLS = ' https://GitLab.com/ ,https://example.com/gitlab/,, https://gitlab.com'
    expect(envu.server.GITLAB_URLS).toEqual(['https://gitlab.com', 'https://example.com/gitlab'])
  })

  it.each(['gitlab.com', 'ftp://gitlab.com', 'https://user:pass@gitlab.com'])(
    'URL として読めない値は起動時に弾く (%s)',
    (value) => {
      // 黙って捨てると、GitLab の URL が登録できない理由に気づけない
      process.env.GITLAB_URLS = `https://gitlab.com,${value}`
      expect(() => envu.server.GITLAB_URLS).toThrow()
    },
  )
})

describe('RELEASE_NOTES_LIMIT', () => {
  const originalLimit = process.env.RELEASE_NOTES_LIMIT

  afterEach(() => {
    if (originalLimit === undefined) {
      delete process.env.RELEASE_NOTES_LIMIT
    } else {
      process.env.RELEASE_NOTES_LIMIT = originalLimit
    }
  })

  it('未設定なら20件', () => {
    delete process.env.RELEASE_NOTES_LIMIT
    expect(envu.server.RELEASE_NOTES_LIMIT).toBe(20)
  })

  it.each([1, 50, 100])('1〜100 の整数はそのまま返す (%i)', (value) => {
    process.env.RELEASE_NOTES_LIMIT = String(value)
    expect(envu.server.RELEASE_NOTES_LIMIT).toBe(value)
  })

  it.each(['0', '101', '1.5', 'abc'])('範囲外や整数以外は起動時に弾く (%s)', (value) => {
    // GitHub API は100を超える per_page を黙って100に丸める
    process.env.RELEASE_NOTES_LIMIT = value
    expect(() => envu.server.RELEASE_NOTES_LIMIT).toThrow()
  })
})

describe('整数の環境変数(getEnvInt)', () => {
  restoreEnv('SMTP_PORT')
  restoreEnv('COMMAND_MAX_CONCURRENT')

  it.each(['abc', '25.5', ''])('必須の値が整数でなければ弾く (%s)', (value) => {
    // NaN のまま返すと接続先ポートが不正なまま実行時まで気づけない
    process.env.SMTP_PORT = value
    expect(() => envu.server.SMTP_PORT).toThrow()
  })

  it('前後の空白は無視する', () => {
    process.env.SMTP_PORT = ' 587 '
    expect(envu.server.SMTP_PORT).toBe(587)
  })

  it('空文字は未設定と同じく既定値になる', () => {
    process.env.COMMAND_MAX_CONCURRENT = ''
    expect(envu.server.COMMAND_MAX_CONCURRENT).toBe(2)
  })
})

describe('DEFAULT_TIMEZONE', () => {
  restoreEnv('DEFAULT_TIMEZONE')

  it('未設定なら Asia/Tokyo', () => {
    delete process.env.DEFAULT_TIMEZONE
    expect(envu.server.DEFAULT_TIMEZONE).toBe('Asia/Tokyo')
  })

  it('設定したタイムゾーンを返す', () => {
    process.env.DEFAULT_TIMEZONE = 'America/New_York'
    expect(envu.server.DEFAULT_TIMEZONE).toBe('America/New_York')
  })

  it('タイムゾーンとして解釈できない値は弾く', () => {
    process.env.DEFAULT_TIMEZONE = 'Asia/Tokio'
    expect(() => envu.server.DEFAULT_TIMEZONE).toThrow()
  })

  it('固定オフセットは IANA 名ではないので弾く', () => {
    process.env.DEFAULT_TIMEZONE = '-05:00'
    expect(() => envu.server.DEFAULT_TIMEZONE).toThrow()
  })
})

describe('ボードノートの上限と保持期間', () => {
  const KEYS = [
    'BOARD_MEMORY_MAX_COUNT',
    'BOARD_KNOWLEDGE_MAX_COUNT',
    'BOARD_NOTE_REVISION_MAX_PER_NOTE',
    'BOARD_NOTE_REVISION_RETENTION_DAYS',
  ] as const
  KEYS.forEach(restoreEnv)

  it('未設定なら既定値', () => {
    KEYS.forEach((key) => delete process.env[key])
    expect(envu.server.BOARD_MEMORY_MAX_COUNT).toBe(200)
    expect(envu.server.BOARD_KNOWLEDGE_MAX_COUNT).toBe(100)
    expect(envu.server.BOARD_NOTE_REVISION_MAX_PER_NOTE).toBe(50)
    expect(envu.server.BOARD_NOTE_REVISION_RETENTION_DAYS).toBe(365)
  })

  it('設定した値を返す', () => {
    KEYS.forEach((key) => (process.env[key] = '3'))
    KEYS.forEach((key) => expect(envu.server[key]).toBe(3))
  })

  it.each(['0', '-1', '1.5', 'abc'])('1 未満や整数でない値は起動時に弾く (%s)', (value) => {
    KEYS.forEach((key) => {
      process.env[key] = value
      expect(() => envu.server[key]).toThrow()
    })
  })
})

describe('Wiki の版の保持期間・上限・まとめる時間・残す直近の版の数', () => {
  const KEYS = [
    'WIKI_REVISION_RETENTION_DAYS',
    'WIKI_REVISION_MAX_PER_PAGE',
    'WIKI_REVISION_MERGE_MINUTES',
    'WIKI_REVISION_KEEP_RECENT',
  ] as const
  KEYS.forEach(restoreEnv)

  it('未設定なら既定値', () => {
    KEYS.forEach((key) => delete process.env[key])
    expect(envu.server.WIKI_REVISION_RETENTION_DAYS).toBe(7)
    expect(envu.server.WIKI_REVISION_MAX_PER_PAGE).toBe(50)
    expect(envu.server.WIKI_REVISION_MERGE_MINUTES).toBe(10)
    expect(envu.server.WIKI_REVISION_KEEP_RECENT).toBe(2)
  })

  it('設定した値を返す', () => {
    KEYS.forEach((key) => (process.env[key] = '3'))
    KEYS.forEach((key) => expect(envu.server[key]).toBe(3))
  })

  it('まとめる時間と残す直近の版の数は 0 を許す', () => {
    process.env.WIKI_REVISION_MERGE_MINUTES = '0'
    expect(envu.server.WIKI_REVISION_MERGE_MINUTES).toBe(0)
    process.env.WIKI_REVISION_KEEP_RECENT = '0'
    expect(envu.server.WIKI_REVISION_KEEP_RECENT).toBe(0)
    process.env.WIKI_REVISION_RETENTION_DAYS = '0'
    expect(() => envu.server.WIKI_REVISION_RETENTION_DAYS).toThrow()
    process.env.WIKI_REVISION_MAX_PER_PAGE = '0'
    expect(() => envu.server.WIKI_REVISION_MAX_PER_PAGE).toThrow()
  })

  it.each(['-1', '1.5', 'abc'])('負の値や整数でない値は起動時に弾く (%s)', (value) => {
    KEYS.forEach((key) => {
      process.env[key] = value
      expect(() => envu.server[key]).toThrow()
    })
  })
})

describe('MCP_EVENTS_WEBHOOK_ENABLED', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('既定では無効で、true のときだけ有効にする', () => {
    vi.stubEnv('MCP_EVENTS_WEBHOOK_ENABLED', undefined)
    expect(envu.server.MCP_EVENTS_WEBHOOK_ENABLED).toBe(false)
    vi.stubEnv('MCP_EVENTS_WEBHOOK_ENABLED', 'true')
    expect(envu.server.MCP_EVENTS_WEBHOOK_ENABLED).toBe(true)
  })
})
