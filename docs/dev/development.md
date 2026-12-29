---
type: design_doc
title: 開発
updated: 2026-12-29
---

# 開発

Devuntu 自体を開発する人向けの、環境構築・ビルド・パッケージ管理の手順。
ブランチ・コミット・PR の出し方とコーディングルールは [CONTRIBUTING.md](../../CONTRIBUTING.md)、
開発者向けドキュメントの一覧は [README.md](README.md) を参照。
セルフホストの導入手順は [installation.md](../admin/installation.md)、運用(バックアップ)は [operations.md](../admin/operations.md) を参照。

## 設計上の決めごと

コードを読んだだけでは分からない前提を残しておく。

### チケットはボードを移動しない

`Ticket.boardId` は**作成時にだけ決まり、以後変更しない**。今後もボード移動を許容する予定は無い。

- 作成は `scCreateTicket`(`src/lib/schema/schema-ticket.ts`)と MCP の `create_ticket` が `boardId` を受け取る
- 更新側の `scPatchTicket` と MCP の `update_ticket` には `boardId` が無く、画面にもボードを変える導線は無い
- かんばんの DnD(`moveTicket` → `moveTicketToLane`)は同一ボード内のレーン移動と並び替えだけ

この前提のうえで、チケットの本文に貼った画像の可視範囲は `Attachment.boardId` **1つ**で決めている
(Wiki の添付は `wikiSpaceId`。配信の `/api/upload/<キー>` と MCP の `get_image` / `get_file` が `findViewableAttachment` で同じ判定を通る)。チケットが動かないので、
保存済みの本文と添付のボードがずれるのは「別のボードの画像URLを貼り回したとき」だけになる。
`reassignContentAttachments`(`src/lib/ticket/ticket-write.ts`)がその場合に付け替えを行わないのはこのため。
動かしてしまうと、元のボードの本文からその画像が読めなくなる。

**ボード移動を入れる場合は、移動処理と同時に本文・コメントに貼られた添付の扱い(移動先ボードへの
付け替え、または複製)を決めること。** 何もしないと移動先のメンバーから画像が 404 になる。

### スマホ幅での共通レイアウト

- 768px 未満では、サイドナビ付きページの本文とチケット詳細ドロワーの左右余白を各 8px に揃える。
- 同じ幅では、かんばんフィルタの入力欄の左右端をレーン内のカードに揃え、フィルタ本文の下余白を 8px にする。
- 640px 未満では、フォーム・ダイアログ・確認モーダルと画面端の間を左右各 4px にする。内側の左右余白は各 16px とし、チケット作成フォームには各 8px を使う。
- 同じ幅では、`DialogModal` の見出しと本文の間は 8px、通常のモーダルの本文とフッター間のマージンは 12px にする。
- 画像のライトボックスは画面幅にかかわらず全画面で表示する。

## 開発用インフラ起動

開発に必要なのは DB(`db`サービス)とオブジェクトストレージ(`s3`サービス)のみ。まとめて起動・停止する。

```sh
# 起動
docker compose up -d db s3

# 停止
docker compose stop db s3
```

DB は `localhost:5432`、S3 API は `localhost:8333` で公開される。アップロード機能を使うには S3 API が必要。

### 初回に用意するファイル

`db` と `s3` は設定ファイルを読むため、clone 直後は起動しない。いずれも資格情報を含むので
リポジトリには入っていない(`.gitignore`)。`.env` に書いた値と揃えて2つ作る。

```sh
# .env.db — db サービスが読む。.env の DATABASE_URL と同じユーザー・パスワード・DB名にする
cat > .env.db <<'EOF'
POSTGRES_USER=devuser
POSTGRES_PASSWORD=<DATABASE_URL と同じパスワード>
POSTGRES_DB=devuntu
EOF

# seaweedfs-s3.json — s3 サービスが読む。.env の S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY と揃える
cat > seaweedfs-s3.json <<'EOF'
{
  "identities": [
    {
      "name": "devuntu",
      "credentials": [{ "accessKey": "<アクセスキー>", "secretKey": "<シークレットキー>" }],
      "actions": ["Read", "Write", "List", "Tagging", "Admin"]
    }
  ]
}
EOF
```

`.env.db` が無いと `db` が起動せず(`env file not found`)、`seaweedfs-s3.json` が無いと `s3` の起動が
エラーになる(`bind source path does not exist`)。後者は `create_host_path: false` を付けているためで、
これが無いと Docker が同名の root 所有ディレクトリを黙って作ってしまう。

**`POSTGRES_PASSWORD` は初回起動より後には変えられない。** postgres は最初の起動でボリュームを
初期化し、そのときのパスワードを保持する。変えるには `pgdata` ボリュームを作り直す。

### Prismaスキーマとマイグレーション

Prismaスキーマは `prisma/schema/` 配下にドメインごとのファイル(`board.prisma` / `ticket.prisma` など)で分けて置き、generator / datasource は `schema.prisma` に持つ。

`prisma/migrations` は Prismaスキーマから生成したフルDDL(`0_init`)をベースラインに、以降のスキーマ変更を差分マイグレーションとして積む。
ベースラインへの統合は一般公開前(v0.9.1)に行ったものが最後で、今後は行わない。
リリース済み(main に入ったもの)のマイグレーションは編集・削除せず、スキーマの変更は `pnpm migrate` で新しい差分マイグレーションを作って追加する。

#### 未リリースのマイグレーションの統合

公開済みの edge に一度も含まれていない差分マイグレーションは、develop → main のリリース PR を出す前に 1 つへまとめてよい。公開済みの edge を取得した環境では、マイグレーションが適用済みの可能性がある。
edge は通常 main からビルドする。保守ブランチからの edge は公開済みタグと同じマイグレーションに限るため、`origin/main` に無いマイグレーションはどの edge にも含まれていない。
この検査を入れる前の edge(`Release` の手動実行 34 件)も、すべて main からビルドしたことを確認済み。
統合はチケットのブランチ(develop から切る)で行い、develop への PR にする。

```sh
git fetch origin
# develop にあって main に無いマイグレーション(= 統合してよい候補)
git diff --name-only --diff-filter=A origin/main...origin/develop -- prisma/migrations
# 個別に確かめる場合。出力が空なら main に無い
git ls-tree --name-only origin/main -- 'prisma/migrations/<統合対象のディレクトリ名>'
```

