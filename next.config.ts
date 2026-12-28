import type { NextConfig } from 'next'

const genBuildNo = () => {
  // JST(+9)固定で YYYYMMDDHHmm を生成
  const jst = new Date(Date.now() + 9 * 60 * 60 * 1000)
  const p = (n: number, d = 2) => String(n).padStart(d, '0')
  return `${jst.getUTCFullYear()}${p(jst.getUTCMonth() + 1)}${p(jst.getUTCDate())}${p(jst.getUTCHours())}${p(jst.getUTCMinutes())}`
}

/**
 * 全ルートへ付与するセキュリティヘッダ。
 *
 * CSP は frame-ancestors だけに絞ってある。script-src まで縛るには Next.js のインラインスクリプトへ
 * nonce を通す必要があり、MDXEditor / HeroUI のインラインスタイルも巻き込むため別対応とする。
 * 自身が OIDC プロバイダで /consent と /auth/signin を提供する以上、frame 埋め込みの禁止は必須。
 * X-Frame-Options は frame-ancestors 非対応の古いブラウザ向けの重複指定。
 */
const securityHeaders = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  // HTTPS 応答でのみ解釈されるため、http で動かす開発環境には影響しない
  ...(process.env.NODE_ENV === 'production'
    ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' }]
    : []),
]

/**
 * リバースプロキシ経由で localhost 以外のドメインから dev サーバーを開く場合の許可オリジン
 * (カンマ区切り)。dev リソース(/_next/*, /__nextjs*, HMR WebSocket)のクロスオリジン検査と、
 * Server Action の origin / host 一致検査の双方を通すために必要。
 * ドメイン名をソースへ残さないため、値は未追跡の .env.domain から渡す。
 *
 * env-util.ts は Next 起動前に評価される next.config.ts から解決できないため、
 * 上の NODE_ENV と同様に process.env を直接読む。
 */
const allowedOrigins = process.env.DEV_ALLOWED_ORIGINS?.split(',')
  .map((value) => value.trim())
  .filter(Boolean)

const nextConfig: NextConfig = {
  /* config options here */
  output: 'standalone',
  // MCP Apps の画面の HTML と、設計書を検査するワーカーのコードは実行時にファイルとして読むので、追跡に任せず明示する
  outputFileTracingIncludes: {
    '/api/mcp': [
      './src/generated/mcp-apps/*.html',
      './node_modules/markdown-design-doc-viewer-embed/{check.js,package.json}',
    ],
  },
  headers: async () => [
    { source: '/:path*', headers: securityHeaders },
    /**
     * 印刷用ページ。HTML 出力は出力メニューの画面がこのページを見えない iframe で開いて描くので、同一オリジンからの埋め込みだけ許す。
     * /consent・/auth/signin を含むほかのページは 'none' のまま
     */
    {
      source: '/print/:path*',
      headers: [
        { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
      ],
    },
    /**
     * アップロードファイルの配信。添付ファイルは利用者が中身を決められるので、万一ブラウザで直接開かれても
     * 同一オリジンのスクリプトとして動かないよう sandbox を足す(同じキーは後に書いたものが勝つ)。
     * `<img>` での表示には効かないので画像はそのまま使える
     */
    {
      source: '/api/upload/:path*',
      headers: [{ key: 'Content-Security-Policy', value: "frame-ancestors 'none'; sandbox" }],
    },
  ],
  env: {
    BUILD_NO: genBuildNo(),
  },
  ...(allowedOrigins?.length ? { allowedDevOrigins: allowedOrigins } : {}),
  experimental: {
    serverActions: {
      // 既定は1MB。schema.ts の MAX_IMAGE_SIZE(5MB)まで Server Action で受け取れるようにする
      bodySizeLimit: '6mb',
      ...(allowedOrigins?.length ? { allowedOrigins } : {}),
    },
    /**
     * typescript は @typescript/typescript6 のエイリアス(tsc バイナリを持たず tsc6 のみ)なので、
     * 既定の CLI チェッカーだと tsc を解決できずビルドが止まる。JS API チェッカーを使う。
     * TS7 での高速な型チェックは `pnpm typecheck`(@typescript/native の tsc)で行う。
     */
    useTypeScriptCli: false,
  },
}

export default nextConfig
