#!/usr/bin/env bash
set -euo pipefail

ref=$1
sha=$2

if [[ "$ref" =~ ^refs/heads/maintenance/(v[0-9]+\.[0-9]+\.[0-9]+)$ ]]; then
  base_tag=${BASH_REMATCH[1]}
  base=$(git rev-parse --verify "refs/tags/$base_tag^{commit}")
  latest_tag=$(git tag --list 'v*' --sort=-version:refname | sed -nE '/^v[0-9]+\.[0-9]+\.[0-9]+$/p' | sed -n '1p')
  latest=$(git rev-parse --verify "refs/tags/$latest_tag^{commit}")

  # 公開済みタグから分岐した履歴だけに限る。promote の再試行時は、公開タグが指す同じ commit を許可する。
  if [[ "$base_tag" != "$latest_tag" && "$sha" != "$latest" ]]; then
    echo "$ref must start from the latest release ($latest_tag)" >&2
    exit 1
  fi
  if [[ "$(git merge-base --all "$sha" origin/main)" != "$base" ]]; then
    echo "$ref must diverge from main at $base_tag" >&2
    exit 1
  fi
  if ! git diff --quiet "$base" "$sha" -- prisma/schema prisma/migrations; then
    echo "$ref must preserve the Prisma schema and migrations from $base_tag" >&2
    exit 1
  fi
elif ! git merge-base --is-ancestor "$sha" origin/main; then
  echo "edge requires a commit on main or a maintenance branch: $ref ($sha)" >&2
  exit 1
fi
