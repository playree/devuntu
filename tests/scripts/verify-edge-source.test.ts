import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('../../.github/scripts/verify-edge-source.sh', import.meta.url))
const maintenance = 'refs/heads/maintenance/v1.0.9'
const run = promisify(execFile)

describe('Release の edge ビルド元', () => {
  let repo: string
  let published: string
  let candidate: string

  const git = async (...args: string[]) => (await run('git', args, { cwd: repo })).stdout.trim()
  const commit = async (message: string) => {
    await git('commit', '--allow-empty', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  const verify = (ref: string, sha: string) => run('bash', [script, ref, sha], { cwd: repo })

  beforeEach(async () => {
    repo = mkdtempSync(join(tmpdir(), 'devuntu-release-'))
    await git('init', '-b', 'main')
    await git('config', 'user.name', 'Test')
    await git('config', 'user.email', 'test@example.invalid')
    await git('config', 'commit.gpgsign', 'false')
    await commit('Older release')
    await git('tag', 'v1.0.8')
    published = await commit('Published release')
    await git('tag', '-a', 'v1.0.9', '-m', 'Published release')
    candidate = await commit('Unpublished candidate')
    await git('update-ref', 'refs/remotes/origin/main', candidate)
    await git('switch', '--detach', published)
  })

  afterEach(() => rmSync(repo, { recursive: true, force: true }))

  it('main の候補と main 上の公開済みタグを通す', async () => {
    await verify('refs/heads/main', candidate)
    await verify('refs/tags/v1.0.9', published)
  })

  it('main の外では直近の公開タグから分岐した保守ブランチを通す', async () => {
    const hotfix = await commit('Hotfix')
    await verify(maintenance, hotfix)
    await expect(verify('refs/heads/develop', hotfix)).rejects.toMatchObject({ code: 1 })
  })

  it('未公開候補を取り込んだ保守ブランチを拒否する', async () => {
    await commit('Hotfix')
    await git('merge', '--no-ff', '-m', 'Merge candidate', candidate)
    await expect(verify(maintenance, await git('rev-parse', 'HEAD'))).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('must diverge from main'),
    })
    await expect(verify(maintenance, candidate)).rejects.toMatchObject({ code: 1 })
  })

  it('古い公開タグを起点とする新しい hotfix を拒否する', async () => {
    await git('switch', '--detach', 'v1.0.8')
    await expect(verify('refs/heads/maintenance/v1.0.8', await commit('Hotfix'))).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('must start from the latest release'),
    })
  })

  it('公開済み hotfix と同じ commit の作り直しを通す', async () => {
    const hotfix = await commit('Hotfix')
    await git('tag', 'v1.0.10')
    await verify(maintenance, hotfix)
    await expect(verify(maintenance, await commit('Unpublished follow-up'))).rejects.toMatchObject({ code: 1 })
    await git('switch', 'main')
    await git('merge', '--no-ff', '-m', 'Bring back hotfix', hotfix)
    await git('update-ref', 'refs/remotes/origin/main', await git('rev-parse', 'HEAD'))
    await verify('refs/tags/v1.0.10', hotfix)
  })

  it.each(['prisma/schema', 'prisma/migrations'])('保守ブランチの %s への変更を拒否する', async (path) => {
    mkdirSync(join(repo, path), { recursive: true })
    writeFileSync(join(repo, path, 'new-file'), '')
    await git('add', '--', path)
    await expect(verify(maintenance, await commit('Change Prisma'))).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('must preserve the Prisma schema and migrations'),
    })
  })
})
