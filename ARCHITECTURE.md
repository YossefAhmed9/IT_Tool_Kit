# IT Toolkit — Architecture (v1.2.0+)

IT Toolkit uses an **Electron 35 multi-process architecture** with **zero runtime npm dependencies**, a **vanilla HTML5/CSS3/ES2022+ renderer** (**15 screens**), a **manifest-driven action engine** (**60 actions** in `catalog/actions.json` + **7 workflows** in `catalog/workflows.json`), and a **PowerShell 5.1 system engine** (**84 `.ps1` scripts** + **5 Python AI smoke tests**) under `scripts/`.

## High-Level Data Flow

```text
Renderer (src/renderer/app.js + screens/*.js)  OR  Headless CLI (src/main/cli.js)
  ↕  IPC via contextBridge (window.ittoolkit — 19 namespaces; sandbox: true; CSP meta tag)
Preload (src/main/preload.js)
  ↕  ipcMain.handle (70 wrapped handlers: sender check + payload validators + allowlists)
Main Process (src/main/main.js + src/main/ipc/validators.js)
  ↕  EventEmitter & method calls
Core Engine (src/main/engine.js — ToolkitEngine)
  ├── engine/security-utils.js      (secret redaction, canonical paths, Authenticode/SHA-256 trust, ITK-004 envelope)
  ├── engine/network-engine.js      (network tools, profiles, import/export, diagnostic bundle)
  ├── engine/troubleshoot-engine.js (workflow loader, deterministic rules, verification, history)
  ├── catalog/actions.json          (validated 60-action manifest)
  ├── catalog/workflows.json        (validated 7-workflow manifest)
  ├── integrity.json                (SHA-256 verification of 103 LF-normalized tracked files)
  ├── logs/audit.jsonl              (append-only redacted action audit journal)
  └── config/state/undo_store.json  (reversible Undo snapshots)
  ↕  child_process.spawn (powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File; tree-kill cancel)
System Scripts (scripts/*.ps1, scripts/labcleanup/*.ps1, scripts/ai/*.py)
```

