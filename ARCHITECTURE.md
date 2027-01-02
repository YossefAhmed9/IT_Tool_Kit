# IT Toolkit — Architecture (v1.2.0+ / M0 & M1)

IT Toolkit uses an **Electron 35 multi-process architecture** with **zero runtime npm dependencies**, a **vanilla HTML5/CSS3/ES2022+ renderer** (**14 screens**), a **manifest-driven action engine** (**60 actions** in `catalog/actions.json`), a **hardened IPC security & validation layer**, and a **PowerShell 5.1 system engine** (**84 `.ps1` scripts** + **5 Python AI smoke tests**) under `scripts/`.

## High-Level Data Flow

```text
Renderer (src/renderer/app.js, src/renderer/network.js)  OR  Headless CLI (src/main/cli.js)
  ↕  IPC via contextBridge (window.ittoolkit — 18 namespaces)
Preload (src/main/preload.js)
  ↕  validateIpcSender + payload validators (src/main/ipc/security.js)
Main Process (src/main/main.js)
  ↕  EventEmitter & method calls
Core Engine (src/main/engine.js — ToolkitEngine)
  ├── src/shared/schemas/action-result.js   (action metadata & result schema v2)
  ├── src/main/services/redaction.js        (secret redaction for logs/audit/reports)
  ├── src/main/services/installer-trust.js  (Verified / Signed / Unknown / Invalid)
  ├── src/main/engine/network-engine.js     (M1 Network Toolbox & profile/bundle engine)
  ├── catalog/actions.json                  (validated 60-action manifest)
  ├── integrity.json                        (SHA-256 verification of 102 tracked files)
  ├── logs/audit.jsonl                      (append-only redacted action audit journal)
  └── config/state/undo_store.json          (reversible Undo snapshots)
  ↕  allowlisted child_process.spawn (powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File)
System Scripts (scripts/*.ps1, scripts/labcleanup/*.ps1, scripts/ai/*.py)
```

## Layers & Source Files

### 1. Shared Schemas (`src/shared/`)
- **`schemas/action-result.js`** — `normalizeActionMetadata()` (adds `timeoutMs`, `prerequisites`, `verification`, `rollbackNote`) and `normalizeOperationResult()` (adds `resultSchemaVersion: 2`, `timestamp`, `findings`, `warnings`, `changes`, `verification`, `outputRef`, `rollbackRef` while preserving all legacy fields).

### 2. Main Process (`src/main/`)
- **`main.js`** — Detects headless CLI mode via `parseCliArgs()`. Otherwise creates the frameless `BrowserWindow` (1280×800, min 1100×700), exposes offscreen A4 PDF rendering (`webContents.printToPDF`), registers all IPC handlers through `createSecureIpcRegistrar()`, wires `network:*` channels, cancels active operations on `before-quit`, and forwards `log`, `audit`, `progress`, `settings`, and `install:update` events.
- **`ipc/security.js`** — `validateIpcSender()` (verifies `event.sender.id`, `mainFrame`, and `file://` renderer URL containment), `createSecureIpcRegistrar()`, `assertSafeRelativeScript()`, strict allowlists (`DIAG_SCRIPT_ALLOWLIST`, `AI_TAB_ALLOWLIST`, `NETWORK_ACTION_ALLOWLIST`, `BLOCKED_OPEN_EXTENSIONS`), and payload validators (`validateOpenPath`, `validateOpenFolder`, `validateSettingsPartial`, `validateActionRun`, `validateReportFileNames`, `validateSafeHost`, `validatePort`, `validatePrivateCidr`, `validateWingetUninstallPayload`).
- **`services/redaction.js`** — Redacts Wi-Fi keys, BitLocker 48-digit recovery keys, bearer tokens, passwords, PEM private keys, and sensitive CLI flags (`-Password`, `-UndoJson`, `-Token`, etc.) before writing logs, audit entries, or exported reports.
- **`services/installer-trust.js`** — Classifies installer packages as `Verified`, `Signed`, `Unknown`, or `Invalid`. Locally discovered executables default to `Unknown` (`verified: false`).
- **`engine/network-engine.js`** — `NetworkEngine` managing typed network action execution, built-in and custom network profiles (`config/network_profiles.json`), JSON import/export, active-task cancellation, and redacted JSON/HTML bundle reporting (`reports/network_*.{json,html}`).
- **`cli.js`** — Parses CLI flags (`--list`, `--run <id>`, `--mode Preview|Apply|Undo`, `--param k=v`, `--json`, `--silent`, `--report`, `--lab`, `--room`, `--technician`) and maps outcomes to exit codes (`0/1/2/3`).
- **`engine.js`** — `ToolkitEngine` with standard-user startup default (`autoElevateOnStart: false`), dynamic script allowlist (`_getAllowedScripts()`), active process tracking (`cancelOperation`, `cancelAllOperations`, `killProcessTree`), manifest validation, SHA-256 integrity verification, redacted logging & audit journal, undo persistence, `stdin` credential piping, restore points, installer queue, 3-way parallel diagnostics, lab policy orchestration, AI Lab, and A4 PDF/HTML/JSON/CSV reporting (traversal-guarded `mergeReportsCsv`).
- **`preload.js`** — Sandboxed `contextBridge` exposing 18 explicit namespaces (`window`, `system`, `catalog`, `actions`, `integrity`, `installer`, `apps`, `diagnose`, `repair`, `cleanup`, `ai`, `internals`, `storage`, `network`, `reports`, `settings`, `logs`, `scripts`) with zero raw Node/Electron primitives leaked.

