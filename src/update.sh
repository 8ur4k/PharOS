#!/bin/bash
# Puts this version of PharOS on the computer, as root: on a new system while its installation
# disc is made (iso/config.sh), on an installed one as an update (system/update/update).
# Every step stands alone; if one fails, the stock version of that part keeps working.
set -u; umask 022
export PATH=/usr/sbin:/usr/bin LC_ALL=C.UTF-8
src="$(cd "$(dirname "$0")" && pwd)"; sys=$src/system; lib=/usr/local/libexec/pharos; base=/usr/share/pharos
units=/etc/systemd/system; user=/etc/systemd/user; exts=/usr/share/gnome-shell/extensions; data=/usr/local/share; log=/var/log/pharos.log
exec > >(tee $log) 2>&1
say() { echo "== $*"; }
# while the disc is made nothing runs yet; the first start does the rest
running() { [ -d /run/systemd/system ]; }
fresh() { rm -rf "$2"; mkdir -p "${2%/*}"; cp -r "$1" "$2"; chown -R root:root "$2"; chmod -R u=rwX,go=rX "$2"; }
unit() {      # name, folder: installs and enables a service
  install -m644 "$sys/$2/pharos-$1.service" $units/pharos-$1.service
  ! running || systemctl daemon-reload
  systemctl enable -q pharos-$1.service || echo "WARNING: pharos-$1 could not be enabled"
}
mkdir -p $base $lib

say "apps"
# What a Mac does not have, and what only speaks of GNOME or Fedora, is taken off together with what came for its
# sake; never if something else needs it (what needs another one of the list stands before it).
gone=()
for app in gnome-tour mediawriter gnome-boxes gnome-user-docs yelp gnome-browser-connector fedora-bookmarks \
    gnome-classic-session gnome-shell-extension-{background-logo,apps-menu,launch-new-instance,places-menu,window-list,common} \
    fedora-workstation-backgrounds desktop-backgrounds-gnome f45-backgrounds-{gnome-time-of-day,gnome,base} gnome-backgrounds \
    rsyslog realmd sssd-{proxy,kcm,krb5-common,common,nfs-idmap,client}; do
  rpm -q --quiet $app || continue
  if rpm -e --test "${gone[@]}" $app; then gone+=($app); else echo "left alone, something needs it: $app"; fi
