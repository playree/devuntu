---
name: release
description: Devuntu をリリースする。edge で確認済みの commit にタグを打って latest として公開する(リリースノートの作成を含む)か、リリース済みの version を stable にする。「リリースして」「latest を出して」「タグを打って」「リリースノートを書いて」「stable にして」「stable に上げて」などの依頼で使う。edge のビルド(develop → main のリリース PR のマージと Release の手動実行)も行う(「edge を出して」「edge リリースして」)。`/release` で latest、`/release stable [version]` で stable、`/release edge` で edge。
---

# リリース

イメージのタグとワークフローの仕組みは [docs/dev/development.md](../../../docs/dev/development.md) の「イメージ作成」「リリース手順」を参照。

- **edge**: develop → main のリリース PR をマージし、Actions `Release` を main で手動実行して `edge` を publish する(人が行ってもよい)。edge の動作確認は人が行う
- **latest**: edge で確認済みの commit に、GitHub Release を公開してタグ `v<version>` を作る。タグの push で `Release` の promote ジョブが動き、edge のイメージに `<version>` と `latest` が付く
- **stable**: `Promote stable` を実行して、リリース済みの version を stable にする
- リリース済みの version は remote のタグが正。`pnpm release:version` で確認する(ローカルのタグは古いことがあるため、判断に使わない)

## 0. 共通の準備

```sh
git status --short            # 未コミットの変更があれば止めてユーザーに確認する
git switch main && git pull --ff-only
git fetch origin --tags --force
pnpm release:version          # version / released / latest / stable / bumpTo
```

チケットは本番 devuntu(`mcp__devuntu__*`)の DEVUNTU ボードで扱う。

## 1. latest(`/release`)

### 1-1. 前提の確認

1. `pnpm release:version` の `latest` を前回の版 P とする。
2. edge のビルド元の commit(S)と ref を調べる

   ```sh
   gh run list --workflow release.yml --event workflow_dispatch -L 5 \
     --json databaseId,headSha,headBranch,status,conclusion,createdAt,url
   ```

   - 最新の run が実行中なら、終わるのを待つかユーザーに確認する
   - 最新の run が失敗していれば止めて報告する
   - 最新の成功した run の `headSha` を S とする

3. `git show S:package.json` の version を V とする。V が P より新しく、タグ `vV` が未作成であることを確認する。
4. run の ref が `maintenance/vP` なら、S がそのリモートブランチの先端と一致することを確認する。`bash .github/scripts/verify-edge-source.sh refs/heads/maintenance/vP S` で起点と差分を検証する。
   通常のリリースでは `git merge-base --is-ancestor S origin/main` が成功し、V が main の `package.json` と一致することを確認する。S が origin/main の先端と異なる場合は、edge に含まれない commit を `git log --oneline S..origin/main` で示し、S のまま進めるかユーザーに確認する。
5. docker が使える環境なら、`.github/scripts/image-revision.sh playree/devuntu:edge` が S と一致することも確かめる(使えなければ省略してよい。promote ジョブでも同じ検査をする)

### 1-2. 変更内容を集める

- **PR**: develop、main、今回の保守ブランチへマージされた PR のうち、マージコミットが vP..S にあるものを拾い、`gh pr view <番号> --json title,body` で内容を見る

  ```sh
  for base in develop main maintenance/vP; do
    gh pr list --state merged --base "$base" --limit 200 \
      --json number,headRefName,baseRefName,isCrossRepository,mergeCommit \
      --jq '.[] | select(.isCrossRepository or (
        ((.baseRefName == "main" and (.headRefName == "develop" or (.headRefName | startswith("merge-hotfix/"))))
          or (.baseRefName == "develop" and .headRefName == "main")) | not
      )) | "\(.number) \(.mergeCommit.oid)"'
  done | while read -r n oid; do
    git merge-base --is-ancestor "$oid" S && ! git merge-base --is-ancestor "$oid" vP && echo "$n"
  done
  ```

  - このリポジトリの develop → main、main → develop、`merge-hotfix/v<version>` → main は、中身の PR と重なるので除いている
  - `vX.Y.Z start` のような version を上げるだけのコミットはノートに書かない

