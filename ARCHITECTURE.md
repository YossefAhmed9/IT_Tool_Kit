# IT Toolkit — Architecture (v2.0 Roadmap Completion)

IT Toolkit uses an **Electron 35 multi-process architecture** with **zero runtime npm dependencies**, a **vanilla HTML5/CSS3/ES2022+ renderer** (**22 screens**), a **manifest-driven action engine** (**73 actions** in `catalog/actions.json`, **11 workflows** in `catalog/workflows.json`, **5 baselines** in `catalog/baselines.json`, **6 provisioning profiles** in `catalog/provisioning_profiles.json`, **8 integrations** in `catalog/integrations.json`, **7 Health Score V2 categories** in `catalog/health_score_v2.json`), and a **PowerShell 5.1 system engine** (**98 `.ps1` scripts** + **5 Python AI smoke tests**) under `scripts/`.

## High-Level Data Flow

```text
Renderer (src/renderer/app.js + 9 screens/*.js plugins)  OR  Headless CLI (src/main/cli.js)
  ↕  IPC via contextBridge (window.ittoolkit — 26 namespaces; sandbox: true; CSP meta tag)
Preload (src/main/preload.js)
  ↕  ipcMain.handle via handleIpc / wrapIpcHandler (134 wrapped handlers: sender check + payload validators + allowlists)
Main Process (src/main/main.js + src/main/ipc/validators.js)
  ↕  EventEmitter & method calls
Core Engine (src/main/engine.js — ToolkitEngine)
  ├── engine/security-utils.js       (secret redaction, canonical paths, Authenticode/SHA-256 trust, ITK-004 envelope)
  ├── engine/network-engine.js       (M1: network tools, profiles, import/export, diagnostic bundle)
  ├── engine/troubleshoot-engine.js  (M2: 11 deterministic workflows, verification, maintenance history)
  ├── engine/package-engine.js       (M3: package-source adapters, WinGet/local/optional choco/scoop, baselines, cache, schedule)
  ├── engine/hardware-engine.js      (M4: driver inventory/packs/diff/guarded removal, printer & spooler manager)
  ├── engine/provisioning-engine.js  (M5: 6 profiles, preflight, idempotent/resumable runner, domain guard, reports)
  ├── engine/asset-engine.js         (M6: local asset inventory, maintenance records, retention/privacy purge)
  ├── engine/health-score-v2.js      (M6: weighted 7-category scoring v2.0.0, deductions, critical visibility, trends)
  ├── engine/winpe-engine.js         (M7: WinPE workspace/ISO/USB staging, offline tools, manifest verification)
  ├── engine/fleet-engine.js         (M8: optional MeshCentral client, DPAPI creds, RBAC/approvals, pilot/rollout jobs)
  ├── engine/integrations-engine.js  (M9: 8 built-in & external diagnostics with signature/hash/license checks)
  ├── catalog/*.json                 (actions 73, apps 41, presets 6, cleanup_tasks 8, workflows 11, baselines 5, provisioning_profiles 6, health_score_v2, integrations 8)
  ├── integrity.json                 (SHA-256 verification of 121 LF-normalized tracked files)
  ├── logs/audit.jsonl               (append-only redacted action audit journal)
  └── config/state/undo_store.json   (reversible Undo snapshots)
  ↕  child_process.spawn (powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File; env-splat wrapper; tree-kill cancel)
System Scripts (scripts/*.ps1, scripts/common/common.ps1, scripts/labcleanup/*.ps1, scripts/ai/*.py)
```

