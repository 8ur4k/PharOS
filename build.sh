#!/bin/bash
# Builds everything that is generated: styles, translations, the programs in C and, with a file name, the disc of an update.
set -e; cd "$(dirname "$0")"
# Styles and the programs in C need tools that are not everywhere. They are built only when their source has changed.
same() { grep -qxF "$1 $(cat $2 | sha256sum | cut -c1-64)" built.txt; }
built() { { grep -v "^$1 " built.txt || true; echo "$1 $(cat $2 | sha256sum | cut -c1-64)"; } > built.new; mv built.new built.txt; }
scss=$(find scss -name '*.scss' | LC_ALL=C sort); keys=src/system/keys/pharos-keys.c; dpi=src/system/dpi/pharos-dpi.c; connect="src/system/connect/pharos-connect.c src/system/connect/share.c src/system/connect/camera.c"; shell=src/system/connect/shell.c; fans=src/system/fans/pharos-fans.c; pace=src/system/pace/pharos-pace.c; privacy=src/system/privacy/censor.c; even=src/system/replay/even.c; look=src/system/finger/look.c; wake=src/system/finger/touchid/wake.c; pause=src/system/boot/pause.c
apps="$(ls src/system/apps/*.c | tr '\n' ' ')src/system/apps/toolkit.h"
if ! same scss "$scss"; then
  # Sass 2 no longer knows the colour functions of the GNOME styles
  for v in dark light; do npx sass@1 --no-source-map -q --style=expanded scss/$v.scss $v.new.css; mv $v.new.css src/theme/gnome-shell-$v.css; done
  built scss "$scss"
fi
if ! same keys "$keys"; then
  for t in aarch64 x86_64; do python3 -m ziglang cc -target $t-linux-musl -static -O2 -s -o src/system/keys/pharos-keys.$t $keys; done
  built keys "$keys"
fi
if ! same dpi "$dpi"; then
  for t in aarch64 x86_64; do python3 -m ziglang cc -target $t-linux-gnu.2.34 -O2 -s -o src/system/dpi/pharos-dpi.$t $dpi; done
  built dpi "$dpi"
fi
heads="src/system/connect/connect.h src/system/connect/flow.h src/system/connect/camera.h"
if ! same connect "$connect $heads"; then
  for t in aarch64 x86_64; do python3 -m ziglang cc -target $t-linux-gnu.2.34 -O2 -s -o src/system/connect/pharos-connect.$t $connect; done
  built connect "$connect $heads"
fi
if ! same shell "$shell"; then
  # the shell has all it calls; it looks at the library once and lets it go again, but it has to stay
  for t in aarch64 x86_64; do python3 -m ziglang cc -target $t-linux-gnu.2.34 -shared -fPIC -O2 -s -Wl,-z,nodelete -Wl,-z,lazy -Wl,-z,undefs -Wl,--allow-shlib-undefined -o src/system/connect/pharos-connect.$t.so $shell; done
  built shell "$shell"
fi
if ! same fans "$fans"; then
  python3 -m ziglang cc -target x86_64-linux-musl -static -O2 -s -o src/system/fans/pharos-fans $fans   # these Macs are all Intel
  built fans "$fans"
fi
if ! same pace "$pace"; then
  for t in aarch64 x86_64; do python3 -m ziglang cc -target $t-linux-musl -static -O2 -s -o src/system/pace/pharos-pace.$t $pace; done
  built pace "$pace"
fi
if ! same privacy "$privacy"; then
  # the shell has all it calls; it looks at the library once and lets it go again, but it has to stay
  for t in aarch64 x86_64; do python3 -m ziglang cc -target $t-linux-gnu.2.34 -shared -fPIC -O2 -s -Wl,-z,nodelete -Wl,-z,lazy -Wl,-z,undefs -Wl,--allow-shlib-undefined -o src/system/privacy/pharos-privacy.$t.so $privacy; done
  built privacy "$privacy"
fi
if ! same pause "$pause"; then
  # the shell has all it calls; it looks at the library once and lets it go again, but it has to stay
  for t in aarch64 x86_64; do python3 -m ziglang cc -target $t-linux-gnu.2.34 -shared -fPIC -O2 -s -Wall -Wl,-z,nodelete -Wl,-z,undefs -Wl,--allow-shlib-undefined -o src/system/boot/pause.$t.so $pause; done
  built pause "$pause"
