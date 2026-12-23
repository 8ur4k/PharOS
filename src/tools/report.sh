#!/bin/bash
# Reads only: the security settings and the state of the PharOS parts.
export LC_ALL=C.UTF-8 PATH=/usr/sbin:/usr/bin:$PATH
o="$(mktemp -d)/pharos-report.txt"; g() { gsettings get "$@" 2>/dev/null; }
prop() { busctl get-property org.freedesktop.Accounts /org/freedesktop/Accounts/User$(id -u) org.freedesktop.Accounts.User "$1" 2>&1; }
{
echo "PASSWORD mode=$(prop PasswordMode) (0 set, 2 none)   AUTOLOGIN $(prop AutomaticLogin)"
echo "SELINUX $(getenforce)   FIREWALL $(systemctl is-active firewalld) zone=$(firewall-cmd --get-default-zone 2>/dev/null)   HOST $(hostname)"
echo "SSH $(systemctl is-enabled sshd 2>&1)/$(systemctl is-active sshd)   REMOTE DESKTOP $(systemctl --user is-active gnome-remote-desktop)"
echo "LOCK enabled=$(g org.gnome.desktop.screensaver lock-enabled) idle=$(g org.gnome.desktop.session idle-delay)"
echo "LISTENING $(ss -H -ltun | awk '{print $1":"$5}' | sort -u | grep -v '127\.\|\[::1\]' | tr '\n' ' ')"
echo "SERVICES $(for u in refresh bridge preload keys; do echo -n "$u=$(systemctl is-enabled pharos-$u 2>&1)/$(systemctl show -p Result --value pharos-$u)/$(systemctl is-active pharos-$u) "; done) failed=$(systemctl --failed --no-legend | awk '{print $2}' | tr '\n' ' ') $(systemctl --user --failed --no-legend | awk '{print $2}' | tr '\n' ' ')"
echo "OS $(grep -E '^(PRETTY_NAME|VERSION_ID|ID)=' /etc/os-release | tr '\n' ' ') FOCUS $(cat /run/pharos/focus)"
echo "KEYBOARDS $(grep -E '^N: Name=' /proc/bus/input/devices | cut -d'"' -f2 | tr '\n' ',')"
echo "WRITABLE BY OTHERS: $(find /usr/share/pharos /usr/local/share/pharos /usr/local/libexec /usr/share/gnome-shell/extensions/login@pharos /etc/systemd/system/gdm.service.d /etc/systemd/user \( -perm -o+w -o ! -user root \) ! -type l 2>/dev/null | head | tr '\n' ' ')"
echo "INSTALL $(tail -1 /usr/local/share/pharos/install.log) $(grep WARNING /usr/local/share/pharos/install.log)"
echo "PLACES $(for d in ~/.local/share/gnome-shell/extensions ~/.local/share/icons ~/.local/share/applications ~/.local/share/pharos ~/.cache/pharos /usr/share/gnome-shell/extensions /usr/share/pharos /usr/local/share/pharos /usr/local/libexec /etc/systemd/system /etc/systemd/user-environment-generators; do echo -n "$d: $(ls -m "$d" 2>/dev/null | tr '\n' ' ')| "; done)"
echo "EXTENSIONS"; gnome-extensions list --details 2>/dev/null | grep -E "@pharos|State|Version" | paste - - - - | grep pharos | cut -c1-160
echo "START"; journalctl -q -b --no-pager -o short-monotonic 2>/dev/null | grep "PharOS: " | sed -E "s/^\[ *([0-9.]+)\].*(PharOS: )/  \1  /" | tail -14
echo "ERRORS"; journalctl -q -b --no-pager -o cat 2>/dev/null | grep -iE "@pharos|pharos-|JS ERROR|TypeError|avc: +denied|St-CRITICAL|Gjs-CRITICAL" | grep -viE "Started|Finished|Starting|Deactivated|Consumed|install-system|COMMAND|SERVICE_ST|PharOS: " | sort | uniq -c | sort -rn | cut -c1-220 | head -20
} > "$o" 2>&1
setsid -f gio open "$o" >/dev/null 2>&1; sleep 600