done
# the installer of Fedora, where PharOS was put onto one; a new disc still needs its own
! running || ! rpm -q --quiet anaconda-live || gone+=(anaconda{-live,-webui,-tui,-core,-install-env-deps} livesys-scripts)
[ ${#gone[@]} = 0 ] || dnf remove -y "${gone[@]}" || echo "WARNING: could not be removed: ${gone[*]}"
# what it wrote stands in the journal
[[ " ${gone[*]} " != *" rsyslog "* ]] || rpm -q --quiet rsyslog || rm -f /var/log/{messages,secure,maillog,spooler,cron}{,-*}
for folder in fedora-workstation gnome; do [ ! -d /usr/share/backgrounds/$folder ] || rmdir --ignore-fail-on-non-empty /usr/share/backgrounds/$folder; done
# logos without the name of Fedora; the installation disc has them from the start
for logos in logos logos-httpd; do ! rpm -q --quiet fedora-$logos || dnf swap -y fedora-$logos generic-$logos || echo "the $logos of Fedora stay for now"; done

say "desktop"
fresh "$src/desktop@pharos" $exts/desktop@pharos
fresh "$src/icons/PharOS" /usr/share/icons/PharOS
# opening an app is shown by its hopping icon; the pointer stays a pointer
mkdir -p /usr/share/icons/PharOS/cursors
for n in wait watch progress left_ptr_watch; do ln -s ../../Adwaita/cursors/default /usr/share/icons/PharOS/cursors/$n; done
gtk-update-icon-cache -q -f /usr/share/icons/PharOS
fresh "$src/backgrounds" /usr/share/backgrounds/pharos
mkdir -p /usr/share/gnome-background-properties; mv /usr/share/backgrounds/pharos/pharos.xml /usr/share/gnome-background-properties/
for d in gtk-3.0 gtk-4.0 firefox terminal apps theme locale; do fresh "$src/$d" $base/$d; done
install -m755 "$src/account" $lib/account
install -m755 "$src/apps/after-crash" $lib/after-crash; rm $base/apps/after-crash
mv $base/apps/org.pharos.{Update,VideoEditor}.desktop /usr/share/applications/
mv $base/apps/org.pharos.Update.service /usr/share/dbus-1/services/
mv $base/apps/pharos-update.{service,timer} $user/; systemctl --global enable -q pharos-update.timer
# one crash does not take PharOS away for good
mkdir -p $user/org.gnome.Shell-disable-extensions.service.d
printf '[Service]\nExecStart=\nExecStart=%s/after-crash\n' $lib > $user/org.gnome.Shell-disable-extensions.service.d/pharos.conf
# after a change of language the folders keep their names, without a question at every login
ln -sfn /dev/null $user/user-dirs-update-gtk.service
install -Dm644 "$src/defaults" /etc/dconf/db/local.d/90-pharos
# only one may set the brightness of the screen by the light: login@pharos/ambient.js, not GNOME
mkdir -p /etc/dconf/db/local.d/locks; echo /org/gnome/settings-daemon/plugins/power/ambient-enabled > /etc/dconf/db/local.d/locks/90-pharos
# the assistant that greets a new computer looks the same, asks for the keyboard and not about sources of software
printf 'user-db:user\nsystem-db:local\nfile-db:/usr/share/gnome-initial-setup/initial-setup-dconf-defaults\n' > /etc/dconf/profile/gnome-initial-setup
mkdir -p /etc/gnome-initial-setup; printf '[pages]\nexisting_user_only=language\nskip=software\n' > /etc/gnome-initial-setup/vendor.conf

say "login and lock screens"
fresh "$sys/login@pharos" $exts/login@pharos
if ! grep -qs '^system-db:gdm' /etc/dconf/profile/gdm && { [ -e /etc/dconf/profile/gdm ] || ! grep -qs '^system-db:gdm' /usr/share/dconf/profile/gdm; }; then
  mkdir -p /etc/dconf/profile
  printf 'user-db:user\nsystem-db:gdm\nfile-db:/usr/share/gdm/greeter-dconf-defaults\n' > /etc/dconf/profile/gdm
fi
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
dconf update || echo "WARNING: the settings of PharOS are not in place"

say "wording"
# Better words for texts of GNOME itself. They lie in the folders of the country (tr_TR, en_US), which
# gettext asks first; whatever is not in there still comes from the untouched files of the system.
# (polkit-1 is what older versions of PharOS had put there.)
grep -laF 'Project-Id-Version: PharOS' /usr/share/locale/{{tr_TR,en_US,ar_*}/LC_MESSAGES/*,*/LC_MESSAGES/polkit-1}.mo 2>/dev/null | while read -r f; do rm -f "$f"; done
for f in "$sys"/locale/*/LC_MESSAGES/*.mo; do
  to=/usr/share/locale/${f#"$sys"/locale/}
  if [ -e "$to" ]; then echo "left alone, belongs to the system: $to"; else install -Dm644 "$f" "$to"; fi
done

say "shortcuts in Settings"
schemas=$data/glib-2.0/schemas; own=org.gnome.shell.extensions.pharos.gschema.xml
install -Dm644 "$sys/settings/90-pharos.xml" $data/gnome-control-center/keybindings/90-pharos.xml
install -Dm644 "$src/desktop@pharos/schemas/$own" $schemas/$own
glib-compile-schemas $schemas || echo "WARNING: the shortcuts are not listed in Settings"
rm -f /usr/share/locale/*/LC_MESSAGES/pharos-desktop.mo
for f in "$src"/desktop@pharos/locale/*/LC_MESSAGES/pharos-desktop.mo; do install -Dm644 "$f" "/usr/share/locale/${f#*/locale/}"; done

say "Settings and Files"
# both keep their own files; these start them with the arrangement of PharOS
if [ -e "$sys/apps/pharos-apps.$(uname -m).so" ]; then
  install -Dm755 "$sys/apps/pharos-apps.$(uname -m).so" $lib/pharos-apps.new; mv -f $lib/pharos-apps.new $lib/pharos-apps.so
  for n in nautilus gnome-control-center; do
    [ -x /usr/bin/$n ] && { [ ! -e /usr/local/bin/$n ] || grep -qF pharos-apps.so /usr/local/bin/$n; } || { echo "WARNING: $n keeps its own arrangement"; continue; }
    install -Dm755 "$sys/apps/start" /usr/local/bin/$n
    grep -lE "^Exec=(/usr/bin/)?$n( |\$)" /usr/share/dbus-1/services/*.service | while read -r f; do
      own=$data/dbus-1/services/${f##*/}; mkdir -p "${own%/*}"
      sed -E "s#^Exec=(/usr/bin/)?$n#Exec=/usr/local/bin/$n#; /^SystemdService=/d" "$f" > "$own"; chmod 644 "$own"
    done
  done
