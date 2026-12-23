#!/bin/bash
# The steps of an update. The system has checked and opened this disc (system/update/update) and
# starts this file as root, so everything from here on is decided by the new version.
set -eu; src="$(cd "$(dirname "$0")" && pwd)"
IFS=: read -r user _ _ _ _ home _ < <(getent passwd "$PKEXEC_UID")
runuser -u "$user" -- env HOME="$home" USER="$user" XDG_RUNTIME_DIR="/run/user/$PKEXEC_UID" \
  DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$PKEXEC_UID/bus" bash "$src/install.sh" desktop
bash "$src/system/install-system.sh" "${LANG:-C.UTF-8}"
