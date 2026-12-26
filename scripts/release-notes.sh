#!/usr/bin/env bash
# 核对标签和 nsh.json 的版本一致，并输出 CHANGELOG 里这一版的内容。
# 用法：scripts/release-notes.sh v0.2.0
set -euo pipefail
cd "$(dirname "$0")/.."

tag="${1:?用法：scripts/release-notes.sh v<version>}"
version="$(jq -er .version nsh.json)"
if [ "$tag" != "v$version" ]; then
  echo "标签是 ${tag}，nsh.json 的版本是 ${version}，两个要一致" >&2
  exit 1
fi

notes="$(awk -v heading="## [$version]" '
  index($0, "## [") == 1 { inside = index($0, heading) == 1; next }
  inside { print }
' CHANGELOG.md)"
if [ -z "${notes//[[:space:]]/}" ]; then
  echo "CHANGELOG.md 里没有 [$version] 的内容，先把 Unreleased 下面的移过去" >&2
  exit 1
fi
printf '%s\n' "$notes"
