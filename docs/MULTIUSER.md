# Multiuser onboarding

One gateway serves all tenants. Existing device tools are reused; tenant membership controls visibility and invocation. Never assign the same device to multiple tenants.

## Administrator

1. Configure persistent `ZP_TENANT_FILE` and optional Keycloak provisioning variables using `.env.example`.
2. In the administrator dashboard create a username, tenant ID and unique device ID.
3. Confirm assignment before activating the disabled identity. Generate a temporary password and deliver it securely to the user.
4. Generate a short-lived enrollment code for the assigned device.

## User

Run `node scripts/install-client.mjs` from a verified release checkout and follow the prompts. Use the existing gateway HTTPS URL and enrollment code. Connect the existing MCP endpoint using the assigned identity. No separate public server or certificate is needed on the client.

## Release verification

Run `npm run check` and `npm test`. Validate Docker Compose, build the gateway, verify persistent state across restart, and test two distinct authenticated sessions for reciprocal device and tool isolation. Verify actual Keycloak provisioning and login before enabling it in production. Test installers on each supported platform. Review repository contents and history for secrets before publication.
