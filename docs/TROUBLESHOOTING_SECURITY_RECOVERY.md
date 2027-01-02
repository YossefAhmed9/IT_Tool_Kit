# Troubleshooting, Security Model & Recovery Playbook

Operational reference covering **Standalone vs Fleet** capabilities (M0–M9), core security controls, common failure troubleshooting, and offline/WinPE recovery steps.

---

## 1. Standalone vs Fleet Feature Matrix (M0–M9)

IT Toolkit keeps **Standalone** workstation operations strictly independent from **Fleet** server features. Losing the central server never blocks local diagnostics, repairs, or reporting.

| Milestone | Capability Area | Mode | Offline Capable? | Notes |
| --- | --- | --- | --- | --- |
| **M0** | Foundation, Security, Integrity (`integrity.json`), Audit, Validators | **Standalone** | Yes | Always local; zero server dependency. |
| **M1** | Network Toolbox (`net_ping`, `net_dns`, `net_port`, `net_reach`, `net_trace`, `net_wifi_profiles`, `net_adapters_ip`, `net_connections`, `net_subnet_scan`) | **Standalone** | Local / LAN | Adapter/profile/connection inspection works offline; DNS/ping/trace/subnet scan require LAN or internet reachability. |
| **M2** | Guided Troubleshooting (11 workflows in [`catalog/workflows.json`](../catalog/workflows.json), rule evaluation, verify re-runs, HTML/PDF reports) | **Standalone** | Yes | Local rule engine & history (`config/state/maintenance_history.json`). Online steps (`net_reach`, MS Catalog) degrade cleanly offline. |
| **M3** | Package Management & Updates (catalog, local `installers/`/`portable/`, WinGet, optional Choco/Scoop, cache/pins/exclusions) | **Standalone** | Partial | Local/cached installers work offline. Remote WinGet/Choco/Scoop lookups & upgrades require internet. |
| **M4** | Asset Inventory & Health Score v2 (`assets.json`, `machineId`, masked serials, reports, retention purge) | **Standalone** | Yes | Local registry in `config/state/assets.json`. Multi-PC aggregation uses Fleet CSV Merge or optional Fleet mode. |
| **M5** | Provisioning Profiles (hostname, timezone, power plan, baselines, lab policy, printers, AI venvs, final diagnostics) | **Standalone** | Partial | Works from local resources; domain join requires DC connectivity; Autopilot/OSDCloud are optional external integrations. |
| **M6** | Driver & Printer Management (inventory, backup/restore packs, `pnputil`, printer queue/driver tools) | **Standalone** | Partial | Exported/USB driver packs work offline; Microsoft Update Catalog & Windows Update fallback require internet. |
| **M7** | Fleet Management & MeshCentral Integration (authorized remote PC execution, job queues, pilot rollouts, centralized reporting) | **Fleet / Server-required** | No | Requires reachable management endpoint/MeshCentral server, authorized credentials (`fleet_cred.dpapi`), and explicit target approval. |
| **M8** | WinPE / Offline Recovery Companion (Windows ADK/WinPE media workflow, offline triage & repair checklist) | **Standalone** | Yes | Runs offline from bootable recovery media once built separately with Microsoft Windows ADK/WinPE. |
| **M9** | Advanced Diagnostics (`diag_ram_analysis`, `diag_crash_dumps`, `diag_events_advanced`) | **Standalone** | Yes | Local process working set/commit inspection, minidump/`MEMORY.DMP` analysis, and filtered Event Log queries. |

---

## 2. Security Model Summary

Defense-in-depth controls enforced across [`src/main/`](../src/main/), [`src/renderer/`](../src/renderer/), and [`scripts/`](../scripts/):

