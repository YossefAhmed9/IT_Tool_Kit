# IT Toolkit — Baseline Repository & Feature Audit (ITK-001)

| Field | Value |
|---|---|
| **Audit Date** | 2027-01-02 |
| **Baseline Commit** | `bc02bd9` (`feat: add multi-method Domain Problem Solver and enhance domain diagnostics & trust repair`) |
| **Package Version** | `1.2.0` (`package.json`) — v1.2.0+ baseline |
| **Roadmap Reference** | **ITK-001** in [`IT_Toolkit_Execution_Roadmap.md`](../IT_Toolkit_Execution_Roadmap.md) |
| **Scope** | Electron main/preload/renderer, screens, PowerShell & Python scripts, manifests/catalogs, IPC surface, tests, integrity/build/CI pipeline, and M0–M10 feature readiness matrix |

> **Current State Note:** This document preserves the historical `bc02bd9` (ITK-001) baseline audit verbatim.
> For current post-M0–M10, JARVIS MeshCentral 1.1.57 Fleet Console, Domain Problem Solver, and CPU & GPU BIOS state (**22 screens**, **74 actions**, **156 wrapped IPC handlers**, **27 preload namespaces**, **129 integrity-tracked files**), see [`ARCHITECTURE.md`](../ARCHITECTURE.md), [`FEATURES.md`](../FEATURES.md), [`SECURITY.md`](../SECURITY.md), and [`TROUBLESHOOTING_SECURITY_RECOVERY.md`](TROUBLESHOOTING_SECURITY_RECOVERY.md).

> **Purpose:** Establish a verified, factual baseline of the repository before starting M0 hardening, M1 Network Toolbox, and M2 Guided Troubleshooting work. Every count and symbol below is measured directly from the repository at commit `bc02bd9`.
>
> **Known Documentation Drift:** `ARCHITECTURE.md` still cites `50 actions`, `80 .ps1` scripts, and `98 tracked files`. At commit `bc02bd9` (which added `domain_fix_toolkit` / `scripts/repair_domain_methods.ps1`), the actual baseline counts are **51 actions**, **81 `.ps1` scripts**, and **99 integrity-tracked files**.

---

## 1. Repository Inventory Summary

| Area | Baseline Count | Planned (Current Cycle) | Notes |
|---|---:|---:|---|
| Electron source files (`src/`) | 7 files (8,265 lines) | Modular additions (`ipc/`, `screens/`) | Zero runtime npm dependencies; Electron `^35.0.0`, `electron-builder` `^26.0.12` |
| UI screens | 13 (`[01]`–`[13]`) | +2 (`[14]` Network Toolbox, `[15]` Guided Troubleshooting) | Classic retro-terminal design (`0px` corners, Dark/Light themes) |
| PowerShell scripts (`scripts/**/*.ps1`) | 81 | +3 planned M1 scripts (`net_adapters_ip`, `net_connections`, `net_subnet_scan`) | Strict Windows PowerShell 5.1 target |
| Python AI smoke tests (`scripts/ai/*.py`) | 5 | 0 | Invoked by `ai_env_test.ps1` |
| Catalog files (`catalog/`) | 13 (8 JSON + 5 `envs/*.txt`) | +1 (`catalog/workflows.json` for M2) | Drives actions, installer, presets, health rules, lab policy, GPU compat |
| Manifest actions (`catalog/actions.json`) | 51 | +9 M1 network actions (60 total) | 8 baseline categories |
| IPC invoke handlers (`ipcMain.handle`) | 57 (3 `window:*` + 54 subsystem) | +`scripts:cancel`, `network:*`, `troubleshoot:*` | Currently lacks sender validation & handler-level allowlists (M0 target) |
| IPC push events (`webContents.send`) | 5 | Optional progress/cancel events | Exposed via `preload.js` listeners |
| `contextBridge` namespaces (`window.ittoolkit`) | 17 | +`network`, `troubleshoot` | `contextIsolation: true`, `nodeIntegration: false` |
| Integrity-tracked files (`integrity.json`) | 99 | Updated on every build | All files under `scripts/` (86) + `catalog/` (13), SHA-256 LF-normalized |
| Test suites (`test/`) | 11 (10 Node + 1 Pester, 80 cases) | Expanded M0/M1/M2 suites | `common.Tests.ps1` is not currently run in `.github/workflows/ci.yml` |
| Build & helper tools (`tools/`) | 2 | 0 | `generate_integrity.js`, `gha_reporter.js` |

