# ZeroPoint Remote MCP

Private, self-hosted remote MCP gateway for explicitly enrolled computers. Uses independent native ZeroPoint workspace, process, document and administration backends. No third-party remote desktop service or monthly call quota is required.

**Status: 0.9.0-rc.1 release candidate (not production-verified), not production-verified.** Do not expose it publicly until integration and security tests pass. No device has been enrolled by this repository.

## Architecture

AI client -> HTTPS /mcp -> ZeroPoint gateway -> authenticated outbound WSS /device -> native ZeroPoint agent -> explicitly enabled local backend.

Each device has a unique ID and random token. Tools are discovered from the local engine and namespaced, e.g. h3x__read_file. Agent processes remain running across network reconnects. The agent runs visibly with the launching user's privileges and stops on Ctrl+C. Commands are never replayed automatically.

## Setup

See [Deployment guide](docs/DEPLOYMENT.md) for Docker Compose, Windows, Linux, experimental Termux and ChatGPT OAuth prerequisites. The [release acceptance checklist](docs/RELEASE-GATE.md) separates CI validation from production validation.

Requires Node.js >=22.12, a trusted TLS reverse proxy, and a private network or appropriately secured public host. Run npm ci on a fresh checkout after reviewing the committed dependency locks. The Docker gateway uses a separate minimal locked dependency manifest. Generate each secret separately using node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))". Never commit secrets.

Gateway: run node scripts/setup-gateway.mjs https://YOUR-HOST docker (or native) to generate a private .env with separate random tokens, managed enrollment and persistent counters; alternatively copy .env.example to .env and configure it manually. Review the settings, configure Caddy or another TLS reverse proxy using Caddyfile.example, then run node --env-file=.env src/gateway.mjs. Bind to loopback unless using a separately secured container network.

Agent: create a private .env.agent containing ZP_DEVICE_ID, ZP_DEVICE_TOKEN, ZP_GATEWAY, ZP_PORTABLE_WORKSPACE (an existing dedicated directory) and ZP_ALLOWED_TOOLS (comma-separated native tool names). Start node --env-file=.env.agent src/agent.mjs. Default mode is read-only. Example allowlist: read_file,list_directory,get_file_info. ZP_PORTABLE_MODE=write and ZP_PORTABLE_DIAGNOSTICS=enabled are separate explicit controls; the allowlist cannot expand the local mode. Native administration, desktop and job capabilities use the separately configured admin agent, see [Deployment guide](docs/DEPLOYMENT.md). Existing agents must be migrated to native tool names and relative workspace paths; old command and document schemas are not compatible.

Client: connect a Streamable HTTP MCP client to https://YOUR-HOST/mcp, with Authorization: Bearer YOUR_CLIENT_TOKEN if supported. OAuth clients can use an external identity provider with JWT access tokens: set issuer, JWKS, audience and the exact owner subject in ZP_OAUTH_OWNER_SUB; grant the zeropoint:access scope only to the owner. The gateway publishes OAuth protected-resource metadata. An external authorization server must implement the client's registration/authorization requirements (including PKCE). ChatGPT custom connector compatibility and account eligibility have not been tested.

## Self-hosted identity provider

The optional [Keycloak and PostgreSQL stack](docs/OAUTH.md) provides an independently hosted OAuth authorization server. The realm generator configures an exact HTTPS callback, PKCE S256, user consent, audience mapping and short-lived access tokens. The gateway additionally supports binding access to a specific OAuth client and token type. The operator must select reviewed image versions and configure the owner and MFA. The RC includes a real identity-provider CI fixture; actual ChatGPT connection and operator deployment remain unverified.

## Local enrollment helper

On the gateway's local checkout run:

    node scripts/enroll.mjs add h3x https://mcp.example.com
    node scripts/enroll.mjs add cachyos https://mcp.example.com

