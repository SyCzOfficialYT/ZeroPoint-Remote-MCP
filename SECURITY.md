# Security and production release policy

ZeroPoint grants remote access to explicitly enrolled owner-operated devices. Treat MCP access as equivalent to the local permissions of the enabled tools. Use a separate low-privilege OS account, reviewed tool allowlists, TLS, owner MFA, and separate administrator/client/device secrets. Never expose the gateway's internal HTTP port or the identity database. Stop the visible agent or revoke a managed device to disconnect. Revocation does not undo already started commands.

## Dependency audit findings (2026-12-13)

GitHub Actions run 49153917541, audit job 151206911245, reported zero npm advisories for the separate gateway dependency tree. The local Desktop Commander 0.3.6 tree reported ten vulnerabilities: six moderate, four high. The report identifies transitive unzipper 0.10.14 (GHSA-2756-j7rr-9464), nested zod 3.25.76 (GHSA-mrhx-c7xc-m3w5), legacy glob (GHSA-c6wh-w8c3-cv3g) and uuid 8.3.2 (GHSA-w5hq-g745-h8pq). npm reported no automatic fix.

Release is blocked. Do not ignore the audit, run a forced incompatible major-version override, or assume a dependency is safe because it is local. Review patched upstream releases or replace the affected dependencies with independently tested alternatives. Until remediation and fresh tests, do not use the affected document engine for untrusted files.

The gateway and agent additionally bound forwarded argument depth, collection size and total nodes. This is defense in depth, not remediation of the advisories. The 8 MiB transport frame limit and concurrency cap remain. There is no monthly request quota.

## Remaining verification

Review the exact locked npm and container dependencies, actual production configuration and real client connection before releasing. Report issues privately to the repository owner without including credentials. See docs/RELEASE-GATE.md.
