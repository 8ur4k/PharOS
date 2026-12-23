#!/bin/bash
# Installs PharOS: first the desktop of this account, then (after asking for permission) the
# boot, login and lock screens. Everything can be taken back with uninstall.sh in $keep.
# "install.sh desktop" does the first half only; an update (update.sh) does the second one itself.
set -e; umask 022
src="$(cd "$(dirname "$0")" && pwd)"
data="$HOME/.local/share"; conf="$HOME/.config"; keep="$data/pharos"; ext="$data/gnome-shell/extensions"
B=org.gnome.desktop.background; I=org.gnome.desktop.interface; S=org.gnome.shell
t() { gjs -c 'const G = imports.gettext; G.setlocale(G.LocaleCategory.ALL, ""); G.bindtextdomain("pharos", ARGV[0]); print(G.dgettext("pharos", ARGV[1]))' "$src/locale" "$1" 2>/dev/null || printf %s "$1"; }
note() { notify-send -a PharOS -i pharos-logo "$1" "$2" || true; }
# a disc that was swapped while the old one was still mounted reads as rubbish: find out first
if ! (cd "$src" && sha256sum --quiet -c contents.sha256) >/dev/null 2>&1; then
  echo "The disc cannot be read correctly. Eject it, insert it again and start over."
  note "$(t 'PharOS couldn’t be installed')" "$(t 'The disc couldn’t be read. Eject it, insert it again, and start over.')"; exit 1
fi
mkdir -p "$keep" "$ext" "$conf/gtk-4.0" "$conf/gtk-3.0" "$data/icons" "$data/applications"

# ---- settings: remember the old value once, then set ours
remember() {
  grep -q "^$1 $2 " "$keep/previous-settings" 2>/dev/null || printf '%s %s %s\n' "$1" "$2" "$(gsettings get "$1" "$2")" >> "$keep/previous-settings"
}
# what this script set the last time; a value that is different by now was chosen by the user and stays
mine="$keep/applied-settings"; touch "$mine"
put() {
  gsettings writable "$1" "$2" >/dev/null 2>&1 || return 0
  local now last; now="$(gsettings get "$1" "$2")"; last="$(grep -F -- "$1 $2 " "$mine" | head -1)"
  [ -z "$last" ] || [ "$last" = "$1 $2 $now" ] || return 0
  remember "$1" "$2"; gsettings set "$1" "$2" "$3" || return 0
  { grep -vF -- "$1 $2 " "$mine" || true; printf '%s %s %s\n' "$1" "$2" "$(gsettings get "$1" "$2")"; } > "$mine.new"; mv "$mine.new" "$mine"
}
for k in "$B picture-uri" "$B picture-uri-dark" "$B picture-options" "$S enabled-extensions" "$S disable-user-extensions"; do remember $k; done

# ---- icons and pointer
chmod -R u+w "$data/icons/PharOS" 2>/dev/null || true; rm -rf "$data/icons/PharOS"
cp -r "$src/icons/PharOS" "$data/icons/"; chmod -R u+w "$data/icons/PharOS"
# opening an app is shown by its hopping icon; the pointer stays a pointer
for c in /usr/share/icons/Adwaita/cursors/default /usr/share/icons/Adwaita/cursors/left_ptr; do
  [ -e "$c" ] || continue
  mkdir -p "$data/icons/PharOS/cursors"
  for n in wait watch progress left_ptr_watch; do ln -sf "$c" "$data/icons/PharOS/cursors/$n"; done
  break
done
gtk-update-icon-cache -q -f "$data/icons/PharOS" 2>/dev/null || true