統合前に元の `migration.sql` を読み、Prisma のスキーマ差分で再現できる変更だけを対象にする。既存行のバックフィル、列名変更でのデータ引き継ぎ、トリガーなど、この差分で保持できない処理があれば、元のマイグレーションを残す。空の DB への適用とスキーマ差分の確認では、こうした処理の欠落は検出できない。
enum に足した値を別のマイグレーションで既定値などに使っている場合も、PostgreSQL では追加をコミットしてから利用する必要があるため、別々に適用する。
統合版は、統合対象を除いたマイグレーションを適用した DB と Prisma スキーマの差分から生成する。

```sh
# 作業用の DB(.env の DATABASE_URL の DB 名だけ変えたもの)
docker exec devuntu-postgres createdb -U devuser devuntu-squash
export SQUASH_URL='postgresql://devuser:<パスワード>@localhost:5432/devuntu-squash?schema=public'

# まとめる対象のディレクトリを prisma/migrations の外へ退避してから、残りを適用
DATABASE_URL="$SQUASH_URL" pnpm exec prisma migrate deploy

# スキーマとの差分を、まとめたマイグレーションにする(名前は対象のうち最も古いタイムスタンプ + 内容)
mkdir -p prisma/migrations/<タイムスタンプ>_<名前>
DATABASE_URL="$SQUASH_URL" pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/schema --script \
  > prisma/migrations/<タイムスタンプ>_<名前>/migration.sql
# 出力の先頭に "Loaded Prisma config ..." の行が入る場合は消す。退避したディレクトリは削除する

# 作業用の DB を作り直して全件を適用し、スキーマとの差分が無いことを確かめる
docker exec devuntu-postgres dropdb -U devuser devuntu-squash
docker exec devuntu-postgres createdb -U devuser devuntu-squash
DATABASE_URL="$SQUASH_URL" pnpm exec prisma migrate deploy
DATABASE_URL="$SQUASH_URL" pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/schema --exit-code
docker exec devuntu-postgres dropdb -U devuser devuntu-squash
```

まとめる前のマイグレーションを適用済みの開発 DB(並行 clone の `devuntu-agent` なども)は、DB ごとに履歴だけを付け替える。
バックアップから最終確認まで、対象 clone の `.env` にある `DATABASE_URL` を同じ接続先として明示する。`pnpm full:backup` はその clone で実行し、先に DB と S3 のバックアップを取得する。

1. まとめる前のブランチのまま、対象の DB をバックアップし、旧マイグレーションがすべて適用済みか確認する。未適用が残っていれば、同じ接続先を指定して `pnpm migrate` で適用してから再確認する。

   ```sh
   HISTORY_DB_URL='<対象 clone の .env の DATABASE_URL>'
   DATABASE_URL="$HISTORY_DB_URL" pnpm full:backup &&
     DATABASE_URL="$HISTORY_DB_URL" pnpm exec prisma migrate status
   ```

2. 同じシェルでまとめた後のブランチに切り替える。統合版を適用済みとして記録し、成功したら旧マイグレーションの履歴を削除する。付け替えが終わるまで対象 DB への他のマイグレーション操作を止めておく。

   ```sh
   (
     set -e
     export DATABASE_URL="$HISTORY_DB_URL"
     pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/schema --exit-code
     pnpm exec prisma migrate resolve --applied '<統合後のマイグレーション名>'
     pnpm exec prisma db execute --stdin <<'SQL'
   DELETE FROM _prisma_migrations WHERE migration_name IN ('<旧マイグレーション名1>', '<旧マイグレーション名2>');
   SQL
     pnpm exec prisma migrate status
   )
   ```

旧マイグレーション名は統合した件数分を列挙する。完了時は `Database schema is up to date!` と表示される。
統合版の登録に成功してから中断した場合は、同じ DB で旧履歴の削除から再開する。付け替え前のバックアップを `pnpm full:restore` で戻すと旧履歴に戻るので、もう一度付け替える。

## 同一PCでの並行clone(エージェント開発用など)

DB・S3のコンテナは増やさず共有したまま、`git clone` したもう一つのディレクトリで別ポートの `next dev` を並行稼働できる。

```sh
# DB(1回だけ)
docker exec devuntu-postgres createdb -U devuser devuntu-agent

# バケットは初回アップロード時に自動作成されるため事前作業は不要
```

2つ目の clone の `.env` は1つ目の内容をコピーしたうえで、以下だけ差し替える。

| 変数名            | 値                                                                             |
| ----------------- | ------------------------------------------------------------------------------ |
| `DATABASE_URL`    | `postgresql://devuser:<パスワード>@localhost:5432/devuntu-agent?schema=public` |
| `BETTER_AUTH_URL` | `http://localhost:3010`                                                        |
| `S3_BUCKET`       | `devuntu-agent`                                                                |

`S3_ENDPOINT`/`S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` はコンテナ共有のため変更不要。起動は次のとおり。

```sh
# 初回はマイグレーションも忘れずに
pnpm migrate

PORT=3010 pnpm dev
```

Google/Slack など外部OAuthのコールバックURLは `http://localhost:3000/...` 決め打ちで登録されていることが多い。この並行clone(`localhost:3010`)でOAuthログインを試す場合は、各サービスの管理画面側でコールバックURLを別途追加登録する必要がある。

## インストール

```sh
pnpm install
```

開発用の `.env` は手で用意する(参照する変数は [environment-variables.md](../admin/environment-variables.md))。
`pnpm setup:env` はセルフホスト用の `.env.docker` / `.env.db` / `seaweedfs-s3.json` を生成する
スクリプトで、**開発用の `.env` は対象外**。リポジトリ直下で実行すると同名のファイルを上書きするため、
動作を試すときは `--dir` で別の場所を指定する。

```sh
pnpm setup:env --dir /tmp/setup-test --dry-run
```

リモート実行機能([command-exec.md](../admin/command-exec.md))を動かす場合は、**ホストに `ssh` コマンドが必要**
(Docker イメージには `openssh-client` を同梱しているが、`pnpm dev` はホストの `ssh` を使う)。
開発時は環境変数を渡して起動すると、`.env` を汚さずに試せる。

```sh
COMMAND_EXEC_ENABLED=true \
COMMAND_DEF_DIR=$PWD/.work/command-config/commands \
COMMAND_SSH_DIR=$PWD/.work/command-config/ssh \
pnpm dev
```

## 環境変数の実装

運用者向けの変数の一覧と運用上の注意は [environment-variables.md](../admin/environment-variables.md) にある。
ここには実装側の決めごとと、開発専用の変数を置く。

- 定義元は `src/lib/env-util.ts`。参照時も同ファイルの `envu` を利用する
- 真偽値の変数は `true` / `false`(大文字小文字は問わない)だけを受け付ける。`1` や綴り違いが
  黙って既定の反対側へ倒れると気づけないため、読み取り時にエラーにしている。数値の変数も同様に、
  整数でない値(`abc` / `1.5` など)や範囲外の値は読み取り時にエラーにしている
