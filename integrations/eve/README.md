# EVE H3X migration to ZeroPoint

Production cutover verified 2026-12-17. This integration is a deployment snapshot for the existing EVE installation, not an independent EVE distribution. Preserve the existing EVE database, local API, engine candidate and project files.

- Install the two Python modules into the existing EVE runtime and apply legacy-cutover.patch after checking the original source revision.
- Install zeropoint-desktop-once.ps1 under the existing Windows EVE work directory. Its project-specific paths and existing engine candidate are prerequisites.
- Register a fixed H3X profile named eve-desktop-dispatch in the authorized local agent policy: powershell.exe -NoProfile -NonInteractive -File <absolute EVE work directory>\zeropoint-desktop-once.ps1, timeout 120000 ms. Authorization remains scoped to the existing h3x__run_profile grant and must not expose arbitrary SYSTEM execution. Keep the desktop agent in the interactive user's session.
- Install the systemd user unit and timer under ~/.config/systemd/user; daemon-reload, enable --now the timer, and restart EVE Core only when idle.
- Verify profile idle response, a real EVE queue file operation with hash readback, and gateway continuity before removing legacy RDC. Remove only RDC's verified installation and registration, not generic local MCP support or other apps.

Verified live: EVE H3X diagnosis and telemetry, fixed SYSTEM diagnostics, profile idle, EVE Core HTTP 200, active dispatcher timer, two successful empty desktop TXT operations with SHA-256 readback (one after RDC removal), RDC process count zero, legacy runner removal, Windows startup shortcut present and gateway continuously running during cutover. The test documents were temporary. No Windows reboot, full Premiere/engine workflow, maximum-duration job, or arbitrary Windows terminal feature was verified. Scoped profile invocation is not a general SYSTEM shell.

No credentials, pairing state, databases or logs are included.
