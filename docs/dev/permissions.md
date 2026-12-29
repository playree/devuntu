---
type: design_doc
title: 権限マトリクス(開発者向け)
updated: 2026-12-29
---

# 権限マトリクス(開発者向け)

ボード・チケット・Wiki・エージェント・管理機能の操作ごとに、誰がどの経路でできるかをまとめる。
画面のパスとアクセス制御は [screens.md](screens.md)、MCP ツールの仕様は [mcp-tools.md](mcp-tools.md)、
利用者向けの役割の説明は [getting-started.md](../guide/getting-started.md#役割と権限) を参照。
権限を変えたら、このページも更新する。

## 経路と凡例

| 列                 | 意味                                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 人(画面)           | 人がブラウザから Server Action・API を使う                                                                                                                                                 |
| 人(MCP)            | 人が OAuth または個人トークン(PAT)で MCP を使う。両者の権限は同じ。読み取り専用の PAT では、この列のうち読み取りのツールだけを使える([仕組み](mcp-server-internals.md#読み取り専用の接続)) |
| エージェント       | エージェントのトークンで MCP と `/api/agent/*` を使う。エージェントは Web にサインインできない(`src/lib/auth/auth.ts`)                                                                     |
| エージェント(代理) | 管理者がエージェントに代理ユーザーと権限(機能グループ)を付けたとき。[代理での委任](#エージェントの代理での委任)を参照                                                                      |

| 記号     | 意味                                                                                          |
| -------- | --------------------------------------------------------------------------------------------- |
| M        | ボードのメンバー(直接 `BoardMember` またはグループ経由 `BoardGroup`)。ロールは owner / member |
| O        | ボードの owner                                                                                |
| A        | 管理者(`role === 'admin'`)                                                                    |
| 未arch   | ボードまたはスペースがアーカイブされていない                                                  |
| 承認者   | チケットの担当エージェントの承認者(`AgentApprover` / `AgentApproverGroup`)                    |
| V / W    | Wiki スペースの閲覧(viewer 以上)/ 書き込み(editor 以上かつ未arch)                             |
| SM       | Wiki スペースの管理(スペースの owner または A。アーカイブは見ない)                            |
| 画面のみ | MCP のツールが無い                                                                            |
| ×        | その経路にツールはあるが使えない、またはツールを出していない                                  |
| 同左     | 左の列と同じ条件                                                                              |

## 判定の基本

- ボードの権限は `assertBoardAccess`(`src/lib/board/board-access.ts`)の 3 段階
  - view: M。アーカイブ済みも可
  - write: M かつ未arch
  - manage: O または A。A はメンバーでないボードでも通る。アーカイブは見ない
- チームボード限定の操作は `assertTeamBoard`。プライベートボードの boardContext・テンプレートは所有者本人だけ(A も不可。`assertBoardContentManageable`)
- チケットの権限は `evaluateTicketAccess`(`src/lib/ticket/ticket-permission.ts`)
  - view: M または承認者
  - edit: M かつ未arch
  - delete: edit かつ(O または作成者)
  - agentMode: 承認者かつ未arch(ボードの権限とは独立。承認者はメンバーでなくてよい)
- MCP だけの追加の制限(`ticket-permission.ts`)
  - `canMcpUpdateTicket`: member は他人が担当のチケットを更新できない(owner・未割り当て・自分の担当は可)
  - `canMcpDeleteTicket`: チケットの削除は作成者だけ(O でも他人が作ったものは不可)
- Wiki の権限は `evaluateWikiAccess`(`src/lib/wiki/wiki-rule.ts`)。ロールは直接・グループ・ボード経由のうち最も強いもの。
  公開範囲が everyone のスペースは、割り当てが無くても全ログインユーザー(エージェントを含む)が viewer になる
- MCP で人に `userApproved: true` を求める操作(boardContext の変更・ナレッジ・アナウンス)は、
  AI が人の確認を取ったことの申告。エージェントの経路では代理の権限がこの承認の代わりになる

## ボード

| 操作                             | 人(画面)                                                      | 人(MCP)                                                                                | エージェント | エージェント(代理)                                | 判定                                                |
| -------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------- | --------------------------------------------------- |
| 一覧・詳細・かんばん             | M(A も参加しているものだけ)                                   | `list_boards` / `get_board`                                                            | 同左         | 同左                                              | `listAccessibleBoards` / `assertBoardAccess`        |
| MCP Apps のかんばん              | ―                                                             | `show_board`(2026-07-28 の MCP Apps 画面を出す接続のみ。閲覧条件は `get_board` と同じ) | ×            | ×                                                 | `mcp-server.ts` / `assertBoardAccess`               |
| チームボードの作成               | 全員(作成者が O)                                              | `create_board`。boardContext・初期タグも同時に作れる                                   | ×            | ボード作成: 代理ユーザーとエージェントの両方が O  | `createTeamBoard`(`board.ts`)                       |
| プライベートボードの作成         | 画面を開いたときに自動で作る                                  | ―                                                                                      | ―            | ―                                                 | `ensurePrivateBoard`                                |
| 名前・説明                       | manage(チームのみ。アーカイブ中も可)                          | `update_board`                                                                         | ×            | ボード設定: 代理ユーザーが O                      | `patchBoardSettings`(`board-setting.ts`)            |
| boardContext(AI向けコンテキスト) | manage(プライベートは本人のみ。アーカイブ中も可)              | `update_board` + `userApproved`。作成時は不要                                          | ×(読むだけ)  | ボード設定: 代理ユーザーが O(`userApproved` 不要) | `assertBoardContentManageable`                      |
| キー                             | manage(チームのみ。過去に使われたキーは不可)                  | 画面のみ                                                                               | ×            | ×                                                 | `reserveBoardKey`                                   |
| アーカイブ・解除 / 削除          | manage(チームのみ)                                            | 画面のみ                                                                               | ×            | ×                                                 | `board-setting.ts`                                  |
| チャネル通知(Slack)              | manage(チームのみ)                                            | 画面のみ                                                                               | ×            | ×                                                 | `assertBoardNotifyManageable`                       |
| Git 連携                         | manage(プライベートボードの所有者の判定は無い)                | 画面のみ(`mergeCompletion` を読むだけ)                                                 | ×(読むだけ)  | ×                                                 | `board-repository.ts`                               |
| Wiki スペースへの割り当て        | Wiki 側の画面。スペースの SM で、ボードに参加している(A は全) | 画面のみ                                                                               | ×            | ×                                                 | `wiki-assignment.ts`(ボードの owner 権限とは無関係) |

## ボードのメンバー・タグ・テンプレート

| 操作                           | 人(画面)                                                         | 人(MCP)                           | エージェント | エージェント(代理)       | 判定                  |
| ------------------------------ | ---------------------------------------------------------------- | --------------------------------- | ------------ | ------------------------ | --------------------- |
| メンバー一覧                   | view                                                             | `get_board` の `members`          | 同左         | 同左                     | `settings/server.ts`  |
| メンバーの追加・ロール変更     | manage(チームのみ)。owner を 0 人にする変更は A だけ             | 画面のみ                          | ×            | ×                        | `board-assignment.ts` |
| 直接メンバーを外す             | manage(チームのみ。owner を残す)。member は自分で抜けられない    | 画面のみ                          | ×            | ×                        | `board-assignment.ts` |
| グループの割り当て             | A のみ(O は不可。チームのみ)                                     | 画面のみ                          | ×            | ×                        | `board-assignment.ts` |
| タグ一覧                       | view                                                             | `get_board` の `tags`             | 同左         | 同左                     | `tag.ts`              |
| タグの作成                     | write(設定画面とチケット編集中)                                  | `create_board` の初期タグだけ     | ×            | ボード作成の初期タグだけ | `tag.ts`              |
| タグの名前・色・順・削除       | manage(アーカイブ中も可)                                         | 画面のみ                          | ×            | ×                        | `tag.ts`              |
| チケットにタグを付ける         | チケットの edit                                                  | `create_ticket` / `update_ticket` | 同左         | 同左                     | `ticket-mutation.ts`  |
| テンプレートの閲覧             | view                                                             | `get_board` の `templates`        | 同左         | 同左                     | `ticket-template.ts`  |
| テンプレートの作成・更新・削除 | manage(プライベートは本人のみ。アーカイブ中も可。1 ボード 20 件) | 画面のみ                          | ×            | ×                        | `ticket-template.ts`  |

## チケット

| 操作                                 | 人(画面)                              | 人(MCP)                                                                                                                                              | エージェント                                 | エージェント(代理)                                 | 判定                                   |
| ------------------------------------ | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------- | -------------------------------------- |
| 一覧・検索                           | M のボード(アーカイブ済みを除く)      | `search_tickets`                                                                                                                                     | 同左                                         | 同左                                               | `getAccessibleBoardIds`                |
| 詳細                                 | view(M または承認者)                  | `get_ticket`                                                                                                                                         | 同左                                         | 同左                                               | `getTicketAccess`                      |
| イベントの購読                       | ―                                     | `events/poll` / `events/stream`(2026-07-28 の接続のみ): ボードだけなら view、チケット指定は詳細と同じ(ボード併記なら所属の一致だけ)。毎回判定し直す  | 同左                                         | 同左                                               | `ticket-event-feed.ts`                 |
| 作成                                 | write                                 | `create_ticket`(`assigneeId: 'me'`・`templateId` も可)                                                                                               | 同左                                         | 同左                                               | `ticket-mutation.ts`                   |
| 作成時のエージェントモード           | ―(画面の作成フォームには無い)         | `create_ticket` の `agentMode`: write かつ承認者                                                                                                     | ×(入力に出さない)                            | エージェントモード: write かつ代理ユーザーが承認者 | `setTicketAgentMode`                   |
| 項目の更新・ステータス               | edit                                  | `update_ticket`: edit かつ `canMcpUpdateTicket`                                                                                                      | 同左                                         | 同左                                               | `patchTicket` / `canMcpUpdateTicket`   |
| 削除                                 | delete(M・未arch で、O または作成者)  | `delete_ticket`: delete かつ作成者のみ                                                                                                               | 同左                                         | 同左                                               | `canMcpDeleteTicket`                   |
| 受け入れ条件の置き換え               | edit                                  | `update_ticket` の `acceptanceCriteria`                                                                                                              | 同左(既存を消さないことは説明文での依頼だけ) | 同左                                               | `ticket-criterion.ts`                  |
| 受け入れ条件の確認チェック           | edit                                  | 画面のみ                                                                                                                                             | ×                                            | ×                                                  | `ticket-criterion.ts`                  |
| 受け入れ条件の自己申告               | ―                                     | `report_acceptance_criteria`: edit かつ担当者の制限                                                                                                  | `finish_agent_task` の `criteria`            | 同左                                               | `mcp-ticket.ts` / `agent-run.ts`       |
| 親子・関連の追加・解除・子の並べ替え | 起点チケットの edit(相手は同じボード) | `link_related_ticket` / `unlink_ticket_relation` / `parentId` など。対象チケットの edit かつ `canMcpUpdateTicket`(member は未担当か自分の担当に限る) | 同左                                         | 同左                                               | `ticket-relation.ts` / `mcp-ticket.ts` |
| 関連リンク(ブランチ・PR・コミット)   | edit                                  | `link_ticket_artifact` / `unlink_ticket_artifact`(担当者の制限なし)                                                                                  | 同左                                         | 同左                                               | `ticket-link.ts`                       |
| マージによる自動完了                 | Webhook(システム)                     | ―                                                                                                                                                    | ―                                            | ―                                                  | `ticket-mutation.ts`                   |

## コメント

| 操作                                 | 人(画面)                                                        | 人(MCP)                                 | エージェント                                        | エージェント(代理)                                  | 判定                                         |
| ------------------------------------ | --------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------- | --------------------------------------------------- | -------------------------------------------- |
| 投稿・返信(通常 / plan / report)     | edit(返信は 1 階層)                                             | `add_ticket_comment`(担当者の制限なし)  | 同左。プランへの返信待ちの間は `type=report` を拒む | 同左                                                | `ticket-mutation.ts` / `agent-plan-guard.ts` |
| アナウンス                           | edit                                                            | edit + `userApproved`                   | ×(`ANNOUNCEMENT_DENIED`)                            | アナウンス: エージェントと代理ユーザーがともに edit | `mcp-ticket.ts`                              |
| 編集                                 | 投稿者本人かつ edit(O でも他人のものは不可)                     | `update_ticket_comment`                 | 同左                                                | 同左                                                | `ticket-mutation.ts`                         |
| 削除                                 | edit かつ(本人、または delete)。他人の返信が付いていれば delete | `delete_ticket_comment`(画面と同じ基準) | 同左                                                | 同左                                                | `ticket-mutation.ts`                         |
| プラン・報告の承認・差戻(`decision`) | edit(M・未arch)。承認者であることは問わない                     | 画面のみ                                | ×                                                   | ×                                                   | `agent-decision.ts`                          |

## 添付

| 操作                   | 人(画面)                                                                                     | 人(MCP)                                                                                                                           | エージェント | エージェント(代理) | 判定                                     |
| ---------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------ | ---------------------------------------- |
| アップロード           | `/api/upload`: ボードは write、Wiki は W。指定が無ければ全ログインユーザーが読める添付になる | `create_image_upload_token` / `create_file_upload_token` / `upload_image`: チケットの edit・ボードの write・Wiki の W(指定は必須) | 同左         | 同左               | `api/upload/route.ts` / `mcp-image.ts`   |
| トークン使用時の再確認 | ―                                                                                            | M かつ未arch(Wiki は W)                                                                                                           | 同左         | 同左               | `upload-token.ts`                        |
| 取得                   | ボードの添付は M、または承認者(担当チケットの本文・コメントで参照されているもの)。Wiki は V  | `get_image` / `get_file`                                                                                                          | 同左         | 同左               | `attachment-access.ts`                   |
| MCP Apps の画像取得    | ―                                                                                            | `get_view_image`(2026-07-28 の MCP Apps 画面のみ。閲覧条件は `get_image` と同じ)                                                  | ×            | ×                  | `mcp-server.ts` / `attachment-access.ts` |

## ボードノート(ナレッジ / メモリ)

| 操作                                   | 人(画面)     | 人(MCP)                                          | エージェント                    | エージェント(代理)                                 | 判定                                       |
| -------------------------------------- | ------------ | ------------------------------------------------ | ------------------------------- | -------------------------------------------------- | ------------------------------------------ |
| 一覧・本文                             | view         | `get_board_notes`(索引は get_board / get_ticket) | 同左(`get_agent_task` にも載る) | 同左                                               | `board-note.ts`                            |
| 履歴・削除済みの一覧 / 履歴から復元    | view / write | 画面のみ                                         | ×                               | ×                                                  | `board-note-revision.ts` / `board-note.ts` |
| メモリの作成・更新・改名・削除         | write        | `save_board_note` / `delete_board_note`          | 同左                            | 同左                                               | `board-note.ts`                            |
| ナレッジの作成・更新・削除、昇格・降格 | write        | write + `userApproved`                           | ×                               | ナレッジ: エージェントと代理ユーザーがともに write | `board-note-rule.ts`                       |

## エージェントの運用

| 操作                                       | 人(画面)                                                 | 人(MCP)          | エージェント                                              | エージェント(代理)                                                    | 判定                                  |
| ------------------------------------------ | -------------------------------------------------------- | ---------------- | --------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------- |
| エージェントモードの変更                   | 承認者・未arch・担当がエージェント(メンバーでなくてよい) | `set_agent_mode` | ×                                                         | エージェントモード: エージェントが view、代理ユーザーが承認者・未arch | `setTicketAgentMode`(`agent-mode.ts`) |
| 起票案の承認で子に付くエージェントモード   | 承認した人が承認者なら付く                               | ―                | ―                                                         | ―                                                                     | `applyChildProposal`                  |
| 実行の停止 / 再実行                        | 承認者(`'agentMode'`)                                    | 画面のみ         | 自分の実行の停止だけ(`/api/agent/runs/[id]/cancel`)       | 同左                                                                  | `agent-run-recovery.ts`               |
| `/agents` の担当チケット一覧               | 承認者(ボードの参加・アーカイブを問わない)               | ―                | ―                                                         | ―                                                                     | `agents/server.ts`                    |
| ランナー設定・カスタム指示・利用量・履歴   | 承認者(`/agents`)/ A(`/admin/agents`)                    | 画面のみ         | ×                                                         | ×                                                                     | `agent-runner-action.ts`              |
| 起票案付きプランの投稿                     | ―                                                        | ―                | `propose_child_tickets`: 自分の担当・agentMode あり・edit | 同左                                                                  | `mcp-agent.ts`                        |
| タスクの取得・終了報告                     | ―                                                        | ―                | `get_agent_task` / `finish_agent_task`                    | 同左                                                                  | `mcp-agent.ts` / `agent-run.ts`       |
| 実行の開始・状態の確認・終了(ランナー API) | ―                                                        | ―                | エージェントのトークン。自分のランナーの実行だけ          | 同左                                                                  | `agent-api.ts` / `api/agent/**`       |

## Wiki

### スペース・割り当て

| 操作                                        | 人(画面)                                                                           | 人(MCP)            | エージェント | エージェント(代理) | 判定                   |
| ------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------ | ------------ | ------------------ | ---------------------- |
| スペース一覧                                | V のもの(A も割り当ての無い restricted は出ない)                                   | `list_wiki_spaces` | 同左         | 同左               | `wiki-space.ts`        |
| スペースの作成                              | 全員(作成者が owner)                                                               | 画面のみ           | ×            | ×                  | `wiki-space.ts`        |
| 名前・説明・公開範囲 / アーカイブ / 削除    | SM(アーカイブ中も可)                                                               | 画面のみ           | ×            | ×                  | `wiki-space.ts`        |
| アナウンスの Slack 通知先                   | SM かつ区分がアナウンス                                                            | 画面のみ           | ×            | ×                  | `wiki-announcement.ts` |
| ユーザーの割り当て(viewer / editor / owner) | SM。最後の owner を外す変更は A だけ。エージェントも割り当てられ、owner にもできる | 画面のみ           | ×            | ×                  | `wiki-assignment.ts`   |
| グループ・ボードの割り当て(viewer / editor) | SM。新しく割り当てるボードは、操作者が参加している未arch のチームボード(A は全)    | 画面のみ           | ×            | ×                  | `wiki-assignment.ts`   |

アーカイブしたボードを割り当てたままにすると、そのメンバーはロールを持ち続ける(新しい割り当てだけが未arch に限られる)。

### ページ・版

| 操作                        | 人(画面)                              | 人(MCP)                                           | エージェント                            | エージェント(代理)                                        | 判定                                        |
| --------------------------- | ------------------------------------- | ------------------------------------------------- | --------------------------------------- | --------------------------------------------------------- | ------------------------------------------- |
| ツリー・ページ・検索        | V                                     | `get_wiki_tree` / `get_wiki_page` / `search_wiki` | 同左                                    | 同左                                                      | `wiki-access.ts`                            |
| 印刷・出力 / 設計書一覧     | V                                     | 画面のみ                                          | ×                                       | ×                                                         | `wiki-page.ts`                              |
| 作成・更新・移動・並べ替え  | W(作成者は問わない)                   | `save_wiki_page`                                  | 同左                                    | 同左                                                      | `wiki-page.ts` / `wiki-page-tree.ts`        |
| コピーして作成              | W(同じスペースの中だけ)               | 画面のみ                                          | ×                                       | ×                                                         | `wiki-page-copy.ts`                         |
| 削除(配下なし)              | W                                     | `delete_wiki_page`                                | 同左                                    | 同左                                                      | `wiki-page.ts`                              |
| 削除(配下ごと)              | W(確認画面で見せた配下と一致したとき) | `delete_wiki_page` の `recursive: true`           | ×(`WIKI_AGENT_RECURSIVE_DELETE_DENIED`) | Wiki 配下ごとの削除: エージェントと代理ユーザーがともに W | `mcp-wiki.ts`                               |
| 版の一覧・本文・差分        | V(削除済みページの版も)               | 画面のみ                                          | ×                                       | ×                                                         | `wiki-revision.ts`                          |
| 版の内容へ戻す              | W                                     | 画面のみ                                          | ×                                       | ×                                                         | `wiki-page-restore.ts`                      |
| 版の削除(最新の版は不可)    | V かつ SM かつ未arch                  | 画面のみ                                          | ×                                       | ×                                                         | `canDeleteWikiRevision`                     |
| 削除済みページの一覧 / 復元 | V / W                                 | 画面のみ                                          | ×                                       | ×                                                         | `wiki-revision.ts` / `wiki-page-restore.ts` |

### タグ・テンプレート・アナウンス・添付

| 操作                                       | 人(画面)                                                  | 人(MCP)                                             | エージェント | エージェント(代理) | 判定                          |
| ------------------------------------------ | --------------------------------------------------------- | --------------------------------------------------- | ------------ | ------------------ | ----------------------------- |
| タグの作成                                 | W(設定画面・ページ編集中)                                 | 画面のみ(`save_wiki_page` は既存のタグを付けるだけ) | ×            | ×                  | `wiki-tag.ts`                 |
| タグの変更・削除                           | SM かつ未arch                                             | 画面のみ                                            | ×            | ×                  | `wiki-tag.ts`                 |
| テンプレートの一覧(本文込み)               | SM                                                        | 画面のみ                                            | ×            | ×                  | `wiki-template.ts`            |
| テンプレートの選択肢                       | W                                                         | `get_wiki_tree` の `templates`                      | 同左         | 同左               | `wiki-template.ts`            |
| テンプレートの追加・更新・削除・並べ替え   | SM かつ未arch                                             | 画面のみ                                            | ×            | ×                  | `wiki-template.ts`            |
| アナウンスの通知(今すぐ・予約・変更・取消) | W かつ区分がアナウンス。予約は送信時点の送信者の W で送る | 画面のみ                                            | ×            | ×                  | `wiki-announcement-notify.ts` |
| アナウンスの通知の履歴                     | ロールが editor 以上(アーカイブ中も可)                    | 画面のみ                                            | ×            | ×                  | `canSeeWikiAnnounce`          |
| 添付                                       | アップロードは W、取得は V                                | トークン経由で同じ                                  | 同左         | 同左               | `upload-token.ts`             |

A が割り当ての無いスペースの設定画面を開いても、W が無いためタグの作成とテンプレートへの画像の貼り付けはできない。

## 管理・個人設定

いずれも画面のみで、MCP・エージェントの経路は無い(代理でも委任しない)。

| 操作                                                                                   | 人(画面)                                                      | 判定                                        |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------- |
| ユーザー・グループの管理                                                               | A(最後の管理者は外せない)                                     | `admin/users` / `admin/groups` の server.ts |
| エージェントの作成・更新・削除、トークンの発行、承認者の設定                           | A(作成した A は承認者になる)                                  | `admin/agents/**/server.ts`                 |
| エージェントの代理ユーザーと権限                                                       | A                                                             | `admin/agents/[id]/server.ts`               |
| 連携設定(Google / Slack)・OIDC クライアント・ダッシュボードの既定                      | A                                                             | `admin/**/server.ts`                        |
| リモート実行のターゲットの割り当て                                                     | A                                                             | `admin/commands/**/server.ts`               |
| リモート実行のコマンドの実行 / 定義の編集                                              | 割り当てられた人 / ユーザー単位の owner(A でも割り当てが要る) | `command-access.ts`                         |
| リモート実行の実行の閲覧・取り消し                                                     | 実行した本人または A                                          | `commands/server.ts`                        |
| 全利用者のトークン(個人・エージェント)の一覧と失効                                     | A                                                             | `admin/tokens/server.ts`                    |
| 個人トークン(権限の選択を含む)・OAuth の同意・通知設定・タイムゾーン・カレンダーの共有 | 本人                                                          | `account/server.ts` / `cal/server.ts`       |

## エージェントの代理での委任

エージェントは既定では、人の MCP にだけ開いている操作(ボードの作成・設定、エージェントモード、ナレッジ、アナウンス、Wiki の配下ごとの削除)を使えない。
管理者が `/admin/agents/[id]` で代理ユーザー(人のユーザー)と機能グループを付けると、そのグループの操作だけを使えるようになる。
画面のみの操作の MCP 化と、プラン・報告の承認・差戻は委任の対象にしない。

| 機能グループ(`AgentDelegation`)           | 対象の操作                                           | エージェント側の判定               | 代理ユーザー側の判定                                |
| ----------------------------------------- | ---------------------------------------------------- | ---------------------------------- | --------------------------------------------------- |
| `createBoard` ボード作成                  | `create_board`(boardContext・初期タグを含む)         | ―                                  | ―(作成後は代理ユーザーとエージェントの両方が owner) |
| `manageBoard` ボード設定                  | `update_board`(名前・説明・boardContext)             | ボードを閲覧できる                 | そのボードの owner(プライベートボードは本人)        |
| `agentMode` エージェントモード            | `set_agent_mode`、`create_ticket` の `agentMode`     | チケットを閲覧できる(作成は write) | 担当エージェントの承認者で、ボードが未arch          |
| `boardKnowledge` ナレッジ                 | `save_board_note` / `delete_board_note` の knowledge | ボードに書き込める                 | ボードに書き込める                                  |
| `announcement` アナウンス                 | `add_ticket_comment` の `type=announcement`          | チケットを編集できる               | チケットを編集できる                                |
| `wikiRecursiveDelete` Wiki 配下ごとの削除 | `delete_wiki_page` の `recursive: true`              | スペースの W                       | スペースの W                                        |

- 4 つの条件をすべて満たすときだけ通す
  1. 代理設定にその機能グループが付いている
  2. 代理ユーザーが存在する人のユーザーで、BAN されていない(2FA 必須の運用では 2FA を設定済み。本人のトークンと同じ条件)
  3. エージェント自身が今の判定を満たす
  4. 代理ユーザーがその操作の人の判定を満たす
- 操作ごとに権限を確認する。委任・承認者資格やボード・Wiki の割り当ての変更と書き込みが重なる場合は、先にロックを取った処理から完了する
- 代理ユーザーが A でも、A の権限は引き継がない(一般ユーザーとして判定する)
- `userApproved` はエージェントには求めない。管理者が付けた委任を承認とみなす
- 保存したデータの作成者はエージェントになる。エージェントモードの変更はチケットの変更履歴に代理ユーザーとともに残る

実装は [agent-runner-internals.md](agent-runner-internals.md#代理での委任)、設定方法は [agent-runner.md](../admin/agent-runner.md#代理ユーザーと権限) を参照。
