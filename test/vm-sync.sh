# puts the current PharOS parts on the test computer
T=${VM_USER:-user}; V=/srv/vm; S=/home/claude/os/src; L=$V/usr/local/libexec/pharos; X=$V/usr/share/gnome-shell/extensions; U=$V/etc/systemd
rm -rf $X/login@pharos $V/usr/share/plymouth/themes/pharos $L $V/usr/share/pharos $V/home/$T/.local/share/gnome-shell/extensions/* $V/home/$T/.local/share/icons/*
rm -f $U/system/pharos-* $U/system/*.wants/pharos-*; mkdir -p $L $V/usr/share/pharos/curtain $V/home/$T/.local/share/icons
cp -r $S/system/login@pharos $X/; cp -r $S/system/plymouth $V/usr/share/plymouth/themes/pharos; cp -r $S/desktop@pharos $V/home/$T/.local/share/gnome-shell/extensions/; cp -r $S/icons/PharOS $V/home/$T/.local/share/icons/
for f in refresh prepare preload bridge plymouth; do install -m755 $S/system/boot/$f $L/; done; install -m755 $S/system/keys/pharos-keys.x86_64 $L/pharos-keys
install -m644 $S/system/boot/{dark.png,backdrop.js,curtain.js} $V/usr/share/pharos/; mkdir -p $V/usr/share/backgrounds/pharos; cp $S/backgrounds/* $V/usr/share/backgrounds/pharos/
G=/usr/lib/gnome-shell/libshell-51.so; chroot $V gjs /usr/share/pharos/curtain.js $G /usr/share/pharos/curtain/layout.js; echo $G > $V/usr/share/pharos/curtain/source; touch -r $V$G $V/usr/share/pharos/curtain/.stamp
rm -rf $U/user/org.gnome.Shell@*; for m in gdm user ubuntu; do mkdir -p $U/user/org.gnome.Shell@$m.service.d; a=user; [ $m = gdm ] && a=gdm; printf "[Service]\nExecStartPre=-/usr/local/libexec/pharos/prepare $a\nEnvironmentFile=-%%t/pharos-curtain.env\n" > $U/user/org.gnome.Shell@$m.service.d/90-pharos.conf; done
printf '[Service]\nEnvironment=PATH=/usr/local/libexec/pharos:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin\n' > $U/system/gdm.service.d/90-pharos.conf
mkdir -p $U/system/{graphical,multi-user}.target.wants; install -m644 $S/system/boot/pharos-bridge.service $S/system/keys/pharos-keys.service $U/system/; ln -sf ../pharos-bridge.service $U/system/graphical.target.wants/; ln -sf ../pharos-keys.service $U/system/multi-user.target.wants/
printf "[org/gnome/shell]\nenabled-extensions=['login@pharos']\ndisable-user-extensions=false\n" > $V/etc/dconf/db/gdm.d/90-pharos
{ printf "[org/gnome/shell]\nenabled-extensions=['login@pharos','desktop@pharos']\ndisable-user-extensions=false\nwelcome-dialog-last-shown-version='99'\n[org/gnome/desktop/interface]\ncolor-scheme='prefer-dark'\nicon-theme='PharOS'\n[org/gnome/desktop/background]\npicture-uri-dark='file:///usr/share/backgrounds/pharos/pharos-dark.jpg'\npicture-uri='file:///usr/share/backgrounds/pharos/pharos-light.jpg'\n"
bash $S/settings.sh | grep "^org.gnome.shell.keybindings\|^org.gnome.desktop.wm\|^org.gnome.mutter" | while read -r s k v; do echo "[${s//.//}]"; echo "$k=${v/#[]/@as []}"; done; } > $V/etc/dconf/db/local.d/10
rm -f $V/etc/pharos-yavas; touch $V/etc/pharos-slow; echo pharos > $V/etc/hostname; chroot $V dconf update; chroot $V chown -R $T:$T /home/$T/.local; chroot $V update-initramfs -u 2>&1 | tail -1
