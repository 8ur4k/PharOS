#!/bin/bash
# The system part of PharOS: boot, login and lock screens, keys, name and logo. Runs as root.
# Every step stands alone; if one fails, the stock version of that part keeps working.
set -u; umask 022
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C.UTF-8
[ "$(id -u)" = 0 ] || { echo "Needs to run as root."; exit 1; }
lang=${1:-C.UTF-8}; [[ "$lang" =~ ^[A-Za-z0-9_.@-]+$ ]] || lang=C.UTF-8
src="$(cd "$(dirname "$0")" && pwd)"; keep=/usr/local/share/pharos; undo=$keep/uninstall-system.sh; lib=/usr/local/libexec/pharos; base=/usr/share/pharos
ext=/usr/share/gnome-shell/extensions/login@pharos; units=/etc/systemd/system
mkdir -p $keep/backup; exec > >(tee $keep/install.log) 2>&1
say() { echo "== $*"; }
t() { LC_ALL= LANGUAGE= LANG="$lang" HOME=/root GSETTINGS_BACKEND=memory gjs -c 'const G = imports.gettext; G.setlocale(G.LocaleCategory.ALL, ""); G.bindtextdomain("pharos", ARGV[0]); print(G.dgettext("pharos", ARGV[1]))' "$src/../locale" "$1" 2>/dev/null || printf %s "$1"; }

printf '#!/bin/bash\n# Takes the PharOS system part off again.\n[ "$(id -u)" = 0 ] || exec pkexec "$0"\n' > $undo; chmod 755 $undo
later() { grep -qxF -- "$1" $undo || echo "$1" >> $undo; }
unit() {      # name: installs and enables a service
  install -m644 "$src/$2/pharos-$1.service" $units/pharos-$1.service
  systemctl daemon-reload; systemctl enable -q pharos-$1.service || echo "WARNING: pharos-$1 could not be enabled"
  later "systemctl disable -q --now pharos-$1.service; rm -f $units/pharos-$1.service"
}

say "apps"
# What a Mac does not have is taken off, together with what came only for its sake; never if something else needs it.
gone=$keep/backup/removed-apps
for app in gnome-tour mediawriter gnome-boxes; do
  rpm -q --quiet $app || continue
  if ! rpm -e --test $app; then echo "left alone, something needs it: $app"
  elif dnf remove -y $app; then echo $app >> $gone
  else echo "WARNING: could not be removed: $app"; fi
done
[ ! -e $gone ] || later "xargs dnf install -y < $gone"