---

## 2. Detailed Component Inventory

### 2.1 Electron Application (`src/` — 7 files, 8,265 lines)

| File | Lines | Role |
|---|---:|---|
| `src/main/main.js` | 208 | Entry point; headless CLI detection (`parseCliArgs`), frameless `BrowserWindow` (`1280×800`, min `1100×700`, `contextIsolation: true`, `nodeIntegration: false`), offscreen A4 PDF rendering (`printToPDF`), registers all 57 `ipcMain.handle` channels and forwards 5 `webContents.send` push events. |
| `src/main/cli.js` | 156 | Headless CLI parser and runner (`--list`, `--run <id>`, `--mode Preview\|Apply\|Undo`, `--param k=v`, `--json`, `--silent`, `--report`, `--lab`, `--room`, `--technician`). Exit codes: `0` (ok/warn), `1` (error/fail), `2` (`needs_admin`), `3` (bad args/unknown action). |
| `src/main/engine.js` | 1,873 | `ToolkitEngine` class + pure helpers (`validateActionsManifest`, `computeHealthScore`, `computeCleanupUiState`, `matchCatalogApp`, `escapeHtml`, `buildReportHtml`). Handles manifest validation, integrity verification/regeneration, audit JSONL journal, undo store, `stdin` credential piping, restore point pre-checks, installer queue, 3-way parallel diagnostics, lab policy orchestration, AI Lab, inventory/health checks, and report generation/CSV merge. |
| `src/main/preload.js` | 120 | Sandboxed `contextBridge` exposing `window.ittoolkit` with 17 namespaces: `window`, `system`, `catalog`, `actions`, `integrity`, `installer`, `apps`, `diagnose`, `repair`, `cleanup`, `ai`, `internals`, `storage`, `reports`, `settings`, `logs`, `scripts`. No raw Node/Electron globals leaked. |
| `src/renderer/index.html` | 701 | Shell layout, sidebar navigation (`[01]`–`[13]`), top status bar, banners, modals, and screen containers. |
| `src/renderer/styles.css` | 1,226 | Design token system (Dark Phosphor & Paper Light themes), `0px` corner styling, locally bundled `Inter` and `JetBrains Mono` fonts (`assets/fonts/`). |
| `src/renderer/app.js` | 3,981 | Monolithic renderer state, IPC wiring, dynamic catalog rendering, modals, startup auto-elevation flow, and all 13 screens. *(High-priority incremental split target in M0.)* |

**Bundled static assets (`assets/`):** `fonts/Inter-Regular.ttf`, `fonts/Inter-SemiBold.ttf`, `fonts/JetBrainsMono-Bold.ttf`, `fonts/JetBrainsMono-Regular.ttf`.

### 2.2 Renderer Screens (13 Baseline + 2 Planned)

| Index | `data-screen` ID | Label | Hotkey | Status |
|---|---|---|---|---|
| `[01]` | `dashboard` | Dashboard | `Ctrl+1` | Existing |
| `[02]` | `install` | Install | `Ctrl+2` | Existing |
| `[03]` | `apps` | Apps | `Ctrl+3` | Existing |
| `[04]` | `diagnose` | Diagnose | `Ctrl+4` | Existing |
| `[05]` | `repair` | Repair | `Ctrl+5` | Existing |
| `[06]` | `disk_cleanup` | Cleanup | `Ctrl+6` | Existing |
| `[07]` | `cleanup` | Lab Policy | `Ctrl+7` | Existing |
| `[08]` | `ai_lab` | AI Lab | `Ctrl+8` | Existing |
| `[09]` | `reports` | Reports | `Ctrl+9` | Existing |
| `[10]` | `logs` | Logs | `Ctrl+0` | Existing |
| `[11]` | `internals` | Internals | — | Existing |
| `[12]` | `storage` | Storage | — | Existing |
| `[13]` | `settings` | Settings | — | Existing |
| `[14]` | *(planned)* | Network Toolbox | *(planned)* | Planned (M1) |
| `[15]` | *(planned)* | Guided Troubleshooting | *(planned)* | Planned (M2) |

### 2.3 Scripts Inventory (`scripts/` — 81 `.ps1` + 5 `.py` = 86 Files)