# ---- the desktop
chmod -R u+w "$ext/desktop@pharos" 2>/dev/null || true; rm -rf "$ext/desktop@pharos"
cp -r "$src/desktop@pharos" "$ext/"; chmod -R u+w "$ext/desktop@pharos"
mkdir -p "$keep/backgrounds"; cp -f "$src"/backgrounds/*.jpg "$keep/backgrounds/"
for v in 4.0 3.0; do
  css="$conf/gtk-$v/gtk.css"
  [ -e "$css" ] && ! grep -q PharOS "$css" && [ ! -e "$keep/gtk-$v.css.before" ] && cp "$css" "$keep/gtk-$v.css.before" || true
done
run="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
cp -f "$src"/gtk-4.0/pharos-*.css "$conf/gtk-4.0/"
sed "s#@RUNTIME@#$run#" "$src/gtk-4.0/gtk.css" > "$conf/gtk-4.0/gtk.css"
cp -f "$src/gtk-3.0/gtk.css" "$conf/gtk-3.0/gtk.css"
# windows opened before the next login already get the right background
[ -d "$run" ] && cp -f "$src/desktop@pharos/glass.css" "$run/pharos-glass.css"
chmod -R u+w "$keep" "$conf/gtk-4.0" "$conf/gtk-3.0"

# ---- Firefox: its window looks like all the others (profiles made later follow with the next installation)
for profile in "$conf"/mozilla/firefox/*.default* "$HOME"/.mozilla/firefox/*.default*; do
  [ -d "$profile" ] || continue
  mkdir -p "$profile/chrome"; cp -f "$src/firefox/"*.css "$profile/chrome/"; chmod u+w "$profile/chrome/"*.css
  for pair in userChrome.css:pharos.css userContent.css:pharos-pages.css; do
    css="$profile/chrome/${pair%%:*}"; line="@import url(\"${pair##*:}\");"
    grep -qsF "$line" "$css" || { { echo "$line"; [ ! -e "$css" ] || cat "$css"; } > "$css.new" && mv -f "$css.new" "$css"; }
  done
done

# ---- apps that carry the name of the distribution are listed without it, and a few get their usual Turkish name
grep -ls '^X-PharOS-Renamed=' "$data/applications/"*.desktop 2>/dev/null | while read -r f; do rm -f "$f"; done || true
# after a change of language the folders keep their names, without a question at every login
unit="$conf/systemd/user/user-dirs-update-gtk.service"
if [ -e /usr/lib/systemd/user/user-dirs-update-gtk.service ] && [ ! -e "$unit" ] && [ ! -L "$unit" ]; then mkdir -p "$conf/systemd/user"; ln -s /dev/null "$unit"; touch "$keep/folder-question-off"; fi
for f in /usr/share/applications/*.desktop; do
  own="$data/applications/${f##*/}"
  LC_ALL=C.UTF-8 grep -qE '^Name(\[[^]]*\])?=.*Fedora|^Name\[tr\]=(Uçbirim|Çevrim İçi Hesaplar|Kablosuz|Sağlık)$' "$f" && [ ! -e "$own" ] || continue
  LC_ALL=C.UTF-8 sed -E -e '/^(Name|GenericName|Comment)(\[[^]]*\])?=/ s/ ?Fedora ?/ /g' -e 's/^((Name|GenericName|Comment)(\[[^]]*\])?=) +/\1/' \
    -e '/^[A-Za-z]+\[tr\]=/ { s/Uçbirim/Terminal/g; s/uçbirim/terminal/g; s/Çevrim İçi/Çevrimiçi/g; s/çevrim içi/çevrimiçi/g; s/^Name\[tr\]=Kablosuz$/Name[tr]=Wi-Fi/; s/^Name\[tr\]=Sağlık$/Name[tr]=Dijital Denge/ }' \
    -e '0,/^\[Desktop Entry\]/ s//[Desktop Entry]\nX-PharOS-Renamed=true/' "$f" > "$own"
done

# one crash does not take PharOS away for good
install -m755 "$src/apps/after-crash" "$keep/after-crash"; rm -f "$keep/last-crash"
mkdir -p "$conf/systemd/user/org.gnome.Shell-disable-extensions.service.d"
printf '[Service]\nExecStart=\nExecStart=%s\n' "%h/.local/share/pharos/after-crash" > "$conf/systemd/user/org.gnome.Shell-disable-extensions.service.d/pharos.conf"

