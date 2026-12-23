# run.sh <script in chroot> [dark|light]
bash /home/claude/os/test/build.sh; bash /home/claude/pg/env.sh; rm -f /srv/g51/tmp/n*.png
timeout ${T:-170} chroot /srv/g51 env EXT="['desktop@pharos']" /root/run2.sh prefer-${2:-dark} /root/$1 2>&1 | grep -v "dbus-daemon\|GResource\|WARN\|^$"
grep -E "JS ERROR|CRITICAL|hader|desktop@pharos" -A5 /srv/g51/tmp/live.log | head -${3:-50}
