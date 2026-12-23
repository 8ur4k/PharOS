#!/bin/bash
# Builds everything that is generated: styles, translations, the key daemon and the disc image.
set -e; cd "$(dirname "$0")"
# Styles and the key daemon need tools that are not everywhere. They are built only when their source has changed.
same() { grep -qxF "$1 $(cat $2 | sha256sum | cut -c1-64)" built.txt; }
built() { { grep -v "^$1 " built.txt || true; echo "$1 $(cat $2 | sha256sum | cut -c1-64)"; } > built.new; mv built.new built.txt; }
scss=$(find scss -name '*.scss' | LC_ALL=C sort); keys=src/system/keys/pharos-keys.c
if ! same scss "$scss"; then
  # Sass 2 no longer knows the colour functions of the GNOME styles
  for v in dark light; do npx sass@1 --no-source-map -q --style=expanded scss/$v.scss $v.new.css; mv $v.new.css src/desktop@pharos/stylesheet-$v.css; done
  built scss "$scss"
fi
if ! same keys "$keys"; then
  for t in aarch64 x86_64; do python3 -m ziglang cc -target $t-linux-musl -static -O2 -s -o src/system/keys/pharos-keys.$t $keys; done
  built keys "$keys"
fi
for po in po/*.*.po; do
  name=${po##*/}; lang=${name#*.}; lang=${lang%.po}
  case $name in desktop.*) out=src/desktop@pharos/locale/$lang/LC_MESSAGES/pharos-desktop.mo ;; *) out=src/locale/$lang/LC_MESSAGES/pharos.mo ;; esac
  mkdir -p ${out%/*}; msgfmt --check-format -o $out $po
done
rm -rf src/system/locale
for po in po/gnome/*.po; do
  name=${po##*/}; name=${name%.po}; lang=${name##*.}; [ $lang = tr ] && lang=tr_TR
  mkdir -p src/system/locale/$lang/LC_MESSAGES; msgfmt --check-format -o src/system/locale/$lang/LC_MESSAGES/${name%.*}.mo $po
done
msgfmt --desktop --template=po/org.pharos.Password.desktop.in -l tr -o src/apps/org.pharos.Password.desktop po/system.tr.po
glib-compile-schemas --strict src/desktop@pharos/schemas
find src -name .DS_Store -delete; find src -name __pycache__ -prune -exec rm -r {} +
(cd src && rm -f contents.sha256 && find . -type f ! -name contents.sha256 -print0 | sort -z | xargs -0 sha256sum > contents.sha256)
[ -n "$1" ] || exit 0
# everybody may read the disc, whatever the rights are in this folder
disc=$(mktemp -d); trap 'rm -rf "$disc"' EXIT
cp -R src/. "$disc"; chmod -R u+rwX,go+rX,go-w "$disc"
if command -v genisoimage >/dev/null; then genisoimage -quiet -R -J -joliet-long -V PHAROS -o "$1" "$disc"
else # macOS: hdiutil would turn the links between the icons into files, bsdtar keeps them
  bsdtar -cf "$1" --format=iso9660 --options='volume-id=PHAROS,rockridge,joliet=long' -C "$disc" .
fi