- **チケット**:
  1. 「vVリリース」チケットを探す: `search_tickets`(boardId: DEVUNTU / tags: リリース / keyword: `vVリリース`)
  2. 関連付いたチケットを集める: `search_tickets`(relatedTo: そのチケット / relation: related)
  3. 各チケットを `get_ticket` で読み、タグ(機能追加 / 改善 / 不具合)で分類する
- 関連チケットのうち、完了していないものや PR が S に含まれていないものは、ノートから外し、ユーザーに伝える
- 機能追加・改善のうち利用者や運用者から見える機能が、S の時点で次の機能一覧に反映されているかを確かめる。
  漏れていればユーザーに示し、リリースの前に直すかを確認する
  - `README.md` の「できること」と `README.en.md` の Features
  - 紹介サイトの `site/index.html` の「できること」と `site/en/index.html` の Features

### 1-3. 運用者への影響を調べる

```sh
git diff --stat vP S -- compose.yaml docker/ prisma/migrations public/agent/devuntu_agent.py \
  src/lib/env-util.ts docs/admin/environment-variables.md
```

| 変更                                             | ノートに書くこと                                                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `compose.yaml`                                   | **要点に必ず書く**。既存の `compose.yaml` は自動で更新されないため、stable の git タグから取得し直す必要があること |
| `prisma/migrations` に追加                       | 起動時に自動で適用されること。適用後は前の版へ戻せないため、アップデート前にバックアップを取ること                 |
| 環境変数(`env-util.ts` / 環境変数のドキュメント) | 追加・変更・廃止された環境変数と既定値                                                                             |
| `devuntu_agent.py` の `__version__`              | AIエージェントのランナーを更新する必要があること(新しい `__version__`)                                             |

### 1-4. リリースノートを書く

スクラッチパッドに `release-notes-vV.md` として書く。形式は次のとおり。

```md
- 要点(利用者に効く変更を1行ずつ、3〜5個程度)
- ⚠ 運用者の対応が必要なもの(compose.yaml の取得し直しなど)は、必ず要点に入れる

<!-- lang:en -->

- 上の要点の英訳(同じ項目を同じ順に)
- ⚠ Operator action required: ...

<!-- details -->

## 新機能

- 何ができるようになったか。画面・操作の場所が分かるように書く (#123)

## 改善

## 不具合修正

## 運用者向け

- マイグレーション / 環境変数 / compose.yaml / AIエージェントのランナー

## アップデート

[運用ドキュメント](https://github.com/playree/devuntu/blob/main/docs/admin/operations.md#まずはこれだけ)の手順で、バックアップを取ってから新しいイメージで起動する。
```

- **`<!-- details -->` より前が要点**。ダッシュボードのリリースノートウィジェットには、ここだけが表示される(以降は GitHub の「詳細」リンクから見る)
  - 要点は Markdown の箇条書きだけにし、見出しは使わない
  - 要点は日本語と英語で書く。`<!-- lang:en -->` より前が日本語、以降が英語。ウィジェットは表示言語が日本語なら日本語、それ以外は英語を出す
- 詳細は利用者・運用者が読んで分かる粒度で書く。実装の内部(関数名・ファイル名)は書かない
- 項目の末尾に PR 番号 `(#n)` を付ける
- 該当が無い見出しは書かない
- 詳細は日本語で書く
- 個人名・メールアドレス・社内の URL・DEVUNTU のチケットIDは書かない(公開リポジトリのため)

### 1-5. ドラフトを作って確認をもらう

```sh
gh release create vV --draft --target S --title vV --notes-file <scratchpad>/release-notes-vV.md
gh release view vV --json url,isDraft
```

- ドラフトの段階ではタグは作られず、ダッシュボードにも出ない
- ドラフトの URL、要点、運用者への影響(1-3)、ノートから外したチケット(1-2)をユーザーに示し、**公開してよいか確認する**
- 修正を頼まれたら、ファイルを直して `gh release edit vV --notes-file <file>` で更新し、もう一度確認をもらう

### 1-6. 公開する

公開してよいと言われてから行う。

```sh
gh release edit vV --draft=false --latest
```

- 公開すると S にタグ `vV` が作られ、`Release` の promote ジョブが走る
- 実行中の run を `gh run list --workflow release.yml --event push -L 3 --json databaseId,headBranch,status,conclusion` で探す(`headBranch` が `vV` のもの)
  - `gh run watch <id> --exit-status` で終わるまで見る
