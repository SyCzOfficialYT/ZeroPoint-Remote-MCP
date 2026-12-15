# Deployment guide (development)

Do not expose a gateway until the CI results for your exact revision are green and you have reviewed the trust model. The MCP connection grants access to the allowed tools on every enrolled device. Run agents under a dedicated least-privilege user. No credentials or real hostnames belong in Git.

## 1. Gateway (Linux Docker host)

Clone the private repository using your own authenticated GitHub session. Generate a private .env with node scripts/setup-gateway.mjs https://YOUR-HOST docker, or copy .env.example to .env, set ZP_PUBLIC_URL to your actual HTTPS origin, and generate independent client and device tokens using Node crypto or openssl rand -hex 32. Restrict file access (chmod 600 .env on Unix).

Use the enrollment helper to create device configuration files. Set ZP_DEVICES to the compact JSON map of your enrolled devices. Compose uses a loopback port binding; Caddy or another trusted reverse proxy on the same host terminates HTTPS.

    docker compose config --quiet
    docker compose up -d --build
    docker compose ps
    curl -fsS http://127.0.0.1:8787/health

Configure the example Caddyfile with your domain and DNS record. Verify a valid TLS chain, disable unauthenticated direct access to port 8787, and use the public origin for clients. Do not mount the Docker socket or host filesystem into the gateway. Prefer restricting public exposure to a trusted network or authenticated ingress where supported by your client.

## 2. Native device agent

Supported targets are Linux, Windows and Android/Termux (no macOS). Use a trusted Node.js >=22.12, Git and npm installation. The independent native stack does not install Desktop Commander.

Pair locally with `node scripts/pair.mjs HTTPS_ORIGIN DEVICE_ID`. Then use the managed native bootstrap and foreground supervisor in [LIFECYCLE.md](LIFECYCLE.md), or `node scripts/install-universal.mjs NEW_DIRECTORY portable` for a simple fixed bundle. Use an existing paired credential only on its matching device. On Linux and Termux restrict private files to mode 0600; on Windows use user-only ACLs. Admin, GUI and terminal capabilities require the matching local policy and OS permissions.

Linux, Windows and Termux share the same native JavaScript engine; desktop, shell and process backends depend on the platform. Windows and Android remain unverified on real devices.

## 3. Client connection

For clients supporting static bearer auth, configure Streamable HTTP endpoint https://YOUR-HOST/mcp and the owner token. Never put tokens in URLs.

For ChatGPT custom MCP, availability depends on your plan, client and settings. If the interface offers custom MCP apps with OAuth, configure an external OAuth authorization server before connecting:

- HTTPS issuer and JWKS endpoint; JWT access tokens signed with RS256 or ES256.
- Exact audience matching the configured ZP_OAUTH_AUDIENCE (defaults to the MCP resource URL).
- Exact owner subject in ZP_OAUTH_OWNER_SUB; scope zeropoint:access; access tokens have expiration.
- Authorization code flow with PKCE S256 and the client-provided redirect URI; client registration as required by the client.
- Authorization server discovery and protected-resource discovery reachable from the client.

The gateway is an OAuth resource server, not an authorization server. It validates tokens and advertises protected-resource metadata. Do not enter credentials into a third-party endpoint or set authentication to none. ChatGPT end-to-end authorization is not verified by this guide.

## 4. Validation and rollback

Run node --env-file=.env scripts/check-gateway.mjs for the public HTTPS preflight. Verify gateway health, dashboard authentication, and that only your intended device shows online. Start with a harmless read of a test fixture you own. Review tool allowlists before enabling any write or command tools. Stop the agent to disconnect immediately. Revoke a device by removing its token from ZP_DEVICES and restarting the gateway. If a deployment fails, stop it with docker compose down and check out the last verified revision; retain secrets outside Git. Rotate any suspected compromised token.

GitHub Actions covers the local gateway and mock relay, engine discovery, isolated file read, and a container smoke test; it does not validate real hosts, Termux, public TLS or a live ChatGPT account.
