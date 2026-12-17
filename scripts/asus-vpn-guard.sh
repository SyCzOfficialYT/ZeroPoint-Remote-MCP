#!/bin/sh
# LAN-only SSH; private key and known_hosts are local and never committed.
set -eu
mode=${1:-check}
case "$mode" in check|repair) ;; *) exit 2;; esac
: "${ZP_ROUTER_USER:?set ZP_ROUTER_USER}"
: "${ZP_ROUTER_HOST:?set ZP_ROUTER_HOST}"
: "${ZP_ROUTER_KEY:?set ZP_ROUTER_KEY}"
: "${ZP_ROUTER_KNOWN_HOSTS:?set ZP_ROUTER_KNOWN_HOSTS}"
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
output=$(timeout 25 ssh -T -o BatchMode=yes -o ConnectTimeout=5 -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$ZP_ROUTER_KNOWN_HOSTS" \
  -i "$ZP_ROUTER_KEY" -l "$ZP_ROUTER_USER" -- "$ZP_ROUTER_HOST" "/bin/sh -s -- $mode" < "$dir/asus-vpn-guard-router.sh" 2>&1) || { printf '%s\n' "$output" >&2; exit 1; }
printf '%s\n' "$output"
printf '%s\n' "$output" | grep -Eq '^VPN guard: (existing VPN-to-LAN rule OK|firmware already restored rule|restored scoped VPN-to-LAN rule)$'
