# IT Toolkit — Architecture (v1.2.0+)

IT Toolkit uses an **Electron 35 multi-process architecture** with **zero runtime npm dependencies**, a **vanilla HTML5/CSS3/ES2022+ renderer** (**13 screens**), a **manifest-driven action engine** (**50 actions** in `catalog/actions.json`), and a **PowerShell 5.1 system engine** (**80 `.ps1` scripts** + **5 Python AI smoke tests**) under `scripts/`.

## High-Level Data Flow

```text
Renderer (src/renderer/app.js)  OR  Headless CLI (src/main/cli.js)
  ↕  IPC via contextBridge (window.ittoolkit)
Preload (src/main/preload.js)
  ↕  ipcMain / webContents.send
Main Process (src/main/main.js)
  ↕  EventEmitter & method calls
Core Engine (src/main/engine.js — ToolkitEngine)
  ├── catalog/actions.json          (validated 50-action manifest)
  ├── integrity.json                (SHA-256 verification of 98 tracked files)
  ├── logs/audit.jsonl              (append-only action audit journal)
  └── config/state/undo_store.json  (reversible Undo snapshots)
  ↕  child_process.spawn (powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File)
System Scripts (scripts/*.ps1, scripts/labcleanup/*.ps1, scripts/ai/*.py)
```

## Layers & Source Files (`src/` — 7 files, ~8,066 lines)

### 1. Main Process (`src/main/`)
- **`main.js` (203 lines)** — Detects headless CLI mode via `parseCliArgs()` (`--list`, `--run`, `--report`). Otherwise creates the frameless `BrowserWindow` (1280×800, min 1100×700), exposes offscreen A4 PDF rendering (`webContents.printToPDF`), registers IPC handlers across all subsystems (including `internals:*` and `storage:*`), and forwards `log`, `audit`, `progress`, `settings`, and `install:update` events.
- **`cli.js` (156 lines)** — Parses CLI flags (`--list`, `--run <id>`, `--mode Preview|Apply|Undo`, `--param k=v`, `--json`, `--silent`, `--report`, `--lab`, `--room`, `--technician`) and maps outcomes to exit codes (`0/1/2/3`).
- **`engine.js` (1,867 lines)** — `ToolkitEngine` plus pure testable helpers (`validateActionsManifest`, `computeHealthScore`, `computeCleanupUiState`, `matchCatalogApp`, `escapeHtml`, `buildReportHtml`). Handles manifest validation, SHA-256 integrity verification & regeneration, audit journal, undo persistence, `stdin` credential piping, restore points, installer queue, 3-way parallel diagnostics, lab policy orchestration, AI Lab, and A4 PDF/HTML/JSON/CSV reporting.
- **`preload.js` (119 lines)** — Sandboxed `contextBridge` exposing 17 explicit namespaces (`window`, `system`, `catalog`, `actions`, `integrity`, `installer`, `apps`, `diagnose`, `repair`, `cleanup`, `ai`, `internals`, `storage`, `reports`, `settings`, `logs`, `scripts`) with zero raw Node/Electron primitives leaked.

### 2. Renderer Process (`src/renderer/`)
- **`index.html` (701 lines) / `styles.css` (1,223 lines) / `app.js` (3,797 lines)** — Framework-free retro-modern UI (0px corners, 2px borders, hard offset shadows, Dark Phosphor & Paper Light themes, CSS custom property tokens, locally bundled `Inter` and `JetBrains Mono` fonts).
- **13 Screens:** `[01]` Dashboard, `[02]` Install, `[03]` Apps, `[04]` Diagnose, `[05]` Repair, `[06]` Cleanup, `[07]` Lab Policy, `[08]` AI Lab, `[09]` Reports, `[10]` Logs, `[11]` Internals, `[12]` Storage, `[13]` Settings.
- Repair (`[05]`) and Cleanup (`[06]`) render dynamically from `catalog/actions.json` with risk badges, inline options, `[ PREVIEW ]`, `[ RUN ]`, and `[ UNDO ]`.

