# IT Toolkit — Built Features (v1.2.0+)

Complete inventory of every feature currently built in **IT Toolkit** (`dist/ITToolkit.exe`).

---

## 1. Overview & Packaging
- **Single-file portable Windows executable:** `dist/ITToolkit.exe` — zero installation required, runs directly from a USB drive.
- **Zero runtime npm dependencies:** Only `electron` (`^35.0.0`) and `electron-builder` (`^26.0.12`) as `devDependencies`.
- **Un-elevated startup (`asInvoker`):** Launches as a standard user by default (`autoElevateOnStart: false`) with a one-click **`[ ELEVATE ]`** UAC relaunch button (plus opt-in `autoElevateOnStart` setting and recovery tips if UAC rejects domain credentials).
- **Read-only USB fallback:** Automatically detects write-protected media and redirects logs, reports, and state files to `%TEMP%\ITToolkit\`.
- **UI & navigation:** Retro-modern Electron 35 + vanilla HTML5/CSS3/ES2022+ interface with Dark Phosphor & Paper Light themes, font scaling (`0.9x` / `1.0x` / `1.15x`), optional scanline overlay, collapsible sidebar, live terminal drawer (`` ` `` shortcut), toast notifications, confirmation modals, locally bundled `Inter` & `JetBrains Mono` fonts, and `Ctrl+1`–`Ctrl+0` shortcuts.
- **Manifest-driven action engine:** **60 actions** in `catalog/actions.json` (**11 cleanup**, **20 repair**, **12 diagnostic** [`diagnose`: 9, `security`: 1, `network`: 1, `lab`: 1], **9 network toolbox**, **4 internals**, **4 storage**).

---

## 2. All 14 Screens & Capabilities

### `[01]` Dashboard
- Live hardware gauges (3-second polling): **CPU**, **RAM**, **Disk C:**, **GPU**, and **Battery** (on laptops).
- **System Identity** panel: PC name, domain/workgroup, Windows edition/build, uptime, manufacturer, model, and serial number.
- **Health Score** card (0–100) and **Lab Standard** compliance meter (`0/8`–`8/8`).
- **Alerts (Last Scan)** list with click-to-jump straight into the failing diagnostic test.
- **Quick Actions:** Install Preset, Full Scan, Check Lab Policy, and New Report.

### `[02]` Install
- **41-app catalog** (`catalog/apps.json`) organized across 9 categories (`AI & Data Science`: 12, `Development`: 8, `Drivers`: 7, `Utilities`: 4, `System & Hardware`: 3, `Browsers`: 2, `Office & PDF`: 2, `Runtimes`: 2, `Media`: 1) plus `Campus Software` for auto-discovered local installers. `Drivers` includes 4 GitHub driver tools (`OpenDriverUpdater`, `Driver Store Explorer / RAPR`, `TinyNvidiaUpdateChecker`, `Radeon Software Slimmer`).
- **6 built-in presets** (`catalog/presets.json`): `AI Lab Standard` (8), `AI Lab GPU` (11), `Data Science` (12), `LLM Workshop` (12), `General Lab` (9), `Tech Utilities` (7), plus custom user presets (`config/user_presets.json`).
- **Auto-discovery of local files:** Detects offline `.exe`/`.msi` installers under `installers/` and portable `.zip` archives under `portable/`.
- **Install queue safeguards:** Dependency ordering, runtimes-first sorting, live per-app progress, cancel button, SHA-256 hash verification, **2 GB free-space guard**, and **Offline Mode** support.

### `[03]` Installed Apps
- Full inventory scan (`scripts/inv_apps.ps1`) matching installed programs against the catalog by winget ID, registry glob, or executable path.
- Per-app and bulk **Health Checks** (`scripts/inv_health.ps1`) classifying apps as `HEALTHY`, `WARNING`, `BROKEN`, `OUTDATED`, or `UNKNOWN`.
- **App Inspector:** `[ CHECK HEALTH ]`, `[ FIX ]`, `[ REPAIR ]`, `[ OPEN FOLDER ]`, and `[ UNINSTALL ]`.
- **CSV export** of the full inventory to `reports/`.