## Security & Hardening Controls
- **Sandboxed renderer & strict CSP:** `BrowserWindow` runs with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, and an explicit `Content-Security-Policy` meta tag (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none';`).
- **Validated IPC boundary (70 wrapped handlers):** Every `ipcMain.handle` channel passes through `wrapIpcHandler` (`src/main/main.js`) with sender verification, payload shape validation, and strict action/script allowlists in `src/main/ipc/validators.js`.
- **Execution safety & cancellation:** Canonical script path validation (`canonicalizeScriptPath`), per-run timeouts, and Windows process-tree termination exposed via `scripts:cancel`.
- **Secret redaction & installer trust:** `redactSensitiveText` / `redactObject` scrub credentials, tokens, Wi-Fi keys, and recovery keys from logs/audit output. `classifyInstallerTrust` and `inspectAuthenticodeSignature` classify installers as `Verified`, `Signed`, `Unknown`, or `Invalid` via SHA-256 manifest checks and Authenticode inspection.
- **Additive ITK-004 result envelope:** `normalizeActionMetadata` and `normalizeOperationResult` attach normalized metadata and result fields (`status`, `duration`, `findings`, `warnings`, `changes`, `verification`, `outputRefs`, `rollbackRef`) alongside legacy fields for backward compatibility.

## Layers & Source Files (`src/` — 13 files, 15,141 lines)

### 1. Main Process (`src/main/`)
- **`main.js` (524 lines)** — Detects headless CLI mode via `parseCliArgs()` (`--list`, `--run`, `--report`). Otherwise creates the sandboxed frameless `BrowserWindow` (1280×800, min 1100×700, `sandbox: true`), exposes offscreen A4 PDF rendering (`webContents.printToPDF`), wraps all **70 IPC handlers** with sender validation and schema checks, and forwards `log`, `audit`, `progress`, `settings`, and `install:update` events.
- **`ipc/validators.js` (626 lines)** — IPC sender validation, payload shape validators, typed parameter coercion, safe host/CIDR/port checks, and strict action/script/path allowlists.
- **`cli.js` (157 lines)** — Parses CLI flags (`--list`, `--run <id>`, `--mode Preview|Apply|Undo`, `--param k=v`, `--json`, `--silent`, `--report`, `--lab`, `--room`, `--technician`) and maps outcomes to exit codes (`0/1/2/3`).
- **`engine.js` (2,179 lines)** — `ToolkitEngine` plus pure testable helpers (`validateActionsManifest`, `computeHealthScore`, `computeCleanupUiState`, `matchCatalogApp`, `escapeHtml`, `buildReportHtml`). Handles manifest validation, SHA-256 integrity verification & regeneration, audit journal, undo persistence, `stdin` credential piping, restore points, installer queue, 3-way parallel diagnostics, lab policy orchestration, AI Lab, process-tree cancellation, and A4 PDF/HTML/JSON/CSV reporting.
- **`engine/security-utils.js` (349 lines)** — `redactSensitiveText`, `redactObject`, `canonicalizeScriptPath`, `normalizeActionMetadata`, `normalizeOperationResult`, `classifyInstallerTrust`, and `inspectAuthenticodeSignature`.
- **`engine/network-engine.js` (659 lines)** — Orchestrates allowlisted Network Toolbox actions, saved diagnostic profile CRUD/import/export, and the single-click diagnostic bundle (emitting `source: 'network_bundle'` progress events and exporting JSON/HTML reports).
- **`engine/troubleshoot-engine.js` (1,107 lines)** — Validates `catalog/workflows.json` (**7 workflows**), runs read-only diagnostic step sequences (emitting `source: 'troubleshoot'` progress events), evaluates deterministic fault rules, manages explicit-approval Preview/Apply/Undo remediation + post-action re-verification, records machine maintenance history, and exports session reports.
- **`preload.js` (138 lines)** — Sandboxed `contextBridge` exposing **19 explicit namespaces** (`window`, `system`, `catalog`, `actions`, `integrity`, `installer`, `apps`, `diagnose`, `repair`, `cleanup`, `ai`, `internals`, `storage`, `reports`, `settings`, `logs`, `scripts`, `network`, `troubleshoot`) with zero raw Node/Electron primitives leaked.

### 2. Renderer Process (`src/renderer/`)
- **`index.html` (713 lines) / `styles.css` (1,546 lines) / `app.js` (4,015 lines)** — Framework-free retro-modern UI (0px corners, 2px borders, hard offset shadows, Dark Phosphor & Paper Light themes, CSS custom property tokens, CSP meta tag, locally bundled `Inter` and `JetBrains Mono` fonts).
- **Modular Screen Plugins (`src/renderer/screens/`, classic IIFEs registering on `window.ITToolkitScreens` before `app.js`):**
  - **`screens/network.js` (1,872 lines)** — `[14]` Network Toolbox (7 tabs: Connectivity incl. authorized `/24–/32` subnet discovery, IP Configuration, DNS, Ports & Connections, Routing, Wi-Fi, Network Profiles & Diagnostic Bundle).
  - **`screens/troubleshoot.js` (1,256 lines)** — `[15]` Guided Troubleshooting (read-only diagnostic stepper with `Pass/Fail/Warning/Skipped/Unknown` outcomes, Why explanations, likely causes/evidence, explicit approval Preview/Apply/Undo repairs, post-action verification, maintenance history, and export).
- **15 Screens:** `[01]` Dashboard, `[02]` Install, `[03]` Apps, `[04]` Diagnose, `[05]` Repair, `[06]` Cleanup, `[07]` Lab Policy, `[08]` AI Lab, `[09]` Reports, `[10]` Logs, `[11]` Internals, `[12]` Storage, `[13]` Settings, `[14]` Network, `[15]` Troubleshoot. (`Ctrl+1..0` remain mapped to indices 0..9.)

### 3. PowerShell 5.1 System Engine (`scripts/` — 84 `.ps1` + 5 `.py`)
- **`common/common.ps1`** — Shared helpers: `Get-ToolkitRoot`, `Test-IsAdmin`, `Write-Progress2`, `Write-Change`, `Test-ProtectedPath`, `Get-FolderSizeSafe`, `Test-SafeHostName`, `Get-PolicyManagementContext` (domain/MDM detection), `Format-EventMessageSummary`, `Format-ClockSkew`, `Find-DomainController`, `Get-NtpUtcTime`, `Get-ClockSkewVsHost`, `Set-W32TimeUnlimitedPhase`, `Sync-SystemClock`, and `Write-Result`.
- **Cleanup (`clean_*.ps1`, 11):** `clean_temp`, `clean_wu_cache`, `clean_delivery_opt`, `clean_thumbs_icons`, `clean_wer_dumps`, `clean_browsers`, `clean_app_caches`, `clean_recycle`, `clean_old_profiles`, `clean_winold`, `clean_dism`.
- **Repairs & Resets (19 manifest actions):** `fix_run.ps1` (`sfc`, `dism`, `dns_flush`, `wmi_repair`, `time_sync`, `chkdsk_schedule`), `reset_net`, `reset_wu`, `reset_spooler`, `reset_audio`, `reset_store_cache`, `reset_icon_search`, `reset_gpo`, `reset_office_repair`, `reset_browser`, `repair_domain_trust` (in-place repair + lockout-guarded Workgroup fallback; `stdin`-only creds), `repair_domain_methods` (multi-method Domain Problem Solver usable without local UAC), `repair_enable_local_admin` (enable existing local account via ADSI with undo), `repair_gpu_drivers` (Intel/AMD/NVIDIA; `.inf`/`.cab`, GitHub Release/Campus URL, Microsoft Update Catalog PCI ID auto-fetch, and Windows Update fallback), and `internals_policy_unlock` (reversible TaskMgr/Regedit/CMD/Explorer/WU/Defender/IFEO unlocker).
- **Diagnostics (12):** `diag_hardware`, `diag_storage`, `diag_memory`, `diag_drivers` (PCI ID vendor detection, resolution/DPI, parallel 7-host reachability), `diag_windows`, `diag_events`, `diag_startup`, `diag_security`, `diag_network`, `diag_peripherals`, `diag_lab`, `diag_domain` (AD/UAC format, DC/DNS TCP checks, Kerberos skew, NETLOGON errors, ADSI local admins).
- **Network Toolbox (`net_*.ps1`, 9 manifest actions):** `net_ping`, `net_dns`, `net_port`, `net_reach`, `net_trace`, `net_wifi_profiles` (names only, no stored credentials), `net_adapters_ip`, `net_connections`, `net_subnet_scan` (authorized `/24–/32` discovery with rate/concurrency/timeout/cancel guards).
- **Internals (`[11]`, embedded C# interop):** `sys_processes` (Authenticode & TCP ports), `sys_process_control` (critical-OS blocklist), `sys_file_locks` (`Add-Type` P/Invoke to `rstrtmgr.dll`), `sys_autoruns` (Run/Startup/Scheduled Tasks/Winlogon), `sys_services` (blocks stopping/disabling critical services like `RpcSs`).
- **Storage (`[12]`, embedded C# interop):** `storage_space_analyzer` (compiled `.NET DirectoryInfo` scanner), `storage_disks_smart`, `storage_bitlocker`, `storage_vss` (shadow copy listing, traversal-guarded browse/restore, create).
- **Lab Policy (`scripts/labcleanup/`, 8 ordered tasks):** `cleanup_wallpaper`, `cleanup_lockscreen`, `cleanup_desktop`, `cleanup_taskbar`, `cleanup_nosleep`, `cleanup_startup_task`, `cleanup_shutdown_task`, `cleanup_gpu_restart` (plus `labcleanup_common.ps1` and `labcleanup_startup_runner.ps1`).
- **AI Lab (`ai_*.ps1` + `scripts/ai/smoke_*.py`):** GPU/CUDA detection, Python/Conda scanner, venv template create/list/test/delete, Ollama/LM Studio, WSL2/Docker.

### 4. Documentation, Build, Integrity & CI
- **`docs/BASELINE_AUDIT.md`** — ITK-001 repository inventory and M0–M10 readiness matrix.
- **`docs/PRIVILEGE_MATRIX.md`** — ITK-002 startup/elevation lifecycle, per-action standard-user vs admin privilege matrix, and manual dual-account checklist.
- **`tools/generate_integrity.js` & `npm run build`** — Generates `integrity.json` (**103 LF-normalized files** across `scripts/` and `catalog/`) before `electron-builder --win portable`, bundling `scripts/`, `catalog/`, and `assets/` via `extraResources`.
- **`.gitattributes`** — Enforces LF line endings across scripts, catalog, source, and docs so SHA-256 hashes verify identically on developer PCs and GitHub Actions (`windows-latest`).
- **`.github/workflows/ci.yml`** — Runs PowerShell 5.1 AST parsing, actions + workflows manifest validation (`e.loadActions()`, `e.troubleshoot.loadWorkflows()`), `integrity.json` verification, unit tests, and bounded-concurrency Windows integration tests (including `test/security_foundation.test.js`, `test/network_toolbox.test.js`, and `test/troubleshoot.test.js`).
