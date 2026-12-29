#!/bin/bash
# Runs inside the new system while kiwi makes the installation disc.
set -euxo pipefail
[ -e /usr/share/locale/tr/LC_MESSAGES/glib20.mo ]        # else the packages came without their translations, see iso.yml
setsebool -P selinuxuser_execmod 1
echo uninitialized > /etc/machine-id; rm -f /var/lib/systemd/random-seed
printf 'GRUB_DEFAULT=saved\nGRUB_DISABLE_SUBMENU=true\nGRUB_DISABLE_RECOVERY=true\n' >> /etc/default/grub
passwd -d root; passwd -l root
echo 'livesys_session="gnome"' > /etc/sysconfig/livesys
systemctl set-default graphical.target

LANG=C.UTF-8 bash /pharos/update.sh
# drivers of NVIDIA, Chrome and all of Flathub can be found in Software
fedora-third-party enable

# the installer and the welcome of the disc wear the look of PharOS
branding=/usr/share/cockpit/branding/fedora-45
install -m644 /disc/installer.css $branding/branding.css
sed 's/#[0-9a-fA-F]\{6\}/#ffffff/g' /pharos/system/logo/pharos-logo-symbolic.svg > $branding/pharos.svg
cd /usr/share/anaconda/gnome
sed -i "s/iconName: 'fedora-logo-icon'/iconName: 'pharos-logo'/" fedora-welcome
sed -i -e 's/Fedora/PharOS/g' -e 's/^Icon=.*/Icon=pharos-logo/' org.fedoraproject.welcome-screen.desktop
sed -i -e 's/^Icon=.*/Icon=pharos-logo/' -e 's/^Name=.*/Name=Install PharOS/' /usr/share/applications/liveinst.desktop

cat /disc/installed.ks >> /usr/share/anaconda/interactive-defaults.ks
rm -r /disc /pharos /var/log/pharos.log
# the disc starts with an initial system of its own, and an installed computer gets a new one
# (without the big graphics drivers, which follow from the disc a moment later)
echo '[ -d /run/systemd/system ] || omit_drivers+=" amdgpu i915 nouveau radeon xe "' > /etc/dracut.conf.d/90-disc.conf
rm -f /boot/initramfs-* /boot/*rescue*
touch -r /usr /etc/.updated /var/.updated