- 範囲の根拠。`RELEASE_NOTES_LIMIT` の上限100は GitHub API の `per_page` の上限、`AGENT_RUN_KEEP` の
  下限100は画面が出せる件数に合わせている(下回ると「一覧に出ているのに実体が無い」履歴が生まれる)
- 起動時に渡す値は `NEXT_PUBLIC_*` にしない。配布物は事前ビルド済みのイメージで、`NEXT_PUBLIC_*` は
  ビルド時にインライン化されるため起動時に渡した値が入らない。VAPID 公開鍵も Server Action で実行時に返している
- `SESSION_FRESH_AGE` のチェックは `src/lib/auth/session-fresh.ts`
- `NOTIFY_WORKER_ENABLED=false` で止まるのは配信側と、期日のリマインド・Wiki アナウンスの予約の投入で、ほかの通知は `notify_outbox` へ溜まる
  ([notifications-internals.md](notifications-internals.md#通知キューと配信ワーカー))
- `MAINTENANCE_ATTACHMENT_GRACE_HOURS` は、添付が本文の保存より先に作られることへの猶予。作成フォームを
  開いたまま放置している間、その画像はまだどこからも参照されていないため、この時間が経つまでは削除対象にしない
- `MAINTENANCE_MODE_FILE` の既定は**実行時の cwd 相対**で、切り替える側(`scripts/maintenance.mjs`)の既定も
  cwd 相対なので同じファイルを指す。Docker では `WORKDIR /app` なので `/app/config/maintenance` になり、
  `compose.yaml` がホストの `./config` をマウントしているため `tools` 側と同じ実体になる。clone した環境
  (`pnpm dev`)ではリポジトリ直下の `config/maintenance` になる
- リモート実行の実行ログは SSE(`/api/command/runs/[id]/stream`)で配信する。アプリ側でも
  `X-Accel-Buffering: no` と `Cache-Control: no-transform` を付けているが、設定によってはリバースプロキシ側が優先される

### 検索エンジン向けの設定

- `SEARCH_ENGINE_INDEXING` の拒否時は、`<meta name="robots">`(`src/app/layout.tsx`)と `X-Robots-Tag` ヘッダ
  (`src/proxy.ts`)が `noindex, nofollow` になる。空き時間の共有(`/cal/[id]`)は設定に関わらず常に `noindex`
- `/robots.txt` は `src/app/robots.ts`。`SEARCH_ENGINE_INDEXING=true` は載せる意思表示なので、
  `SEARCH_ENGINE_ROBOTS_ALLOW` によらずクロール許可になる
- `X-Robots-Tag` が付くのは Proxy が通常処理を継続したページ応答だけ。認証を素通しするパス
  (`isProxyAuthBypassPath()` の `/api/**`・`/.well-known/**`・ルート直下と `/agent/` 直下の拡張子付きファイル)と Server Action(`next-action` ヘッダ)、
  認証リダイレクトと管理者拒否の rewrite は、ヘッダを付ける前に返る。これらを追わないのは、`/api/` と `/cal/` は
  クロール許可時も `/robots.txt` で `Disallow` しており、拡張子を含むパスは検索結果に載る HTML ではないため。
  素通しのパス(静的アセットを含む)でセッション取得を走らせない点も兼ねている。Proxy の matcher の事情は
  [screens.md](screens.md#アクセス制御の仕組み) を参照

### 開発専用の変数

| 変数名                | 説明                                                                      | デフォルト |
| --------------------- | ------------------------------------------------------------------------- | ---------- |
| `DEV_ALLOWED_ORIGINS` | `next dev` で許可する追加オリジン(カンマ区切り)。開発時のみ有効           | -          |
| `DEBUG_LINODE_DUMMY`  | Linode ダミー応答(JSON)。設定するとダッシュボードの Linode 転送情報に出す | -          |

`DEV_ALLOWED_ORIGINS` だけは例外で、`src/lib/env-util.ts` には定義していない。参照元の `next.config.ts` は
Next の起動前に評価されるため `envu` を解決できず、`process.env` を直接読んでいる。
`DEBUG_LINODE_DUMMY` は JSON として解釈できない値だと読み取り時にエラーになる。

以下は利用者が直接設定しない内部変数。

- `BUILD_NO` : ビルド番号。`next.config.ts` の `env` で自動生成・注入される
- `NODE_ENV` : 実行環境(`development`/`production` 等)。実行環境側で設定される

## 開発サーバー・Prisma

```sh
pnpm dev         # next dev(http://localhost:3000)
pnpm dev:domain  # .env.domain を優先して読み込んで next dev(足りない変数は .env から)
pnpm migrate     # prisma migrate dev(スキーマの変更からマイグレーションを作成・適用)
pnpm generate    # prisma generate(src/generated/prisma を再生成)
pnpm studio      # prisma studio(DB の中身をブラウザで見る)
```

Prismaスキーマ(`prisma/schema/*.prisma`)を変えたら `pnpm generate` を実行する。
`src/generated/prisma` はコミット対象なので、生成結果も一緒にコミットする(`src/generated/mcp-apps` は[ビルドで作る](#mcp-apps-の画面)のでコミットしない)。

## ビルド

```sh
pnpm build
```

最初に`pnpm build:mcp-apps`が[AI クライアント向けの画面](#mcp-apps-の画面)を作り、`next build`(`output: 'standalone'`)の後に`scripts/patch-standalone.mjs`が走って、`.next/standalone`を次のように直す。`scripts/test-standalone.sh`と Docker イメージはどちらもこの成果物を使う。

- `@swc/helpers`の`esm/`を補完する。Turbopack のファイルトレースが`cjs/`しか同梱しないのに対し、Node は`module-sync`条件で`esm/`を解決するため、補完しないと`node server.js`が`MODULE_NOT_FOUND`で起動しない
- `.next/standalone/src`を、`src/generated/mcp-apps`だけ残して削除する。`src/lib/command/command-catalog.ts`の環境変数由来のパスを使う fs 呼び出しをトレースが解決できず、実行時に不要な`src/lib/command`の .ts を同梱してしまうため(instrumentation のトレースには`outputFileTracingExcludes`が効かない)
- 設計書を検査するコード(`markdown-design-doc-viewer-embed`の`check.js`)が含まれているか確かめ、無ければビルドを失敗させる。ワーカーが実行時に読むので、`next.config.ts`の`outputFileTracingIncludes`で含めている([仕組み](wiki-internals.md#設計書))

standalone ビルドでは `web-push` がサーバーチャンクへバンドルされ、`node_modules` に実体が残らない。そのため
イメージ内では `require('web-push')` が `MODULE_NOT_FOUND` になり、`generateVAPIDKeys()` を使えない
(導入手順では `node:crypto` のワンライナーで VAPID 鍵を生成している。[notifications.md](../admin/notifications.md#vapid-鍵の用意))。

### MCP Apps の画面

AI クライアントのチャットの中に出す画面([仕組み](mcp-server-internals.md#画面の配信mcp-apps))は、Next.js とは別に vite で作る。

```sh
pnpm build:mcp-apps  # src/mcp-apps/<画面>/ を 1 ファイルの HTML にまとめ、src/generated/mcp-apps/ へ出す
```

- `pnpm build` では自動で作る。`pnpm dev` では作らないので、画面を試すときに手動で実行し、開発サーバーを起動し直す(HTML はプロセスで 1 回だけ読む)。
  作っていなくても開発サーバーは動き、画面が出ないだけになる(ログに `mcp apps not loaded`)
- 画面を足すときは `src/mcp-apps/` にフォルダを作り、`src/lib/mcp/mcp-apps.ts` の `MCP_APP_VIEWS` にも名前を足す
- 実行時に HTML をファイルとして読むので、`next.config.ts` の `outputFileTracingIncludes` で standalone に含めている。
  揃っていなければ `scripts/patch-standalone.mjs` がビルドを失敗させる
- 判断のロジックは DOM に依存しないファイルに分け、`tests/mcp-apps/` でテストする
- 画面の表示は、対応クライアント(VS Code は `http://localhost:3000/api/mcp` に直接つなげる。[認可の設定](../admin/mcp-server.md#vs-code-から接続させる)かトークンが要る)か、
  ext-apps の [basic-host](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/basic-host) で確かめる。
  幅 320px、ライト / ダーク、ja / en も見る

## テスト・Lint

テストソースは `tests/` 配下、設定は `vitest.config.ts` と `vitest.setup.ts`。

| 場所                | 内容                                                                             |
| ------------------- | -------------------------------------------------------------------------------- |
| `tests/lib/`        | `src/lib/` のテスト。サブフォルダ構成とファイル名は `src/lib/` に揃える          |
| `tests/app/`        | Route Handler など `src/app/` のテスト                                           |
| `tests/components/` | `src/components/` のテスト。サブフォルダ構成は `src/components/` に揃える        |
| `tests/mcp-apps/`   | `src/mcp-apps/`(AI クライアント向けの画面)のロジックのテスト                     |
| `tests/scripts/`    | `scripts/` の運用ツールのテスト                                                  |
| `tests/helpers/`    | 共通ヘルパー(Prisma のモック、MCP クライアントの接続、`ResourceAuth` の偽データ) |

`@/lib/prisma` の差し替えは `tests/helpers/prisma.ts` の `mockPrisma` を使う。`vi.mock` の factory は
import より先に評価されるため、factory の中で動的 import する。

```ts
vi.mock('@/lib/prisma', async () => (await import('../../helpers/prisma')).mockPrisma({ user: ['findUnique'] }))
```

```sh
pnpm test        # vitest run
pnpm test:watch  # vitest(ウォッチ)
pnpm lint        # eslint
pnpm typecheck   # next typegen && tsc --noEmit(TS7/tsgo)
pnpm prettier    # 整形
```

`.github/workflows/ci.yml` では `pnpm lint` → `pnpm typecheck` → `pnpm test` → `pnpm build` の順で実行している
(型が壊れた状態でテストを流しても情報が増えないため)。`src/generated/prisma` はコミット済みなので
`prisma generate` は要らない。Build はイメージと同じダミー値(`docker/dummy-secrets/`)を環境変数に入れて
standalone 出力まで通し、リリース時のビルド失敗を PR の時点で拾う。

standalone ビルドの起動確認は `pnpm test:standalone`(`scripts/test-standalone.sh`)。

## 画面の動作確認

ブラウザで実際に画面を開いて確認する手順(開発サーバーの起動、メールOTPでのログイン、スクリーンショット)は
[screen-check スキル](../../.claude/skills/screen-check/SKILL.md)にまとめてある。Claude Code と Codex で同じ手順を使う。

1. リポジトリのルートで `pnpm exec playwright-mcp install-browser chromium` を実行し、Chromium を用意する。
2. 同じディレクトリから Claude Code または Codex を起動する。Claude Code は [`.mcp.json`](../../.mcp.json)、Codex は信頼済みプロジェクトの [`.codex/config.toml`](../../.codex/config.toml) から `playwright` を読み込む。どちらも共通の [Playwright 設定](../../scripts/playwright-mcp.config.json)を使い、ブラウザプロファイルは `.work/playwright/profiles/` 配下でクライアントごとに分ける。スナップショットやダウンロードなど自動保存されるファイルは `.work/playwright` に出力される。相対パスの基準は、設定ファイル内(`outputDir`)が設定ファイルのある `scripts/`、コマンド引数(`--user-data-dir`)がリポジトリのルートになる。接続状態は各クライアントの `/mcp` で確認できる。
3. OTP ログインを使う場合は、開発DBにある確認用アカウントのメールアドレスを環境変数 `DEVUNTU_SCREEN_CHECK_EMAIL` に設定して起動するか、Git 管理外の `.work/screen-check.env` に `DEVUNTU_SCREEN_CHECK_EMAIL=<確認用アカウントのメールアドレス>` の形式で保存する。環境変数に値がある場合はそちらが優先される。

画面確認は `http://localhost:3000` に接続する。複数の worktree がある場合は、確認対象の worktree で起動したサーバーを使う。ポートが別の worktree に使われている場合は、そちらの画面確認が終わってから対象を切り替える。

## パッケージ更新

```sh
pnpm up -i
pnpm up -i -L
```

依存の更新は手動で行う。脆弱性のある依存は GitHub の Dependabot alerts で通知されるが、Dependabot による更新の Pull Request は作らない設定にしている(`dependabot.yml` は置かない)。通知が来たら上記の手順で該当パッケージを上げる。

間接依存の修正版が依存元の許容範囲に入る場合は、`pnpm update <パッケージ名> --depth 100 --lockfile-only` で解決し直せる。差分が対象パッケージの解決に収まっていることを確認し、`pnpm install --frozen-lockfile` で更新後の依存をインストールする。その後、`pnpm audit` を再実行し、新しい依存でテストとビルドを確認する。

pnpm v12 の `pnpm-lock.yaml` は YAML の2ドキュメント構成(1つ目が pnpm 本体、2つ目がアプリの依存)で、GitHub の Dependency graph は1つ目しか読まない。そのためデフォルトブランチ(`develop`)のロックファイルが変わるたびに、`.github/workflows/dependency-submission.yml` が `scripts/submit-dependencies.mjs` で2つ目の依存を Dependency submission API へ送っている。送る内容は `node scripts/submit-dependencies.mjs --dry-run` で件数を確認できる。

### `pnpm outdated`に出るが上げないもの

- **`prisma`** … CLI は 8 系の安定版が`latest`だが、`@prisma/client`と`@prisma/adapter-pg`の`latest`は 7 系(7.10.1)のまま。CLI とクライアントは版を揃える必要があるため、`prisma`だけを上げない。8 系への移行は別に検討する
- **`lexical` / `@lexical/react`** … 後述の[パッケージのバージョン上書き](#パッケージのバージョン上書き)を参照

### 上げるときに揃えるもの

- **`tailwind-variants`** … `@heroui/react` / `@heroui/styles` が依存の`tailwind-variants`をバージョン固定で持つ(3.2.9 時点で 4.1.0)。ルートの`tailwind-variants`は HeroUI が固定している版に合わせて上げ下げする。ずれると自前の`tv`と HeroUI 内部(`cn`もここから import している)で別バージョンが併存する
- **`@types/web-push`** … `web-push` 4.0.0 は型を同梱しないので、3 系向けの`@types/web-push`を使っている。4.0.0 では default export と`supportedUrgency`が無くなっており、型が通っても実行時に`undefined`になる。名前付き import(`setVapidDetails` / `sendNotification` / `WebPushError`)だけを使う
- **`mermaid`** … `markdown-design-doc-viewer-embed`の`peerDependencies`が要求するメジャーに揃える(`pnpm why mermaid`で 1 版か確認)。ずれると Wiki の図と設計書の図で別の版が読み込まれる
- **`sharp`** … Next.js が要求するバージョンに揃える(`pnpm why sharp`で確認)。固定は[パッケージのバージョン上書き](#パッケージのバージョン上書き)の`overrides`で行う
- **`mdast-util-from-markdown` / `mdast-util-mdx-jsx` / `micromark-extension-mdx-jsx` / `micromark-extension-mdx-md`** … `@mdxeditor/editor`が本文の解析に使っているものと同じ版にする。`src/lib/markdown-mdx-repair.ts`は、GFM の表・脚注も含めて解析し、MDX として読めない`<`を見つけて直す。MDXEditor を上げたら`pnpm why mdast-util-mdx-jsx` / `pnpm why micromark-extension-gfm-table`などで依存の版を確認する。HTML コメントの構文は`src/lib/markdown-mdx-comment.ts`で合わせているため、MDXEditor が受理するコメントの形式に変更があれば修正する

### 重複インスタンスの確認

`@codemirror/*`のようにインスタンスの同一性が前提のパッケージを上げたときは、コピーが1つに収束しているかを見る。

```sh
ls -d node_modules/.pnpm/@codemirror+state@*
```

`pnpm up`直後は解決済みの依存から外れた旧バージョンのディレクトリが`node_modules/.pnpm`に残るため、ここだけを見ても判断できない。`pnpm-lock.yaml`に旧バージョンが残っていないことと、`node_modules`を消して`pnpm install`し直した状態を確認する。

## パッケージへのパッチ

`pnpm patch`で作成したパッチは`patches/`配下へ置く。登録先は`pnpm-workspace.yaml`の`patchedDependencies`で、`pnpm install`時に自動適用される。

**パッチ対象パッケージをバージョンアップした場合は、パッチの当て直しが必要。**

```sh
# 1. 編集用の一時ディレクトリを作成(パスが出力される)
pnpm patch @heroui/react

# 2. 出力されたパス配下のファイルを編集

# 3. パッチとして確定(patches/配下に保存され pnpm-workspace.yaml に登録される)
pnpm patch-commit '<出力されたパス>'
```

現在適用中のパッチは無いため、`patches/`ディレクトリと`patchedDependencies`も存在しない。

## パッケージのバージョン上書き

依存パッケージが固定しているバージョンに問題がある場合は、`pnpm-workspace.yaml`の`overrides`で差し替える。`パッケージ名>依存パッケージ名`の形式で書くと、そのパッケージの入れ子依存だけを対象にできる。

| 上書き対象                                                                                                      | 指定      | 理由                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `sharp`                                                                                                         | `0.35.6`  | Next.js の画像最適化で使うバージョンを固定                                                                                                |
| `@prisma/config>effect`                                                                                         | `^3.22.1` | `@prisma/config`が`effect@3.20.0`固定のため、脆弱性(GHSA-7589-6fvf-x4pw)の修正版へ上げる。`@prisma/config`が追随したら削除する            |
| `prisma>mysql2`                                                                                                 | `^3.25.0` | `prisma`が`mysql2@3.24.4`固定のため、脆弱性(GHSA-f763-mv98-7rv9)の修正版へ上げる。`prisma`が追随したら削除する                            |
| `eslint-plugin-import>eslint:peer`<br>`eslint-plugin-jsx-a11y>eslint:peer`<br>`eslint-plugin-react>eslint:peer` | `^10.0.0` | 各プラグインの`peerDependencies`が`eslint@9`までのため、peer の範囲を`eslint@10`に差し替える。各プラグインが`eslint@10`を載せたら削除する |

`:peer`の上書きは、pnpm 12.28 で非推奨になった`peerDependencyRules.allowedVersions`の後継(pnpm 13 では`peerDependencyRules`を読まない)。警告を消すだけだった`allowedVersions`と違い、ロックファイルに記録される peer の範囲そのものが変わる。

Docker イメージの Prisma Migrate 用の依存(`docker/Dockerfile`の`/app/migrate`)は npm で別にインストールしており、`pnpm-workspace.yaml`の`overrides`が効かない。そちらは npm の`overrides`(`npm pkg set`)で同じ上書きをしているので、Prisma Migrate の依存にかかわる上書きを追加・削除するときは両方を揃える。

`lexical`と`@lexical/react`は`package.json`で`0.48.0`に固定している。`@mdxeditor/editor`が`@lexical/*`を`^0.48.0`で要求しているため、ルートだけ 0.49 系以降へ上げると MDXEditor 配下に 0.48 系が別インスタンスで残り、`useLexicalComposerContext`が別モジュールの Context を引いてメンション機能が実行時に壊れる。`overrides`で全体を揃える手もあるが、0.49.0 が組み込みノードの`$config()`移行で`importJSON`/`importDOM`/`clone`/`transform`の static を落としており、MDXEditor 4 系は未対応。MDXEditor 5 が Lexical 0.54 に対応しているので、`@mdxeditor/editor`を 5 系へ上げるときに、自作ノード(`src/components/markdown/`の`*-node.tsx` / `*-nodes.tsx`)の対応とあわせて`lexical` / `@lexical/react`も同時に上げる。

## TypeScript v7 と v6 の併存

TypeScript 7 は 6 系までの JS コンパイラ API(`require('typescript')`の`ts.createProgram`など)を持たないため、それを使うツールが動かなくなる。7.1 で入った API(`typescript/sync` / `typescript/async`)は別物で、6 系の API の代わりにはならない。[公式手順](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#running-side-by-side-with-typescript-6.0)に従い、`package.json`でエイリアスを使って両方を入れている。

| devDependencies の指定                           | 実体         | 提供するもの               |
| ------------------------------------------------ | ------------ | -------------------------- |
| `typescript: npm:@typescript/typescript6@^6.0.2` | TypeScript 6 | JS コンパイラ API と`tsc6` |
| `@typescript/native: npm:typescript@^7.1.2`      | TypeScript 7 | `tsc`                      |

TS6 の API を必要としているもの。

- `typescript-eslint`(`pnpm lint`) : TS7 を検出すると起動時にエラーで終了する
- `prettier-plugin-organize-imports` : TS7 だとエラーも出さずに import 整列が無効化される
- `next build`の型チェック : `next.config.ts`の`experimental.useTypeScriptCli: false`で JS API チェッカーを使う。既定の CLI チェッカーは解決した`typescript`パッケージの`bin.tsc`を実行するが、エイリアス先は`tsc6`しか持たないためビルドが止まる

TS7(tsgo)での高速な型チェックは下記で行う。`tsconfig.json`が`.next/dev/types`を含むため、先に`next typegen`でルート型を生成している。

```sh
pnpm typecheck
```

TS6 の API を必要としているもの(上記)がそろって TS7 に対応したら、`typescript`を素の`^7.x`に戻して`@typescript/native`と`useTypeScriptCli: false`は削除できる。typescript-eslint は 8.79.0 時点でも`peerDependencies`が`typescript <6.1.0`。

## better-auth

better-auth を上げたら、ライブラリが要求するテーブル定義に変更が無いかを確かめる。
次のコマンドで今の設定(`src/lib/auth/auth.ts`)に対応するスキーマを出力し、`prisma/schema/auth.prisma` などの定義と比べる。
差があればスキーマを直して `pnpm generate` し、差分マイグレーションを追加する。

```sh
rm -f .work/auth-gen/schema.prisma
npx -y auth@latest generate --config src/lib/auth/auth.ts --output .work/auth-gen/schema.prisma -y
```

`pnpm dlx` はこのリポジトリの`pnpm-workspace.yaml`にある`:peer`の`overrides`を解釈できず`ERR_PNPM_INVALID_SELECTOR`で止まるため、`npx`を使う。
出力先は Git 管理外の`.work/`にする。出力先にファイルがあると、`generate`はそれを読み込んで既存のフィールド定義を残す(型や必須の変更が反映されない)ため、前回の出力を消してから実行する。

## ブランチ運用

| ブランチ                    | 役割                                                                       | 切り元 → PR 先                                |
| --------------------------- | -------------------------------------------------------------------------- | --------------------------------------------- |
| `develop`                   | 開発の集約先。GitHub のデフォルトブランチ                                  | -                                             |
| `main`                      | リリース候補とリリース済みの版。edge のビルド元                            | -                                             |
| `feature/<チケットID>` など | 通常の対応                                                                 | develop → develop                             |
| `epic/<内容>`               | 取りまとめ用。大きな機能をチケットのブランチの PR で積み上げてからまとめる | develop → develop                             |
| `maintenance/v<version>`    | main に未公開候補がある間に、公開済みの版を修正して公開する                | 直近の公開タグ                                |
| `hotfix/<チケットID>`       | リリース済みの版への緊急修正                                               | main または保守ブランチを切り元と PR 先にする |

- **リリース PR**(develop → main): リリースする内容が develop に揃い、未リリースのマイグレーションの統合や README・紹介サイトの機能一覧の更新を済ませてから出す。
  **マージコミット**でマージする(squash すると main と develop の履歴が分かれ、次のリリース PR で衝突する)。
  変更はチケットのブランチの PR でレビュー済みのため、100 ファイルの制限とセルフレビューの対象外。CodeRabbit も main 向けの PR は自動でレビューしない
- **CodeRabbit の自動レビュー**: 対象はデフォルトブランチと `epic/` で始まるブランチへの PR(`.coderabbit.yaml` の `auto_review.base_branches`)。
  設定は PR を出す側のブランチのものが使われるので、設定を変える前に切ったブランチには develop を取り込む
- 紹介サイト(`site/`)は main への push で公開されるため、リリース PR のマージで更新される

### リリース済みの版への緊急修正(hotfix)

1. `git fetch origin --tags` と `pnpm release:version` で直近の公開タグ(`latest` が `1.2.3` なら `v1.2.3`)を確認する。
   `origin/main` がそのタグと同じ commit なら、main を切り元と PR 先にする。
   直近の公開タグが保守ブランチにある場合は、先に手順 5 で main へ取り込む。
2. main に未公開候補がある場合は、直近の公開タグ(`v1.2.3` の例)から保守ブランチを作り、切り元と PR 先にする。
   `Release` の検証を含むワークフローを main から取り込む。`prisma/schema` と `prisma/migrations` は公開タグと同じ内容を維持する。

   ```sh
   git switch -c maintenance/v1.2.3 v1.2.3
   git restore --source origin/main --staged --worktree -- \
     .github/workflows/release.yml .github/scripts/verify-edge-source.sh
   # ステージに差分があるときだけコミットする
   git commit -m '保守ブランチに Release の検証を取り込む'
   git push -u origin maintenance/v1.2.3
   ```

3. 選んだ切り元から `hotfix/<チケットID>` を切り、`pnpm release:version --bump` で version を上げて修正の PR を出す。
   CodeRabbit が自動で動かないため、PR に `@coderabbitai review` とコメントしてレビューを依頼する。
4. マージ後、PR 先のブランチを選んで `Release` を手動実行し、edge を確認してから公開する。`edge` は共用のため、保守ブランチの公開中は main の edge ビルドを待つ。
5. 保守ブランチから公開した場合は、main から `merge-hotfix/v<公開した版>` を切り、`git merge --no-ff --no-commit v<公開した版>` で公開タグを取り込む。
   `package.json` は main 側の version を残して `pnpm release:version --bump` を実行し、公開済みの version と重なっていれば次のパッチに進める。
   main へ PR を出し、マージコミットで取り込む。main の候補を公開するときは、取り込み後に edge を作り直す。
6. main → develop の戻し PR を出し、マージコミットで取り込む。

## イメージ作成

Docker Hub(`playree/devuntu`)への publish は GitHub Actions の `Release`
([.github/workflows/release.yml](../../.github/workflows/release.yml))と `Promote stable`
([.github/workflows/promote-stable.yml](../../.github/workflows/promote-stable.yml))で行う。ローカルからは push しない。

イメージは linux/amd64 と linux/arm64 のマルチアーキ(0.9.3 以降。それより前の版は linux/amd64 のみ)。QEMU だと arm64 の Next.js ビルドが遅いため、
プラットフォームごとにネイティブランナー(`ubuntu-latest` / `ubuntu-24.04-arm`)で並列にビルドし、digest をまとめて `edge` にする。

タグの意味は下記のとおり。後ろのタグほど、前のタグで確認したイメージを再ビルドせずに付け替えたもの。

| タグ        | 中身                                                              |
| ----------- | ----------------------------------------------------------------- |
| `edge`      | 手動実行したときの最新ビルド。確認用                              |
| `<version>` | `edge` で確認したイメージそのもの。`package.json` と同じ          |
| `latest`    | 最新のリリース(`<version>` と同じ)                                |
| `stable`    | リリース後に問題が無かった `<version>`。`compose.yaml` が参照する |

`stable` を付けるときは、git タグ `stable` も同じ commit へ動かす。導入手順の `compose.yaml` はこの git タグから取得するため、
導入時点では `stable` のイメージと同じ版になる。ただし取得済みの `compose.yaml` は自動で更新されず、アップデートは既存の
`compose.yaml` のまま新しいイメージで起動する。`compose.yaml` を変更したリリースでは、取得し直す必要があることをリリースノートで案内する。

### リリース済みの version

リリース済みの version は、remote の git タグ `v<version>`(GitHub Release の公開で作られる)が正。
stable は git タグ `stable` と同じ commit を指す `v<version>` になる。`pnpm release:version`
([scripts/release-version.mjs](../../scripts/release-version.mjs))で確認できる。ローカルのタグは fetch するまで古いままなので、
スクリプトは毎回 `git ls-remote` で remote を見る。

```sh
pnpm release:version           # version / released / latest / stable / bumpTo を JSON で出す
pnpm release:version --check   # リリース済み(または最新リリースより古い)なら exit 1
pnpm release:version --bump    # リリース済みなら package.json を次のパッチへ上げる(未リリースなら何もしない)
```

開発はリリース済みでない version で行う。作業を始めるときに `--bump` を実行し、上がった場合はそれだけを
最初のコミットにして、対応の PR に含める(`vX.Y.Z start`)。並行する PR が同じように上げても、変更が同じなので競合しない。
上げ忘れは CI(pull_request。main → develop の戻し PR は除く)と `Release` の edge ビルドの `--check` で止まる。edge ビルドだけは `--allow-tag-at <commit>` を付けており、
公開済みのタグがビルドする commit を指す場合(promote が失敗し、同じ commit から edge を作り直すとき)は通す。

hotfix の公開後に develop の version が公開済みのままの場合は、戻し PR の後、develop へ `--bump` だけの PR を出して次のパッチへ上げる。
hotfix の版に関連付けられた develop 側の未リリースの対応は、次の版のリリースチケットへ移す。
戻し PR で `package.json` の `version` が衝突した場合は、未公開で先の version を残す。

### リリース手順

edge のビルドは人が行うか、頼まれたら AI(スキル [release](../../.claude/skills/release/SKILL.md) の `/release edge`)が行う。
edge の動作確認は人、latest と stable は AI(同スキル)が行う。

1. (人 / AI `/release edge`)リリースする内容が develop に揃ったら、develop → main のリリース PR をマージし、Actions の `Release` を main で手動実行(`Run workflow`)する。ビルドされた`edge`が publish される
   - 保守ブランチの hotfix を公開するときは `maintenance/v<version>` を選ぶ。検証では直近の公開タグを起点とし、main とそのタグで分岐し、Prisma スキーマとマイグレーションが変わっていないことを確かめる
2. (人)`docker pull playree/devuntu:edge`で動作確認する
3. (AI `/release`)2で確認した edge のビルド元 commit を Actions の実行履歴から特定し、前回のタグからの PR とリリースチケットに
   関連付いたチケットを集めてリリースノートを書く。その commit を対象に**ドラフト**の GitHub Release を作る
4. (人)ドラフトを確認する。OK なら AI が公開し、`v<version>` のタグが作られる
5. `Release`が`edge`と同一のイメージに`<version>`と`latest`を付ける。AI は完了を確認し、リリースチケットを完了にする。
   あわせて、公開日の3日後を期限とした stable 作業のチケット(`v<version>をstableにする`)を登録する
6. (AI `/release stable`)`latest`で一定期間問題が無ければ、`Promote stable` を`version`を指定して実行し、stable 作業のチケットを完了にする。
   公開から間もない場合や、公開後に起票された未完了の不具合チケットがある場合は、実行前に人へ確認する

`promote`ジョブは再ビルドせずタグを付け替えるだけなので、2で確認したものがそのまま公開される。
ビルド元の commit とタグの commit が食い違う場合と、`package.json`の`version`とタグ名が
食い違う場合はジョブが失敗する。その場合は1からやり直す。保守ブランチからの公開で promote をやり直すときは、公開タグが main に入るまで、同じ commit のままの保守ブランチで edge を作り直す。

`promote`ジョブは最後に、Docker Hub の説明文を [.github/dockerhub/README.md](../../.github/dockerhub/README.md)(英語)で上書きする
(`peter-evans/dockerhub-description`)。Docker Hub の説明文は直接編集せず、このファイルを直す。
同期するのは latest の公開時だけなので、このファイルを直しても Docker Hub に出るのは次のリリースから。
`DOCKERHUB_TOKEN` に Read & Write & Delete の権限が無いと同期だけが失敗する(イメージの公開には影響せず、ジョブは警告を出して成功する)。
action はトークンを渡すため commit SHA で固定している。上げるときはタグの commit を確かめて SHA とコメントの版を揃える。

`Promote stable` も同様に、`<version>` のイメージのビルド元が `v<version>` のタグの commit と一致しない場合
(タグが無い場合を含む)と、その commit の `compose.yaml` が `stable` を参照していない(この仕組みより前の)版の場合は失敗する。過去の `version` を指定すれば `stable` を戻せるが、`stable` を使っている環境で
既に新しい版のマイグレーションが適用されていると古い版では動かない可能性があるため、戻すより修正版のリリースを優先する。

### リリースノート

GitHub Release の本文がリリースノートで、ダッシュボードの「リリースノート」ウィジェットにも表示される。
本文は `<!-- details -->`(GitHub では表示されない)で要点と詳細に分け、要点はさらに `<!-- lang:en -->` で日本語と英語に分ける。

```md
- 要点(利用者に効く変更を1行ずつ。運用者の対応が必要なものは必ず入れる)

<!-- lang:en -->

- 要点の英訳

<!-- details -->

## 新機能 / 改善 / 不具合修正 / 運用者向け / アップデート
```

ウィジェットは区切りより前だけを表示し、続きは GitHub のリリースページへのリンクにする
(`src/lib/release-note.ts` の `splitReleaseNote`)。区切りの無い(この形式より前の)リリースは全文を表示する。
要点は表示言語が日本語なら日本語を、それ以外(英語や追加した言語)は英語を出す。英語の無い(この形式より前の)リリースは日本語を出す。
ドラフトは(認証なしの)GitHub API が返さないため表示されない。

### ローカルでのビルド

手元で動かして確かめたいときだけ使う。`docker/dummy-secrets`の中身はビルドを通すためだけの
ダミー値で、実行時の設定は`.env.docker`から渡る。

```sh
docker build -f docker/Dockerfile \
             --secret id=database_url,src=docker/dummy-secrets/database_url.env \
             --secret id=better_auth_url,src=docker/dummy-secrets/better_auth_url.env \
             --secret id=better_auth_secret,src=docker/dummy-secrets/better_auth_secret.env \
             -t devuntu .
```

## 紹介サイト(GitHub Pages)

`site/` は紹介用の静的サイト(`https://playree.github.io/devuntu/`)のソース。アプリとは独立しており、
ビルドツールは使わず素の HTML/CSS をそのまま配信する([API 仕様](#api-仕様)だけは Markdown から作る)。

- `site/` 直下がそのまま公開ルートになる。ページを増やすときは `site/<名前>/index.html` を追加し、
  共通のスタイルと、スクリーンショット以外の画像(ロゴ・アイコン)は `site/assets/` に置く
- 画面のスクリーンショットは `docs/images/` の画像をそのまま使う。`site/images` は `docs/images` へのシンボリックリンクで、
  ページからは `images/<名前>.webp`(英語ページは `../images/<名前>.webp`)で参照する。
  デプロイ時は実体化して配信され、`docs/images/` の変更でも再デプロイされる。
  `docs/images/` の画像の名前を変えたり削除したりするときは、日英両方のページの参照も直す
- スクリーンショットは、画面幅 1200×840・倍率 1.5 で撮った 1800×1260 の PNG を、1350×945 の WebP に縮小して置く。
  テーマはライト(`dashboard-dark` を除く)、言語は ja(`dashboard-en` を除く)にそろえ、ログインユーザーのアバター・氏名など個人情報はモザイクで隠す
- 機能一覧は README の「できること」に合わせる。機能を追加・変更したら日英両方のページも更新する
  (リリース時にもスキル `release` で反映漏れを確認する)
- 「ドキュメント」節のリンクは GitHub 上の `docs/guide/README.md` / `docs/admin/README.md` / `docs/dev/README.md` などを指す。
  docs の構成を変えたら、日英両方のリンクも直す
- 英語ページは `site/en/index.html`。内容を変えたら日英両方を更新し、`hreflang` の相互リンクも揃える
- SNS などで共有されたときのカード画像(OGP)は `site/assets/og-image.png`(日本語)/ `og-image-en.png`(英語)。
  1200×630 で、`docs/images/` のスクリーンショットから `pnpm site:og-image`([scripts/site-og-image.mjs](../../scripts/site-og-image.mjs))で作る。
  元のスクリーンショットや「特徴」の文言を変えたら作り直す。日本語の描画にホストのフォント(Noto Sans CJK JP)を使い、
  その有無を fontconfig の `fc-list` で確かめるため、両方が入っている環境で実行する(Ubuntu なら `fonts-noto-cjk` と `fontconfig`)
- 各ページの `<head>` に構造化データ(JSON-LD の `SoftwareApplication`)を置いている。title / description や画像を変えたら合わせて直す
- 冒頭の「特徴」(3 点)は README.md / README.en.md の冒頭、[.github/dockerhub/README.md](../../.github/dockerhub/README.md) と揃える
- ページを増やしたら `site/sitemap.xml` にも追加する。robots.txt はドメイン直下(`playree.github.io/robots.txt`)
  しか読まれずプロジェクトサイトでは効かないため、サイトマップは Search Console から送信する
- Google Search Console などの所有権確認ファイル(`google<ID>.html` 等)は `site/` 直下に置く。
  Jekyll を通さないので、ファイルは加工されずに配信される
- デプロイは GitHub Actions の `Pages`([.github/workflows/pages.yml](../../.github/workflows/pages.yml))。
  main への push で `site/` / `docs/api/` / `docs/images/` が変わったときと、手動実行で動く
- リポジトリの Settings → Pages → Source を「GitHub Actions」にしておく必要がある
- アプリのビルドとイメージには含めない(`.dockerignore` と `eslint.config.ts` で除外している)

### API 仕様

`https://playree.github.io/devuntu/api/` は、設計書 [docs/api/index.md](../api/index.md) から作った HTML。
`pnpm site:api` で `site/api/index.html` に書き出す。生成物なのでコミットせず(`.gitignore`)、`Pages` のワークフローが公開の前に作る。

- 書き出しには [markdown-design-doc-viewer](https://github.com/playree/markdown-design-doc-viewer) を `npx` で使う。版は `package.json` の `site:api` で固定し、依存パッケージには入れない
- Chrome か Chromium と、日本語のフォント(Ubuntu なら `fonts-noto-cjk`)が要る。見つからなければ `CHROME_PATH` で指定する
- `--strict` を付けているので、図と見出しのリンク切れなどの警告があると失敗する。PR でも `docs/api/` を変えたときに書き出しだけを確かめる
- 公開されるのは main への push のとき。後から加わった項目には「v1.2.5 から」のように版を書き、使っている版で使えるかが分かるようにする
- HTML からたどれるよう、リポジトリのほかの文書へのリンクは GitHub の URL で書く
- 英語版は無い。紹介サイトの英語ページからは、日本語のみと書いてリンクしている
