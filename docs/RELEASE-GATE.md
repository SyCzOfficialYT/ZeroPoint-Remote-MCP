# Release acceptance criteria

A green CI run is necessary but does not prove real production readiness. Do not tag 1.0.0 as stable until the exact candidate revision and actual intended deployment satisfy the gates below.

## Automated gates

- [x] Prior v0.8.0 Windows, Linux and Docker CI passed (run 49152874686).
- [x] Prior real-agent read-only WSS/HTTPS, reconnect, TLS rejection, managed pairing and revocation tests passed.
- [x] Prior local file lifecycle and interactive stdin/output fixtures passed.
- [x] Filename/content search pagination passed on Windows and Linux in run 49153088274; document initialization race failed the overall run and was addressed.
- [x] Windows and Linux including XLSX and DOCX round trips, PDF text extraction and filename/content search pagination passed in run 49154208266; latest revision must still pass.
- [ ] Keycloak/PostgreSQL started and code exchange succeeded (run 49154208266), but the access token lacked sub. Assigning the built-in basic scope corrects the realm configuration; rerun required. Owner validation remains mandatory.
- [ ] PDF creation/modification and additional native document parity tests.
- [x] Root and minimal gateway dependency lockfiles generated and SHA-256 checked (run 49153668028).
- [ ] BLOCKED: locked dependency audit run 49153917541 reports 0 gateway advisories but 10 upstream-engine advisories (4 high). See [SECURITY.md](../SECURITY.md). No automatic remediation is available; review/replace affected dependencies before release.
- [ ] Review remaining compatibility gaps listed in PARITY.md.

## Deployment gates (must be verified outside GitHub CI)

- [ ] Configure actual operator-owned HTTPS gateway and identity endpoints, DNS and TLS.
- [ ] Set reviewed identity/database images, private credentials and owner MFA.
- [ ] Enroll each intended device explicitly and verify local allowlists and actual OS permissions.
- [ ] Run gateway preflight, then verify harmless read operations through the enrolled device.
- [ ] Verify actual ChatGPT custom connector eligibility, discovery, OAuth callback, consent and tool calls on the intended account.
- [ ] Verify safe write and terminal operations only on an authorized fixture; test disconnect/revocation and recovery.
- [ ] Verify persistence, backups, rollback, patching, and production logging.
- [ ] Confirm remaining usage limits of the chosen AI client/hosting infrastructure. ZeroPoint itself has no monthly call quota.

## Evidence

Record the tested commit SHA, workflow run links, deployment date, platform versions, and operator's production validation. Do not record tokens, passwords, private network details or full command outputs containing secrets in Git.

## Status

Release candidate v0.9.0-rc.1; stable release is blocked by dependency audit, remaining integration tests and deployment validation. No actual user device, public endpoint or ChatGPT account has been connected by this repository. Do not treat simulated CI infrastructure as production.
