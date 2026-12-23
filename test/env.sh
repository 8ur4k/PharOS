R=/srv/g51; mountpoint -q $R/proc || mount -t proc proc $R/proc; mountpoint -q $R/dev || mount --bind /dev $R/dev; mountpoint -q $R/sys || mount --bind /sys $R/sys; mountpoint -q $R/run || mount -t tmpfs tmpfs $R/run
mkdir -p $R/run/dbus; pgrep -f root/sys.conf >/dev/null || { rm -f $R/run/dbus/*; chroot $R dbus-daemon --config-file=/root/sys.conf --fork; }; sleep 1
pgrep -f logind.py >/dev/null || (setsid chroot $R python3 /root/logind.py >/tmp/logind.log 2>&1 &); sleep 1
