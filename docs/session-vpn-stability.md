# ZeroPoint session and ASUS VPN stability

## Identity
Keycloak realm defaults: 15-minute access tokens, 7-day SSO idle, 30-day absolute SSO maximum. Client session limits inherit the realm defaults. Refresh rotation and zero reuse remain enabled; MFA policy is unchanged. For an existing installation, use the Keycloak admin CLI/API to read and back up the realm values before updating the three timeouts. Updating the import JSON alone does not migrate an existing realm. Previously expired tokens still need one fresh login. Longer sessions reduce login frequency but increase the window for a stolen session; revoke sessions immediately if compromise is suspected.

## ASUS RT-BE92U
The guard is appliance-specific: wgs1 (10.6.0.1/32) to br0 (192.168.50.1/24). It requires an authorized LAN-only SSH key and pinned known_hosts, stored outside Git. Run scripts/asus-vpn-guard.sh check with ZP_ROUTER_USER, ZP_ROUTER_HOST, ZP_ROUTER_KEY and ZP_ROUTER_KNOWN_HOSTS configured. Run with repair only after validating the exact topology. It respects the existing firmware-generated ACCEPT rule, and restores a scoped rule only when the expected firmware hook, route and settings are present and the chain contains no unrecognized policy. Return traffic uses the router's existing established/related policy. It never modifies WAN policy, NAT, NVRAM or SSH configuration.

Deploy the two scripts into a root-owned path and run them as the dedicated local operator account from a systemd timer. A host-side timer is independent of ASUS custom JFFS script support; it can check again after router or firewall reload. If SSH, routes, or firmware policy change, it fails visibly rather than bypassing restrictions. This is a targeted recovery mechanism, not proof of the original intermittent fault.

Disable the timer to stop automatic checks; remove a guard-added rule only if present using its exact scoped specification. Do not remove ASUS-generated rules. Unit and integration tests verify configuration and refresh behavior; real ChatGPT login/refresh and client VPN access require end-to-end testing.