- 成功したら、次の2つを確かめる
  - `git fetch origin --tags --force && pnpm release:version` で `released: true`、`latest: V` になっていること
  - `git ls-remote --tags origin vV` が S を指していること
- **失敗した場合は、Release やタグを勝手に消さない**
  - ジョブのログから原因(edge のビルド元とタグの commit の不一致、version の不一致など)を調べて報告する
  - やり直し方はユーザーと決める。次の2通りがある
    - edge を S から作り直す。`Release` を ref `vV` で手動実行する(3-3 と同じく `gh workflow run release.yml --ref vV`)。保守ブランチから公開し、S がまだ main に入っていない場合は、先端が S の保守ブランチを選ぶ。その後、失敗した promote の run を `gh run rerun <id>` でやり直す
    - Release とタグを消して作り直す

### 1-7. リリースチケットを完了にする

「vVリリース」チケットについて、次の順で行う。

1. 受け入れ条件があれば、`report_acceptance_criteria` で結果を記録する
2. `add_ticket_comment`(type=report)で、次の内容を報告する
   - Release の URL
   - 含めたチケットと PR
   - 運用者への影響
   - 外したチケット
3. `update_ticket` で status を done にする

次の version へ上げるのは、次のチケットに着手するときに行う(ここでは上げない。AGENTS.md の「Versioning and releases」)。

### 1-7b. hotfix を develop へ戻す

