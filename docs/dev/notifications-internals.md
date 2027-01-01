---
type: design_doc
title: 通知の仕組み(開発者向け)
updated: 2026-12-07
---

# 通知の仕組み(開発者向け)

通知のキュー・トリガー・各チャネルの送信の作りと、実装上の判断をまとめる。
有効にする条件・Slack App の設定・トラブル対応(運用者向け)は [notifications.md](../admin/notifications.md)、
利用者の設定方法は [user-guide.md](../guide/user-guide.md#通知) を参照。

通知は宛先の決まり方で 3 種類に分かれる。

| 種類         | 宛先             | 設定場所                                                | イベント                                                                                                       | チャネル                        |
| ------------ | ---------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| DM 通知      | ユーザー個人     | `/account` の通知設定(`UserNotifySetting`)              | `mention` / `agent_run` / `ticket_assigned` / `ticket_merge_held` / `ticket_due`                               | メール / Slack DM / Webプッシュ |
| チャネル通知 | Slack チャンネル | `/boards/[id]/settings`(`BoardNotifySetting`)           | `agent_run` / `ticket_assigned` / `ticket_created` / `ticket_completed` / `ticket_merge_held` / `announcement` | Slack                           |
| スペース通知 | Slack チャンネル | Wiki スペースの設定(`WikiSpace.announceSlackChannelId`) | `wiki_announcement`                                                                                            | Slack                           |

イベント種別は Prisma の `NotifyEvent`、チャネルは `NotifyChannel`。どの宛先に出るイベントかは
イベントごとの定義表 `NOTIFY_EVENT_SPEC`(`src/lib/notify/notify.ts`)で決める。`dm` は個人設定に出す DM 通知か、
`channel` はチャンネルの宛先の決め方(`board`: ボードの通知設定 / `space`: Wiki スペースの通知先 / `null`: 送らない)。
設定画面と入力検証が使う `DM_NOTIFY_EVENTS` / `CHANNEL_NOTIFY_EVENTS`(と型 `DmNotifyEvent` / `ChannelNotifyEvent`)はこの表から導く。
宛先の解決(`notify-recipient.ts`)が表と合っていることは `tests/lib/notify/notify-recipient.test.ts` で確かめる。

`agent_run` / `ticket_assigned` / `ticket_merge_held` のように**DM とチャネルの両方を持つイベント**もある。1 回の発生で
両方へ展開されるので、発火の記録は 1 行で済む。同じイベントでも本人宛の DM と第三者が読む
チャンネルでは文面が変わる(`notify-content.ts` の `NotifyAudience`)。

どの通知も**キューを経由して非同期に送る**([通知キューと配信ワーカー](#通知キューと配信ワーカー))。
発生させる側(チケット操作・エージェントの実行記録)は投入までしか行わないので、
外部サービスとの往復でレスポンスが遅れることも、送信の失敗が業務処理へ波及することもない。

## 通知キューと配信ワーカー

```
[トリガー発火]  notify-trigger.ts … チケット操作 / エージェントの実行記録から判断
      ↓ 1 行 INSERT(notify-enqueue.ts)
[NotifyOutbox]  「何が起きたか」だけを記録。文面に必要な値はここへスナップショット
      ↓ ワーカー(notify-dispatch.ts)
[宛先解決]      notify-recipient.ts … イベント → ユーザーID / Slack チャンネル
      ↓
[展開]          notify-fanout.ts … 通知OFF / 未連携 / 未構成 を外して配信行を作る
      ↓
[NotifyDelivery] 宛先 × チャネルの 1 行。`scheduledAt` を過ぎたものが送信対象
      ↓
[配信]          notify-email.ts(ユーザー単位で1通へ) / notify-slack.ts / notify-webpush.ts
```

アウトボックス(発生記録)とデリバリ(宛先 × チャネル)を分けているのは次の理由から。

- トリガー側は 1 INSERT で済み、チケット操作のトランザクションを重くしない。
  **投入は業務更新と同じトランザクションで行う**(トリガーへ `tx` を渡す)ので、操作が
  ロールバックされた場合に通知だけが残ることも、コミット後に落ちて通知だけが消えることもない
- 宛先の解決(通知設定・Slack の許可グループ・連携状況)が配信直前の 1 か所に集まる
- 同じ本文を宛先の数だけ複製しない

ワーカーは**二重に駆動する**(`src/lib/notify/notify-worker.ts`)。

| 駆動 | 契機                            | 役割                                                                                      |
| ---- | ------------------------------- | ----------------------------------------------------------------------------------------- |
| kick | 投入直後の `after()`            | レスポンス後に 1 周回す。通常はこちらだけで配信が終わる                                   |
| tick | `setInterval`(`NOTIFY_TICK_MS`) | kick が使えなかった分(リクエスト文脈の外からの投入)と、再試行・取りこぼしの回収を拾う保険 |

起動は `src/instrumentation.ts` から。`NOTIFY_WORKER_ENABLED=false` で止められる
(投入だけが続き配信は行われないので、通知が出ない原因の切り分けに使える。
ただし期日のリマインドと Wiki アナウンスの予約は投入側もワーカーなので、一緒に止まる
([期日のリマインド](#期日のリマインド) / [Wiki アナウンス](#wiki-アナウンス)))。

### 1 tick の処理

1. **回収** : `processing` のまま `NOTIFY_CLAIM_TIMEOUT_MS` を過ぎた行を `pending` へ戻す。
   コンテナの再起動やクラッシュで掴んだまま終わった行を拾う
2. **展開** : アウトボックスを掴んで配信行を作り、アウトボックスを `done` にする。
   宛先が 1 つも残らなかった場合も `done`(送らないことは失敗ではない)。
   ペイロードが壊れている行は文面を組み立てられないので `failed` にして残す。
   失敗の記録自体が DB 障害などで落ちた行は `processing` のまま回収に任せ、掴んだ残りの行の展開を続ける。
   取り出しが落ちた場合もログに残して配信・パージへ進む(既にできている配信行は送る)
3. **配信** : チャネルごとに掴んで送る。チャネル間は `Promise.allSettled` で並行、
   **チャネル内は逐次**(ワークスペース単位のバーストを避ける)。
   メールは**ユーザー単位でまとめて掴んで 1 通で送る**([まとめて1通にする](#まとめて1通にする))
4. **パージ** : 送信できた配信は行ごと削除する(送信の記録はログにある)。
   子が無くなった `done` のアウトボックスも削除し、`failed` は配信・アウトボックスとも
   `NOTIFY_FAILED_RETENTION_MS` だけ残す(展開できなかったアウトボックスは配信行を持たないため、
   `done` の条件では消えない)

### 取り出しと多重起動

取り出しは `FOR UPDATE SKIP LOCKED` の生 SQL で行う。同じ行を 2 つのワーカーが同時に処理することが
無いので、**リーダー選出の仕組みが要らない**(Prisma のコネクションプールではセッションレベルの
advisory lock を保持できないため、そもそも採れない)。

メールの取り出しだけは件数ではなく**送る相手**で区切る。件数で切ると同じユーザーの通知が
バッチ境界で 2 通に割れてしまうため、まず待たせている順に相手を選び、その相手の期限到来ぶんを
全部掴む(`claimEmailDeliveries()` / `notify-queue.ts`)。

プロセス内では `timer` / `running` フラグで無駄な重なりを防ぐ。`next dev` でモジュールが
再評価されても二重の interval は張らない。実行中に来た駆動要求は取りこぼさないよう、
終わってからもう 1 周する。

### 再試行と失敗

送信結果は Slack の `SlackSendOutcome` をそのまま共通の語彙として使う(`notify-outcome.ts`)。
他のチャネルを足すときも同じ分類へ落とすことで、再試行の判断を 1 か所に保てる。

| 結果                                    | 扱い                                                                                           |
| --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `ok` / `unlinked`                       | 行を削除する。宛先が消えているだけなので `unlinked` も失敗としては扱わない                     |
| `revoked`                               | Bot トークンが無効。そのチャネルの残りも全滅するので tick を打ち切り、試行回数を戻して次へ回す |
| `rate_limited` / `retryable` / `failed` | `NOTIFY_RETRY_BASE_MS × 試行回数` 後へ回す。`NOTIFY_MAX_ATTEMPTS` 回で `failed`                |

メールの再試行は、待ち時間の後の次のウィンドウ境界へ揃える(`emailRetryScheduledAt`)。境界から外れた時刻に送ると、
同じウィンドウの通知と別の 1 通になり「ユーザーあたりウィンドウに 1 通」が崩れるため。

`lastError` には分類だけを入れる(利用者の入力は載せない)。

### 流量制御

3 段で効かせる。

1. **投入時** : `MAX_NOTIFY_RECIPIENTS`(20)で 1 イベントの宛先を頭打ちにする。
   超過分は警告ログのみで、通知の失敗としては扱わない。
   投入そのものも `consumeRateLimit` で操作者ごとに制限し、超過は捨てる
   (通知の欠落より外部サービスを叩き続ける方が重い)
2. **1 tick あたり** : `NOTIFY_FANOUT_BATCH` / `NOTIFY_DELIVER_BATCH` で外部呼び出しの回数を抑える
3. **チャネル全体** : `NOTIFY_CHANNEL_RATE_LIMIT` を `consumeRateLimit`(`src/lib/rate-limit.ts`)で
   消費する。超過した tick は送らず次へ持ち越す。ワーカーは実質 1 プロセスなのでプロセス内カウンタで足りる

## トリガーの発火

**どの条件でどのイベントを発火するかは `src/lib/notify/notify-trigger.ts` に閉じる。**
同じ操作が Web(Server Action)と MCP の 2 系統にあるため、判断を呼び出し元に書くと必ず片方が漏れる。
例外は Wiki アナウンスで、チケットの変化ではなく利用者が送る操作(画面だけ)なので `wiki-announcement-notify.ts` から直接投入する。

| 入口                              | 呼び出し元                                                                                                                               | 発火するイベント                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `enqueueTicketCreated()`          | `ticket-mutation.ts` の `insertTicket`(`createTicket` / `createTicketForMcp`、起票案の承認で作る子チケット(`agent-proposal.ts`))         | `ticket_created` / `mention` / `ticket_assigned`、完了で作ったら `ticket_completed` |
| `enqueueTicketUpdated()`          | `ticket-mutation.ts` の `updateTicket`(`patchTicket` / `updateTicketForMcp`)                                                             | `mention` / `ticket_assigned`、完了へ動いたら `ticket_completed`                    |
| `enqueueTicketMoved()`            | ステータスだけの変更(`changeTicketStatus` = `updateTicketStatus` / かんばんの DnD)、report の承認による完了(`agent-decision.ts`)         | 完了へ動いたら `ticket_completed`                                                   |
| `enqueueTicketCompletedByMerge()` | `completeTicketByMerge`(`git-webhook.ts` の PR / MR マージによる自動完了)                                                                | `ticket_completed`(操作者なし)                                                      |
| `enqueueTicketMergeHeld()`        | `completeTicketByMerge`(未達の受け入れ条件があり、自動完了を保留したとき)                                                                | `ticket_merge_held`(操作者なし)                                                     |
| `enqueueTicketCommented()`        | `ticket-mutation.ts` の `insertComment` / `updateComment`(Web と MCP のコメント、承認 / 差し戻しの返信、`propose_child_tickets` の plan) | `mention`、種別がアナウンスのコメントを投稿したら `announcement`                    |
| `enqueueAgentRunFinished()`       | `agent-run.ts` の実行を閉じる 3 経路                                                                                                     | `agent_run`                                                                         |
| `runDueRemind()`                  | `notify-due-worker.ts`(5分ごと)。操作ではなく時刻を起点にする唯一のトリガーなので `notify-due.ts` に分けている                           | `ticket_due`(操作者なし)                                                            |
| `notifyWikiAnnouncementNow()`     | Wiki のページの「今すぐ通知」。予約は `wiki-announcement-notify-worker.ts`(1分ごと)が `runWikiAnnouncementSchedule` で送る               | `wiki_announcement`([Wiki アナウンス](#wiki-アナウンス))                            |

呼び出し元は「何が起きたか」(前後の状態・増えたメンション)を渡すだけで、発火の判断はしない。

### 発火の条件

| イベント            | 条件                                                                                                                                                                                                                                                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mention`           | 増えたメンションがあるとき。本文を編集し直すたびに同じ相手へ通知しないよう、**増えた分だけ**を宛先にする(差分は呼び出し元が取る)                                                                                                                                                                                                                                    |
| `ticket_assigned`   | 担当者が実際に変わって、かつ新しい担当者がいるとき(外しただけでは知らせる相手も内容も無い)。作成時に担当者を付けるのも同じ扱い                                                                                                                                                                                                                                      |
| `ticket_created`    | チケットを作成したとき。常に発火する(送るかはボードの設定次第)                                                                                                                                                                                                                                                                                                      |
| `ticket_completed`  | **完了レーンへ入った瞬間だけ**。完了のまま並べ替えても、完了から戻しても発火しない。最初から完了で作った場合は作成と併せて発火する。Git 連携(GitHub / GitLab)の PR マージによる自動完了でも発火し、そのときは操作者の無いシステム由来の通知になる(文面に PR を出す)                                                                                                 |
| `agent_run`         | 実行が終了したとき(成功 / 失敗 / スキップ)。開始時は通知しない                                                                                                                                                                                                                                                                                                      |
| `ticket_merge_held` | PR / MR のマージで完了にするはずが、ボードの判定(`mergeCriteriaCheck`)で未達の受け入れ条件が残り、完了を保留したとき。同じ PR / MR の保留が変更履歴(`mergeHeld`)にあるか、最後のステータス変更より後に保留済みなら発火しない(再配信や別の PR / MR で重ねない)。DM は担当者(人)、担当がエージェント / 未割り当てなら作成者へ。どちらも今チケットを閲覧できる場合だけ |
| `announcement`      | 種別がアナウンスのコメントを**投稿したときだけ**。流れる先が無い(`isChannelNotifyEnabled()` が偽)なら発火しない。編集では種別を渡さないので発火しない(直すたびにチャンネルへ流さない)。記法を落とした本文が空なら発火しない                                                                                                                                         |

`ticket_assigned` は DM とチャネルの両方を持つので、**DM を届ける相手がいない場合も発火する**。
自分で自分を担当にした場合と担当がエージェント用ユーザーの場合は DM の宛先を空にするだけで、
チャンネルへは「誰が担当になったか」を知らせる。

**作成と同時に付けた担当は、作成の通知にまとめる。** チャンネルで「作成しました」「担当者に指定しました」の 2 通に分かれないよう、
`enqueueTicketCreated()` は `ticket_created` のペイロードに担当者の名前(`assigneeName`)を載せ
(文面は「〇〇さんが〇〇さんを担当者にしてチケットを作成しました」)、`ticket_assigned` には `onCreate: true` を付ける。
宛先の解決(`notify-recipient.ts`)は `onCreate` の `ticket_assigned` を、`ticket_created` も届くチャンネルへは送らない。
担当者の変更だけを選んだチャンネルと、担当者本人への DM には従来どおり届く。作成後の担当変更には `onCreate` が付かないので、
作成の通知が届くチャンネルへも送る。

**操作した本人は宛先から外す**。判断は展開時(`notify-fanout.ts`)の 1 か所にあるので、
規則で導いた宛先(依頼者など)にも同じように効く。

### 変更前の状態は追加の問い合わせ無しで取れる

`assertTicketAccess()` が返す `TicketAccess` に `assigneeId` / `status` が入っているので、
認可の問い合わせでそのまま読める。差分検出のために SELECT を増やす必要はない。

ステータスだけを変える経路(`updateTicketStatus` / かんばんの DnD)は通知に載せる表示IDや件名を
読んでいないので、`enqueueTicketMoved()` が**発火が決まってから引く**。並べ替えのたびに
SELECT が増えることはない。

### 文面に出すものは投入時に確定させる

操作した人の表示名・コメントの抜粋・チケットの表示IDと件名は、投入の時点でペイロードへ入れる。
配信は遅れて走るため、そのときにはコメントやチケットが消えていることもある。

- 件名は `[表示ID] チケットタイトル`。リンク先は `/t/<表示ID>`(コメント経由はコメントの位置までフラグメントを付ける)
- 文面は宛先ユーザーのロケールで組み立てる(チャンネル宛は既定ロケール固定)
- メールと Slack はキューの上では独立した配信行になる。片方のチャネルが失敗してももう片方は止まらない
- Slack は投入直後に届くが、**メールは最大 5 分遅れる**([まとめて1通にする](#まとめて1通にする))

### 期日のリマインド

`ticket_due` だけは操作ではなく時刻を起点に発火する。専用のワーカー(`src/lib/notify/notify-due-worker.ts`、
`DUE_REMIND_TICK_MS` = 5分ごと、起動1分後から)が `runDueRemind()`(`src/lib/notify/notify-due.ts`)を回し、
投入した通知の配信はほかの通知と同じく通知ワーカーが行う。

- **宛先と送る時刻**: 宛先は `ticket_merge_held` と同じ担当者(人)、担当がエージェント / 未割り当てなら作成者。
  期日は日付だけ(UTC 0:00)なので、宛先のタイムゾーン(`User.timezone`、無ければ `DEFAULT_TIMEZONE`)で
  今日が期日の前日なら `day_before`、当日なら `due_day` とし、`DUE_REMIND_MINUTES`(9:00)を過ぎてから投入する(`dueRemindKind()`)。
  候補は期日が UTC の今日 -1 日〜 +2 日のチケットで、どのタイムゾーンの「今日 / 明日」も覆う
- **送らないもの**: 完了済み、アーカイブ済みボード、宛先が人でない、宛先が今はチケットを閲覧できない(投入の直前に `ticketOwnerIds` と突き合わせる)、
  宛先が `ticket_due` をどのチャネルでも ON にしていない。
  設定が OFF の宛先には送信記録も作らないので、その日のうちに ON にすれば次の周で届く。
  期日を過ぎたもの(ワーカーが止まっていた間の分)は後から送らない
- **二重送信の防止**: 投入と同じトランザクションで `TicketDueReminder`(`ticketId` + `kind` + `dueDate` で一意)を
  `createMany({ skipDuplicates: true })` で作り、作れたときだけ投入する。多重に走っても一方だけが送る。
  期日ごとに記録するので、期日を変えると変更後の期日で改めて送られる(チケット更新側で記録を消す必要が無い)。
  期日から30日を過ぎた記録はメンテナンスの掃除で消す
- **流量**: 操作者の無い投入は流量制限(`notify-enqueue.ts`、1分あたり120件)の枠を共有するので、
  1周の投入を `DUE_REMIND_BATCH`(50件)までに抑え、残りは次の周で拾う(閲覧できない宛先の候補は数えない)。
  それでも枠が埋まって捨てられた(`enqueueNotify` が false を返した)ときは、送信記録ごとロールバックしてその周を打ち切る
  (記録だけが残ると、その日はもう送れない)
- **配信時の再確認**: 宛先の解決(`notify-recipient.ts`)で、チケットが未完了・ボードが未アーカイブで、期限が投入時のままかを見直す。
  メールの集約待ちの間に完了・期限変更したチケットへ、古い期限の知らせを送らない

## ユーザーごとの通知設定

`/account` の「通知設定」(`src/app/(sidenav)/account/notify.tsx`)で、イベント種別 × チャネルごとに ON/OFF を切り替える。項目数が少ないためフォームにせず切り替え即保存にしている。

- 保存先は `UserNotifySetting`(`userId` + `event` でユニーク)の `email` / `slack` / `webpush` 列。
  **列名は `NOTIFY_CHANNELS` と一致させる**(`filterNotifiable()` が `[channel]: true` で列を引く)
- **行が無い場合は全チャネル OFF** として扱うオプトイン方式。ON にしたときだけ行が作られるので、全ユーザー分の初期行を用意しなくてよい。絞り込み(`filterNotifiable()` / `src/lib/notify/notify-setting.ts`)も ON の行だけを引いて残す
- スイッチは**届く見込みがあるチャネルだけ**出す。メールは常に表示、Slack は連携を利用できるユーザー、
  Webプッシュは端末を 1 つ以上登録済みのユーザーに限る

## メール通知

有効になる条件(`MAIL_SEND`)は [notifications.md](../admin/notifications.md#メール通知の前提) を参照。宛先は `User.email`。

- `MAIL_SEND` 未設定の環境では `isMailConfigured()`(`src/lib/mail.ts`)が false になり、**通知メールは送信を試みずスキップされる**(OTP メールなど他の送信は `Unable to send email` エラーになる)
- 1 通ずつ送信し、1 通の失敗で残りの宛先を巻き添えにしない(失敗した配信だけが再試行に回る)

### まとめて1通にする

メールだけは配信時刻を `NOTIFY_EMAIL_WINDOW_MS`(5 分)で区切った**次の境界へ丸める**
(`nextEmailWindowAt()` / `src/lib/notify/notify-schedule.ts`)。同じ区間に発生した通知は同じ時刻へ
寄るので、取り出しの時点でユーザー単位にまとめれば必ず 1 通になる。

個々の通知は最大 5 分遅れる代わりに、**ユーザーあたり 5 分に 1 通**が構造的に保証される。
「1 通目は即時、以降まとめる」方式は最終送信時刻の状態管理が必要になるので採らない。

| 件数   | 件名                                            | 本文                                                                           |
| ------ | ----------------------------------------------- | ------------------------------------------------------------------------------ |
| 1 件   | `[表示ID] チケット名`(本文を開かずに判別できる) | `mail_notify_body` / `mail_notify_excerpt_body`                                |
| 複数件 | `mail_digest_subject`(件数だけを示す)           | `mail_digest_body` に `mail_digest_item` / `mail_digest_item_excerpt` を並べる |

- 1 通に載せる項目は `MAX_DIGEST_ITEMS`(20)で頭打ちにし、超過分は `mail_digest_more` の 1 行へ畳む。
  通知が溜まったときに本文が際限なく伸びないようにするため
- 通知が停止できることの案内は本文に 1 回だけ出す(項目ごとには繰り返さない)
- まとめた 1 通は**成否も一括**で反映する。送れなかった場合は同じ組がそのまま再試行に回るので、
  一部だけが二重に届くことはない
- HTML テンプレートは作らない(プレーンテキストのみ)

## Slack DM

届く条件(環境変数・管理者による有効化・本人の連携の 3 段)は [notifications.md](../admin/notifications.md#slack通知の前提) を参照。
どれかを満たさない相手は宛先から自然に消えるだけで、エラーにはならない。

- 環境変数の判定は `hasSlackCredentials()`(`src/lib/slack/slack-account.ts`)
- 管理者の設定(有効化・許可グループ)は kvs の `SLACK` グループに保存する
- 本人の連携は `account.providerId = 'slack'` の行

送信は逐次で行い、Bot トークンが無効(`revoked`)と判定された時点で残りを打ち切る
([再試行と失敗](#再試行と失敗))。未連携のユーザーは展開の時点で宛先から外すので、
送っても必ず失敗する配信行は作らない。

DM・ボード・Wiki のチャネル通知で共用する `buildLinkMessage()` は、section の `mrkdwn` に `verbatim: true` を指定する。
自由入力に含まれるメンションや URL の自動変換は止まり、明示的なリンクやメンションの特殊記法は有効なままになる。
URL までリンクにならないのは困るので、本文と抜粋にある http(s) の URL は `linkifySlackText()` がエスケープと一緒に明示リンク(`<url>`)へ変換する。

- コード(`` ` `` / ` ``` `)の中の URL は変換しない
- URL の範囲は `RE_PLAIN_URL` / `splitBareUrl()`(`notify-markdown-syntax.ts`)で決める。ASCII の範囲だけを拾い、続く日本語や末尾の句読点は含めない
- 途中で切れたとみなせる URL は、別のページを開かせないよう変換しない(抜粋の上限で切れて末尾が `…` のもの、`|` が続くもの、日本語のドメイン、日本語が続くもの)。ただし「を参照」のように「を」で続く場合や、`(参照)`・`[注]` のような注記は本文とみなす
- ラベル付きリンクの `ラベル (URL)` は、URL 内の対応する丸括弧を飛ばし、外側の閉じ括弧で区切る。直後の英字や次のリンクのラベルは含めない
- section の上限で切るときは、リンクや文字参照の途中で切れた末尾を落とす
- 通知バナーの `text` と、Slack が自分でリンクにする markdown ブロックでは変換しない

通知バナーの `text` でも `link_names` を渡さず、メンションの自動変換を有効化しない。

対象を開く導線は、見出しと末尾(`openLabel`。先頭に 🔗 を付ける)の文字リンクにする。Block Kit のボタンは `url` だけのものでも、押すたびに Slack がアプリの応答を求める。
受け口(Interactivity の Request URL)が無いと利用者に注意が出るため使わない。

## Webプッシュ通知

届く条件(VAPID 鍵・端末の購読・通知 ON の 3 段)は [notifications.md](../admin/notifications.md#webプッシュ通知の前提) を参照。

- 購読の登録・解除は `/account` の「通知設定」内にある「Webプッシュ通知」(`webpush.tsx`)。
  チェックボックスを有効にする手段なので、通知設定と同じセクションに置いている
- 鍵の判定は `isWebPushConfigured()`。未設定なら購読 UI ごと出さず、通知も送信を試みずスキップする
- 端末の購読の保存先は `WebPushSubscription`
  - 購読の同一性はエンドポイントで決まる。既に**別の利用者**の行があるエンドポイントは、`p256dh` / `auth` まで一致する場合
    (同じブラウザで別のアカウントにログインし直した)だけ持ち主を移す。エンドポイントを知っただけの登録は黙って無視する
  - 画面からの登録(`subscribeLocalPush`)は、ブラウザに既存の購読があれば鍵が同じでも解除して作り直し、旧エンドポイントを
    `replacedEndpoint` で報告する。第三者に先に登録された行があっても、新しいエンドポイントで登録し直せる
- **端末を 1 つも登録していない間は `webpush` のスイッチを出さない**(届かないスイッチを見せない)

> ⚠️ **公開鍵も `NEXT_PUBLIC_*` にはできない。** 配布物は事前ビルド済みのイメージで、
> `NEXT_PUBLIC_*` はビルド時にインライン化されるため起動時に渡した値が入らない。
> 購読の登録では Server Action(`getWebPushPublicKey`)で実行時に返す。

### 実装

- 送信は `web-push`(RFC 8291 の本文暗号化と RFC 8292 の VAPID JWT)に任せる。
  結果は `classifyWebPushStatus()` で Slack と同じ語彙(`DeliveryOutcome`)へ落とすので、
  再試行の判断は `notify-queue.ts` の 1 か所で済む
- **1 配信行に対して送信先が複数になる**(1 ユーザーが複数端末を登録できる)。
  1 台でも送れたら `ok` にする(再送すると届いた端末に二重で出てしまう)
- `404` / `410` は購読の失効なので**行ごと削除**する。放っておくと失敗する宛先を送り続ける
- `401` / `403` は鍵の不正。一部の端末だけならその購読を消す。利用者の全端末が鍵の不正の場合は、
  VAPID の構成障害か、古い鍵の購読しか持たない利用者かを同じ周の他の利用者の結果で見分ける
  - 他の利用者へ届いたら端末側の問題として、その利用者の購読を消して諦める
  - 別々の利用者で 2 人続いたら構成障害として打ち切り、判断待ちの行は順番を後ろへ回して未処理へ戻す
  - 判断材料が無いまま周が終わったら、通常の失敗として再試行へ回す(1 人の古い購読でチャネル全体を止めない)
- 1 ユーザーの購読は `MAX_WEBPUSH_SUBSCRIPTIONS`(10)で頭打ちにし、超えた分は古い順に消す
  (端末を買い替えるたびに積み上がると 1 回の通知で叩く先が際限なく増える)
- 通知の `tag` には文面の組み立て(`notify-content.ts`)が返すまとめキー(`NotifyContent.tag`)を入れる。
  チケットの通知はチケット ID、Wiki のアナウンスは `wiki:<pageId>` で、同じ対象の通知は端末上で 1 件に畳まれる
- エンドポイントは利用者が申告した URL がそのままサーバーの接続先になるので、内部へ繋がせない
  - 保存時と送信時に URL の形を検査する(`webpush-endpoint.ts`。https・既定ポートのみ、`localhost` / 私設・予約・特殊用途(文書用・破棄専用・6to4 など)の IPv4 / IPv6 を拒否。
    IPv4 射影・IPv4 互換・NAT64(`64:ff9b::/96`)は埋め込まれた IPv4 で判定する。6to4(`2002::/16`)は埋め込まれた IPv4 を問わず拒否する)
  - 名前解決すると内部を指すホスト(`127.0.0.1.nip.io` など)は、接続時の名前解決を同じ判定で止める(`webpush-address.ts` の `webPushAgent`)。
    接続に使う解決結果そのものを見るので、DNS リバインディングでも内部へは繋がらない。止めた購読は消して `unlinked` にする
  - 私設アドレスで動かす自前のプッシュサービスへは送れない

### Service Worker

`public/sw.js`(Next のビルド対象外。ルートスコープを取るため `public/` に置く)。

- `push` → `showNotification`。`userVisibleOnly: true` で購読しているので**受け取ったら必ず通知を出す**
  (出さないとブラウザが「バックグラウンドで動作しました」の代替通知を出す)。
  ペイロードが読めない場合も既定の文面で出す
- `notificationclick` → 同一オリジンのタブがあれば `focus()` して目的の画面へ移し、無ければ `openWindow()`
  (タブが増え続けないようにする)
- `pushsubscriptionchange` → 再購読して `/api/webpush/subscribe` へ報告する。
  **Service Worker から Server Action は呼べない**ため、このルートだけを別に用意している
  (門番はセッション確認だけなので、確認を通す前に本文を解釈しない)。
  `event.oldSubscription` が無くて `applicationServerKey` を埋められない場合は
  `/api/webpush/key` から実行時の公開鍵を引く
- `install` で `skipWaiting()`、`activate` で `clients.claim()`。更新を配ったあと古い Service Worker が
  残ると通知の出方が端末ごとに食い違う

PWA manifest は `src/app/manifest.ts`(`display: 'standalone'`、アイコンは `public/icon-192.png` /
`icon-512.png`)。`/sw.js` と `/manifest.webmanifest` はルート直下の拡張子付きのパスなので、
Proxy が `isProxyAuthBypassPath()` で素通しにし、認証をかけずに配信される(メンテナンスモードでは遮断される。
[アクセス制御の仕組み](screens.md#アクセス制御の仕組み))。

### iOS / iPadOS の判定

対応する OS と起動方法の制約は [notifications.md](../admin/notifications.md#ios--ipados-の制約) を参照。

- Safari のタブでは `window.PushManager` が存在しない(ホーム画面に追加した standalone 起動の場合だけある)
- 権限の要求は**ユーザー操作(クリック)から直接**呼ばないと拒否される
- iOS でタブから開いている場合は「ホーム画面に追加してください」の案内を出す
  (非対応ブラウザとは案内を分ける)

## ボードごとのチャネル通知設定

`/boards/[id]/settings` の「チャネル通知」(`channel-notify.tsx`)で、**通知先チャンネル 1 つと
通知するイベントの ON/OFF** を選ぶ。保存先は `BoardNotifySetting`(`boardId` + `event` でユニーク)。

- **行が無いイベントは通知しない**オプトイン方式。通知先が未選択、またはイベントが 1 つも ON でない
  場合は行を全部消す
- テーブルはイベントごとに別のチャンネルを持てる形にしてあるが、画面からは有効なイベント全行へ
  同じチャンネルIDを書く。イベント別チャンネルが必要になってもマイグレーションが要らない
- 設定できるのはボードの `owner` と管理者(`assertBoardAccess(..., 'manage')`)。
  プライベートボードは他の構成変更と同じく `assertTeamBoard` で弾く
- 保存時に一覧と突き合わせ、含まれないIDは弾く(設定できたように見えて通知だけ届かない状態を作らない)
- 宛先は配信直前に `getBoardNotifyChannels()` が引くので、**設定を消した後に投入された分も送られない**
- 差分更新にせず総入れ替えにしているのは、部分更新の分岐を作らないため

`ticket_created` / `ticket_completed` / `announcement` はチャネル通知だけのイベントで、`UserNotifySetting` には出ない
(個人ごとに「このボードのチケット作成を知りたい」は表せないため)。

### アナウンス

リリースのお知らせなど、ボードメンバーへ知らせたい内容を流すためのイベント。操作に連動する他のイベントと違い、
**利用者が書いた本文そのものが知らせたい内容**なので、文面の作り方が異なる。

- 発信はコメント種別 `announcement` の投稿(Web の送信メニュー / MCP の `add_ticket_comment`)。記録はチケットのコメントとして残る
- 本文は `announcementText()`(`notify.ts`)で組み立てる。`commentExcerpt()` と同じく記法を落とすが、
  リリースの要点を読めるよう**改行・箇条書き(`•`)・リンクの URL を残す**(相対パスのリンクは外から開けないのでラベルだけ)。
  コード(インライン / ブロック)と URL(リンク・自動リンク・本文に直接書いたもの)は、記法の除去がかからないよう退避してから中身をそのまま戻す
  (`**/*.ts` や `__init__.py` の記号を落とさない)。リンク・自動リンクの URL は `toBareUrl()` でエスケープを戻し、
  日本語や `|`、末尾の記号を符号化する(残すと、配信時に URL の一部とみなされない)。コードは Slack の mrkdwn で `*` などが書式として読まれないよう、
  行ごとに `` ` `` で囲む(`` ` `` を含む行は ` ``` ` で囲み、` ``` ` を含む行はそのまま)。コード内のメンション記法も `@表示名` にする。
  記法の正規表現・退避と復元(`createKeeper()`)・文字参照の復元などの部品は `notify-markdown-syntax.ts` に置き、Wiki アナウンスの `announcementMarkdown()` と共有する。
  区切り線の記号列は共通で、抜粋では字下げの深さにかかわらず除去し、Markdown ブロック数の見積もりでは字下げ 3 文字までを数える。
  表示名は画面と同じくボードのメンバーからだけ引き、引けなければメールアドレスのまま出す(ボード外のユーザーの名前をチャンネルへ流さない)。
  上限は `NOTIFY_ANNOUNCEMENT_MAX`(2000 文字)で、見出し・本文と合わせても Slack の section 上限(3000)に収まる
- Slack では抜粋の位置に引用として出す。`buildLinkMessage()` は抜粋を行ごとに `>` を付けて引用にする
  (mrkdwn の引用は行頭の `>` でしか続かない)
- リンク先はアナウンスしたコメントの位置(`/t/<表示ID>#comment-<id>`)
- `enqueueTicketCommented()` は、アナウンスをチャンネルへ流す投入をしたかを返す(流れる先が無い・流量制限で捨てた・本文が空なら `false`)。
  流れる先の判定は `isChannelNotifyEnabled()`(ボードの設定 + Slack 連携の有効状態。展開時と同じ条件)。
  `insertComment()` の `announced` として、Web の送信結果の表示と MCP の応答に使う
- MCP は投稿するかを利用者に決めさせる(人の経路は `userApproved=true` が要り、エージェントの経路は管理者がアナウンスを委任したときだけ投稿できる)。
  詳細は [mcp-server-internals.md](mcp-server-internals.md#アナウンス)
- アナウンスはエージェントへの返信に数えない(plan / report の承認・差し戻しボタンを消さず、revise も走らせない)。
  詳細は [承認 / 差し戻し](agent-runner-internals.md#承認--差し戻し) を参照

## Wiki アナウンス

Wiki のアナウンス用スペースのページを、スペースに設定した Slack チャンネルへ流すイベント(`wiki_announcement`)。
ほかのイベントと違い**チケットを参照しない**ので、通知基盤のうちチケットを前提にしていた所を一般化している。

| 対象                            | 扱い                                                                                                                                                                                                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ペイロード(`notify-payload.ts`) | `scWikiAnnouncement` は `scTicketRef` を継承しない。スペース・ページ(`KEY/番号`・タイトル)・種類・送信者名・抜粋を持つ                                                                                                                                   |
| 文面(`notify-content.ts`)       | 件名は `[KEY/番号] タイトル`、リンクは `/wiki/KEY/番号`。初回(`published`)と更新(`updated`)で本文を分ける。末尾のリンクの文言(`openLabel`)は「ページを開く」、まとめキー(`tag`)は `wiki:<pageId>`(Webプッシュは送らないが、どのイベントも文面が必ず返す) |
| Slack(`notify-slack.ts`)        | 文面の `openLabel` をそのまま末尾のリンクの文言にする(チケットの通知は「チケットを開く」)                                                                                                                                                                |
| 宛先(`notify-recipient.ts`)     | DM は空。チャンネルは**配信時点の** `WikiSpace.announceSlackChannelId`(区分は作成後に変わらないので、値を持つのはアナウンス用スペースだけ)                                                                                                               |
| 定義表(`notify.ts`)             | `NOTIFY_EVENT_SPEC` で `dm: false` / `channel: 'space'`。個人設定とボード設定には出ない                                                                                                                                                                  |

- 送る操作は保存とは別で、`src/lib/wiki/wiki-announcement-notify.ts` にまとめている。送れるのは `canWrite`(editor 以上、未アーカイブ)。
  スペース行を `shareLockWikiSpace`(FOR SHARE。`src/lib/wiki/wiki-lock.ts`)でロックして、アーカイブ・ページの削除(どちらも排他ロック)と直列にする。
  送れる状態か(アーカイブされていない・通知先のチャンネルが設定済み・Slack 連携が有効)は `wikiAnnounceReadiness()` 1 か所で判定し、
  今すぐ・予約・画面の表示(`available`)・予約の送信(見送りの理由)で使う
- 予約と履歴は `WikiAnnouncementNotify` の 1 テーブルで兼ねる(`NotifyDelivery` は送れたら消えるので履歴にならない)。
  状態は `scheduled` / `sent` / `canceled` / `skipped`。`sentAt` は `sent`、`skipReason` は `skipped` のときだけ持つ(CHECK 制約)。
  ページの削除は論理削除なので履歴は残り、`pageId` の外部キーの Cascade でページの物理削除(保持期間の後)・スペースの削除とともに消える
- **今すぐ** : `sent` の行の作成と `enqueueNotify()` を同じトランザクションで行う。流量制限で投入できなければ `TOO_MANY_REQUESTS` にしてロールバックする
- **予約** : `scheduled` で保存するだけ。日時は 15 分刻みに限る(時差は 15 分の倍数なので、UTC で揃っていればどのタイムゾーンでも揃う。変更の画面が刻みで出しても、保存済みの時刻がずれない)。変更で日時を変えていなければ、画面は保存済みの時刻をそのまま送る(夏時間の終わりの重なる時間帯で `zonedMinutes` が早い側を選んでずれるのを防ぐ。`resolveWikiAnnounceScheduledAt`)。変更・取り消しは `updateMany({ where: { id, status: 'scheduled' } })` で行い、
  件数が 0 なら `WIKI_ANNOUNCE_NOT_SCHEDULED`。変更した人を送信者(`senderId`)に置き換え、送る時点の権限もその人で確かめる
- **ワーカー**(`wiki-announcement-notify-worker.ts`): `createWorkerLoop` で 1 分ごとに回す。`NOTIFY_WORKER_ENABLED` に従う。
  1 周の処理は `createWikiAnnouncementScheduleRunner()` が作り、周をまたぐカーソルはそのクロージャが持つ(モジュールの変数にしない)
  - 期限の来た `scheduled` の ID を引き、1 件ずつトランザクションを分けて、スペース行を `FOR SHARE` でロックしてから予約行を `FOR UPDATE SKIP LOCKED` で取り直す(ロックの条件にも `status` と `scheduledAt` を入れる)。スペース行を先に取るのは、利用者の操作と同じ順にしてアーカイブ・ページの削除・通知先の変更と直列にするため(予約行を先に取ると、スペース行の後に予約行を待つページの削除とデッドロックする)。
    利用者の変更・取り消しが行を持っている間は飛ばし、ワーカーが持っている間は利用者の更新が待ってから `status` を見直す
  - 送る時点のページ・スペース・送信者を引き直し、満たさなければ `skipped` にして理由(`skipReason`)を残す:
    `page_deleted`(削除済みのページ)/ `archived` / `channel_unset` / `slack_disabled` / `no_permission`(退会・BAN を含む)。
    BAN の期限は、予約ごとに送信前の判定時点の時刻で確かめる
  - 候補は `scheduledAt, id` の順に `WIKI_ANNOUNCE_BATCH` 件ずつ、前の続き(カーソル)から読む。流量制限に当たった送信者の分は読み直しの条件で外す。
    送れない予約(流量制限・想定外の例外)が先頭に溜まっても後ろの予約は止まらない。1 周で送るのは `WIKI_ANNOUNCE_BATCH` 件、読むのは `WIKI_ANNOUNCE_SCAN_MAX` 件まで。上限で打ち切った周は、次の周をその続きから始める(末尾まで読んだら先頭へ戻る。カーソルはプロセス内の runner が持つ)ので、失敗し続ける予約が読む上限を超えて溜まっても後ろは止まらない
  - 満たせば**送る時点の最新のタイトルと本文**で `enqueueNotify()` して `sent` にする。流量制限で投入できなければ予約のまま残し、その送信者の分だけをこの周で飛ばす(ほかの送信者の予約は遅らせない)
  - 1 件の失敗(想定外の例外)はログに残して次へ進む。行は予約のまま残り、次の周でやり直す
- 予約の作成は、ページ行を `FOR NO KEY UPDATE` でロックしてから予約中の件数を数える(スペース行の共有ロック同士は競合しないので、1 ページの上限 `MAX_WIKI_ANNOUNCE_SCHEDULED_PER_PAGE` を同時の作成で超えないように)
- `sent` は通知キューへ投入したことを表す。宛先は配信時点のスペースの設定から引くので、投入の後にチャンネルを外した・Slack への投稿に失敗した場合でも `sent` のまま残る(投稿の失敗はほかの通知と同じくログにだけ残る)
- ページの削除は、同じトランザクションで配下を含む予約を `skipped(page_deleted)` にする(復元しても予約は戻さない)
- 本文は Slack の markdown ブロック(`{ type: 'markdown', text }`)で送る。ペイロードの `markdown` は本文を `announcementMarkdown()`(`notify-markdown.ts`)に通したもの。`buildLinkMessage()` は section(見出し・文面・一言)→ markdown → section(対象を開くリンク)の順に組む
  - Slack は markdown ブロックを header / rich_text / table / divider などのブロックへ変換して描画する。変換後もメッセージの上限(50 ブロック、テーブルのセルの合計 10,000 文字・1 テーブル 100 行)が掛かり、超えると `invalid_blocks` で落ちる
  - `announcementMarkdown()` は記法を残し、コードの中身は変えない。画像は代替テキスト、相対パスのリンクはラベルだけ、生の HTML タグは落とす。文字参照は実体へ戻してから `&` `<` を `&amp;` `&lt;` にエスケープする(`<!channel>` などを効かせないため。`>` は引用の記法なので残す。コードの中は Slack が記法として読まず、エスケープするとそのまま出るので触らない)
  - 改行は LF に揃えてからコードの囲みと見出しを判定する。外部リンクは山括弧で囲まれた URL とラベル内のインラインコードも保持する。本文・抜粋・一言を切り詰めるときはサロゲートペアの途中で切らない
  - 上限は `WIKI_ANNOUNCE_MARKDOWN_MAX`(markdown ブロックの合計の上限 12,000 文字)。ほかに、別のブロックになる要素(見出し(`#` / `===`)・テーブル・区切り線)を `MARKDOWN_SPLIT_MAX` 個、テーブルを `MARKDOWN_TABLE_ROWS_MAX` 行・合計 `MARKDOWN_TABLE_CHARS_MAX` 文字までにし、超える行の手前で切って `…` の行を足す(コードブロックの途中なら囲みを閉じる)
  - それでも Slack が blocks を受け付けなかった(`invalid_blocks` / `invalid_blocks_format` / `msg_blocks_too_long`。投稿されていない)ときは、`postSlackMessage()` が控え(markdown ブロックを外して抜粋を引用にしたもの。`deliverSlack()` が組む)で送り直す。投稿されたか分からない失敗では送り直さない(二重投稿を避ける)
- メンションは利用者の入力から作らない。`WikiAnnouncementNotify.mention`(`none` / `here` / `channel`)を送る時点で読み、`none` 以外のときだけペイロードの `mention` に載せる(`payloadOf()`)。
  文面では `NotifyContent.slackMention` に写し、`deliverSlack()` が markdown で組むものと控えの両方の `buildLinkMessage()` に渡す。`buildLinkMessage()` は `<!here> ` / `<!channel> ` を通知バナー(`text`)の先頭と最初の section の先頭に付ける。
  section では見出しのリンクの予算(`SECTION_TEXT_MAX`)からメンションの分を差し引いて組むので、上限で切っても記法は壊れない。`text` は行末から切るので先頭のメンションは残る。
  一言・件名・本文のエスケープに加え、section の `verbatim: true` で自由入力の `@channel` などの自動変換も止める。`mention` を持たない行(付けない行と、メンションを足す前に投入されたキューの行)はメンション無しで送る
- 抜粋 `excerpt` は本文を `announcementText()` に通したもの(`WIKI_ANNOUNCE_EXCERPT_MAX` = 3000 文字に丸める)。通知バナー(`text`)と、markdown ブロックで送れなかったときの引用に使う。`markdown` を持たない旧形式の行も引用で出す。Wiki の本文はボードのメンバーを持たないので、メンションの名前は引かない
- 一言はペイロードの `message` に分けて持ち、文面(「〜さんがアナウンスを公開しました」)に続けて引用の外に出す。利用者がそのまま書いた文なので記法を落とさない(Slack のエスケープと URL のリンク化は配信時の `buildLinkMessage()` が行う)。上限は `MAX_WIKI_ANNOUNCE_MESSAGE`(200 文字)で、上限を 2000 文字から下げる前に予約された一言も、送る時点でこの長さに丸める。`message` を分ける前に投入されたキューの行は、一言があれば `excerpt` に一言が入っており、従来どおり引用に出る
- 一覧・サイドバーのバッジ(`listWikiAnnouncements()` の `notifyState`)と履歴は、送る側の情報なので editor 以上にだけ返す

## エージェント実行結果の通知

AIエージェントの自動運用([agent-runner.md](../admin/agent-runner.md))は無人で動くため、実行履歴を見に行かないと結果が分からない。
宛先と文面の種類(運用者向け)は [notifications.md](../admin/notifications.md#エージェント実行結果の通知) を参照。
宛先は 2 つあり、1 回の発生から両方へ展開される。

| 宛先             | 誰に届くか                               | 設定                               |
| ---------------- | ---------------------------------------- | ---------------------------------- |
| DM               | **チケットの作成者**(処理を依頼した本人) | `/account` の通知設定(`agent_run`) |
| Slack チャンネル | ボードを見ている人                       | ボードのチャネル通知(`agent_run`)  |

**どちらの宛先も規則で導けるので、配信直前に `notify-recipient.ts` が引く。**
DM は `ticketRequesterIds()`(エージェント用ユーザーは DM を読まないので除き、チケットが削除済みなら空)、
チャンネルは `getBoardNotifyChannels()`。トリガー側は宛先を渡さない。

入口は `enqueueAgentRunFinished()`(`src/lib/notify/notify-trigger.ts`)ただ 1 つ。キューへ投入するだけなので、
送信の失敗はエージェントの実行記録へ波及しない。

- **チャンネル未設定でも DM は送る**(宛先ごとに独立している)
- **通知するのは実行が終了したときだけ**(成功 / 失敗 / スキップ)。開始時は通知しない
- 呼ぶのは実行が閉じる 3 経路すべて(`src/lib/agent/agent-run.ts`)。いずれも実行を閉じるトランザクションの中で呼ぶ

| 経路                              | 関数                 | 通知する条件                                                                                        |
| --------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------- |
| エージェント自身の報告(正常系)    | `finishAgentTask`    | 実行の行を実際に閉じたとき。ランナーを介さず MCP だけで動かした場合は実行の行が無いので通知もしない |
| ランナーの終了報告(保険)          | `finishAgentRunById` | 報告が無いまま閉じたときだけ。報告済みなら `finishAgentTask` が既に通知している(二重送信の防止)     |
| 時間切れ(`AGENT_RUN_TIMEOUT_MIN`) | `failStaleAgentRuns` | 潰した実行ぶん。まとめて時間切れになっても `MAX_NOTIFY_RECIPIENTS` 件で頭打ちにする                 |

- チケットが削除済みの実行は宛先のボードを辿れないので通知しない
- `finishAgentTask` は、処理状態の更新でチケット行をロックした後に通知用のチケット情報を取得する。
  これにより、ロックを取る前に確定したタイトル編集が通知に反映される
- 文面は実行後のチケットの処理状態(ペイロードの `state`)で変え、受け取った人が次にすることを示す。
  通知を合図に利用者が動く前提なので、実行の結果(成功 / 失敗)よりも「返信待ちか / 確認待ちか」を優先して伝える

| `state`   | 文面の趣旨                                               |
| --------- | -------------------------------------------------------- |
| `planned` | プランを投稿した。返信で承認・差し戻しをする             |
| `done`    | 対応を報告した。内容を確認して承認・差し戻しをする       |
| `failed`  | 失敗した(時間切れ・報告なしの終了を含む)。実行履歴を見る |
| `skipped` | 見送った。チケットのコメントを見る                       |

`state` は後から足した項目なので、持たない旧形式の行は従来の「◯◯の△△が完了(結果 / 所要時間)」で送る。

- 投稿には表示ID・チケット名・エージェント名・処理種別・結果・所要時間と、エージェントが報告した要約を載せる。
  要約は `commentExcerpt()` で記法を落として引用 1 行にし、**投入時に確定させる**
- 投稿のリンク先は**短縮URLではなくチケット詳細(`/tickets/<id>`)**。短縮URLはボードメンバーの
  可視スコープで解決するため、実行履歴の一覧(`agent-run-history.tsx`)と同じ判断に揃えている
- **チャンネル宛はロケールを解決する相手がいない**ので、文面は既定ロケール(`DEFAULT_LOCALE`)に固定する。
  DM は宛先ユーザーのロケールで組み立てる
- チャネル通知は `UserNotifySetting` のオプトインとは独立している(チャンネルの購読者を個人設定では
  表せないため)。ただし管理者が `/admin/settings` で Slack 連携を無効にすれば止まる
  (判定は展開時に行うので、無効化した後に投入された分も送られない)

### 通知先チャンネルの一覧

ボードのチャネル通知の選択肢は `listSlackChannels()`(`src/lib/slack/slack-server.ts`)が
`users.conversations` で取得する。

- `conversations.list` は Bot が未参加の公開チャンネルまで返すため、選んでも投稿時に `not_in_channel` で
  失敗するものが一覧に混ざる。`users.conversations` が返すのは**Bot が参加しているチャンネルだけ**なので、
  招待漏れによる設定ミスが構造的に起きない
- ただし参加は投稿権限を保証しない。read-only channel などでは `chat.postMessage` が
  `restricted_action_read_only_channel` を返して投稿が拒否される。`classifySlackError` はこれを
  `failed` に分類し、`callWithBotToken` が warn ログへ落とすだけで**画面には出ない**
- 一覧に出てこない = Bot が招待されていない、なので空のときは `/invite @Devuntu` を案内する
- 結果は 5 分キャッシュする。招待した直後は一覧に現れないことがある
- 保存時にも一覧と突き合わせ、含まれないIDは弾く(設定できたように見えて通知だけ届かない状態を作らない)
- スコープは `channels:read` / `groups:read`(不足していれば `missing_scope` が返る)
- **取得系のメソッドは form-urlencoded で送る**(`callSlackApi` の `encoding` に `'form'` を渡す)。
  Slack Web API が JSON ボディを受け付けるのは `chat.postMessage` / `chat.unfurl` のように
  `application/json` を明記しているメソッドだけで、`users.conversations` へ JSON を送ると
  パラメータが期待どおりに解釈されない。`types` が効かないとプライベートチャンネルが返らず、
  Bot 未招待と見分けが付かなくなる

## Slackでのチケットリンクのプレビュー

Slack に貼られたチケットURLを、Slack Events API の `link_shared` を受けて
`chat.unfurl` でカード表示に展開する(`src/app/api/slack/events/route.ts` → `src/lib/slack/slack-unfurl.ts`)。
Slack App 側の設定(マニフェスト・スコープ・Request URL)は [notifications.md](../admin/notifications.md#slack-app側の設定) を参照。

サイト側は認証必須のままなので、未認証の Slack クローラに OGP を読ませる方式は採れない。
代わりに **リンクを貼った本人の閲覧権限をサーバー側で検証してから展開する**。

対応する URL は 2 形式(`parseTicketUrl()` / `src/lib/ticket/ticket-id.ts`)。オリジンが `BETTER_AUTH_URL` と一致するものだけ受ける。

| 形式                    | 引き方                                              |
| ----------------------- | --------------------------------------------------- |
| `/t/{表示ID}`           | `findTicketIdByDisplayId()` で表示IDから引く        |
| `/tickets/{チケットID}` | uuid v7 の形式を確認してそのまま引く(詳細画面のURL) |

- カードのリンク先は**どちらの形式でも短縮URLへ正規化**する
- `link_shared` の `user`(Slack ユーザーID)を `account` テーブルで Devuntu ユーザーへ解決する。未連携なら展開しない
- 通知と同じ `canUseSlackAccount()` で管理者による有効化・許可グループを確認する
- 貼った本人が利用停止中なら展開しない。期限付きの利用停止は `isUserBanned` で判定する
- `getTicketAccess()` で閲覧権限を確認する。見えないチケットは展開せず URL のまま残す(未存在と権限不足は区別しない)
- プライベートボードのチケットは本人に見えていても展開しない(カードはチャンネルの全員に見えるため)
- 1 メッセージあたりの展開は 5 件まで
- カードには表示ID・チケット名・ステータス・優先度・担当者・期限を載せる。文言は貼った本人のロケールで解決する

展開先は `link_shared` の `unfurl_id` + `source` で指定する。これは投稿済みメッセージでも
**入力中(送信前)のプレビュー**でも付くため、貼った時点でカードが見える。
入力中のイベントは `channel` が `COMPOSER` という実在しない値になるので、`channel` + `message_ts` は
`unfurl_id` が無い場合のフォールバックとしてのみ使う。

### 展開されるのはアプリが参加している会話だけ

**イベントが届くこととカードを出せることは別**なので注意する。
Slack は `links:read` があると **アプリが参加していない公開チャンネルにも `link_shared` を送る**
(そのためイベントに `is_bot_user_member` が入っている)。一方 `chat.unfurl` はアプリが会話の参加者でないと
`not_in_channel` で失敗するため、参加していないチャンネルの投稿は展開できない。

`is_bot_user_member` が false のイベントは `chat.unfurl` を呼ばずに打ち切る(`src/lib/slack/slack-unfurl.ts`)。

展開されない場合は `slack unfurl skipped` のデバッグログに止まった段階が `reason` で出る
(`bot is not in the channel` / `unlinked user` / `no ticket url` / `no viewable ticket`。
オリジン不一致なら `baseUrl` も出る)。動作確認の方法と見方は
[notifications.md](../admin/notifications.md#slackでのチケットリンクのプレビュー) を参照。

### リクエストの検証

`/api/slack/events` は Proxy が `/api/**` を認証処理なしで素通しにする(`isProxyAuthBypassPath()`)ため未認証で叩ける。
Slack の署名(`src/lib/slack/slack-signature.ts`)だけが門番になるので、検証を通す前に本文を解釈しない。

- 署名は**生ボディ**に対して計算されるため、`request.text()` で読んでから検証する(`request.json()` を先に呼ぶと一致しない)
- タイムスタンプが 5 分以上ずれたリクエストは、署名が正しくてもリプレイとして拒否する
- Slack は 3 秒以内の応答を要求するため、200 を返したあと `after()` の中でチケットを照会して `chat.unfurl` を呼ぶ

## 通知キューの確認

届かない通知は、キューの行の状態を見れば止まった段階が分かる。運用者向けの症状別の確認は
[notifications.md](../admin/notifications.md#詰まったときに見る場所) を参照。

```sh
# 試行回数を使い切った配信を数える
docker compose exec -T db psql -U devuser -d devuntu \
  -c "SELECT channel, \"lastError\", count(*) FROM notify_delivery WHERE status = 'failed' GROUP BY 1, 2"

# 打ち切って未処理へ戻した配信(再試行では直らないもの)
docker compose exec -T db psql -U devuser -d devuntu \
  -c "SELECT channel, \"lastError\", count(*) FROM notify_delivery WHERE status = 'pending' AND \"lastError\" IS NOT NULL GROUP BY 1, 2"

# 展開されないまま溜まっている発生記録
docker compose exec -T db psql -U devuser -d devuntu \
  -c "SELECT status, count(*), min(\"createdAt\") FROM notify_outbox GROUP BY 1"
```

- `notify_delivery` に `failed` が溜まっている : 試行回数を使い切っている。`lastError` の分類
  (`retryable` なら送信先の障害、`rate_limited` なら流量の超過)で切り分ける
- `notify_delivery` の `lastError` が `revoked` : 認証情報が失効している。再試行では直らないので
  `pending` のまま残り続ける(`failed` にはならない)。見る先は `channel` で変わり、`slack` なら
  `SLACK_BOT_TOKEN`、`webpush` なら VAPID 鍵(`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`)を確認する
- `notify_outbox` に `pending` が溜まっている : ワーカーが回っていない。`NOTIFY_WORKER_ENABLED` と
  起動ログ(`notify worker started`)を確認する
- `notify_outbox` の `failed` : ペイロードが壊れている(アプリのバージョン差など)。保持期間を過ぎれば自動で消える
  (保持期間は行の作成時刻ではなく `failedAt` から数えるので、ワーカーを長く止めた後に失敗した分も原因を追える)
- 送信できた配信は行ごと消えるので、**空であることが正常**。送信の記録はアプリログ側に残る
- Webプッシュが届かない場合は `web_push_subscription` に端末の行があるかを見る。
  失効(`404` / `410`)を返した購読は自動で消えるので、行が無ければ利用者に再登録してもらう

行が溜まったまま原因が解消できない場合、削除して差し支えない(通知は再送されないだけで、
チケットの内容には影響しない)。

## トリガー・チャネルを増やす場合

**イベント(トリガー)を足す**

1. Prisma の `NotifyEvent` enum と `NOTIFY_EVENTS`(`src/lib/notify/notify.ts`)を揃える。
   並びの一致は `tests/lib/notify/notify.test.ts` で固定しているので、**値の追加は末尾のみ**
2. 定義表 `NOTIFY_EVENT_SPEC` に `dm` / `channel` を足す(`satisfies Record<NotifyEvent, …>` なので漏れはコンパイルエラー)。
   `DM_NOTIFY_EVENTS` は `/account` の通知設定と `scUpdateNotifySetting`、`CHANNEL_NOTIFY_EVENTS` はボード設定と
   `scSetBoardNotifySetting`(`src/lib/schema/schema-board.ts`)の入力範囲を兼ね、どちらも表から導くので、
   **画面と入力検証は表に足すだけで追従する**
3. `NOTIFY_PAYLOAD_SCHEMA`(`notify-payload.ts`)・文面(`notify-content.ts`)・宛先の決め方
   (`notify-recipient.ts`)へ追加する。いずれも `satisfies Record<NotifyEvent, …>` なので、
   **定義漏れはコンパイルエラーになる**。DM とチャネルで文面が変わるイベントは
   `NotifyAudience` で出し分ける。文面はまとめキー(`tag`)とリンクの文言(`openLabel`)も必ず返す。
   宛先の決め方は定義表と合わせる(`notify-recipient.test.ts` が全イベントで突き合わせる)
4. ロケールキー(DM 通知は `notify_event_*`、チャネル通知は `board_notify_event_*`、文面は `notify_msg_*`)を `src/locale/index.ts` と ja / en へ追加する
5. `notify-trigger.ts` の発火条件を足す。**呼び出し元(Server Action / MCP)は触らない**
   ── 触る必要が出たら、判断が呼び出し元へ漏れている

**チャネルを足す**

- Prisma の `NotifyChannel` enum、`NOTIFY_CHANNELS`、`NOTIFY_DELIVER_BATCH` / `NOTIFY_CHANNEL_RATE_LIMIT`
  (`src/lib/notify/notify.ts`)を揃える。enum との一致はテストで固定している
- DM で使うなら `UserNotifySetting` に Boolean 列(既定 OFF に揃えるため `@default(false)`)を足し、
  `scUpdateNotifySetting` へも追加する
- 配信は `notify-<チャネル>.ts` を作り、結果を `DeliveryOutcome`(`notify-outcome.ts`)へ落とす。
  分類を揃えることで再試行の判断は `notify-queue.ts` の 1 か所で済む
- 1 tick の流れへの組み込みは `notify-dispatch.ts` の `DELIVERERS` へ足す
  (`Record<NotifyChannel, …>` なので追加漏れはコンパイルエラーになる)

**置き場所**

`src/lib/notify/notify.ts` はクライアントからも import されるため、サーバー専用の処理は置かない
(設定の読み書きは `notify-setting.ts`、投入は `notify-enqueue.ts`、キューの出し入れは `notify-queue.ts`、
1 tick の流れは `notify-dispatch.ts`、送信は各チャネルのファイル)。
