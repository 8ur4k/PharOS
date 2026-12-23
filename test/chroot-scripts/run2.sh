#!/bin/bash
# usage: run.sh <scheme> <script>
export HOME=/root XDG_RUNTIME_DIR=/tmp/xdg LIBGL_ALWAYS_SOFTWARE=1 XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=GNOME LANG=C.UTF-8 NO_AT_BRIDGE=1 GTK_A11Y=none ADW_DEBUG_COLOR_SCHEME=$1
rm -rf $XDG_RUNTIME_DIR; mkdir -p $XDG_RUNTIME_DIR; chmod 700 $XDG_RUNTIME_DIR
exec dbus-run-session -- bash -c '
gsettings reset org.gnome.shell disabled-extensions; gsettings set org.gnome.shell enabled-extensions "$EXT"
gsettings set org.gnome.shell welcome-dialog-last-shown-version "99"
gsettings set org.gnome.shell favorite-apps "[\"testfox.desktop\",\"org.gnome.Calendar.desktop\",\"org.gnome.Nautilus.desktop\",\"org.gnome.Software.desktop\",\"org.gnome.TextEditor.desktop\",\"org.gnome.Calculator.desktop\"]"
gsettings set org.gnome.desktop.interface icon-theme $([ "$EXT" = "[]" ] && echo Adwaita || echo PharOS)
gsettings set org.gnome.desktop.interface color-scheme '$1'
gsettings set org.gnome.desktop.interface accent-color purple
gsettings set org.gnome.desktop.background picture-uri file:///root/bg/pharos-light.jpg
gsettings set org.gnome.desktop.background picture-uri-dark file:///root/bg/pharos-dark.jpg
gsettings set org.gnome.desktop.wm.preferences button-layout "close,minimize,maximize:"
bash /root/settings.sh | while read -r s k v; do gsettings set "$s" "$k" "$v"; done; gnome-shell --headless --unsafe-mode --virtual-monitor 1920x1012 > /tmp/shell.log 2>&1 &
sleep 9; bash '$2'; cp /tmp/shell.log /tmp/live.log; kill %1; wait %1 2>/dev/null'
