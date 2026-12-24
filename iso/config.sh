#!/bin/bash
# Runs inside the new system while kiwi makes the installation disc.
set -euxo pipefail
setsebool -P selinuxuser_execmod 1
echo uninitialized > /etc/machine-id; rm -f /var/lib/systemd/random-seed
printf 'GRUB_DEFAULT=saved\nGRUB_DISABLE_SUBMENU=true\nGRUB_DISABLE_RECOVERY=true\n' >> /etc/default/grub
passwd -d root; passwd -l root
echo 'livesys_session="gnome"' > /etc/sysconfig/livesys
systemctl set-default graphical.target

LANG=C.UTF-8 bash /pharos/update.sh
rm -r /pharos /var/log/pharos.log

install -m644 /installed.ks /usr/share/anaconda/post-scripts/90-pharos.ks; rm /installed.ks
# the disc starts with an initial system of its own, and an installed computer gets a new one
rm -f /boot/initramfs-* /boot/*rescue*
touch -r /usr /etc/.updated /var/.updated
