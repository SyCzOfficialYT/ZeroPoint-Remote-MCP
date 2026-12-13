# Release acceptance criteria

A green CI run is necessary but does not prove real production readiness. Do not tag 1.0.0 as stable until the exact candidate revision and actual intended deployment satisfy the gates below.

## Automated gates

- [x] Prior v0.8.0 Windows, Linux and Docker CI passed (run 49152874686).
- [x] Prior real-agent read-only WSS/HTTPS, reconnect, TLS rejection, managed pairing and revocation tests passed.
- [x] Prior local file lifecycle and interactive stdin/output fixtures passed.
- [x] Filename/content search pagination passed on Windows and Linux in run 49153088274; document initialization race failed the overall run and was addressed.
- [x] Windows and Linux including XLSX and DOCX round trips, PDF text extraction and filename/content search pagination passed in run 49154208266; latest revision must still pass.
- [x] Keycloak/PostgreSQL login, consent, S256 PKCE exchange, code replay rejection and JWT-authenticated MCP requests passed in run 49155267381 after explicit subject mapping. Owner validation remains mandatory.
- [x] Native workspace lifecycle, permission modes, revision checks and path rejection passed on Linux and Windows in run 49169978699. Docker and identity jobs passed; legacy engine audit remains blocked.
- [x] P059 separate native document image: network-disabled PDF, DOCX and XLSX creation/read round trips and rejection tests passed in CI run 49173175035. Operator reported local container acceptance at revision 73553ae.
- [ ] Review Debian/Python dependencies and separate parser network isolation before untrusted-document use. Existing document modification, OCR and full-fidelity rendering remain open.
- [x] Root and minimal gateway dependency lockfiles generated and SHA-256 checked (run 49153668028).
- [ ] BLOCKED: locked dependency audit run 49153917541 reports 0 gateway advisories but 10 upstream-engine advisories (4 high). See [SECURITY.md](../SECURITY.md). No automatic remediation is available; review/replace affected dependencies before release.
- [ ] Review remaining compatibility gaps listed in PARITY.md.

## Deployment gates (must be verified outside GitHub CI)