| Domain / Group | Count | Files |
|---|---:|---|
| Shared Library (`common/`) | 1 | `common/common.ps1` (`Get-ToolkitRoot`, `Test-IsAdmin`, `Write-Progress2`, `Write-Change`, `Test-ProtectedPath`, `Get-FolderSizeSafe`, `Test-SafeHostName`, `Format-EventMessageSummary`, `Format-ClockSkew`, `Find-DomainController`, `Get-NtpUtcTime`, `Get-ClockSkewVsHost`, `Set-W32TimeUnlimitedPhase`, `Sync-SystemClock`, `Write-Result`) |
| Cleanup (`clean_*.ps1`) | 11 | `clean_app_caches.ps1`, `clean_browsers.ps1`, `clean_delivery_opt.ps1`, `clean_dism.ps1`, `clean_old_profiles.ps1`, `clean_recycle.ps1`, `clean_temp.ps1`, `clean_thumbs_icons.ps1`, `clean_wer_dumps.ps1`, `clean_winold.ps1`, `clean_wu_cache.ps1` |
| Diagnostics (`diag_*.ps1`) | 12 | `diag_domain.ps1`, `diag_drivers.ps1`, `diag_events.ps1`, `diag_hardware.ps1`, `diag_lab.ps1`, `diag_memory.ps1`, `diag_network.ps1`, `diag_peripherals.ps1`, `diag_security.ps1`, `diag_startup.ps1`, `diag_storage.ps1`, `diag_windows.ps1` |
| Multi-action Repair Runner | 1 | `fix_run.ps1` (handles `sfc`, `dism`, `dns_flush`, `wmi_repair`, `time_sync`, `chkdsk_schedule`, plus legacy aliases) |
| Resets (`reset_*.ps1`) | 9 | `reset_audio.ps1`, `reset_browser.ps1`, `reset_gpo.ps1`, `reset_icon_search.ps1`, `reset_net.ps1`, `reset_office_repair.ps1`, `reset_spooler.ps1`, `reset_store_cache.ps1`, `reset_wu.ps1` |
| Domain / Admin / GPU Repairs (`repair_*.ps1`) | 4 | `repair_domain_methods.ps1`, `repair_domain_trust.ps1`, `repair_enable_local_admin.ps1`, `repair_gpu_drivers.ps1` |
| Policy Unlocker | 1 | `internals_policy_unlock.ps1` |
| System / Internals (`sys_*.ps1`) | 8 | `sys_autoruns.ps1`, `sys_file_locks.ps1`, `sys_identity.ps1`, `sys_metrics.ps1`, `sys_process_control.ps1`, `sys_processes.ps1`, `sys_services.ps1`, `sys_status.ps1` |
| Storage (`storage_*.ps1`) | 4 | `storage_bitlocker.ps1`, `storage_disks_smart.ps1`, `storage_space_analyzer.ps1`, `storage_vss.ps1` |
| Lab Policy (`labcleanup/`) | 10 | `labcleanup_common.ps1`, `labcleanup_startup_runner.ps1`, `cleanup_wallpaper.ps1`, `cleanup_lockscreen.ps1`, `cleanup_desktop.ps1`, `cleanup_taskbar.ps1`, `cleanup_nosleep.ps1`, `cleanup_startup_task.ps1`, `cleanup_shutdown_task.ps1`, `cleanup_gpu_restart.ps1` |
| AI Lab (`ai_*.ps1`) | 8 | `ai_env_create.ps1`, `ai_env_delete.ps1`, `ai_env_list.ps1`, `ai_env_test.ps1`, `ai_gpu.ps1`, `ai_llm.ps1`, `ai_python.ps1`, `ai_virt.ps1` |
| Network Utilities (`net_*.ps1`, ready for M1 UI) | 6 | `net_dns.ps1`, `net_ping.ps1`, `net_port.ps1`, `net_reach.ps1`, `net_trace.ps1`, `net_wifi_profiles.ps1` *(not yet registered in `catalog/actions.json`)* |
| Lifecycle / Installer / Inventory Helpers | 6 | `elevate_relaunch.ps1`, `install_run.ps1`, `inv_apps.ps1`, `inv_health.ps1`, `restore_point.ps1`, `uninstall_run.ps1` |
| **Total `.ps1` scripts** | **81** | |
| Python AI smoke tests (`scripts/ai/*.py`) | 5 | `smoke_cv.py`, `smoke_dl_cpu.py`, `smoke_dl_cuda.py`, `smoke_ml_basic.py`, `smoke_nlp.py` |

