# P060 recovery

Native agent watchdog expects gateway ping frames within 55 seconds. Reconnect backoff includes jitter and is capped at 30 seconds; it resets on a gateway ping, not merely on socket open. Requests are not replayed after disconnect. A lost response does not imply a failed mutation; inspect the actual state before retrying.

## NAS forwarding

The foreground scripts/nas-tunnel.sh supervises two loopback-only local SSH forwards to gateway 8787 and identity edge 8790. StrictHostKeyChecking, explicit known_hosts file, batch authentication, and server keepalives are required. No authentication or host key checking is bypassed. Test using unused local ports first. Do not start it on existing ports or terminate existing tunnels before testing the replacement. Use a dedicated tunnel-only SSH account with local forwarding limited to exactly the two destination ports, no shell/command execution, no agent forwarding and no PTY. Actual SSH account restrictions and host key must be verified on the operator's host. DSM boot-task installation and reboot acceptance remain operator tasks.

## Local backup

On the existing CachyOS Docker deployment, bash scripts/backup-local.sh creates a private directory under ~/ZeroPoint/recovery-backups. It includes gateway and identity env files, matching agent credential files, a registry/metrics snapshot, PostgreSQL custom-format dump and checksums. The database archive inventory is checked, but a full isolated restore is still required. Backups contain secrets and are not encrypted; never upload them to GitHub or paste their contents into chat. This snapshot does not include NAS configuration, working documents, or arbitrary mounted data. The registry/metrics and database snapshots are not one distributed transaction; avoid concurrent enrollment and identity changes during backup. Restore only into an isolated recovery environment until checked.

## Acceptance

- CI native watchdog regression: silent disconnect, heartbeat reset, delayed retry, no in-flight request replay, clean stop.
- Operator local container tests and staged agent update.
- Verify strict SSH host key and dedicated account restrictions.
- Verify both alternative forwards; migrate the production proxy only after acceptance.
- Verify DSM startup task and reconnect after controlled interruption.
- Verify backup and isolated restore. Do not claim production recovery before these steps.