else echo "WARNING: no arrangement of Settings and Files for $(uname -m)"; fi

say "name and logo"
for s in "" -text -text-dark; do
  install -Dm644 "$sys/logo/pharos-logo$s.svg" /usr/share/icons/hicolor/scalable/apps/pharos-logo$s.svg
  install -Dm644 "$sys/logo/pharos-logo$s.svg" /usr/share/pixmaps/pharos-logo$s.svg
done
for s in logo replay; do install -Dm644 "$sys/logo/pharos-$s-symbolic.svg" /usr/share/icons/hicolor/symbolic/apps/pharos-$s-symbolic.svg; done
install -Dm644 "$sys/logo/org.pharos.VideoEditor.svg" /usr/share/icons/hicolor/scalable/apps/org.pharos.VideoEditor.svg
gtk-update-icon-cache -q -f /usr/share/icons/hicolor

# Parts that depend on the installed version are made by "refresh", now and at every boot
# after an update. The ID in os-release stays: updates and apps go by it.
mkdir -p $base/logo $data/applications; install -m644 "$sys"/logo/pharos-logo-text* $base/logo/
install -m644 "$sys/boot/curtain.js" "$sys/boot/welcome.css" $base/
for f in refresh prepare preload bridge; do install -m755 "$sys/boot/$f" $lib/$f; done
# the shell takes every library in this folder whose name begins with lib
mkdir -p $lib/pause; install -m755 "$sys/boot/pause.$(uname -m).so" $lib/pause/new; mv -f $lib/pause/new $lib/pause/libpharos-pause.so
mkdir -p $user/{org.gnome.Shell@{gdm,user},gnome-initial-setup}.service.d
printf '[Service]\nEnvironment=G_RESOURCE_OVERLAYS=/org/gnome/initial-setup/gis-welcome-page.css=%s/welcome.css\n' $base > $user/gnome-initial-setup.service.d/90-pharos.conf
# its session never ends by itself, and a restart soon afterwards would wait 45 seconds for it
mkdir -p $user/gnome-session-manager@gnome-initial-setup.service.d
printf '[Service]\nTimeoutStopSec=5\n' > $user/gnome-session-manager@gnome-initial-setup.service.d/90-pharos.conf
printf '[Service]\nExecStartPre=-%s/prepare\nEnvironmentFile=-%%t/pharos-shell.env\n' $lib > $user/org.gnome.Shell@gdm.service.d/90-pharos.conf
printf '[Service]\nExecStartPre=-%s/account\nExecStartPre=-%s/prepare desktop\nEnvironmentFile=-%%t/pharos-shell.env\n' $lib $lib > $user/org.gnome.Shell@user.service.d/90-pharos.conf
# under two names, so that one of them is read after the file of the distribution
for n in 00-pharos zz-pharos; do install -Dm644 "$src/firefox/pharos.js" /usr/lib64/firefox/browser/defaults/preferences/$n.js; done
rm $base/firefox/pharos.js
install -Dm755 "$sys/boot/environment" /etc/systemd/user-environment-generators/60-pharos

say "keys"
if [ -e "$sys/keys/pharos-keys.$(uname -m)" ]; then
  install -m755 "$sys/keys/pharos-keys.$(uname -m)" $lib/pharos-keys.new; mv -f $lib/pharos-keys.new $lib/pharos-keys
  unit keys keys
else echo "WARNING: no key daemon for $(uname -m)"; fi

say "dpi bypass"
# off until somebody turns it on in Settings > Network; it says itself whether it starts with the computer
if [ -e "$sys/dpi/pharos-dpi.$(uname -m)" ]; then
  install -m755 "$sys/dpi/pharos-dpi.$(uname -m)" $lib/pharos-dpi.new; mv -f $lib/pharos-dpi.new $lib/pharos-dpi
  install -m644 "$sys/dpi/"pharos-dpi.{service,socket} $units/
  systemctl enable -q pharos-dpi.socket || echo "WARNING: DPI Bypass could not be enabled"
else echo "WARNING: no DPI Bypass for $(uname -m)"; fi

