---
type: design_doc
title: 環境変数
updated: 2026-12-30
---

# 環境変数

> **対象**: Devuntu を導入・運用する人
>
> - 起動に必要な変数は `docker compose run --rm tools setup-env` が対話で尋ねて `.env.docker` へ書く
> - 連携を足すときは、下の[早見表](#用途別の早見表)で必要な変数を確かめる
> - 変更は `docker compose up -d` で反映する(`docker compose restart` では読み直されない)

セルフホストで設定する環境変数の一覧。定義元・参照方法・開発専用の変数(開発者向け)は
[development.md](../dev/development.md#環境変数の実装) を参照。

セルフホスト用の `.env.docker` は `docker compose run --rm tools setup-env` で対話生成できる
([installation.md](installation.md#2-設定ファイルの作成))。各表の「setup-env」列は、そのスクリプトでの扱いを表す。

| setup-env | 扱い                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------ |
| 尋ねる    | 対話で尋ねる(連携などは「設定しますか?」で選んだときだけ)                                                          |
| 生成      | 尋ねずに自動で作る                                                                                                 |
| 引き継ぐ  | 尋ねない。`.env.docker` へ直接書き、再実行しても値を引き継ぐ                                                       |
| -         | 書き出さない。`.env.docker` へ追記する(再実行すると「管理していないキー」として残すかを確認され、既定で末尾に残る) |

節の並びは `setup-env` が書き出す `.env.docker` の見出しと揃えている。[メンテナンスモード](#メンテナンスモード)以降の節の変数は、
`setup-env` は書き出さない。

真偽値の変数は `true` / `false`(大文字小文字は問わない)だけを受け付ける。`1` や綴り違い、
整数でない値(`abc` / `1.5` など)、範囲外の数値は読み取り時にエラーになる。

## 用途別の早見表

| やりたいこと                               | 設定する変数                                                                                                   | あわせて必要な操作                                                                                                        |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 起動する(最小構成)                         | `DATABASE_URL` / `BETTER_AUTH_URL` / `BETTER_AUTH_SECRET` / `S3_*` / `MAIL_*`                                  | `setup-env` が尋ねるか自動で作る                                                                                          |
| Google でサインイン・カレンダー            | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_ALLOWED_DOMAINS`                                         | サインインは変数だけで有効。カレンダーを使うなら `/admin/settings` で有効化([手順](installation.md#googleアカウント連携)) |
| Slack 通知・リンクの展開・Wiki アナウンス  | `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` / `SLACK_BOT_TOKEN` / `SLACK_SIGNING_SECRET`(任意で `SLACK_TEAM_ID`) | Slack App の作成と `/admin/settings` での有効化([手順](notifications.md#slack-連携を使えるようにする))                    |
| Webプッシュ通知                            | `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`                                                                       | `setup-env` が生成できる                                                                                                  |
| GitLab 連携                                | `GITLAB_URLS`                                                                                                  | ボード設定で対応付け([手順](git-integration.md))                                                                          |
| GitHub 連携                                | 不要                                                                                                           | ボード設定で対応付け([手順](git-integration.md))                                                                          |
| MCP クライアントのブラウザ認可(CIMD / DCR) | `OIDC_CIMD_ENABLED=true` または `OIDC_DCR_ENABLED=true`(クライアントによる)                                    | トークンでの接続だけなら不要([mcp-server.md](mcp-server.md))                                                              |
| ChatGPT でチケットのイベントを購読         | `MCP_EVENTS_WEBHOOK_ENABLED=true`                                                                              | 外向きの HTTPS([手順](mcp-server.md#webhook-配送を有効にする))                                                            |
| AIエージェントの処理に時間がかかる         | `AGENT_RUN_TIMEOUT_MIN`                                                                                        | ランナーの `timeout_sec` も延ばす([手順](agent-runner.md#configjson))                                                     |
| リモート実行                               | `COMMAND_EXEC_ENABLED=true`                                                                                    | 定義ファイル・SSH 鍵の配置とアサイン([command-exec.md](command-exec.md))                                                  |
| ダッシュボードに転送量を出す(Linode)       | `LINODE_ID` / `LINODE_PERSONAL_ACCESS_TOKEN`                                                                   | -                                                                                                                         |

## 基本

| 変数名                       | 説明                                                                            | 必須 | デフォルト        | setup-env |
| ---------------------------- | ------------------------------------------------------------------------------- | ---- | ----------------- | --------- |
| `NEXT_PUBLIC_APP_NAME`       | アプリ名(クライアント公開)                                                      |      | `Devuntu`         | -         |
| `DATABASE_URL`               | DB(PostgreSQL) の接続URL                                                        | 〇   | -                 | 尋ねる    |
| `DEFAULT_LOCALE`             | デフォルトロケール。`tools` の運用スクリプトの表示言語にも使う(`ja` 以外は英語) |      | -                 | 尋ねる    |
| `DEFAULT_TIMEZONE`           | タイムゾーン未設定時に使う既定のタイムゾーン(IANA 名)                           |      | `Asia/Tokyo`      | 尋ねる    |
| `LOG_LEVEL`                  | ログレベル                                                                      |      | `info`            | 引き継ぐ  |
| `SEARCH_ENGINE_INDEXING`     | 検索エンジンにインデックスさせるか                                              |      | `false`           | 引き継ぐ  |
| `SEARCH_ENGINE_ROBOTS_ALLOW` | `robots.txt` でクロールを許可するか                                             |      | `false`           | 引き継ぐ  |
| `RELEASE_NOTES_REPO`         | ダッシュボードのリリースノートの取得元(GitHub の `owner/repo`)                  |      | `playree/devuntu` | 引き継ぐ  |
| `RELEASE_NOTES_LIMIT`        | リリースノートの最大取得件数(1〜100)                                            |      | `20`              | 引き継ぐ  |

- **画面の表示言語**は、ロケール Cookie(`lang` で選んだもの)→ ブラウザの Accept-Language の順に
  対応言語(`ja` / `en`)から選び、どちらにも一致しないときに `DEFAULT_LOCALE` を使う(未設定なら英語)。
  利用者のロケールが決まらない通知(メール・Slack のチャンネル宛など)は `DEFAULT_LOCALE`(未設定なら `ja`)で書く
- **`DEFAULT_TIMEZONE`** は、利用者やエージェントのランナーにタイムゾーンが無いときの既定。画面の表示と
  サーバー側の判定(エージェントの稼働時間帯・上限のリセット、期限間近)の両方で使う。解釈できない名前はエラーになる
- **リリースノート**は `RELEASE_NOTES_REPO` の GitHub Releases を表示する。フォークして運用する場合は自分の
  リポジトリを指定する。`owner/repo` 形式以外(URL や `.` / `..` を含むものなど)はエラーになる。
  本文の書き方(要点と詳細・日本語と英語の要点の区切り)は [開発ドキュメント](../dev/development.md#リリースノート) を参照

検索エンジン向けの設定は2つあり、どちらも**既定は拒否**(明示的に `true` にしたときだけ許可する)。

| `SEARCH_ENGINE_INDEXING` | `SEARCH_ENGINE_ROBOTS_ALLOW` | `/robots.txt`                      | `noindex` |
| ------------------------ | ---------------------------- | ---------------------------------- | --------- |
| `false`(既定)            | `false`(既定)                | `Disallow: /`                      | あり      |
| `false`                  | `true`                       | `Allow: /`(`/api/` `/cal/` は除外) | あり      |
| `true`                   | -                            | `Allow: /`(`/api/` `/cal/` は除外) | なし      |

`Disallow: /` だけではインデックスを防げない(クロールされないので `noindex` も読まれず、外部リンクから
見つかった URL が検索結果に残る)。既に載ってしまった URL を消したい場合は `SEARCH_ENGINE_ROBOTS_ALLOW=true`
にしてクロールを通し、Search Console で消えたのを確認したら `false` へ戻してもよい。
空き時間の共有(`/cal/[id]`)は、これらの設定に関わらず常に `noindex`。

## 認証

| 変数名                           | 説明                                                                                                                                                                                         | 必須 | デフォルト        | setup-env |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ----------------- | --------- |
| `BETTER_AUTH_URL`                | 運用するベースの URL                                                                                                                                                                         | 〇   | -                 | 尋ねる    |
| `BETTER_AUTH_SECRET`             | Better Auth 用シークレット。GitHub / GitLab 連携の Webhook シークレットと MCP Events の Webhook の署名の鍵の暗号化にも使うため、変えると前者は設定し直しが要る(後者はクライアントが作り直す) | 〇   | -                 | 生成      |
| `SESSION_EXPIRES_IN`             | セッション有効期間(秒)                                                                                                                                                                       |      | `432000`(5日)     | 引き継ぐ  |
| `SESSION_FRESH_AGE`              | セッション fresh 期間(秒)。`0` で無効                                                                                                                                                        |      | `86400`(1日)      | 引き継ぐ  |
| `TWO_FA_REQUIRED`                | 2要素認証を必須にするか                                                                                                                                                                      |      | `true`            | 尋ねる    |
| `PASSWORDLESS_AUTH_ENABLED`      | パスワードレス認証(メールOTPのみのサインイン)を有効化。旧名 `DISABLE_PASSWORD_AUTH` も当面は読む                                                                                             |      | `false`           | 尋ねる    |
| `OIDC_DCR_ENABLED`               | 動的クライアント登録を有効化(`setup-env` の問いの既定は有効で、Enter で進めると `true` が書かれる)                                                                                           |      | `false`           | 尋ねる    |
| `OIDC_DCR_ALLOWED_REDIRECT_URIS` | 動的クライアント登録で追加で受け付けるリダイレクトURI(カンマ区切り・完全一致)                                                                                                                |      | -                 | 引き継ぐ  |
| `OIDC_CIMD_ENABLED`              | クライアントの HTTPS メタデータ文書を使った登録を有効化(`setup-env` の問いの既定は有効)                                                                                                      |      | `false`           | 尋ねる    |
| `OIDC_CIMD_ALLOWED_HOSTS`        | CIMD 文書の URL に許可するホスト名(カンマ区切り・完全一致)。未設定なら公開ホストを許可                                                                                                       |      | -                 | 引き継ぐ  |
| `MCP_REFRESH_TOKEN_EXPIRES_IN`   | MCP リフレッシュトークンの有効期間(秒)                                                                                                                                                       |      | `15552000`(180日) | 引き継ぐ  |
| `MCP_TOKEN_EXPIRATION_REQUIRED`  | 個人の MCP トークンに有効期限を必須にする(無期限の発行を禁止)                                                                                                                                |      | `false`           | 引き継ぐ  |
| `MCP_EVENTS_WEBHOOK_ENABLED`     | チケットのイベントを、MCP クライアントが指定した URL へ送る(MCP Events の Webhook 配送)ことを許可する                                                                                        |      | `false`           | 引き継ぐ  |
| `TRUSTED_PROXY_COUNT`            | 手前に置いたリバースプロキシ(ロードバランサーを含む)の段数(1〜10)。`X-Forwarded-For` の末尾からこの番目をレート制限のクライアントIPにする                                                    |      | `1`               | 引き継ぐ  |

- `PASSWORDLESS_AUTH_ENABLED` は `DISABLE_PASSWORD_AUTH` から改名した(値の意味は同じ)。旧名は新名が未設定の場合に限り読み、
  起動時に警告をログへ出す。旧名は将来のリリースで読まなくなるため、新名へ書き換える(`setup-env` を再実行すると書き換わる)
- `TWO_FA_REQUIRED=false` にすると、過去に 2FA を有効化した利用者も含めてパスワードのみでサインインする
  (サインイン時の 2FA チャレンジ自体を行わない)。`PASSWORDLESS_AUTH_ENABLED=true`(メールOTPでのサインイン)では
  この値に関わらず 2要素認証を通らない
- `TWO_FA_REQUIRED=true` かつ `PASSWORDLESS_AUTH_ENABLED=false` では、2FA を設定していない人の MCP トークン(`devuntu_pat_`)と OAuth のアクセストークンも `/api/mcp` で拒否する
  (401)。必須にする前に発行したトークンも対象で、2FA を設定すれば MCP トークンはそのまま、OAuth は認可し直せば使える。
  エージェントのトークンは対象外
- `PASSWORDLESS_AUTH_ENABLED=false`(パスワード認証あり)では、メールOTPの API(サインイン・パスワード再設定・メールアドレスの確認など)をすべて塞ぐ。
  メールボックスだけでパスワード + 2要素認証を迂回できてしまうため。サインインはパスワード(+ 2要素認証)・パスキー・
  外部サービス連携のいずれかで行う。2要素認証のコードのメール送信はこれとは別の経路で、引き続き使える
- `SESSION_FRESH_AGE` は、パスワード変更など重要な操作に「サインインからの経過時間」の上限を課す。
  MCP トークンの発行と、OAuth でリフレッシュトークン(`offline_access`)を求める認可(ブラウザでの MCP 接続など)も対象
- `MCP_TOKEN_EXPIRATION_REQUIRED=true` にすると、`/account` での発行で「無期限」を選べなくなる。発行済みの無期限トークンはそのまま使えるので、
  止めるには [`/admin/tokens`](mcp-server.md#トークンの棚卸し) で失効させる。エージェントトークンは対象外
- `MCP_EVENTS_WEBHOOK_ENABLED=true` にすると、利用者が接続した AI ツールの指定する外部の URL へ、サーバーから送信するようになる。
  ChatGPT で購読するときに要る。確かめることは [Webhook 配送を有効にする](mcp-server.md#webhook-配送を有効にする) を参照
- `OIDC_DCR_ALLOWED_REDIRECT_URIS` は、claude.ai(Web / デスクトップ)や VS Code のように、認可コードの戻り先に外部の URL を使う MCP クライアント向け。
  未設定ではループバック(`http://localhost` など)と private-use スキームの戻り先だけを受け付ける。
  claude.ai を使うなら `https://claude.ai/api/mcp/auth_callback,https://claude.com/api/mcp/auth_callback` を、
  VS Code を使うなら `https://vscode.dev/redirect,https://insiders.vscode.dev/redirect` を設定する
  ([claude.ai](mcp-server.md#claudeai-から接続させる) / [VS Code](mcp-server.md#vs-code-から接続させる))。
  ループバック(`localhost` / `127.0.0.0/8` / `::1`)以外の `https` で、ユーザー情報(`user:pass@`)とフラグメント(`#`)を含まない URI だけを書ける
- `TRUSTED_PROXY_COUNT` はサインインなどのレート制限で使うクライアントIPの取り方。`X-Forwarded-For` の先頭はクライアントが自由に書けるため、
  信頼するプロキシが付け足した末尾側を採る。プロキシ 1 段(Caddy / nginx)なら既定の `1`、ロードバランサー + nginx のように 2 段で、
  それぞれが接続元を末尾へ付け足すなら `2` にする。
  - 段数そのものではなく、**実際のヘッダーで信頼できる値が末尾から何番目に来るか**に合わせる。受け取った値を書き換えずに
    そのまま渡すプロキシ(AWS ALB の `routing.http.xff_header_processing.mode=preserve` など)は数えない。
    受け取った値を捨てて自分で付け直すプロキシ(Caddy の既定)は、それより手前の段を数えなくてよい
  - 多すぎるとクライアントが詐称した値を、少なすぎるとプロキシの IP を採ってしまい、全員が 1 つの制限を共有する
  - 値に付いた送信元ポート(`203.0.113.1:54321` など)は外して扱う

## メール

| 変数名             | 説明                                                                                                                | 必須                    | デフォルト | setup-env |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------- | --------- |
| `MAIL_SEND`        | 送信方式 `sendgrid`/`sendmail`/`smtp`/`debug`。未設定では通知メールを送らず、OTP など他のメールの送信はエラーになる |                         | -          | 尋ねる    |
| `MAIL_FROM`        | 送信元アドレス                                                                                                      | `MAIL_SEND` 設定時      | -          | 尋ねる    |
| `SENDGRID_API_KEY` | SendGrid APIキー                                                                                                    | `MAIL_SEND=sendgrid` 時 | -          | 尋ねる    |
| `SENDMAIL_PATH`    | sendmail のパス                                                                                                     | `MAIL_SEND=sendmail` 時 | -          | 尋ねる    |
| `SMTP_HOST`        | SMTP ホスト                                                                                                         | `MAIL_SEND=smtp` 時     | -          | 尋ねる    |
| `SMTP_PORT`        | SMTP ポート                                                                                                         | `MAIL_SEND=smtp` 時     | -          | 尋ねる    |
| `SMTP_IGNORE_TLS`  | TLS を無視                                                                                                          |                         | `false`    | 尋ねる    |
| `SMTP_SECURE`      | SSL/TLS 接続                                                                                                        |                         | `false`    | 尋ねる    |
| `SMTP_USER`        | SMTP 認証ユーザー                                                                                                   |                         | -          | 尋ねる    |
| `SMTP_PASS`        | SMTP 認証パスワード                                                                                                 |                         | -          | 尋ねる    |

- `PASSWORDLESS_AUTH_ENABLED=true` ではメールOTPがサインインの唯一の手段になるため、送信手段が必要
- `MAIL_FROM` にはメールアドレスだけを書く。`名前 <アドレス>` の形では `smtp` / `sendmail` の送信がエラーになる。差出人の表示名には `NEXT_PUBLIC_APP_NAME` が使われる
- `MAIL_SEND=debug` は実際には送信せず、OTP などをサーバーログに出す(試用向け)

## オブジェクトストレージ

| 変数名                   | 説明                                 | 必須 | デフォルト  | setup-env |
| ------------------------ | ------------------------------------ | ---- | ----------- | --------- |
| `S3_ENDPOINT`            | S3 API のエンドポイント              | 〇   | -           | 尋ねる    |
| `S3_BUCKET`              | バケット名(存在しない場合は自動作成) |      | `devuntu`   | 尋ねる    |
| `S3_REGION`              | リージョン(SeaweedFS では任意値)     |      | `us-east-1` | 尋ねる    |
| `S3_ACCESS_KEY_ID`       | アクセスキー                         | 〇   | -           | 尋ねる    |
| `S3_SECRET_ACCESS_KEY`   | シークレットキー                     | 〇   | -           | 尋ねる    |
| `S3_FORCE_PATH_STYLE`    | パススタイルのアドレッシングを強制   |      | `true`      | 引き継ぐ  |
| `ATTACHMENT_MAX_SIZE_MB` | ファイル添付の上限(MiB。1〜100)      |      | `10`        | -         |

- アップロードファイル(画像・添付ファイル)の保存先。S3互換APIを話すストレージであれば何でもよく、`compose.yaml` では
  OSS の [SeaweedFS](https://github.com/seaweedfs/seaweedfs) を同梱している
- `ATTACHMENT_MAX_SIZE_MB` を上げる場合は、前段のプロキシのリクエストボディの上限もあわせて上げる
  ([HTTPS で公開する](installation.md#https-で公開するリバースプロキシ)。上限 + 1MiB 以上。Caddy では `MB` ではなく `MiB` で書く)。画像の上限(5MB)は変わらない
- 同梱の SeaweedFS の認証情報は `compose.yaml` と同じ階層の `seaweedfs-s3.json` で定義する。
  `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` と揃えること
- 同梱の SeaweedFS にはパススタイルで接続する。`setup-env` で外部S3から同梱へ切り替えると、既存の
  `S3_FORCE_PATH_STYLE=false` は出力から外れ、アプリの既定の `true` が使われる

## 外部サービス連携

| 変数名                       | 説明                                                                            | 必須 | デフォルト | setup-env |
| ---------------------------- | ------------------------------------------------------------------------------- | ---- | ---------- | --------- |
| `MAIN_DEVUNTU_URL`           | 連携元 Devuntu の URL                                                           |      | -          | 引き継ぐ  |
| `MAIN_DEVUNTU_CLIENT_ID`     | 連携元クライアントID                                                            |      | -          | 引き継ぐ  |
| `MAIN_DEVUNTU_CLIENT_SECRET` | 連携元クライアントシークレット                                                  |      | -          | 引き継ぐ  |
| `GOOGLE_CLIENT_ID`           | Google OAuth クライアントID                                                     |      | -          | 尋ねる    |
| `GOOGLE_CLIENT_SECRET`       | Google OAuth クライアントシークレット                                           |      | -          | 尋ねる    |
| `GOOGLE_ALLOWED_DOMAINS`     | サインインを許可するドメイン(カンマ区切り)                                      |      | -          | 尋ねる    |
| `SLACK_CLIENT_ID`            | Slack OAuth クライアントID                                                      |      | -          | 尋ねる    |
| `SLACK_CLIENT_SECRET`        | Slack OAuth クライアントシークレット                                            |      | -          | 尋ねる    |
| `SLACK_BOT_TOKEN`            | Slack Bot トークン(`xoxb-`)                                                     |      | -          | 尋ねる    |
| `SLACK_TEAM_ID`              | Slack ワークスペースID(`T...`)                                                  |      | -          | 尋ねる    |
| `SLACK_SIGNING_SECRET`       | Slack リクエスト署名シークレット                                                |      | -          | 尋ねる    |
| `GITLAB_URLS`                | GitLab 連携で使うインスタンスの URL(カンマ区切り)。未設定なら GitLab 連携は無効 |      | -          | 尋ねる    |

- `GOOGLE_ALLOWED_DOMAINS` は **Googleサインインを使う場合は最低1件必要**(未設定だと全ドメインが拒否される)。
  ドメインだけをカンマで区切り、空白や `@` を入れない(`example.com,example.org`)。照合は完全一致で、`setup-env` は空白と `@` を取り除いて書く
- `SLACK_TEAM_ID` を設定すると、別のワークスペースの Slack アカウントは連携できない。setup-env の再実行では消せないので、外すときは `.env.docker` から行を削除する
- `MAIN_DEVUNTU_*` が3つ揃うと、サーバーに OIDC プロバイダ(ID は `devuntu`)が登録される。サインイン画面からこのプロバイダを選ぶ機能は未提供

外部サービスごとの設定手順は [installation.md](installation.md#外部サービス連携任意) を参照。

## 通知

| 変数名                  | 説明                                                                      | 必須 | デフォルト            | setup-env |
| ----------------------- | ------------------------------------------------------------------------- | ---- | --------------------- | --------- |
| `NOTIFY_WORKER_ENABLED` | 通知の配信ワーカー・期日のリマインド・Wiki アナウンスの予約送信を動かすか |      | `true`                | 引き継ぐ  |
| `VAPID_PUBLIC_KEY`      | Webプッシュの VAPID 公開鍵(base64url)                                     |      | -                     | 生成      |
| `VAPID_PRIVATE_KEY`     | Webプッシュの VAPID 秘密鍵(base64url)                                     |      | -                     | 生成      |
| `VAPID_SUBJECT`         | プッシュサービスからの連絡先(`mailto:` / `https:`)                        |      | `mailto:${MAIL_FROM}` | 尋ねる    |

- `NOTIFY_WORKER_ENABLED=false` にすると通知はキューへ溜まるだけで配信されない(投入側と配信側の切り分け用)。
  期日のリマインドは投入もされない(止めている間に期日が過ぎた分は、再開しても送らない)。
  Wiki アナウンスの予約も送られず、再開後に時刻を過ぎたものから送る
- VAPID 鍵は Webプッシュ通知を使う場合のみ必要で、**公開鍵と秘密鍵の両方**が無いと購読 UI ごと出ない。
  `VAPID_SUBJECT` を省略し `MAIL_FROM` も未設定なら `mailto:devuntu@example.com` になる

鍵の生成は [notifications.md](notifications.md#vapid-鍵の用意)、通知の仕組みは [notifications.md](notifications.md) を参照。

## メンテナンス

| 変数名                               | 説明                                             | 必須 | デフォルト | setup-env |
| ------------------------------------ | ------------------------------------------------ | ---- | ---------- | --------- |
| `MAINTENANCE_WORKER_ENABLED`         | 定期メンテナンスを動かすか                       |      | `true`     | 引き継ぐ  |
| `MAINTENANCE_ATTACHMENT_MODE`        | 未参照の添付の扱い(`off` / `dry-run` / `delete`) |      | `delete`   | 引き継ぐ  |
| `MAINTENANCE_ATTACHMENT_GRACE_HOURS` | 添付が削除対象になるまでの猶予(時間)             |      | `24`       | 引き継ぐ  |
| `AGENT_RUN_RETENTION_DAYS`           | エージェントの実行履歴を残す期間(日)             |      | `90`       | -         |
| `AGENT_RUN_KEEP`                     | ランナー1台あたりに残す実行履歴の件数            |      | `500`      | -         |
| `TICKET_ACTIVITY_RETENTION_DAYS`     | チケットの変更履歴を残す期間(日)                 |      | `365`      | -         |

- 期限切れのデータや古い履歴を定期的に消す掃除。止めても表示や操作には影響しない(消えないだけ)
- 添付の削除は取り消せないため、`MAINTENANCE_ATTACHMENT_MODE=dry-run` で対象をログで確かめてから `delete` にできる
- `AGENT_RUN_KEEP` は **100 以上**にする。100 未満は読み取り時にエラーになり、自動メンテナンスのその手順だけが失敗し続ける
  (ログに `maintenance step failed` が出る)。実行履歴を減らしても、月ごとの利用量と予算上限の判定には影響しない

対象と保持の詳細は [自動メンテナンス](operations.md#自動メンテナンス)を参照(リモート実行の履歴は[リモート実行](#リモート実行)の変数)。

## ホスト情報の表示(Linode)

| 変数名                         | 説明                    | 必須 | デフォルト | setup-env |
| ------------------------------ | ----------------------- | ---- | ---------- | --------- |
| `LINODE_ID`                    | Linode インスタンスID   |      | -          | 引き継ぐ  |
| `LINODE_PERSONAL_ACCESS_TOKEN` | Linode アクセストークン |      | -          | 引き継ぐ  |

- 両方を設定すると、ダッシュボードに「Linode転送情報」(転送量)が表示される

## メンテナンスモード

| 変数名                  | 説明                               | 必須 | デフォルト                 |
| ----------------------- | ---------------------------------- | ---- | -------------------------- |
| `MAINTENANCE_MODE_FILE` | メンテナンスモードのフラグファイル |      | `<cwd>/config/maintenance` |

- 前節の[メンテナンス](#メンテナンス)(掃除)とは別物で、リストア中に全アクセスを遮断するモード。**ファイルがあれば遮断中**
- 既定のままなら `tools maintenance on|off` と同じファイルを指す。置き場を変える場合は切り替え側の `--file` も合わせる

切り替え方とフラグの置き場は [メンテナンスモード](operations.md#メンテナンスモード)を参照。

## AIエージェント

| 変数名                  | 説明                                                           | 必須 | デフォルト |
| ----------------------- | -------------------------------------------------------------- | ---- | ---------- |
| `AGENT_RUN_TIMEOUT_MIN` | 応答が返らないエージェントの実行を失敗として扱うまでの時間(分) |      | `60`       |

- 10〜1440 の整数のみ受け付ける。それ以外はランナーのポーリング時にエラーになり、エージェントが動かなくなる
- 終了の報告が届かないまま「実行中」で残った実行(ランナーが CLI ごと落ちた場合など)は、そのエージェントの次のポーリングで、
  開始からこの時間を過ぎていれば失敗になる(履歴の内容は `timeout`)
- ランナーの `timeout_sec` より**長く**する。短いと、ランナーだけが再起動して CLI が動き続けている場合などに、
  まだ動いている実行が失敗になる(例: ランナー180分(`timeout_sec: 10800`)→ `AGENT_RUN_TIMEOUT_MIN=210`)。
  セットアップ手順(`get_agent_setup_guide`)は、この値の5分前を `timeout_sec` として書く
- 長くするほど、落ちた実行に気付くのも遅れる

ランナーの設定は [agent-runner.md](agent-runner.md#configjson) を参照。

## ボードノート

| 変数名                               | 説明                                             | 必須 | デフォルト |
| ------------------------------------ | ------------------------------------------------ | ---- | ---------- |
| `BOARD_MEMORY_MAX_COUNT`             | ボードあたりのメモリ件数の上限                   |      | `200`      |
| `BOARD_KNOWLEDGE_MAX_COUNT`          | ボードあたりのナレッジ件数の上限                 |      | `100`      |
| `BOARD_NOTE_REVISION_MAX_PER_NOTE`   | ナレッジ / メモリ1件あたりに残す変更履歴(版)の数 |      | `50`       |
| `BOARD_NOTE_REVISION_RETENTION_DAYS` | ナレッジ / メモリの変更履歴を残す期間(日)        |      | `365`      |

- いずれも 1 以上の整数。件数の上限を下げても既存のナレッジ / メモリは消えず、新しく作れなくなるだけ(更新はできる)
- 版の数を超えた古い履歴は書き込みのたびに消え、保持期間を過ぎた履歴は[自動メンテナンス](operations.md#自動メンテナンス)で消える。
  削除したナレッジ / メモリを画面から復元できるのは、削除の履歴が残っている間だけ
- メモリは AI が作業のたびに書き足すので、件数が上限に近づいたら画面で整理するか上限を上げる

使い方は [ai.md](../guide/ai.md#ナレッジとメモリ) を参照。

## Wiki

| 変数名                         | 説明                                                  | 必須 | デフォルト |
| ------------------------------ | ----------------------------------------------------- | ---- | ---------- |
| `WIKI_REVISION_RETENTION_DAYS` | Wiki ページの変更履歴(版)を残す期間(日)               |      | `7`        |
| `WIKI_REVISION_MAX_PER_PAGE`   | Wiki ページ1件あたりに残す版の数                      |      | `50`       |
| `WIKI_REVISION_MERGE_MINUTES`  | 同じ人が続けて保存したときに1つの版へまとめる時間(分) |      | `10`       |
| `WIKI_REVISION_KEEP_RECENT`    | 最新の版の他に、保持期間を過ぎても残す直近の版の数    |      | `2`        |

- `WIKI_REVISION_RETENTION_DAYS` と `WIKI_REVISION_MAX_PER_PAGE` は 1 以上、`WIKI_REVISION_MERGE_MINUTES` と `WIKI_REVISION_KEEP_RECENT` は 0 以上の整数
- 版の数を超えた古い版は、書き込みのたびに消える
- 保持期間を過ぎた版は[自動メンテナンス](operations.md#自動メンテナンス)で消す。期間は最後の保存(版をまとめたときは最後に保存した時刻)から数える
  - ページが残っていれば、最新の版(いまの内容)と直近の `WIKI_REVISION_KEEP_RECENT` 版(既定2版)は期間を過ぎても残す。
    しばらく編集していないページでも、最近の数回分の変更を見て戻せる
  - あわせて、期間を過ぎた版のうち最新の1版は「保持期間より前の状態」として残す。期間内に何度も編集したページでも、期間より前の時点へ戻せる
  - 1ページあたりの版の数(`WIKI_REVISION_MAX_PER_PAGE`)の上限が優先する。`WIKI_REVISION_KEEP_RECENT` を上限以上にしても、上限を超えた版は書き込み時に消える
  - `WIKI_REVISION_KEEP_RECENT` を `0` にすると、最新の版を除いた直近の版は期間どおりに消える(期間を過ぎた版のうち最新の1版は残る)
  - 削除したページは、削除から期間を過ぎるとページごと(版も含めて)消す。**削除したページを復元できるのは、削除から保持期間のあいだだけ**
- 続けて保存した分をまとめるのは、同じ人が同じ経路(画面 / MCP)・同じチケットで、最初の保存からこの時間内に保存した場合だけ。
  作成・移動・削除・復元と、コミットメッセージを付けた保存はまとめない(付いた版に後の保存もまとめない)。`0` にするとまとめず、保存のたびに版を作る
  - 最後の保存が保持期間を過ぎた版には、この時間内でもまとめない(保持期間以上の時間にしても、期間より前の状態として残す版を上書きしない)

## リモート実行

| 変数名                       | 説明                                         | 必須 | デフォルト                       |
| ---------------------------- | -------------------------------------------- | ---- | -------------------------------- |
| `COMMAND_EXEC_ENABLED`       | 画面からのリモート実行を有効にするか         |      | `false`                          |
| `COMMAND_DEF_DIR`            | コマンド定義(YAML)を置くディレクトリ         |      | `/app/config/commands`           |
| `COMMAND_SSH_DIR`            | 秘密鍵 / known_hosts を置くディレクトリ      |      | `/app/config/ssh`                |
| `COMMAND_SSH_KNOWN_HOSTS`    | known_hosts のパス(ホスト側の指定が無い場合) |      | `${COMMAND_SSH_DIR}/known_hosts` |
| `COMMAND_WORKER_ENABLED`     | 実行ワーカーを動かすか                       |      | `true`                           |
| `COMMAND_MAX_CONCURRENT`     | 同時に走らせる実行の上限                     |      | `2`                              |
| `COMMAND_MAX_QUEUED`         | 順番待ちに積める実行の上限                   |      | `20`                             |
| `COMMAND_RUN_RETENTION_DAYS` | コマンドの実行履歴を残す期間(日)             |      | `90`                             |
| `COMMAND_RUN_KEEP`           | コマンド1本あたりに残す実行履歴の件数        |      | `300`                            |

- 既定は無効。`COMMAND_EXEC_ENABLED=true` に加えて、定義ファイルの配置とターゲットへのアサインが揃って初めて動く
- `COMMAND_MAX_*` と `COMMAND_RUN_*` は **1以上の整数**のみ受け付け、それ以外は読み取り時にエラーになる
  (`COMMAND_MAX_*` はリモート実行の実行・順番待ち、`COMMAND_RUN_*` は自動メンテナンスの履歴の掃除が失敗する)。
  `COMMAND_MAX_CONCURRENT` は同時に張る SSH 接続の数になるので控えめにする
- `COMMAND_WORKER_ENABLED=false` にすると待ち行列に積まれるだけで実行されない(切り分け用)

マウントの構成・定義ファイル・SSH の準備・権限は [command-exec.md](command-exec.md)、リバースプロキシの設定は
[HTTPS で公開する](installation.md#https-で公開するリバースプロキシ)、履歴の掃除は [自動メンテナンス](operations.md#自動メンテナンス)を参照。