### `[04]` Diagnose
- **12 diagnostic scripts** (run 3-way parallel with `[ RUN ALL ]` or individually via `[ RUN ]`): Hardware, Storage (plus on-demand **`[ DISK SPEED TEST ]`**), Memory, Drivers, Windows OS, Event Logs, Startup & Services, Security, Network, Peripherals, Lab Standard Preset, and Domain & UAC.
- Status filters (`ALL`, `FAIL`, `WARN`, `OK`, `ADMIN`) and detailed Test Inspector.
- **Fast 1-click un-elevated checks:**
  - **`[ DOMAIN & UAC CHECK ]`** (`diag_domain.ps1` — 5 tests): AD membership/UAC login formats, DC/DNS & TCP `53/88/389/445` reachability, `NETLOGON` 14-day errors & trust health, Kerberos clock skew, and ADSI `WinNT://` local break-glass admins.
  - **`[ GPU & DRIVERS CHECK ]`** (`diag_drivers.ps1` — 5 tests): Problem PnP devices, Intel (`VEN_8086`) / AMD (`VEN_1002`) / NVIDIA (`VEN_10DE`) PCI ID vendor detection (including `Microsoft Basic Display Adapter`), display resolution/DPI scaling, driver age, and parallel 7-host campus reachability test.

### `[05]` Repair
Dynamically rendered from `catalog/actions.json` (**19 actions**) with risk badges (`SAFE` / `CAUTION` / `DESTRUCTIVE`), `ADMIN` / `RP` badges, **`[ PREVIEW ]`**, **`[ RUN ]`**, and **`[ UNDO ]`**:
- **Domain Trust Repair** (`repair_domain_trust.ps1`): DNS flush, DC check, clock sync, in-place secure channel repair (0 reboots), `stdin`-only credential modal, lockout-guarded optional Workgroup unjoin, and `last_domain.json` rejoin pre-fill.
- **Enable Existing Local Admin** (`repair_enable_local_admin.ps1`): Re-enables an existing disabled/locked local account via ADSI (never creates a new user), with optional password update via `stdin` and undo support.
- **Fix Graphics Drivers (Intel / AMD / NVIDIA)** (`repair_gpu_drivers.ps1`): Re-enables disabled display adapters, installs offline USB/UNC (`.inf`/`.cab`) or GitHub Release / Campus URL packs (optional SHA-256 verification), auto-fetches from **Microsoft Update Catalog** by PCI ID (`.cab`), falls back to Windows Update, and provides working mirror & GitHub links.
- **Windows Policy & Restriction Unlocker** (`internals_policy_unlock.ps1`): Scans and reversibly removes disabled Task Manager, Regedit, CMD, Explorer, Windows Update, Defender policy lockouts, and IFEO debugger hijacks.
- **15 additional system & service repairs:** `sfc`, `dism`, `net_reset`, `dns_flush`, `wu_reset`, `reset_spooler`, `reset_audio`, `reset_store_cache`, `reset_icon_search`, `reset_gpo`, `reset_office_repair`, `reset_browser`, `wmi_repair`, `time_sync`, `chkdsk_schedule`.

### `[06]` Cleanup
Dedicated disk space & cache cleanup screen (**11 actions** from `catalog/actions.json` with `[ SCAN ALL ]`, `[ SELECT SAFE ]`, `[ CLEAR ]`, `[ CLEAN SELECTED ]`, exact byte estimates, and locked-file skipping):
`clean_temp`, `clean_wu_cache`, `clean_delivery_opt`, `clean_thumbs_icons`, `clean_wer_dumps`, `clean_browsers` (opt-in `IncludeCookies` & `IncludeHistory`), `clean_app_caches`, `clean_recycle`, `clean_old_profiles`, `clean_winold` (double confirmation + restore point), `clean_dism`.