# ---- the apps for the password and for updates
install -m755 "$src"/apps/*.js "$keep/"; rm -rf "$keep/locale"; cp -r "$src/locale" "$keep/"; chmod -R u+w "$keep/locale"
for a in Password Update; do sed "s#@KEEP@#$keep#" "$src/apps/org.pharos.$a.desktop" > "$data/applications/org.pharos.$a.desktop"; done
mkdir -p "$data/dbus-1/services"; sed "s#@KEEP@#$keep#" "$src/apps/org.pharos.Update.service" > "$data/dbus-1/services/org.pharos.Update.service"
install -m644 "$src"/apps/pharos-update.{service,timer} "$conf/systemd/user/"
systemctl --user daemon-reload; systemctl --user enable -q pharos-update.timer

# ---- apply
bash "$src/settings.sh" | while read -r s k v; do put "$s" "$k" "$v"; done
gsettings set $B picture-options zoom
gsettings set $B picture-uri "file://$keep/backgrounds/pharos-light.jpg"
gsettings set $B picture-uri-dark "file://$keep/backgrounds/pharos-dark.jpg"
gsettings set $S disable-user-extensions false
list="$(gsettings get $S enabled-extensions | grep -oE "'[^']+'" | grep -E '@' | grep -v "@pharos'" | tr '\n' ',')"
gsettings set $S enabled-extensions "[${list}'desktop@pharos','login@pharos']"

# terminal: our colours, unless somebody has chosen others
P=org.gnome.Ptyxis
if gsettings get $P interface-style >/dev/null 2>&1; then
  mkdir -p "$data/org.gnome.Ptyxis/palettes"; install -m644 "$src/terminal/PharOS.palette" "$data/org.gnome.Ptyxis/palettes/PharOS.palette"
  id="$(gsettings get $P default-profile-uuid | tr -d "'")"
  if [ -z "$id" ]; then
    id="$(tr -d - < /proc/sys/kernel/random/uuid)"
    gsettings set $P profile-uuids "['$id']"; gsettings set $P default-profile-uuid "$id"
  fi
  prof="$P.Profile:/org/gnome/Ptyxis/Profiles/$id/"
  if [[ "$(gsettings get "$prof" palette)" =~ ^\'(gnome|Fedora|Ubuntu)\'$ ]]; then
    put "$prof" palette PharOS; put "$prof" opacity 0.85; put $P interface-style system
  fi
fi

{ cat <<'U'
#!/bin/bash
# Takes the PharOS desktop off this account; log out and in again afterwards.
keep="$HOME/.local/share/pharos"
while read -r s k v; do gsettings set "$s" "$k" "$v"; done < "$keep/previous-settings"
rm -rf "$HOME/.local/share/gnome-shell/extensions/desktop@pharos" "$HOME/.local/share/icons/PharOS" "$HOME/.cache/pharos"
rm -f "$HOME/.config/gtk-4.0/pharos-solid.css" "$HOME/.config/gtk-4.0/pharos-apps.css" "$XDG_RUNTIME_DIR/pharos-glass.css" "$HOME/.local/share/applications/org.pharos."{Password,Update}.desktop "$HOME/.local/share/dbus-1/services/org.pharos.Update.service" "$HOME/.local/share/org.gnome.Ptyxis/palettes/PharOS.palette"
for v in 4.0 3.0; do
  rm -f "$HOME/.config/gtk-$v/gtk.css"
  [ -e "$keep/gtk-$v.css.before" ] && cp "$keep/gtk-$v.css.before" "$HOME/.config/gtk-$v/gtk.css"
done
rm -f "$HOME/.config/systemd/user/org.gnome.Shell-disable-extensions.service.d/pharos.conf" "$keep/after-crash" "$keep/last-crash"
rmdir "$HOME/.config/systemd/user/org.gnome.Shell-disable-extensions.service.d" 2>/dev/null
[ -e "$HOME/.local/share/pharos/folder-question-off" ] && rm -f "$HOME/.config/systemd/user/user-dirs-update-gtk.service" "$HOME/.local/share/pharos/folder-question-off"
grep -ls '^X-PharOS-Renamed=' "$HOME/.local/share/applications/"*.desktop 2>/dev/null | while read -r f; do rm -f "$f"; done
systemctl --user disable -q --now pharos-update.timer; rm -f "$HOME/.config/systemd/user/pharos-update".{service,timer}
for d in "$HOME"/.config/mozilla/firefox/*/chrome "$HOME"/.mozilla/firefox/*/chrome; do
  [ -d "$d" ] && rm -f "$d"/pharos.css "$d"/pharos-pages.css && sed -i '/^@import url("pharos/d' "$d"/user*.css
done
echo "Done. The system part: /usr/local/share/pharos/uninstall-system.sh"
U
} > "$keep/uninstall.sh"; chmod 755 "$keep/uninstall.sh"

[ "${1:-}" != desktop ] || exit 0

# ---- the system part runs straight from the read-only disc, so nobody can change it on the way
case ",$(findmnt -no OPTIONS -T "$src" 2>/dev/null)," in
  *,ro,*) ;;
  *) echo "The system part only runs from the read-only PharOS disc."; note "$(t 'PharOS couldn’t be installed')" "$(t 'Start the installation from the PharOS disc.')"; exit 1 ;;
esac
rc=0; pkexec /usr/bin/bash "$src/system/install-system.sh" "${LANG:-C.UTF-8}" || rc=$?
case $rc in
  0) note "$(t 'PharOS is installed')" "$(t 'Restart your computer to finish.')" ;;
  3) note "$(t 'PharOS was only partly installed')" "$(printf "$(t 'Some steps couldn’t be completed. Details: %s')" /usr/local/share/pharos/install.log)" ;;
  *) note "$(t 'The installation wasn’t completed')" "$(t 'The desktop is ready, but the system part isn’t installed. Run the installer from the disc again.')" ;;
esac
echo "Finished. To take it back: $keep/uninstall.sh and /usr/local/share/pharos/uninstall-system.sh"