if rpm -q --quiet t2linux-release; then
  say "fans"
  install -m755 "$sys/fans/pharos-fans" $lib/pharos-fans.new; mv -f $lib/pharos-fans.new $lib/pharos-fans
  unit fans fans
  # the program of t2linux goes to full speed for every short piece of work
  ! rpm -q --quiet t2fanrd || dnf remove -y t2fanrd || echo "WARNING: t2fanrd could not be removed"
  rm -f /etc/t2fand.conf
  ! running || systemctl restart pharos-fans.service || echo "WARNING: the fans stay with the Mac"
fi

say "pace"
if [ -e "$sys/pace/pharos-pace.$(uname -m)" ]; then
  install -m755 "$sys/pace/pharos-pace.$(uname -m)" $lib/pharos-pace.new; mv -f $lib/pharos-pace.new $lib/pharos-pace
  unit pace pace
  ! running || systemctl restart pharos-pace.service || echo "WARNING: nothing holds the heat back"
else echo "WARNING: no pace service for $(uname -m)"; fi

say "connect"
# off until somebody turns it on in Settings > PharOS Connect; while it is off the service ends by itself
if [ -e "$sys/connect/pharos-connect.$(uname -m)" ]; then
  install -m755 "$sys/connect/pharos-connect.$(uname -m)" $lib/pharos-connect.new; mv -f $lib/pharos-connect.new $lib/pharos-connect
  # the shell takes every library in this folder whose name begins with lib
  mkdir -p $lib/connect; install -m755 "$sys/connect/pharos-connect.$(uname -m).so" $lib/connect/new; mv -f $lib/connect/new $lib/connect/libpharos-connect.so
  install -m644 "$sys/connect/"pharos-connect.{service,socket} $units/
  systemctl enable -q pharos-connect.socket pharos-connect.service || echo "WARNING: PharOS Connect could not be enabled"
else echo "WARNING: no PharOS Connect for $(uname -m)"; fi

say "sound"
install -Dm644 "$sys/sound/90-pharos.conf" /usr/share/wireplumber/wireplumber.conf.d/90-pharos.conf
install -Dm644 "$sys/sound/sound.lua" /usr/share/wireplumber/scripts/pharos/sound.lua
rm -f /usr/share/wireplumber/scripts/pharos/headphones.lua   # 3.2.0

say "fingerprint"
# the screens for setting it up, and the question for the password
fresh "$src/finger" $base/finger
mv $base/finger/pharos-finger.service $user/; systemctl --global enable -q pharos-finger.service
if [ -e "$sys/finger/pharos-finger.$(uname -m).so" ]; then
  install -m755 "$sys/finger/pharos-finger.$(uname -m).so" $lib/pharos-finger.new; mv -f $lib/pharos-finger.new $lib/pharos-finger.so
  install -Dm644 "$sys/finger/90-pharos.conf" $units/fprintd.service.d/90-pharos.conf
else echo "WARNING: no pictures of fingerprints for $(uname -m)"; fi
install -m644 "$sys/finger/polkit-1" "$sys/finger/gdm-fingerprint-auth-substack" /etc/pam.d/
if rpm -q --quiet t2linux-release; then
  # Touch ID; at each start the generator looks whether this Mac has it. The boot screen makes the initial system anew.
  fresh "$sys/finger/touchid" $base/touchid
  mv $base/touchid/pharos-touchid.service $units/
  dracut=/usr/lib/dracut/modules.d/90pharos-wake; rm -rf $dracut; mkdir $dracut
  mv $base/touchid/{module-setup.sh,pharos-wake,pharos-wake.sh} $dracut/; rm $base/touchid/wake.c
  install -Dm755 $base/touchid/generator /usr/lib/systemd/system-generators/pharos-touchid; rm $base/touchid/generator
fi

say "screen privacy"
if [ -e "$sys/privacy/pharos-privacy.$(uname -m).so" ]; then
  # the shell takes every library in this folder whose name begins with lib
  mkdir -p $lib/privacy; install -m755 "$sys/privacy/pharos-privacy.$(uname -m).so" $lib/privacy/new; mv -f $lib/privacy/new $lib/privacy/libpharos-privacy.so
else echo "WARNING: no Screen Privacy for $(uname -m)"; fi