- **Sandboxed renderer:** `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true` on `BrowserWindow` ([`src/main/main.js`](../src/main/main.js)). The renderer communicates strictly via the scoped `window.ittoolkit` `contextBridge` API (`src/main/preload.js`).
- **Strict Content Security Policy (CSP):** [`src/renderer/index.html`](../src/renderer/index.html) enforces `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none';` — blocking external scripts and renderer-initiated network calls.
- **IPC sender & payload validation:** `wrapIpcHandler` and allowlist validators in [`src/main/ipc/validators.js`](../src/main/ipc/validators.js) verify sender identity, parameter types/bounds, safe slugs/report basenames, and canonical paths while blocking internal test-only parameters (`TestRunKeyPath`, `TestHivePrefix`, `TestSnapshotDir`).
- **Action, script & path allowlists:** Only manifest-registered action IDs (`catalog/actions.json`) and canonicalized `.ps1` paths under `scripts/` (`canonicalizeScriptPath` in [`src/main/engine/security-utils.js`](../src/main/engine/security-utils.js)) can execute. `Test-ProtectedPath` + `catalog/cleanup_protected_paths.json` guard deletion targets.
- **Integrity lock (`integrity.json`):** SHA-256 verification checks all files under `scripts/` and `catalog/` at startup. Any mismatch, missing file, or untracked file blocks mutating `Apply`/`Undo` actions while leaving `Preview` and safe diagnostics usable.
- **DPAPI & secret handling:** Optional Fleet credentials use Windows user-scoped DPAPI (`config/state/fleet_cred.dpapi`). Standalone domain/admin secrets flow strictly via `stdin` and are scrubbed by `redactSensitiveText()` / `redactObject()`. See [`DATA_PRIVACY_RETENTION.md`](DATA_PRIVACY_RETENTION.md).
- **BitLocker no-bypass policy:** IT Toolkit **never** attempts to crack, brute-force, or bypass BitLocker encryption. `storage_bitlocker` only inspects protection status, temporarily suspends protection when authorized & elevated (e.g., for BIOS/driver updates), resumes protection, or exports the recovery key upon explicit operator action.
- **USB format confirmation gate:** Any destructive removable-media formatting operation (such as preparing recovery USB media) requires explicit target-drive confirmation showing drive letter, label, and size, and rejects fixed system drives.
- **Pilot-first rollout:** Fleet deployments, baseline changes, and driver/package rollouts should always run **Preview -> 1–2 pilot PCs -> verify health & logs -> staged batch rollout**, never straight to an entire lab/fleet.

See also [`SECURITY.md`](../SECURITY.md) and [`PRIVILEGE_MATRIX.md`](PRIVILEGE_MATRIX.md).

---

## 3. Troubleshooting Guide

