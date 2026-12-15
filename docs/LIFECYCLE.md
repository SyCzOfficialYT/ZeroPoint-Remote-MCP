# Native installation and lifecycle

A single native implementation is used on Linux, Windows and Android/Termux. macOS is not in scope. Node.js >=22.12 and Git are prerequisites. Do not run the legacy start-agent scripts if the independent native stack is desired.

1. Pair the device using the owner dashboard and `node scripts/pair.mjs HTTPS_ORIGIN DEVICE_ID`. Keep the resulting credential file private.
2. Select an explicitly reviewed full Git commit. From the trusted checkout run:
   `node scripts/bootstrap-native.mjs NEW_PRIVATE_DIRECTORY FULL_COMMIT portable PATH_TO_PRIVATE_AGENT_ENV`
   For admin mode append a locally configured policy JSON. Default admin policy is viewer; local OS permissions still apply.
3. Start `node scripts/native-update.mjs PRIVATE_DIRECTORY portable` (or admin). Use a local OS service or task scheduler for persistent hosting. On Windows protect the directory and credential files with user-only ACLs. On Android keep the process alive using the OS-supported Termux mechanisms.
4. The workspace, credentials and job history are independent of release directories. To approve a new release, atomically replace the private `approved.json` with `{"revision":"FULL_COMMIT"}`. The supervisor checks for approved changes, verifies Git ancestry and file integrity, installs locked dependencies, and rolls back if the new agent cannot establish its relay transport. A failed revision is blocked until local review; never automatically replay uncertain remote work.
5. Existing Linux systemd admin installs may use `check-approved-admin.sh` as a user timer entrypoint instead. It uses the installed upgrade script and preserves the previous selected release. Do not run the generic supervisor concurrently for the same enrolled device.

Transport readiness is not a full application acceptance test; confirm the new catalog externally. Auto-updates are approval-driven, not automatic execution of any new remote branch tip. Windows and Android are not production-tested.

## Service clients and Eve
The optional gateway `ZP_SERVICE_POLICY` grants exact fully qualified tool names to separate machine principals. Store only SHA-256 digests of independent random 64-hex bearer tokens in this gateway policy. A grant is read-only unless locally configured with `allowWrites:true`; it cannot access global owner status, enrollment or unrelated tenants. Assign a tenant explicitly if a target device belongs to one. Do not reuse owner or device credentials. Rotate or revoke a service grant in the local gateway configuration and recreate the gateway.

The Node Eve adapter reads a JSON plan from a file or stdin (`-`). Configure its private environment using ZP_EVE_MCP_URL, ZP_EVE_ACCESS_TOKEN and ZP_EVE_ALLOWED_TOOLS. It refuses to call unavailable or unapproved tools; it marks running jobs as pending and nonzero exits as failed. Use job IDs to query status, rather than replaying mutations. The Python bridge `scripts/eve-zeropoint.py` invokes that adapter through a local configuration file specifying node, adapter and environment paths. The actual Eve planner must explicitly call this bridge; installing the bridge alone does not make all Eve tasks use ZeroPoint.
