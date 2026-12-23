#!/bin/bash
# Publishes the version in src/version as a release on GitHub; every PharOS computer offers it from then on.
#   bash release.sh "What is new, in English"
# A computer accepts only what was signed with the key whose public half is in src/system/update/signers.
set -euo pipefail; cd "$(dirname "$0")"
key=~/.config/pharos/release-key; signers=src/system/update/signers; version=$(cat src/version); notes=$1
bash build.sh
[ -z "$(git status --porcelain)" ] || { echo "Commit everything first."; exit 1; }
git fetch -q origin main; [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "Push main first."; exit 1; }
out=$(mktemp -d); trap 'rm -rf "$out"' EXIT; disc=$out/PharOS-$version.iso
bash build.sh "$disc"
echo "$version $(sha256sum < "$disc" | cut -c1-64) $(wc -c < "$disc" | tr -d ' ')" > "$out/release"
ssh-keygen -q -Y sign -f "$key" -n pharos-release "$out/release"
ssh-keygen -Y verify -f $signers -I pharos -n pharos-release -s "$out/release.sig" < "$out/release"
gh release create "v$version" --target main --title "PharOS $version" --notes "$notes" "$disc" "$out/release" "$out/release.sig"
