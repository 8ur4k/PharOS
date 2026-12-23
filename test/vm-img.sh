V=/srv/vm; umount -l $V/proc $V/dev $V/sys 2>/dev/null; rm -f /srv/disk.img; rm -rf $V/tmp/* $V/var/cache/apt/archives/*.deb
truncate -s 7G /srv/disk.img; mkfs.ext4 -q -F -d $V /srv/disk.img && ls -lh /srv/disk.img
mount -t proc proc $V/proc; mount --bind /dev $V/dev; mount --bind /sys $V/sys
