---
type: design_doc
title: AIエージェントの自動運用の仕組み(開発者向け)
updated: 2026-12-07
---

# AIエージェントの自動運用の仕組み(開発者向け)

Devuntu Agent の全体の作り・状態遷移・実装上の判断をまとめる。
ランナーの設置・設定・トラブル対応(運用者向け)は [agent-runner.md](../admin/agent-runner.md)、
チケットを任せる側の使い方は [ai.md](../guide/ai.md#エージェントにチケットを任せる) を参照。

エージェントユーザーそのもの(作成・トークン)は [mcp-server.md](../admin/mcp-server.md#aiエージェント用ユーザー) を参照。

## 全体の流れ

常駐プロセスは無い。利用者のマシンの cron が 5 分おきに単発のランナーを起動し、
**処理すべきチケットがあるときだけ** CLI を起動する。

```
cron
 │
 ▼
devuntu_agent.py
 ├─ 1. POST  /api/agent/status        動いてよいか / 何を処理するか
 ├─ 2. POST  /api/agent/runs          実行の開始を記録(チケットが処理中になる)
 ├─ 3. claude -p / codex exec / opencode run  CLI を起動
 │     └─ 4. エージェントが MCP で get_agent_task → 処理 → finish_agent_task
 └─ 5. PATCH /api/agent/runs/:id      計測値(トークン数・コスト)の記録と、未報告のまま終了した場合の保険
```

チケットの状態を決めるのは **4 のエージェント自身**。5 は保険で、報告せずに落ちた場合だけ効く。

実行が終了した時点で結果を通知する。宛先はチケットの作成者への DM と、対象チケットが所属する
ボードのチャネル通知で `agent_run` を有効にしている Slack チャンネル
([notifications-internals.md](notifications-internals.md#エージェント実行結果の通知))。
文面は実行後の処理状態(返信待ち / 報告済み / 失敗 / 見送り)に応じて、利用者が次にすることを示す。

実行中の CLI の出力は画面に流さない。利用者が知りたいのは「動いているか」と「終わったか / 自分の返信待ちか」で、
前者はかんばんのカード・チケット詳細・`/agents` の処理状態、後者は通知で分かるようにしている。

- **1** で CLI を起動しないのは、5 分おきにエージェントを立ち上げるのが高くつくため。稼働条件と
  処理対象の判定はプレーンな REST で済ませる
- **2** を CLI の起動前に行うのは、次のポーリングで同じチケットを二重に拾わないため。
  このためエージェントが `get_agent_task` を呼ぶ時点でチケットは既に `running` になっている
  (待ち行列には載らないので、`get_agent_task` はチケットを名指しで解決する経路を持つ)
- **2** では、ステータスが `backlog` / `todo` のチケットを対応中(`doing`)へ移す(`doing` / `done` は触らない)。
  人が着手したときと同じステータス変更の共通経路を通すので、変更履歴(変更者はエージェント)も残る。
  Claude への指示ではなくサーバー側で行うのは、古いランナーのままでも確実に移すため

## チケットの処理方式

チケット単位で選ぶ(`Ticket.agentMode`)。**null は「エージェントに任せない」**で、担当がエージェントでも拾わない。
担当を割り当てただけでは動かない、というのが基本の考え方。

ボードの条件もある。**アーカイブ済みのボードと、エージェント自身がメンバー(直接 / グループ経由)でないボード**の
チケットは、担当・`agentMode` が揃っていても拾わない(エージェントはそのチケットを読み書きできないため)。

承認は「そのエージェントに任せる」判断なので、**担当を付け替えると `agentMode` / `agentState` は消える**
(付け替え先が人間・別のエージェント・未割り当てのいずれでも。Web / MCP 共通で `src/lib/ticket/ticket-mutation.ts` の `updateTicket` が行う)。
別のエージェントに任せる場合は、そのエージェントの承認者が改めて選び直す。

| 方式               | 動き                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `plan`(プラン先行) | プランを `type=plan` のコメントで投稿して一旦終了する。利用者が返信すると、その内容に従ってプランを直すか実装に進む |
| `auto`(自動実行)   | プランを作らずに対応し、結果を `type=report` のコメントで報告する                                                   |

`plan` の再開条件は「**返答の起点より後に、他の誰かのコメントが付いている**」こと。
起点は、返答待ちに入った時刻(`Ticket.agentStateAt`)以前の、エージェント自身の最新コメント(`agent-task.ts` の `findAgentReplyAnchor()`)。

- 返答待ちに入った後のエージェントのコメント(補足など)は起点に含めない。返信の後にエージェントが通常コメントを足しても、その返信で再開する
- revise で質問(通常コメント)を投稿して `planned` で終えた場合は、その質問が起点になる。質問への返信が来るまで再開しない
- `agentStateAt` が無い(導入前の)チケットは、エージェントの最新コメントを起点にする

`agentStateAt` は `agentState` と一緒に、`agent-state.ts` の `writeAgentState()` が書く(処理状態の書き込みは必ずここを通す)。
ただし実行の開始と、実行の失敗・見送り(`running` / `failed` / `skipped`)へ移すときは動かさない。
revise の実行中(`task.decision` を引くとき)や再実行で、返答待ちだった間に付いた返信・返答を、その後のエージェントのコメントに埋もれさせないため。
アナウンス(`type=announcement`)はボード全体への告知なので返信に数えない(条件は `agent-task.ts` の `agentReplyWhere()`)。
これを満たすまでは待ち行列に載らないので、返信が無い限り同じプランを何度も投稿することはない。

## ルールとボードの AI向けコンテキスト

`AgentRunner.rule`(Markdown)は、そのエージェントが処理全体を通じて従う指示。
`get_agent_task` の応答に載せて渡すので、チケットごとに書かなくてよい前提のうち、
**エージェントに固有のもの**(作業ディレクトリの使い方、コミットやPRの作法など)はここへ置く。

**ボードに固有の前提**(対象リポジトリ、規約、用語など)は、ボード設定の「AI向けコンテキスト」(`Board.aiContext`)に置く。
`get_agent_task` で `ticketId` を指定すると `task.boardContext` に載り、同じボードを扱う複数のエージェントで重複して書かずに済む。
人が使う MCP クライアントにも `get_ticket` / `get_board` で同じ内容が届く([mcp-server-internals.md](mcp-server-internals.md#ボードの-ai向けコンテキスト))。

| 置き場所                         | 単位         | 届く先                                                                     | 向いている内容             |
| -------------------------------- | ------------ | -------------------------------------------------------------------------- | -------------------------- |
| `AgentRunner.rule`(カスタム指示) | エージェント | そのエージェントの `get_agent_task`                                        | 作業の進め方・作法         |
| `Board.aiContext`                | ボード       | ボードのメンバーの `get_ticket` など / 担当エージェントの `get_agent_task` | 対象リポジトリ・規約・用語 |
| ボードノート(ナレッジ / メモリ)  | ボード       | 上と同じ。ただし索引(`task.boardKnowledge` / `task.boardMemory`)だけ       | 作業の中で溜まる知見       |
| Wiki スペース(ボードに割り当て)  | スペース     | 上と同じ。ただしスペースの一覧(`task.wikiSpaces`)だけ                      | 設計書・仕様などの文書     |

両方に書いた内容が食い違う場合の優先順位はサーバーでは決めていないので、ルール側に書いておく。

ボードノートは作業の中で得た知見を、同じボードの次のチケットで使うためのもの([mcp-server-internals.md](mcp-server-internals.md#ボードノート))。
ランナーの指示では、索引から関係するものを `get_board_notes` で読んでから作業し、他のチケットでも役立つ知見を
`save_board_note` でメモリとして保存させる。保存するのはボードのメンバー全員がどの環境でも使えるものだけで、
実行マシン固有の事情(パス・ポート・インストール状況など)や個人の好みは保存させない。
エージェント経路はナレッジを変更できないので、確かめられたメモリや、確認・調査で得た残しておくべき情報は、ナレッジにするよう報告で提案させる
(管理者がナレッジを委任したエージェントは、チケット・指示で求められたときだけ代理で変更できる。[代理での委任](#代理での委任))。

ランナーが渡す指示には「GitHub / GitLab にブランチやプルリクエスト(マージリクエスト)を作ったら `link_ticket_artifact` でチケットに紐付ける」が
含まれる。紐付けた PR の状態と CI の結果はチケット詳細に表示され、ボードの設定次第でマージ時にチケットが完了になる
([user-guide.md](../guide/user-guide.md#関連リンクブランチprコミット))。ブランチ名の先頭に表示IDを入れる作法
(例: `feature/ABC-12`)をルールに書いておけば、登録し忘れても Webhook が自動で紐付ける。

## 受け入れ条件と自己チェック

チケットの受け入れ条件(完了の基準)は本文とは別に `TicketCriterion` として持つ
(本文の Markdown からは抽出しない。本文を編集しても項目と確認結果の対応が崩れないようにするため)。
1項目ごとに、**人の最終確認**(`checkedBy` / `checkedAt`)と**エージェントの自己申告**(`agentMet` / `agentEvidence`)を
別々に持ち、画面でも混同しないよう分けて表示する。文言を変えた項目は、両方とも未確認に戻る。

- `get_agent_task` の `task.acceptanceCriteria` で条件の一覧(`id` / `text`)を渡す
- 条件が空なら、エージェントが plan の投稿時(execute は着手時)に `update_ticket` の `acceptanceCriteria` で設定する。
  ランナーの指示と `get_agent_task` の説明で伝える。既にある項目(人が書いた項目)は削除・書き換えせず、
  足りない項目の追加だけにとどめさせる(`update_ticket` は全件置き換えなので、既存の項目は `id` 付きで渡させる)。
  revise でプランを直すときも同じ決まりで見直させる
- エージェントは `finish_agent_task` の `criteria` に、項目ごとの `met`(満たしたか)と `evidence`(根拠)を指定する。
  ランナーの指示では、`completed` で終える場合は全項目を報告させる
- 報告の無い項目は前回の申告のまま残す。報告漏れで実行自体を失敗にはしない
- 申告は実行を閉じるのと同じトランザクションで記録し、時間切れなどで実行が先に閉じられていた場合は記録しない
  (失敗した実行の申告が「充足」として残らないようにする)
- 自己申告は最新の1件だけを持つ(経緯は report のコメントに残る)

実装は `src/lib/ticket/ticket-criterion.ts`。

## 承認 / 差し戻し

エージェントの plan / report には、チケット詳細と `/agents` から「承認」「差戻」で返答できる。
押すと返信コメントが投稿され、`TicketComment.decision` に種別(`approved` / `rejected`)が入る。
実装は `src/lib/agent/agent-decision.ts`。

ボタンを出す対象は、処理状態に対応する種別(`planned` → plan / `done` → report)のうち担当エージェントの**最新のもの**で、
その後に誰の返信も無い場合だけ(返信の数え方は再開条件と同じで、アナウンスは数えない)。
後からエージェントが通常コメントを足しても対象は変わらない。返信の後(質問への回答、revise 中の質問を含む)はボタンを出さない。

| 対象                       | 承認                                                 | 差し戻し(理由を入力)                                    |
| -------------------------- | ---------------------------------------------------- | ------------------------------------------------------- |
| plan(`agentState=planned`) | 定型文の返信を投稿。revise で実装へ進む              | 理由の返信を投稿。revise でプランを直す                 |
| 起票案付きの plan          | 返信を投稿し、子チケットを起票して親を `done` にする | 理由の返信を投稿。revise で起票案を直す                 |
| report(`agentState=done`)  | 返信を投稿し、チケットを完了にする                   | 返信を投稿し、`agentState` を `planned` へ戻して revise |

plan への返答は既存の再開条件(返答の起点より後の返信)にそのまま乗る。
report は処理を終えた後なので、差し戻しのときだけ状態を戻す。**done の後に普通のコメントを書いただけでは再開しない。**
revise で再開したエージェントには、`get_agent_task` の `task.decision` で返答の起点より後の直近の承認 / 差し戻しが渡る。

返答できるのは**チケットを編集できる人(ボードのメンバー)だけ**。エージェントの承認者であってもボードのメンバーでなければ
ボタンは出ない。承認者は「そのエージェントに任せてよいか」を判断する役割で、プランの妥当性の判断とは分けている
(必要ならボードのメンバーに加える)。

## 自動差し戻し(CI の失敗・レビュー指摘)

ボード設定の「GitHub連携」/「GitLab連携」で自動差し戻しを有効にすると(provider ごとの設定。`BoardGitSetting`)、紐付いた PR / MR の CI の失敗やレビュー指摘を
その provider の Webhook で受けたときに、報告済み(`agentState=done`)のエージェント担当チケットを `planned` へ戻し、
revise で拾わせる。人が report を差し戻すのと同じ流れを、Webhook のきっかけで行う。実装は `src/lib/agent/agent-auto-revise.ts`。
対象のチケットは紐付いたリンクから探す。フォークからの PR / MR はブランチ名では自動で紐付けないので、手動で紐付けない限り、フォークの CI やレビューでは差し戻らない。

**きっかけ。** 受けたイベントを `AgentAutoReviseTrigger` に1件ずつ記録する。

| provider | CI の失敗                                                                                | レビュー指摘                                                                             |
| -------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| GitHub   | `check_run` / `check_suite` の conclusion が `failure` / `timed_out` / `startup_failure` | `pull_request_review` の submitted(`changes_requested` / `commented`。`approved` は除く) |
| GitLab   | Pipeline Hook の `failed`(失敗したジョブ名を `checks` に入れる)                          | Note Hook の MR へのコメント(システムノートは除く)                                       |

- CI は head のコミットが一致する PR / MR、レビューは番号の PR / MR のリンクから対象のチケットを引く
- 対象は、外していない(dismissed でない)開いている PR / MR のリンクを持ち、担当がエージェントでオプトイン済み(`agentMode` あり)かつ未完了のチケット
- PR / MR の作成者自身のレビュー・コメント(エージェントがスレッドへ返信したときに作られるもの)は除く
- 本文がそのままエージェントへの指示になるため、レビュー・コメントは投稿者を絞る。範囲外はきっかけを作らず(本文も保存しない)、
  `agent auto revise skipped: untrusted reviewer` のログだけを残す
  - GitHub: `review.author_association` が `OWNER` / `MEMBER` / `COLLABORATOR`、または `review.user.type` が `Bot`(GitHub App はリポジトリの管理者がインストールしたものしか投稿できない)
  - GitLab: Note Hook に投稿者の権限が無いため、`BoardGitSetting.autoReviseReviewers`(小文字のユーザー名)に含まれる `user.username` だけ(操作者 `user.id` がコメントの投稿者 `author_id` と一致するものに限る)。空ならコメントでは差し戻さない
- 同じ suite / パイプラインの失敗は1つのきっかけにまとめ、失敗したチェック名だけを足していく。再送されたイベントは `dedupeKey` で重複させない

**状態ごとの扱い。** チケットの行ロックを取って、ランナーの実行開始と直列にする。

| チケットの状態                           | 届いたきっかけ                                                          |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| `done` かつ回数が上限未満                | 記録し、`agentState` を `planned` へ戻して `agentAutoReviseCount` を +1 |
| `planned` で未消化のきっかけあり         | 同じ差し戻しにまとめて記録する(回数は増やさない)                        |
| それ以外(処理中・人の返信待ち・上限到達) | 捨てる                                                                  |

**まとめて渡す。** 未消化のきっかけは、最後のきっかけから 2分(`AUTO_REVISE_SETTLE_MS`)経つまで待ち行列に載せない。
CodeRabbit のように数回に分けて投稿されるレビューを、1回の実行にまとめるため(人の返信があればそちらの条件で先に拾う)。
ランナーが実行を開始したときに、未消化のきっかけをその実行(`AgentRun`)で引き受ける。待ち行列を作ってから開始するまでの間に
新しいきっかけが届いていた場合は、チケットの行ロックを取った後で確かめ直し、開始せずに次のポーリングへ回す(`ticket_not_available`)。

**エージェントへの渡し方。** revise の `get_agent_task` の `task.autoRevise` に、その実行が引き受けたきっかけが入る(無ければ空配列)。

```json
[
  {
    "source": "ci",
    "pullRequest": { "provider": "github", "repo": "owner/repo", "number": 12 },
    "url": "https://github.com/owner/repo/pull/12",
    "checks": ["test"],
    "review": null
  },
  {
    "source": "review",
    "pullRequest": { "provider": "github", "repo": "owner/repo", "number": 12 },
    "url": "https://github.com/owner/repo/pull/12#pullrequestreview-1",
    "checks": [],
    "review": { "author": "coderabbitai[bot]", "state": "commented", "body": "..." }
  }
]
```

レビュー本文は先頭 4000 文字まで保存する。インラインの指摘などの詳細は、エージェントが PR / MR から読む。

**上限。** 1チケットあたりの回数は provider ごとに 1〜20 回(既定 3 回)で設定する。回数(`Ticket.agentAutoReviseCount`)は provider をまたいで数え、
きっかけの provider の上限に達したチケットはそれ以上差し戻さない。
回数はチケット詳細の処理状態の横に「自動差し戻し n / 上限」と出る(上限は、自動差し戻しが有効な provider のうち大きい方)。担当を替えると 0 に戻り、未消化のきっかけも捨てる。
CodeRabbit は push のたびに再レビューするので、指摘が続くと上限まで差し戻しが続く。

## タスク分割(子チケットの起票と順番)

大きな作業は、エージェントが plan で子チケットに分割できる。実装は `src/lib/agent/agent-proposal.ts`。
分割は任意で、基本は従来どおりの plan を投稿する。分割するのは、チケットや会話で分割を指示された場合か、
独立して確認できる成果物が複数に分かれ1回の実行に収まらない規模の場合だけ(ランナーの指示と `propose_child_tickets` の description で伝える)。

1. エージェントは plan / revise で、`add_ticket_comment` の代わりに `propose_child_tickets` で起票案付きの plan を投稿し、
   `finish_agent_task` を `planned` で終える。起票案は `TicketComment.proposal`(Json)に持ち、読むときも
   `zChildProposal` で検証する(形が崩れていれば起票案が無いものとして扱う)
2. 人が plan を承認すると、返信の投稿と同じトランザクションで子チケットを起票する
   - 親子の関係と順番(`TicketRelation.order`)は起票案どおり。優先度・タグは親から引き継ぐ
   - 処理方式(`mode`)のある子は親の担当エージェントに割り当てる。`agentMode` を付けるのは承認した人が
     そのエージェントの承認者のときだけ(任せる判断は承認者の役割なので、ボードのメンバーの承認だけでは付けない)
   - 処理方式の無い子は人が担当する前提で未割り当てにする
   - 順番は親の既存の子と同じ並びに入る(既存の子より前の順番の兄弟がいれば、それも待つ)
   - 親は `agentState` を `done` にする(親自体は実装しない)。起票案に `advance` があれば `childAdvance` へ入れ、無ければ親の設定のまま残す
3. 差し戻し・ボタンを使わない返信は、通常の plan と同じく revise で拾われ、エージェントが起票案を直す

**順番待ち。** 子チケットは、同じ親の下で自分より `order` が小さい兄弟が**済む**まで待ち行列に載らない
(`pickAgentTasks` が `src/lib/ticket/ticket-sequence.ts` の `findWaitingTicketIds` で外す)。

- `order` が同じ兄弟は待たない(並行して処理してよい)
- 兄弟の担当がエージェントか人かは問わない。人が担当する前の順番の子も、済むまで待つ
- 「済んだ」の条件は親の `Ticket.childAdvance`(`TicketChildAdvance`)で決まる

| `childAdvance` | 前の順番の兄弟が済んだとみなす条件                                |
| -------------- | ----------------------------------------------------------------- |
| `done`(既定)   | ステータスが完了                                                  |
| `reported`     | ステータスが完了、またはエージェントの報告済み(`agentState=done`) |

チケットやプランに「報告済みになったら次へ進んでよい」のような指示がある場合は、エージェントが起票案の `advance` に反映する。
人は親の詳細画面(子チケットの欄)や MCP の `update_ticket` の `childAdvance` から変えられる。
順番待ちは `agentState` の値ではなく、表示のたびに判定する。かんばんのカードとチケット詳細では、
未着手(`queued`)の子が待っている間だけ処理状態を「順番待ち」と出す。

判定は待ち行列を作るときだけ行い、既に `running` の実行や名指しの `get_agent_task` には掛けない
(順番が入れ替わっても、処理中の作業を途中で止めない)。

## チケットの状態

`Ticket.agentState`。遷移させるのは `src/lib/agent/` の `agent-task.ts` / `agent-run.ts` / `agent-run-recovery.ts` / `agent-decision.ts` / `agent-proposal.ts` / `agent-auto-revise.ts` / `agent-mode.ts` (担当の付け替えで null に戻す場合を除く)。

| 状態                 | 意味                     | 次                                                         |
| -------------------- | ------------------------ | ---------------------------------------------------------- |
| (null) / `queued`    | 未着手                   | ランナーが拾うと `running`                                 |
| `running`            | エージェントが処理中     | エージェントの報告か、時間切れ(既定60分)で抜ける           |
| `planned`            | プラン投稿済み・返信待ち | 返信か自動差し戻しのきっかけで `revise` として拾われる     |
| `done`               | 終了(分割した親も含む)   | 拾われない。report の差し戻し・自動差し戻しで `planned` へ |
| `failed` / `skipped` | 終了                     | 拾われない。承認者の「再実行」で `queued` / `planned` へ   |

`running` のまま残ると二度と拾えなくなるため、抜け道を 3 つ用意してある。

1. エージェントの `finish_agent_task`(正常系)
2. ランナーの `PATCH /api/agent/runs/:id`(エージェントが報告せずに終了した場合)
3. `failStaleAgentRuns`(ランナーごと落ちた場合。環境変数 `AGENT_RUN_TIMEOUT_MIN`、既定60分)

2 で「成功」と伝えられても失敗として閉じる。ランナーが知っているのは CLI の終了コードだけで、
終了コード 0 でも何をしたかは分からないため。
3 は稼働条件(無効・時間外)に関係なく、ランナーが `/api/agent/status` をポーリングするたびに行う(止めている間に処理中のまま残さない)。

モードを解除した後も、チケットを担当するエージェントは自身のランナーが開始したチケットの `runId` を指定して結果を報告できる。
同じ実行が既に閉じていた場合は `stale: true` を返す。
`plan` で返信待ちのチケットを `auto` に変更したときは `queued` に戻し、次回は `execute` として拾う。

### 中断後の復旧

ランナー・ホストの再起動や通信断で実行が中断したときに、状態を確かめて安全に戻すための経路(`src/lib/agent/agent-run-recovery.ts` と `agent-run.ts` の `cancelAgentRun`)。

| 経路                                              | 内容                                                                                                                                                                                                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/agent/runs` / `GET /api/agent/runs/:id` | ランナー自身の実行の取得。他のランナーの実行は 404。稼働条件に関係なく使える                                                                                                                                                              |
| `POST /api/agent/runs` の `requestId`             | `AgentRun.requestId`(`@@unique([runnerId, requestId])`)。同じランナーの同じ値の再送は既存の実行を返す(稼働条件より先に照合する)。同時に届いて一意制約に当たった場合も引き直して返す。別のチケットに使われた値は 409 `request_id_conflict` |
| `POST /api/agent/runs/:id/cancel`                 | 実行中の実行の停止。稼働条件に関係なく使える                                                                                                                                                                                              |
| チケット詳細の「停止」                            | 承認者(`'agentMode'`)だけ。チケットの実行中の実行を停止する                                                                                                                                                                               |
| チケット詳細の「再実行」                          | 承認者だけ。`failed` / `skipped` で実行中の実行が無いときに処理待ちへ戻す                                                                                                                                                                 |

- 停止は enum を増やさず、時間切れと同じく `status=failed` + `summary='canceled'` で表す。`status: 'running'` の条件付き更新で掴めたときだけ
  チケットを `running → failed` にし、同じトランザクションで通知する。ランナー側の CLI プロセスは止めない
- 時間切れ・停止で閉じた直後(`max(AGENT_RUN_TIMEOUT_MIN, 60分)` 以内)に `runId` 無しで届いた報告は、`failed` を上書きしない(`findForceClosedAgentState`)
- 再実行の戻し先は、そのエージェントの直近の実行が `revise` なら `planned`、それ以外は `queued`。
  `planned` へ戻すときは `agentStateAt` を動かさず(返答待ちに入った時刻のまま)、元の返信・返答で revise として拾い直させ、
  その実行が引き受けた自動差し戻しのきっかけも未消化へ戻す。ランナー API からの再キューは設けない(戻すのは人の判断)

## 稼働条件

`AgentRunner` に持ち、`/api/agent/status` と `get_agent_task` の両方で判定する。
ランナーが起動してからエージェントが動き出すまでに時間が経つことがあるので、二度見る。

| `reason`         | 意味                                       |
| ---------------- | ------------------------------------------ |
| `no_runner`      | 自動運用が未設定(`AgentRunner` の行が無い) |
| `disabled`       | 設定はあるが無効                           |
| `outside_hours`  | 稼働許可時間帯の外                         |
| `daily_limit`    | 1日に開始できる実行の上限に達した          |
| `monthly_budget` | 今月のコストが予算上限に達した             |

時間帯は 0:00 からの分で持ち、開始と終了のどちらかが未指定なら終日。
**開始 > 終了は日跨ぎ**(例 22:00〜06:00 = 夜間のみ)。終了時刻ちょうどは含めない。
判定に使うタイムゾーンは `AgentRunner.timezone`(未設定なら `DEFAULT_TIMEZONE`)。

`dailyRunLimit` は 1日に開始できる実行の上限で、`0` は無制限。カウントをリセットする時刻は
`dailyResetMin`(既定 5:00)で、時間帯と同じタイムゾーンで判定する。上限のチェックは
`/api/agent/status` と実行の記録(`POST /api/agent/runs`)の両方で行う。
後者はトランザクションの中で数え直すので、同時に届いたリクエストが揃ってすり抜けることはない。

`monthlyBudgetUsd` は月の予算上限(USD)で、`0` は無制限。今月のコスト([利用量の計測](#利用量の計測))が
上限以上になると、`daily_limit` と同じ 2 か所で新しい実行を止める。月の区切りは毎月1日の `dailyResetMin`
(タイムゾーンは時間帯と同じ)。判定は開始前だけなので、**実行中の1回ぶんは上限を超え得る**(ソフトリミット)。
コストを返さない CLI(codex)の実行は予算に数えない。

設定画面(`/admin/agents/[id]` / `/agents`)の項目は [agent-runner.md](../admin/agent-runner.md#画面での設定) を参照。
最終ポーリング時刻・ホスト名・ランナーのバージョンはランナーの自己申告で、稼働状況の表示にだけ使い認可には使わない。

## 認証

ランナーの API はエージェント用の長期トークン専用。`devuntu_agent_` で始まらない Bearer は、
有効な OAuth アクセストークンでも、ユーザーが自分で発行した MCP トークン(`devuntu_pat_`)でも
401 で弾く。人間の MCP クライアントが使う口ではないため。

エージェント専用の MCP ツール(`get_agent_task` / `finish_agent_task` / `propose_child_tickets`)も、
エージェント用トークンで接続した場合だけ登録する。人間の一覧には出ない。

## 代理での委任

エージェントは既定では、人の MCP にだけ開いている操作を使えない。管理者がエージェントごとに代理ユーザー(人)と
機能グループ(`AgentDelegation`)を `AgentProxy` に設定すると、そのグループの操作だけを使える。DB の入出力と判定は
`src/lib/agent/agent-proxy.ts`、設定画面は `/admin/agents/[id]`(`saveAgentProxy`)、承認者には `/agents` で表示だけ出す。

判定の流れ:

1. `/api/mcp` がエージェントの接続ごとに `listAgentDelegations` で今の委任を読み、`ResourceAuth.delegations` に載せる。
   代理ユーザーが人のユーザーでない・BAN されている・2FA 必須なのに未設定(`requiresTwoFaSetup`)なら委任なしと同じ
2. `createDevuntuMcpServer` は `hasDelegation` で、委任されたグループのツール・入力・説明文だけを出す
3. 書き込み時は同じトランザクションで `resolveDelegateForWrite`(または `requireDelegate`)を呼ぶ。代理ユーザー行、委任設定行の順に共有ロックを取って確認し、BAN・2FA の変更や委任の変更・解除と書き込みを直列化する
4. エージェント自身の判定(閲覧・書き込み)に加えて、代理ユーザーを `{ id, role: null }`(管理者の権限を持たない Actor)として扱い、人と同じ判定を通す

代理でのボード設定・ナレッジ変更・アナウンスは、ボード行をロックしてから権限を確認する。ボードのメンバー操作とグループ割り当ても同じ行を先にロックする。
Wiki の配下削除とスペースのユーザー・グループ・ボード割り当ては、同じスペース行をロックする。
エージェントモードの変更では、承認者の直接割り当て、または承認グループの割り当てと代理ユーザーの所属行を、保存が終わるまで共有ロックする。

| 機能グループ          | 実装                                                                                                |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| `createBoard`         | `createTeamBoard` が代理ユーザーを確かめ、エージェントと代理ユーザーを owner にする                 |
| `manageBoard`         | `patchBoardSettings` 内でエージェントの閲覧と代理ユーザーの owner 権限を確認                        |
| `agentMode`           | `setTicketAgentMode(..., onBehalfOf)`。閲覧はエージェント、承認者は `isAgentApprover(代理ユーザー)` |
| `boardKnowledge`      | `assertKnowledgeAllowed` が、ナレッジ変更時に代理ユーザーの委任とボードの write を確認              |
| `announcement`        | `addComment` 内で代理ユーザーの `getTicketAccess().canEdit` を確認                                  |
| `wikiRecursiveDelete` | `deleteWikiPage` 内で代理ユーザーの `assertWikiSpaceAccess(write)` を確認                           |

- 保存するデータの作成者・更新者はエージェントのまま。代理での操作はログに `onBehalfOf` を出す
- エージェントモードの変更は `TicketActivity`(`field=agentMode`)に記録し、代理なら `onBehalfOfId` に代理ユーザーを残す。
  画面・MCP・起票案の承認(`applyChildProposal`)のどの経路の変更も記録する
- 画面のみの操作(キー・メンバー・アーカイブなど)の MCP 化と、プラン・報告の承認・差戻は委任の対象にしない

## エージェント専用の MCP ツール

自動運用で AIエージェント自身が「処理してよいか」「何をするか」を確かめ、結果を書き戻すための口
(`src/lib/mcp/mcp-agent.ts`)。エージェント用トークンの接続だけで登録する(上記の[認証](#認証))。

| ツール                  | 用途                                                                             | 入力                                                      |
| ----------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `get_agent_task`        | チケットを処理する前に必ず呼ぶ。稼働条件・処理すべきチケット・ルールの指示を返す | `ticketId`(省略時は処理待ちの一覧)                        |
| `finish_agent_task`     | 処理結果を報告して1回の実行を閉じる                                              | `ticketId` / `outcome` / `summary` / `criteria` / `runId` |
| `propose_child_tickets` | 子チケットの起票案付きのプラン(`type=plan`)を投稿する                            | `ticketId` / `content` / `children` / `advance`           |

- `get_agent_task` の応答が `active: false` の場合は、何もせず終了する(コメントの投稿もしない)
- `outcome` は `planned`(プランを投稿して返信待ち) / `completed`(対応完了) / `skipped`(見送り) / `failed`(失敗)
- プランへの返信を待たずに完了・報告させない。plan の制約を守るかは CLI・モデル次第なので、
  サーバー側で止める(`src/lib/agent/agent-plan-guard.ts`)
  - 止めるのは、そのエージェントの直近の実行が plan で実行中のとき、または `planned` で閉じて返信待ちのまま
    次の実行が始まっていないとき(`planned` で閉じた直後に同じ CLI が報告・完了へ進むのも止める)。
    返信を受けた revise の実行が始まると処理状態が `running` になり、対象から外れる
  - `finish_agent_task` の `completed` は、何も閉じずにエラー(`AGENT_PLAN_ONLY`)にする。メッセージで `planned` で終えるよう伝える。
    `planned` で閉じた後の返信待ちでは、`skipped` / `failed` も同じエラーにする(別の結果で返信待ちを解いてから完了へ進めないように)。
    plan の実行中の `skipped` / `failed` は受け付ける
  - `add_ticket_comment` の `type=report` も、同じ条件なら投稿せずに同じエラーにする(プランと通常コメントは投稿できる)
  - `get_agent_task` は action が plan のとき、プランだけ投稿して `planned` で終えるよう `note` で念を押す
  - CLI が手元で行うファイル変更はサーバーからは止められない。止めるのは完了扱いと報告書の投稿まで
- `get_agent_task` の `task` には、受け入れ条件(`acceptanceCriteria`)と、revise のきっかけになった承認 / 差し戻し
  (`decision`)と CI の失敗・PR / MR のレビュー指摘(`autoRevise`。[自動差し戻し](#自動差し戻しci-の失敗レビュー指摘))、
  設定されていればボードの AI向けコンテキスト(`boardContext`)とボードノートの索引(`boardKnowledge` / `boardMemory`)、
  ボードに割り当てられた Wiki スペースの一覧(`wikiSpaces`。ページは `search_wiki` / `get_wiki_page` で読む)、
  処理中ならこのランナーの実行中の実行の ID(`runId`)が載る
- `finish_agent_task` の `runId` を指定すると、その実行だけを閉じる。閉じ済み(停止・時間切れ)・別チケットの実行なら、
  チケットの状態も実行も変えずに `stale: true` を返す。指定が無ければ従来どおり、このランナーのそのチケットの最新の実行中の実行を閉じる
  (中断後に始めた新しい実行を、生き残った古い CLI の遅れた報告が閉じてしまうため、ランナーは必ず渡す)
- `finish_agent_task` の `criteria` で各条件の充足(`met`)と根拠(`evidence`)を報告すると、チケット詳細に自己申告として表示される。
  報告しなかった項目は前回の申告のまま残り、そのチケットに無い id を含む場合は何も記録せずエラーになる
  (実行は閉じないので、直して呼び直せる)。[受け入れ条件と自己チェック](#受け入れ条件と自己チェック)も参照
- `propose_child_tickets` の `children` は子チケットごとの `title` / `content` / `order`(1〜999) / `mode`
  (`plan` / `auto` / `null` = 人が担当) / `acceptanceCriteria`(最大20件)。`advance` は子が次の順番へ進む条件
  (`done` = 前の順番が完了したら / `reported` = エージェントの報告済みでも進む。省略すると親の設定のまま)。
  順番は親の既存の子と同じ並びに入る。人が承認すると子チケットが起票される([タスク分割](#タスク分割子チケットの起票と順番))

人間の経路と共通のツール・入力の約束ごとは [mcp-tools.md](mcp-tools.md#ツール一覧) と
[mcp-server-internals.md](mcp-server-internals.md#入力の約束ごと) を参照。

## ランナー(devuntu_agent.py)

[public/agent/devuntu_agent.py](../../public/agent/devuntu_agent.py)。標準ライブラリだけで動く。
`public/` に置いてあるのは、セットアップ時に `curl <BASE_URL>/agent/devuntu_agent.py` で
**サーバーと同じ版**を取得できるようにするため(秘密情報は含まない)。
設定キー・サブコマンド・ファイル配置は [agent-runner.md](../admin/agent-runner.md#configjson) を参照。ここでは実装上の判断を書く。

- 常駐しない。cron が単発起動するので、プロセス監視も再起動も要らない
- cron の PATH では `claude` / `codex` / `opencode` を解決できないため、ランナーが PATH を補ってから CLI を起動する。
  `cli.path`(`save-path` で対話シェルの PATH を保存)が優先で、主なインストール先(`~/.local/bin`、nvm の node など)の推測は
  そのフォールバック。補った PATH は CLI 自身にも渡るので、エージェントが呼ぶコマンドの解決にも効く
- 多重起動の防止はランナー側のファイルロックで行う。cron 行に排他の仕組みを足すと同じロックファイルの
  二重取得になり、ランナー側が毎回失敗してスキップされてしまう
- 1 回の poll で 1 件だけ処理する。残りは次の poll で拾う
- 構成(本体・設定・ログ・ロック)を作業ディレクトリ直下の `.devuntu-agent` で完結させ、作業ディレクトリを分ければ
  同一ホストに複数のエージェントを並べられるようにしている。ランナーは自分の隣の `config.json` を読むので、cron 行にパスの指定は要らない
- 自動更新(poll のたびに `AGENT_SCRIPT_PATH` から取得)で書き換えた回は、チケットを処理せずに終了する。
  旧コードのまま処理するとサーバーの期待する挙動とずれるため。取得や書き換えの失敗は warning ログだけで継続する
- 自動更新は `base_url` が https のとき(と、ループバックのホスト。`is_trusted_update_origin`)だけ行う。取得した内容の確認は
  先頭行と `__version__` の有無だけなので、経路の改ざんを防ぐのは TLS に任せている。
  確かめた `base_url` 以外から取得しないよう、リダイレクトも追わない(`NoRedirectHandler`。3xx は取得失敗として warning)
- API の呼び出し(`call_api`)もリダイレクトを追わない(`NoRedirectHandler`。1.0.5 から)。追うと、トークン付きの `authorization` ヘッダーを
  転送先(http や別のホスト)へ送ってしまうため。3xx は転送先を添えた `ApiError` になる
- `--dry-run` / `--debug` でも `/api/agent/status` への問い合わせ(最終ポーリング時刻の更新)と自動更新は行い、
  実行の記録(`/api/agent/runs`)はしない
- 実行の開始(`POST /api/agent/runs`)には poll ごとに作る `requestId`(uuid4)を付ける。届かなかった(`ApiUnreachable`:
  接続できない・時間切れ・中継の 502 / 503 / 504)ときと、応答を JSON として解釈できなかったときは同じ `requestId` で再送する(計 3 回)。それでも応答が無いとき、
  または再送が別のエラーで終わったとき(届かなかった要求を一度でも送っていれば、開始されたかどうか分からない)は、
  `pending-start.json` に追記して CLI を起動せず、次の poll の先頭で `GET /api/agent/runs?requestId=` を引いて、開始されていた実行を停止する
  (照合できなかった要求は記録に残して次回また試す)。サーバー側も、照合の後に先の要求が確定した再送には先の実行を返す
  (一意制約に当たった場合と、先の実行が処理中のため開始できなかった場合)
- CLI へは実行の ID を環境変数 `DEVUNTU_AGENT_RUN_ID` とプロンプトで渡し、`finish_agent_task` の `runId` に指定させる
- サブコマンド `runs` / `cancel` は中断後の確認と後始末用。`poll` と並行して使えるようロックを取らない

`cli.kind` で起動する CLI を選ぶ。CLI ごとに違うのは**起動コマンドの組み立てと既定値だけ**で、
渡すプロンプトも処理の流れも共通(`build_command` に閉じている)。

| `cli.kind` | 起動コマンド                         | `cli.args` の既定                                    | `cli.model` の既定 |
| ---------- | ------------------------------------ | ---------------------------------------------------- | ------------------ |
| `claude`   | `claude -p <prompt>`                 | `--permission-mode auto`                             | `opus`             |
| `codex`    | `codex exec <prompt>`                | `--sandbox danger-full-access --skip-git-repo-check` | なし(CLI 側の既定) |
| `opencode` | `opencode run --standalone <prompt>` | `--auto`                                             | なし(CLI 側の既定) |

- `cli.args` の既定がどちらも自動承認なのは、cron からは権限確認に誰も答えられないため。
  エージェント専用ホストで動かす前提で、CLI の間に権限の差は無い
- codex の `--skip-git-repo-check` は外せない。codex は git リポジトリの中でしか動かないが、
  `workdir` は clone の基点であってリポジトリではないため
- opencode の `--standalone` は `cli.args` の既定ではなく起動コマンドの側で付ける(`cli.args` を書き換えても外れない。
  `--standalone` / `--server` を自分で指定した場合だけ付けない)。既定では常駐の background service が設定を読むので、
  ランナーが渡す `DEVUNTU_AGENT_TOKEN` が MCP の設定(`{env:DEVUNTU_AGENT_TOKEN}`)に届かない
- opencode は作業ディレクトリを cwd ではなく環境変数 `PWD` から決め、端末でない stdin を指示の続きとして読む。
  そのためランナーは CLI の起動時に `PWD` を `workdir` に揃え、stdin を閉じて渡す(全 CLI 共通)

## 利用量の計測

ランナーは CLI の出力を機械可読にして起動し(claude は `--output-format json`、codex は `exec --json`、opencode は `run --format json`)、
終了後にトークン数・コスト・モデル・終了コードを取り出して `PATCH /api/agent/runs/:id` の `metrics` で送る。
実行履歴に残す要約(最終メッセージ)も同じ出力から取り出す。`cli.args` に出力形式
(`--output-format` / `--json` / `--format`)を自分で指定した場合はランナーは足さず、解析できなければ計測値を送らない
(従来どおり標準出力をそのまま要約にする)。

| 項目                | claude                                           | codex                              | opencode                                                          |
| ------------------- | ------------------------------------------------ | ---------------------------------- | ----------------------------------------------------------------- |
| `inputTokens`       | `modelUsage` の入力 + キャッシュ読み書きの合計   | `turn.completed` の `input_tokens` | `step_finish` の `tokens.input` + `tokens.cache` の読み書きの合計 |
| `cachedInputTokens` | キャッシュから読んだぶん(`cacheReadInputTokens`) | `cached_input_tokens`              | `tokens.cache.read` の合計                                        |
| `outputTokens`      | `modelUsage` の出力の合計                        | `output_tokens`                    | `tokens.output` + `tokens.reasoning` の合計                       |
| `costUsd`           | `total_cost_usd`                                 | 無し(金額を返さないので null)      | `step_finish` の `cost` の合計                                    |
| `model`             | `modelUsage` のうちコストが最も大きいモデル      | `cli.model`(未指定なら null)       | `cli.model`(未指定なら null)                                      |

opencode 2.2.2 以前は `run --format json` が最後のステップの `step_finish` を出さないことがある(2.2.3 で修正)。
保存済みセッションから補うことはせず、セットアップ手順で 2.2.3 以降を前提にしている。

実行は `finish_agent_task` で先に閉じていることが多いので、**閉じた後の実行にも計測値だけは書き込む**
(状態・要約は報告を優先する)。所要時間は既存の開始 / 終了時刻から出す。

月の集計は `AgentUsage`(ランナー × ボード × 月)に、計測値を受け取った時点で同じトランザクションで加算する。
実行履歴は保持期間と件数で消えるため、履歴を数え直す方式では月の合計と予算の判定が崩れる。
同じ実行へ二重に加算しないよう `AgentRun.measuredAt` を印にし、集計する月は実行の開始時刻で決める。
ボードが削除された行は `boardId` が null になり、月の合計には残る。実装は `src/lib/agent/agent-usage.ts`。

コスト・トークン数を見られるのは、実行履歴と同じく管理者とエージェントの承認者だけ。

## トークンの渡り方

ランナーは CLI を起動するとき、`config.json` の `token` を環境変数 `DEVUNTU_AGENT_TOKEN` として渡す
(`AGENT_TOKEN_ENV`)。MCP の設定ファイルは、その環境変数を参照するだけで実際のトークンを持たない。

- Claude Code: `.mcp.json` のヘッダに `Bearer ${DEVUNTU_AGENT_TOKEN}`(読み込み時に展開される)
- Codex CLI: `.codex/config.toml` の `bearer_token_env_var = "DEVUNTU_AGENT_TOKEN"`
- OpenCode: `opencode.json` のヘッダに `Bearer {env:DEVUNTU_AGENT_TOKEN}`(読み込み時に展開される)

トークンの在処が `config.json` だけになるので、再発行時に直す場所が 1 か所で済む。人が同じ作業
ディレクトリで CLI を手動起動して確認するときは、`devuntu_agent.py env` が同じ環境変数を
`export` 形式で出す。

## セットアップ手順の生成

MCP ツール `get_agent_setup_guide` が、そのマシンで実行できる手順を返す。
Claude Code・Codex CLI・OpenCode から「devuntu のエージェントを新たにセットアップして」と頼めば、この手順に沿って進む。

どちらの CLI で動かすかは引数 `cli` で決まり、手順はその CLI の分だけが返る。**未指定で呼ばれた場合は
手順を返さず、利用者に確認するよう促す**。頼んだ CLI とエージェントに使わせたい CLI は別のことがあるので、
呼び出し側に選ばせない(未指定のまま手順を返すと、本文で先に出てくる方で進めてしまう)。

手順は既定の作業ディレクトリ `~/devuntu-agent-work` を使い、`config.json` を作り直すため、そのまま進めると
既存のエージェントを黙って置き換えてしまう。そこで手順の冒頭で cron の登録と `~/devuntu-agent-work*/.devuntu-agent/config.json` を
確認させ(トークンは表示しない)、見つかった場合は上書きか新しい作業ディレクトリかを利用者に選ばせる。
上書きする場合は、ファイルを変える前にその cron 行を外し、実行中のランナーの終了を待たせる(途中で起動されると、新しい MCP 設定と古いトークンの組み合わせで動いてしまう)。cron 登録は同じ作業ディレクトリの行があれば追加しない。

手順の本文は [public/agent/agent-setup-guide.md](../../public/agent/agent-setup-guide.md)(MCP 経由で返すため英語)。
CLI 別の記述は `<!-- cli:claude -->` … `<!-- /cli -->` で囲んであり、プレースホルダーの置換と
ブロックの絞り込みは [src/lib/agent/agent-setup.ts](../../src/lib/agent/agent-setup.ts) で行う。
URL はサーバー自身のものが埋め込まれる。