fi
if ! same even "$even"; then
  # the recorder has all it calls
  for t in aarch64 x86_64; do python3 -m ziglang cc -target $t-linux-gnu.2.34 -shared -fPIC -O2 -s -Wl,-z,lazy -Wl,-z,undefs -Wl,--allow-shlib-undefined -o src/system/replay/even.$t.so $even; done
  built even "$even"
fi
if ! same look "$look"; then
  # fprintd has all it calls
  for t in aarch64 x86_64; do python3 -m ziglang cc -target $t-linux-gnu.2.34 -shared -fPIC -O2 -s -Wl,-z,lazy -Wl,-z,undefs -Wl,--allow-shlib-undefined -o src/system/finger/pharos-finger.$t.so $look -lm; done
  built look "$look"
fi
if ! same wake "$wake"; then
  python3 -m ziglang cc -target x86_64-linux-musl -static -O2 -s -Wall -o src/system/finger/touchid/pharos-wake $wake   # these Macs are all Intel
  built wake "$wake"
fi
if ! same apps "$apps"; then
  # the libraries it calls come with Settings and Files, so they stay open here
  for t in aarch64 x86_64; do python3 -m ziglang cc -target $t-linux-gnu.2.34 -shared -fPIC -O2 -s -Wl,-z,lazy -Wl,-z,undefs -Wl,--allow-shlib-undefined -o src/system/apps/pharos-apps.$t.so ${apps% *}; done
  built apps "$apps"
fi
# no language may be left with a hole
python3 languages.py
for po in po/*.*.po; do
  name=${po##*/}; lang=${name#*.}; lang=${lang%.po}
  case $name in desktop.*) out=src/desktop@pharos/locale/$lang/LC_MESSAGES/pharos-desktop.mo ;; *) out=src/locale/$lang/LC_MESSAGES/pharos.mo ;; esac
  mkdir -p ${out%/*}; msgfmt --check-format -o $out $po
done
rm -rf src/system/locale
for po in po/gnome/*.po; do
  name=${po##*/}; name=${name%.po}; lang=${name##*.}; 
  case $lang in tr) lang=tr_TR ;; ar) lang="ar_AE ar_BH ar_DZ ar_EG ar_IQ ar_JO ar_KW ar_LB ar_LY ar_MA ar_OM ar_QA ar_SA ar_SD ar_SY ar_TN ar_YE" ;; esac
  for l in $lang; do mkdir -p src/system/locale/$l/LC_MESSAGES; msgfmt --check-format -o src/system/locale/$l/LC_MESSAGES/${name%.*}.mo $po; done
done
linguas=$(mktemp -d); for po in po/system.*.po; do l=${po#po/system.}; cp $po "$linguas/$l"; echo "${l%.po}"; done > "$linguas/LINGUAS"
for a in po/*.desktop.in; do n=${a##*/}; msgfmt --desktop --template=$a -d "$linguas" -o src/apps/${n%.in}; done; rm -r "$linguas"
# polkit takes translations from this file only
python3 - po/org.pharos.update.policy.in > src/system/update/org.pharos.update.policy <<'P'
import glob, re, sys
text = open(sys.argv[1], encoding='utf-8').read()
line = re.search(r'\n *<message>(.*)</message>', text)
said = {po[10:-3]: re.search(f'msgid "{re.escape(line[1])}"\nmsgstr "(.*)"', open(po, encoding='utf-8').read())[1] for po in sorted(glob.glob('po/system.*.po'))}
print(text.replace(line[0], line[0] + ''.join(line[0].replace('<message>', f'<message xml:lang="{l}">').replace(line[1], t) for l, t in said.items())), end='')
P
glib-compile-schemas --strict src/desktop@pharos/schemas
mkdir -p src/system/settings; python3 shortcuts.py src/desktop@pharos/schemas/*.gschema.xml > src/system/settings/90-pharos.xml
find src -name .DS_Store -delete; find src -name __pycache__ -prune -exec rm -r {} +
[ -n "$1" ] || exit 0
# everybody may read the disc, whatever the rights are in this folder
disc=$(mktemp -d); trap 'rm -rf "$disc"' EXIT
cp -R src/. "$disc"; chmod -R u+rwX,go+rX,go-w "$disc"
if command -v genisoimage >/dev/null; then genisoimage -quiet -R -J -joliet-long -V PHAROS -o "$1" "$disc"
else # macOS: hdiutil would turn the links between the icons into files, bsdtar keeps them
  bsdtar -cf "$1" --format=iso9660 --options='volume-id=PHAROS,rockridge,joliet=long' -C "$disc" .
fi
