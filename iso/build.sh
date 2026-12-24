#!/bin/bash
# Makes the installation disc, as root on Fedora with kiwi (.github/workflows/iso.yml does it on GitHub).
#   bash iso/build.sh PC|Mac FOLDER
set -euo pipefail; cd "$(dirname "$0")"
profile=$1; out=$(realpath -m "$2"); version=$(cat ../src/version)
name=PharOS-$version-$(uname -m); [ "$profile" = PC ] || name+=-T2-Mac
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cp -r . "$work/recipe"; mkdir -p "$work/recipe/root/disc"
cp -r ../src "$work/recipe/root/pharos"; cp installed.ks installer.css "$work/recipe/root/disc/"; chmod -R go=rX "$work/recipe/root"
sed -i "s/<specification>.*</<specification>PharOS $version</" "$work/recipe/PharOS.kiwi"
kiwi-ng --type=iso --profile="$profile" --kiwi-file=PharOS.kiwi system build --description "$work/recipe" --target-dir "$work/out"
mkdir -p "$out"; mv "$work"/out/*.iso "$out/$name.iso"
