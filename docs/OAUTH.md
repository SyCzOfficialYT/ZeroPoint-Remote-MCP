# Self-hosted OAuth (development)

ZeroPoint can use an independently hosted Keycloak identity provider with PostgreSQL. There is no dependency on the Desktop Commander cloud. Keycloak is an optional additional service, not a component of the local device agent. No identity server or real credentials have been deployed by this repository.

## Prepare

Use a supported, security-patched Keycloak container tag or reviewed immutable digest and PostgreSQL 17 image. Select versions explicitly in a private copy of .env.auth.example named .env.auth. This example does not select a Keycloak version on your behalf. Generate distinct high-entropy database and bootstrap admin credentials. Restrict .env.auth permissions and keep it outside version control.

Choose separate HTTPS origins for the gateway and identity service. The examples below use mcp.example.com and auth.example.com. Obtain the actual OAuth callback URI from the intended client; never guess it or allow wildcard redirects.

Generate the realm import from the repository root:

    node scripts/identity-config.mjs https://mcp.example.com/mcp chatgpt https://CLIENT-EXACT-CALLBACK.example/callback confidential

Replace the example callback with the exact URI supplied by the OAuth client. Choose public instead of confidential only if the client requires a public PKCE client. The generated import contains no users or passwords; it is ignored by Git. It disables self-registration, implicit and password grants, requires S256 PKCE and consent, and adds a resource audience to access tokens only. The built-in Keycloak basic client scope is required for the stable subject claim (sub). For existing realms, assign basic as a default client scope in the admin console and verify the subject; do not disable owner validation. The import directory must be readable by the container user; the generated realm contains no credentials. Imports apply on initial realm creation; edit an existing realm through the admin console, not by deleting the database.

## Start identity infrastructure

    docker compose --env-file .env.auth -f compose.auth.yaml config --quiet
    docker compose --env-file .env.auth -f compose.auth.yaml up -d

Set ZP_ID_ORIGIN to the real HTTPS origin without a trailing slash. Reverse proxy to loopback port 8788, terminate TLS, and overwrite incoming X-Forwarded headers at the trusted proxy. Restrict admin console access to a private administration path/network; do not make admin endpoints generally accessible. Do not expose PostgreSQL or the HTTP listener publicly.

Create the intended owner in the zeropoint realm using the private administration interface. Configure a strong password and MFA. Do not grant the owner realm administration privileges for routine MCP access. Record the owner's stable user ID (subject). For confidential clients obtain the client secret from Keycloak's client credentials page and store it only in the intended OAuth client. Remove or rotate bootstrap admin credentials after setup.

## Configure gateway

Set these in the private gateway .env, with actual values:

    ZP_OAUTH_ISSUER=https://auth.example.com/realms/zeropoint
    ZP_OAUTH_JWKS=https://auth.example.com/realms/zeropoint/protocol/openid-connect/certs
    ZP_OAUTH_AUDIENCE=https://mcp.example.com/mcp
    ZP_OAUTH_OWNER_SUB=ACTUAL_OWNER_USER_ID
    ZP_OAUTH_CLIENT_ID=chatgpt
    ZP_OAUTH_TOKEN_TYPE=Bearer

Remove ZP_CLIENT_TOKEN if OAuth-only MCP access is intended. Use an independent ZP_ADMIN_TOKEN for device enrollment. Restart the gateway after changing its configuration.

The OAuth resource metadata endpoint is https://mcp.example.com/.well-known/oauth-protected-resource/mcp. The realm discovery URL is https://auth.example.com/realms/zeropoint/.well-known/openid-configuration. Verify the advertised issuer, authorization endpoint, token endpoint, PKCE support and HTTPS certificates.

## Connect a client

If your ChatGPT account and interface support a custom MCP app with manually registered OAuth clients, provide the real /mcp URL, the actual client ID, secret where required and scope zeropoint:access where supported. Follow the client authorization dialog and approve access as the intended owner. Do not enter the gateway admin token into ChatGPT.

This configuration deliberately does not enable unrestricted dynamic client registration. If your client requires dynamic registration, resource indicators or another OAuth discovery mechanism beyond the configured provider, compatibility must be assessed separately; do not weaken security to force a connection. Exact ChatGPT account eligibility and end-to-end authorization have not been verified.

## Revocation and tests

Device revocation closes the managed device relay immediately. OAuth login sessions can be revoked in Keycloak; previously issued JWT access tokens may remain usable until expiry (configured at five minutes). Disable the owner's gateway configuration and restart for immediate gateway-wide OAuth cutoff if necessary. Token refresh rotation is enabled.

Automated tests cover signed JWT acceptance and rejection, owner/client/audience/scope/type checks and realm configuration generation. The RC adds a disposable Linux CI test with an explicitly listed and registry-verified Keycloak test image (26.6.5, 26.6.4, 26.5.6 or 26.4.7, first published candidate) and PostgreSQL 17, actual realm import, HTTP-form login over trusted TLS, consent, S256 PKCE exchange and JWT-authenticated MCP requests. Its result must be checked separately. The test image tag is not a production security certification. A live ChatGPT account and real deployment still need validation.
