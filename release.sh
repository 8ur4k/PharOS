#!/bin/bash
# Publishes the version in src/version as a release on GitHub; every PharOS computer offers it from then on.
#   bash release.sh "What is new, in English"
# It holds the small disc for computers that have PharOS already. They accept only what was signed with the
# key whose public half is in src/system/update/signers. GitHub makes the installation discs afterwards and
# adds them to the release by itself (.github/workflows/iso.yml), about 20 minutes later.
set -euo pipefail; cd "$(dirname "$0")"
key=~/.config/pharos/release-key; signers=src/system/update/signers; version=$(cat src/version); notes=$1
bash build.sh
[ -z "$(git status --porcelain)" ] || { echo "Commit everything first."; exit 1; }
git fetch -q origin main; [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "Push main first."; exit 1; }
out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
disc=$out/PharOS-$version-update.iso; bash build.sh "$disc"
echo "$version $(sha256sum < "$disc" | cut -c1-64) $(wc -c < "$disc" | tr -d ' ')" > "$out/release"
ssh-keygen -q -Y sign -f "$key" -n pharos-release "$out/release"
ssh-keygen -Y verify -f $signers -I pharos -n pharos-release -s "$out/release.sig" < "$out/release"
# PharOS 2.3 looks for the small disc under this name
mkdir "$out/old"; cp "$disc" "$out/old/PharOS-$version.iso"
gh release create "v$version" --target main --title "PharOS $version" --notes "$notes" "$disc" "$out/release" "$out/release.sig" \
  "$out/old/PharOS-$version.iso#Update for PharOS 2.3, not for installing"