### `[07]` Lab Policy
Campus standard enforcement (`catalog/cleanup_tasks.json`, **8 ordered tasks**, `scripts/labcleanup/*.ps1`) with `Check | Apply | Persist | Remove` modes, drift detection, default Windows wallpaper fallback (`Resolve-LabImageSource`), and `0/8`–`8/8 PERMANENT` compliance status:
1. Campus wallpaper (`cleanup_wallpaper.ps1`)
2. Campus lock screen (`cleanup_lockscreen.ps1`)
3. Desktop cleanup (`cleanup_desktop.ps1`)
4. Taskbar reset (`cleanup_taskbar.ps1`)
5. No sleep (`cleanup_nosleep.ps1`)
6. Startup cleanup scheduled task (`cleanup_startup_task.ps1`)
7. Shutdown cleanup scheduled task (`cleanup_shutdown_task.ps1`)
8. GPU driver restart (`cleanup_gpu_restart.ps1`)

### `[08]` AI Lab
6 tabs: **GPU** (`ai_gpu.ps1` + `gpu_compat.json`), **Python** (`ai_python.ps1`, excludes Windows Store alias stubs), **Environments** (`ml_basic`, `dl_cpu`, `dl_cuda`, `nlp`, `cv` templates + `scripts/ai/smoke_*.py`), **Local LLM** (`ai_llm.ps1` — Ollama & LM Studio), **WSL & Docker** (`ai_virt.ps1`), and **Course Profiles** (6 one-click workstation setups).

### `[09]` Reports
Generates **A4 PDF** (offscreen Chromium `printToPDF`), styled **HTML** (`escapeHtml()`), and **JSON** reports (`reports/`), plus **Fleet CSV Merge**.

### `[10]` Logs
- **Session Log:** Live viewer with level (`ALL`/`INFO`/`WARN`/`ERROR`) & text filtering, plus export.
- **Audit Journal:** Append-only `logs/audit.jsonl` viewer showing timestamp, action ID, mode, status, change count, bytes freed, and summary.

### `[11]` Internals
5 tabs backed by embedded C# / Windows API helpers:
- **Processes** (`sys_processes.ps1`, `sys_process_control.ps1`) — Inspect executable path, Authenticode signature, parent/child PIDs, TCP ports; kill, kill tree, suspend, resume, or change priority (blocks critical OS processes & PID 4).
- **File Unlocker** (`sys_file_locks.ps1`) — Uses Windows Restart Manager (`rstrtmgr.dll`) to identify locking processes, terminate lockers, or force-delete unlocked targets (blocks protected paths).
- **Autoruns** (`sys_autoruns.ps1`) — Lists, disables, and re-enables Run/RunOnce registry entries, Startup folder items, and logon/boot scheduled tasks with Winlogon checks.
- **Services** (`sys_services.ps1`) — Lists, starts, stops, restarts, and configures Windows services (blocks stopping/disabling critical OS services like `RpcSs`).
- **Policy Unlocker** (`internals_policy_unlock.ps1`) — Scans and reversibly unlocks restricted Task Manager, Regedit, CMD, Explorer, Windows Update, Defender policies, and IFEO hijacks.

