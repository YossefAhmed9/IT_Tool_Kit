# Data Collection, Storage, Retention & Privacy (M10)

IT Toolkit is **local-first** and includes **no telemetry**.

## Local Storage Locations
Relative to `writableRoot` (the toolkit folder, or `%TEMP%\ITToolkit\` on read-only USB media):
- `config/settings.json` — UI and operational preferences (no secrets)
- `config/network_profiles.json` — Saved Network Toolbox diagnostic profiles
- `config/package_policy.json` — Update exclusions, pinned versions, and opt-in schedule
- `config/custom_provisioning_profiles.json` — Custom provisioning templates
- `config/assets/*.json` — Machine asset records (hardware serials are hashed into a 16-char SHA-256 `machineId`, never stored raw)
- `config/fleet_config.json` — Optional MeshCentral server URL & RBAC settings (**never stores tokens or passwords**)
- `config/state/fleet_cred.dpapi` — Optional DPAPI-encrypted MeshCentral secret (`CurrentUser` scope)
- `config/state/undo_store.json` — Reversible Undo snapshots
- `config/state/troubleshoot_sessions.json` — Last 50 troubleshooting sessions
- `config/state/provisioning_run.json` — Resumable provisioning state (no credentials)
- `logs/*.log` and `logs/audit.jsonl` — Session logs and append-only audit journal (redacted)
- `reports/*` — Generated JSON/HTML/PDF/CSV diagnostic and maintenance reports (redacted)

## Secret Redaction
`src/main/services/redaction.js` masks Wi-Fi keys, BitLocker 48-digit recovery keys, bearer tokens, passwords, PEM private keys, and sensitive CLI flags before writing logs, audit entries, asset notes, or exported reports.

## Retention & Deletion
- Session `.log` files older than `settings.logRetentionDays` (default **90 days**) are purged automatically at startup.
- `AssetEngine.pruneHistory(retentionDays)` removes old Health Score V2 snapshots.
- Deleting the `config/`, `logs/`, and `reports/` folders removes all locally stored toolkit data.