say "login and lock screens"
rm -rf $ext; mkdir -p ${ext%/*}; cp -r "$src/login@pharos" $ext
chown -R root:root $ext; find $ext -type d -exec chmod 755 {} +; find $ext -type f -exec chmod 644 {} +
later "rm -rf $ext"
if ! grep -qs '^system-db:gdm' /etc/dconf/profile/gdm && { [ -e /etc/dconf/profile/gdm ] || ! grep -qs '^system-db:gdm' /usr/share/dconf/profile/gdm; }; then
  mkdir -p /etc/dconf/profile; [ -e /etc/dconf/profile/gdm ] && cp -n /etc/dconf/profile/gdm $keep/backup/dconf-profile-gdm
  printf 'user-db:user\nsystem-db:gdm\nfile-db:/usr/share/gdm/greeter-dconf-defaults\n' > /etc/dconf/profile/gdm
fi
grep -q '^file-db:/usr/share/gdm/greeter-dconf-defaults' /etc/dconf/profile/gdm 2>/dev/null &&
  later "if [ -e $keep/backup/dconf-profile-gdm ]; then cp $keep/backup/dconf-profile-gdm /etc/dconf/profile/gdm; else rm -f /etc/dconf/profile/gdm; fi"
mkdir -p /etc/dconf/db/gdm.d
cat > /etc/dconf/db/gdm.d/90-pharos <<'K'
[org/gnome/shell]
enabled-extensions=['login@pharos']
disable-user-extensions=false

[org/gnome/login-screen]
logo=''

[org/gnome/desktop/interface]
color-scheme='prefer-dark'
accent-color='purple'
K
chmod 644 /etc/dconf/db/gdm.d/90-pharos; dconf update
later "rm -f /etc/dconf/db/gdm.d/90-pharos; dconf update"

say "wording"
# Better words for texts of GNOME itself. They lie in the folders of the country (tr_TR, en_US), which
# gettext asks first; whatever is not in there still comes from the untouched files of the system.
# polkit-1 only exists in the languages polkit itself lacks.
ours() { grep -laF 'Project-Id-Version: PharOS' /usr/share/locale/{{tr_TR,en_US,ar_*}/LC_MESSAGES/*,*/LC_MESSAGES/polkit-1}.mo 2>/dev/null; }
ours | while read -r f; do rm -f "$f"; done
for f in "$src"/locale/*/LC_MESSAGES/*.mo; do
  to=/usr/share/locale/${f#"$src"/locale/}
  if [ -e "$to" ]; then echo "left alone, belongs to the system: $to"; else install -Dm644 "$f" "$to"; fi
done
later "grep -laF 'Project-Id-Version: PharOS' /usr/share/locale/{{tr_TR,en_US,ar_*}/LC_MESSAGES/*,*/LC_MESSAGES/polkit-1}.mo 2>/dev/null | while read -r f; do rm -f \"\$f\"; done"

say "shortcuts in Settings"
data=/usr/local/share; schemas=$data/glib-2.0/schemas; own=org.gnome.shell.extensions.pharos.gschema.xml
install -Dm644 "$src/settings/90-pharos.xml" $data/gnome-control-center/keybindings/90-pharos.xml
install -Dm644 "$src/../desktop@pharos/schemas/$own" $schemas/$own
glib-compile-schemas $schemas || echo "WARNING: the shortcuts are not listed in Settings"
rm -f /usr/share/locale/*/LC_MESSAGES/pharos-desktop.mo
for f in "$src"/../desktop@pharos/locale/*/LC_MESSAGES/pharos-desktop.mo; do install -Dm644 "$f" "/usr/share/locale/${f#*/locale/}"; done
later "rm -f $data/gnome-control-center/keybindings/90-pharos.xml $schemas/$own /usr/share/locale/*/LC_MESSAGES/pharos-desktop.mo; glib-compile-schemas $schemas"

say "Settings and Files"
# both keep their own files; these start them with the arrangement of PharOS
if [ -e "$src/apps/pharos-apps.$(uname -m).so" ]; then
  install -Dm755 "$src/apps/pharos-apps.$(uname -m).so" $lib/pharos-apps.new; mv -f $lib/pharos-apps.new $lib/pharos-apps.so
  for n in nautilus gnome-control-center; do
    [ -x /usr/bin/$n ] && { [ ! -e /usr/local/bin/$n ] || grep -qF pharos-apps.so /usr/local/bin/$n; } || { echo "WARNING: $n keeps its own arrangement"; continue; }
    install -Dm755 "$src/apps/start" /usr/local/bin/$n; later "rm -f /usr/local/bin/$n"
    grep -lE "^Exec=(/usr/bin/)?$n( |\$)" /usr/share/dbus-1/services/*.service | while read -r f; do
      own=$data/dbus-1/services/${f##*/}; mkdir -p "${own%/*}"
      sed -E "s#^Exec=(/usr/bin/)?$n#Exec=/usr/local/bin/$n#; /^SystemdService=/d" "$f" > "$own"; chmod 644 "$own"; later "rm -f $own"
    done
  done
else echo "WARNING: no arrangement of Settings and Files for $(uname -m)"; fi

