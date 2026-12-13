#!/bin/sh
# Foreground supervisor for the two ZeroPoint loopback forwards.
# Run under a dedicated operator account or DSM boot task after manual verification.
set -eu
[ "$#" -eq 5 ] || { echo "Usage: $0 user@host identity_file known_hosts gateway_local_port auth_local_port" >&2; exit 64; }
target=$1
key=$2
known=$3
gateway_port=$4
auth_port=$5
case "$target" in -*|*[!a-zA-Z0-9._@-]*|'' ) echo "Invalid SSH target" >&2; exit 64;; esac
for port in "$gateway_port" "$auth_port"; do
  case "$port" in ''|*[!0-9]*) exit 64;; esac
  [ "$port" -ge 1024 ] && [ "$port" -le 65535 ] || exit 64
done
[ "$gateway_port" != "$auth_port" ] || exit 64
[ -f "$key" ] && [ -f "$known" ] || { echo "SSH key or pinned host keys missing" >&2; exit 66; }
child=''
sleep_pid=''
stop() {
  trap '' INT TERM HUP
  if [ -n "$child" ]; then kill "$child" 2>/dev/null || :; wait "$child" 2>/dev/null || :; fi
  if [ -n "$sleep_pid" ]; then kill "$sleep_pid" 2>/dev/null || :; wait "$sleep_pid" 2>/dev/null || :; fi
  exit 0
}
trap stop INT TERM HUP
delay=2
while :; do
  started=$(date +%s)
  ssh -F /dev/null -NT \
    -o BatchMode=yes -o IdentitiesOnly=yes \
    -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$known" \
    -o GlobalKnownHostsFile=/dev/null \
    -o ExitOnForwardFailure=yes -o ConnectTimeout=10 \
    -o ServerAliveInterval=20 -o ServerAliveCountMax=3 \
    -o ForwardAgent=no -o ForwardX11=no \
    -i "$key" \
    -L "127.0.0.1:$gateway_port:127.0.0.1:8787" \
    -L "127.0.0.1:$auth_port:127.0.0.1:8790" \
    "$target" &
  child=$!
  echo "ZeroPoint SSH forwarding started (PID $child)"
  if wait "$child"; then status=0; else status=$?; fi
  child=''
  ended=$(date +%s)
  if [ "$((ended-started))" -ge 60 ]; then delay=2; fi
  echo "ZeroPoint SSH forwarding exited ($status); retry in $delay seconds" >&2
  sleep "$delay" & sleep_pid=$!
  wait "$sleep_pid" || :
  sleep_pid=''
  delay=$((delay*2))
  [ "$delay" -le 60 ] || delay=60
done
