#!/bin/bash
# Publishes the version in src/version as a release on GitHub; every PharOS computer offers it from then on.
#   bash release.sh
# What is new stands in news.json, in every language; the page of the release shows the English lines.
# It holds the small disc for computers that have PharOS already. They accept only what was signed with the
# key whose public half is in src/system/update/signers. GitHub makes the installation discs afterwards and
# adds them to the release by itself (.github/workflows/iso.yml), about 20 minutes later.
set -euo pipefail; cd "$(dirname "$0")"
key=~/.config/pharos/release-key; signers=src/system/update/signers; version=$(cat src/version)
notes=$(python3 -c 'import json, sys; print("\n".join("- " + line for line in json.load(open("news.json"))[sys.argv[1]]["en"]))' "$version")
before=$(gh release view --json tagName -q .tagName)
bash build.sh
[ -z "$(git status --porcelain)" ] || { echo "Commit everything first."; exit 1; }
git fetch -q origin main; [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "Push main first."; exit 1; }
out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
disc=$out/PharOS-$version-update.iso; bash build.sh "$disc"
echo "$version $(sha256sum < "$disc" | cut -c1-64) $(wc -c < "$disc" | tr -d ' ') $(sha256sum < news.json | cut -c1-64)" > "$out/release"
ssh-keygen -q -Y sign -f "$key" -n pharos-release "$out/release"
ssh-keygen -Y verify -f $signers -I pharos -n pharos-release -s "$out/release.sig" < "$out/release"
gh release create "v$version" --target main --title "PharOS $version" --notes "$notes

[Every change in the code](https://github.com/8ur4k/PharOS/compare/$before...v$version)" "$disc" "$out/release" "$out/release.sig" news.json
