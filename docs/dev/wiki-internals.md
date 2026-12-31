---
type: design_doc
title: Wiki の仕組み(開発者向け)
updated: 2026-12-17
---

# Wiki の仕組み(開発者向け)

Wiki の lib・画面の実装の決めごと。画面のパスとアクセス制御は [screens.md](screens.md#wiki)、使い方は [user-guide.md](../guide/user-guide.md#wiki)、
MCP のツールは [mcp-tools.md](mcp-tools.md) を参照。

## 画面の構成

- スペース内の画面は `wiki/[key]/layout.tsx` でスペース・ツリー(本文なし。タグの ID 付き)・タグを 1 度だけ取得し、`SideNavPortal` でサイドメニューへツリーを差し込む。`/wiki` と、取得中・閲覧できないスペースの画面ではスペース一覧などを差し込み、Wiki の中を移る間はサイドメニューのタブを出したままにする
- ページの書き込みは `wiki-page.ts`(作成・更新・削除・参照)、`wiki-page-tree.ts`(木の読み込み・移動)、`wiki-page-restore.ts`(版の内容へ戻す・削除済みを戻す)に分け、共通の部品(エラー・検証・版のスナップショット・競合判定)は `wiki-page-write.ts` に置く
- ページ詳細の `page-body.tsx` は、`use-page-editor.ts` の下書き・保存状態と選択中の版を、`page-toolbar.tsx` の操作欄と `page-content.tsx` の本文へ渡す。作成直後の編集開始に使う `EDIT_QUERY` は `wiki-rule.ts` に置く。
  保存中に下書きが変わった場合は編集を続け、送信した下書きと保存アクションが返した更新日時を、次回の変更・競合判定の基準にする。
  作成・コピー・移動・削除の確認は `create-page-modal.tsx`、`[number]/page-copy-modal.tsx`、`move-page-modal.tsx`、`use-delete-wiki-page.ts` が担う。移動ダイアログの送信位置と同じ並びかどうかは `wiki-tree.ts` の `planWikiMove` で求める。操作欄・検索・設定のタグ選択や表示には、チケットと共通の `src/components/tag/` の部品を使う

## スペースの削除と区分

- スペースの削除(`deleteWikiSpace`。`src/lib/wiki/wiki-space.ts`)は `manage` を要求し、スペース行のロックを取ってから消す。ページ・版・タグ・割り当ては Cascade で消し、添付はボード削除と同じく紐付けを外して削除待ち(`detachedAt`)にしてから、コミット後に実体を消す(`listAttachmentKeysOf` / `detachAttachmentsOf`)。実体の削除に失敗して残った添付は、掃除が回収するまで誰にも配信しない(`canViewAttachment`)。
  キーは作成時に `WikiSpaceKeyHistory` へ登録し、スペースを消しても残す(共有済みの `KEY/番号` が別のスペースのページを指さないため)。履歴にあるキーでの作成は `DUPLICATED_WIKI_SPACE_KEY`
- スペースの区分(`WikiSpaceType`)は作成時にだけ決め、後から変えない(`updateWikiSpace` / `scUpdateWikiSpace` は区分を受けない。設定画面は表示だけ)。作れるページの種類・ページの置き方が区分で決まるため、変更に伴う既存ページ・テンプレート・予約通知の整合を持たない。
  区分ごとの違い(置ける種類と既定・木を持たないか・アナウンス用か・トップの一覧・種類のエラー文)は仕様表 `WIKI_SPACE_TYPE_SPEC`(`src/lib/wiki/wiki-rule.ts`)に置き、lib・MCP・画面の分岐はここから引く(区分を直接比べない)

## ロック

- Wiki のスペース行 / ページ行のロックは `src/lib/wiki/wiki-lock.ts` の関数だけで取る(ロックの順序もそのファイルの先頭に書く)。構造と設定を変える書き込みは `lockWikiSpace`、本文の更新・版の削除・アナウンスは `shareLockWikiSpace`、スペースの削除は `lockWikiSpaceForDelete`、ページ行は常にスペース行の後に `lockWikiPages`

## タグ

- タグ(`src/lib/wiki/wiki-tag.ts`)はスペースごと。作成は `editor` 以上、更新・削除は `manage`。ページへの付与は `assertWikiTagIdsInSpace` で同じスペースのタグに限る

## ページのコピー

- ページ詳細の「コピーして作成」は `copyWikiPage`(`src/lib/wiki/wiki-page-copy.ts`)で、同じスペースの中にだけ作る。
  スペース行を `lockWikiSpace` で取り、`write` を確かめてから元ページ(削除済みは除く)の本文・種類・タグ・親を読み、同じトランザクションで `createWikiPageInTx` に渡す。
  本文の更新はスペース行を共有ロックで取るので、排他ロックの間に読む内容は保存済みの最新になる。元ページは書き換えない
- 置き場所は元ページと同じ親の下の直後(`CreateWikiPageInput.afterId`。ロックの後に兄弟の並びで位置へ変える)。アナウンス用スペースは平らなので位置を渡さず、スペース直下に作る。
  同じスペースなので、種類は区分の制約を満たしたまま、タグもそのまま付けられる。
  ロック内で画面に表示した親の ID と現在の親を照合する。違っていたら `WIKI_TREE_CHANGED` を返し、入力したタイトルを残して新しい作成先を表示する
- 引き継ぐのは本文・種類・タグだけ。作成者・版・アナウンスの通知履歴は引き継がず、新しいページは `created` の版から始まる。配下のページはコピーしない。
  設計書は空の本文も既存の front matter もそのままコピーする。最小の front matter を入れるのは通常の新規作成(`createWikiPage`)のときだけ
- 本文の添付(`/api/upload/`)は複製せず、参照を共有する。添付はスペースに属し(閲覧も同じスペースの権限)、掃除の参照判定は全ページ・全版の本文を走査する(`attachment-ref.ts`)ので、どちらのページから参照されていても残る。
  別のスペースへのコピーを受けないのは、添付がコピー先のスペースでは見えず、タグもスペースごとのため
- MCP には専用のツールを設けない(`get_wiki_page` で読んで `save_wiki_page` で作れば同じことができ、ツールの本数を増やさないため)

## ページテンプレート

- ページテンプレート(`WikiTemplate`。`src/lib/wiki/wiki-template.ts`)はスペースごと(20件まで、`MAX_WIKI_TEMPLATES_PER_SPACE`)。設定画面の一覧(本文込み)は `manage`(アーカイブ済みでも読める)、追加・編集・削除・並べ替えは `manage` かつ未アーカイブ(`wiki/[key]/settings/space-templates.tsx`)。
  一覧はボードのチケットテンプレートと共通の `TemplateListEditor` を使い、Wiki の編集フォームは `wiki-template-modal.tsx` に置く。本文の編集はページと同じ `WikiContentEditor` が種類に応じて切り替える。
  種類は `isWikiPageTypeAllowed` で区分に合うものに限る(エラー文は `wikiPageTypeRuleMessage` で区分に合わせる)。並べ替え(`moveWikiTemplate`)はロックの下で今の並びの隣と入れ替えて `order` を 0 から振り直す。
  ページ作成のモーダル(`CreatePageModal`)は、開いたときに `getWikiTemplateOptions`(`write`。本文なし)で選択肢を引き、選ぶとタイトルと種類を埋めて `createWikiPage` に `templateId` を渡す。
  サーバーは `renderWikiTemplate` で、`write` を確かめてから同じスペースのテンプレートを引き、作成者の表示名・タイムゾーン(未設定は `DEFAULT_TIMEZONE`)で `{{date}}` / `{{month}}` / `{{user}}` を置き換える(`applyWikiTemplatePlaceholders`。1回の走査で置き換え、置き換えた値は置き換え直さない)。
  ページへの当て方は画面と MCP で共通の `applyWikiTemplateToPage`(明示した値 > 本文の front matter > テンプレート の順で、省いた項目だけを埋める)。種類がどれでも決まらなければ `createWikiPage` が区分の既定にする。
  本文が空の設計書は `createWikiPage` が最小の front matter を入れて作り、本文を渡さずに種類だけを設計書へ変えたときに front matter が無ければ `updateWikiPage` が先頭に入れる(画面・MCP 共通。`designDocFrontMatter`。画面は種類を切り替えた時点で本文へ入れるので、本文を渡す保存ではそのまま使う)。
  タイトルは画面がテンプレートから置き換えて入れたものをそのまま使い、サーバーでは置き換え直さない(表示名の中の `{{date}}` などを置き換えないため)。
  登録時の長さの検査は置き換える前の値で行うので、ページに採るテンプレートの値(画面では本文、MCP では明示しなかったタイトル・本文)が置き換えた結果で最大長を超えたら `WIKI_TEMPLATE_TOO_LONG` にする(`assertWikiTemplateFits`。明示した値で置き換えて使わない項目の長さでは拒まない)。
  更新・削除・並べ替えはスペース行のロックを取ってからテンプレートの有無を確かめ直す(同時の削除で Prisma の行なしエラーにしない)。
  本文の画像は添付の掃除で参照として扱う(`attachment-ref.ts` の `wikiTemplate`)

## 版

- 版(`src/lib/wiki/wiki-revision.ts`)の一覧は本文を含めず、ページ詳細で過去の版を選んだときにその版の本文だけを引く(本文の最大長 × 版数を一度に転送しない)。
  `use-wiki-page-revisions.ts` がページと版一覧の同期、選択、本文取得を担う。版の選択(`revision-select.tsx`)は更新者・日時の表示を兼ねる。過去の版の表示中のロールバックと版の削除(`deleteWikiPageRevision`。最新の版は消せない)は `revision-actions.tsx` に置く。
  版の削除を `editor` に許すと、本文を空にしてから前の版を消して内容を戻せなくできるので、`manage` に限る。
  上限(`WIKI_REVISION_MAX_PER_PAGE`)を超えた古い版は保存のたびに消えるため、`editor` も保存を重ねれば古い版を押し出せるが、
  その保存は本人の名前で版に残り追跡できるので許容する。
  過去の版の表示中は「差分」で、その版から最新への差分に切り替えられる(状態は `useWikiPageRevisions` が持ち、選択を外すと戻す)。表示の形は最新の種類で決め、
  設計書は `DesignDocView` に最新の本文と `compareWith`(選んだ版の本文)を渡して embed の差分表示を使い(差分バーの × は `onCloseDiff` で切り替えを戻す)、通常のページは `TextDiffView` で行単位に出す。タイトル・種類・タグの変化は `WikiRevisionFieldChanges` が判定し、ボードノートと共通の `RevisionChanges` で本文の上に出す。出力メニューは差分中も選んだ版の内容が対象。
  MCP から `ticketId` 付きで書いた版はそのチケットを記録する。版の一覧・削除済みページ・印刷用ページでは、閲覧者が見られないチケットの表示IDは返さない(`null`)。
  保存時のコミットメッセージ(`WikiPageRevision.message`)が付いた版は、連続保存のまとめ(`shouldMergeWikiRevision`)の対象にしない。
  版の内容への復元(`restoreWikiPageRevision`)は削除されていないページだけが対象で、タイトル・本文・種類・タグだけを戻して位置を変えない。
  版のタグは ID と書いたときの名前を JSON(`tags: [{ id, name }]`)で持ち、表示・出力・復元では ID で今のタグに引き当てる(`resolveWikiRevisionTags` / `findWikiTagsByIds`)。改名しても外れず、削除したタグは同名で作り直しても引き当てない。名前は差分で削除済みのタグを出すためだけに使う(`wikiRevisionTagLabels`)。

## ページの削除と復元

- ページの削除は論理削除(`WikiPage.deletedAt` / `deletedById`)。`deleteWikiPage` は対象と配下に同じ削除日時を立て、ページごとに `deleted` の版を残す(本文は変えないので `updatedAt` は進めない)。
  ページを読むクエリはすべて `WIKI_PAGE_ALIVE`(`deletedAt: null`。生 SQL は `"deletedAt" IS NULL`)で削除済みを除く。
  添付の参照判定(`attachment-ref.ts` / `ticket-write.ts` の `isAttachmentInUse`)だけは、復元したときに添付が消えていないよう削除済みのページも数える。
  生きているページの親は常に生きている(削除は配下ごと、復元は親が削除済みならスペース直下へ戻す)。
  削除から保持期間(`WIKI_REVISION_RETENTION_DAYS`)を過ぎたページは自動メンテナンスで物理削除する(条件と Cascade の範囲は [operations-internals.md](operations-internals.md#削除条件))。
  スペースのトップの「削除済みのページ」(`listDeletedWikiPages`)は `deletedAt` のあるページを引き、
  `parentId` / `order` で元の親 → 子の前順に並べ(`arrangeDeletedWikiPages`)、元の親の状態(スペース直下 / 存在する親のパンくず / 削除済み)と削除した人・日時、削除の版の経路を添える。
  一覧からの復元は `restoreDeletedWikiPage` で、`deletedAt` を外すだけなので作成者・作成日時・更新者・更新日時・タグ・本文は削除したときのまま。
  元の親が生きていて深さの上限に収まればその下の元の位置へ、そうでなければスペース直下の末尾へ戻す。
  「配下ごと」(`withDescendants`)は、親をたどって着く削除済みの配下を同じトランザクションで戻す(配下は親子関係を保つ。上限の判定は戻す部分木の高さで行う)。
  画面は `wiki-tree.ts` の `restorableDescendantsAt` で復元済みの枝を除いた候補を求め、確認で見せた配下を1回のアクションで渡す。サーバーは `expectedDescendantIds` と今の削除済みの配下が違えば `WIKI_TREE_CHANGED` で弾く(削除と同じ)。
  ページ自体が既に戻されていて配下だけを戻すときも、今の位置で深さの上限を超えるなら `WIKI_PAGE_TOO_DEEP` で弾く。
  一覧を開いた後に別の人が戻したページは上書きせず、戻すものが無ければ unchanged を返す

## 設計書

- ページの種類(`WikiPageType`)が `design_doc` のページは、`markdown-design-doc-viewer-embed` のビューアで表示し(`src/components/markdown/design-doc-view.tsx`)、
  CodeMirror のソースとプレビューで編集する(`design-doc-editor.tsx`)。ビューアの本体と `viewer.css` は `design-doc-viewer-core.tsx` を `next/dynamic` で読むので、
  通常のページではチャンクも CSS も読み込まない。表示・印刷・HTML出力に `readFile` を明示して常に `undefined` を返し、ワイヤーフレームや出典台帳の別ファイルを取得させない。`baseUrl` も渡さない。
  mermaid の設定はグローバルなので、Devuntu の mermaid 表示(`mermaid-diagram.tsx`)と設計書のビューアは描画のたびに `initialize` し直している。
  ページを素早く行き来して両方の描画が重なると、どちらかの図に相手の設定(テーマ・フォント)が当たることがある
- MCP の `get_wiki_page` / `save_wiki_page` は、embed の `checkDesignDoc`(`markdown-design-doc-viewer-embed/check`)で本文を検査し、画面と同じ警告を結果に含める(`src/lib/wiki/wiki-design-doc-check.ts`。返す形は [mcp-tools.md](mcp-tools.md#wiki))
  - 画面と違い、ワイヤーフレームの部品・出典台帳の別ファイルに関する警告は出ない(ファイルを読まないため)。mermaid の構文エラーも検出しない
  - 検査は同期の処理で、ふつうの本文なら上限の 10 万文字でも 0.2 秒ほどで終わるが、閉じないタグが大量に続くような特殊な本文では数秒かかる。
    サーバー全体を止めないよう、検査のたびにワーカースレッドを起動し、2 秒とヒープ 256 MB で打ち切る。同時に動かすのは 4 つまでで、超えた分は空くのを 2 秒まで待つ。DB のロックを持ち続けないよう、トランザクションの外で行う
  - ワーカーは `node_modules/markdown-design-doc-viewer-embed/check.js` を実行時に読む。standalone には `next.config.ts` の `outputFileTracingIncludes` で含め、無ければ `scripts/patch-standalone.mjs` がビルドを失敗させる
  - 保存では、トランザクションの中で決まった本文と種類(`edits` の適用後の本文、自動で入れた front matter など)を `createWikiPage` / `saveWikiPage` が `saved` で返し、それを検査する。読み直すと、他の人の更新が混ざりうるため
  - 検査できなかったとき(例外・時間切れ)は、ログに残して `warningsUnavailable: true` を返す。読み取りと保存は成功する
- スペースの区分(`WikiSpaceType`)が `design_doc` のスペース(設計書スペース)には設計書だけを置く
  - 判定は `isWikiPageTypeAllowed`(`src/lib/wiki/wiki-rule.ts`)。ページの作成・種類の変更・版の復元で弾く(`WIKI_PAGE_TYPE_NOT_ALLOWED`)。種類を省いた作成は区分の既定(`defaultWikiPageType`)にする
  - スペースのトップの設計書一覧(`wiki/[key]/design-doc-index.tsx`)は、`getWikiDesignDocIndex`(`src/lib/wiki/wiki-design-doc-index.ts`)が返す設計書の front matter(本文は返さない。DB からも本文は先頭だけを読み、判定は `frontMatterBlock` で行う。先頭に収まらない長い front matter の行だけ本文全体を読み直す)を、embed の `DesignDocList`(`markdown-design-doc-viewer-embed/react`)に渡して描く。
    列(版数など)は embed が mddv と同じ解釈で front matter から取り出す。フォルダには親ページのタイトルのパス、ファイル名にはページ番号を渡し(組み立ては `src/lib/wiki/wiki-design-doc-list.ts`)、リンクは `onOpenLink` で `router.push` する

## 出力

- 出力(`wiki/[key]/[number]/page-export.tsx`)は表示中の版が対象。PDF / HTML はチケットと同じく印刷用ページ(`src/app/print/wiki/[key]/[number]/`)を使う。PDF は別タブで開き、HTML は `useHtmlExport`(`src/components/print-export.tsx`)が見えない iframe で開いて、描画結果の HTML を受け取って保存する。設計書ページの HTML だけは印刷用ページを使わず、`exportDesignDocHtml`(`src/components/markdown/design-doc-export.ts`)が embed の `exportHtml`(`markdown-design-doc-viewer-embed/export`)で表示中の本文から作る(画像は data URI、ルートからの相対リンクは絶対 URL にする)。印刷用ページの HTML 保存(`snapshotElement`)は shadow root を書き出さないので、設計書には使わない。コードブロックのボタンのような操作用の部品は、`data-export-exclude` を付けると HTML 保存で取り除かれる(PDF 向けには `print:hidden` も付ける)。
  Markdown は表示中の本文から `wikiMarkdownExport`(`src/lib/wiki/wiki-export.ts`。`/api/upload/` を絶対 URL にする)で組み立ててその場で保存する。
  設計書の印刷は `design-doc-print-view.tsx` が `createViewer` で目次なし・詳細設計(`<!-- detail -->`)の範囲を開いた状態(`showDetails`)で描き、`ready` まで `data-markdown-loading` を置いて描画の完了を待たせる。
  ビューアの内部スクロールは `globals.css` の `.design-doc-print` で外す。描画の完了待ち(`useWhenRendered`)は、ワイヤーフレームの shadow root の中の画像も待つ

## アナウンス用スペース

- スペースの区分(`WikiSpaceType`)が `announcement` のスペース(アナウンス用スペース)には、通常のページだけを平らに置く(`isFlatWikiSpace`)
  - `createWikiPage` は親・位置の指定を、`moveWikiPage` は常に `WIKI_ANNOUNCEMENT_FLAT` で弾く。作成・削除・削除済みページの復元・ページ詳細(`getWikiPage`)は、全件の木を読まない(作成と復元はスペース直下・`order` 0 に置く)
  - 並びは作成日時の新しい順(同時刻は番号の大きい順)。索引 `wiki_page(spaceId, createdAt)` を使う
  - `getWikiSpace` はツリーを返さない(`tree: []`)。トップの一覧(`announcement-index.tsx`)とサイドメニュー(`side-announcements.tsx`、最新 `WIKI_ANNOUNCEMENT_SIDEBAR_LIMIT` 件)は `getWikiAnnouncements`(`src/lib/wiki/wiki-announcement.ts` の `listWikiAnnouncements`。`useServerPagingList` でページごとに引く)で、
    バックナンバーは `getWikiAnnouncementArchive`(年月ごとの件数の `GROUP BY`。タグで絞り込んでいる間はそのタグのものだけを数える)で取得する。どちらもスペースを取り直したとき(`tree` の参照が変わる)に取り直す
  - 年・月の範囲と集計は、閲覧者のタイムゾーン(未設定なら `DEFAULT_TIMEZONE`)で区切る(`wikiAnnouncementPeriodRange` / `to_char(... AT TIME ZONE tz)`)
  - Slack への通知(`src/lib/wiki/wiki-announcement-notify.ts`。仕組みは [notifications-internals.md](notifications-internals.md#wiki-アナウンス))
    - 通知先は `WikiSpace.announceSlackChannelId`。設定画面のセクション(`settings/space-slack-notify.tsx`)は区分が `announcement` のときだけ出し、`getWikiSlackChannels` / `getWikiAnnounceChannel` / `setWikiAnnounceChannel`(`assertWikiAnnounceChannelManageable` = `manage` + 区分)で扱う。区分は作成後に変わらないので、値を持つのはアナウンス用スペースだけ。
      保存の前に Bot が参加しているチャンネルと突き合わせる(`assertSlackChannelExists`。一覧の取り直しの回数制限は `listSlackChannelsWithRefreshLimit`。どちらもボードのチャネル通知と共通)。チャンネルの選択・一覧の再取得・取れないときの案内は、ボードのチャネル通知と共通の `src/components/slack-channel.tsx`
    - ページ詳細の「通知」ボタンとモーダル(`[number]/page-announce-modal.tsx`)、下部の履歴(`[number]/page-announce-history.tsx`)。履歴と送れる状態は `getWikiAnnouncementNotifies` で取り、`editor` 以上でなければ引かない。
      予約の日時は利用者のタイムゾーンの日付と時刻(15 分刻み)を `zonedMinutes` で絶対時刻にして送る。
      Slack メンション(`WikiAnnouncementNotify.mention` = `none` / `here` / `channel`、既定 `none`)はモーダルで選び、今すぐ・予約・予約の変更で保存する(変更で指定しなければ `none` に戻る)。
      履歴には `none` 以外のときだけ Chip(`WikiAnnounceMentionChip`)を出す
    - 一覧・サイドメニューのバッジは `listWikiAnnouncements` の `notifyState`(`editor` 以上にだけ付く)。予約中があれば予約中、送信済みがあれば通知済み、無ければ未通知

## 検索

- 検索(`src/lib/wiki/wiki-search.ts`)は `$queryRaw` で組む
  - 語ごとに、3文字以上(記号だけの語を除く)なら「title / content の ILIKE(`gin_trgm_ops` の GIN 索引で BitmapOr)とタグ名の完全一致の UNION」に `IN` で当てる。タグとの OR を EXISTS で書くと索引が使われなくなるため
  - 2文字以下の語と `___` のような記号だけの語はトライグラムが作れず索引が効かないので、他の語で絞った行へのフィルタとして書く(すべての語が短いときだけ全件を走査する)
  - `%` `_` `\` は文字どおりに探す。ILIKE のパターンだけを `escapeLike`(`src/lib/keyword.ts`)に通し、タグ名の照合と抜粋の位置(`strpos`)には元の語を渡す。
    チケットとボードノートの検索も同じ関数を使う(Prisma の `contains` と、`mode: 'insensitive'` の `equals` はワイルドカードをエスケープしない)
  - 本文の検索と抜粋では、元の語に加えてエディタの保存形式も探す(`markdownSpellings`)。
    前後の文字によって片側の `_` だけがエスケープされる場合(`__init__関数` は `\_\_init__関数`)と、ASCII 記号の直前の `\` が重なる場合(`foo\%bar` は `foo\\%bar`)、
    Markdown の記法になりうる記号がエスケープされる場合(`R&D` は `R\&D`、`a=b` は `a\=b`)も含む。エスケープする記号はエディタの保存処理(`mdast-util-to-markdown` と拡張)に合わせているので、エディタの更新や拡張の追加で変わったら直す。全角の `％` `＿` `＼` は語の区切りにする
  - 並べて `LIMIT` を掛けてから、本文の一致位置の前後だけを `substr` で返す(本文の全文は転送しない)
  - 確かめ方: 開発 DB でダミーページを数万件入れ、`gin_clean_pending_list` で GIN の pending list を掃いて `ANALYZE` した後、`EXPLAIN ANALYZE` で `Bitmap Index Scan on wiki_page_*_trgm_idx` が出ることを見る。
    同じトランザクションで入れた行は pending list に残り、索引のコストが高く見積もられて seq scan が選ばれるので、掃かずに比べない