say "replay buffer"
fresh "$sys/replay" $base/replay
mv $base/replay/even.$(uname -m).so $base/replay/libgstpharoseven.so; rm $base/replay/even.*
mv $base/replay/org.pharos.Replay.service /usr/share/dbus-1/services/
mv $base/replay/pharos-replay.service $user/
# what it records and shows films with; the disc has all of it
need=()
for p in pipewire-gstreamer gstreamer1-plugins-{good,bad-free} gstreamer1-plugin-{libav,gtk4,openh264} openh264; do rpm -q --quiet $p || need+=($p); done
! running || [ ${#need[@]} = 0 ] || dnf install -y --allowerasing "${need[@]}" || echo "WARNING: Replay Buffer needs: ${need[*]}"

say "video"
# Fedora's drivers for the graphics of Intel and AMD leave out H.264 and HEVC, so the processor had to do that work.
# Discord cannot share the screen with the driver of Intel alone where there is a card of AMD too.
if [ "$(uname -m)" = x86_64 ]; then
  install -m644 "$sys"/video/rpmfusion*.key $base/
  install -m644 "$sys/video/pharos-video.repo" /etc/yum.repos.d/
  for driver in 0x8086:intel-media-driver 0x1002:mesa-va-drivers-freeworld; do
    if running && grep -qsx ${driver%:*} /sys/class/drm/card*/device/vendor && ! rpm -q --quiet ${driver#*:}; then
      dnf install -y --allowerasing ${driver#*:} || echo "WARNING: films stay with the processor: ${driver#*:}"
    fi
  done
fi

say "updates"
install -m755 "$sys/update/update" $lib/update; install -m644 "$sys/update/signers" $base/signers
install -m644 "$sys/update/org.pharos.update.policy" /usr/share/polkit-1/actions/
for u in refresh bridge preload; do unit $u boot; done
install -m644 "$sys/boot/40-pharos.rules" /usr/share/polkit-1/rules.d/
install -m644 "$sys/boot/70-pharos.rules" /usr/lib/udev/rules.d/
install -m644 "$sys/boot/pharos-bootscreen.service" $units/

say "boot screen"
[ -e /usr/lib64/plymouth/script.so ] || dnf install -y plymouth-plugin-script || echo "WARNING: the boot screen plugin could not be downloaded"
if [ -e /usr/lib64/plymouth/script.so ]; then
  fresh "$sys/plymouth" $base/plymouth; install -m755 "$sys/boot/bootscreen" $lib/bootscreen
  $lib/bootscreen || echo "WARNING: boot screen not installed"
fi

# what older versions left behind
sed -i 's/^\(title PharOS .*\) 45 (Workstation Edition)$/\1/' /boot/loader/entries/*.conf 2>/dev/null
rm -rf /usr/local/share/pharos $units/gdm.service.d/90-pharos.conf
rm -f $base/{dark.png,backdrop.js} $lib/plymouth
rm -f /usr/share/applications/org.pharos.Password.desktop   # 0.0.1; it is in Settings now
# the login of enterprises leaves an account and folders behind
if ! rpm -q --quiet sssd-common; then ! id sssd >/dev/null 2>&1 || userdel sssd; rm -rf /etc/sssd /var/{lib/sss,log/sssd}; fi
# nobody is logged in unasked; only the installation disc does that, and sets it up when it starts
sed -i '/^[[:space:]]*\(Automatic\|Timed\)Login/d' /etc/gdm/custom.conf
# last of all: a version that was only installed in part is offered again
install -m644 "$src/version" $base/version; $lib/refresh
if running; then
  restorecon -R $data /usr/local/bin /usr/share/locale $exts $base $lib $units $user /usr/share/plymouth/themes /usr/share/icons /usr/share/pixmaps /usr/share/backgrounds /usr/share/applications /usr/share/dbus-1 /usr/share/polkit-1 /usr/lib/udev/rules.d /etc/dconf /etc/os-release /etc/pam.d /usr/lib/systemd/system-generators /usr/lib/dracut/modules.d
  udevadm control --reload; udevadm trigger --sysname-match=rfkill
  systemctl daemon-reload; systemctl restart pharos-keys.service || echo "WARNING: the key daemon did not start"
  systemctl start pharos-dpi.socket; systemctl try-restart pharos-dpi.service || echo "WARNING: DPI Bypass did not start"
  systemctl start pharos-connect.socket; systemctl try-restart pharos-connect.service || echo "WARNING: PharOS Connect did not start"
fi
say "done"; sleep 0.2; ! grep -q "^WARNING" $log || exit 3
