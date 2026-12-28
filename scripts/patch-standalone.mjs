/**
 * standalone 出力の過不足を直す。`pnpm build`(next build の後)で自動実行される。
 *
 * ## 不足する `@swc/helpers` の ESM 実装を補う
 *
 * next の dist(CJS)は `require('@swc/helpers/_/_interop_require_default')` を使う。
 * `@swc/helpers` 0.5.23 の exports は `module-sync` 条件を先頭に持つため、require(esm) が有効な Node では
 * require であっても `esm/*.js` に解決される。一方 Turbopack のファイルトレースは require 条件で解決するので
 * standalone には `cjs/*.cjs` しか同梱されず、`node server.js` が MODULE_NOT_FOUND で起動できない。
 *
 * next 側で解決されたら(トレースが esm を含む、または `@swc/helpers` から `module-sync` が消える)この処理ごと削除する。
 *
 * ## 同梱された `src/` を、MCP Apps の画面の HTML だけ残して取り除く
 *
 * `src/lib/command/command-catalog.ts` は環境変数から作ったパス(`resolve` / `join` の結果)を fs 関数へ渡すため、
 * Turbopack のファイルトレースがビルド時にパスを決められず、`src/lib/command` の .ts を丸ごと
 * instrumentation のトレースへ含める。実行時に使うのはバンドル済みの `.next/server` だけなので不要。
 * instrumentation のトレースには `outputFileTracingExcludes` が効かず、`turbopackIgnore` コメントも効かないためここで消す。
 *
 * 画面の HTML(`src/generated/mcp-apps/`、next.config.ts の `outputFileTracingIncludes`)は実行時に読むので残す。
 * 無くてもサーバーは画面無しで動いてしまい漏れに気づけないため、揃っていなければビルドを失敗にする。
 *
 * ## 設計書を検査するコードが含まれているか確かめる
 *
 * `src/lib/wiki/wiki-design-doc-check.ts` のワーカーが実行時に読む。これも、無くても警告が返らないだけで漏れに気づけない。
 */
import { cp, readdir, rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listMcpAppViews } from './mcp-app-views.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const standaloneDir = path.join(projectRoot, '.next', 'standalone')

const exists = async (target) => {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

if (!(await exists(standaloneDir))) {
  console.log('[patch-standalone] .next/standalone が無いためスキップした')
  process.exit(0)
}

// next から見た実体を解決する(pnpm のバージョン付きディレクトリ名をハードコードしないため)
const nextRequire = createRequire(import.meta.resolve('next/package.json'))
const helpersDir = path.dirname(nextRequire.resolve('@swc/helpers/package.json'))
const esmSrc = path.join(helpersDir, 'esm')

if (!(await exists(esmSrc))) {
  throw new Error(`@swc/helpers の esm ディレクトリが見つからない: ${esmSrc}`)
}

const relative = path.relative(projectRoot, helpersDir)
if (relative.startsWith('..') || path.isAbsolute(relative)) {
  throw new Error(`@swc/helpers がプロジェクト外にあるためコピー先を決められない: ${helpersDir}`)
}

const esmDest = path.join(standaloneDir, relative, 'esm')
await cp(esmSrc, esmDest, { recursive: true })

const files = await readdir(esmDest)
console.log(
  `[patch-standalone] @swc/helpers/esm を ${files.length} ファイルコピーした: ${path.relative(projectRoot, esmDest)}`,
)

const checkFiles = ['check.js', 'package.json'].map((name) =>
  path.join('node_modules', 'markdown-design-doc-viewer-embed', name),
)
for (const file of checkFiles) {
  if (!(await exists(path.join(standaloneDir, file)))) {
    throw new Error(`設計書を検査するコードが standalone に無い: ${file}`)
  }
}

const appsPath = path.join('src', 'generated', 'mcp-apps')
const appsDest = path.join(standaloneDir, appsPath)
// ビルドした HTML ではなく画面のソースと比べ、HTML を作り損ねた画面にも気づけるようにする
const appViews = await listMcpAppViews(projectRoot)
const missingApps = []
for (const view of appViews) {
  if (!(await exists(path.join(appsDest, `${view}.html`)))) {
    missingApps.push(view)
  }
}
if (appViews.length === 0 || missingApps.length > 0) {
  throw new Error(`MCP Apps の画面が standalone に揃っていない: ${missingApps.join(', ') || '画面が 1 つも無い'}`)
}

/** `keep` とその上位のフォルダ以外を消す */
const removeExcept = async (dir, keep) => {
  for (const name of await readdir(dir)) {
    const target = path.join(dir, name)
    if (target === keep) {
      continue
    }
    if (keep.startsWith(target + path.sep)) {
      await removeExcept(target, keep)
    } else {
      await rm(target, { recursive: true, force: true })
    }
  }
}

const srcDest = path.join(standaloneDir, 'src')
await removeExcept(srcDest, appsDest)
console.log(
  `[patch-standalone] トレースで同梱された ${path.relative(projectRoot, srcDest)} から ${appsPath}(${appViews.length} 画面)以外を削除した`,
)