**Security note on `net_wifi_profiles.ps1`:** Runs `netsh wlan show profiles` and `netsh wlan show interfaces` without `key=clear`; never reads or returns Wi-Fi passwords.

**Security note on `storage_bitlocker.ps1`:** `ExportKey` writes recovery passwords directly to a timestamped `.txt` file under `ExportDir` (default `reports/`) and does not print or log the recovery password to stdout/RESULT/audit.

### 2.4 Catalog & Manifests (`catalog/` — 13 Baseline Files + 1 Planned)

| File | Schema / Count | Role |
|---|---|---|
| `catalog/actions.json` | `schemaVersion: 1`, **51** baseline actions (+9 planned M1 network actions) | Action manifest: `cleanup` (11), `repair` (20), `diagnose` (9), `security` (1), `network` (1), `lab` (1), `internals` (4), `storage` (4). See [`PRIVILEGE_MATRIX.md`](./PRIVILEGE_MATRIX.md) for the full 51 + 9 table. |
| `catalog/apps.json` | `schemaVersion: 1`, **41** apps | Software catalog (`needsAdmin: true` on 21). **Gap:** 0 entries currently specify `sha256` and 0 have `verified: true`. |
| `catalog/presets.json` | **6** presets | `ai_lab_standard`, `ai_lab_gpu`, `data_science`, `llm_workshop`, `general_lab`, `tech_utilities`. |
| `catalog/health_rules.json` | `schemaVersion: 1`, **5** rules | Installed-app health verification rules. |
| `catalog/cleanup_tasks.json` | **8** ordered tasks | Lab Policy tasks (`wallpaper`, `lockscreen`, `desktop`, `taskbar`, `nosleep`, `startup_task`, `shutdown_task`, `gpu_restart`). |
| `catalog/cleanup_allowed_items.json` | `allowedNames` (1) | Desktop items preserved by `cleanup_desktop.ps1`. |
| `catalog/cleanup_protected_paths.json` | `schemaVersion: 1`, 2 protected paths, 8 protected users | Guardrail list referenced by cleanup scripts (`Test-ProtectedPath`). |
| `catalog/gpu_compat.json` | `retrievedOn: 2026-12-20`, 4 rows | Reference GPU driver compatibility entries. |
| `catalog/envs/*.txt` | **5** requirement files | `cv.txt`, `dl_cpu.txt`, `dl_cuda.txt`, `ml_basic.txt`, `nlp.txt` (AI Lab venv templates). |
| `catalog/workflows.json` *(planned)* | Planned (M2) | Deterministic guided troubleshooting workflow definitions. |

### 2.5 IPC Surface (`src/main/main.js` & `src/main/preload.js`)

**Total baseline invoke handlers:** **57** (`3` window controls + `54` subsystem channels).  
**Total push events:** **5**.  
**Current M0 hardening status:** **No IPC sender validation** (`event.senderFrame` / main-frame URL check) and **no strict handler-level allowlists** on several script/path/arg channels (`diagnose:runOne`, `ai:runTab`, `installer:uninstall`, `system:openPath`, `system:openFolder`, `reports:mergeCsv`). All handlers are scheduled for hardening in M0.

