---
type: design_doc
title: 導入(セルフホスト)
updated: 2026-12-01
---

# 導入(セルフホスト)

> **対象**: Devuntu を自分のサーバーに立てる人
>
> 必要なのは Docker が動くホスト(メモリ 2GB 以上)と `compose.yaml` 1つだけ。最短の流れは次のとおり。
>
> ```sh
> mkdir -p /opt/devuntu/config/commands && cd /opt/devuntu
> curl -fsSLO https://raw.githubusercontent.com/playree/devuntu/stable/compose.yaml
> docker compose run --rm tools setup-env   # 質問に答えて設定ファイルを作る
> docker compose up -d --wait               # 起動(DB の準備も自動)
> ```
>
> 起動したら `<公開URL>/start` を開いて最初の管理者を登録する。試すだけなら、`setup-env` のメール送信方式で
> `debug` を選ぶと、サインイン用のコードがログ(`docker compose logs devuntu`)に出る。

Docker Compose で Devuntu を立ち上げるまでの手順。運用開始後のバックアップ手順は
[operations.md](operations.md)、導入後に管理者がやることは [README.md](README.md#導入後にやること) を参照。

## 前提

- Docker / Docker Compose が動くホスト。`compose.yaml` が `env_file` の `required: false` を使うため
  **Docker Compose は v2.24 以降**が必要。また `devuntu` の healthcheck が `start_interval` を使うため
  **Docker Engine は 25.0 以降**が必要。イメージは linux/amd64 と linux/arm64 に対応している
  (linux/arm64 は 0.9.3 以降の版)
- **メモリは最低 2GB、推奨 4GB**。内訳の目安はアプリ本体 250〜600MB(画像変換とワーカーを含む)、
  `db` 150〜300MB、`s3` 150〜400MB で、これにホストOSと Docker デーモンの 300〜500MB が乗る。
  公開済みイメージを pull する前提の値で、ホスト上で自前ビルドする場合は別途 4GB 以上必要
- 利用者に見せる URL を決めてあること(`BETTER_AUTH_URL` に設定する)
- **HTTPS で公開する場合は DNS とリバースプロキシ(またはロードバランサー)**。`compose.yaml` が公開するのは
  HTTP の 3000 番だけで、TLS 終端もホスト名の振り分けも行わない
  (設定例は [HTTPS で公開する](#https-で公開するリバースプロキシ))
- **メール送信手段**。本手順の最小構成(`PASSWORDLESS_AUTH_ENABLED=true`)ではメールOTPがサインインの唯一の手段になるため、
  SendGrid / sendmail / SMTP のいずれかを用意する。試用のみであれば `MAIL_SEND=debug` でサーバーログに
  OTP を出力させることもできる

## 構成

`compose.yaml` は3つのサービスを定義している。

| サービス  | イメージ                   | 役割                             | ホストへの公開ポート       |
| --------- | -------------------------- | -------------------------------- | -------------------------- |
| `devuntu` | `playree/devuntu:stable`   | アプリ本体(Next.js)              | `3000`(全インターフェース) |
| `db`      | `postgres:18`              | データベース                     | `127.0.0.1:5432`           |
| `s3`      | `chrislusf/seaweedfs:4.40` | アップロード画像の保存先(S3互換) | `127.0.0.1:8333`           |

`devuntu` から `db` / `s3` へは Compose のネットワーク内(`db:5432` / `s3:8333`)で到達するため、
**`db` と `s3` のホスト公開は運用上は不要**。ホストから直接繋ぐ用途(開発時の psql や、リポジトリを
clone している環境での `pnpm s3:backup`)のために loopback だけへ公開している。不要なら
`compose.yaml` の該当 `ports` を削除してよい。公開ホストで全インターフェースへ bind すると、
PostgreSQL とオブジェクトストレージへ外部から直接到達できてしまうので戻さないこと。

リバースプロキシを同じホストに置く場合は、`devuntu` の `ports` も `127.0.0.1:3000:3000` に絞って
プロキシ経由だけに限定できる。

`tools` は設定ファイルの生成・バックアップ / リストア・メンテナンスモードの切り替えを行う使い捨てサービスで、
`docker compose up` では起動しない(サブコマンドは [operations.md](operations.md#toolsサービス) を参照)。

永続データは名前付きボリューム `pgdata` / `seaweeddata` に入る。

## 1. compose.yaml の配置

任意のディレクトリ(例: `/opt/devuntu`)に、このリポジトリの `compose.yaml` を置く。main ではなく git タグ `stable`
(イメージの `stable` と同じ版)のものを使う(冒頭の `curl` の取得元)。
アプリはイメージから起動するため、リポジトリ全体の clone は不要。**必要なファイルはこの1つだけ**で、
残りは次の手順で生成する。

```text
/opt/devuntu/
├── compose.yaml       # 配置する
├── .env.docker        # 手順2で生成される
├── .env.db            # 手順2で生成される
├── seaweedfs-s3.json  # 手順2で生成される
└── config/            # devuntu へマウントする(メンテナンスモードのフラグ・リモート実行の定義と鍵)
    └── commands/
```

書き込めるディレクトリを使うこと。設定ファイルは実行したユーザーの所有で作られる。

`config/` と `config/commands/` は `compose.yaml` が `devuntu` へ bind マウントしており、無ければ
起動時に Docker が **root 所有で**作る。後から定義ファイルや鍵を置く([リモート実行](#リモート実行))
予定があるなら、先に自分で作っておくとホスト側で sudo 無しに編集できる。

```sh
mkdir -p config/commands
```

## 2. 設定ファイルの作成

`compose.yaml` を置いたディレクトリで次を実行する。対話形式で設定を尋ね、3つのファイルを生成する。

```sh
docker compose run --rm tools setup-env
```

| 生成されるファイル  | 内容                                     | 読むサービス |
| ------------------- | ---------------------------------------- | ------------ |
| `.env.docker`       | アプリの環境変数                         | `devuntu`    |
| `.env.db`           | PostgreSQL の初期化パラメータ            | `db`         |
| `seaweedfs-s3.json` | オブジェクトストレージの S3 アクセスキー | `s3`         |

生成されるファイルはいずれも資格情報を含むため `0600` で作られる。`s3` サービスは root で動くため
`0600` のままマウントして読める。

尋ねられるのは最小構成(ロケール / タイムゾーン / DB / 公開URL / メール / オブジェクトストレージ)と、
認証の方式(パスワードレス認証・2要素認証)、MCP クライアントの動的クライアント登録(DCR。既定は有効。[mcp-server.md](mcp-server.md#公開の設定))で、
外部サービス連携などの任意項目は「設定しますか?」で分岐する。既に設定ファイルがある場合は
現在値を既定値として提示するので、Enter を押し続ければ内容は変わらない(設定変更や項目追加にも使える)。
上書き前の内容は `<ファイル名>.<日時>.bak` へ退避される。

表示言語は `DEFAULT_LOCALE` に従う(`ja` なら日本語、それ以外は英語)。環境変数にも既存の `.env.docker` にも
`DEFAULT_LOCALE` が無い初回は、最初に言語(English / 日本語)を尋ね、その答えを `DEFAULT_LOCALE` として書き出す。

対話で尋ねない変数は `.env.docker` を直接編集して設定する。どの変数を尋ねるか・引き継ぐかは
[environment-variables.md](environment-variables.md) の各表の「setup-env」列を参照。

- **尋ねないが引き継ぐ変数**(ログレベル、セッション期間、`TRUSTED_PROXY_COUNT`、`MAIN_DEVUNTU_*` など)は、
  既存の値があれば再実行しても現在値のまま書き出す
- **書き出さない変数**(添付のサイズ上限、各種の保持期間、リモート実行など)は追記する。再実行すると
  「管理していないキー」として一覧が出て、残すかを尋ねられる(既定は残す。末尾の「その他」へ書く)

このスクリプトが自動でやること。手で書くと食い違いに気づきにくい箇所を引き受けている。

- `BETTER_AUTH_SECRET` の生成(`openssl rand -base64 32` 相当)
- `BETTER_AUTH_URL` の検証。**実際に配信するオリジンと完全に一致していないとサインインなどの
  POST が origin チェックで拒否される**ため、パスやクエリを含む入力は受け付けず、末尾スラッシュは落とす
- DBパスワードの生成と、`.env.db` の `POSTGRES_*` から `DATABASE_URL` を組み立てること
- S3 のシークレットキーを `.env.docker` と `seaweedfs-s3.json` の両方へ同じ値で書くこと
  (外部のS3を使う場合は、その資格情報を `seaweedfs-s3.json` へ複製せず、同梱の SeaweedFS 用に
  別の値を生成する)
- VAPID 鍵の生成(Webプッシュ通知を有効にした場合)

全変数の一覧とデフォルト値は [environment-variables.md](environment-variables.md) を参照。
`PASSWORDLESS_AUTH_ENABLED=false`(パスワード認証あり)を選んだ場合の 2要素認証の挙動は
[environment-variables.md](environment-variables.md#認証) を参照。

> ⚠️ **DBパスワードは初回起動より後には変えられない。** postgres は最初の `docker compose up` で
> ボリュームを初期化し、そのときのパスワードを保持する。後から `.env.db` を書き換えても DB 側は
> 変わらず、アプリが認証エラーになる。変更するにはボリューム(`pgdata`)を作り直すか、
> DB 側で `ALTER USER` する。

## 3. 起動

```sh
docker compose up -d
```

`db` と `s3` の healthcheck が通ってから `devuntu` が起動する。
DB マイグレーションは起動時にコンテナが `prisma migrate deploy` を実行するため、
**手動でのマイグレーションは不要**(アップデート時も同じ)。

`devuntu` にも `/api/health` を叩く healthcheck を設定しているため、起動完了まで待ちたい場合は
`--wait` を付ける(全サービスが healthy になるまで戻らない)。

```sh
docker compose up -d --wait
```

起動を確認する。`docker compose ps` の STATUS が `(healthy)` になっていれば起動完了。

```sh
docker compose ps
docker compose logs -f devuntu
curl -s http://localhost:3000/api/health
# => {"status":"ok","timestamp":"..."}
```

## 4. 初期セットアップ(最初の管理者を作る)

ブラウザで `<BETTER_AUTH_URL>/start` を開き、最初の管理者を登録する。

- この画面はユーザーが1人も居ないときだけ開ける。1人でも登録されると `/` へリダイレクトされ、
  以後は使えない。**起動したらまず実施する**
- 入力するのは名前とメールアドレス。`PASSWORDLESS_AUTH_ENABLED=false` の場合のみパスワード欄も表示される
- 以後のユーザー追加は管理者が `/admin/users` から行う

## 5. サインインの確認

`<BETTER_AUTH_URL>/auth/signin` から、登録したメールアドレスでOTPサインインできることを確認する。

メールが届かない場合は `MAIL_SEND` 周りの設定を見直す。`MAIL_SEND=debug` にしていると
実際には送信されず、OTP はサーバーログ(`docker compose logs devuntu`)に出力される。

## HTTPS で公開する(リバースプロキシ)

`BETTER_AUTH_URL` に設定した `https://` の URL で開けるよう、TLS を終端するプロキシから `devuntu` の 3000 番へ転送する。
押さえる点は2つ。

- ファイル添付(既定 10MiB まで)が通るよう、**リクエストボディの上限を 11MiB 以上**にする(nginx の `client_max_body_size` は既定 1MB)。
  上限を `ATTACHMENT_MAX_SIZE_MB` で変えた場合は、その値 + 1MiB 以上にする(`ATTACHMENT_MAX_SIZE_MB` は MiB 単位。
  nginx の `m` は MiB だが、Caddy の `MB` は 1,000,000 バイトなので `MiB` で書く)
- リモート実行のログ配信(SSE)を**バッファリングしない**

プロキシを同じホストに置く場合は、`compose.yaml` の `devuntu` の `ports` を `127.0.0.1:3000:3000` に絞ると、
プロキシ経由でしか到達できなくなる。
3000 番へ直接届く状態では `X-Forwarded-For` を詐称でき、サインインなどのレート制限が IP 単位で効かなくなるので、プロキシ経由だけにしておく。
ロードバランサーの後ろにさらにプロキシを置くなど多段にする場合は、段数を `TRUSTED_PROXY_COUNT` に設定する
([environment-variables.md](environment-variables.md#認証))。

Caddy の例(証明書は Caddy が自動で取得する。SSE もそのまま流れる)。

```text
devuntu.example.com {
	request_body {
		max_size 11MiB
	}
	reverse_proxy 127.0.0.1:3000
}
```

nginx の例(証明書は certbot などで別途用意する)。

```nginx
server {
    listen 443 ssl;
    server_name devuntu.example.com;
    ssl_certificate     /etc/letsencrypt/live/devuntu.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/devuntu.example.com/privkey.pem;

    client_max_body_size 11m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
    }
}
```

## 外部サービス連携(任意)

いずれも環境変数を設定し、`docker compose up -d` で `devuntu` を作り直して反映する
(`docker compose restart` では `.env.docker` が読み直されない)。環境変数は `docker compose run --rm tools setup-env` を
再実行して入力してもよい。変数の一覧は [environment-variables.md](environment-variables.md#外部サービス連携)、
連携ごとに必要なものは [用途別の早見表](environment-variables.md#用途別の早見表) を参照。

| 連携                                                                            | 設定すること                                                         | 詳しい手順                                                        |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| [Googleアカウント連携](#googleアカウント連携)                                   | `GOOGLE_*`、Google 側のコールバックURL、`/admin/settings` での有効化 | このページ                                                        |
| [Slack連携](#slack連携)                                                         | Slack App の作成、`SLACK_*`、`/admin/settings` での有効化            | [notifications.md](notifications.md#slack-連携を使えるようにする) |
| [GitHub / GitLab 連携](#github--gitlab-連携)                                    | GitHub は不要。GitLab は `GITLAB_URLS`                               | [git-integration.md](git-integration.md)                          |
| [Webプッシュ通知](#webプッシュ通知)                                             | `VAPID_*`(`setup-env` が生成できる)                                  | [notifications.md](notifications.md#webプッシュ通知の前提)        |
| [MCP サーバーの公開](#mcp-サーバーの公開)                                       | トークンでの接続は不要。ブラウザでの認可は `OIDC_DCR_ENABLED=true`   | [mcp-server.md](mcp-server.md)                                    |
| [AIエージェント](#aiエージェント)                                               | `/admin/agents` でのエージェントの作成とトークンの発行               | [agent-runner.md](agent-runner.md)                                |
| [リモート実行](#リモート実行)                                                   | `COMMAND_EXEC_ENABLED=true`、定義ファイルと SSH 鍵の配置、アサイン   | [command-exec.md](command-exec.md)                                |
| [別の Devuntu のアカウントでサインイン](#別の-devuntu-のアカウントでサインイン) | `MAIN_DEVUNTU_*`、連携元でのクライアント登録                         | このページ                                                        |

### Googleアカウント連携

`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` を設定する。Googleサインインを使うなら、許可するドメインを
`GOOGLE_ALLOWED_DOMAINS` に最低1件書く(未設定だと全ドメインのサインインが拒否される。書き方は
[environment-variables.md](environment-variables.md#外部サービス連携))。`/account` からのカレンダー連携だけであれば
ドメインチェックは効かないため省略できる。

Google 側のコールバックURLには**次の2つ**を登録する(`setup-env` も最後に表示する)。

```text
<BETTER_AUTH_URL>/api/auth/callback/google
<BETTER_AUTH_URL>/api/auth/callback/google-account
```

1つ目はサインイン用、2つ目はカレンダー連携用。2つ目を登録しないと `/account` のカレンダー連携で
`redirect_uri_mismatch` になる。

そのうえで、管理者が `/admin/settings` で「Googleアカウント連携」を有効化する。この設定が効くのは
アカウント連携とカレンダー機能で、**サインイン画面の「Googleでサインイン」は環境変数だけで決まる**。
許可グループを指定すると、そのグループのメンバーだけがアカウント連携を行える(空なら全ユーザー)。

**カレンダー機能(`/cal`)は Google アカウント連携が前提**で、未連携のユーザーには案内だけが表示される。

### Slack連携

Slack App を作り、`SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` / `SLACK_BOT_TOKEN` / `SLACK_SIGNING_SECRET`
(任意で `SLACK_TEAM_ID`)を設定して、管理者が `/admin/settings` で「Slack連携」を有効化する。
Slack DM 通知、ボードごとのチャネル通知、Wiki のアナウンス用スペースからの Slack チャンネルへの通知、Slack に貼られたチケットURLの展開が使えるようになる。
Slack App のマニフェスト([`slack/manifest.yaml`](https://github.com/playree/devuntu/blob/stable/slack/manifest.yaml))からの
作り方と順を追った手順は [notifications.md](notifications.md#slack-連携を使えるようにする) を参照。

### GitHub / GitLab 連携

GitHub は環境変数の設定が要らない。GitLab は `GITLAB_URLS` に使うインスタンスの URL をカンマ区切りで書く
(`setup-env` でも設定できる)。どちらもボード設定でリポジトリを対応付け、Webhook を登録する。
手順と、`BETTER_AUTH_SECRET` を変えたときの扱いは [git-integration.md](git-integration.md) を参照。

### Webプッシュ通知

ブラウザ / スマートフォンの通知として受け取る場合は VAPID 鍵が必要。未設定なら購読の UI ごと
出ないので、使わない場合は省略してよい。`docker compose run --rm tools setup-env` の「Webプッシュ通知を有効にしますか?」で
`y` を選ぶと鍵を生成する。手で用意する方法と、鍵を入れ替えたときの影響は [notifications.md](notifications.md#vapid-鍵の用意) を参照。

### MCP サーバーの公開

`<BETTER_AUTH_URL>/api/mcp` は常に公開されており、利用者の MCP トークンとエージェントトークンは**設定なしで**使える。
ブラウザでの認可で接続させる場合は `OIDC_DCR_ENABLED=true`、claude.ai のコネクタから使わせる場合は
`OIDC_DCR_ALLOWED_REDIRECT_URIS` も設定する。詳細と運用上の注意は [mcp-server.md](mcp-server.md) を参照。

### AIエージェント

`/admin/settings` ではなく `/admin/agents` から設定する。管理者がエージェントユーザーを作り、
接続用の長期トークンを発行する。
利用者のマシンで AIエージェントのCLI を自動起動させる仕組みは [agent-runner.md](agent-runner.md) を参照。

### リモート実行

画面からあらかじめ定義した処理を実行する機能。**既定では無効**で、`COMMAND_EXEC_ENABLED=true`・定義ファイルの配置・
`/admin/commands` でのターゲットへのアサインが揃って初めて動く。定義ファイルと SSH の鍵はホストの `./config` 配下に置く。
マウントの構成・定義ファイルの書き方・鍵の準備・権限の考え方は [command-exec.md](command-exec.md) を参照。

`./config` はリモート実行を使わない構成でも、メンテナンスモードのフラグ(`config/maintenance`)の置き場として使うため、
マウントしたままにしておく([operations.md](operations.md#メンテナンスモード))。
リバースプロキシを挟む場合は、実行ログの配信(SSE)を**バッファリングしない**設定にする
([HTTPS で公開する](#https-で公開するリバースプロキシ)の例を参照)。

### 別の Devuntu のアカウントでサインイン

別に運用している Devuntu(連携元)を IdP にして、そのアカウントでサインインさせる。

1. 連携元の Devuntu の管理者が `/admin/oidc-clients` でクライアントを登録する。リダイレクトURIには次を書く

   ```text
   <この Devuntu の BETTER_AUTH_URL>/api/auth/callback/devuntu
   ```

2. 表示されたクライアントIDとシークレットを、連携元の URL とあわせて `.env.docker` に書く(`setup-env` では尋ねない)

   ```sh
   MAIN_DEVUNTU_URL=https://main-devuntu.example.com
   MAIN_DEVUNTU_CLIENT_ID=<クライアントID>
   MAIN_DEVUNTU_CLIENT_SECRET=<クライアントシークレット>
   ```

3. `docker compose up -d` で作り直す。3つとも揃うと、連携元を IdP とするプロバイダ(ID は `devuntu`)が有効になる

## アップデート

```sh
docker compose pull
docker compose up -d
```

新しいイメージで起動する際、`prisma migrate deploy` が実行されて DB が追随する。
`docker compose pull` で更新されるのはイメージだけで、`compose.yaml` は更新されない。リリースノートに `compose.yaml` の変更が
ある場合は、冒頭の `curl` の URL から別名で取得し(`-o compose.yaml.new`)、手元の `compose.yaml` と比べて必要な変更を反映する
(そのまま上書きすると、手元で変えた `ports` の絞り込みなどが消えるため)。
**アップデート前にバックアップを取得する**こと。メンテナンスモードで利用者を止めてバックアップを取り、
止めたまま新しいイメージで起動する手順は [operations.md](operations.md#まずはこれだけ) を参照。

### イメージのタグ

`compose.yaml` は `stable` を参照している。ほかの版を使いたい場合は、`compose.yaml` 冒頭の `x-app-image` のタグを書き換える。

| タグ        | 中身                                                                 |
| ----------- | -------------------------------------------------------------------- |
| `stable`    | リリース後、一定期間問題が無いことを確認した版。**通常はこれを使う** |
| `latest`    | 最新のリリース。新しい機能を早く使いたい場合                         |
| `<version>` | 特定の版(例: `1.2.1`)。アップデートの時期を自分で決めたい場合        |
| `edge`      | リリース前の確認用のビルド。運用には使わない                         |

以前の `compose.yaml` は `latest` を参照している。`stable` へ移る場合は、`x-app-image` を書き換えるか
`compose.yaml` を取得し直す(`setup-env` で生成した設定ファイルはそのまま使える)。

DB のマイグレーションは前進のみのため、**タグを書き換えるだけでは古い版へ戻せない**(戻すにはアップデート前のバックアップから
リストアする)。`latest` から `stable` へ切り替えるときも、その時点の `stable` が使用中の版より古い場合は、`stable` が追いつくまで待つ。

## 困ったとき

| 症状                                     | 見るところ                                                                                |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| アプリが起動しない                       | `docker compose logs devuntu`。マイグレーション失敗なら `DATABASE_URL` と `db` の状態     |
| `env file ... not found` で落ちる        | `.env.docker` / `.env.db` が無い。`docker compose run --rm tools setup-env` で生成する    |
| `bind source path does not exist`        | `seaweedfs-s3.json` が無い。同じく `tools setup-env` で生成する                           |
| `db` が起動しない・認証エラーになる      | `.env.db` の `POSTGRES_PASSWORD` と `DATABASE_URL` のパスワードが一致しているか           |
| サインインの操作が失敗する               | `BETTER_AUTH_URL` が実際のオリジンと一致しているか                                        |
| `/start` が `/` へリダイレクトされる     | 既にユーザーが登録済み。`/auth/signin` からサインインする                                 |
| OTP メールが届かない                     | `MAIL_SEND` / `MAIL_FROM` と送信手段の設定。`debug` の場合はログに出力される              |
| 画像がアップロードできない・表示されない | `s3` サービスの状態と `S3_*` の設定、`seaweedfs-s3.json` との突き合わせ                   |
| カレンダーが使えない                     | Googleアカウント連携が有効か(`/admin/settings`)、利用者本人が `/account` で連携しているか |

## 付録: 設定ファイルを手で書く場合

`setup-env` を使わず、`.env.docker` を手で書いてもよい。最小構成は次のとおり。

```sh
# 基本
DEFAULT_LOCALE=ja
DEFAULT_TIMEZONE=Asia/Tokyo
DATABASE_URL=postgresql://devuser:<DBパスワード>@db:5432/devuntu?schema=public

# 認証
BETTER_AUTH_URL=https://devuntu.example.com
BETTER_AUTH_SECRET=<openssl rand -base64 32 の出力>
PASSWORDLESS_AUTH_ENABLED=true

# メール(メールOTPのサインインに必要)
MAIL_SEND=smtp
MAIL_FROM=devuntu@example.com
SMTP_HOST=<SMTPホスト>
SMTP_PORT=25

# オブジェクトストレージ
S3_ENDPOINT=http://s3:8333
S3_BUCKET=devuntu
S3_ACCESS_KEY_ID=<アクセスキー>
S3_SECRET_ACCESS_KEY=<シークレットキー>
```

この場合は `.env.db` と `seaweedfs-s3.json` も自分で用意する。**`.env.db` が無いと `db` サービスが
起動せず、`seaweedfs-s3.json` が無いと `s3` サービスの起動がエラーになる。**

```sh
# .env.db
POSTGRES_USER=devuser
POSTGRES_PASSWORD=<DBパスワード>   # DATABASE_URL と揃える
POSTGRES_DB=devuntu
```

`seaweedfs-s3.json`(JSON にコメントは書けないので、次の内容をそのまま保存する)。

```json
{
  "identities": [
    {
      "name": "devuntu",
      "credentials": [{ "accessKey": "<アクセスキー>", "secretKey": "<シークレットキー>" }],
      "actions": ["Read", "Write", "List", "Tagging", "Admin"]
    }
  ]
}
```

`S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` をこの JSON と揃える。バケットは初回アップロード時に
自動作成されるため事前作業は不要。検索エンジンへのインデックスとクロールは**既定で拒否**しているので、
社外へ公開して検索結果に載せたい場合のみ `SEARCH_ENGINE_INDEXING=true` を設定する
(載せたくないが既にインデックスされてしまった場合の `SEARCH_ENGINE_ROBOTS_ALLOW` は
[environment-variables.md](environment-variables.md#基本) を参照)。