- [x] Operator-reported NAS-to-gateway SSH forwarding, local HTTPS reverse proxy with publicly trusted hostname certificate, DNS resolution of intended hostnames, health HTTP 200 and anonymous status HTTP 401 (2026-12-13). Test port only; no external reachability or OAuth asserted.
- [x] Operator-reported final HTTPS port 443 local NAS tests: gateway health, protected resource metadata, HTTP 401 with OAuth challenge, identity discovery and JWKS HTTP 200, registration/admin/master paths HTTP 403. Gateway container retrieved two signing keys (2026-12-13).
- [ ] Verify external client reachability, actual OAuth authorization and token exchange; local address override tests do not establish public reachability.
- [x] Operator-reported pinned-image Keycloak 26.6.4 and PostgreSQL 17.12 deployment: schema initialization, OIDC discovery and network SCRAM authentication verified. Local trust rules remain for hardening.
- [x] Operator-reported local identity edge filter: ZeroPoint discovery HTTP 200, administration and master discovery HTTP 403 (2026-12-13). This is a local smoke test, not a complete proxy security assessment.
- [x] Operator-reported NAS identity HTTPS test: ZeroPoint discovery HTTP 200, administration and master discovery HTTP 403. Test port only.
- [x] Operator-reported static confidential OAuth client and exact client-provided redirect registered, owner created with required TOTP enrollment and credentials stored privately. Actual MFA completion and token exchange remain unverified.
- [ ] Review image security, harden database authentication, configure private administration, complete owner MFA and final public identity routing.
- [x] Operator-reported isolated fixture agent local container acceptance: fixed file read succeeded; terminal and arbitrary path arguments rejected (2026-12-13). No upstream desktop engine installed.
- [ ] Enroll each intended device explicitly and verify local allowlists and actual OS permissions.
- [x] Operator-reported local Docker build, healthy gateway, unauthenticated status HTTP 401 and administrator status HTTP 200 on CachyOS (2026-12-13, revision 1a153ff). Local-only smoke test; no public TLS, OAuth or device execution claimed.
- [x] Operator-reported CachyOS managed enrollment acceptance: admin authorization, pairing, redemption, replay denial, persistence after gateway restart and revocation all passed (2026-12-13). No real agent was enrolled.
- [x] Actual ChatGPT list_paired_devices and ping_device calls confirmed enrolled isolated CachyOS probe online, two advertised device tools and fresh heartbeat (2026-12-13).
- [x] Actual ChatGPT tool discovery refreshed; probe_status and read_fixture both succeeded against the isolated CachyOS container (2026-12-13). The exact fixture content was returned.
- [x] Operator-reported native workspace local acceptance and minimal image npm audit passed on CachyOS (2026-12-13, revision b3d1ee8).
- [x] Actual ChatGPT workspace agent acceptance on dedicated disposable mount (2026-12-13): workspace info, directory listing, metadata, multiple-file read, directory and file creation, revision-checked replacement, filename and text search passed. Stale revision, existing-file overwrite and traversal were rejected; final content verified unchanged after rejected mutations.
- [x] Operator-reported native 0.2 local container acceptance: updated single-file text result contract and process lifecycle tests passed (revision 058fff5).
- [x] Actual ChatGPT single-file read with updated text envelope succeeded, including exact fixture content, size and SHA-256 (2026-12-13).
- [x] Actual ChatGPT device inventory and ping confirm isolated diagnostic process agent online with seven advertised tools (2026-12-13).
- [x] Actual ChatGPT diagnostic process acceptance (2026-12-13): all seven process tools called successfully. Diagnostic and interactive echo exited with code 0; dedicated wait fixture terminated with SIGKILL and verified terminated state. Session list confirmed no running test processes. Arbitrary host command execution remains unavailable.
- [x] Actual ChatGPT P059 acceptance: all eight document tools invoked successfully against dedicated fixture mount; PDF, DOCX and XLSX created and read back. Duplicate creation, excess PDF page range and mismatched extension rejected. PDF content verified unchanged. Untrusted-input security review and document editing remain open.
- [ ] Verify harmless read operations through the intended full device agent.
- [x] Actual ChatGPT custom connector tool call list_paired_devices returned an empty JSON array (2026-12-13). The user-connected MCP is reachable; no device was connected. MFA completion and token claims were not independently inspected.
- [ ] Verify safe write and terminal operations only on an authorized fixture; test disconnect/revocation and recovery.
- [x] Operator-reported P060 local recovery test and private infrastructure snapshot completed; Linux, Windows, Docker and identity CI passed in run 49174466471 (legacy dependency audit failed).
- [x] Operator-reported dedicated NAS tunnel account effective SSH configuration: public key authentication, MaxSessions 0, local forwarding restricted to loopback gateway and identity ports, remote forwarding disabled. Host key fingerprint and supervisor script checksum verified.
- [x] Operator-reported P060 controlled test tunnel interruption: supervisor restarted SSH after a two-second retry delay; both alternate loopback forwards restored gateway health and identity HTTP 200. Existing production tunnels retained.
- [x] Operator screenshot shows enabled DSM root boot-triggered tunnel task; operator reported HTTPS gateway health and identity discovery HTTP 200 after migration instructions. Actual ChatGPT inventory returned four online agents, 27 agent tools plus two gateway tools, and probe status succeeded.
- [x] Operator screenshot confirms both migrated reverse proxy destinations (alternate loopback tunnel ports). Actual ChatGPT inventory and read-only smoke tests for all four agents succeeded after migration: probe status, workspace fixture read, process profiles, and document listing.
- [x] Operator reported successful rolling update; actual ChatGPT read-only smoke tests for all four agents succeeded afterward. Container image tags and live watchdog fault recovery were not independently inspected.
- [ ] Verify DSM task after a real reboot, actual installed image revisions, live watchdog recovery, isolated backup restore, patching and production logging.
- [x] Operator-reported Termux native bundle installation and launch; actual ChatGPT inventory and ping confirm android-portable online with eight advertised tools.
- [x] Actual ChatGPT P061 Android end-to-end acceptance: all eight read-only portable tools succeeded on Android ARM64, Node v24.24.0, engine 0.5. Fixture listing, metadata, single/multiple reads, filename and content search verified; diagnostics disabled.
- [ ] Actual Windows enrollment and smoke tests, Android background lifetime and broader capabilities remain open. No full host access or arbitrary shell.
- [ ] P062–P072 integrated native administration candidate: run scripts/accept-admin-batch.sh at exact pinned commit; then separately verify actual approved host targets, live viewer, enrolled devices, optional viewer identities, update/rollback and real Eve integration. See ADMIN-BATCH.md. No production deployment claimed.
- [ ] Confirm remaining usage limits of the chosen AI client/hosting infrastructure. ZeroPoint itself has no monthly call quota.

## Evidence

Record the tested commit SHA, workflow run links, deployment date, platform versions, and operator's production validation. Do not record tokens, passwords, private network details or full command outputs containing secrets in Git.

## Status

Release candidate v0.9.0-rc.1; stable release is blocked by dependency audit, remaining parity tests and deployment validation. The operator has deployed the gateway and identity service; an actual ChatGPT connector call succeeded. An isolated fixture probe has connected successfully and is visible from ChatGPT; its device-specific status and fixture read calls succeeded. It is not the full desktop engine. Do not treat simulated CI infrastructure as production.
