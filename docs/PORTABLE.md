# P061 portable native agent

Candidate 0.5 adds a portable launcher for Windows, Linux and experimental Android/Termux, using the existing native workspace and relay. Build on a trusted checkout:

    node scripts/prepare-native.mjs NEW_DIRECTORY

The target must not exist. The staged folder contains only the required native source files, minimal gateway package/lock, checksums and a disposable workspace fixture. It contains no deployment secrets. Transfer it using a trusted channel, install dependencies from the locked manifest with npm ci --omit=dev --ignore-scripts --no-audit --no-fund, and review npm audit --omit=dev before launch. The root legacy engine is not installed.

Enroll a distinct device using the existing owner-operated local enrollment script on the gateway host. Transfer only that device's credential file securely to the bundle as .env. Keep it private; Windows requires a private NTFS user directory and appropriate ACLs; Termux must use its app-private home, not shared Android storage. Never paste the token into chat or put it in Git. Start visibly as a normal non-administrator account:

    node --env-file=.env src/portable-agent.mjs

Default: eight read-only tools (seven workspace reads plus portable_info). Explicit local settings ZP_PORTABLE_MODE=write and ZP_PORTABLE_DIAGNOSTICS=enabled opt into create/revision-checked writes and fixed diagnostic subprocesses respectively. Both enabled yields 18 tools. These settings are local operator decisions, not remote tool arguments.

Only the bundle's dedicated workspace directory is exposed. Do not mount or link sensitive data into it; it must not be modified by untrusted concurrent local processes. Unlike the Linux Docker agent, this launcher is not OS-level container isolation. No arbitrary shell, full-host filesystem, GUI, Android accessibility, shared storage, persistence/autostart or elevated permissions are provided. Termux actual device compatibility, Android process lifetime and Windows live connection must be verified separately; Windows CI alone is not device acceptance.

Stop the visible agent with Ctrl+C. Revoke its pairing at the gateway if the device or token is lost. No need to modify OAuth client configuration for additional devices.
