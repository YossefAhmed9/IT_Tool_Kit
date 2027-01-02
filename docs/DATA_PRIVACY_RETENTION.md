# Data Privacy, Local Storage & Retention Policy

This document describes every location where **IT Toolkit** stores operational data locally, how secrets and device identifiers are protected, which retention controls apply, and how to delete all stored data cleanly.

> **No hidden telemetry:** IT Toolkit collects zero analytics, crash telemetry, or cloud uploads in standalone mode. All data stays on the local workstation or removable USB drive (`writableRoot`).

---

## 1. Local Storage Paths

When launched from a writable folder or USB drive, runtime files are written relative to `writableRoot`. On write-protected USB media (`isReadOnlyUsb: true`), [`src/main/engine.js`](../src/main/engine.js) automatically redirects writable storage to **`%TEMP%\ITToolkit\`**.

| Path | Contents | Sensitivity |
| --- | --- | --- |
| `config/settings.json` | UI theme, font scale, `offlineMode`, `driverSourcePath`, lab/room/technician defaults, `logRetentionDays`. | Low (no passwords stored) |
| `config/fleet_meshctrl.json` | Non-secret JARVIS MeshCentral 1.1.57 settings (server URL, pinned SHA-256 TLS cert fingerprint, inactivity lock timeout). Zero passwords, 2FA codes, or tokens stored. | Low (no secrets stored) |
| `config/state/undo_store.json` | Rollback snapshots for reversible actions (`wu_reset`, `reset_browser`, `enable_local_admin`, `internals_policy_unlock`, etc.). | Medium (registry/state snapshots; no plaintext passwords) |
| `config/state/last_domain.json` | Last known AD domain name only (pre-fills rejoin UI). Zero credentials stored. | Low |
| `config/state/pending_install.json` | Transient queue of app IDs handed off across UAC elevation (10-minute TTL, deleted immediately after consume). | Low |
| `config/state/maintenance_history.json` | Guided troubleshooting session history, diagnostic step outcomes, causes, and verifications (capped at `200` sessions; [`src/main/engine/troubleshoot-engine.js`](../src/main/engine/troubleshoot-engine.js)). | Low–Medium (PC name, username, event summaries) |
| `config/state/assets.json` | Local hardware/software asset registry keyed by hashed `machineId`, masked serial numbers, health history (max `50` snapshots/asset), and maintenance records ([`src/main/engine/asset-engine.js`](../src/main/engine/asset-engine.js)). | Low–Medium (no raw serials/UUIDs exported) |
| `config/state/last_cleanup.json` | Timestamp and summary of the most recent disk cleanup run. | Low |
| `logs/YYYY-MM-DD_<PC>_<TIME>.log` | Per-session runtime log files (redacted text). | Low–Medium |
| `logs/audit.jsonl` | Append-only JSON Lines audit journal of executed actions (`timestamp`, `pcName`, `user`, `actionId`, `mode`, `status`, `summary`, `changedCount`, `bytesFreed`). | Medium |
| `logs/fleet_meshctrl_audit.jsonl` | Append-only redacted JSONL audit log for JARVIS Fleet Console actions (passwords, tokens, BitLocker recovery keys, and Wi-Fi keys scrubbed). | Medium |
| `backups/bios/` | Local GPU VBIOS backup dumps (`.rom`/`.bin`) created by `pkg_bios_firmware` (`BackupGpuVbios`). | Low–Medium (device firmware dump) |
| `reports/` | Generated A4 PDF, HTML, JSON, CSV reports, exported session logs, and `asset_<PC>_<stamp>.{json,html}` reports. | Medium (contains machine diagnostics/inventory) |
| `cache/packages/` | Optional cached local/downloaded installer payloads (when package caching is enabled in [`src/main/engine/package-engine.js`](../src/main/engine/package-engine.js)). | Low (installer binaries; no secrets) |
| `drivers/` | User-supplied or exported `.inf`/`.cab` driver packs and pack manifests ([`src/main/engine/hardware-engine.js`](../src/main/engine/hardware-engine.js)). | Low |

---

## 2. Credential Protection & DPAPI

- **Standalone domain/admin actions:** Actions marked `requiresCredentials` (`repair_domain_trust`) and optional credential operations (`enable_local_admin`, `domain_fix_toolkit`) accept secrets strictly via child-process **`stdin`** (or optional automation env vars `ITTOOLKIT_DOMAIN_USER` / `ITTOOLKIT_DOMAIN_PASS` for headless CLI runs). Passwords are never passed as CLI arguments, never persisted to disk, never logged, and cleared from modal DOM fields on close. See [`SECURITY.md`](../SECURITY.md).
- **Optional Fleet credentials (`fleet_cred.dpapi`):** When Fleet / remote management integration is configured with saved credentials, secrets must be protected with Windows **DPAPI** (`ProtectedData` / `ConvertFrom-SecureString` scoped to the current Windows user account) in **`config/state/fleet_cred.dpapi`**. DPAPI blobs cannot be decrypted on another PC or under another Windows user profile.
- **JARVIS MeshCentral 1.1.57 ephemeral sessions:** Master passwords are never saved to disk and are cleared from RAM after sign-in. Sessions mint ephemeral `LoginTokens --add` tokens held in memory only and revoked automatically on lock/shutdown; `MESHCTRL_*` environment variables are deleted immediately upon read by vendored `meshctrl.js`. The `jarvis-webui` popout runs in an ephemeral BrowserWindow partition with no persistent web session cookies or storage.
- **USB portability warning:** Do **not** copy `fleet_cred.dpapi` or exported BitLocker recovery keys onto shared or unencrypted USB drives.

---

## 3. Secret Redaction Policy

[`src/main/engine/security-utils.js`](../src/main/engine/security-utils.js) enforces automatic redaction via `redactSensitiveText()` and `redactObject()` before log writes, audit entries, asset storage, and exported reports:

- **PEM private keys** (`-----BEGIN ... PRIVATE KEY-----`) -> `[REDACTED_PRIVATE_KEY]`
- **BitLocker 48-digit recovery keys** (`NNNNNN-NNNNNN-...`) -> `[REDACTED_RECOVERY_KEY]`
- **Wi-Fi profile keys** (`Key Content : ...`) -> `Key Content : [REDACTED]` (and `net_wifi_profiles.ps1` never queries `key=clear`)
- **Bearer tokens** (`Bearer <token>`) -> `Bearer [REDACTED]`
- **Named secret fields & CLI/KV pairs** (`password`, `passwd`, `pwd`, `ITTOOLKIT_DOMAIN_PASS`, `api_key`, `access_token`, `auth_token`, `client_secret`, `secret`, `private_key`, `recovery_key`, `bitlocker_key`, `key_content`) -> `[REDACTED]`

---

## 4. Hashed `machineId` Privacy Note

In [`src/main/engine/asset-engine.js`](../src/main/engine/asset-engine.js):

- `computeMachineId({ biosUuid, serialNumber, computerName })` generates a pseudonymous identifier formatted as `pc_<16-hex>` (truncated SHA-256 of non-placeholder BIOS UUID / serial number, falling back to computer name if OEM fields are blank/placeholder).
- `maskSerial()` retains only the last 4 characters (`****XXXX`), and returns `Unknown` for placeholder values.
- `stripRawIdentifiers()` strips raw identifier fields before returning assets or exporting `asset_*.json` / `asset_*.html` reports.
- **Privacy note:** A 16-hex truncated SHA-256 hash avoids storing raw serials/UUIDs directly in reports, though organizations treating pseudonymous device IDs as personal/asset data should handle `config/state/assets.json` and `reports/` according to internal IT retention policy.

---

## 5. Retention Controls

| Control | Location | Default | Behavior |
| --- | --- | --- | --- |
| `logRetentionDays` | `DEFAULT_SETTINGS` in [`src/main/engine.js`](../src/main/engine.js) (`config/settings.json`) | `90` days | Configures target log retention period (operators can lower/adjust in Settings). |
| `assets.purgeRetention(days)` | [`src/main/engine/asset-engine.js`](../src/main/engine/asset-engine.js) | On demand (`days >= 1`) | Purges `maintenanceHistory` and `healthHistory` entries older than `days` across `config/state/assets.json`. |
| Session history cap | `TroubleshootEngine` (`historyMax`) | `200` sessions | Automatically caps `config/state/maintenance_history.json` to the newest 200 sessions. |
| Health snapshot cap | `MAX_HEALTH_HISTORY` in `asset-engine.js` | `50` snapshots/asset | Retains only the most recent 50 health snapshots per asset. |
| Package cache cap | `DEFAULT_POLICY.maxCacheMb` in [`src/main/engine/package-engine.js`](../src/main/engine/package-engine.js) | `2048` MB | Upper bound setting (`64`–`102400` MB) for cached installer payloads in `cache/packages/`. |

---

## 6. Complete Data Deletion Instructions

Close **IT Toolkit** completely before deleting runtime files. Run from Windows PowerShell 5.1 inside the toolkit directory (or replace `$Root` with your USB path):

```powershell
$Root = 'D:\path\to\IT-Department' # or path containing ITToolkit.exe

# Remove settings, state (including undo snapshots, asset DB, history, optional fleet DPAPI file), logs, reports, and cache
foreach ($Rel in @('config', 'logs', 'reports', 'cache\packages', 'drivers')) {
  $Target = Join-Path $Root $Rel
  if (Test-Path -LiteralPath $Target) {
    Remove-Item -LiteralPath $Target -Recurse -Force
  }
}

# Remove read-only USB fallback folder if used
$Fallback = Join-Path $env:TEMP 'ITToolkit'
if (Test-Path -LiteralPath $Fallback) {
  Remove-Item -LiteralPath $Fallback -Recurse -Force
}
```

- **To keep offline drivers and installers:** omit `'drivers'` (and note `installers/` and `portable/` are not removed by the snippet above).
- **To remove saved GPU VBIOS backups:** delete `backups\bios` as well (or keep it if you want to retain firmware recovery dumps).
- **To delete only credentials (if Fleet DPAPI file exists):** remove only `config\state\fleet_cred.dpapi`.
- **Note on external exports:** manually delete any copies of reports, CSV exports, or BitLocker recovery keys saved to outside folders, network shares, or USB drives.
