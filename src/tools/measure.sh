#!/bin/bash
# Opens a few apps and times the frames of the desktop meanwhile. Reads and opens only.
t="$XDG_RUNTIME_DIR/pharos-trace"; o="$(mktemp -d)/measure.txt"; tmp="$(mktemp -d)"
go() { echo "$1" > "$t"; shift; sleep 0.8; "$@" >/dev/null 2>&1 & local p=$!; sleep 6; kill $p 2>/dev/null; sleep 1.5; }
for n in 1 2; do
  go "nothing" true
  go "calculator" gnome-calculator
  go "text editor" gnome-text-editor --standalone --new-window
  go "firefox" firefox --no-remote --profile "$tmp"
done
{ journalctl -b --no-pager -o cat | grep "PharOS: trace" | tail -8; echo; ls -la /usr/lib64/firefox/browser/defaults/preferences ~/.config/mozilla/firefox/*/chrome; cat ~/.config/mozilla/firefox/*/chrome/userChrome.css; } > "$o" 2>&1
rm -rf "$tmp"
setsid -f gio open "$o" >/dev/null 2>&1; sleep 2