say "name and logo"
for s in "" -text -text-dark; do
  install -Dm644 "$src/logo/pharos-logo$s.svg" /usr/share/icons/hicolor/scalable/apps/pharos-logo$s.svg
  install -Dm644 "$src/logo/pharos-logo$s.svg" /usr/share/pixmaps/pharos-logo$s.svg
done
install -Dm644 "$src/logo/pharos-logo-symbolic.svg" /usr/share/icons/hicolor/symbolic/apps/pharos-logo-symbolic.svg
gtk-update-icon-cache -q -f /usr/share/icons/hicolor 2>/dev/null || true
later "rm -f /usr/share/icons/hicolor/scalable/apps/pharos-logo*.svg /usr/share/icons/hicolor/symbolic/apps/pharos-logo-symbolic.svg /usr/share/pixmaps/pharos-logo*.svg"
host=$(hostnamectl --static 2>/dev/null)
case "$host" in ""|fedora|localhost*) hostnamectl set-hostname pharos && later "hostnamectl set-hostname '${host:-localhost}'" ;; esac
for e in /boot/loader/entries/*.conf; do [ -f "$e" ] && sed -i 's/^title Fedora Linux/title PharOS/' "$e"; done
later "sed -i 's/^title PharOS/title Fedora Linux/' /boot/loader/entries/*.conf"

# Parts that depend on the installed version are made by "refresh", now and at every boot
# after an update. The ID in os-release stays: updates and apps go by it.
mkdir -p $base/logo; install -m644 "$src"/logo/pharos-logo-text* $base/logo/
install -m644 "$src/boot/dark.png" "$src/boot/backdrop.js" "$src/boot/curtain.js" $base/
for f in refresh prepare preload bridge plymouth; do install -Dm755 "$src/boot/$f" $lib/$f; done
shell=/etc/systemd/user; mkdir -p $shell/org.gnome.Shell@{gdm,user}.service.d
printf '[Service]\nEnvironment=G_RESOURCE_OVERLAYS=/org/gnome/shell/theme=%s\nExecStartPre=-%s/prepare gdm\nEnvironmentFile=-%%t/pharos-curtain.env\n' $base/theme $lib > $shell/org.gnome.Shell@gdm.service.d/90-pharos.conf
printf '[Service]\nExecStartPre=-%s/prepare user\nEnvironmentFile=-%%t/pharos-curtain.env\n' $lib > $shell/org.gnome.Shell@user.service.d/90-pharos.conf
later "rm -f $shell/org.gnome.Shell@gdm.service.d/90-pharos.conf $shell/org.gnome.Shell@user.service.d/90-pharos.conf"

for d in /usr/lib64/firefox/browser/defaults/preferences /usr/lib/firefox/browser/defaults/preferences; do
  [ -d $d ] || continue
  # under two names, so that one of them is read after the file of the distribution
  for n in 00-pharos zz-pharos; do
    install -m644 "$src/../firefox/pharos.js" $d/$n.js
    # the same reason as in boot/environment: a virtual machine stands still while Firefox takes the graphics card
    systemd-detect-virt --quiet --vm && echo 'pref("gfx.webrender.software", true);' >> $d/$n.js
    later "rm -f $d/$n.js"
  done
done
install -Dm755 "$src/boot/environment" /etc/systemd/user-environment-generators/60-pharos
later "rm -f /etc/systemd/user-environment-generators/60-pharos"

say "keys"
if [ -e "$src/keys/pharos-keys.$(uname -m)" ]; then
  install -Dm755 "$src/keys/pharos-keys.$(uname -m)" $lib/pharos-keys.new; mv -f $lib/pharos-keys.new $lib/pharos-keys
  unit keys keys
else echo "WARNING: no key daemon for $(uname -m)"; fi

say "updates"
install -Dm755 "$src/update/update" $lib/update; install -m644 "$src/update/signers" $base/signers

for u in refresh bridge preload; do unit $u boot; done
later "rm -rf $base $lib"
later "rm -f /etc/os-release; ln -s ../usr/lib/os-release /etc/os-release"
later "(cd $keep/backup/usr/share 2>/dev/null && find . -type f | while read -r f; do cp \"\$f\" \"/usr/share/\$f\"; done)"

say "boot screen"
script() { ls /usr/lib64/plymouth/script.so /usr/lib/*/plymouth/script.so 2>/dev/null; }
[ -n "$(script)" ] || dnf install -y plymouth-plugin-script || echo "WARNING: the boot screen plugin could not be downloaded"
if [ -n "$(script)" ]; then
  old=$(plymouth-set-default-theme 2>/dev/null); case "$old" in ""|pharos) ;; *) [ -e $keep/backup/plymouth ] || echo "$old" > $keep/backup/plymouth ;; esac
  th=/usr/share/plymouth/themes/pharos; rm -rf $th; mkdir -p $th; cp "$src"/plymouth/* $th/; chown -R root:root $th; chmod 755 $th; chmod 644 $th/*
  # the font of the boot screen knows Latin, Greek and Cyrillic letters only
  case "$lang" in ar*|fa*|he*|hi*|ja*|ko*|th*|zh*) lang=C.UTF-8 ;; esac
  sed -i -e "s|@UPDATING@|$(t 'Installing updates. Don’t turn off your computer.')|" -e "s|@UPDATING_PERCENT@|$(t 'Installing updates  %')|" -e "s|@KEEP_ON@|$(t '   Don’t turn off your computer.')|" $th/pharos.script
  plymouth-set-default-theme pharos && dracut -f && echo "boot screen is ready" || { echo "WARNING: boot screen not installed, going back"; plymouth-set-default-theme "${old:-bgrt}"; dracut -f; }
  # the light turns until the desktop has the screen
  mkdir -p $units/gdm.service.d
  printf '[Service]\nEnvironment=PATH=%s:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin\n' $lib > $units/gdm.service.d/90-pharos.conf
  chmod 644 $units/gdm.service.d/90-pharos.conf
  later "rm -f $units/gdm.service.d/90-pharos.conf; systemctl daemon-reload"
  # on a virtual machine the serial console would turn the picture into text
  if command -v grubby >/dev/null; then
    now=" $(cat /proc/cmdline) $(grubby --info=DEFAULT 2>/dev/null | sed -n 's/^args="\(.*\)"$/\1/p') "
    for a in rhgb quiet plymouth.ignore-serial-consoles; do
      case "$now" in *" $a "*) ;; *)
        grubby --update-kernel=ALL --args="$a" && echo "added $a"
        if [ -f /etc/kernel/cmdline ] && ! grep -qw -- "$a" /etc/kernel/cmdline; then sed -i "1s/\$/ $a/" /etc/kernel/cmdline; fi ;;
      esac
    done
    later "grubby --update-kernel=ALL --remove-args=plymouth.ignore-serial-consoles; sed -i 's/ plymouth.ignore-serial-consoles//' /etc/kernel/cmdline"
  fi
  later "plymouth-set-default-theme \$(cat $keep/backup/plymouth 2>/dev/null || echo bgrt); rm -rf $th; dracut -f"
fi
# last of all: a version that was only installed in part is offered again
install -m644 "$src/../version" $base/version; $lib/refresh
command -v restorecon >/dev/null && restorecon -R $data/gnome-control-center $data/dbus-1 /usr/local/bin $schemas /usr/share/locale $ext $base $lib $units $shell /usr/share/plymouth/themes /usr/share/icons/hicolor /usr/share/pixmaps /etc/dconf /etc/os-release $keep 2>/dev/null
systemctl daemon-reload; systemctl restart pharos-keys.service || echo "WARNING: the key daemon did not start"
say "done"; sleep 0.2; ! grep -q "^WARNING" $keep/install.log || exit 3
exit 0