The helper generates separate random credentials and private agent environment files. The default allowlist is read-only. Merge the generated .devices.local.json registry into ZP_DEVICES in the gateway environment (preserve any manually enrolled devices), then restart the gateway. Transfer only the matching .env.agent.DEVICE_ID file securely to its owner-operated device. Use node --env-file=.env.agent.DEVICE_ID src/agent.mjs to connect. Revoke with node scripts/enroll.mjs revoke DEVICE_ID, update the gateway environment and restart. This is local explicit enrollment, not browser-based OAuth device authorization. Never commit the generated credentials.

## Managed device pairing (optional)

Set ZP_ADMIN_TOKEN to a distinct random 32-byte hex secret and ZP_ENROLLMENT_FILE to a writable registry file in a private directory. For Compose use /app/state/registry.json (persistent named volume). For a direct gateway launch create the directory first. Static devices may be empty (ZP_DEVICES={}) in this mode. Keep the admin token out of MCP clients.

Open the dashboard using the admin token, enter a device ID, and issue a single-use pairing code (valid five minutes). On the intended device run node scripts/pair.mjs https://YOUR-HOST DEVICE_ID and paste the code when prompted. Review the generated read-only allowlist before starting the agent. Pairing is explicit and owner-approved; the admin can revoke managed devices without restarting. Revocation disconnects the relay, but cannot undo previously started local operations. Only hashed managed credentials are persisted at the gateway. Back up the registry securely. Static environment devices still require configuration changes and restart to revoke.

## Device status dashboard

Open the gateway root URL in your browser. Enter the owner client bearer token (or a suitable OAuth access token) to view online devices, last-seen timestamps, discovered tools, active requests and recorded calls. The token stays in page memory, not browser storage. The UI polls every five seconds; an optional separate admin token enables managed enrollment and revocation. Native backends do not start an external stdio engine.

## Operational notes

- Current implementation is single-owner: authorized client tokens can access all enrolled devices. No per-user ACLs, OAuth device authorization flow, session cancellation, or push tool-list notifications yet.
- Refresh the client's tool discovery after connecting a device. All tool names are namespaced; exact third-party tool names and remote account tools are not replicated.
- Native backends enforce their own local scope, policy and OS permissions. Review allowed tools and application profiles before enabling writes or commands.
- 16 concurrent calls per device, 8 MiB messages and bounded timeouts are safeguards, not monthly quotas. Timed-out operations may continue locally; inspect before retrying.
- Audit events log tool name, device, actor, request ID and result status, not arguments or tokens. Static credentials are environment-based; managed device credentials are hashed and persisted. Revoke managed devices through the owner dashboard.
- Linux, Windows and Termux require separate integration tests; native support varies. Do not assume that native document or terminal functions work on every platform.
- Use only for authorized systems. Keep TLS certificate verification enabled. Treat a full-access MCP credential as equivalent to a shell login. Prefer restricted OS accounts, local allowlists and private network access.

## Persistent usage counters

Optionally set ZP_METRICS_FILE=/app/state/metrics.json for Compose, or a file in a private writable directory for direct launch. Aggregate call, returned-result and error counts persist across restarts. No commands, arguments or monthly quota are stored. Calls without replies are counted as calls but not results. Persistence failures are logged and do not replay requests. Without the setting, counters reset on restart.

## Compatibility

See [the parity matrix](docs/PARITY.md) for verified tool families and outstanding gaps. The gateway exposes ping_device for read-only connectivity status; heartbeat responses update last-seen timestamps.

## Tests

Dependency lockfiles were generated by GitHub Actions (run 49153668028), independently checksum-verified and committed. CI uses npm ci and fails the dependency audit on high/critical advisories or audit errors. Container image and lower-severity advisories still require release review.

GitHub Actions runs syntax checks and native Node tests on Windows and Linux, a real trusted WSS and HTTPS fixture, Docker gateway smoke tests, native admin acceptance with isolated X11 input and mandatory indicator, and isolated PDF/DOCX/XLSX round trips and revision-checked edits. Dependency audits remain blocking for high/critical advisories and audit failures. Previous legacy-engine tests have been migrated to native scoped workspace, search and fixed diagnostic equivalents; document tests run in the dedicated document container. Actual platform and production capabilities require separate verification.

## License

ZeroPoint's own code is currently private; no distribution license is granted by this README.
