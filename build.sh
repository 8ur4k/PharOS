#!/bin/bash
# Builds everything that is generated: styles, translations, the key daemon and the disc image.
set -e; cd "$(dirname "$0")"
for v in dark light; do npx sass --no-source-map -q --style=expanded scss/$v.scss src/desktop@pharos/stylesheet-$v.css; done
for po in po/*.*.po; do
  name=${po##*/}; lang=${name#*.}; lang=${lang%.po}
  case $name in desktop.*) out=src/desktop@pharos/locale/$lang/LC_MESSAGES/pharos-desktop.mo ;; *) out=src/locale/$lang/LC_MESSAGES/pharos.mo ;; esac
  mkdir -p ${out%/*}; msgfmt --check-format -o $out $po
done
for t in aarch64 x86_64; do python3 -m ziglang cc -target $t-linux-musl -static -O2 -s -o src/system/keys/pharos-keys.$t src/system/keys/pharos-keys.c; done
glib-compile-schemas --strict src/desktop@pharos/schemas
find src -name __pycache__ -prune -exec rm -r {} +
(cd src && rm -f contents.sha256 && find . -type f ! -name contents.sha256 -print0 | sort -z | xargs -0 sha256sum > contents.sha256)
[ -z "$1" ] || genisoimage -quiet -R -J -joliet-long -V PHAROS -o "$1" src