### `[12]` Storage
4 tabs for disk inspection and recovery:
- **Space Analyzer** (`storage_space_analyzer.ps1`) — WizTree-style compiled `.NET DirectoryInfo` recursive scanner with folder ranking, largest files, and category breakdown.
- **Disks & SMART** (`storage_disks_smart.ps1`) — Physical disks, GPT/MBR partitions, RAW/unallocated space, volumes, SMART reliability counters, plus Disk Management launcher.
- **BitLocker** (`storage_bitlocker.ps1`) — Status, temporary suspend/resume protection, and recovery key export.
- **Shadow Recovery** (`storage_vss.ps1`) — List, browse (traversal-guarded), and restore deleted files from Windows Volume Shadow Copy snapshots, or create a new `C:\` snapshot.

### `[13]` Network Toolbox
7 tabs powered by typed main-process actions (`src/main/engine/network-engine.js`) and 9 `net_*.ps1` scripts (works offline for local checks):
- **Connectivity:** Ping (`net_ping.ps1` with `Count`/`TimeoutMs`) and Reachability (`net_reach.ps1` for gateway, DNS, internet, SMB 445, printer ports 9100/631/515).
- **IP Config:** Offline adapter, MAC, IPv4/mask, IPv6, gateway, DHCP, DNS, and route table inventory (`net_ipconfig.ps1`).
- **DNS:** Lookup (`net_dns.ps1` for `A`/`AAAA`/`CNAME`/`MX`/`TXT`, custom DNS server) and cache flush (`dns_flush`).
- **Ports & Connections:** TCP port check (`net_port.ps1`) and listening/active TCP/UDP connections mapped to PID/process (`net_connections.ps1`).
- **Routing:** Traceroute (`net_trace.ps1` with partial-result handling) and local IPv4 routing table.
- **Wi-Fi:** Adapter, SSID, signal, radio, channel, rates, and saved profile names (`net_wifi_profiles.ps1` — never reads stored credentials).
- **Profiles & Discovery:** Reusable diagnostic profiles with CRUD and JSON import/export, one-click redacted JSON/HTML bundle reporting (`Unknown` never treated as pass), and explicitly authorized private RFC1918/link-local `/24`–`/30` subnet discovery (`net_discover.ps1`).

### `[14]` Settings
Persisted to `config/settings.json`: Appearance (Dark / Paper Light, font scale, scanlines, boot animation, collapsed sidebar), Behavior & Installer (confirm before action, opt-in `autoElevateOnStart`, Offline Mode, default install scope, timeout, log retention, lab standard preset, `driverSourcePath`), Report Defaults, and Integrity & Security status with deliberate regenerate override.

---

## 4. Security, Safety & Integrity Controls
- **SHA-256 Integrity Verification:** `tools/generate_integrity.js` hashes all **98 tracked files** under `scripts/` and `catalog/` into `integrity.json` (LF line endings enforced by `.gitattributes`). Mismatches/missing/untracked files block mutating `Apply`/`Undo` actions.
- **Protected-Path Guardrails:** `Test-ProtectedPath` + `catalog/cleanup_protected_paths.json`.
- **Restore Points:** Attempted before `net_reset`, `wu_reset`, `wmi_repair`, `chkdsk_schedule`, `clean_old_profiles`, and `clean_winold`.
- **Undo Persistence:** `config/state/undo_store.json`.
- **Credential & Lockout Safety:** `stdin`-only credential piping; Workgroup unjoin blocked without an enabled local admin.
- **Download Safety:** HTTPS-only installer downloads with optional SHA-256 checks.

---

## 5. Headless CLI Mode
- `ITToolkit.exe --list`
- `ITToolkit.exe --run <actionId> [--mode Preview|Apply|Undo] [--param key=value] [--json] [--silent]`
- `ITToolkit.exe --report [--lab NAME] [--room NUM] [--technician NAME]`
- **Exit codes:** `0` = ok/warn, `1` = fail/error, `2` = needs admin, `3` = bad arguments.

---

## 6. Automated Tests
- **70 Node.js (`node:test`) tests** across 10 files: `domain.test.js`, `drivers.test.js`, `engine.test.js`, `health_score.test.js`, `internals.test.js`, `labcleanup.test.js`, `phase0.test.js`, `phase1.test.js`, `scripts.test.js`, `storage.test.js`.
- **PowerShell Pester tests:** `test/common.Tests.ps1`.
- **CI:** `.github/workflows/ci.yml` runs PowerShell 5.1 AST checks, manifest & integrity checks, unit tests, and Windows integration tests on `windows-latest`.
