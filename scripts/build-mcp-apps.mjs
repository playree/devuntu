/**
 * MCP Apps の画面(`src/mcp-apps/<画面>/`)を、それぞれ 1 ファイルの HTML にまとめる。`pnpm build` の最初に自動で実行される。
 *
 * 画面は AI クライアントのサンドボックスの中で動き、外部のファイルを読めないので、JavaScript と CSS を HTML へ埋め込む。
 * 出力先は `src/generated/mcp-apps/`(Git の管理外)。サーバーは `src/lib/mcp/mcp-apps.ts` で読む。
 */
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'
import { listMcpAppViews } from './mcp-app-views.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = path.join(projectRoot, 'src', 'mcp-apps')
const outDir = path.join(projectRoot, 'src', 'generated', 'mcp-apps')

/**
 * mermaid の図をテキストで出す処理。使うのは SVG だけだが、1 ファイルにまとめると後から読む分もすべて入るので、
 * 読み込みの表を空にして除く
 */
const withoutMermaidAscii = {
  name: 'without-mermaid-ascii',
  enforce: 'pre',
  load: (id) =>
    /\/mermaid\/dist\/ascii\/generated\/loaders\.js$/.test(id) ? 'export const ASCII_LOADERS = {}' : undefined,
}

const views = await listMcpAppViews(projectRoot)

// 無くなった画面の HTML を残さない
await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })

for (const view of views) {
  const tmpDir = path.join(outDir, `tmp-${view}`)
  await build({
    root: path.join(srcDir, view),
    configFile: false,
    // .env の値を画面に混ぜない
    envDir: false,
    publicDir: false,
    logLevel: 'warn',
    // Next.js 用の postcss.config.mjs(Tailwind CSS)を読ませない
    css: { postcss: {} },
    resolve: { alias: { '@': path.join(projectRoot, 'src') } },
    plugins: [withoutMermaidAscii, viteSingleFile()],
    build: {
      outDir: tmpDir,
      emptyOutDir: true,
      target: 'es2022',
      // light-dark() を持つ版。古い版を対象にすると OS の設定だけを見る形に変換され、ホストが渡すテーマに従わなくなる
      cssTarget: ['chrome123', 'firefox120', 'safari17.5'],
    },
  })
  const file = path.join(outDir, `${view}.html`)
  await rename(path.join(tmpDir, 'index.html'), file)
  await rm(tmpDir, { recursive: true, force: true })
  console.log(`[build-mcp-apps] ${path.relative(projectRoot, file)} (${Math.round((await stat(file)).size / 1024)} KB)`)
}
