#!/bin/sh
# ASUS RT-BE92U: restore ONLY the missing VPN-to-LAN rule in the existing WGSF chain.
# This script is sent over authenticated LAN-only SSH from CachyOS.
set -eu
mode=${1:-check}
case "$mode" in check|repair) ;; *) echo "Invalid mode" >&2; exit 2;; esac
fail() { echo "VPN guard: $*" >&2; exit 1; }
[ "$(nvram get wgs1_enable)" = 1 ] || fail "WireGuard disabled; no changes"
[ "$(nvram get wgs1_lanaccess)" = 1 ] || fail "LAN access disabled; no changes"
[ "$(cat /proc/sys/net/ipv4/ip_forward)" = 1 ] || fail "Forwarding disabled; no changes"
ip -4 addr show dev wgs1 | grep -q 'inet 10\.6\.0\.1/32 ' || fail "Unexpected VPN address"
ip -4 addr show dev br0 | grep -q 'inet 192\.168\.50\.1/24 ' || fail "Unexpected LAN address"
ip route get 192.168.50.173 from 10.6.0.2 iif wgs1 | grep -q 'dev br0' || fail "Unexpected outbound route"
ip route get 10.6.0.2 from 192.168.50.173 iif br0 | grep -q 'dev wgs1' || fail "Unexpected return route"
iptables -w 3 -C FORWARD -j WGSF || fail "Firmware forwarding hook absent"
# Respect firmware-generated rules. Do not duplicate them.
if iptables -w 3 -C WGSF -i wgs1 -j ACCEPT 2>/dev/null ||
   iptables -w 3 -C WGSF -i wgs1 -o br0 -s 10.6.0.0/24 -d 192.168.50.0/24 -j ACCEPT 2>/dev/null; then
  echo "VPN guard: existing VPN-to-LAN rule OK"
  exit 0
fi
[ "$mode" = repair ] || fail "Expected VPN-to-LAN rule missing (check only)"
rules=$(iptables -w 3 -S WGSF) || fail "Chain unavailable"
# Only repair a known firmware chain, never add exceptions around explicit or unknown policies.
while IFS= read -r line; do
  case "$line" in
    '-N WGSF'|'-A WGSF -o wgs1 -j ACCEPT'|'') ;;
    *) fail "Unexpected firewall policy; manual review required" ;;
  esac
done <<RULES
$rules
RULES
iptables -w 3 -C FORWARD -j WGSF || fail "Firmware hook changed"
[ "$(nvram get wgs1_lanaccess)" = 1 ] || fail "LAN policy changed"
# Recheck under iptables lock to avoid ordinary duplicate insertions.
if iptables -w 3 -C WGSF -i wgs1 -j ACCEPT 2>/dev/null ||
   iptables -w 3 -C WGSF -i wgs1 -o br0 -s 10.6.0.0/24 -d 192.168.50.0/24 -j ACCEPT 2>/dev/null; then
  echo "VPN guard: firmware already restored rule"
  exit 0
fi
iptables -w 3 -A WGSF -i wgs1 -o br0 -s 10.6.0.0/24 -d 192.168.50.0/24 -j ACCEPT
iptables -w 3 -C WGSF -i wgs1 -o br0 -s 10.6.0.0/24 -d 192.168.50.0/24 -j ACCEPT
echo "VPN guard: restored scoped VPN-to-LAN rule"