保守ブランチから hotfix を公開した場合は、先に[緊急修正の手順](../../../docs/dev/development.md#リリース済みの版への緊急修正hotfix)に従い、`merge-hotfix/vV` → main の PR で公開タグを取り込む。その PR のマージ後に main → develop の PR を作る。
main から hotfix を公開した場合は、直接 main → develop の PR を作る。

```sh
gh pr create --base develop --head main --title 'vV の hotfix を develop へ戻す' --body '<含まれる hotfix の PR>'
```

- マージはマージコミットで行うようユーザーに伝える(squash しない)
- `package.json` の `version` が衝突する場合は、未公開で先の version を残すよう伝える
- 戻し PR のマージ後も develop の version が公開済みの場合は、develop から切ったブランチで `pnpm release:version --bump` だけの PR を出すようユーザーに伝える
- develop 側の未リリースの対応が「vVリリース」チケットに関連付いていないか確かめ、あれば次の版のリリースチケットへ移すかをユーザーに確認する

### 1-8. stable 作業のチケットを登録する

stable にし忘れないよう、公開したら stable 作業のチケットを登録する。

1. `create_ticket` で次のチケットを作る
   - board: DEVUNTU / タイトル: `vVをstableにする`(「vVリリース」の検索に掛からない名前にする)
   - status: todo / 担当: 自分 / タグ: リリース
   - 期限: 公開日(JST)の3日後
   - 本文: Release の URL と、`/release stable V` で行うこと
   - 受け入れ条件: `pnpm release:version` の stable が V になっている
2. `link_related_ticket` で「vVリリース」チケットと関連付ける

## 2. stable(`/release stable [version]`)

### 2-1. 対象の確認

- 対象の version(V)は、指定があればそれを使い、無ければ `pnpm release:version` の `latest` を使う
- stable 作業のチケット(1-8)を探す: `search_tickets`(boardId: DEVUNTU / tags: リリース / keyword: `stableにする` / status: todo・doing)
  - V のものがあれば、`update_ticket` で status を doing にする
- `pnpm release:version` の `stable` が既に V なら、2-4 のチケットの片付けだけ行って報告して終わる
- V が今の stable より古い場合はロールバックになる
  - stable を使っている環境で新しい版のマイグレーションが適用済みだと動かないため、必ずユーザーに確認する
  - 確認するときは、修正版のリリースの方を勧める

### 2-2. 懸念の確認

```sh
gh release view vV --json isDraft,isPrerelease,publishedAt,url
```

- ドラフト・プレリリースなら止める
- 次のどれかに当たる場合は、内容を示してユーザーに確認する。どれにも当たらなければ確認せずに進めてよい
  - 公開(`publishedAt`)から1日未満
  - DEVUNTU ボードに、公開後に作られた未完了の「不具合」チケットがある
    - `search_tickets` で tags: 不具合 / status: backlog・todo・doing を検索し、`get_ticket` で作成日を確認する

### 2-3. 実行

```sh
gh workflow run promote-stable.yml --ref main -f version=V
gh run list --workflow promote-stable.yml -L 3 --json databaseId,status,createdAt   # 今起動した run を探す
gh run watch <id> --exit-status
```

`Promote stable` は次の順で動く。

1. V のイメージのビルド元が `vV` の commit と一致するかを検査する(`compose.yaml` が stable を参照する版であることも検査する)
2. git タグ `stable` を動かす
3. イメージの `stable` を付け替える

失敗した場合は、ログから原因を報告する。

### 2-4. 確認と記録

- `git fetch origin --tags --force && pnpm release:version` で、`stable` が V になったことを確かめる
- 2-1 で見つけた V の stable 作業のチケットについて、次の順で行う
  1. `report_acceptance_criteria` で受け入れ条件の結果を記録する
  2. `add_ticket_comment`(type=report)で、`Promote stable` の run の URL と、stable の前後の version を報告する
  3. `update_ticket` で status を done にする
- V より古い版の未完了の stable 作業のチケットは、`vV を stable にしたため不要` とコメントして done にする

## 3. edge(`/release edge`)

develop の内容を main へ取り込み、`edge` をビルドする。保守ブランチの hotfix を公開するときは、3-2 を飛ばし、3-3 の ref を `maintenance/vP` にする
([緊急修正の手順](../../../docs/dev/development.md#リリース済みの版への緊急修正hotfix))。

### 3-1. 前提の確認

```sh
git switch develop && git pull --ff-only
git fetch origin --tags --force
pnpm release:version                                  # released が false であること
git log --oneline --no-merges origin/develop..origin/main   # 空であること(前回のリリース PR のマージコミットは除く)
git diff --name-only --diff-filter=A origin/main origin/develop -- prisma/migrations
gh run list --branch develop -L 3 --json workflowName,conclusion,headSha
```

- version がリリース済みなら止める(`Release` の verify で失敗する)
- main だけにある commit があれば止めてユーザーに確認する(hotfix の戻し忘れなど)
- 未リリースのマイグレーションが複数あれば、[統合](../../../docs/dev/development.md#未リリースのマイグレーションの統合)するかをユーザーに確認する
- develop の先端の CI が成功していること
- 「vVリリース」チケットに関連付いたチケットが完了していること。未完了があればユーザーに示す
- 機能追加・改善のうち利用者や運用者から見える機能が、README / 紹介サイトの機能一覧(1-2 と同じ4か所)に反映されていること。
  漏れていれば、チケットを作って develop へ追記の PR を出すかをユーザーに確認する

### 3-2. リリース PR

main へマージされていない develop 向けの PR を集めて、本文に箇条書きする。

```sh
gh pr list --state merged --base develop -L 50 --json number,title,mergeCommit \
  --jq '.[] | "\(.number) \(.mergeCommit.oid) \(.title)"' |
  while read -r n oid title; do git merge-base --is-ancestor "$oid" origin/main || echo "- #$n $title"; done
gh pr create --base main --head develop --title 'vV リリース' --body '<上の一覧>'
```

- セルフレビューと 100 ファイルの制限は対象外。CodeRabbit も動かない
- チェックが通ってから、**マージコミット**でマージする(`gh pr merge <番号> --merge`。squash / rebase はしない)

### 3-3. Release の実行

```sh
gh workflow run release.yml --ref main
gh run list --workflow release.yml --event workflow_dispatch -L 1 --json databaseId,headSha,headBranch,status,url
gh run watch <id> --exit-status
```

- verify → build(amd64 / arm64)→ edge の順に動く。失敗したらログから原因を報告する
- 成功したら、run の `headSha` が origin/main の先端と一致することを確かめる。docker が使えれば `.github/scripts/image-revision.sh playree/devuntu:edge` も同じ commit を指すこと
- `edge` は共用のため、保守ブランチの公開中は main で実行しない

### 3-4. 報告

- リリース PR と `Release` の run の URL、ビルド元の commit をユーザーに伝え、`docker pull playree/devuntu:edge` での動作確認を頼む
- 確認が済んだら `/release`(latest)へ進む