### 3. PowerShell 5.1 System Engine (`scripts/` — 80 `.ps1` + 5 `.py`)
- **`common/common.ps1`** — Shared helpers: `Get-ToolkitRoot`, `Test-IsAdmin`, `Write-Progress2`, `Write-Change`, `Test-ProtectedPath`, `Get-FolderSizeSafe`, `Test-SafeHostName`, `Format-EventMessageSummary`, `Format-ClockSkew`, `Find-DomainController`, `Get-NtpUtcTime`, `Get-ClockSkewVsHost`, `Set-W32TimeUnlimitedPhase`, `Sync-SystemClock`, and `Write-Result`.
- **Cleanup (`clean_*.ps1`, 11):** `clean_temp`, `clean_wu_cache`, `clean_delivery_opt`, `clean_thumbs_icons`, `clean_wer_dumps`, `clean_browsers`, `clean_app_caches`, `clean_recycle`, `clean_old_profiles`, `clean_winold`, `clean_dism`.
- **Repairs & Resets (19 manifest actions):** `fix_run.ps1` (`sfc`, `dism`, `dns_flush`, `wmi_repair`, `time_sync`, `chkdsk_schedule`), `reset_net`, `reset_wu`, `reset_spooler`, `reset_audio`, `reset_store_cache`, `reset_icon_search`, `reset_gpo`, `reset_office_repair`, `reset_browser`, `repair_domain_trust` (in-place repair + lockout-guarded Workgroup fallback; `stdin`-only creds), `repair_enable_local_admin` (enable existing local account via ADSI with undo), `repair_gpu_drivers` (Intel/AMD/NVIDIA; `.inf`/`.cab`, GitHub Release/Campus URL, Microsoft Update Catalog PCI ID auto-fetch, and Windows Update fallback), and `internals_policy_unlock` (reversible TaskMgr/Regedit/CMD/Explorer/WU/Defender/IFEO unlocker).
- **Diagnostics (12):** `diag_hardware`, `diag_storage`, `diag_memory`, `diag_drivers` (PCI ID vendor detection, resolution/DPI, parallel 7-host reachability), `diag_windows`, `diag_events`, `diag_startup`, `diag_security`, `diag_network`, `diag_peripherals`, `diag_lab`, `diag_domain` (AD/UAC format, DC/DNS TCP checks, Kerberos skew, NETLOGON errors, ADSI local admins).
- **Internals (`[11]`, embedded C# interop):** `sys_processes` (Authenticode & TCP ports), `sys_process_control` (critical-OS blocklist), `sys_file_locks` (`Add-Type` P/Invoke to `rstrtmgr.dll`), `sys_autoruns` (Run/Startup/Scheduled Tasks/Winlogon), `sys_services` (blocks stopping/disabling critical services like `RpcSs`).
- **Storage (`[12]`, embedded C# interop):** `storage_space_analyzer` (compiled `.NET DirectoryInfo` scanner), `storage_disks_smart`, `storage_bitlocker`, `storage_vss` (shadow copy listing, traversal-guarded browse/restore, create).
- **Lab Policy (`scripts/labcleanup/`, 8 ordered tasks):** `cleanup_wallpaper`, `cleanup_lockscreen`, `cleanup_desktop`, `cleanup_taskbar`, `cleanup_nosleep`, `cleanup_startup_task`, `cleanup_shutdown_task`, `cleanup_gpu_restart` (plus `labcleanup_common.ps1` and `labcleanup_startup_runner.ps1`).
- **AI Lab (`ai_*.ps1` + `scripts/ai/smoke_*.py`):** GPU/CUDA detection, Python/Conda scanner, venv template create/list/test/delete, Ollama/LM Studio, WSL2/Docker.
- **Standalone Network Utilities (6 scripts, ready for Network Toolbox UI):** `net_dns.ps1`, `net_ping.ps1`, `net_port.ps1`, `net_reach.ps1`, `net_trace.ps1`, `net_wifi_profiles.ps1`.

### 4. Build, Integrity & CI (`tools/generate_integrity.js`, `.github/workflows/ci.yml`)
- `npm run build` runs `node tools/generate_integrity.js` before `electron-builder --win portable`, bundling `integrity.json` (98 LF-normalized files) alongside `scripts/`, `catalog/`, and `assets/` via `extraResources`.
- `.gitattributes` enforces LF line endings across scripts, catalog, source, and docs so SHA-256 hashes verify identically on developer PCs and GitHub Actions (`windows-latest`).
- CI runs PowerShell 5.1 AST parsing, manifest & integrity checks, unit tests, and bounded-concurrency Windows integration tests on every push and PR to `main`.