| Namespace | Invoke Channels (`ipcMain.handle`) | Count | M0 Hardening Notes |
|---|---|---:|---|
| `window:*` | `window:minimize`, `window:maximize`, `window:close` | 3 | Add sender check |
| `system:*` | `system:info`, `system:status`, `system:identity`, `system:metrics`, `system:elevate`, `system:openPath`, `system:openExternal`, `system:openFolder` | 8 | `openExternal` checks `^https?://`; `openPath` & `openFolder` accept arbitrary fallback paths (restrict to canonical allowlist/writable roots) |
| `catalog:*` | `catalog:load`, `catalog:saveUserPreset` | 2 | Validate preset name & appId array |
| `actions:*` | `actions:list`, `actions:run`, `actions:getUndoIds` | 3 | Already validates `actionId` against manifest & `mode` enum; normalize params/result shape |
| `integrity:*` | `integrity:status`, `integrity:regenerate` | 2 | Add sender check & explicit confirmation guard |
| `installer:*` | `installer:run`, `installer:cancel`, `installer:uninstall`, `installer:getInstalledStatus`, `installer:savePending`, `installer:consumePending` | 6 | `installer:uninstall` forwards raw `args` directly to `uninstall_run.ps1` (lock down) |
| `apps:*` | `apps:scan`, `apps:getLast`, `apps:checkHealth`, `apps:fix`, `apps:repair`, `apps:uninstall`, `apps:exportCsv` | 7 | Validate `appObj` shape & avoid trusting arbitrary uninstall command strings |
| `diagnose:*` | `diagnose:runAll`, `diagnose:runOne`, `diagnose:getLast` | 3 | `runOne` forwards raw `script` parameter to `engine.runScript` (allowlist `DIAG_SCRIPTS`) |
| `repair:*` | `repair:run` | 1 | Delegates to `engine.runAction` |
| `cleanup:*` | `cleanup:checkAll`, `cleanup:runTask`, `cleanup:runAll`, `cleanup:getLast` | 4 | Validate `mode` enum (`Check`/`Preview`/`Apply`) & `taskId` |
| `ai:*` | `ai:runTab`, `ai:listEnvs`, `ai:deleteEnv` | 3 | `ai:runTab` forwards arbitrary `script` & `args` (allowlist `ai_*.ps1` + validated flags); validate `template` in `deleteEnv` |
| `internals:*` | `internals:listProcesses`, `internals:inspectProcess`, `internals:pickPath` | 3 | Validate numeric `pid` & dialog `kind` |
| `storage:*` | `storage:analyzeSpace`, `storage:getDisksSmart`, `storage:openDiskMgmt` | 3 | Validate/canonicalize `rootPath` & numeric bounds |
| `reports:*` | `reports:list`, `reports:generate`, `reports:mergeCsv` | 3 | `mergeCsv` uses `path.join(dir, f)` without basename/traversal guard (harden) |
| `settings:*` | `settings:get`, `settings:update` | 2 | Allowlist known keys & types in `saveSettings` |
| `logs:*` | `logs:list`, `logs:audit`, `logs:path`, `logs:export` | 4 | Add sender check |
| **Subtotal (subsystem)** | | **54** | |
| **Total (`ipcMain.handle`)** | | **57** | 3 `window:*` + 54 subsystem |

**Push events (`webContents.send` — 5 total):**
1. `logs:entry` — live session log entry.
2. `logs:auditEntry` — live append-only audit journal entry.
3. `scripts:progress` — parsed `PROGRESS:<pct>|<text>` events from PowerShell scripts.
4. `settings:changed` — updated settings broadcast.
5. `install:update` — per-app installer queue progress/status.

**Planned IPC additions (current execution cycle):** `scripts:cancel` (M0), `network:*` (M1), `troubleshoot:*` (M2).

### 2.6 Test Suites (`test/` — 11 Files, 80 Test Cases)

| File | Type | Test Cases | In `.github/workflows/ci.yml`? |
|---|---|---:|---|
| `test/engine.test.js` | Node (`node:test`) | 7 | Yes (`validate-and-unit` via `npm run test:unit`) |
| `test/health_score.test.js` | Node (`node:test`) | 3 | Yes (`validate-and-unit` via `npm run test:unit`) |
| `test/phase0.test.js` | Node (`node:test`) | 6 | Yes (`integration-windows`) |
| `test/phase1.test.js` | Node (`node:test`) | 5 | Yes (`integration-windows`) |
| `test/scripts.test.js` | Node (`node:test`) | 5 | Yes (`integration-windows`) |
| `test/domain.test.js` | Node (`node:test`) | 13 | Yes (`integration-windows`) |
| `test/drivers.test.js` | Node (`node:test`) | 10 | Yes (`integration-windows`) |
| `test/internals.test.js` | Node (`node:test`) | 9 | Yes (`integration-windows`) |
| `test/storage.test.js` | Node (`node:test`) | 7 | Yes (`integration-windows`) |
| `test/labcleanup.test.js` | Node (`node:test`) | 7 | Yes (`integration-windows`) |
| `test/common.Tests.ps1` | Pester (PowerShell) | 8 | **No** (manual/local only) |
| **Total** | | **80** | 10 of 11 suites wired into CI |

### 2.7 Build, Integrity & CI Pipeline

- **`package.json` scripts:**
  - `start`: `electron .`
  - `test`: `node --test --test-concurrency=2 test/*.test.js`
  - `test:unit`: `node --test test/engine.test.js test/health_score.test.js`
  - `integrity`: `node tools/generate_integrity.js`
  - `build`: `node tools/generate_integrity.js && electron-builder --win portable`
