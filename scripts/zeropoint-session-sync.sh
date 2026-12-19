#!/usr/bin/bash
set -euo pipefail

if [[ -n "${WAYLAND_DISPLAY:-}" ]]; then
    export XDG_SESSION_TYPE=wayland
elif [[ -n "${DISPLAY:-}" ]]; then
    export XDG_SESSION_TYPE=x11
else
    exit 0
fi

vars=(XDG_SESSION_TYPE)

for key in DISPLAY WAYLAND_DISPLAY XAUTHORITY \
    XDG_RUNTIME_DIR XDG_CURRENT_DESKTOP \
    DBUS_SESSION_BUS_ADDRESS; do
    if [[ -n "${!key:-}" ]]; then
        vars+=("$key")
    fi
done

systemctl --user import-environment "${vars[@]}"
systemctl --user try-restart zeropoint-native-admin.service

logger -t zeropoint-session-sync \
    "Desktop environment synchronized: $XDG_SESSION_TYPE"
