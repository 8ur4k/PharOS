#!/bin/bash
# Publishes the version in src/version as a release on GitHub; every PharOS computer offers it from then on.
#   bash release.sh "What is new, in English"
# It holds the installation discs, which GitHub has made from the same commit (.github/workflows/iso.yml),
# and the small disc for computers that have PharOS already. Those accept only what was signed with the
# key whose public half is in src/system/update/signers.
set -euo pipefail; cd "$(dirname "$0")"
key=~/.config/pharos/release-key; signers=src/system/update/signers; version=$(cat src/version); notes=$1
bash build.sh
[ -z "$(git status --porcelain)" ] || { echo "Commit everything first."; exit 1; }
git fetch -q origin main; [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "Push main first."; exit 1; }
# the last commit that changed what is on the discs
run=$(gh run list --workflow iso.yml --branch main --status success --commit "$(git log -1 --format=%H -- src iso .github/workflows/iso.yml)" --json databaseId -q '.[0].databaseId')
[ -n "$run" ] || { echo "GitHub has not made the discs of this version yet."; exit 1; }
out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
gh run download "$run" --dir "$out/discs"; mv "$out"/discs/*/*.iso "$out/"; rm -r "$out/discs"
disc=$out/PharOS-$version-update.iso; bash build.sh "$disc"
(cd "$out" && sha256sum -- *.iso > SHA256SUMS)
echo "$version $(sha256sum < "$disc" | cut -c1-64) $(wc -c < "$disc" | tr -d ' ')" > "$out/release"
ssh-keygen -q -Y sign -f "$key" -n pharos-release "$out/release"
ssh-keygen -Y verify -f $signers -I pharos -n pharos-release -s "$out/release.sig" < "$out/release"
# PharOS 2.3 looks for the small disc under this name
mkdir "$out/old"; cp "$disc" "$out/old/PharOS-$version.iso"
gh release create "v$version" --target main --title "PharOS $version" --notes "$notes" "$out"/*.* "$out/release" "$out/SHA256SUMS" \
  "$out/old/PharOS-$version.iso#Update for PharOS 2.3, not for installing"
