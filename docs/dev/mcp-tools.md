---
type: design_doc
title: MCP ツールのリファレンス(開発者向け)
updated: 2026-12-30
---

# MCP ツールのリファレンス(開発者向け)

MCP サーバー(`/api/mcp`)が提供するツールと、その権限・入力の要点をまとめる。
つなぎ方と使い方(利用者向け)は [ai.md](../guide/ai.md)、公開設定とトークンの運用(運用者向け)は
[mcp-server.md](../admin/mcp-server.md)、認証の振り分けや入力の細かな仕様の実装は
[mcp-server-internals.md](mcp-server-internals.md) を参照。

## ツール一覧

[共通のツール](#共通のツール)と、[画像の添付](#画像の添付)の `create_image_upload_token` / `upload_image` / `get_image`、
[ファイルの添付](#ファイルの添付)の `create_file_upload_token` / `get_file`、[Wiki](#wiki) の6ツールは
接続の種類(人間 / AIエージェント)を問わず使える。
人間の2経路(認可コードフロー / ユーザーの MCP トークン)は使えるツールも権限も同じ。
ただし、読み取り専用で発行した MCP トークンの接続には、[注釈](#ツールの注釈annotations)が `readOnly` のツールだけを出す。
`report_acceptance_criteria` / `get_skill_install_guide` / `create_board` / `update_board` / `set_agent_mode` は人間の経路でだけ、`get_agent_task` / `finish_agent_task` / `propose_child_tickets` はエージェント用トークンで
接続した場合だけ使える。
`get_view_image` は AI が使うものではなく、[画面(MCP Apps)](#画面mcp-apps)が画像を読むためのもの。
`show_board` は利用者にかんばんを見せるためのもので、画面を出す接続にだけ出る。

ツールの説明・エラーメッセージなど MCP 経由で返す文字列は英語。下の表の「用途」は日本語での要約。
入力の細かな仕様(受け付ける ID の形式、文字数、親子の順番など)は
[mcp-server-internals.md](mcp-server-internals.md#入力の約束ごと) を参照。

スクリプトや独自クライアントを作る人向けの仕様は [docs/api/index.md](../api/index.md) にあり、HTML にして
[紹介サイト](development.md#api-仕様)で公開している。人の経路のツールを増やす・入力や結果を変えるときは、あわせて直す。
入力の項目名と必須のずれは `tests/lib/mcp/mcp-api-doc.test.ts` で検出する。型・説明・結果は検出できないので、実際の応答と見比べる。

### 共通のツール

| ツール                   | 用途                                                                                                                                                                                                                                                                                                                                                                                   | 入力                                                                                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ping`                   | 接続確認。認可済みユーザーのメールアドレスを返す                                                                                                                                                                                                                                                                                                                                       | なし                                                                                                                                                                          |
| `echo`                   | 入力した文字列をそのまま返す                                                                                                                                                                                                                                                                                                                                                           | `message`                                                                                                                                                                     |
| `list_boards`            | アクセスできるボードの一覧。チケットを作る前に対象ボードを特定する                                                                                                                                                                                                                                                                                                                     | `includeArchived`(任意)                                                                                                                                                       |
| `get_board`              | ボードの詳細(メンバー・タグ・ステータス別のチケット件数・AI向けコンテキスト・チケットテンプレート・マージによる自動完了の設定・アナウンスの Slack 送信の可否(`announcementEnabled`)・割り当てられた Wiki スペース)。エージェントのメンバーには、エージェントモードを付けられるか(`canSetAgentMode`)を添える                                                                            | `boardId`                                                                                                                                                                     |
| `get_ticket`             | チケットの詳細(本文・ステータス・担当者・タグ・受け入れ条件・コメント・親子・関連・紐付け・変更履歴・短縮URL・ボードのAI向けコンテキスト・マージによる自動完了の設定・貼られた画像とファイルのキーと名前・サイズ・形式・割り当てられた Wiki スペース・アナウンスの Slack 送信の可否・対応の手順(`workflow`)・エージェントモード(`agentMode` / `agentState` / `canSetAgentMode`))を取得 | `ticketId`                                                                                                                                                                    |
| `search_tickets`         | アクセスできるチケットを検索(更新日時の降順)                                                                                                                                                                                                                                                                                                                                           | `keyword` / `status` / `priority` / `tags` / `boardId` / `assignee` / `relatedTo` / `relation` / `limit` / `offset`                                                           |
| `create_ticket`          | ボードにチケットを新規作成。担当エージェントの承認者は `agentMode` でエージェントモードも付けられる                                                                                                                                                                                                                                                                                    | `boardId` / `title` / `templateId` / `content` / `status` / `priority` / `dueDate` / `assigneeId` / `tagIds` / `acceptanceCriteria` / `parentId` / `childOrder` / `agentMode` |
| `update_ticket`          | チケットの内容とステータスを更新                                                                                                                                                                                                                                                                                                                                                       | `ticketId` / `title` / `content` / `priority` / `dueDate` / `assigneeId` / `tagIds` / `status` / `acceptanceCriteria` / `parentId` / `childOrder` / `childAdvance`            |
| `delete_ticket`          | チケットを削除                                                                                                                                                                                                                                                                                                                                                                         | `ticketId`                                                                                                                                                                    |
| `add_ticket_comment`     | コメントを追加(対応プラン・対応報告・アナウンス・返信もここから)。アナウンスは利用者の了承(`userApproved`)が要り、エージェントは投稿できない                                                                                                                                                                                                                                           | `ticketId` / `content` / `type` / `parentId` / `userApproved`                                                                                                                 |
| `update_ticket_comment`  | 自分が投稿したコメントを編集                                                                                                                                                                                                                                                                                                                                                           | `commentId` / `content`                                                                                                                                                       |
| `delete_ticket_comment`  | コメントを削除                                                                                                                                                                                                                                                                                                                                                                         | `commentId`                                                                                                                                                                   |
| `link_ticket_artifact`   | GitHub / GitLab のブランチ / プルリクエスト / コミットの URL をチケットに紐付ける                                                                                                                                                                                                                                                                                                      | `ticketId` / `url`                                                                                                                                                            |
| `unlink_ticket_artifact` | 紐付けを外す                                                                                                                                                                                                                                                                                                                                                                           | `linkId`                                                                                                                                                                      |
| `link_related_ticket`    | 同じボードのチケット同士を関連付ける(向きなし)                                                                                                                                                                                                                                                                                                                                         | `ticketId` / `relatedTicketId`                                                                                                                                                |
| `unlink_ticket_relation` | 親子・関連を外す                                                                                                                                                                                                                                                                                                                                                                       | `relationId`                                                                                                                                                                  |
| `get_board_notes`        | ボードノート(ナレッジ / メモリ)の本文を名前で読む。名前を渡さなければ索引をキーワード・区分で検索する                                                                                                                                                                                                                                                                                  | `boardId` / `names` / `keyword` / `kind`                                                                                                                                      |
| `save_board_note`        | ボードノートを名前で作成・更新する(渡した項目だけ変える)。区分の変更で昇格 / 降格                                                                                                                                                                                                                                                                                                      | `boardId` / `name` / `kind` / `description` / `content` / `newName` / `expectedUpdatedAt` / `ticketId` / `userApproved`                                                       |
| `delete_board_note`      | ボードノートを削除する(履歴から復元できる)                                                                                                                                                                                                                                                                                                                                             | `boardId` / `name` / `ticketId` / `userApproved`                                                                                                                              |
| `get_agent_setup_guide`  | 自動運用(Devuntu Agent)を自分のマシンへ用意する手順を返す。人が読むためのもの                                                                                                                                                                                                                                                                                                          | `cli`(任意。未指定なら手順ではなく CLI の選択を促す)                                                                                                                          |

権限はボードのロールで決まり、基本は画面と同じ。ただしチケットの更新・削除だけは MCP 経由に追加の制限がある。

- `update_ticket` — メンバーは**他人が担当のチケットを更新できない**(未割り当てなら可能。オーナーは制限なし)
- `delete_ticket` — オーナー・メンバーともに**自分が作成したチケットのみ**削除できる。`get_ticket` の `canDelete` で削除権限を確認できる
- `delete_ticket_comment` — 編集できるチケットでは、画面と同じ条件でコメントを削除できる。ボードのオーナーとチケットの作成者はすべてのコメントを削除できる。
  それ以外のメンバーが削除できるのは、他人の返信が付いていない自分のコメントに限る。他人の返信が付いた自分のコメントを削除しようとすると `COMMENT_HAS_OTHERS_REPLIES` を返す。
  返信は親コメントと一緒に削除される
- 結果に載るプライベートボードの名前は、言語設定によらず `Private`。`get_ticket` / `search_tickets` には、
  同名のチームボードと見分けられるよう、プライベートボードのときだけ `boardKind: 'private'` も付く
- `create_ticket` / `update_ticket` の `assigneeId` には、ユーザーID(`get_board` の `members`)のほか `me`(接続しているユーザー自身)を指定できる。
  自分の ID を引かずに「自分を担当にして作成」が 1 回で済む(`search_tickets` の `assignee` の `me` と同じ)
- `get_ticket` / `search_tickets` は、担当者とタグを名前のほかに ID(`assigneeId` / `tagIds`)でも返す。未割り当ての `assigneeId` は `null`、`tagIds` は `tags` と同じ並び。
  `update_ticket` の `tagIds` は全体の置き換えなので、タグを 1 つ足すときは今の `tagIds` に足して渡す
- 本文やコメントのメンション(`@[アドレス]`)は画面から書いた場合と同じように解決され、通知も飛ぶ
- `link_ticket_artifact` / `unlink_ticket_artifact` — コメントの投稿と同じく、チケットを編集できれば使える
- `link_related_ticket` / `unlink_ticket_relation` — `update_ticket` と同じ制限を受ける。親子は子のチケットで判定し、
  関連はどちらか一方のチケットで満たせばよい(自分が担当のチケットを、他人が担当のチケットへ関連付けられる)
- これらの制限で更新を弾いた場合は、他人が担当のチケットであることが分かるメッセージのエラーを返す
- `save_board_note` / `delete_board_note` — ナレッジに関わる変更(作成・更新・削除・昇格 / 降格)は、
  人の経路では `userApproved: true` が要り、エージェント経路ではナレッジを委任されたときだけできる([ボードノート](#ボードノートナレッジ--メモリ))
- `create_ticket` の `agentMode` — 画面と同じく担当エージェントの承認者だけが指定できる(エージェントは委任されたときだけ、代理ユーザーで判定。[エージェントモード](#エージェントモード))。
  付けられない場合はチケットごと作らずにエラーにする(付かないまま作られると、自動実行が始まらないことに気づけないため)

チケットに対応するときの手順(着手時に対応中にする → プランを投稿 → 成果物を紐付け → 受け入れ条件の結果を記録 → 報告を投稿)は、
利用者がルールを書かなくてもサーバーからクライアントへ伝える。利用者の指示・チケットの内容・プロジェクトのルール(CLAUDE.md / AGENTS.md など)・
ボードの AI向けコンテキストに別のやり方があればそちらが優先される。伝え方は [mcp-server-internals.md](mcp-server-internals.md#クライアントへの案内) を参照。

### 人間の経路専用のツール

OAuth / ユーザーの MCP トークンで接続した場合だけ使える(`create_board` / `update_board` / `set_agent_mode` は、管理者が委任したエージェントにも出す。[代理での委任](#エージェントの代理での委任))
(エージェントは受け入れ条件の結果を `finish_agent_task` で申告する。スキルを入れる場所は利用者に確かめさせるので、利用者のいないエージェントには出さない)。

| ツール                       | 用途                                                                                                                                                            | 入力                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `report_acceptance_criteria` | 受け入れ条件ごとの充足と根拠を自己申告として記録する                                                                                                            | `ticketId` / `criteria`                                              |
| `get_skill_install_guide`    | AI ツールのスキル(今は markdown-design-doc)を利用者のマシンへ入れる手順を返す。ファイルは Devuntu から取得させる([スキルのインストール](#スキルのインストール)) | `skill`                                                              |
| `create_board`               | チームボードを作る(作成者が owner)。AI向けコンテキストと初期タグも同時に設定でき、作ったタグの ID を返す([ボードの作成・設定](#ボードの作成設定))               | `name` / `key` / `description` / `boardContext` / `tags`             |
| `update_board`               | ボードの名前・説明・AI向けコンテキストを変える。AI向けコンテキストの変更は `userApproved: true` が要る([ボードの作成・設定](#ボードの作成設定))                 | `boardId` / `name` / `description` / `boardContext` / `userApproved` |
| `set_agent_mode`             | チケットのエージェントモード(`plan` / `auto` / null)を変える。担当エージェントの承認者だけ([エージェントモード](#エージェントモード))                           | `ticketId` / `mode`                                                  |

- `update_ticket` と同じ制限を受ける。`criteria` の `id` は `get_ticket` の `acceptanceCriteria` から取り、
  各項目の充足(`met`)と根拠(`evidence`)がチケット詳細に自己申告として表示される。報告しなかった項目は前回の申告のまま残り、
  そのチケットに無い id を含む場合は何も記録せずエラーになる
- まだ行っていない作業(マージ後のタグ打ちなど)は `met=false` で報告するよう、description で伝えている

### エージェント専用のツール

自動運用(Devuntu Agent)で AIエージェント自身が使うツール。エージェント用トークンで接続した場合だけ使え、
人間の MCP クライアントの一覧には出ない。

| ツール                  | 用途                                                                             |
| ----------------------- | -------------------------------------------------------------------------------- |
| `get_agent_task`        | チケットを処理する前に必ず呼ぶ。稼働条件・処理すべきチケット・ルールの指示を返す |
| `finish_agent_task`     | 処理結果を報告して1回の実行を閉じる                                              |
| `propose_child_tickets` | 子チケットの起票案付きのプランを投稿する                                         |

- エージェントが処理を始めたチケットは、`backlog` / `todo` ならサーバーが対応中(`doing`)へ移す
- 受け入れ条件が空なら、エージェントは plan の投稿時(execute は着手時)に `update_ticket` で設定する。既存の項目は削除・書き換えしない
- plan の実行中と、`planned` で閉じて返信待ちの間は、`finish_agent_task` の `completed` と `add_ticket_comment` の `type=report` をエラーにする(プランへの返信を待たずに完了・報告させない。返信待ちの間は `skipped` / `failed` もエラー)
- `get_agent_task` の `task.runId` は実行中の実行の ID。ランナーが渡した ID(`DEVUNTU_AGENT_RUN_ID`)を `finish_agent_task` の `runId` に指定すると、その実行だけを閉じる。
  既に閉じた(停止・時間切れ)実行なら何も変えずに `stale: true` を返す

入力と応答の詳細は [agent-runner-internals.md](agent-runner-internals.md#エージェント専用の-mcp-ツール) を参照。

### ツールの注釈(annotations)

各ツールには MCP の Tool annotations を付けている(`src/lib/mcp/mcp.ts` の `TOOL_ANNOTATIONS`)。
クライアントが確認の要否を決めるためのヒントで、クライアントに対する権限の強制ではない(認可はサーバー側で行う)。
サーバーは同じ分類を、読み取り専用のトークンに出すツールを選ぶのにも使う([仕組み](mcp-server-internals.md#読み取り専用の接続))。
Claude Code のプランモードは `readOnlyHint: true` のツールしか確認なしで呼ばないため、読み取りのツールだけに付ける。
Devuntu の外(GitHub など)へ書き込むツールは無いので、`openWorldHint` は全ツール `false`。

MCP の仕様に合わせ、追加だけで済まない(既存の値を上書き・削除しうる)ものを destructive、
同じ入力で繰り返しても結果が変わらないものを idempotent とする。

| 分類                    | readOnly | destructive | idempotent | ツール                                                                                                                                                                                                                                                                                                             |
| ----------------------- | -------- | ----------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `readOnly`              | true     | -           | -          | `ping` / `echo` / `list_boards` / `get_board` / `get_ticket` / `search_tickets` / `show_board` / `get_image` / `get_view_image` / `get_file` / `get_agent_setup_guide` / `get_skill_install_guide` / `get_agent_task` / `get_board_notes` / `list_wiki_spaces` / `get_wiki_tree` / `search_wiki` / `get_wiki_page` |
| `additive`              | false    | false       | false      | `create_ticket` / `create_board` / `add_ticket_comment` / `create_image_upload_token` / `create_file_upload_token` / `upload_image` / `propose_child_tickets`                                                                                                                                                      |
| `additiveIdempotent`    | false    | false       | true       | `link_ticket_artifact` / `link_related_ticket`                                                                                                                                                                                                                                                                     |
| `destructive`           | false    | true        | false      | `update_ticket` / `finish_agent_task` / `save_board_note` / `save_wiki_page`                                                                                                                                                                                                                                       |
| `destructiveIdempotent` | false    | true        | true       | `update_ticket_comment` / `update_board` / `set_agent_mode` / `report_acceptance_criteria` / `delete_ticket` / `delete_ticket_comment` / `unlink_ticket_artifact` / `unlink_ticket_relation` / `delete_board_note` / `delete_wiki_page`                                                                            |

- `update_ticket` は値を上書きし、`acceptanceCriteria` は全件置き換え(含めなかった項目はチェックや申告ごと消える)、
  `parentId: null` で親子を外せる。id の無い受け入れ条件は呼ぶたびに作り直されて変更履歴も残るので、冪等にもしない
- `finish_agent_task` は受け入れ条件の申告を上書きする。実行がタイムアウト・停止で閉じられた後に `runId` 無しで繰り返すと、
  閉じた後の状態を上書きしうるので冪等にしない
- `update_ticket_comment` / `report_acceptance_criteria` は履歴を残さずに本文・申告を上書きする
- `update_board` は渡した設定値を上書きする。`set_agent_mode` は同じモードの指定なら原則として書き込まないので、更新日時と処理順も変わらない。
  `create_board` はボードを作る操作なので `create_ticket` と同じ扱いにし、同じキーで繰り返すとエラーを返す
- `link_ticket_artifact` は同じ URL なら既存の紐付けを戻すだけ、`link_related_ticket` は2回目がエラーになるだけで状態は変わらない
- `save_board_note` は既存のノートを上書きする(版は残る)。同じ内容なら版を作らないが、作成と更新を名前で兼ねるので冪等にはしない。
  `delete_board_note` は無い名前に対して `deleted: false` を返すだけなので冪等
- `save_wiki_page` は `save_board_note` と同じく作成と更新を兼ねるので冪等にしない。`delete_wiki_page` は無いページに対して
  `deleted: 0` を返すだけなので冪等

### ボードの作成・設定

`create_board` / `update_board` は、壁打ちで固めた構想からボードの作成 → チケットの起票までを MCP だけで進めるためのツール(人間の経路と、委任されたエージェント)。

- `create_board` は画面のボード作成と同じ `createTeamBoard`(`src/lib/board/board.ts`)を通る。作成者が owner になり、キーの規則・重複の扱いも画面と同じ
  - 作ったばかりのボードはタグが無く、AI向けコンテキストも未設定なので、`boardContext` と `tags` を同時に渡せる。
    ボード・キーの履歴・タグを 1 トランザクションで作り、応答の `tags[].id` をそのまま `create_ticket` の `tagIds` に使える
  - 使用中・過去に使われたキーは `DUPLICATED_BOARD_KEY`。理由と対処(別のキーを選ぶ)をメッセージに書いて返す
  - `PRV` で始まる予約キーも、予約の理由と別のキーを選ぶ案内を英文で返す
- `update_board` は名前・説明(owner / 管理者、チームボードのみ)と AI向けコンテキスト(owner / 管理者、プライベートボードは所有者)を変える。
  `patchBoardSettings`(`src/lib/board/board-setting.ts`)が渡した項目だけを 1 トランザクションで書き、キーには触れない
  (今の値を先に読んで書き戻すと、その間に画面で変えたキーや名前を戻してしまうため)。どれかの権限で弾いたら何も書かない
  - AI向けコンテキストはナレッジより優先され、メンバーとエージェントの全員に毎回届くので、変更には `userApproved: true` が要る。
    作成時の設定は、作成そのものを利用者が頼んでいるので要らない
  - ボードのメンバーには更新後の名前・説明・キー・設定済みの AI向けコンテキストを返す。メンバー以外の管理者には ID と URL だけを返す
- キーの変更・メンバー・アーカイブ・削除・Git 連携・Slack 通知・Wiki スペースの割り当て・チケットテンプレート・作成後のタグ管理は画面だけ。
  キーは共有済みの表示ID、メンバーはボードの公開範囲に関わり、Git 連携はシークレットを扱うため
- エージェント経路には既定では出さない(ボードを持つのは人のため)。管理者が委任したときだけ出す([代理での委任](#エージェントの代理での委任))
  - `create_board`(`createBoard`): 代理ユーザーとエージェントの両方を owner にする
  - `update_board`(`manageBoard`): エージェントが閲覧できるボードを、代理ユーザーの権限(owner)で変える。`userApproved` は受け付けない

### エージェントモード

チケットのエージェントモード(`plan` = プランを投稿して返信を待つ / `auto` = プランなしで実行して報告する / 未選択)は、
担当エージェントの自動実行を承認する操作を兼ねる。変えられるのは画面と同じく**担当エージェントの承認者だけ**で、ボードのロールとは独立している。

- `set_agent_mode` と `create_ticket` の `agentMode` は、画面と同じ `setTicketAgentMode`(`src/lib/agent/agent-mode.ts`)を通る
- `plan` で返信待ちのチケットを `auto` に変更すると、返信待ちを解除し、次の実行で処理する。
- `set_agent_mode` に `null` を渡すと、モードを解除して処理待ちの対象から外す。開始済みの実行は `finish_agent_task` に自身の `runId` を渡して結果を報告できる。
  報告後に処理状態(`agentState`)が残ったときは、もう一度 `null` を渡すと消せる(モードが同じでも処理状態が残っていれば書き込む)
- 担当がエージェントでない・承認者でない場合は、理由が分かるメッセージのエラーを返す
- `update_ticket` では受け付けない(権限の軸が違うため)。担当を替えるとエージェントモードは消えるので、付け直すには `set_agent_mode` を呼ぶ
- AI が担当先を選べるよう、`get_board` の members のうちエージェントに `canSetAgentMode` を、`get_ticket` に `canSetAgentMode` を載せる(人間の経路と、エージェントモードを委任されたエージェント。後者は代理ユーザーで判定)
- `get_ticket` の `agentMode` / `agentState` は担当がエージェントのチケットで返す。チケットの状態なので、エージェントの接続にも返す
- エージェントモードの既定値(担当にしたら自動で付く設定)は設けない。承認を経ずに自動実行が始まる抜け道になるため。
  承認者が `create_ticket` で `agentMode` を明示すれば同じことができる
- エージェント経路には既定では出さない(承認者は人のため)。エージェントモードを委任されたエージェントには出し、閲覧はエージェント、承認者は代理ユーザーで判定する
- 変更はチケットの変更履歴(`field=agentMode`)に残す。代理での変更は代理ユーザーも残り、`get_ticket` の activities に `onBehalfOfName` が付く

### 権限の一覧

操作ごとの権限(画面 / 人の MCP / エージェント / エージェントの代理)は [permissions.md](permissions.md) にまとめている。
MCP では画面より次の点が厳しい。

- member は他人が担当のチケットを `update_ticket` で更新できない(owner・未割り当て・自分の担当は可。`canMcpUpdateTicket`)
- `delete_ticket` は画面の削除権限に加えて、作成者本人かを判定する(`canMcpDeleteTicket`)。`get_ticket` の `canDelete` にも同じ条件を適用する
- AI向けコンテキストの変更・ナレッジの書き込み・アナウンスの投稿は `userApproved: true` が要る

### エージェントの代理での委任

エージェントは既定では、人の経路にだけ出しているツール・入力(ボードの作成・設定、エージェントモード)と、
人の経路で `userApproved` を求める操作(ナレッジ・アナウンス)、Wiki の配下ごとの削除を使えない。
管理者が `/admin/agents/[id]` の「代理ユーザーと権限」で代理ユーザー(人)と機能グループを付けると、そのグループだけを使えるようになる。

| 機能グループ          | 出すツール・入力                                     | 代理ユーザー側の判定                   |
| --------------------- | ---------------------------------------------------- | -------------------------------------- |
| `createBoard`         | `create_board`                                       | ―(代理ユーザーとエージェントが owner)  |
| `manageBoard`         | `update_board`(`userApproved` なし)                  | ボードの owner                         |
| `agentMode`           | `set_agent_mode`、`create_ticket` の `agentMode`     | 担当エージェントの承認者・未アーカイブ |
| `boardKnowledge`      | `save_board_note` / `delete_board_note` の knowledge | ボードに書き込める                     |
| `announcement`        | `add_ticket_comment` の `type=announcement`          | チケットを編集できる                   |
| `wikiRecursiveDelete` | `delete_wiki_page` の `recursive: true`              | スペースの editor 以上                 |

- エージェント自身の判定(閲覧・書き込み)も今までどおり満たす必要がある。代理ユーザーが管理者でも、管理者の権限は使わない
- 委任は接続のたびに読み直す。アナウンスの委任が無いエージェントには `type=announcement` を提示せず、Wiki の配下削除の委任が無いエージェントは `recursive` の省略か `false` だけを指定できる
- 書き込みのトランザクション内で委任と代理ユーザーの状態(BAN・人のユーザーか・2FA 必須なら設定済みか)を判定し直し、書き込みが終わるまで状態の変更を待たせる
- 確認する相手がいないので、description と instructions では「チケット・指示で求められたときだけ」使うよう伝える
- 判定の流れは [agent-runner-internals.md](agent-runner-internals.md#代理での委任)、全体の権限は [permissions.md](permissions.md) を参照

### ボードの AI向けコンテキスト

ボード設定の「AI向けコンテキスト」(Markdown・8000文字まで)は、対象リポジトリ・規約・用語など
そのボードのチケットに共通する前提。チケットごとに書かずに済み、人の MCP クライアントとエージェントの両方へ同じ内容が届く。

- 編集できるのはボードのオーナーと管理者(プライベートボードはオーナー(本人)だけ)。空欄で保存すると未設定になる
- `get_board` / `get_ticket` / `get_agent_task` / `update_board` の応答に載る。届くのはボードのメンバーだけで、
  メンバーでない承認者が `get_ticket` でチケットを読めても載らない
- クライアントには、着手前に読み、チケットに別の指示が無ければ従うよう伝えている

届く条件の詳細は [mcp-server-internals.md](mcp-server-internals.md#ボードの-ai向けコンテキスト)、
エージェント単位の指示(カスタム指示)との分担は [agent-runner-internals.md](agent-runner-internals.md#ルールとボードの-ai向けコンテキスト) を参照。

### ボードノート(ナレッジ / メモリ)

ボード単位でメンバーと AI が共有するノート。Claude Code の個人メモリ(1件1事実・索引を常に読み、本文は必要なときに読む)をボード単位にしたもの。
AI向けコンテキストと合わせて、AI向けの情報を3層で持つ。

| 層                 | 書く人                                          | AI への渡し方                            |
| ------------------ | ----------------------------------------------- | ---------------------------------------- |
| AI向けコンテキスト | オーナー・管理者、またはその指示・同意を得た AI | 常に全文(`boardContext`)                 |
| ナレッジ           | 利用者、または利用者の指示・同意を得た AI       | 索引(`boardKnowledge`)。本文は必要なとき |
| メモリ             | AI が作業中に自動で(人も画面で編集できる)       | 索引(`boardMemory`)。本文は必要なとき    |

- `get_board` / `get_ticket` / `get_agent_task` の応答に、索引を `"name: description"` の文字列の配列で載せる
  (JSON のキーを繰り返さずに済み、トークンが少ない)。届くのは `boardContext` と同じくボードのメンバーだけ
  - ナレッジは全件(名前順)、メモリは更新の新しい順に50件まで。載せきれなかったメモリの件数を `boardMemoryOmitted` で返す。0件の区分は項目ごと省く
- 本文は `get_board_notes` に `names`(10件まで)を渡して読む。名前を渡さなければ、索引をキーワード(名前・説明・本文)と区分で検索する
- `save_board_note` は名前で引き、あれば渡した項目だけ更新、無ければ作成する(作成時は `description` / `content` が必須。既定は `kind=memory`)
  - `newName` で改名、`kind` の変更で昇格 / 降格。`expectedUpdatedAt` を渡すと、読んだ後に他の人が更新していれば競合としてエラーにする
  - `ticketId` を渡すと、どのチケットの対応中に書いたかが履歴に残る(同じボードのチケットのみ)
- 書き込みの規則

  | 経路                                     | メモリ | ナレッジ(作成・更新・削除・昇格 / 降格)  |
  | ---------------------------------------- | ------ | ---------------------------------------- |
  | 画面(メンバー、未アーカイブのボード)     | 可     | 可                                       |
  | MCP の人の経路(OAuth / ユーザートークン) | 可     | `userApproved: true` のときだけ          |
  | MCP のエージェント経路                   | 可     | 不可(昇格させたい知見は報告で提案させる) |
  | MCP のエージェント経路(ナレッジの委任)   | 可     | 代理ユーザーもボードに書き込めるとき     |

  `userApproved` は AI の自己申告で、ユーザーの明示的な指示・同意があるときだけ付けるよう description で伝える。
  強制ではなく、AI に意図して判断させるための歯止め。誰がどの経路で書いたかは履歴に残る

- 上限: 名前60文字(kebab-case・ボード内で一意)、説明150文字(改行なし)、本文はメモリ4000文字・ナレッジ20000文字。
  件数はボードあたりメモリ200件・ナレッジ100件(`BOARD_MEMORY_MAX_COUNT` / `BOARD_KNOWLEDGE_MAX_COUNT`)
- 優先度は ユーザーの指示 > チケット > boardContext > ナレッジ > メモリ。保存の規則(重複を作らず更新する・1件1テーマ・
  チケット固有の経緯や秘密情報を保存しない)は `save_board_note` の description で伝える
- 残し先の振り分けは instructions と `save_board_note` の description で伝える
  ([mcp-server-internals.md](mcp-server-internals.md#届く文言))

  | 得た情報                                                     | 残し先                                                       |
  | ------------------------------------------------------------ | ------------------------------------------------------------ |
  | 個人の好み、自分のマシン・環境に固有のこと(パス・ポートなど) | クライアント自身のメモリ(ボードノートには入れない)           |
  | メンバーの誰もが、どの環境でも使える知見                     | メモリ                                                       |
  | 利用者に覚えておくよう頼まれた、ボード全体の決めごと・手順   | ナレッジ(`userApproved: true`)                               |
  | 確かめられたメモリ、確認・調査で得た残しておくべき情報       | ナレッジにするかを利用者に提案する(エージェントは報告で提案) |

データの持ち方と履歴は [mcp-server-internals.md](mcp-server-internals.md#ボードノート) を参照。

### マージによる自動完了の設定

`get_board` / `get_ticket` は、マージで自動完了する provider があれば `mergeCompletion` を返す
(例: `{ "github": { "criteriaCheck": "checkedOrReported" } }`)。自動完了がオンの provider だけを載せ、1つも無ければ項目ごと載せない。

- `criteriaCheck` は完了にする前の受け入れ条件の判定(`none` / `checkedOrReported` / `checked`)。
  未達が残るとマージしても完了にならない([git-integration.md](../admin/git-integration.md#連携のオプション))
- `get_ticket` では `boardContext` と同じく、ボードのメンバーでない承認者には載せない
- `create_ticket` / `update_ticket` の `acceptanceCriteria` の description で、マージ後に残る作業も条件に入れるよう伝えている

### チケットテンプレート

ボード設定の「チケットテンプレート」(1ボード20件まで)は、本文・受け入れ条件・タグ・優先度の雛形で、`get_board` の応答に一覧が載る。
`create_ticket` の `templateId` にテンプレートの ID か名前を渡すと、明示した項目を優先し、省略した項目だけをテンプレートで埋めて作成する。
既定値・エラー・紐付けの扱いは [mcp-server-internals.md](mcp-server-internals.md#チケットテンプレート) を参照。

## イベントの購読(MCP Events)

ツールではなく MCP Events 拡張(`io.modelcontextprotocol/events`)のメソッドで、チケットで起きたことを購読できる。
poll / push はプロトコル 2026-07-28 の接続でだけ提供する。webhook は `MCP_EVENTS_WEBHOOK_ENABLED=true` のときだけで、2025 系の接続でも使える。
トークンの種類(OAuth / ユーザーの MCP トークン / エージェントトークン)は問わない。
仕組みは [mcp-server-internals.md](mcp-server-internals.md#チケットのイベントmcp-events) を参照。

| メソッド             | 内容                                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| `events/list`        | イベント型 `ticket.activity` を、この接続で使える配信(`poll` / `push` / `webhook`)と一緒に返す |
| `events/poll`        | カーソルより後のイベントを返す。既定 50 件・上限 100 件、推奨間隔 15 秒                        |
| `events/stream`      | イベントを SSE で流し続ける(heartbeat 10〜60 秒、1 本 1 時間、1 人 10 本)                      |
| `events/subscribe`   | webhook の購読を始める・更新する。期限は 5 分〜24 時間(既定 24 時間)、1 人 50 件               |
| `events/unsubscribe` | webhook の購読を終える。無くても成功にする                                                     |

### webhook の入力と応答

`events/subscribe` は、共通の `name` / `arguments` / `cursor` / `maxAgeMs` に次を足す。

| 名前              | 内容                                                               |
| ----------------- | ------------------------------------------------------------------ |
| `delivery.mode`   | `webhook` だけ                                                     |
| `delivery.url`    | `https` の URL。資格情報とフラグメントは不可                       |
| `delivery.secret` | 署名の鍵。`whsec_` に続けて 24〜64 バイトの base64                 |
| `ttlMs`           | 希望する期限。範囲の外は丸める。`null`(無期限)にも有限の期限を返す |

- 応答は `id` / `refreshBefore`(この時刻までに同じ内容で呼び直す)/ `cursor` / `truncated`
- 同じ利用者・URL・`name`・`arguments` なら同じ購読で、呼び直すと更新になる。更新では渡した `cursor` を使わず、サーバーが進めた位置から続ける
- `truncated: true` は、`cursor` が古すぎたか、前の更新のあとに送れず飛ばしたイベントがあることを表す
- 新しい購読では、URL へ `{ "type": "verification", "challenge": "…" }` を送り、同じ `challenge` を JSON で返すことを確かめる
- 配送は 1 要求に 1 件で、body は poll と同じ形に `cursor` を足したもの。`webhook-id` と body の `eventId` は同じ値で、再送でも変わらない(重複の判定に使う)。
  署名は [Standard Webhooks](https://www.standardwebhooks.com/)、購読の ID は `X-MCP-Subscription-Id` ヘッダーに載る
- 権限を失うと `{ "type": "terminated", "error": … }` を 1 回送って終える。`gap` は送らない

### 引数(`arguments`)

| 名前           | 型       | 内容                                                                                                                                                                   |
| -------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boardId`      | string   | ボード ID またはボードキー。省略し `ticketId` も無ければ、メンバーになっているボード(アーカイブ済みを除く)。承認者として見られるだけのチケットは `ticketId` で指定する |
| `ticketId`     | string   | 表示ID(例: `ABC-42`)またはチケット ID。そのチケットだけ                                                                                                                |
| `kinds`        | string[] | `created` / `status_changed` / `assignee_changed` / `agent_state_changed` / `commented`                                                                                |
| `assignedToMe` | boolean  | 今の担当が自分のチケットだけ                                                                                                                                           |
| `mentionsMe`   | boolean  | 自分宛てのメンションを含むコメントだけ(他の種類は届かない)                                                                                                             |
| `includeOwn`   | boolean  | 自分が起こしたことも届ける。既定は届けない(自分の投稿で自分が起こされないように)                                                                                       |

### データ(`data`)

本文・件名は含めない。中身は `get_ticket` で読む(利用者が書いた文字列を配らないことで、イベントを経由したプロンプトインジェクションの入口を作らない)。

| 名前               | 内容                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| `kind`             | 上の種類                                                                                                    |
| `ticketId`         | 表示ID                                                                                                      |
| `boardKey`         | ボードキー                                                                                                  |
| `actor`            | `{ id, isAgent }`。マージによる完了・時間切れなど自動のものは null                                          |
| `from`             | 変更前。状態・処理状態は値、担当はユーザー ID(`created` / `commented` には無い)                             |
| `to`               | 変更後。`created` では作成時の状態                                                                          |
| `awaitingDecision` | `agent_state_changed` で `planned` に移ったときの判断待ちの有無。項目の追加前に記録したイベントでは省略する |
| `comment`          | `commented` だけ。`{ id, type: plan / report / announcement / comment, mentionsYou }`                       |

- 判断待ち(エージェントが利用者の返信を待っている)は、`agent_state_changed` の `awaitingDecision` が `true` のもの
- 着手・完了は `status_changed` の `to` が `doing` / `done` のもの

### エラー

| コード   | 名前                    | 場面                                                                                                                                             |
| -------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `-32602` | `InvalidParams`         | 引数・カーソルの誤り                                                                                                                             |
| `-32023` | `NotFound`              | `ticket.activity` 以外のイベント名                                                                                                               |
| `-32024` | `Forbidden`             | アクセスできない(存在しない)ボード・チケット。push は `terminated`。webhook は購読のときだけ返し、続いている購読は `terminated` で終える         |
| `-32025` | `ResourceExhausted`     | `events/stream` の同時本数、webhook の購読の数・送信先の確認の回数の上限                                                                         |
| `-32026` | `Unsupported`           | `delivery.mode` が `webhook` 以外                                                                                                                |
| `-32027` | `CallbackEndpointError` | webhook の送信先を確かめられない。`data.reason` に `connection_refused` / `timeout` / `tls_error` / `http_4xx` / `http_5xx` / `challenge_failed` |
| `-32020` | -                       | `Mcp-Name` ヘッダーが無い・`params.name` と違う(SDK が HTTP 400 で返す)                                                                          |

## Wiki

AI から Wiki のページを探して読み、書けるようにする6ツール。人の経路もエージェントも使え、
権限はスペースの割り当て(直接・グループ・ボード経由)で決まる(画面と同じ)。everyone のスペースは全ログインユーザーが閲覧でき、editor 以上の割り当てがあれば編集もできる。
エージェントのユーザーも全ログインユーザーに含めるので、担当ボードに割り当てていない everyone のスペースも `search_wiki` / `get_wiki_page` で読める。
everyone は全員に公開する文書として作るものなので、エージェントだけを外すことはしない(読ませたくない文書は restricted のスペースに置く)。
スペースの作成・設定・割り当て、タグの作成・管理、テンプレートの管理、版の閲覧・差分・削除・版の内容へ戻す、削除済みページの復元、アナウンスの Slack 通知は画面で行う([permissions.md](permissions.md#wiki))。

| ツール             | 用途                                                                                                                          | 入力                                                                                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_wiki_spaces` | 閲覧できるスペースの一覧(キー・名前・説明・公開範囲・区分・自分のロール・書き込めるか)                                        | `includeArchived`(任意)                                                                                                                               |
| `get_wiki_tree`    | スペースのページの階層(ref・タイトル・タグだけ。本文なし)と、書けるならページテンプレートの名前と種類                         | `space` / `root` / `depth`                                                                                                                            |
| `search_wiki`      | 閲覧できるページを検索し、ref・タイトル・パンくず・タグ・一致箇所の抜粋を返す                                                 | `keyword` / `space` / `tags` / `limit`                                                                                                                |
| `get_wiki_page`    | ページを読む(種類・本文・パンくず・子ページ・タグ・`updatedAt`・貼られた添付のキー・設計書の警告)。`section` で節だけを読める | `ref` / `section`                                                                                                                                     |
| `save_wiki_page`   | `ref` が無ければ作成、あれば渡した項目だけを更新する。`edits` で部分更新、`parent` / `position` で移動する                    | `ref` / `space` / `title` / `content` / `type` / `template` / `edits` / `parent` / `position` / `tags` / `expectedUpdatedAt` / `ticketId` / `message` |
| `delete_wiki_page` | ページを削除する。子孫を持つページは `recursive: true` のときだけ配下ごと消す(エージェントは委任されたときだけ)               | `ref` / `recursive` / `ticketId`                                                                                                                      |

- ページは `ref`(`<スペースキー>/<番号>`、例: `DOCS/12`)で指定する。番号はスペース内の連番で、改名や移動では変わらない。
  キーは大文字小文字を問わない
- `get_ticket` / `get_board` / `get_agent_task` の応答に、ボードに割り当てられたスペースのうち閲覧できてアーカイブされていないものを
  `wikiSpaces`(`key` / `name` / `description` / `type` / `canWrite`)として載せる。0件なら項目ごと省く。
  `boardContext` と同じく、ボードのメンバーでない承認者には載せない
- `section` は見出しの文字列(先頭の `#` は不要。大文字小文字を問わない)。最初に一致した見出しから、同じか浅いレベルの次の見出しの手前まで
  (子見出しを含む)を返す。ATX 形式(`#`〜`######`)だけを見て、コードブロック内の `#` と、設計書の先頭の front matter の中の `#`(YAML のコメント)は見出しにしない。
  見つからなければ見出しの一覧を添えたエラーにする
- 設計書(`type: design_doc`)の書式に問題があれば、`get_wiki_page` と `save_wiki_page` の結果に `warnings`(`[{ line, message }]`)を含める。
  画面のビューアが本文の上に出す警告を、AI が読み取りや保存の直後に直せるようにするため([仕組みと画面との差](wiki-internals.md#設計書))
  - `line` は 1 始まり、`message` は英語。20 件まで返し、残りは件数だけを `warningsOmitted` に入れる。警告の無い設計書と通常のページでは、どちらも項目ごと省く
  - 検査が時間切れなどで動かなかったときは `warningsUnavailable: true` を返し、警告が無いのと区別できるようにする
  - `get_wiki_page` の `line` は、返した `content` の行番号。`section` を指定したときは、その節にある警告だけを返し、節の見出しの行を 1 とする。CRLF・LF・単独の CR はそれぞれ 1 回の改行として数え、節の本文では元の改行を保つ
  - `save_wiki_page` は、作成と、`content` / `edits` / `type` を渡した更新で、保存した本文を検査して返す(`line` は本文全体の行番号)。
    警告があっても、検査できなくても保存は成功する。タイトル・タグ・移動だけの更新では返さない
- `get_wiki_tree` は兄弟の並び順の入れ子で返す。`root` を渡すとその子孫だけ(`root` 自身は `root` 項目に分ける)、
  `depth` を渡すとその段数まで返し、それより深い子は `childCount` だけを返す。
  アナウンス用スペースでは、作成日時の新しい順の平らな一覧(`ref` / `title` / `tags` / `createdAt`)を新しいものから 200 件(`MAX_WIKI_ANNOUNCEMENT_TREE`)まで返し、`space.type` に `announcement` を添える。
  `totalPages` は総件数で、上限で打ち切ったときは `limitReached: true` を付ける(古いものは `search_wiki` で探す)。`depth` は使わず、`root` を渡すと入力不正にする。
  書けるスペースにページテンプレートがあれば、`templates`(`[{ name, type }]`、表示順)を添える(0件か書けなければ項目ごと省く)
- `search_wiki` の条件と並び順は画面の検索と同じ(全語の AND、タイトル一致 → 更新日時の新しい順)。`keyword` か `tags` のどちらかが要る。
  `tags` はどれかを持つページに絞り、タグ名は `keyword` でのタグ名の照合と同じく大文字小文字を問わない。
  `limit` の件数(既定20、最大50)まで返したときは `limitReached: true` を付ける
- `save_wiki_page`
  - 作成は `space` と `title` が必須。`parent`(同じスペースのページの ref)・`position`・`tags` も同じトランザクションで反映する
  - 作成で `template`(`get_wiki_tree` の `templates` の名前)を渡すと、省いた `title` / `content` / `type` をテンプレートで埋める(渡したものが優先。画面と共通の `applyWikiTemplateToPage`)。
    テンプレートの `{{date}}` / `{{month}}` / `{{user}}` は画面と同じく作成者の設定で置き換える(明示した `title` / `content` は置き換えない)。テンプレートにタイトルが無ければ `title` が要る。
    テンプレートから採った項目が置き換えた結果で最大長を超えたら `WIKI_TEMPLATE_TOO_LONG`(明示した `title` / `content` で置き換える項目の長さは見ない)。
    無い名前は既存のテンプレート名を添えたエラーにする。更新(`ref` あり)では受け付けない
  - 更新で `content` を渡すと本文を丸ごと置き換え、`edits`(`[{ oldText, newText }]`、50件まで)を渡すと順に置き換える。
    `oldText` は本文にちょうど1回だけ現れなければならず、0回・複数回なら何番目の edit かを書いたエラーにする(2件見つかった時点で数えるのをやめ、件数は書かない)。`content` と同時には渡せない
  - `edits` はロックを取った後に読んだ今の本文へ当てる。`expectedUpdatedAt` が無くても、ページを引いた時点の `updatedAt` で楽観ロックをかける
    (読んでから書くまでの他の人の更新を消さない)。`expectedUpdatedAt` が日時として読めなければ、`content` のときと同じく競合ではなく入力不正にする
  - `updatedAt` が進むのはタイトル・本文・種類・タグの保存と復元だけで、移動・並べ替えでは進まない(移動した後も、移動前に読んだ `updatedAt` で保存できる)
  - `parent`(`null` でスペース直下)・`position`(兄弟の中の位置、1始まり)で移動する。別のスペースへは移せない。
    `position` だけなら今の親のまま並べ替え、親を変えて `position` を省くと末尾へ置く。今と同じ親を `position` なしで渡しても動かさない。
    内容と移動を一度に渡すと、1 つのトランザクションで内容を更新してから移動する(`saveWikiPage`)。移動が失敗すれば内容も保存しない
  - `type` はページの種類(`page` / `design_doc`)。作成で省くと、`content` の先頭の front matter に `type: design_doc` があれば `design_doc`、
    無ければ `page` にする(markdown-design-doc スキルが書いた設計書をそのまま保存できるように)。更新で省くと種類は変えない。
    更新では本文から種類を推定しない(画面で通常に戻したページを、AI の本文の書き換えで設計書へ戻さないため)。
    本文を空で設計書を作ったとき・更新で本文を渡さずに種類だけを設計書へ変えて本文に front matter が無いときは、最小の front matter(`type: design_doc` とタイトル)を先頭に入れる(本文を渡したときはそのまま使う)
  - description で、markdown-design-doc スキルで書くよう促し、このサーバーが MCP スキル(`skill://markdown-design-doc/SKILL.md`)として配っていることを添える。
    人の経路では、ホストがスキルを読み込まなければ `get_skill_install_guide` で入れられることを利用者に提案させる
  - 設計書スペース(区分 `type` が `design_doc`)では、作成で `type` を省くと本文によらず `design_doc` にする。
    `type: page` での作成・更新は `WIKI_PAGE_TYPE_NOT_ALLOWED` のエラーにする(区分は作成後に変わらない)
  - アナウンス用スペース(区分 `type` が `announcement`)はページが平らで、並びは作成日時で決まる。
    作成での `parent`(null 以外)・`position` と、更新での `parent` / `position`(移動)は `WIKI_ANNOUNCEMENT_FLAT`、`type: design_doc` は `WIKI_PAGE_TYPE_NOT_ALLOWED` のエラーにする。
    内容と移動を一度に渡したときも、同じトランザクションで弾くので内容だけが保存された状態は残らない
  - `tags` はページのタグを丸ごと置き換える。スペースに既にあるタグの**名前**で渡し、無い名前は作らずに既存のタグ名を添えたエラーにする
    (AI に表記ゆれのタグを増やさせない)
  - 応答は `result`(`created` / `updated` / `moved` / `updated+moved` / `unchanged`)・`ref`・`url`・`updatedAt` と、設計書に警告があれば `warnings` / `warningsOmitted`(検査できなければ `warningsUnavailable`)
- `ticketId` を渡すと、どのチケットの対応中に書いたかが版に残る(閲覧できるチケットのみ)。書き込みの経路は版に `mcp` として残る(画面での見せ方は [wiki-internals.md](wiki-internals.md#版))
- `save_wiki_page` の `message` は版に残すコミットメッセージ(任意、200文字まで。前後の空白は除き、空なら付けない)。
  作成と、タイトル・本文・種類・タグの更新の版に残る(移動だけでは残らない)。付けた版は連続保存のまとめの対象にしない
- 削除は論理削除で、削除したページは一覧・検索・取得から消える。保持期間(`WIKI_REVISION_RETENTION_DAYS`)の間は画面(スペースのトップの「削除済みのページ」)から復元でき、過ぎると自動メンテナンスで物理削除される
- エージェントが `recursive: true` を使えるのは、`wikiRecursiveDelete` を委任され、エージェントと代理ユーザーの両方がスペースに書き込めるときだけ。
  委任が無い場合は入力スキーマで拒否し、配下削除は報告での提案を案内する。書き込み時の再確認で委任の解除を検出した場合や、代理ユーザーがスペースに書き込めない場合は `WIKI_AGENT_RECURSIVE_DELETE_DENIED` を返す。
  配下の無いページは、エージェントにスペースへの書き込み権限があれば1ページずつ削除できる
- エラーは `errorType` 付きで返す。`WIKI_PAGE_CONFLICT`(読んだ後に更新された)/ `WIKI_PAGE_HAS_CHILDREN`(子孫があり `recursive` が無い)/
  `WIKI_PAGE_TOO_DEEP`(深さの上限10を超える)/ `WIKI_PAGE_INVALID_PARENT`(自分自身・子孫の下へは移せない)

instructions には `wikiSpaces` の読み方(関係する文書を `search_wiki` / `get_wiki_page` で探して読む)だけを載せ、
書き込みの作法(読んだ `updatedAt` を `expectedUpdatedAt` に渡す・部分修正は `edits` にする・利用者の依頼か同意があるときだけ書く)は
`save_wiki_page` の description で伝える([mcp-server-internals.md](mcp-server-internals.md#届く文言))。

## スキルの配信(MCP Skills)

ツールではなく MCP の Skills 拡張([SEP-2640](https://modelcontextprotocol.io/seps/2640-skills-extension)、`io.modelcontextprotocol/skills`)で、
`get_skill_install_guide` と同じ同梱のスキル(今は markdown-design-doc)を配る。対応ホストは利用者がファイルを置かなくても、
スキルの名前と説明をモデルに見せ、使うときに `SKILL.md` を読み込む。

- 接続の種類(OAuth / ユーザーの MCP トークン / エージェントトークン)とプロトコル(2025 系 / 2026-07-28)を問わず出す。読み取りだけで、書き込みは無い
- capability は `extensions["io.modelcontextprotocol/skills"]: { directoryRead: true }`。あわせて `resources`(`listChanged: false`)を出す
- 使うメソッド

  | メソッド                   | 内容                                                                                                                                                          |
  | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `skills/list`              | スキルの一覧。`uri`(`skill://markdown-design-doc/SKILL.md`)・front matter(`name` / `description` / `metadata`)・全ファイルの `uri` / `digest`(sha256)/ `size` |
  | `skills/get`               | `SKILL.md` の URI を指定して 1 件                                                                                                                             |
  | `resources/read`           | `skill://markdown-design-doc/<path>` のファイルの本文(`/api/skills/markdown-design-doc/<path>` と同じ)                                                        |
  | `resources/directory/read` | スキルのフォルダの直下の一覧                                                                                                                                  |

- 2026-07-28 の応答には `tools/list` と同じキャッシュ指定(`ttlMs: 300000` / `cacheScope: private`)を載せる
- 仕組み(読み込み・失敗時の扱い)は [mcp-server-internals.md](mcp-server-internals.md#スキルの配信mcp-skills) を参照
- Skills 拡張に対応していないクライアント(Codex・Cursor など)向けに、`get_skill_install_guide` と `/api/skills` は残す

## 画面(MCP Apps)

MCP Apps 拡張(`io.modelcontextprotocol/ui`)に対応したクライアントでは、`get_ticket` の結果をカード、`search_tickets` の結果を一覧、
`get_wiki_page` の結果を Wiki のページ、`show_board` の結果をかんばんとして、チャットの中の画面で表示する。
対応していないクライアントでは何も変わらない(結果は同じ JSON のテキスト)。

| ツール           | 画面(UI リソース)               | 画面からの呼び出し |
| ---------------- | ------------------------------- | ------------------ |
| `get_ticket`     | `ui://devuntu/ticket/<版>.html` | できる             |
| `search_tickets` | `ui://devuntu/ticket/<版>.html` | できる             |
| `get_wiki_page`  | `ui://devuntu/wiki/<版>.html`   | できる             |
| `show_board`     | `ui://devuntu/board/<版>.html`  | できる             |
| `get_view_image` | なし(本文の画像を読むのに使う)  | できる(画面だけ)   |
| それ以外         | なし                            | できない(AI だけ)  |

- プロトコル 2026-07-28 の人間の経路(OAuth / ユーザーの MCP トークン)でだけ出す。2025 系とエージェントの接続ではツールの定義も変わらず、`show_board` と `get_view_image` も出さない
- capability は `extensions["io.modelcontextprotocol/ui"]: {}`。画面からの呼び出しの可否は、各ツールの `_meta.ui.visibility` で伝える
- 画面は参照だけで、書き込みのツールは呼べない。権限の判定は AI からの呼び出しと同じ。
  チケットの変更は、カードのボタンから依頼の文をチャットに渡し、AI に `update_ticket` などで行ってもらう
- `show_board` はボードを閲覧できれば使え、入力は `boardId`(ID かキー)だけ。列ごとに 20 件まで(完了は末尾の側、ほかは先頭の側)のチケットと全体の件数(`total`)を返す。
  列の順・並び・完了の表示期間(30 日)は Devuntu のかんばんと同じ。`get_board` に画面を付けないのは、AI がチケットを作る前の下調べで呼ぶため
- `get_view_image` の中身と権限の判定は `get_image` と同じで、[回数の枠](#制限)だけが違う(入力は `image` だけ)。
  MCP Apps に対応していないクライアントでは AI の一覧にも出うるので、説明で `get_image` を使うよう案内する
- 仕組みは [mcp-server-internals.md](mcp-server-internals.md#画面の配信mcp-apps) を参照

## スキルのインストール

`get_skill_install_guide` は、AI ツールのスキル([Agent Skills](https://agentskills.io/))を利用者のマシンへ入れる手順を返す。
今は Wiki の設計書ページの記法を教える markdown-design-doc だけを扱う(`skill` は列挙値なので、増やすときは `src/lib/ai-skill.ts` の `SKILL_NAMES` と `AI_SKILLS` に足す)。
手順の本文と配布は `src/lib/ai-skill.ts`、ツールの登録は `src/lib/mcp/mcp-skill.ts`。

- スキルの本体は依存パッケージに同梱されたものを使う。markdown-design-doc は `markdown-design-doc-viewer-embed/skill` の `agentSkill`
  (`name` / `revision` / `files`)で、Wiki の表示に使っている embed と常に同じ版になる
- ファイルは Devuntu が `/api/skills/<name>/<path>` で認証なしに配信し(公開物で秘密を含まないため)、AI ツールは手順の
  `curl`(Windows は `Invoke-WebRequest`)でそこから取得する。Devuntu もクライアントもインターネットに出ないので、閉じた環境でも入れられる。
  配信するのは `files` のキーと完全一致したパスだけ。手順の URL には手順を作ったときの `?revision=` を付け、今の版と違えば 409 にする
  (手順の取得後や取得の途中でサーバーが更新されても、違う版のファイルが混ざったスキルを入れさせない。AI には手順を取り直させる)。
  あわせて `Cache-Control: no-cache` にする
- 既に入っているコピーは、SKILL.md の front matter の `metadata.revision`(引用符付きの文字列なので整数として比べさせる)で新旧を判定させる。
  同じでファイルがそろっていれば何もしない、大きい(新しい)ものは置き換えない、小さい・無いものは利用者に確かめてから置き換える
- 入れる場所(Claude Code / Codex / OpenCode のユーザー全体かプロジェクトか)は AI に利用者へ確かめさせる
- 手順は失敗したら止まり(`set -e` / `$ErrorActionPreference = 'Stop'`)、スキルのフォルダの中の一時フォルダ(`.<name>-XXXXXX`)に
  すべてのファイルを取得して `SKILL.md` を確かめてから、既存のフォルダと入れ替える。同じファイルシステム内の名前の付け替えなので途中で欠けず、
  入れ替えに失敗したら既存のフォルダを戻す。戻すのにも失敗したら、退避した既存のフォルダ(`<一時フォルダ>/old`)は消さずに残し、
  その場所を AI から利用者へ伝えさせる。取得に失敗しても入っていたスキルは消えない
- PowerShell では、フォルダ名の `[` `]` がワイルドカードとして解釈されないよう、`Test-Path` / `Move-Item` / `Remove-Item` は `-LiteralPath` で、
  フォルダの作成は `[IO.Directory]::CreateDirectory` で行う。Windows PowerShell 5.1 の `Invoke-WebRequest -OutFile` はリテラルを指定できないので、
  取得した内容を `[IO.File]::WriteAllBytes` で書く
- ファイルを書けないクライアント(claude.ai など)にだけ、配布元の GitHub リリースの `markdown-design-doc-skill.zip` を案内する。
  URL は `releases/latest` ではなく embed のバージョンのタグに固定する(同じリポジトリの Desktop app のリリースが Latest になると
  `latest/download` の zip が見つからないため)。embed を上げるときは、そのタグのリリースに zip があることを確かめる
- エージェントの経路には出さない(入れる場所を確かめる相手がいないため)。`save_wiki_page` の description も、人の経路でだけ
  スキルが無ければこのツールで入れられることを利用者へ提案させる。エージェントには [Skills 拡張](#スキルの配信mcp-skills)で配る
- description で、Skills 拡張でも配っていること(ホストがこのサーバーのスキルを一覧に出していれば入れなくてよいこと)を伝える

## 画像の添付

チケット本文・コメント・Wiki ページへ画像を貼るには、まず画像を保存して `/api/upload/<キー>.webp` を受け取り、
その URL を `![説明](URL)` の Markdown 記法で `content` に書く。本文の更新は既存のチケット系・Wiki のツールで行うので、
画像専用の投稿ツールは無い。生の `<img>` タグは表示時に除去されるため使えない。

| ツール                      | 用途                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `create_image_upload_token` | 使い捨てのアップロードURLとトークンを発行する。ファイルを送る主経路                  |
| `upload_image`              | base64 を直接渡す。シェルを実行できないクライアント向けの退避手段                    |
| `get_image`                 | 保存済みの画像を取得して画像として返す。貼られたスクリーンショットを見たいときに使う |

添付先は `ticketId`(表示IDでも可)・`boardId`(ボードキーでも可)・`wikiPage`(Wiki ページの ref)の**どれか1つ**で指定する。省略はできない。
作成前のページには添付できないので、先に `save_wiki_page` で作ってから添付する。
添付先ごとに求める権限と、省略させない理由は [mcp-server-internals.md](mcp-server-internals.md#画像の添付) を参照。

### ファイルを直接送る(推奨)

`create_image_upload_token` が返す curl をそのまま実行し、返った URL を本文へ書く。

```sh
curl -sS -X POST <BETTER_AUTH_URL>/api/upload \
  -H "Authorization: Bearer <発行されたトークン>" \
  -F "file=@./shot.png"
# => {"url":"/api/upload/019e....webp"}
```

### base64 で送る

`upload_image` は画像の base64 をツールの引数として渡す。モデルがその文字列を生成することになり
コンテキストを激しく消費するので、ファイルのパスが分かる場合は使わないこと。data は 512KB まで。

### 制限

- 画像は 5MB まで、形式は JPEG / PNG / WebP / GIF。形式は申告された Content-Type ではなく実データで判定する
- 保存時に長辺 2000px の webp へ変換する。`get_image` は既定で長辺 1024px まで縮めて返す(`maxSize` で変更可)
- 画像の取得は利用者ごとに、`get_image` が 1 分 30 回、画面が使う `get_view_image` が 1 分 60 回まで
- アップロードトークンは `/api/upload` 専用で、有効期限は10分・1回限り(詳細は [mcp-server-internals.md](mcp-server-internals.md#画像の添付))。アーカイブ済みのボード・スペースへは添付できない
- Wiki スペースへの添付を読めるのは、そのスペースを閲覧できる人
- 添付を読めるのは貼り付け先ボードのメンバーと、その添付を本文・コメントで参照しているチケットの担当エージェントの承認者。
  本文の保存時に付け替わるのは、**自分がアップロードした添付のうち、まだどの本文からも使われていないもの**だけ。
  既に別のボードの本文で使っている画像を貼り直しても付け替えは起きないので(元の本文が読めなくなるため)、
  その画像は貼り直した先では元のボードのメンバーにしか見えない

## ファイルの添付

画像以外のファイル(ログ・PDF・アーカイブなど)は、変換せずにそのまま保存し、`[ファイル名](/api/upload/<キー>)` の
Markdown のリンクとして `content` に書く。キーの拡張子は元のファイル名のもの(英数字10文字に収まらなければ `bin`)。

| ツール                     | 用途                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| `create_file_upload_token` | 使い捨てのアップロードURLとトークンを発行する。添付先の指定と権限は `create_image_upload_token` と同じ |
| `get_file`                 | 保存済みのファイルを読む。テキストなら中身を返し、それ以外はダウンロード用の curl を返す               |

```sh
curl -sS -X POST "<BETTER_AUTH_URL>/api/upload?kind=file" \
  -H "Authorization: Bearer <発行されたトークン>" \
  -F "file=@./build.log"
# => {"url":"/api/upload/019e....log"}
```

- クエリの `kind=file` を付けないと画像として扱われ、画像以外は弾かれる。トークンは画像と共通(種類はクエリで決まる。ボディを読む前に上限を決めるため、フォームではなくクエリで渡す)
- 上限は `ATTACHMENT_MAX_SIZE_MB`(既定 10MB)。`create_file_upload_token` の返り値の `maxSizeMb` に入る
- `get_file` は、256KB 以下で UTF-8 として読めて NUL を含まないものを `text` として返す。
  それ以外は名前・サイズ・形式と、そのファイル専用のダウンロードトークン(有効期限10分。期限内は何度でも使える)の curl を返す

```sh
curl -sS -o ./build.log <BETTER_AUTH_URL>/api/upload/019e....log \
  -H "Authorization: Bearer <get_file が返したトークン>"
```

- ダウンロードトークンは対象のキーの配信URLを `aud` に持つので、別のファイルやアップロードには使えない。
  閲覧権限はトークンに含めず、使うたびに配信APIが確かめる
- 配信時、画像(JPEG / PNG / WebP / GIF)以外は `Content-Disposition: attachment` と `Content-Security-Policy: sandbox` を付けてダウンロードさせる。
  HTML・SVG・XML(`+xml` を含む)・JavaScript など、ブラウザが文書やスクリプトとして解釈しうる形式は保存時に `application/octet-stream` にする
- `get_image` に画像以外のキーを渡すとエラーになる(`get_file` を使う)
