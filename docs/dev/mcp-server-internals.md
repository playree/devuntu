---
type: design_doc
title: MCP サーバーの仕組み(開発者向け)
updated: 2026-12-30
---

# MCP サーバーの仕組み(開発者向け)

MCP サーバーの認証の振り分け・ツールの入力仕様・実装上の判断をまとめる。
クライアントの登録手順(利用者向け)は [ai.md](../guide/ai.md#aiツールからつなぐmcp)、公開設定とトークンの運用(運用者向け)は
[mcp-server.md](../admin/mcp-server.md)、ツールの一覧は [mcp-tools.md](mcp-tools.md) を参照。
エージェント専用のツールの詳細は [agent-runner-internals.md](agent-runner-internals.md#エージェント専用の-mcp-ツール) にある。

## 認証の振り分け

`/api/mcp` が受け取る `Authorization: Bearer` は接頭辞で見分ける。OAuth で発行した JWT は `Authorization: DPoP` でも提示できる。

| 接頭辞           | 扱い                                  | 実装                              |
| ---------------- | ------------------------------------- | --------------------------------- |
| `devuntu_agent_` | エージェントトークン                  | `src/lib/agent/agent-token.ts`    |
| `devuntu_pat_`   | ユーザーが自分で発行した MCP トークン | `src/lib/mcp/mcp-token.ts`        |
| どちらでもない   | OAuth のアクセストークン(JWT)         | `src/lib/oauth/oauth-resource.ts` |

- 検証を通った後は同じ `ResourceAuth` になるため、ツールの実装と権限判定は完全に共通
- `/api/mcp` はトークンの `sub` から devuntu ユーザーを解決する
- OAuth のアクセストークンは自己完結の JWT で DB に行が無い。署名に加えて、発行元クライアントの無効化、
  利用者の同意(`azp` × `sub`)、ユーザーの BAN と 2FA の設定を検証のたびに引く。同意は `createdAt <= iat` のものに限るので、
  許可を取り消した後は有効期限内のトークンも拒否され、許可し直しても取り消し前のトークンは通らない。
  同意画面を省略するクライアント(`skipConsent`)は同意行を作らないため、同意の確認は行わない
- OAuth は Better Auth の `verifyAccessTokenRequest` で JWT の署名・発行元・audience・期限と、DPoP 証明の HTTP メソッド・公開 URL・トークンのハッシュ・鍵との結び付きを検証する。DPoP にひも付いた JWT を Bearer として提示した場合は 401 になる
- DPoP の証明は `createDpopReplayStore` で `verification` に記録する。同じ証明が同時に来ても、DB の主キーで最初の 1 件だけを受け付ける。期限切れの行は既存のメンテナンス処理で掃除する。SSE の heartbeat は初回に検証した JWT の期限と DB の状態を再確認する
- 未認証時は従来の Bearer `resource_metadata` と DPoP のチャレンジを返す。DPoP 証明の不備と再利用は DPoP の `invalid_dpop_proof`、スコープ不足は 403
- 2FA 必須の運用(`requiresTwoFaSetup()`)で 2FA を設定していない人のユーザートークン / OAuth アクセストークンは `invalid_token` にする。
  画面と認可の入口だけで止めると、必須にする前に発行したトークンや refresh で取り直したトークンが使い続けられるため。
  エージェントは 2FA を持てないので、エージェントトークンには掛けない
- MCP クライアントへの登録名と 2025 系の `initialize` が返す `serverInfo.name` は、人間の経路では `devuntu`、AI エージェントでは `devuntu-agent`。
  2026-07-28 の `server/discover` は、どの認証経路でも [Server Card](#server-card) と同じインスタンス名を `serverInfo.name` に返す

## 対応プロトコル版とトランスポート

SDK は v2 系(`@modelcontextprotocol/server`)。1 つのエンドポイント(`src/app/api/mcp/route.ts`)で、プロトコル 2026-07-28 と 2025 系の両方を受ける。
どちらの経路かは SDK の `isLegacyRequest`(`createMcpHandler` 自身が使う判定と同じもの)で振り分ける。

| 版            | 始まり方          | 処理                                                                                                                                           |
| ------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-07-28    | `server/discover` | `createMcpHandler`(`legacy: 'reject'`)。リクエストごとの封筒(`_meta` のクライアント情報・能力)で処理し、セッションは無い                       |
| 2025-11-25 等 | `initialize`      | 従来どおり `WebStandardStreamableHTTPServerTransport` をセッション無し・`enableJsonResponse: true` でリクエストごとに作る。GET / DELETE は 405 |

- 2025 系の経路は、`initialize` を送らずに `tools/call` / `tools/list` だけを POST しても受ける(セッションを持たず、始まったかを確かめないため)。
  スクリプトから直接呼ぶ使い方として [API 仕様](../api/index.md)で案内しているので、変えない(`tests/app/api/mcp-route.test.ts` で守る)。
  `Accept` に `application/json` と `text/event-stream` の両方が要るのは SDK の検査で、足りなければ 406 になる
- 2025 系を SDK のフォールバック(`legacy: 'stateless'`)に任せないのは、フォールバックの応答が SSE になるため。
  JSON 1 本の応答を前提にしたクライアントや、SSE をバッファするリバースプロキシで今までの動きを変えない
- トークンの検証は SDK に任せず入口で行う。2026-07-28 の経路では、検証済みの `ResourceAuth` を `authInfo.extra` に載せてサーバーの生成(`createDevuntuMcpServer`)へ渡す
  (SDK は `authInfo` をそのまま運ぶだけで、ヘッダからは作らない)
- GET はトークン検証の直後に 405 を返す。エージェントの委任情報は、ツールを提供する POST で照会する
- サーバーはどちらの版でもリクエストごとに 1 つ作る。ツールの定義は、[MCP Apps](#画面の配信mcp-apps) の `_meta.ui` と画面用のツール(`show_board` / `get_view_image`)を除いて版で分けない
- 2026-07-28 の応答は、ツールが結果の前に通知を出さない限り JSON 1 本になる(`responseMode: 'auto'`)
- ツールの一覧は接続ごとに決まり、変化を知らせる手段が無いので `tools.listChanged` は `false` を名乗る。
  2026-07-28 の `subscriptions/listen` は、応じられる通知が無いため受け付けた直後に閉じる(張りっぱなしのストリームを作らない)。
  チケットの変化を知らせる手段は [チケットのイベント](#チケットのイベントmcp-events) を使う
- 2026-07-28 の `tools/list` と `server/discover` の結果には `ttlMs: 300000`(5 分)と `cacheScope: 'private'` を付ける
  (`MCP_LIST_CACHE_HINT`、`src/lib/mcp/mcp-server-info.ts`。SDK の `cacheHints` で指定し、2025 系の応答には SDK が付けない)。
  ツールの一覧と instructions は接続の種類と委任で変わるので共有キャッシュに載せない。委任を変えてから一覧に出るまで最大 5 分遅れるが、
  実行時に `requireDelegate` などで判定し直すので権限は緩まない
- `serverInfo` には `name`(上記)のほか、`title` / `description` / `websiteUrl` / `icons`(`public/icon-192.png` と `icon-512.png`)と
  `package.json` の `version` を載せる。値は Server Card と共通(`src/lib/mcp/mcp-server-info.ts`)

## Server Card

`/api/mcp/server-card`(`src/app/api/mcp/server-card/route.ts`)は、MCP Server Card(SEP-2127、`modelcontextprotocol/ext-server-card`)を返す。
置き場所は仕様が予約している「MCP エンドポイント + `/server-card`」。仕様の段階は出典により Beta / Experimental と食い違っていて、形式はまだ変わりうる。

- 認証なしで返すので、インスタンスで共通の値だけを載せる(`buildServerCard`、`src/lib/mcp/mcp-server-card.ts`)
  - `name` は `BETTER_AUTH_URL` のホスト名を逆順にしたもの + `/devuntu`(例: `jp.example.devuntu/devuntu`)。
    `MCP_SERVER_INSTANCE_NAME` を `server/discover` と共有する。形式が `:` を許さないのでポートは落とし、IP アドレスは逆順にしない。
    上限の 200 文字を超える長いホスト名は、先頭を残して末尾をホスト名の sha256(16 桁)に置き換える
  - `version` は `package.json` の値をそのまま載せる
  - `remotes` は `streamable-http` の `/api/mcp` 1 件。`supportedProtocolVersions` は `MCP_SUPPORTED_PROTOCOL_VERSIONS`
    (SDK が 2026 系の版の一覧を export していないため 2026-07-28 を明記し、`server/discover` とのずれは `tests/app/api/mcp-route.test.ts` で検出する)
- 載せないもの: ツールの一覧、利用者ごとの情報、資格情報(仕様で禁止)。認証は 401 と保護リソースメタデータで案内できるので `headers` も載せない
- 応答: `Content-Type: application/mcp-server-card+json`、`Cache-Control: public, max-age=3600`、`ETag`(本文の sha256)。
  `If-None-Match` が一致(`*` / 弱い比較を含む)すれば 304
- `$schema` は仕様指定の URL を返す。公式ホストで未公開の間は、[仕様リポジトリの `schema.json`](https://github.com/modelcontextprotocol/ext-server-card/blob/main/schema.json) を使って検証できる
- CORS: `Access-Control-Allow-Origin: *` / `Allow-Methods: GET` / `Allow-Headers: Content-Type, If-None-Match` / `Expose-Headers: ETag`。`OPTIONS` は 204
- 仕様が SHOULD とするレート制限は設けない。中身が静的でキャッシュも効くため
- AI Catalog(`/.well-known/ai-catalog.json`)は別仕様の草案なので出していない

## スキルの配信(MCP Skills)

同梱のスキル(markdown-design-doc)を MCP の Skills 拡張(SEP-2640、`io.modelcontextprotocol/skills`)で配る。
仕様の正本は [modelcontextprotocol/ext-skills](https://github.com/modelcontextprotocol/ext-skills)。メソッドと応答は
[mcp-tools.md](mcp-tools.md#スキルの配信mcp-skills) を参照。

- SDK の `SkillsExtension.load(memorySkillFiles(...))`(`@modelcontextprotocol/server/ext/skills`)でカタログを組み立てる
  (`loadMcpSkills`、`src/lib/mcp/mcp-skills-extension.ts`)。ファイルは `/api/skills` と同じ `aiSkillFiles()`(`src/lib/ai-skill.ts`)で、
  キーは `<スキル名>/<スキルのフォルダからのパス>`。URI は SDK の既定の `skill://` の下に接頭辞なしで置く(`skill://markdown-design-doc/SKILL.md`)
- 同梱のファイルはプロセスの中で変わらないので、組み立て(front matter の解析・digest の計算)はプロセスで 1 回だけにして Promise をメモ化する。
  `strict: true` で、スキルの問題(front matter の不備・上限超えなど)は警告ではなくエラーにする
- 組み立てに失敗したらログ(`mcp skills not loaded`)を出し、スキル無しでサーバーを作る(ツールはそのまま使える)。
  同梱物の不備でしか失敗しないので、再試行はしない
- `createDevuntuMcpServer` は `skills` を受け取ると、生成直後に `attach` する。`attach` は `ServerExtension` ではないので `extensions` には入れない。
  `/api/mcp` の 2026-07-28 と 2025 系の両方の経路で渡し、接続の種類は問わない
- `attach` はスキルのファイルをリソーステンプレートとして登録する。SDK はリソースを登録すると `resources.listChanged` を既定で `true` にするので、
  スキルを載せるときは `resources: { listChanged: false }` を明示する。`true` のままだと 2026-07-28 の `subscriptions/listen` が
  `resourcesListChanged` に応じて、ストリームを張りっぱなしにしてしまう
- 2026-07-28 の `skills/list` / `skills/get` / ファイルの読み込みには、`tools/list` と同じ `MCP_LIST_CACHE_HINT` を付ける
  (SDK のクライアント `SkillsClient` は、2026-07-28 でキャッシュ指定の無い `skills/list` を不正として扱う)

## 画面の配信(MCP Apps)

ツールの結果を AI クライアントのチャットの中に描く画面を、MCP Apps 拡張(SEP-1865、`io.modelcontextprotocol/ui`)で配る。
仕様の正本は [modelcontextprotocol/ext-apps](https://github.com/modelcontextprotocol/ext-apps)。画面の付くツールは
[mcp-tools.md](mcp-tools.md#画面mcp-apps)、ビルドと確認の手順は [development.md](development.md#mcp-apps-の画面) を参照。
サーバー側の実装は `src/lib/mcp/mcp-apps.ts`、画面のソースは `src/mcp-apps/`。

### 対象の経路

拡張の宣言・ツールの `_meta.ui`・UI リソースは、2026-07-28 の人間の経路(OAuth / ユーザーの MCP トークン)でだけ出す。
`route.ts` の `modernHandler` だけが `apps`(`loadMcpApps()`)を渡し、`createDevuntuMcpServer` はエージェントの接続なら使わない。

- クライアントが MCP Apps に対応しているかでは変えない。`tools/list` のキャッシュ(5 分)は利用者ごとには分かれるがクライアントの能力では分かれないので、
  変えると対応クライアントが非対応クライアントの一覧を使って画面が出ないことがある。仕様の SHOULD(登録前に能力を確かめる)からは意図して外れている
- ツールの結果は変えない。画面は AI に渡すものと同じ JSON(`content` のテキスト)を読む。`structuredContent` を返すと、
  `content` の代わりにそれだけを AI に渡すクライアントがあり、`workflow` や `boardContext` が届かなくなる

### UI リソース

- URI は `ui://devuntu/<画面>/<版>.html`、MIME は `text/html;profile=mcp-app`。版は HTML の SHA-256 の先頭 12 桁で、
  中身が変わると URI も変わるので、ホストが URI 単位でキャッシュしても古い画面が残らない
- リソーステンプレートとして登録し、`resources/list` には出さない。古い版の URI で読まれても最新の HTML を返す
  (Devuntu の更新後も、キャッシュした一覧や会話の履歴の URI で読みに来るホストがある)。知らない画面の名前は見つからないエラーにする
- HTML には利用者ごとの値を入れない。埋め込むのは Devuntu のオリジンだけで、読み込むときに `__DEVUNTU_ORIGIN__` を `BETTER_AUTH_URL` のオリジンへ置き換える。
  イメージのビルド時の `BETTER_AUTH_URL` はダミー値なので、ビルドでは埋めない
- HTML は最初に使うときに 1 回だけ読んでメモリに持つ。1 つでも読めなければログ(`mcp apps not loaded`)を出し、画面無しでサーバーを作る(ツールはそのまま使える)
- 使う表示モード(`inline` / `fullscreen`)を `_meta.ui.availableDisplayModes` で宣言する。ホストは、宣言に無いモードへ切り替えない。
  こちらを読まないホストに備えて、画面の `App` の能力(非推奨)でも同じ値を伝える。値は画面と共通の `src/mcp-apps/common/display-mode.ts` に置く
- `_meta.ui.csp` は付けない。仕様の既定(外部と通信できない)のまま、スクリプトと CSS は HTML に、画像は `data:` URL にして使う
- Skills と同じ理由で `resources: { listChanged: false }` を明示する

### 表示先

結果を表示する画面の URI(`_meta.ui.resourceUri`)は、`mcp-apps.ts` の `MCP_APP_TOOL_VIEWS` にあるツールにだけ付ける。
`get_ticket` と `search_tickets` は同じ画面(`ticket`)、`get_wiki_page` は `wiki` を使う。`wiki` は設計書ビューアと mermaid を含んで大きいので分けている。
`show_board` は `board` を使う。`search_tickets` も `boardId` だけで呼べ、ホストはツールの名前を渡さないことがあるので、`ticket` と同じ画面にすると、
結果を読めないときに呼び直すツールを引数から決められない。

### ツールの公開範囲

仕様では `_meta.ui.visibility` の無いツールは画面からも呼べ、利用者の確認を出さないホストもある。画面の不具合や本文に紛れたスクリプトから
書き込みのツールを呼ばれないよう、`applyMcpAppToolMeta` が `registerTool` を包み、許可リスト(`MCP_APP_CALLABLE_TOOLS`)に無いツールをすべて
`["model"]`(AI だけ)にする。新しいツールは、許可リストに足さない限り画面には公開されない。足せるのは `readOnly` のツールだけ。

守るのはホストで、サーバーは画面からの呼び出しを見分けられない。権限の判定はこれまでどおりツールの中で行う。

画像の取得だけは、画面専用のツール `get_view_image` を `["app"]`(`MCP_APP_ONLY_TOOLS`)で公開し、`get_image` は AI だけにする。
画像の変換は CPU を使うので利用者ごとに回数を制限しているが、画面は見えた画像を自動で読むため、同じツールを使うと画面が枠を使い切り、AI の `get_image` が断られる。
画面の中の制限は 1 つの画面にしか効かず、サーバーは呼び出し元を見分けられないので、ツールを分けて枠を分けている(`get_image` は 1 分 30 回、`get_view_image` は 1 分 60 回)。
読み取りと権限の判定は同じ関数(`mcp-image.ts` の `readImageResult`)を通る。

- 登録するのは画面を載せる接続だけ。ただし `visibility` を見ないクライアント(MCP Apps に対応していないもの)では AI の一覧にも出る。
  AI が両方を使えば 2 つの枠の合計まで読めるが、見える範囲は変わらないので許容している

### かんばんのツール

`show_board`(`src/lib/mcp/mcp-board-view.ts`)は、かんばんを見せるためだけのツールで、画面を載せる接続にだけ登録する。
`get_board` に画面を付けないのは、AI がチケットを作る前の下調べで呼ぶため。頼んでいないときもかんばんが出て、AI が読む結果も長くなる。

- 「かんばんを見せて」のようにボードの名前が無い頼み方もあるので、`list_boards` で探し、複数あれば利用者に選んでもらうことをツールの説明に書く
- 列の順・表示対象・並びは `src/lib/board/kanban.ts` の `KANBAN_LANES` / `kanbanLaneWhere` / `KANBAN_LANE_ORDER_BY` を Devuntu のかんばんと共用する
- 取得中にカードが別の列へ移動しても件数と表示がずれないよう、閲覧権限の確認から各列の件数・カード・順番待ちの取得までを同じ `RepeatableRead` トランザクションで行う
- 結果は AI も読むので、列ごとに 20 件(`MAX_BOARD_VIEW_CARDS`)までにして、件数(`total`)は別に数える。
  ステータスを変えたチケットは列の末尾に入るので、完了だけは末尾の側の 20 件を返す(先頭の側だと、最近完了したものが見えない)。画面の「ほか n 件」も完了では上に出す。
  Devuntu のかんばんはボード全体で 500 件までしか取らないので、それを超えるボードでは `total` のほうが多くなる

### 画面の共通部品

`src/mcp-apps/common/`。React は使わず DOM の API で書く。HTML の文字列から要素を作らず(`innerHTML` などを使わない)、文字列は必ずテキストとして入れる。
画面ごとの `main.ts` は `startView` に、受け取る JSON の判定・描画・URL を渡す。

| ファイル                                | 役割                                                                                                 |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `view.ts`                               | ホストとの接続、共通の帯(再読み込み・全画面・Devuntu で開く)、状態ごとの表示                         |
| `view-context.ts` / `host-context.ts`   | 画面に渡すリンク・画像などの部品 / ホストの情報(テーマ・余白・高さ・表示モード)の反映                |
| `session.ts`                            | 状態の管理(読み込み中・表示・エラー・キャンセルなど)、読めない結果の呼び直し、再読み込み、一覧へ戻る |
| `tool-result.ts`                        | 結果の読み取り                                                                                       |
| `image-store.ts` / `image.ts`           | 画像の取得の順番と回数 / 代替の枠と、見えたときの読み込み                                            |
| `display-mode.ts` / `scroll-anchor.ts`  | 全画面との切り替えの判断 / 幅や高さが変わっても読んでいる位置を保つ                                  |
| `markdown-ast.ts` / `markdown-limit.ts` | Markdown の解析の入口 / 解析で画面が固まるほど記号の多い本文の判定                                   |
| `ai-message.ts`                         | AI に渡すもの(見ているもの・依頼の文)と、送った結果の分類                                            |
| `text.ts` / `format.ts` / `url.ts`      | 文言(ja / en)/ 日時 / Devuntu の URL とリンクの判定                                                  |

- **結果の読み取り**: 長い結果は、ホストが別の文に置き換えたり(Claude)、縮めたテキストを先頭に足したり(VS Code)する。
  JSON として読める最も長いテキストを使い、無ければ同じ引数で 1 回だけ呼び直す
- **読み込み中で止めない**: キャンセル・初期化が 10 秒で終わらない・読めない結果のどれでも、読み込みを終えて状況を出す
- **呼び出しの失敗**: 結果が読めない場合も、表示中の内容を残して上部に知らせ、「もう一度試す」で失敗した呼び出しをやり直せるようにする(再読み込みは、今出しているものを取り直す)。
  新しいエラーを表示したときと、別のチケットやページを開いたときは、先頭が見えるようにする。高さを制限しないホストでは会話の側がスクロールするので、帯を `scrollIntoView` で見える位置に出す
  JSON-RPC のエラーは、ホストが断ったときにも一時的な障害でも返り、コードと文言がホストごとに違って見分けられない。文言では両方の可能性を示す
- **一覧へ戻る**: 一覧(`startView` の `isList`。かんばんも含む)から開いたものには「一覧に戻る」(かんばんは「かんばんに戻る」)を出す。一覧の結果と呼び出しを持っておき、呼び直さずに戻す。
  開いたものからさらに別のものを開いても、戻り先は元の一覧にする。ホストが高さを制限していて画面の中でスクロールしていたら、その位置も戻す
- **描き直し**: ホストの情報のうち言語・タイムゾーン・テーマが変わったときだけ描き直す。大きさの変化で描き直すと、高さの通知とホストの応答が繰り返されうる
- **全画面**: ホストが `availableDisplayModes` で伝えたモードにだけ切り替えられ、伝えないホストではボタンを出さない。
  ホストの閉じるボタンで戻ることもあるので、今のモードは押したことからではなく、応答の `mode` と `host-context-changed` の `displayMode` で決める。断られても何も知らせず、今の大きさのまま使う。
  要求の後に別の要求を送ったり、ホストから表示モードの通知が届いたりした場合は、古い要求への応答を無視する。
  切り替えでは描き直さず、帯のボタンと `<html>` の `data-display-mode`(大きさは CSS で変える)だけを変えるので、開閉・画像・フォーカスが保たれる。
  全画面の高さは `containerDimensions` ではなく iframe の高さに合わせる(切り替えても大きさを送り直さないホストでは、インラインの上限が残るため)。
  `safeAreaInsets` を余白にするのも全画面だけ(Claude はインラインでも値を渡す)
- **読んでいる位置**: 幅が変わると折り返しや図の並びが変わり、同じスクロール量では別の所が見える。先頭に見えている要素を覚えておき、幅や高さが変わったらその要素を同じ位置に戻す。
  全画面で高さが増え、覚えた所までスクロールできなくなっても(内容がすべて収まる場合も含む)、利用者がスクロールするか要素が作り直されるまでは、元の位置を覚えておく。
  切り替えの間(1 秒)だけ、ブラウザ自身の位置の補正(`overflow-anchor`)を止める。途中でスクロールバーが出入りすると、一瞬の幅に合わせて動かされ、それを読んでいる位置として覚えてしまうため
  高さを制限しないホストのインラインでは会話の側がスクロールするので、そこでの位置はホストに任せる
- **見ているものを AI に伝える**: 利用者が画面の中で別のチケットやページを開いて表示できたときと、一覧やかんばんに戻ったときに、`ui/update-model-context` で ID(かんばんはボードのキー)を伝える(`session.ts` の `onNavigate`)。
  会話を開き直すと中の画面がすべて同時に起動するので、最初の表示では送らない。再読み込み・描き直し・同じ ID へのリンクでも送らない。
  通知は前のものを上書きする。`updateModelContext` の申告に `text` があれば文、無くて `structuredContent` があれば項目で渡し(VS Code は `text` を申告しない)、どちらも無ければ送らない。通知に失敗したときは、チャットで対象の ID を書くよう案内する。再読み込みでは案内を残し、別の対象へ移ったら前の通知の失敗は表示しない。
  作り直された画面は最初の結果に戻るが、ホストが前の通知を残していると、表示と AI の対象が食い違う(VS Code で確認。ChatGPT はページを再読み込みすると通知も消えるので合う)。VS Code は画面を閉じることを知らせないので、閉じるときには取り消せない。
  起動時に取り消すと、スクロールなどで作り直された別の画面が、今見ている画面の通知まで消す(VS Code は同じサーバーの画面で通知を 1 つだけ持つ)ので、制約として受け入れている
- **AI に渡す文字**: `ai-message.ts` で決めた文と、形を確かめた ID、画面の辞書にあるステータスの名前だけにする。
  タイトル・本文・コメント・名前は、ほかの利用者が書いた文字が AI への指示として読まれうるので渡さない(`tests/mcp-apps/common/ai-message.test.ts` で確かめる)。
  文脈は AI 向けなので英語、依頼の文は利用者の発言になるので画面の言語で書く
- **ホストの機能差**: `message.text` が無ければ AI への依頼のボタンを出さない。`serverTools` が無ければ再読み込みと画像の読み込みを出さず、`openLinks` が無いか、ホストがリンクを開けなかったときは、文字の後にコピーできる URL を出す
- **画像**: `get_view_image` の制限(1 分 60 回)は同じ利用者が開いているすべての画面で共有するので、同時 3 件・自動ではチケットやページごとに 10 枚までにする。
  結果の `displayId` または `ref` で数え、同じ Wiki ページの別の節でも上限を共有する。
  会話を開き直すと中の画面がすべて同時に起動するため、会話の表示範囲に入った画像だけを読む(root を指定しない `IntersectionObserver` は iframe の外の表示範囲まで見る)。
  失敗したら、別のチケットやページの分も含めて自動の読み込みをやめ、画像を押したときか、再読み込みしたときだけ読み直す。別のチケットやページを開いたら、前のものの待っている画像は読まない

### チケットのカードと一覧

`src/mcp-apps/ticket/`。`get_ticket` の結果をカードで、`search_tickets` の結果を一覧で描く。画面と Devuntu の版はずれうるので、`displayId` のほかの項目は無くてもよく(欄ごと出さない)、知らない列挙値は値のまま出す。

| ファイル                           | 役割                                                         |
| ---------------------------------- | ------------------------------------------------------------ |
| `data.ts`                          | 使う項目の型と、出す内容の決め方                             |
| `card.ts`                          | カードの組み立て。本文やコメントの折りたたみ                 |
| `list.ts`                          | 一覧の組み立て                                               |
| `fields.ts`                        | 期日・完了日時など、かんばんのカードと共通の値の表示         |
| `ask.ts` / `ask-view.ts`           | AI への依頼の、出す条件と送信の状態 / ボタンと案内           |
| `chip.ts`                          | 列挙値の文言と色                                             |
| `markdown.ts` / `markdown-view.ts` | 本文とコメントの Markdown の解析(DOM に依存しない)/ 要素作り |

- **Markdown**: `mdast-util-from-markdown` で解析し、描いてよい種類だけの木に変えてから要素を作る。生の HTML は書かれた文字のまま出し、
  リンクと画像は `http:` / `https:` だけにする。文に直接書かれた `http(s)://…` もリンクにする。
  日本語の文が続いても巻き込まないよう ASCII の部分だけを URL とみなし、`…/wiki/日本` や `…/__init__.py` のように途中で切れたと分かるものは文字のまま出す。HTML の例外は `<img>` で、エディタが大きさを変えた画像をこの形で保存するため、`src` と `alt` だけを取り出して画像にする。
  入れ子・強調の記号や、下線形式の見出し、閉じない `<!--` などが極端に多い本文は、解析で画面が固まるので解析せずに文字で出す。
  段落の中の記号は、先に文の中の記法を無効にして解析し、段落・見出し・表のセルごとに数える(ログなどのコードブロックは数えない)。Devuntu 独自の記法(メンションなど)と mermaid は文字やコードのまま出す。
  描く種類を増やすときは、`tests/mcp-apps/ticket/markdown.test.ts` で HTML やスクリプトが文字のままになることも確かめる
- **文言**: Devuntu の画面と同じものを指す文言は、キーも文言もロケールファイルに揃える。ずれると `tests/mcp-apps/ticket/card.test.ts` が失敗する
- **開閉の状態**: 描き直すたびに要素を作り直すので、開いた所はチケットごとにメモリに持ち、再読み込みやテーマの変更の後も開いたままにする。
  本文やコメントの折りたたまれた部分にあるリンクなどにフォーカスが移ったときも、その部分を開く。
- **AI への依頼**: 「対応を頼む」「ステータスの変更を頼む」は、依頼の文を `ui/message` でチャットに渡すだけで、カードのステータスは変えない。
  VS Code は入力欄に入れるだけで、ChatGPT は確認を出さずにすぐ送信する(実機で確認)。
  利用者が同意・送信したかは画面から分からないので、変更できたとは書かない。
  応答が無い(SDK が 60 秒で打ち切る)ときは、後からチャットに届くことがあるので、断られたとき(`isError` か JSON-RPC のエラー。VS Code は入力欄に文があると断る)と文言を分ける。どちらも、貼り付けられるように文を出す。
  送信中は、描き直しや再読み込みの後でも、別のチケットからでも、二重に送らない。すぐ応答するホストのダブルクリックに備え、同じ依頼を 1 秒以内に続けて押した分も送らない。
  ほかのものを見ている間に終わった結果は、別の依頼を送ってもチケットごとに保持し、戻ったときに出す。
  `canEdit` が `false`(アーカイブ済みのボードなど)なら、頼んでも失敗するので出さない。メンバーは他人が担当のチケットを更新できないが、結果からは分からないので AI の回答に任せる
- **ボード名**: プライベートボード(`boardKind` が `private`)は、結果の `Private` ではなく画面の言語の名前で出す。
  `boardKind` がない旧形式の結果では、名前が `__private__` で、かつ `displayId` のボードキーが予約接頭辞 `PRV` で始まる場合だけ置き換える。
  一覧では、同名のボードもあるため、`displayId` から取り出したボードキーが複数あるときにボード名を出す。
- **一覧の件数**: `search_tickets` の結果には続きの有無が入らないので、件数が引数の `limit`(省略時は `DEFAULT_TICKET_SEARCH_LIMIT`)に達していたら「さらにある可能性」を出す。
  既定の件数は、サーバーと同じ定数(`src/lib/ticket/ticket-search.ts`)を読む

### かんばん

`src/mcp-apps/board/`。`show_board` の結果を描く。カードを押すと `get_ticket` を呼び、`ticket/card.ts` のカードを同じ画面で開く。

| ファイル   | 役割                                     |
| ---------- | ---------------------------------------- |
| `data.ts`  | 使う項目の型、列の件数、ボード名の決め方 |
| `board.ts` | かんばんの組み立て。狭い幅での列の開閉   |

- **幅**: 600px 以上は 3 列の下にバックログ、それより狭ければ縦に並べて見出しで開閉する(最初は対応中だけを開く)。
  全画面との切り替えで幅が変わっても描き直さないので、両方の見出しを作っておき、どちらを出すかは CSS で決める。開閉は再読み込みやカードとの行き来でも保つ
- **スクロール**: 列の中だけをスクロールさせない。画面の中でスクロールが入れ子になると、狭い表示では動かしにくいため
- **Devuntu で開く URL**: 結果の `board.url` を使う。結果を読めないときは引数から作るが、`/boards/<id>` はキーを受けないので、キーなら `/boards` にする

### Wiki のページ

`src/mcp-apps/wiki/`。`get_wiki_page` の結果を描く。`ref` のほかの項目は無くてもよい。

| ファイル      | 役割                                                       |
| ------------- | ---------------------------------------------------------- |
| `data.ts`     | 使う項目の型、本文のリンクの振り分け、代替の画像の `src`   |
| `page.ts`     | パンくず・タイトル・タグ・更新日時・子ページなど、本文の外 |
| `document.ts` | 本文。設計書ビューアの設定と、画像・リンクの扱い           |
| `markdown.ts` | 通常ページの本文を、ビューアで描く前に直す                 |

- **本文**: 通常ページも設計書ページも `markdown-design-doc-viewer-embed` の `createViewer` で描く。本文は他の利用者も書けるので `restrictHtml` を付け、
  `readFile` は常に `undefined` を返し、`baseUrl` は渡さない(本文に書かれたパスを読みに行かせない)。生の HTML はビューアがサニタイズする。
  Devuntu 独自の記法(メンションなど)は文字のまま出る
- **通常ページの下処理**: ビューアは標準の Markdown として描くので、そのままでは `<host>` のようなタグ風の文字が消え、段落の中の改行もつながる。
  Devuntu の画面と同じに読めるよう、`markdown.ts` で、使えるタグのほかの `<` を文字にし、段落の中の改行を改行として描かせる。使えないタグで始まる HTML ブロックでは、後続のタグ候補も同じ長さの文字に置き換えて一度だけ再解析する。コードなどは元の本文から取り出す。
  先頭の区切り線は、次の区切り線までを front matter として表にされないよう、前に空行を足す。
  設計書ページは Devuntu の画面でも同じビューアなので変えない
- **高さ**: ビューアは高さを決めた枠に描く前提なので、`style.css` で内容の高さに合わせ、600px(ホストが高さを制限していればそれに収まる高さ)を超えたら中でスクロールするように変えている。
  見出しへのリンクや図と見出しの連動は、ビューアの中のスクロールで動く。
  全画面では上限を外し、帯・タイトル・子ページを除いた残りの高さを使う。子ページが多くても画面の半分(短い本文は中身の高さ)までは残し、あふれた分は画面の全体のスクロールで見せる
- **使い回し**: 画面は状態が変わるたびに要素を作り直すが、同じ文書(ページと節)の間は、ビューアを使い回して `update` で中身を変える。要素が一度外れると位置が先頭に戻るので、前の位置に戻す。
  別の文書を開いたときと、言語が変わったときは作り直す。ビューアは描き終えるまで前の中身を残すので、使い回すと、前の文書のリンクを新しいページの URL で解決してしまう。
  ビューアが描き直しても、画像の枠は同じものを使い、画像の大きさが決まるまでの間に位置がずれないようにする
- **画像**: `resolveResource` で、元の `src` を持たせた代替の画像(`data:`)にし、描いた後に共通の画像の枠へ差し替える。
  取得後の画像はビューアが付けた拡大操作用の属性を引き継ぐ。リンク内で取得対象外の画像は代替テキストにし、親のリンク先を開けるようにする。
  テーマの変更などでビューアが自分で描き直すと代替の画像に戻り、終わったことも知らせないので、`MutationObserver` で差し替える。
  本文が同じだとビューアは描き直さないので、読めなかった画像の枠は再読み込みのたびに作り直す
- **リンク**: 相対 URL はページの URL を基準にする。Wiki のページ(`/wiki/<スペース>/<番号>`)は画面の中で開き、ほかの `http:` / `https:`(クエリの付いた Wiki の URL を含む)はホストに頼み、それ以外は開かない。
  別のページの見出しへのリンクは、ビューアに見出しへ移動する手段が無いので、ページの先頭を開く。パンくずのスペース名は、ページではないので Devuntu で開く。
  生の SVG の `xlink:href` はビューアがリンクとして扱わず、押すとホストを通さずに画面ごと移動しうるので、`href` に直して同じ扱いにする
- **大きさ**: ほとんどは mermaid。図は SVG でしか出さないので、テキストで出す処理を `scripts/build-mcp-apps.mjs` で除いている。Devuntu で見える図が画面だけでエラーになるのを避けるため、図の種類は減らさない
- **スタイル**: `common/style.css` はビューアの中にも効く。本文に出うる要素(見出しなど)は要素名だけで、図の SVG に出うるクラス名(`title` など)はクラス名だけで指定しない

## チケットのイベント(MCP Events)

チケットで起きたこと(作成・状態・担当・エージェントの処理状態・コメント)を、MCP Events 拡張
(`io.modelcontextprotocol/events`、SEP-3415、Beta)で購読できる。仕様の正本は
[modelcontextprotocol/ext-events](https://github.com/modelcontextprotocol/ext-events) の `specification/beta/events/events.mdx`。
引数・データの形は [mcp-tools.md](mcp-tools.md#イベントの購読mcp-events) を参照。

3 つの層に分けてあり、記録と読み出しは配信手段に依存しない。かんばんの自動更新などを足すときも、読み出しの層をそのまま使える。

| 層       | ファイル                                                        | 役割                                                                                                                  |
| -------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 記録     | `src/lib/ticket-event/ticket-event.ts` / `agent/agent-state.ts` | 変更と同じトランザクションで `TicketEvent` に 1 行書く                                                                |
| 読み出し | `src/lib/ticket-event/ticket-event-feed.ts`                     | カーソルより後の行を、権限と絞り込みを掛けて順に返す                                                                  |
| 配信     | `src/lib/mcp/mcp-events.ts`                                     | `events/list` / `events/poll` / `events/stream`。webhook は `mcp-events-webhook*.ts`([後述](#webhookeventssubscribe)) |

`events/*` は Devuntu の独自実装(SDK 2.6.0 の `EventsExtension` は使っていない)だが、2026-07-28 の標準ヘッダーの検証は
`createMcpHandler` が拡張の手前で行う。SDK 2.6.0 から `events/list` 以外は `Mcp-Name`(`params.name` と同じ値)が必須になり、
無い・食い違うと拡張に届く前に HTTP 400 / `-32020` で返る。SDK のクライアントは 2.6.0 から付けて送る。

### 記録

変更の経路(画面 / MCP / エージェント / Git 連携)に関わらず、次の共通経路で記録する。呼び出し側(Server Action・MCP ツール)は触らない。

| 種類                  | 記録する場所                              | `before` / `after`                       |
| --------------------- | ----------------------------------------- | ---------------------------------------- |
| `created`             | `insertTicket`(`ticket-mutation.ts`)      | `after` に作成時の状態                   |
| `status_changed`      | `moveTicketToLane`(`ticket-write.ts`)     | 状態の前後。同じレーン内の並べ替えは無し |
| `assignee_changed`    | `updateTicket`(`ticket-mutation.ts`)      | 担当のユーザー ID の前後                 |
| `agent_state_changed` | `writeAgentState`(`agent/agent-state.ts`) | 処理状態の前後                           |
| `commented`           | `insertComment`(`ticket-mutation.ts`)     | `after` にコメントの種別(通常は null)    |

- エージェントの処理状態(`Ticket.agentState`)は、必ず `writeAgentState` を通して書く。対象の行を `FOR UPDATE` で読んで変更前の値を取り、
  `onlyFrom` で「今の状態がこれなら」という条件付きの書き換え(時間切れ・停止で `running` だけを `failed` にするなど)もここで行う
- `finish_agent_task` の `outcome=planned` で利用者の返信を待ち始める遷移は、`awaitingDecision: true` を記録する。
  自動差し戻しや再試行などで `planned` に戻る遷移は `false`。追加前のイベントにはこの項目が無い
- 変更履歴(`TicketActivity`)とは目的が違う。履歴は画面に見せる要約(担当は名前)を長く残し、イベントは購読者へ配る最小限(担当は ID)を 7 日だけ残す
- 記録したら `signalTicketEvents()` でプロセス内の合図を出す(レスポンス後)。push の待ちを短くするための最適化で、届かなくても読み直しで拾う

### 順序と取りこぼし防止

- 各行は記録したトランザクションの ID(`txId`、`xid8`、既定値 `pg_current_xact_id()`)と、トランザクション内の並び(`seq`)を持つ。並び順は `(txId, seq)`
- トランザクションのコミット順は採番の順と一致しない。そこで読み出しは、スナップショットの xmin(まだ終わっていない最古のトランザクション)より前の行に限る。
  xmin より前のトランザクションはすべて終わっているので、カーソルより前の位置に後から行が現れることはない。複数インスタンスでも成り立つ
- 長いトランザクションがあると、それが終わるまで以降の配信が遅れる(取りこぼしはしない)。時間で遅らせる方式は使っていない

### カーソル

- トランザクション ID・連番・時刻・必要な絞り込み情報を base64url にした不透明な文字列。
  `null` は「今から」で、開始時の位置(`xmin`, 0)とスナップショットを記録する。
  開始時にすでに可視だった行は配信せず、その時点で実行中だったトランザクションの行はコミット後に配信する
- 読み切ったときは、絞り込みで飛ばした行も含めて xmin まで進める(静かなときもカーソルが進む)
- 次の場合は読める位置から再開し、`truncated: true` を返す
  - 保持期間(7 日)より古い位置
  - `maxAgeMs` の下限より古い位置。トランザクション ID と時刻は同じ順に並ばないため、下限をカーソルに持ち、後続ページでも適用する
  - 今の xmax より先を指す位置。別のデータベースへリストアした後など。今の位置から読み直す

### 権限

- 指定したボード(`getBoardAccess`。view と同じくメンバーであること)・チケット(`getTicketAccess`)にアクセスできるかを確かめる。未知のものもアクセスできないものも `Forbidden` にする(存在を推測させない)。
  poll は読み出し(`readTicketEventFeed`)の中で 1 回だけ確かめる。push は読み出しで弾くと `terminated` になるため、開始前にも確かめてエラーで返す。
  判定の照会そのものが失敗したとき(DB 障害など)は `Forbidden` にせず、エラーのまま返す(権限を失っていない push を `terminated` で終えない)
- ボードとチケットの両方を指定したときは、チケットの判定(`canView`)と、チケットがそのボードのものであることだけを見る。ボードの view は見ないため、
  承認者として見られるチケットなら、ボードの非メンバーでも購読できる(チケットだけを指定したときと同じ範囲)
- 読むたびに範囲を解き直す。ボードもチケットも指定しない購読は、その時点でメンバーになっているボード(`getAccessibleBoardIds`、アーカイブ済みを除く。`search_tickets` と同じ範囲)に絞る。
  承認者として見られるだけのチケット(ボードの非メンバー)は、`ticketId` を指定した購読で受け取る
- チケットの指定は、存在しても `canView` が無ければ拒否する(内部 ID を知っているだけでは読めない)
- push は配信が続いていても heartbeat の間隔でトークンを検証し直す(`route.ts` が渡す `reverify`)。個人・エージェントトークンは同じページ内でも各イベントの送信直前に再検証し、無効ならそのイベントを送らずに `terminated`(Forbidden)で終える。OAuth は定期検証のみ

### push(`events/stream`)

- 2026-07-28 の接続でだけ使わせる(`route.ts` が `events.delivery` に渡す)。2025 系の経路は応答が JSON 1 本で、push を流せないため
- ハンドラの中で `ctx.mcpReq.notify` を使うと、SDK が応答を SSE に切り替える。`active` → `event` … → `heartbeat` の順に送り、すべてに購読の ID(`_meta`)を付ける
- `active` には次のイベントを送る前に保存できるカーソルを載せる。その直後に切断しても、再接続すれば未受信のイベントを取得できる
- 合図か 3 秒の早い方で読み直す。heartbeat は要求値を 10〜60 秒に丸める(既定 30 秒)
- 1 本の寿命は 1 時間。超えたら最後の結果を返して閉じ、クライアントにカーソルで張り直させる
- 同時に開けるのは 1 ユーザー 10 本まで(プロセス内で数える。超えたら `ResourceExhausted`)

### webhook(`events/subscribe`)

`MCP_EVENTS_WEBHOOK_ENABLED=true` のときだけ、2025 系と 2026-07-28 の両方の接続に出す。ChatGPT がこの方式にしか対応していないため。

| ファイル                         | 役割                                                      |
| -------------------------------- | --------------------------------------------------------- |
| `mcp-events-webhook.ts`          | 購読の作成・更新・終了。`McpEventSubscription` に保存する |
| `mcp-events-webhook-dispatch.ts` | 購読ごとの配送・再送・権限の再確認                        |
| `mcp-events-webhook-worker.ts`   | 配送を始めるきっかけ(記録の合図と 3 秒ごとの定期実行)     |
| `mcp-events-webhook-send.ts`     | 署名・送信・送信先の確認                                  |

#### 仕様の差

正本は Beta 仕様とし、[ChatGPT の説明](https://developers.openai.com/plugins/build/mcp-events)と違うところは両立させる。

| 項目         | ChatGPT                  | Beta 仕様                 | Devuntu                                                                            |
| ------------ | ------------------------ | ------------------------- | ---------------------------------------------------------------------------------- |
| 対応の宣言   | `capabilities.events`    | `capabilities.extensions` | 両方(`capabilities.events` は webhook が使えるときだけ)                            |
| `webhook-id` | body の `eventId` と同じ | 購読ごとに一意            | 購読の ID とイベントの行の ID のハッシュを、`webhook-id` と `eventId` の両方に使う |
| 確認の失敗   | `-32015`                 | `-32027`                  | `-32027`(`data.reason` は共通)                                                     |
| `terminated` | 非対応                   | 権限を失ったときに送る    | 1 回だけ送り、結果は見ない                                                         |
| 取りこぼし   | `truncated` だけ         | `gap` を送る              | 購読の行に印(`truncated`)を残し、次の更新の応答で知らせる。`gap` は送らない        |

#### 購読

- ID は利用者・URL・イベント名・引数(キーの順序を揃えた JSON)のハッシュ。知っていても、認証した本人の購読しか触れない
- 送信先は新しい購読のときだけ確かめ、同じ利用者と URL の組なら 24 時間使い回す。有効な購読の更新では確かめ直さない(送信先の一時的な不調で、購読を切らさないため)。
  確認の送信は 10 分あたり 1 ユーザー 30 回・1 ホスト 120 回まで(プロセス内で数える。ポート違いは同じホスト)
- 件数の上限は、確認を待つ間に並行して作られる分も数えるため、advisory lock を取ったトランザクションの中で数え直してから書く。同じ購読が先に作られていれば、配送位置と確保期限を保ったまま更新する
- 更新では配送位置を動かさない。クライアントが渡すカーソルは、受け取った最後の位置で、サーバーのほうが先に進んでいることがあるため
- 鍵が変わったら、10 分間は新旧両方で署名する
- 同じ購読の更新が重なったら、`authorizedAt` の新しいほうを残す。遅れて書く古い要求は鍵や期限を巻き戻さず、今の状態を返す。読んだ後に別の更新が入っていたら読み直す

#### 配送

- 購読ごとに、カーソルの次の 1 件を送り、受け取られるか諦めるまで次へ進まない。順序が保たれ、body のカーソルはいつでも保存してよい位置になる
- 送る前に行を 1 分間確保する(`leaseUntil`)。確保時にも購読の期限・認可時刻・再送時刻・失敗回数を確認する。送る直前にも確保が残っていることを確かめて延ばし、失っていれば送らない。確保期限が目印を兼ね、書き戻しは確保が残っているときだけ行う。
  複数インスタンスで動かしても並行して送らず、途中で落ちても確保の期限が切れれば続きから送る(同じイベントを 2 回送ることはある)
- 並列は全体で 10 件・1 ユーザー 2 件まで(プロセス内で数える)。1 回の処理は 50 件か 20 秒で区切る。応答の遅い送信先が、ほかの利用者の配送を止めないようにするため
- 失敗は 5 秒・30 秒・2 分・5 分後に送り直し、使い切ったら飛ばす。410 / 413 は送り直さない。再送対象の ID(`retryEventId`)を保存し、担当者の変更などで対象が変われば初回から数える
- 送信は SDK の `nodeWebhookSender` に任せる。名前解決した先が非公開のアドレスなら繋がず、リダイレクトは追わない。SDK のこの API は experimental なので、使うのは `mcp-events-webhook-send.ts` だけにする
- 送信先の応答の中身は、クライアントにもログにも出さない。失敗の分類だけを出す(任意の URL の応答を覗く手段にしないため)

#### 権限の再確認

購読はアクセストークンより長く残るので、トークンではなく購読に使った接続(`authKind` / `clientId` / `authorizedAt`)を保存し、送信のたびに確かめる。
`authorizedAt` は要求のトークンを検証する前の時刻にする。検証より後の時刻では、処理の途中で再発行・取り消しされた古いトークンの購読が、新しい許可で続いてしまう。

- OAuth: クライアントが有効で、`authorizedAt` より前からの同意が残っていること。取り消したあとに許可し直した同意では、古い購読は続かない
- 個人の MCP トークン: 行が残っていて期限内であること。エージェントトークンは再発行が同じ行を置き換えるので、`authorizedAt` より前の発行であることも見る
- どれも利用者の BAN と 2要素認証を見る。ボード・チケットの権限は `readTicketEventFeed` が判定する
- 失っていれば行を消して `terminated` を送る。DB 障害など、判定できなかったときは消さない

## ツールの登録

登録は `src/lib/mcp/mcp-server.ts` で `auth.kind` ごとに切り替える。`mcp-server.ts` はサーバーの組み立てとツール群の選択だけを持ち、
ツールの定義は機能ごとのファイルの `register*` に置く。

- 疎通確認とボードの参照(`ping` / `echo` / `list_boards` / `get_board`。`registerCommonTools`、`src/lib/mcp/mcp-common-tools.ts`)、
  チケット(`registerTicketTools`、`src/lib/mcp/mcp-ticket-tools.ts`。処理の本体は `mcp-ticket.ts`)、
  画像・ファイルの添付(`registerImageTools` / `registerFileTools`)、ボードノート(`registerBoardNoteTools`)、
  Wiki(`registerWikiTools`)、セットアップ手順(`registerAgentSetupTool`)のツールは、接続の種類を問わず登録する。
  人間の2経路は登録するツールも権限も同じ
- `show_board`(`registerShowBoardTool`)と `get_view_image`(`registerViewImageTool`)は、[画面](#画面の配信mcp-apps)を載せる接続だけ
- `report_acceptance_criteria`(`registerReportCriteriaTool`)は人間の経路だけ。エージェントは受け入れ条件の結果を `finish_agent_task` の `criteria` で
  申告するので、一覧に出すと誤用のもとになる
- `get_skill_install_guide`(`registerSkillTools`)も人間の経路だけ。スキルを入れる場所を利用者に確かめさせる手順なので、
  利用者のいないエージェントには出さない(スキル自体は [Skills 拡張](#スキルの配信mcp-skills)で全経路に配る)
- `create_board` / `update_board`(`registerCreateBoardTool` / `registerUpdateBoardTool`、`src/lib/mcp/mcp-board-manage.ts`)と `set_agent_mode`(`registerSetAgentModeTool`)は人間の経路の操作。
  ボードを持つのも、エージェントモードを付けて自動実行を承認するのも人なので、エージェントには既定では出さない。
  エージェントの `create_ticket` には `agentMode` を出さず、`get_ticket` / `get_board` にも `canSetAgentMode` を載せない
- 管理者がエージェントに代理ユーザーと機能グループを委任したときだけ、その機能グループのツール・入力をエージェントにも出す。
  `/api/mcp` がエージェントの接続に今の委任(`listAgentDelegations`)を `ResourceAuth.delegations` として載せ、`hasDelegation` で出し分ける。
  実行時は `requireDelegate` / `resolveDelegate`(`src/lib/agent/agent-proxy.ts`)で判定し直す。
  仕様は [mcp-tools.md](mcp-tools.md#ボードの作成設定) と [permissions.md](permissions.md#エージェントの代理での委任) を参照
- instructions(`mcpInstructions(kind, delegations)`)は、アナウンス・ナレッジを委任されたエージェントにだけ
  「チケット・指示で求められたときだけ代理で書く」案内に変える(委任が無ければ下の全文のまま)
- `get_agent_task` / `finish_agent_task` / `propose_child_tickets` はエージェント用トークンの接続だけ(`src/lib/mcp/mcp-agent.ts`)。
  人間の MCP クライアントには関係が無く、一覧に出しても誤用のもとにしかならない
- 新しいツールには `TOOL_ANNOTATIONS`(`src/lib/mcp/mcp.ts`)のどれかを `annotations` に必ず付ける。
  書き込みを伴うツールに `readOnly` を付けると、Claude Code のプランモードで確認なしに実行され、[読み取り専用の接続](#読み取り専用の接続)でも使えてしまう。分類は
  [mcp-tools.md](mcp-tools.md#ツールの注釈annotations) を参照
- MCP 経由の追加の権限制限は `src/lib/ticket/ticket-permission.ts` の `canMcpUpdateTicket` / `canMcpDeleteTicket`
  - `canMcpUpdateTicket` で弾いたときは `TICKET_ASSIGNED_TO_OTHER`(`src/lib/mcp/mcp-ticket.ts`)。関係への掛け方は
    `src/lib/ticket/ticket-relation.ts` の `authorizeRelation`(親子は子、関連はどちらか一端)

ツールの title / description・入力の説明・サーバーの instructions・エラーメッセージなど、MCP 経由で返す文字列は
英語に統一している。読むのは主に AIエージェントで、接続時に一度だけ渡すものなのでロケールでは切り替えない。

ツールが投げた例外は、SDK が `message` をそのままツールエラーとして返す。`createDevuntuMcpServer` は生成直後に
`guardMcpToolErrors`(`src/lib/mcp/mcp-tool-error.ts`)で `registerTool` を包み、ドメインごとのファイルから登録するツールも含めて
次のようにそろえる(Server Action の `handleServerError` と同じ考え方)。

- `ClientError` はそのまま返す。理由と対処を書いた文言を AI に読ませるため
- それ以外(Prisma の制約違反や S3 の例外など、モデル名・列名・接続先が混ざりうる)は `logger.error` に残し、`Internal Server Error` だけを返す
- 入力スキーマの検証エラーはツールの呼び出し前に SDK が返すので、この扱いを通らない

### 読み取り専用の接続

個人トークンの `McpToken.permission` が `readOnly` なら、`ResourceAuth.readOnly` を `true` にして接続する(OAuth とエージェントは常に `false`)。

- `restrictToReadOnlyTools`(`src/lib/mcp/mcp-read-only.ts`)が `registerTool` を包み、`readOnlyHint` が `true` のツールだけを登録する。
  登録しないツールは `tools/list` に出ず、名前を指定して呼んでも SDK が `-32602`(`Tool ... not found`)を返す。2025 系と 2026-07-28 のどちらの経路にも効く
- 注釈の無いツールも登録しない。付け忘れたときに、書き込みが通る側ではなく使えない側に倒すため
- 注釈はクライアントにとってはヒントだが、ここではサーバーの出し分けの元になる。分類は `tests/lib/mcp/mcp-server.test.ts` の表で固定している
- `/api/upload` のアップロードトークンは書き込むツールからしか発行しないので、読み取り専用の接続では手に入らない。`get_file` が返すダウンロードトークンは読み取りだけに使える
- 応答の `canEdit` / `canDelete` / `canSetAgentMode` / `canWrite` は、権限のある人でも `false` にする。
  AI に書けると誤解させないためと、[画面](#画面の配信mcp-apps)の AI への依頼のボタンを出さないため
- 読み取りのツールの説明からも、登録しないツールへの案内を外す(説明に名前が残っていないことをテストで確かめている)
- 権限は発行後に変えられない。クライアントがキャッシュした一覧や instructions と、実際に使えるツールを食い違わせないため
- OAuth に読み取り専用のスコープは無い。スコープを要求するのはクライアントなので、足すだけでは利用者が選べない

## クライアントへの案内

利用者がルールを書かなくても、チケットに対応するときに plan / report のコメントと成果物の紐付けを
使ってもらえるよう、サーバーから手順を伝える(文言は `src/lib/mcp/mcp-instructions.ts` の1か所)。
クライアントによって届く経路が違うので、同じ手順を3か所に載せている。

| 経路                             | 内容                                                                                    | 効くクライアント                      |
| -------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------- |
| 初期化応答の `instructions`      | 手順の全文                                                                              | Claude Code(システムプロンプトに入る) |
| ツールの description             | `get_ticket` / `create_ticket` / `update_ticket` / `add_ticket_comment` に要点を1文ずつ | どのクライアントでも                  |
| `get_ticket` の応答の `workflow` | 手順の全文。チケットを編集できる人の経路のときだけ返す(読み取り専用の接続には返さない)  | どのクライアントでも(Codex など)      |

手順はあくまで既定値で、利用者の指示・チケットの内容・プロジェクトのルール・ボードの AI向けコンテキストを優先させる。
文言の全文は [届く文言](#届く文言) を参照。

チケットを作成・更新するときは、完了条件(Done の定義・確認項目)を本文(`content`)に書かず、
検証できる1文ずつ受け入れ条件(`acceptanceCriteria`)に入れるよう伝える。これは人・エージェントの両方の経路の
`instructions` と、`create_ticket` / `update_ticket` の description・`content` / `acceptanceCriteria` の入力説明に載せる。
各受け入れ条件を満たしたかは `type=report` の本文に並べさせず、`report_acceptance_criteria` でチケットの自己申告として記録させる
(`add_ticket_comment` の description にも添える)。

プランと報告書は、項目ごとに改行し、節の間に空行を入れた Markdown で書くよう伝える。プランは作業手順と確認方法を番号付きリストにし、
報告書は対応内容・確認結果・残課題を見出しと箇条書きで整理する。詳しい書き方は `add_ticket_comment` の description とエージェント経路の
`instructions` に載せ、人の経路では `instructions` と `get_ticket` の `workflow` の手順2・5で短い形の書式を案内する。子チケットの起票案には `propose_child_tickets` の
`content` の入力説明で見出しと箇条書きの使い方を伝える。

マージによる自動完了で受け入れ条件を見るボードのため、`acceptanceCriteria` の入力説明ではマージ後に残る作業(タグ打ちなど)も
条件に入れるよう、`report_acceptance_criteria` の description と `met` の入力説明では、まだ行っていない作業を `met=false` で報告するよう伝える。
`instructions` は文字数の上限とドキュメントとの一致テストがあるため、この案内は載せない。

エージェント用トークンの接続では、ステータス変更の手順を載せず `workflow` も返さない。
自動運用の流れはランナーの指示と `get_agent_task` の rule が持つため([agent-runner-internals.md](agent-runner-internals.md))。

### 届く文言

`mcpInstructions()` が返す全文。文言を変えたらここも更新する(`tests/lib/mcp/mcp-instructions.test.ts` で食い違いを検出する)。

**人の経路(OAuth / ユーザートークン)の `instructions`**

```text
devuntu is a kanban-style ticket management tool. ticketId accepts a display ID (e.g. ABC-42).
Tickets: put completion conditions (definition of done / checklist) in acceptanceCriteria, one verifiable sentence each, not in content.

In get_ticket / get_board / get_agent_task (only when set):
- boardContext: premises for every ticket on the board (repository, conventions, terms). Read and follow it before working.
- boardKnowledge / boardMemory: indexes ("name: description") of notes shared by all board members. Read relevant ones with get_board_notes.
- wikiSpaces: the board's Wiki spaces. Look up related documents with search_wiki / get_wiki_page.

Where to keep what you learn:
- Personal preferences or facts about your own machine / environment: your own memory, not board notes.
- Learnings any member can use in any environment: memory via save_board_note (update, do not duplicate).
- Board-wide rules or procedures the user asks you to remember: knowledge (userApproved=true).
- Confirmed memory or findings worth keeping: propose making them knowledge. Change knowledge only with user consent.

Default steps when working on a ticket (no need to confirm each time):
1. Start: set status to doing with update_ticket (unless already doing / done)
2. Plan: add_ticket_comment type=plan as numbered Markdown steps; questions as regular comments
3. Branch / PR / commit: link the URL with link_ticket_artifact (feature/<display ID> branches link automatically)
4. Done: record whether each acceptance criterion is met, with evidence, via report_acceptance_criteria (not in the report)
5. Report: add_ticket_comment type=report with Markdown sections: changes, verification, open issues (attach via create_image_upload_token / create_file_upload_token)

Precedence: user instructions > the ticket > project rules (CLAUDE.md / AGENTS.md) and boardContext > boardKnowledge > boardMemory > these default steps. If only asked to read or answer, do not comment or change the status.
```

「ボードの前提 / 情報の残し先 / 手順 / 優先順位」の節に分け、同じ案内を2か所に書かない。

1. 前置き: devuntu はかんばん形式のチケット管理ツール。ticketId には表示ID(例: ABC-42)を指定できる。
   チケットの完了条件(Done の定義 / チェックリスト)は content ではなく acceptanceCriteria に、検証できる1文ずつ入れる
2. ボードの前提(get_ticket / get_board / get_agent_task に、設定時のみ載る)
   - boardContext: ボードのすべてのチケットに共通する前提(対象リポジトリ・規約・用語)。着手する前に読んで従う
   - boardKnowledge / boardMemory: ボードのメンバー全員で共有するノートの索引(`name: description`)。関係するものを get_board_notes で読む
   - wikiSpaces: ボードに割り当てられた Wiki スペース。関係する文書を search_wiki / get_wiki_page で探して読む。
     参照の案内だけを載せ、書き込みの作法(読んだ updatedAt で楽観ロック・edits での部分更新など)は `save_wiki_page` の description に持たせる
3. 得た情報の残し先
   - 個人の好みや、自分のマシン・環境に固有のこと: クライアント自身のメモリ。ボードノートには入れない
   - メンバーの誰もが、どの環境でも使える知見: save_board_note でメモリへ(重複させず更新する)
   - 利用者に覚えておくよう頼まれた、ボード全体の決めごと・手順: ナレッジへ(`userApproved=true`)
   - 確かめられたメモリや、残しておくべき情報: ナレッジにするかを提案する。ナレッジは利用者の同意があるときだけ変える
4. チケットに対応するときの既定の手順(都度の確認は不要)
   1. 着手: update_ticket で status を doing にする(既に doing / done なら変えない)
   2. プラン: add_ticket_comment で type=plan として Markdown の番号付きリストで投稿する。利用者への質問は通常コメントで
   3. ブランチ / PR / コミット: link_ticket_artifact で URL を紐付ける(ブランチ名を feature/<表示ID> にすると自動で紐付く)
   4. 完了: 受け入れ条件のそれぞれを満たしたかを、根拠付きで report_acceptance_criteria に記録する(report には書かない)
   5. 報告: add_ticket_comment で type=report として、対応内容・確認結果・残課題を Markdown の節に分けて報告する(添付は create_image_upload_token / create_file_upload_token で)
5. 優先順位: 利用者の指示 > チケット > プロジェクトのルール(CLAUDE.md / AGENTS.md など)と boardContext > boardKnowledge > boardMemory > この既定の手順。
   読む・答えるだけを頼まれたときは、コメントもステータス変更もしない

`instructions` は 2000 文字未満に保つ(`tests/lib/mcp/mcp-instructions.test.ts`)。MCP の仕様に上限は無いが、
Claude Code は instructions とツールの description をそれぞれ約 2KB で黙って切り詰めるという報告があり、
後半の手順と優先順位が届かなくなるのを避けるため。詳しい規則はツールの description(こちらも同じ上限)に持たせる。

- 受け入れ条件の案内は、`create_ticket` / `update_ticket` の description に載せる全文(`ACCEPTANCE_CRITERIA_GUIDE`)を縮めた形で載せる
- 紐付けの説明(状態と CI の結果がチケットに表示される)は、人の経路では手順3と `link_ticket_artifact` の description に任せる
- コメントの種別(plan / report)は、手順2・5と `add_ticket_comment` の description で伝わるので、別の行にはしない
- 情報の残し先は、Claude Code がツールの description を必要になるまで読み込まないため(遅延ロード)、保存先を選ぶ前に届く instructions に書く。
  同じ規則は `save_board_note` の description にも書く(instructions を使わないクライアント向け)

**エージェント用トークンの `instructions`**

```text
devuntu is a kanban-style ticket management tool. ticketId accepts a display ID (e.g. ABC-42).
Tickets: put completion conditions (definition of done / checklist) in acceptanceCriteria, one verifiable sentence each, not in content.

In get_ticket / get_board / get_agent_task (only when set):
- boardContext: premises for every ticket on the board (repository, conventions, terms). Read and follow it before working.
- boardKnowledge / boardMemory: indexes ("name: description") of notes shared by all board members. Read relevant ones with get_board_notes.
- wikiSpaces: the board's Wiki spaces. Look up related documents with search_wiki / get_wiki_page.

Where to keep what you learn:
- Personal preferences or facts about your own machine / environment: your own memory, not board notes.
- Learnings any member can use in any environment: memory via save_board_note (update, do not duplicate).
- Agents cannot change knowledge: propose confirmed memory or findings worth keeping as knowledge in your report.

In automated operation, follow the rule returned by get_agent_task and the runner instructions, and finally report the result with finish_agent_task.
Link GitHub / GitLab branches, PRs (MRs) and commits with link_ticket_artifact to show their state and CI results on the ticket.
Precedence: the ticket > boardContext > boardKnowledge > boardMemory. Write type=plan and type=report bodies in Markdown with real line breaks, blank lines between sections, and one list item per line. For a plan, list the steps as a numbered list and say how you will verify the work. For a report, use headings and bullets for changes, verification, and open issues. Agents cannot post type=announcement: if the result is worth telling all board members (e.g. a release), propose an announcement text in your report.
```

前置き・ボードの前提・残し先の先頭2項目は人の経路と同じ。エージェントはナレッジを変更できないので、残し先の3項目めは
「確かめられたメモリや残しておくべき情報は、ナレッジにするよう報告で提案する」になる。
続く行は「自動運用では get_agent_task が返す rule とランナーの指示に従い、最後に finish_agent_task で結果を報告する」と、紐付けの説明。
最後の行は優先順位(チケット > boardContext > boardKnowledge > boardMemory)とプラン・報告書の Markdown 書式、
アナウンスは投稿できないので、告知すべき結果なら告知文の案を報告に載せること([アナウンス](#アナウンス))。
エージェントには手順と人の経路の優先順位を載せないので、紐付け・優先順位・プラン・報告書の書式をここで補う。

**読み取り専用のトークンの `instructions`**

```text
devuntu is a kanban-style ticket management tool. ticketId accepts a display ID (e.g. ABC-42).

This connection is read-only: tools that create, update or delete anything are not available. If the user asks for such a change, tell them it needs a read-write MCP token, which they can issue on the devuntu account page (/account).

In get_ticket / get_board / get_agent_task (only when set):
- boardContext: premises for every ticket on the board (repository, conventions, terms). Read and follow it before working.
- boardKnowledge / boardMemory: indexes ("name: description") of notes shared by all board members. Read relevant ones with get_board_notes.
- wikiSpaces: the board's Wiki spaces. Look up related documents with search_wiki / get_wiki_page.
```

前置き・ボードの前提は人の経路と同じ。書き込むツールが無いので、手順・情報の残し先・優先順位は載せず、
変更を頼まれたら「読み書きのトークンが要る(`/account` で発行できる)」と利用者に伝えさせる。

**`get_ticket` の `workflow`**

人の経路でチケットを編集できるとき(読み取り専用の接続を除く)だけ、上の 4 の手順(1〜5)、告知の手順、5 の優先順位を文字列の配列で返す(手順と優先順位の英文は instructions と同じ)。
告知の手順(`ANNOUNCE_STEP`)は次の 1 行で、instructions には文字数の上限に余裕が無いので載せない
(使い方の詳細は `add_ticket_comment` の description に持たせる)。

```text
Announce: if the result is worth telling all board members (e.g. a release), propose an announcement text to the user. Post it with add_ticket_comment type=announcement and userApproved=true only after the user agrees
```

### アナウンス

`add_ticket_comment` の `type=announcement` はボードメンバー全員へのアナウンスで、ボードのチャネル通知で
`announcement` を ON にしていれば Slack チャンネルへも投稿される([notifications-internals.md](notifications-internals.md))。
全員へ届くため、人の MCP では利用者の了承を得て投稿する。エージェントの MCP では管理者の委任を了承として扱う。

| 経路                         | 扱い                                                                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 人(OAuth / ユーザートークン) | 文面を提案し、利用者が了承したら `userApproved=true` を付けて投稿する。付けないと `ANNOUNCEMENT_DENIED`                                                  |
| エージェント用トークン       | アナウンスを委任され、エージェントと代理ユーザーの両方がチケットを編集できる場合に `userApproved` なしで投稿できる。委任が無い場合は報告に文面を提案する |

ナレッジの変更(`userApproved` / `knowledgeDenial`)と同じ考え方で、エラーのメッセージには理由と対処を書く。

**届くかどうかを AI に返す**。設定が無いボードで投稿しても記録はチケットに残るが Slack へは流れないので、
「告知した」と報告させないために次を返す。流れる先の判定はボードの設定と Slack 連携の有効状態(`isChannelNotifyEnabled()`、展開時と同じ条件)。

- `get_board` / `get_ticket` の `announcementEnabled`: 今投稿すれば Slack へ流れるときだけ `true` を載せる(`get_ticket` は boardContext と同じくボードのメンバーにだけ。アナウンスを委任されていないエージェントの経路には返さない)
- `add_ticket_comment` の応答の `announced`: `type=announcement` のときだけ付く。投稿と同じトランザクションで Slack へ流す投入をしたか(流れる先が無い・流量制限で捨てた・記法を落とすと空になる本文は `false`)。判定に失敗したら投稿ごと巻き戻るので、投稿済みなのにエラーを返すことはない

## 入力の約束ごと

- 各ツールの `inputSchema` は `z.strictObject` で登録し、定義に無い引数はエラーにする(JSON Schema に `additionalProperties: false` が出る)。
  生の shape を渡すと SDK が strip の `z.object` に包み、`content` のつもりの `description` などが黙って捨てられて空のチケットができるため
- プライベートボードの名前は DB 上は内部の固定値なので、結果に載せるときは `mcpBoardName`(`src/lib/mcp/mcp-board-name.ts`)で `Private` に置き換える。
  結果のほかの文言と同じく英語に固定し、利用者の言語設定には合わせない。`get_ticket` / `search_tickets` には、
  同名のチームボードと見分けられるよう、プライベートボードのときだけ `boardKind: 'private'` も載せる
- `ticketId` は**表示ID(例: ABC-42)でもチケットIDでも**受け取れる(`resolveTicketId`)。
  `commentId` は UUIDv7 のみ。`assigneeId` は UUIDv7 か `me`(自分)
- `boardId` は**ボードID でもボードキー(例: ABC)でも**受け取れる(`resolveBoardId`)。
  キーは全ボード一意で、UUIDv7 は `BOARD_KEY_PATTERN`(大文字英数)に一致しないため取り違えない。
  ただし `search_tickets` の絞り込みでは未知のキーもエラーにせず0件を返す
  (エラーと0件の差でアクセスできないボードの存在を判定できないようにするため)
- `create_ticket` / `update_ticket` の `acceptanceCriteria` は受け入れ条件。作成時は文言の配列、更新時は全件の置き換えで、
  既存の項目は `get_ticket` の `acceptanceCriteria` の `id` を付けて渡すと確認状態を引き継ぐ(文言を変えた項目は未確認に戻り、
  一覧に含めなかった項目は消える)。
- `get_ticket` のコメントには種別(`type`)と、承認 / 差し戻しボタンから投稿された返信の判定(`decision`)が付く。
- `create_ticket` の `assigneeId` / `tagIds` は `get_board` が返すメンバー・タグの ID を使う。
  他ボードのタグは付けられず、メンバー以外は担当者にできない。
  `create_ticket` / `update_ticket` の `assigneeId` の `me` は、MCP 側で接続しているユーザーの ID に置き換えてから渡す
- `search_tickets` の `boardId` を省略すると、アクセスできるすべてのボードが対象になる。アーカイブ済みのボードは、指定しても対象外(0件)
- `search_tickets` の `assignee` は ユーザーID / `me`(自分) / `none`(未割り当て)。`limit` は既定20・最大50
- `search_tickets` の `offset` は読み飛ばす件数(既定0)。結果は配列のままにし、総件数や続きの有無は載せない(既存のクライアントと MCP Apps の画面が配列として読むため)。
  返った件数が `limit` より少なければ終わり。並びは更新日時の降順(同時刻は ID の降順)なので、読む間に更新があると重複・抜けがありうる
- `search_tickets` の `relatedTo` は表示ID。`relation` は `child`(直下の子) / `related`(関連) / `all`(両方。既定)
- 親子・関連は**同じボードのチケット同士だけ**。`parentId` / `relatedTicketId` は表示ID・チケットID・番号だけ(`12`)のいずれでも受け、
  別ボードや存在しないチケット、自分自身は `RELATION_TARGET_INVALID`、既にある関連は `RELATION_ALREADY_EXISTS`、
  子孫を親にする(親子が循環する)指定は `RELATION_CYCLE` になる
- `update_ticket` の `parentId` は `null` で親を外す。親は1つだけで、別の親を指定すると置き換わる。
  `childOrder` は親の下での順番(1〜999)で、同じ値の子は番号順に並ぶ。省略すると兄弟の末尾に入る。
  画面で子を並べ替えると、兄弟全体が1から振り直される(同じ順番のまとまりは保ち、動かした子だけが単独の順番になる)。
  親が無い(外す)のに `childOrder` だけを渡すとエラーになる
- `get_ticket` の `attachmentKeys` は本文・コメントに貼られた画像・ファイルのキーで、画像は `get_image`、それ以外は `get_file` で中身を見られる。名前・サイズ・形式は `attachments` に入る(添付が無ければ項目ごと省く)
- `get_ticket` の `canEdit` は画面での編集権限、`canDelete` は `delete_ticket` の削除権限を返す。`canDelete` は画面の削除権限があり、接続ユーザーが作成者本人の場合に `true` となる
- `get_ticket` の `parent` / `children` / `related` は直下の1階層だけを返す(親の親や孫は含めない)。
  `children` は順番(`order`)の昇順で、`childProgress` に完了した子の数と子の数が入る。外すときは各要素の `relationId` を使う
- `get_ticket` の `childAdvance` は親として持つ「子が次の順番へ進む条件」(`done` / `reported`)で、`update_ticket` で変えられる。
  `waitingForSiblings` はそのチケットが前の順番の兄弟を待っている(エージェントが拾わない)かどうか。
  コメントの `proposal` には、エージェントが `propose_child_tickets` で付けた子チケットの起票案が入る
- `dueDate` は `YYYY-MM-DD`。`null` を渡すと解除、省略すると変更しない。`assigneeId` と `tagIds` も同じ扱い
- 文字数は画面と共通(`src/lib/schema/schema-ticket.ts`)。タイトル120文字、本文・コメント40000文字、タグは10個まで
- `add_ticket_comment` の `type` は `plan`(対応プラン) / `report`(対応報告) / `announcement`(アナウンス)。
  指定すると詳細画面で通常コメントと区別して表示される(plan / report は折りたたみ、アナウンスは展開)。
  `announcement` には `userApproved=true` が要る([アナウンス](#アナウンス))。`parentId` での返信は**1階層のみ**
- `link_ticket_artifact` の `url` は次のいずれか。種別は URL から判定し、同じものを2回登録しても1件にまとまる
  - GitHub: `https://github.com/<owner>/<repo>/` に続く `pull/<番号>` / `tree/<ブランチ名>` / `commit/<SHA>`
  - GitLab: `<インスタンスの URL>/<プロジェクトのパス>/-/` に続く `merge_requests/<番号>` / `tree/<ブランチ名>` / `commit/<SHA>`。
    インスタンスはサーバーの `GITLAB_URLS` に書いたものだけ
- `get_ticket` の `links` に、紐付けた一覧が `provider`(`github` / `gitlab`)、PR の状態(`prState`)、CI の結果(`ci`)付きで返る。
  状態と CI はボードに対応付けたリポジトリの Webhook で更新される([user-guide.md](../guide/user-guide.md) の「関連リンク」)
- `get_ticket` の `activities` に、直近20件の変更履歴が新しい順で返る。各要素は `field`(`created` / `title` / `content` /
  `status` / `priority` / `dueDate` / `assignee` / `tags` / `criteria` / `mergeHeld`)、`actorName`、`source`(`user` / `merge`)、
  `before` / `after`、`createdAt`。`before` / `after` は要約で、担当・タグは名前、本文は先頭100文字の抜粋、
  受け入れ条件は消した / 足した文言(改行区切り)。`source=merge` は PR / MR のマージによる自動完了とその保留で、`actorName` は空になる。
  `mergeHeld` は未達の受け入れ条件があるため自動完了を保留した記録で、`before` が PR / MR(`owner/repo#12` など)、`after` が未達の条件(改行区切り)
- `get_ticket` / `get_board` の `mergeCompletion` に、マージで自動完了する provider ごとの受け入れ条件の判定(`criteriaCheck`)が返る。
  自動完了がオンの provider が無ければ項目ごと載せず、`get_ticket` ではボードのメンバーでない承認者に載せない([mcp-tools.md](mcp-tools.md#マージによる自動完了の設定))

## ボードの AI向けコンテキスト

ボード設定の「AI向けコンテキスト」は `Board.aiContext`(Markdown・8000文字まで)に持つ。
編集できるのはボードの `owner` と管理者(プライベートボードはオーナー(本人)だけ)で、空欄で保存すると未設定になる。

| ツール           | 載る場所            | 条件                                                          |
| ---------------- | ------------------- | ------------------------------------------------------------- |
| `get_ticket`     | `boardContext`      | チケットのボードのメンバー(直接 / グループ経由)のときだけ     |
| `get_board`      | `boardContext`      | `get_board` 自体がメンバー限定                                |
| `get_agent_task` | `task.boardContext` | `ticketId` を指定し、エージェントがボードのメンバーのときだけ |
| `update_board`   | `boardContext`      | 呼び出し元がボードのメンバーのときだけ                        |

- 未設定のボードでは項目ごと載せない(既存の応答は変わらない)
- ボードのメンバーでない承認者は `get_ticket` でチケットを読めても `boardContext` は返らない(関連チケットと同じ扱い)
- 読み方(着手前に読み、チケットに別の指示が無ければ従う)は `instructions` とツールの description で伝える
- MCP resources としては公開していない(ツールの応答で届くため)
- エージェント単位の指示(`AgentRunner.rule`)との分担は [agent-runner-internals.md](agent-runner-internals.md#ルールとボードの-ai向けコンテキスト) を参照

## ボードノート

ナレッジとメモリは同じテーブル `BoardNote`(`prisma/schema/board-note.prisma`)に区分(`kind`)で持つ。
違いは書き込みの規則・件数と本文の上限・索引への載せ方だけなので、ツールを共通にして定義の量と往復を減らす
(別のテーブル・別のツールにすると、毎セッションのツール定義が倍になる)。昇格 / 降格は区分の変更だけで、履歴もつながる。
処理は `src/lib/board-note/`、MCP のツールは `src/lib/mcp/mcp-board-note.ts`。

| ツール           | 載る場所                                   | 条件                                                          |
| ---------------- | ------------------------------------------ | ------------------------------------------------------------- |
| `get_ticket`     | `boardKnowledge` / `boardMemory`           | チケットのボードのメンバー(直接 / グループ経由)のときだけ     |
| `get_board`      | `boardKnowledge` / `boardMemory`           | `get_board` 自体がメンバー限定                                |
| `get_agent_task` | `task.boardKnowledge` / `task.boardMemory` | `ticketId` を指定し、エージェントがボードのメンバーのときだけ |

- 索引は `findBoardNoteIndex` に集約している。ナレッジは全件(名前順)、メモリは更新の新しい順に `MCP_MEMORY_INDEX_LIMIT`(50)件まで載せ、
  超えた分は件数を `boardMemoryOmitted` で返す(メモリが50件未満のときは件数を数え直さない)
- `get_ticket` は `get_board_notes` / `save_board_note` の `boardId` に渡せるよう `boardKey` も返す
- 書き込みの経路は `BoardNoteWriter`(`web` / `mcp` + エージェントか + `userApproved`)で渡し、`knowledgeDenial` が
  ナレッジに関わる変更(`touchesKnowledge`)を判定する。エージェント経路は不可、人の経路は `userApproved` が要る。
  ナレッジを委任されたエージェントには `writerOf` が `BoardNoteWriter.resolveDelegate` を渡す。書き込みトランザクション内で `resolveDelegateForWrite` を呼び、代理ユーザーもボードに書き込めるときだけ通す
  エラーメッセージには AI が次の手を選べるよう理由と対処を書く
- 書き込みはメンバーかつ未アーカイブ(`assertBoardAccess(..., 'write')`)。MCP では名前の有無を引く前に権限を確かめ、
  作成か更新かの違いで他ボードの中身を探れないようにする
- 件数の上限は作成・区分の変更・復元のときだけ、ボード行をロックしてから数える(テンプレートと同じ)。上限を下げても既存は消さず、更新はできる
- `expectedUpdatedAt`(画面は編集を開いた時点の `updatedAt`)が今の `updatedAt` と違えば `BOARD_NOTE_CONFLICT`

### 版(履歴)

- 変更のたびに `BoardNoteRevision` へ変更後の全文(`kind` / `name` / `description` / `content`)を残す。
  削除は削除直前の全文を `action=deleted` で残す。内容が変わらない保存は版を作らない
- `noteId` には外部キーを張らない。削除後も版を残し、復元は同じ `id` でノートを作り直す(履歴がつながる)。
  同じ名前のノートが別にあれば `DUPLICATED_BOARD_NOTE_NAME`
- 版は1件あたり `BOARD_NOTE_REVISION_MAX_PER_NOTE`(既定50)を超えた古いものを書き込み時に消し、
  `BOARD_NOTE_REVISION_RETENTION_DAYS`(既定365日)を過ぎたものは自動メンテナンスで消す。削除済みのノートを復元できるのもこの期間
- 書いた人(`actorId`、退会時は SetNull)・経路(`via`)・対応中のチケット(`ticketId`)を残す。画面の履歴ではエージェントと MCP の書き込みを見分けられる
- MCP からは履歴の参照・復元はできない(画面だけ)。通知・ダッシュボード・チケットの変更履歴には連動させない(AI が頻繁に書くためノイズになる)

## チケットテンプレート

ボード設定の「チケットテンプレート」は `TicketTemplate`(1ボード20件まで)に持つ。
`get_board` の `templates` に `id` / `name` / `content` / `acceptanceCriteria` / `tagIds` / `priority` で載る
(テンプレートが無いボードでは項目ごと載せない)。

- `create_ticket` の `templateId` にテンプレートの ID か名前を渡すと、**明示した項目を優先**し、
  省略した `content` / `acceptanceCriteria` / `tagIds` / `priority` だけをテンプレートで埋めて作成する
  (空文字・空配列も明示として扱う)。件名(`title`)は常に必須
- `priority` はテンプレートにも無ければ `medium`、`tagIds` は空。`templateId` を渡さなければ従来と同じ既定値になる
- テンプレートの `tagIds` は、ボードから削除されたタグを除いて返す・適用する
- 他ボードのテンプレートや存在しないテンプレートを指定するとエラーになり、チケットは作られない
- 作成したチケットとテンプレートの紐付けは持たない(後からテンプレートを変えても既存のチケットは変わらない)

## 長期トークンの保存

ユーザーの MCP トークン(`src/lib/mcp/mcp-token.ts`)とエージェントトークン(`src/lib/agent/agent-token.ts`)に共通する作り。

- 平文は発行時の応答にしか現れず、DB には SHA-256 のハッシュと末尾6文字(見分け用)だけを保存する
- 最終利用日時を持つが、リクエストごとの書き込みを避けるため 5 分間隔でしか更新しない
- ユーザー(エージェント)を削除するとトークンも一緒に消える(外部キーの Cascade)
- 利用停止中は、そのユーザーのトークンをまとめて拒否する。Devuntu の共通判定は `src/lib/auth/user-access.ts` にあり、
  Better Auth のログイン時と同様、`banned` が true で `banExpires` が未設定か期限を過ぎていなければ利用停止とする。
  期限を過ぎた場合、個々のトークンが有効なら再び使える
- 発行・再発行は、ユーザー用とエージェント用のいずれも `src/lib/auth/session-fresh.ts` でセッションの新しさ
  (`SESSION_FRESH_AGE`)を判定する。セッションより長生きする資格情報なので、パスキーの登録と同じ扱いにしている

ユーザーの MCP トークン固有の点。

- 名前の一意は `McpToken` の `@@unique([userId, name])` で担保する。1ユーザー最大10本
- 失効は行の削除なので即時
- 発行時に権限(`McpTokenPermission`)を選ぶ。[読み取り専用の接続](#読み取り専用の接続)を参照
- `MCP_TOKEN_EXPIRATION_REQUIRED=true` では無期限の発行を拒否する(`issueUserMcpToken`。画面でも選択肢を隠す)。発行済みのトークンの検証には影響しない

エージェントトークン固有の点。

- **1エージェントにつき1本**を `AgentToken.userId` の unique 制約で担保しており、発行は常に既存トークンの置き換え(ローテート)になる

管理者の一覧と失効(`/admin/tokens`)は `src/lib/token-inventory.ts`。2 つのテーブルを 1 つの一覧にまとめ、失効はどちらも行の削除で行う。
エージェントトークンの再発行は同じ行の更新で `id` が変わらないため、失効の条件には一覧に出ていた末尾の文字(`hint`)も入れ、一覧を開いた後に再発行されたトークンを誤って消さないようにしている。削除件数が 0 件の場合も `NOT_FOUND` を返し、失効の成功ログは残さない。
操作した管理者・持ち主・トークンの id をログ(`token revoked by admin`)に残す。長期未使用の判定は `isStaleToken`(`src/lib/token-expires.ts`)。

## AIエージェント用ユーザーのメールアドレス

AIエージェント用ユーザーは `User.isAgent` が立ったユーザーで、Web ログインは経路を問わず
`databaseHooks.session.create.before` で拒否する。

メールアドレスは `<識別子>@agents.invalid` を作成時に自動生成する。`User.email` は better-auth の必須列であり、
本文のメンション(`@[アドレス]`)を userId へ解決するキーでもあるため省略できない。

実在アドレスを入れられない作りにしているのは次の2点を防ぐため。

- `accountLinking` により、同じメールの Google / OIDC ログインがエージェントのユーザーへ吸い寄せられ、
  Web ログイン拒否と相まって本人がログインできなくなる
- 通知は既定 OFF のオプトインだが、DB を直接触れば実在アドレスへメールが飛ぶ余地が残る

`.invalid` は RFC 2606 の予約 TLD なので名前解決されない。

## 画像の添付

- 添付先(`ticketId` / `boardId` / `wikiPage` のちょうど1つ)を省略させないのは、ボードにも Wiki スペースにも属さない添付は
  全ログインユーザーが読めてしまうため(MCP からは作らせない)。決め方は `resolveUploadTarget`(`src/lib/mcp/mcp-image.ts`)
  - `ticketId` は、そのチケットを編集できることを確認してからボードを決める
  - `wikiPage` は、ページが存在し、スペースに書き込める(editor 以上かつ未アーカイブ)ことを確認してから、そのスペースを添付先にする
    (添付はページではなくスペースに属する)
- 添付の可視判定は `Attachment.boardId` / `wikiSpaceId` で行う(`canViewAttachment`、`src/lib/storage/attachment-access.ts`)。
  本文の保存時に付け替える条件は [mcp-tools.md](mcp-tools.md#制限) を参照

アップロードトークン:

- `/api/upload` 専用(`aud` で固定)。MCP のアクセストークンや長期トークンとは相互に使えない
- 有効期限は10分。使用した `jti` を `upload_nonce` テーブルへ記録し、その一意制約で 2 回目を必ず弾く
  (記録できない場合もアップロードを断る)
- 利用する時点で BAN・ボードの所属(Wiki スペースなら書き込み権限)・アーカイブを引き直すため、発行後に条件が変われば通らない
  (`src/lib/storage/upload-token.ts`)
- `BETTER_AUTH_SECRET` を変更すると発行済みのものは即失効する(寿命が短いので実害は無い)

## クライアント ID メタデータ文書(CIMD)

- `OIDC_CIMD_ENABLED=true` の場合、`@better-auth/cimd` の discovery を `oauthProvider()` に追加する。認可サーバーメタデータに `client_id_metadata_document_supported: true` が載る。`mcp-2026-07-28` は MCP の公開版が参照する CIMD draft-00 用のプロファイル
- HTTPS 文書と文書に由来する鍵の取得には `@better-auth/cimd/node` を使う。DNS の応答を検査し、公開アドレスに接続先を固定し、リダイレクトを追従しない。文書は 5 秒・5 KiB までで、取得の並行数・頻度とキャッシュ件数もライブラリが制限する。鍵 URL はプロバイダの既定のオリジン制約に従う
- 文書はキャッシュ指示に従い、既定で最長 60 分保持する。文書取得の失敗時に保存済みの文書を使い続ける `metadataStaleIfError` は設定していない。取得先は `OIDC_CIMD_ALLOWED_HOSTS` で制限でき、文書のキャッシュ参照前と MCP トークンの検証時に許可を確認する
- 保存したクライアントには `clientDiscoveryId='cimd'` と MCP の既定スコープ・リソースが付く。文書を更新しても管理者による無効化は引き継ぐ。同意画面は署名付きの要求とセッションを確認し、保存済みのクライアントから文書公開元のホストを表示する
- `oauthProvider()` を継続利用することで、アプリの OIDC、認可ポリシー、ルートの well-known を保つ。MCP のリソース検証は `verifyAccessTokenRequest` と既存の DB 確認を組み合わせ、同じルートで PAT とエージェントも受け付ける
- DCR は CIMD 未対応クライアント向けの互換経路として提供する。DCR の廃止は別途扱う

## 登録できるクライアントの範囲

DCR で受け付けるリダイレクトURIの判定(ループバックか逆ドメイン形式の private-use スキームだけ)は
`src/lib/oauth/oauth-registration.ts`。

- 認可コードが利用者自身の端末へ戻るものだけを既定で通す。外部サーバーへコードを流すクライアントを未認証の DCR で作らせないため
- claude.ai のように戻りをサーバーで受ける MCP クライアントは、管理者が `OIDC_DCR_ALLOWED_REDIRECT_URIS` に列挙した URI と
  **完全一致**したときだけ通す(前方一致やホスト単位にすると、同じホストの別パスへコードを流せてしまう)
- VS Code は、ループバックと一緒に `https://vscode.dev/redirect` と `https://insiders.vscode.dev/redirect` も送る。既定で通すと、
  だれでも外部のサイトへ戻るクライアントを登録できるようになるため、ほかと同じく管理者が列挙したときだけ通す。
  CIMD では VS Code の文書(`https://vscode.dev/oauth/client-metadata.json`)を使うので、列挙は要らない
- `dcrPolicy` は `application_type` を `native` に倒すが、better-auth の native 検証は非ループバックの `https` を許すので、
  許可リストの URI もそのまま登録できる
- 登録時の `client_uri` / `logo_uri` / `tos_uri` / `policy_uri` は検証しない。同意画面(`src/app/consent/page.tsx`)が
  `consentClientUri`(`src/lib/oauth/oauth-consent.ts`)で `https:` の絶対 URL だけを残し、それ以外は表示しない(ロゴが無ければアイコンで代替)

## 認可に課すセッションの鮮度

`offline_access` を求める認可(`scope` 未指定も含む。CIMD / DCR の既定スコープに入っているため)には、ログインからの経過が
`SESSION_FRESH_AGE` 未満であることを要求する。フックは `freshAuthorizePolicy`(`src/lib/auth/auth.ts`)、判定式は
`src/lib/oauth/oauth-authorize.ts`。

- 盗んだセッション Cookie から、Web セッション失効後も使えるリフレッシュトークンを取らせないため。ユーザーの MCP トークンの発行(`assertFreshSession`)と同じ考え方
- `/oauth2/authorize` の before フックで認可要求に `max_age = SESSION_FRESH_AGE` を差し込み、判定は oauth-provider の `max_age` の実装に任せる。
  古いセッションはサインイン画面へ送られ、サインイン画面は `client_id` があれば authorize へ戻すので、サインインし直すと認可がそのまま続く。
  サインイン画面はログイン中に `client_id` と `max_age` 付きで来たら再認証の案内を出す
- POST の authorize はパラメータを body から読むので、`response_type` を持つ body にも差し込む
- 同意済みのクライアント・`skipConsent` のクライアントも、コードを出す前にこの判定を通る
- 同意の確定(`/oauth2/consent`)は、内部で `/oauth2/authorize` をフック付き(`dispatchAuthEndpoint`)で再実行するので、同じく差し込まれる。
  同意画面の署名付きクエリからは判定を通った時点で `max_age` が外れ、そのクエリはセッションに紐付かないが、再実行時に差し込み直すため
  古いセッションでの許可はサインイン画面へ送られる
- クライアントがより短い `max_age` を求めていればそれを使う。`SESSION_FRESH_AGE=0` では差し込まない
- `offline_access` を含まない認可(OIDC のシングルサインオン)は対象外。リフレッシュトークンが出ず、セッションより長生きする資格情報にならないため