### 3. Renderer Process (`src/renderer/`)
- **`index.html` / `styles.css` / `app.js` / `network.js`** — Framework-free retro-modern UI (0px corners, 2px borders, hard offset shadows, Dark Phosphor & Paper Light themes, CSS custom property tokens, locally bundled `Inter` and `JetBrains Mono` fonts).
- **14 Screens:** `[01]` Dashboard, `[02]` Install, `[03]` Apps, `[04]` Diagnose, `[05]` Repair, `[06]` Cleanup, `[07]` Lab Policy, `[08]` AI Lab, `[09]` Reports, `[10]` Logs, `[11]` Internals, `[12]` Storage, `[13]` Network Toolbox (7 tabs), `[14]` Settings.
- Repair (`[05]`) and Cleanup (`[06]`) render dynamically from `catalog/actions.json` with risk badges, inline options, `[ PREVIEW ]`, `[ RUN ]`, and `[ UNDO ]`.

### 4. PowerShell 5.1 System Engine (`scripts/` — 84 `.ps1` + 5 `.py`)
- **`common/common.ps1`** — Shared helpers: `Get-ToolkitRoot`, `Test-IsAdmin`, `Write-Progress2`, `Write-Change`, `Test-ProtectedPath`, `Get-FolderSizeSafe`, `Test-SafeHostName`, `Format-EventMessageSummary`, `Format-ClockSkew`, `Find-DomainController`, `Get-NtpUtcTime`, `Get-ClockSkewVsHost`, `Set-W32TimeUnlimitedPhase`, `Sync-SystemClock`, and `Write-Result`.
- **Cleanup (`clean_*.ps1`, 11):** `clean_temp`, `clean_wu_cache`, `clean_delivery_opt`, `clean_thumbs_icons`, `clean_wer_dumps`, `clean_browsers`, `clean_app_caches`, `clean_recycle`, `clean_old_profiles`, `clean_winold`, `clean_dism`.
- **Repairs & Resets (19 manifest actions):** `fix_run.ps1` (`sfc`, `dism`, `dns_flush`, `wmi_repair`, `time_sync`, `chkdsk_schedule`), `reset_net`, `reset_wu`, `reset_spooler`, `reset_audio`, `reset_store_cache`, `reset_icon_search`, `reset_gpo`, `reset_office_repair`, `reset_browser`, `repair_domain_trust`, `repair_enable_local_admin`, `repair_gpu_drivers`, and `internals_policy_unlock`.
- **Diagnostics (12):** `diag_hardware`, `diag_storage`, `diag_memory`, `diag_drivers`, `diag_windows`, `diag_events`, `diag_startup`, `diag_security`, `diag_network`, `diag_peripherals`, `diag_lab`, `diag_domain`.
- **Internals (`[11]`, embedded C# interop):** `sys_processes`, `sys_process_control`, `sys_file_locks`, `sys_autoruns`, `sys_services`.
- **Storage (`[12]`, embedded C# interop):** `storage_space_analyzer`, `storage_disks_smart`, `storage_bitlocker`, `storage_vss`.
- **Network Toolbox (`[13]`, 9 scripts):** `net_ping` (with `TimeoutMs`), `net_dns` (`A`/`AAAA`/`CNAME`/`MX`/`TXT`), `net_port`, `net_reach`, `net_trace`, `net_wifi_profiles` (metadata only, zero credential access), `net_ipconfig` (offline adapter/route inventory), `net_connections` (TCP/UDP listening & active), `net_discover` (authorized private RFC1918/link-local `/24`–`/30` ping sweep).
- **Lab Policy (`scripts/labcleanup/`, 8 ordered tasks):** `cleanup_wallpaper`, `cleanup_lockscreen`, `cleanup_desktop`, `cleanup_taskbar`, `cleanup_nosleep`, `cleanup_startup_task`, `cleanup_shutdown_task`, `cleanup_gpu_restart` (plus `labcleanup_common.ps1` and `labcleanup_startup_runner.ps1`).
- **AI Lab (`ai_*.ps1` + `scripts/ai/smoke_*.py`):** GPU/CUDA detection, Python/Conda scanner, venv template create/list/test/delete, Ollama/LM Studio, WSL2/Docker.

### 5. Build, Integrity & CI (`tools/generate_integrity.js`, `.github/workflows/ci.yml`)
- `npm run build` runs `node tools/generate_integrity.js` before `electron-builder --win portable`, bundling `integrity.json` alongside `scripts/`, `catalog/`, and `assets/` via `extraResources`.
- `.gitattributes` enforces LF line endings across scripts, catalog, source, and docs so SHA-256 hashes verify identically on developer PCs and GitHub Actions (`windows-latest`).
- CI runs PowerShell 5.1 AST parsing, manifest & integrity checks, unit tests (`engine`, `health_score`, `security`, `network.unit`), and Windows integration tests (including `network.test.js`).