## Security & Hardening Controls
- **Sandboxed renderer & strict CSP:** `BrowserWindow` runs with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, and an explicit `Content-Security-Policy` meta tag (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none';`).
- **Validated IPC boundary (134 wrapped handlers):** Every `ipcMain.handle` registration passes through `handleIpc` → `wrapIpcHandler` (`src/main/main.js`) with sender verification, payload shape validation, and strict action/script/tool allowlists in `src/main/ipc/validators.js`.
- **Execution safety & cancellation:** Canonical script path validation (`canonicalizeScriptPath`), PowerShell 5.1 env-splat parameter forwarding for `[bool]` parameters, per-run timeouts, and Windows process-tree termination exposed via `scripts:cancel`.
- **Secret redaction, DPAPI & installer trust:** `redactSensitiveText` / `redactObject` scrub credentials, tokens, Wi-Fi keys, and recovery keys from logs/audit output. Fleet credentials are stored via Windows DPAPI (`scripts/cred_store.ps1`). `classifyInstallerTrust` and `inspectAuthenticodeSignature` classify installers/tools as `Verified`, `Signed`, `Unknown`, or `Invalid` via SHA-256 manifest checks and Authenticode inspection.
- **Additive ITK-004 result envelope:** `normalizeActionMetadata` and `normalizeOperationResult` attach normalized metadata and result fields (`status`, `duration`, `findings`, `warnings`, `changes`, `verification`, `outputRefs`, `rollbackRef`) alongside legacy fields for backward compatibility.
- **Standalone vs Fleet separation:** Fleet mode (`fleet-engine.js`) is strictly optional and disabled by default; standalone diagnosis, repair, cleanup, software install, provisioning, asset tracking, and WinPE staging operate offline without any server dependency.

## Layers & Source Files (`src/` — 28 files, 34,954 lines)

### 1. Main Process (`src/main/`)
- **`main.js` (1,144 lines)** — Detects headless CLI mode via `parseCliArgs()` (`--list`, `--run`, `--report`). Otherwise creates the sandboxed frameless `BrowserWindow` (1280×800, min 1100×700, `sandbox: true`), exposes offscreen A4 PDF rendering (`webContents.printToPDF`), wraps all **134 IPC handlers** via `handleIpc` / `wrapIpcHandler`, and forwards `log`, `audit`, `progress`, `settings`, and `install:update` events.
- **`ipc/validators.js` (958 lines)** — IPC sender validation, payload shape validators, typed parameter coercion, safe host/CIDR/port/slug/package/INF checks, WinPE USB request validation, Fleet config validation, maintenance record validation, provisioning validation, and strict allowlists (`ALLOWED_DIAG_SCRIPTS`, `ALLOWED_NETWORK_ACTION_IDS`, `ALLOWED_ADV_DIAG_TOOL_IDS`, etc.).
- **`cli.js` (157 lines)** — Parses CLI flags (`--list`, `--run <id>`, `--mode Preview|Apply|Undo`, `--param k=v`, `--json`, `--silent`, `--report`, `--lab`, `--room`, `--technician`) and maps outcomes to exit codes (`0/1/2/3`).
- **`engine.js` (2,242 lines)** — `ToolkitEngine` facade wiring all 10 domain engines plus manifest validation, SHA-256 integrity verification & regeneration, audit journal, undo persistence, `stdin` credential piping, restore points, installer queue, 3-way parallel diagnostics, lab policy orchestration, AI Lab, process-tree cancellation, and A4 PDF/HTML/JSON/CSV reporting.
- **`preload.js` (216 lines)** — Sandboxed `contextBridge` exposing **26 explicit namespaces** (`window`, `system`, `catalog`, `actions`, `integrity`, `installer`, `apps`, `diagnose`, `repair`, `cleanup`, `ai`, `internals`, `storage`, `reports`, `settings`, `logs`, `scripts`, `network`, `troubleshoot`, `packages`, `hardware`, `provisioning`, `assets`, `winpe`, `fleet`, `integrations`) with zero raw Node/Electron primitives leaked.

### 2. Domain Engines (`src/main/engine/`)
- **`security-utils.js` (349 lines)** — Secret redaction, canonical paths, Authenticode/SHA-256 trust classification, and additive ITK-004 metadata/result normalization.
- **`network-engine.js` (659 lines)** — Allowlisted Network Toolbox actions, saved diagnostic profile CRUD/import/export, and single-click diagnostic bundle (`source: 'network_bundle'`).
- **`troubleshoot-engine.js` (1,107 lines)** — Validates `catalog/workflows.json` (**11 workflows**), runs read-only diagnostic steps (`source: 'troubleshoot'`), evaluates deterministic rules, handles Preview/Apply/Undo remediation + re-verification, records maintenance history, and exports session reports.
- **`package-engine.js` (1,595 lines)** — M3 Update Center engine: package-source adapter layer (trusted local/offline + WinGet + optional Chocolatey/Scoop evaluation), trust badge mapping, update scan/bulk execution (`source: 'packages'`), exclusions/pins, **5 workstation baselines**, package list import/export, offline download cache metadata, vendor-gated rollback, and scheduled check/opt-in install config.
- **`hardware-engine.js` (798 lines)** — M4 Hardware Management engine: driver inventory, third-party driver pack export/import/diff, guarded removal (blocking boot/storage/network/critical drivers), printer & spooler inventory, host/port connectivity test, print job clearing, add/remove network printers, default printer, test page, and diagnostic report export.
- **`provisioning-engine.js` (1,759 lines)** — M5 Provisioning Wizard engine: **6 profiles** (5 built-in + Custom), preflight validation, dry-run/preview plan with dependency & idempotency flags, persisted step checkpoints for resume across interruptions/reboots, optional domain-join guard, lab policy/printer/AI profile integration, and provisioning report linking to asset records (`source: 'provisioning'`).
- **`asset-engine.js` (867 lines)** — M6 Asset Inventory engine: privacy-conscious local machine records, hardware/OS/app/driver snapshots, lab/room/group assignment, timestamped maintenance records with ticket/notes/report links, retention policy & purge, and JSON/HTML export.
- **`health-score-v2.js` (653 lines)** — M6 Health Score V2 (`formulaVersion: 2.0.0`): 7 weighted categories summing to **100** (`hardware_storage` 20, `windows_stability` 15, `security` 20, `network` 15, `drivers` 10, `applications` 10, `policy_compliance` 10), explicit critical issue visibility, itemized deductions with evidence, incomplete-coverage flagging (unknown checks never count as passes), and trend diffs against prior scans.
- **`winpe-engine.js` (414 lines)** — M7 WinPE Recovery Companion engine: workspace detection (Windows ADK / WinPE Add-on), ISO/USB staging with explicit target-device confirmation, offline driver/script injection, manifest-hashed build output, and offline disk/image/driver/crash/boot/network/recovery tool wrappers.
- **`fleet-engine.js` (2,130 lines)** — M8 Optional Fleet Management & MeshCentral engine: standalone-safe disabled-by-default config, DPAPI credential storage (`scripts/cred_store.ps1`), read-only device/group sync & asset mapping (handling offline/deleted/renamed/duplicated nodes), allowlisted remote diagnostics, role-based approval & pilot-before-group deployments, bulk-destructive lock, job expiry/replay protection, concurrency limits, maintenance windows, and policy checks.
- **`integrations-engine.js` (812 lines)** — M9 Advanced Diagnostics & Integrations engine: loads `catalog/integrations.json` (**8 tools**), verifies Authenticode signature/SHA-256 hash/license terms, distinguishes built-in scripts vs external utilities, launches verified local tools safely, and attaches structured output to asset maintenance history.

### 3. Renderer Process (`src/renderer/`)
- **`index.html` (748 lines) / `styles.css` (2,241 lines) / `app.js` (4,029 lines)** — Framework-free retro-modern UI (0px corners, 2px borders, dotted dividers, Dark Phosphor & Paper Light themes, CSS custom property tokens, CSP meta tag, locally bundled `Inter` and `JetBrains Mono` fonts). `SCREEN_ORDER` keeps indices `0..9` mapped to `Ctrl+1..0` and appends modular screens `[14]`–`[22]`.
- **9 Modular Screen Plugins (`src/renderer/screens/`, classic IIFEs registering on `window.ITToolkitScreens` before `app.js`):**
  - **`network.js` (1,872 lines)** — `[14]` Network Toolbox (7 tabs: Connectivity, IP Config, DNS, Ports & Connections, Routing, Wi-Fi, Profiles & Bundle).
  - **`troubleshoot.js` (1,256 lines)** — `[15]` Guided Troubleshooting (**11 deterministic workflows**).
  - **`updates.js` (1,590 lines)** — `[16]` Update Center (Updates, Sources, Baselines, Schedule & Cache).
  - **`hardware.js` (1,477 lines)** — `[17]` Hardware Manager (Drivers & Packs, Printers & Queues).
  - **`provisioning.js` (1,454 lines)** — `[18]` Provisioning Wizard (**6 profiles**, Preflight, Plan, Resume, Reports).
  - **`assets.js` (1,155 lines)** — `[19]` Asset Inventory & Health Score V2 (Inventory, Health V2, Maintenance, Retention).
  - **`recovery.js` (1,044 lines)** — `[20]` WinPE Recovery Environment (Workspace, Media/USB Builder, Offline Tools).
  - **`fleet.js` (1,480 lines)** — `[21]` Fleet Management (Optional MeshCentral: Overview, Devices, Diagnostics, Deployments, Policies, Settings & DPAPI).
  - **`advanced_diag.js` (748 lines)** — `[22]` Advanced Diagnostics & Integrations (**8 built-in & external tools**).
- **22 Screens:** `[01]` Dashboard, `[02]` Install, `[03]` Apps, `[04]` Diagnose, `[05]` Repair, `[06]` Cleanup, `[07]` Lab Policy, `[08]` AI Lab, `[09]` Reports, `[10]` Logs, `[11]` Internals, `[12]` Storage, `[13]` Settings, `[14]` Network, `[15]` Troubleshoot, `[16]` Updates, `[17]` Hardware, `[18]` Provision, `[19]` Assets, `[20]` Recovery, `[21]` Fleet, `[22]` Adv Diag.

### 4. PowerShell 5.1 System Engine (`scripts/` — 98 `.ps1` + 5 `.py`)
- **87 scripts** in `scripts/`, **1** shared helper library (`scripts/common/common.ps1`), **10** lab policy scripts in `scripts/labcleanup/`, and **5** Python smoke tests in `scripts/ai/`.
- **M3–M9 additions include:** `pkg_winget.ps1`, `pkg_schedule.ps1`, `drv_inventory.ps1`, `drv_manage.ps1`, `prn_manage.ps1`, `prov_system_config.ps1`, `winpe_builder.ps1`, `winpe_offline_tools.ps1`, `cred_store.ps1` (DPAPI credential vault), `diag_crash_dumps.ps1`, `diag_driver_store.ps1`, `diag_events_advanced.ps1`, and `diag_ram_analysis.ps1` (`Get-Counter` priority with WMI/CIM fallback).
- Existing cleanup (`clean_*.ps1`, 11), repair/reset (20 manifest actions), diagnostics (14 manifest actions), security (1), network (`net_*.ps1`, 10), internals (4, embedded C# `rstrtmgr.dll`), storage (4, embedded C# `.NET DirectoryInfo`), lab policy (8 ordered tasks), and AI Lab suites remain preserved.

### 5. Documentation, Build, Integrity & CI
- **Guides (`docs/` — 7 files):** `BASELINE_AUDIT.md`, `PRIVILEGE_MATRIX.md`, `WINPE_RECOVERY_GUIDE.md`, `WINDOWS_COMPATIBILITY.md`, `TROUBLESHOOTING_SECURITY_RECOVERY.md`, `DATA_PRIVACY_RETENTION.md`, `THIRD_PARTY_LICENSES.md`.
- **Tools (`tools/`):** `generate_integrity.js` (**121 LF-normalized files** → `integrity.json`), `generate_release_manifest.js` (release SHA-256 manifest builder), `gha_reporter.js`.
- **`.github/workflows/ci.yml`:** PowerShell 5.1 AST syntax check across all 98 scripts, validation of all catalogs (`actions.json` 73, `workflows.json` 11, `baselines.json` 5, `provisioning_profiles.json` 6, `health_score_v2.json` weight sum 100, `integrations.json` 8, `integrity.json` 121), unit tests, and Windows integration suites (13 existing suites + 7 M3–M10 suites wired: `packages_m3`, `hardware_m4`, `provisioning_m5`, `assets_m6`, `winpe_m7`, `fleet_m8`, `integrations_m9_m10`).