- **`tools/generate_integrity.js`:** Walks `scripts/` and `catalog/`, sorts relative paths, computes lowercase SHA-256 digests, writes `integrity.json` (`schemaVersion: 1`, `generatedAt`, `files` map with **99** entries).
- **`extraResources`:** Packages `scripts/`, `catalog/`, `assets/`, and `integrity.json` outside the ASAR so scripts and manifests are directly executable and verifiable.
- **`requestedExecutionLevel`:** `"asInvoker"` (portable target: `dist/ITToolkit.exe`).
- **`.github/workflows/ci.yml`:** Runs on push/PR to `main` and `workflow_dispatch` on `windows-latest` with Node 22:
  1. `validate-and-unit`: PowerShell 5.1 AST syntax parse across all `scripts/**/*.ps1`, `loadActions()` + `verifyIntegrity()` validation, and `npm run test:unit`.
  2. `integration-windows`: Runs the 8 remaining `.test.js` suites sequentially using `tools/gha_reporter.js`. Does not run `test/common.Tests.ps1` and does not run an Electron smoke test or build artifact signing.

---

## 3. Roadmap Feature Inventory Matrix (M0–M10)

Status legend:
- **Existing** — implemented and present in baseline code/manifests.
- **Partial** — meaningful foundation exists, but roadmap requirements are incomplete.
- **Missing** — not yet implemented.
- **Needs verification** — code exists or claims support, but requires runtime/environment validation before relying on it.