| Symptom | Likely Cause | Resolution |
| --- | --- | --- |
| **`SCRIPTS BLOCKED BY POLICY`** banner (or `npm.ps1` fails) | Domain GPO / AppLocker / PowerShell execution policy restricts `.ps1` execution. | Use `npm.cmd` for CLI dev tasks. Confirm `powershell.exe -ExecutionPolicy Bypass` is permitted for IT admins; if GPO/AppLocker blocks all scripts, obtain IT policy exemption or signed execution approval. |
| **Integrity mismatch / red banner** blocking `Apply` & `Undo` | A file under `scripts/` or `catalog/` was edited, corrupted, deleted, or an untracked file was placed there (or LF/CRLF mismatch). | Verify repository cleanliness (`git status`), inspect which file triggered the warning, restore original release files if unexpected, or run `node tools/generate_integrity.js` (`npm.cmd run integrity`) after intentional changes. |
| **`WINGET` LED red / WinGet missing** | App Installer is missing, outdated, disabled by policy, or running on an LTSC/Server image without Store apps. | Run offline/local installers from `installers/` or `portable/`, install Microsoft **App Installer** (`Microsoft.DesktopAppInstaller`), or enable an approved local package cache. |
| **Windows ADK / WinPE missing** | Optional WinPE rescue media builder requires Microsoft Windows ADK + WinPE Add-on (not bundled). | Download the matching Windows ADK and WinPE Add-on directly from Microsoft Learn on an admin workstation; keep standard IT Toolkit running standalone on Windows in the meantime. |
| **UAC / Domain credential rejected** | Wrong username format, cached stale Kerberos ticket, clock skew >5 min, or static public DNS preventing DC lookup. | Use `DOMAIN\username` or `username@domain.edu` (or `.\LocalAdmin` for local accounts). Run `diag_domain` and `domain_fix_toolkit` (`UserQuickFix` works without local UAC), check DC DNS/TCP `53/88/389/445`, and resync time (`time_sync`) when elevated. |
| **WinRM remote repair fails** | WinRM service stopped, firewall blocks TCP `5985/5986`, TrustedHosts unconfigured, or insufficient remote admin rights. | Verify target reachability (`net_port` on `5985`/`5986`), confirm WinRM is enabled by domain policy, verify remote credentials, or fall back to running IT Toolkit locally via USB/offline bundle (`ExportBundle`). |
| **`READ-ONLY USB` badge appears** | Media is write-protected or NTFS permissions prevent writing beside `ITToolkit.exe`. | Expected safe fallback: logs, reports, and state redirect to `%TEMP%\ITToolkit\`. Copy logs/reports out before rebooting a deep-freeze/lab machine. |
| **Online repair / download fails** | Air-gapped VLAN, proxy block, captive portal, or clock skew breaking HTTPS TLS validation. | Toggle **Offline Mode** in Settings, verify `net_reach` and `time_sync`, or supply verified `.exe`/`.msi`/`.inf`/`.cab` files locally under `installers/` or `drivers/`. |

---

## 4. Offline / WinPE Recovery Playbook

Use this sequence when a Windows workstation fails to boot normally or crashes repeatedly:

1. **Preserve evidence & check encryption first**
   - Boot into Windows Recovery Environment (WinRE) or an externally built WinPE rescue USB (created from Microsoft Windows ADK/WinPE).
   - If the OS volume is BitLocker-locked, **unlock only with the legitimate 48-digit recovery key** (`manage-bde -unlock C: -RecoveryPassword <key>` — never share or log this key). Do **not** attempt bypass techniques.
2. **Confirm disk visibility & hardware health**
   - Identify the Windows OS drive letter in WinPE (`diskpart` -> `list volume`, since letters may shift outside Windows) and verify free space.
   - Check for pending filesystem corruption with `chkdsk C: /scan` (or `/f` only after confirming backups exist for important user data).
3. **Back up critical user data**
   - Copy urgent documents off the OS volume to authorized external media before running repairs or driver rollbacks.
4. **Collect crash evidence**
   - Copy `C:\Windows\Minidump\*.dmp` (and confirm whether `MEMORY.DMP` exists) onto the technician USB for later triage with `diag_crash_dumps`.
5. **Run offline Windows repair**
   - Replace `X:` with the verified Windows OS drive letter (not the WinPE RAM disk):
     - Offline file check: `sfc /scannow /offbootdir=X:\ /offwindir=X:\Windows`
     - Offline component check (requires clean source/WIM if repairing): `DISM /Image:X:\ /Cleanup-Image /CheckHealth`
     - Inspect/revert recent problematic updates if boot broke immediately after patching (`DISM /Image:X:\ /Get-Packages`).
6. **Review third-party drivers**
   - Use offline driver listings (`DISM /Image:X:\ /Get-Drivers`) to identify recently injected unsigned or faulty drivers before removing them (`DISM /Image:X:\ /Remove-Driver /Driver:oemXX.inf`).
7. **Reboot & verify in Windows**
   - Once Windows boots, launch **IT Toolkit** standalone and run the **`windows_startup_problem`** or **`bsod_crash_investigation`** workflow (`[15] Troubleshoot`) to verify System/Event logs, driver status, disk SMART health, and storage headroom.
   - Export the resulting HTML/PDF report to document the recovery and verify resolution status.
