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

## Local live view
`scripts/live-view.mjs` serves an authenticated loopback-only browser view with server-sent telemetry and PNG frames (approximately one second plus capture/transport time). Captures occur only while an authenticated stream subscriber is connected, only if local desktop mode is enabled. No recording, no external listener, and no continuous video codec. Use a separate read-only service principal for telemetry and desktop_snapshot. Do not share the viewer password or expose its local HTTP port publicly.

## Tenant onboarding
Create the real colleague's identity through your identity provider, enroll their device locally with consent, then prepare a JSON array with exact stable subjects, roles, and device IDs. Run `node scripts/tenant-policy.mjs PRIVATE_GATEWAY_ENV TENANTS_JSON --check` to validate and preview; `--apply` writes a backup and changes only the tenant policy. Recreate the gateway with the normal rollback procedure. No identity or device is automatically created, and an existing service grant may prevent a cross-tenant reassignment.

## Eve persistent work route
The optional Python adapter `eve-work-route.py` integrates explicit ZeroPoint plans into Eve's persistent work intake. The current native deployment maps 'Prüfe CachyOS über ZeroPoint' to a read-only health plan. Other explicit JSON plans are accepted only within the existing service grant. A fixed-profile start as the final step stores its job ID and reconciles the actual exit status. Unknown or unfinished results are not marked verified or replayed. Full unrestricted natural-language application planning is not implied by this adapter.

## Natural-language ZeroPoint diagnostics
Eve's `ZeroPoint: ...` work route discovers the current service principal's read-only MCP catalog, uses direct routes for unambiguous process counts, CPU/RAM/filesystem diagnostics, available programs and profile inventory, otherwise asks the existing local Qwen endpoint for up to eight tool calls, checks exact tool names and JSON schemas, and executes via a read-only client mode. Unknown tools, invalid parameters, malformed plans and unavailable models produce a review result without starting actions. Existing explicit fixed-profile JSON plans remain supported separately. This route does not yet generate arbitrary write operations or application workflows; a successful tool receipt is not a semantic proof that every user goal was met. Python jsonschema is required.

Known telemetry, process, application and profile-list responses now produce bounded factual summaries in the Eve task detail. Unknown responses do not forward raw stdout or arbitrary JSON into task notifications.

The current CachyOS deployment uses the local model router at port 18777. Common explicit diagnostics bypass inference, but still discover the live catalog and verify the actual returned data. No GPU host, model weights, voice runtime or credentials are changed by this optimization. General planning latency remains dependent on the configured model endpoint and hardware.

## H3X model routing
The loopback-only router at 127.0.0.1:18777 prefers the existing SSH reverse-forwarded H3X Qwen endpoint at port 18770, leaving that port unoccupied when H3X is off. Local CPU Qwen is bound to port 18776. Health checks run every five seconds and at request time; only a healthy matching model is selected. An unavailable or failed upstream before response streaming falls back to CPU. Interrupted streams are not replayed. The existing H3X scheduled tunnel task must still start successfully; GPU offload and the Windows task cannot be verified while H3X is offline. Provider identity is inferred from the configured tunnel, not GPU telemetry. All connections are loopback-only and no Windows firewall rules are changed.

## Persistent application workflows
The explicit /zeropoint-workflow JSON route supports up to 16 sequential fixed-profile starts, configured application script starts and read-only JSON field equality checks. It preflights the existing grant/catalog, persists a dispatch checkpoint before sending a request, and stores the job ID before the next timer tick. It polls actual job status and exit codes; only a verified step advances. Unknown dispatch outcomes are never replayed, and failed checks stop the workflow. A known job can be queried after a worker restart. Application script execution additionally requires the corresponding existing service grant, locally installed adapter and workspace script; the workflow does not grant those automatically. Natural-language read-only planning continues through the installed Eve venv when system Python lacks jsonschema.

The optional artifact workflow step verifies an exact filename, byte count and SHA-256 using the existing bounded binary_info tool (up to 4 MiB in workflow schema; actual backend cap applies). Completed steps retain bounded proof records with job IDs, successful exit codes and artifact digests. A matching digest verifies file content, not whether an arbitrary creative objective was achieved. No new gateway tool is introduced.