| Milestone | Work Area / Capability | Status | Evidence / Files | Notes |
|---|---|---|---|---|
| **M0** | Repository & feature baseline audit (ITK-001) | Existing | `docs/BASELINE_AUDIT.md` | Completed by this audit at `bc02bd9`. |
| **M0** | Standard-user startup & UAC privilege matrix (ITK-002) | Needs verification | `package.json`, `scripts/elevate_relaunch.ps1`, `docs/PRIVILEGE_MATRIX.md` | Code implements `asInvoker` + `autoElevateOnStart` (default `true`) + `--no-auto-elevate`; needs manual standard-user & admin matrix execution on Windows. |
| **M0** | IPC sender validation & payload shape validation (ITK-003) | Missing | `src/main/main.js` | 0 sender checks and minimal payload validation across 57 invoke handlers. |
| **M0** | Script / executable allowlist (ITK-005) | Partial | `src/main/engine.js` (`runAction`), `src/main/main.js` | `actions:run` looks up `catalog/actions.json`, but `diagnose:runOne`, `ai:runTab`, `installer:uninstall`, and `system:openFolder`/`openPath` accept unvalidated renderer inputs. |
| **M0** | Normalized action metadata & result schema (ITK-004) | Partial | `catalog/actions.json`, `scripts/common/common.ps1` (`Write-Result`), `src/main/engine.js` (`normalizeScriptResult`) | Manifest has `id/category/risk/needsAdmin/supportsPreview/supportsUndo/params/estimatedSeconds/tags`; lacks standardized `timeout`, `prerequisites`, and `verification` fields in schema. Result lacks `findings`, `warnings`, `verification`, `outputRefs`, `rollbackRef`. |
| **M0** | Cancellation, timeout & process cleanup | Partial | `src/main/engine.js` (`runScript`, `cancelInstall`) | `runScript` enforces timeout with `taskkill /T /F /PID`; only `installer:cancel` exists — no generic `scripts:cancel` or abort controller for arbitrary long-running actions/scans. |
| **M0** | Path validation & canonicalization | Partial | `scripts/common/common.ps1` (`Test-ProtectedPath`), `scripts/storage_vss.ps1` | Cleanup & VSS check protected paths/traversal; `main.js` (`openPath`, `openFolder`), `storage:analyzeSpace`, and `reports:mergeCsv` lack centralized canonicalization. |
| **M0** | Installer trust states (`Verified`/`Signed`/`Unknown`/`Invalid`), SHA-256 & Authenticode | Partial | `src/main/engine.js` (`_downloadUrlInstaller`, `installApps`), `catalog/apps.json` | Engine verifies `inst.sha256` when present and enforces `https://`, but 0/41 catalog apps define `sha256`, 0/41 have `verified: true`, and Authenticode verification is not implemented for installers. |
| **M0** | Managed policy (domain/MDM) detection | Partial | `src/main/engine.js` (`computeCleanupUiState`), `scripts/labcleanup/*`, `scripts/internals_policy_unlock.ps1`, `scripts/reset_gpo.ps1` | Lab cleanup surfaces `managedBy`, and `internals_policy_unlock` targets policy keys; no unified MDM/Intune/GPO precedence detector warning before overwriting enforced policy. |
| **M0** | Secret redaction in logs/reports | Partial | `src/main/engine.js` (`stdin` cred piping), `scripts/net_wifi_profiles.ps1`, `scripts/storage_bitlocker.ps1` | Credentials piped via `stdin`, Wi-Fi keys omitted, BitLocker key written to file only. No centralized redaction filter on `engine.log()` / `runScript` stderr/stdout or audit entries. |
| **M0** | Modular split of `engine.js` (1,873 lines) & `app.js` (3,981 lines) | Missing | `src/main/engine.js`, `src/renderer/app.js` | Still monolithic; planned incremental split without big-bang rewrite. |
| **M0** | Regression tests & CI coverage | Partial | `test/*.test.js`, `test/common.Tests.ps1`, `.github/workflows/ci.yml` | 10 Node suites run in CI; `common.Tests.ps1` is excluded from CI, and IPC/security validator tests do not exist yet. |
| **M1** | Existing network scripts (`net_ping`, `net_dns`, `net_port`, `net_reach`, `net_trace`, `net_wifi_profiles`) | Existing | `scripts/net_*.ps1` | All 6 exist and output structured `RESULT:` JSON with `Test-SafeHostName` validation and no Wi-Fi keys; not yet wired into `catalog/actions.json` or UI. |
| **M1** | Network Toolbox UI screen `[14]` & navigation | Missing | — | Planned in M1 (`ITK-006`). |
| **M1** | Adapter/IP inventory, active connections/listening ports, scoped subnet scan | Missing | — | Planned as `net_adapters_ip.ps1`, `net_connections.ps1`, `net_subnet_scan.ps1` (`ITK-008`). |
| **M1** | Reusable network profiles (save/import/export) | Missing | — | Planned in M1 (`ITK-009`). |
| **M1** | Single-click network diagnostic bundle & report export | Missing | — | Planned in M1 (`ITK-010`). |
| **M1** | DNS record types (AAAA/CNAME/MX/TXT), configurable timeout/concurrency, cancel | Partial | `scripts/net_dns.ps1`, `scripts/net_ping.ps1` | `net_dns.ps1` currently queries `Type = 'A'` only; `net_ping.ps1` has no configurable timeout param or cancel hook. |
| **M2** | Guided Troubleshooting workflow schema (`catalog/workflows.json`) | Missing | — | Planned in M2 (`ITK-011`). |
| **M2** | Guided Troubleshooting UI screen `[15]` & branching engine | Missing | — | Planned in M2. |
| **M2** | Initial workflows (No Internet, Slow Computer, Domain, WU, GPU, Printer, Disk, Startup, BSOD, High CPU/RAM) | Missing | — | Underlying `diag_*.ps1` and repair actions already exist; orchestration workflows (`ITK-012`+) do not. |
| **M3** | Local/offline installer, auto-discovery & presets | Existing | `src/main/engine.js` (`_autoDiscoverLocalPrograms`, `installApps`), `catalog/apps.json`, `catalog/presets.json` | Offline `.exe`/`.msi`/portable `.zip`, WinGet fallback, URL download (`https://`), 6 presets, user presets. |
| **M3** | Package-source adapter interface (WinGet / Chocolatey / Scoop) | Partial | `scripts/install_run.ps1`, `scripts/uninstall_run.ps1` | WinGet is used inline; no formal adapter abstraction, Chocolatey, or Scoop support. |
| **M3** | Update Center (available updates, exclusions/pins, bulk update, baselines, schedules, cache, CVE) | Missing | `scripts/inv_health.ps1`, `catalog/health_rules.json` | Installed-app inventory and health check exist; update detection/pinning/bulk-update/scheduling do not. |
| **M4** | GPU driver diagnostics & multi-source repair | Existing | `scripts/diag_drivers.ps1`, `scripts/repair_gpu_drivers.ps1`, `catalog/gpu_compat.json` | Supports offline `.inf`/`.cab`, campus/GitHub URL, Microsoft Update Catalog PCI ID fetch, and Windows Update fallback. |
| **M4** | Full Driver Manager (inventory, export/backup/restore packs, diff, guarded removal) | Missing | — | Only GPU driver repair and `diag_drivers` exist today. |
| **M4** | Printer Manager (inventory, port test, job list/clear, add/remove, default, test page) | Partial | `scripts/diag_peripherals.ps1`, `scripts/reset_spooler.ps1`, `scripts/net_reach.ps1` | Basic printer error check, spooler reset, and TCP 9100/631/515 probe exist; full queue/driver/add/test-page manager does not. |
| **M5** | Workstation Provisioning Wizard (role profiles, preflight, resume, reboot-resume) | Missing | `catalog/presets.json`, `catalog/cleanup_tasks.json` | Software presets and Lab Policy scripts exist as building blocks; no unified provisioning engine/wizard. |
| **M5** | Autopilot / Intune guidance & OSDCloud evaluation | Missing | — | Deferred / optional per roadmap. |
| **M6** | Local hardware/OS identity & CSV/HTML/PDF/JSON reports | Existing | `scripts/sys_identity.ps1`, `scripts/sys_metrics.ps1`, `src/main/engine.js` (`generateReport`, `mergeReportsCsv`) | Point-in-time reports and lab CSV merge exist. |
| **M6** | Persistent Asset Inventory & Maintenance History records (per-machine ID, tickets, hardware log, trends) | Missing | `logs/audit.jsonl`, `config/state/last_scan.json` | Audit journal logs actions and `last_scan.json` overwrites previous scan; no multi-scan history or ticketed maintenance records. |
| **M6** | Health Score V2 (weighted categories, critical visibility, incomplete-scan tracking, configurable weights) | Partial | `src/main/engine.js` (`computeHealthScore`) | Current V1 formula is flat (`100 - 5*warn - 15*fail - min(15, 3*brokenApps)`); does not distinguish `unknown`/`needs_admin` incomplete checks or category weights. |
| **M7** | Bootable IT Recovery Environment (WinPE USB/ISO builder, offline servicing, crash dump tools) | Missing | — | Not started. |
| **M8** | Fleet Management & MeshCentral Integration (M8.1–M8.4) | Missing | `src/main/engine.js` (`mergeReportsCsv`), `src/main/cli.js` | Only offline CSV report merging and local headless CLI exist; no MeshCentral API integration, remote jobs, or Credential Manager secret store. |
| **M9** | Built-in Internals & Storage tools (processes, locks, autoruns, services, WizTree-style space, SMART, BitLocker, VSS) | Existing | `scripts/sys_*.ps1`, `scripts/storage_*.ps1` | Screens `[11]` Internals and `[12]` Storage already ship built-in implementations. |
| **M9** | External advanced integrations (Process Monitor/RAMMap/TCPView, minidump analyzer, driver store, advanced Event Viewer) | Missing | `scripts/diag_events.ps1` | Not integrated; policy requires verified source/hash/license review first. |
| **M10** | CI syntax/manifest/integrity/unit/integration tests | Partial | `.github/workflows/ci.yml`, `tools/generate_integrity.js` | Automated on `windows-latest`; `common.Tests.ps1` missing from CI, no Electron UI smoke test. |
| **M10** | Code signing, reproducible builds, release SHA-256 hashes, Windows support matrix, docs & screenshots | Missing / Needs verification | `package.json`, `integrity.json`, `ARCHITECTURE.md`, `SECURITY.md` | `integrity.json` covers `scripts/` + `catalog/` internally, but `dist/ITToolkit.exe` is unsigned and `ARCHITECTURE.md` has count drift. Full release hardening gate remains open. |

---

## 4. Recommended Immediate Next Steps (Current Execution Cycle)

1. **M0 Security & Foundation (ITK-002 to ITK-005):** Execute manual verification using [`PRIVILEGE_MATRIX.md`](./PRIVILEGE_MATRIX.md), add centralized IPC sender/payload validators and handler allowlists in `src/main/`, add `scripts:cancel` cancellation support, redact secrets from logs, and wire `test/common.Tests.ps1` into CI.
2. **M1 Network Toolbox (ITK-006 to ITK-010):** Register the 6 existing `net_*.ps1` scripts plus 3 new scripts (`net_adapters_ip`, `net_connections`, `net_subnet_scan`) in `catalog/actions.json`, build screen `[14]`, add reusable profiles, and add report export.
3. **M2 Guided Troubleshooting (ITK-011 to ITK-012+):** Introduce `catalog/workflows.json`, deterministic branching engine, screen `[15]`, and end-to-end `No Internet` and `Slow Computer` workflows linked to existing diagnostics and Preview/Apply/Undo repairs.
