# IT Toolkit — Built Features

Complete inventory of every feature currently built in **IT Toolkit** (`dist/ITToolkit.exe`, **22 screens**, **74 manifest actions**, **11 guided troubleshooting workflows**).

---

## 1. Overview & Packaging
- **Single-file portable Windows executable:** `dist/ITToolkit.exe` — zero installation required, runs directly from a USB drive.
- **Minimal runtime npm dependencies:** Only **2 runtime `dependencies`** (`ws` `^8.23.4`, `minimist` `^1.2.8`, unpacked via `asarUnpack` solely for vendored MeshCentral 1.1.57 `meshctrl.js`), plus `electron` (`^35.0.0`) and `electron-builder` (`^26.0.12`) as `devDependencies`. Zero frontend frameworks and zero CDNs.
- **Un-elevated startup (`asInvoker`):** Launches as a standard user with a one-click **`[ ELEVATE ]`** UAC relaunch button (plus optional `autoElevateOnStart` setting, `--no-auto-elevate` / `ITTOOLKIT_NO_AUTO_ELEVATE=1` opt-out, and recovery tips if UAC rejects domain credentials).
- **Read-only USB fallback:** Automatically detects write-protected media and redirects logs, reports, backups, and state files to `%TEMP%\ITToolkit\`.
- **UI & navigation hardening:** Retro-modern Electron 35 + vanilla HTML5/CSS3/ES2022+ interface with Dark Phosphor & Paper Light themes, font scaling (`0.9x` / `1.0x` / `1.15x`), optional scanline overlay, collapsible sidebar, live terminal drawer (`` ` `` shortcut), toast notifications, LIFO `modalCloseStack` with `#confirm-modal` z-index layering (`8100`), busy-state guards across screens, hardened Troubleshoot back-navigation & `Escape` handling, locally bundled `Inter` & `JetBrains Mono` fonts, and `Ctrl+1`–`Ctrl+0` shortcuts for `[01]`–`[10]`.
- **Manifest-driven action engine:** **74 actions** in `catalog/actions.json` across **12 categories**: `cleanup` (11), `repair` (20), `diagnose` (14), `security` (1), `network` (10), `lab` (1), `internals` (4), `storage` (4), `packages` (3), `hardware` (3), `provisioning` (1), and `recovery` (2). (**26** `needsAdmin: true`, **39** `supportsPreview: true`, **4** `supportsUndo: true`, **5** `destructive`: `clean_old_profiles`, `clean_winold`, `chkdsk_schedule`, `pkg_bios_firmware`, `winpe_builder`.)

---

## 2. All 22 Screens & Capabilities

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
- **Install queue safeguards:** Dependency ordering, runtimes-first sorting, live per-app progress, cancel button, SHA-256 hash & Authenticode trust classification (`Verified`/`Signed`/`Unknown`/`Invalid`), **2 GB free-space guard**, and **Offline Mode** support.

### `[03]` Installed Apps
- Full inventory scan (`scripts/inv_apps.ps1`) matching installed programs against the catalog by winget ID, registry glob, or executable path.
- Per-app and bulk **Health Checks** (`scripts/inv_health.ps1`) classifying apps as `HEALTHY`, `WARNING`, `BROKEN`, `OUTDATED`, or `UNKNOWN`.
- **App Inspector:** `[ CHECK HEALTH ]`, `[ FIX ]`, `[ REPAIR ]`, `[ OPEN FOLDER ]`, and `[ UNINSTALL ]`.
- **CSV export** of the full inventory to `reports/`.

### `[04]` Diagnose
- **14 `diagnose` + 1 `security` manifest actions** (plus `network` and `lab` checks, run 3-way parallel with `[ RUN ALL ]` or individually via `[ RUN ]`): Hardware, Storage (plus on-demand **`[ DISK SPEED TEST ]`**), Memory, Drivers, Windows OS, Event Logs, Startup & Services, Security, Network, Peripherals, Lab Standard Preset, Domain & UAC, plus M9 diagnostics (`diag_crash_dumps`, `diag_driver_store`, `diag_events_advanced`, `diag_ram_analysis`).
- Status filters (`ALL`, `FAIL`, `WARN`, `OK`, `ADMIN`) and detailed Test Inspector.
- **Fast 1-click un-elevated checks:**
  - **`[ DOMAIN & UAC CHECK ]`** (`diag_domain.ps1`): AD membership/UAC login formats, DC/DNS & TCP `53/88/389/445` reachability, `NETLOGON` 14-day errors & trust health, Kerberos clock skew, and ADSI `WinNT://` local break-glass admins.
  - **`[ GPU & DRIVERS CHECK ]`** (`diag_drivers.ps1`): Problem PnP devices, Intel (`VEN_8086`) / AMD (`VEN_1002`) / NVIDIA (`VEN_10DE`) PCI ID vendor detection (including `Microsoft Basic Display Adapter`), display resolution/DPI scaling, driver age, and parallel 7-host campus reachability test.

### `[05]` Repair
Dynamically rendered from `catalog/actions.json` (**20 actions**) with risk badges (`SAFE` / `CAUTION` / `DESTRUCTIVE`), `ADMIN` / `RP` badges, **`[ PREVIEW ]`**, **`[ RUN ]`**, and **`[ UNDO ]`**:
- **Domain Trust Repair** (`repair_domain_trust.ps1`): Auto-resets static public DNS to DHCP (`FixPublicDns`), recovers AD services, purges Kerberos tickets (`klist purge`), syncs DC clock, checks/auto-enables the computer account in AD via LDAP, runs **3-stage in-place secure channel repair (0 reboots)** with `stdin`-only credential modal, supports lockout-guarded optional Workgroup unjoin, and pre-fills rejoin from `last_domain.json`.
- **Domain Problem Solver (Multi-Method)** (`domain_fix_toolkit` / `repair_domain_methods.ps1`): 4 no-local-UAC methods — `UserQuickFix` (DNS flush & Kerberos ticket purge), `AdLdapCheckRepair` (LDAP computer-account check & re-enable), `RemoteWinRM` (remote trust repair via WinRM), and `ExportBundle` (standalone JARVIS/offline fix scripts).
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
- **Audit Journal:** Append-only redacted `logs/audit.jsonl` viewer showing timestamp, action ID, mode, status, change count, bytes freed, and summary.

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
- **BitLocker** (`storage_bitlocker.ps1`) — Status, temporary suspend/resume protection, and file-only recovery key export (never bypasses BitLocker or logs recovery keys).
- **Shadow Recovery** (`storage_vss.ps1`) — List, browse (traversal-guarded), and restore deleted files from Windows Volume Shadow Copy snapshots, or create a new `C:\` snapshot.

### `[13]` Settings
Persisted to `config/settings.json`: Appearance (Dark / Paper Light, font scale, scanlines, boot animation, collapsed sidebar), Behavior & Installer (confirm before action, `autoElevateOnStart`, Offline Mode, default install scope, timeout, log retention, lab standard preset, `driverSourcePath`), Report Defaults, and Integrity & Security status with deliberate regenerate override.

### `[14]` Network (`src/renderer/screens/network.js` · `network-engine.js`)
**7-tab Network Toolbox** backed by `diag_network.ps1` + 9 `net_*.ps1` scripts (`net_ping`, `net_dns`, `net_port`, `net_reach`, `net_trace`, `net_wifi_profiles`, `net_adapters_ip`, `net_connections`, `net_subnet_scan`):
- **Connectivity**, **IP Configuration**, **DNS**, **Ports & Connections**, **Routing**, **Wi-Fi** (profile names only — `key=clear` is prohibited), and **Profiles & Bundle** (reusable saved diagnostic profiles with import/export and single-click diagnostic bundle report).
- Authorized `/24–/32` subnet discovery enforces explicit scope confirmation, rate/timeout limits, and cancellation.

### `[15]` Troubleshoot (`src/renderer/screens/troubleshoot.js` · `troubleshoot-engine.js`)
**11 guided deterministic workflows** defined in `catalog/workflows.json`:
`no_internet`, `slow_computer`, `high_cpu_usage`, `high_ram_usage`, `windows_update_failure`, `domain_connectivity`, `gpu_display_problem`, `printer_not_working`, `disk_almost_full`, `windows_startup_problem`, `bsod_crash_investigation`.
- Separates read-only diagnosis from Preview/Apply/Undo remediation with post-action verification, maintenance history (`config/state/maintenance_history.json`, capped at 200 sessions), and exportable reports.
- Hardened navigation: persistent footer (`[ ← BACK TO WORKFLOWS ]`, `[ RE-RUN DIAGNOSIS ]`, `[ EXPORT REPORT ]`), `Escape` return, active-sidebar re-click return (`alreadyActive`), and scroll-to-top on view transitions.

### `[16]` Updates (`src/renderer/screens/updates.js` · `package-engine.js`)
**5 tabs** covering software updates, baselines, scheduled checks, and firmware:
- **Update Center:** Trusted local/offline + WinGet adapters (optional opt-in Chocolatey/Scoop evaluation), trust badges (`Verified`/`Signed`/`Unknown`/`Invalid`), bulk updates, exclusions/pins, package list import/export, and vendor-gated rollback.
- **CPU & GPU BIOS** (`pkg_bios_firmware` / `scripts/pkg_bios_firmware.ps1`): Inspects CPU microcode, motherboard UEFI/BIOS, and GPU VBIOS versions; checks Windows Update firmware updates (offline-aware); inspects packages (SHA-256 + Authenticode, blocking UNC/traversal/script extensions); backs up GPU VBIOS (`.rom`/`.bin`) to `backups/bios/`; launches vendor CPU updaters or allowlisted GPU flashers (`nvflash`, `nvflash64`, `amdvbflash`, `atiflash`); and supports Reboot to UEFI setup with AC power, BitLocker, and `ConfirmDangerous` gates.
- **Sources & Cache:** Package source toggles, third-party safety warning, and offline cache metadata/integrity tracking (`cache/packages/`).
- **Baselines:** **5 workstation baselines** (`catalog/baselines.json`).
- **Schedule:** Scheduled update checks (`pkg_schedule.ps1`); automatic install is separately opt-in (`AutoInstall: false` default).

### `[17]` Hardware (`src/renderer/screens/hardware.js` · `hardware-engine.js`)
**2 tabs** backed by `drv_inventory.ps1`, `drv_manage.ps1`, and `prn_manage.ps1`:
- **Drivers & Packs:** Third-party driver inventory, model pack export/import/diff, and guarded removal (blocks boot/storage/network/critical drivers).
- **Printers & Queues:** Printer & spooler inventory, host/port connectivity tests, print job clearing, spooler restart warnings, add/remove network printers, default printer, test page, and report export.

### `[18]` Provision (`src/renderer/screens/provisioning.js` · `provisioning-engine.js`)
**Workstation Provisioning Wizard** backed by `catalog/provisioning_profiles.json` (**6 profiles**: General Lab, AI Lab, Programming Lab, Staff, IT Tech, Custom) and `prov_system_config.ps1`:
- Hardware/OS preflight checks, dry-run preview plan, idempotent/resumable persisted checkpoints across interruptions/reboots, optional domain-join guard, lab policy/printer/AI profile wiring, and asset-linked provisioning reports.

### `[19]` Assets (`src/renderer/screens/assets.js` · `asset-engine.js` · `health-score-v2.js`)
**Asset Inventory & Health Score V2** (`config/state/assets.json`, `catalog/health_score_v2.json`):
- Privacy-conscious local machine records keyed by truncated SHA-256 `machineId` (`pc_<16-hex>`) with masked serial numbers (`****XXXX`), lab/room/group assignment, maintenance logs, JSON/HTML export, and retention purge (`purgeRetention`).
- **Health Score V2 (`formulaVersion: 2.0.0`):** **7 weighted categories summing to 100** (`hardware_storage` 20, `windows_stability` 15, `security` 20, `network` 15, `drivers` 10, `applications` 10, `policy_compliance` 10), critical issue visibility, itemized deductions, incomplete-coverage flagging, and trend diffs (max 50 snapshots/asset).

### `[20]` Recovery (`src/renderer/screens/recovery.js` · `winpe-engine.js`)
**WinPE Recovery Companion** backed by `winpe_builder.ps1` and `winpe_offline_tools.ps1`:
- Windows ADK / WinPE Add-on workspace detection, manifest-hashed workspace staging (`winpe_manifest.json`), ISO/USB creation with hard safety gates (`BusType = USB`, non-system/non-boot, exact `FriendlyName` confirmation), offline driver/script inclusion, and offline disk/image/driver/crash/boot/data-copy wrappers (never bypasses BitLocker).

### `[21]` Fleet (`src/renderer/screens/fleet.js` · `fleet-engine.js` · `engine/fleet/*`)
**6 tabs** combining the live **JARVIS MeshCentral 1.1.57 Fleet Console** and legacy M8 Fleet controls (both disabled/locked by default; standalone mode never requires a server):
- **JARVIS Console (`console`):** 3-pane live console powered by vendored patched `meshctrl.js` 1.1.57 (`ELECTRON_RUN_AS_NODE=1`). Features 2FA sign-in + ephemeral `LoginTokens` (master password cleared from RAM, token revoked on lock/exit), mandatory SHA-256 TLS certificate pinning (`crypto.timingSafeEqual`), inactivity auto-lock, **64 actions across 9 tabs** (`power`, `message`, `run`, `files`, `quick`, `remote`, `info`, `manage`, `admin`), **7 campus quick-action scripts** (`scripts/fleet/*.ps1`), concurrency-10 batch queue with 5 exact states and zero auto-retry on power/run actions, Dry-Run default, Level D typed target-name confirmations (`ALL SELECTED` for multi-target), streaming `ShowEvents`, redacted `logs/fleet_meshctrl_audit.jsonl`, and sandboxed ephemeral `jarvis-webui` popout with `X509Certificate` pinning & same-origin enforcement.
- **M8 Fleet Tabs (`overview`, `devices`, `diagnostics`, `deployments`, `settings`):** Windows DPAPI credential storage (`scripts/cred_store.ps1`), read-only device/group sync & asset mapping, allowlisted remote diagnostics, role-based approvals, pilot-before-group rollouts, bulk-destructive lock, job expiry/replay guards, concurrency limits, and maintenance windows.

### `[22]` Adv Diag (`src/renderer/screens/advanced_diag.js` · `integrations-engine.js`)
**8 built-in & external tools** registered in `catalog/integrations.json`:
Process Explorer, Process Monitor, RAMMap, TCPView, Crash Dump Analyzer (`diag_crash_dumps.ps1`), Driver Store Inspector (`diag_driver_store.ps1`), Advanced Event Correlator (`diag_events_advanced.ps1`), and Autoruns — plus `diag_ram_analysis.ps1` (`Get-Counter` priority). Verifies Authenticode signature, SHA-256 hash, and license terms, distinguishes built-in vs external utilities, and attaches structured outputs to asset maintenance history.

---

## 3. Security, Safety & Integrity Controls
- **Sandboxed Electron renderer & strict CSP:** `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, explicit CSP meta tag (`connect-src 'none'`), **27** `contextBridge` namespaces, and **156** wrapped IPC handlers (`handleIpc` / `wrapIpcHandler` + `src/main/ipc/validators.js`).
- **SHA-256 Integrity Verification:** `tools/generate_integrity.js` hashes all **129 tracked files** under `scripts/` and `catalog/` into `integrity.json` (LF line endings enforced by `.gitattributes`). Mismatches/missing/untracked files block mutating `Apply`/`Undo` actions.
- **Secret redaction & DPAPI:** `redactSensitiveText()` / `redactObject()` (`src/main/engine/security-utils.js`) scrub credentials, tokens, PEM keys, Wi-Fi keys, and BitLocker recovery keys. Fleet credentials use Windows DPAPI (`scripts/cred_store.ps1`).
- **JARVIS MeshCentral 1.1.57 hardening:** Vendored `meshctrl.js` reads `MESHCTRL_*` env vars (immediately deleted from `process.env`), blocks CLI credential flags on `argv`, enforces mandatory `crypto.timingSafeEqual` SHA-256 TLS cert pinning, revokes ephemeral `LoginTokens` on lock/exit, opens `jarvis-webui` in an isolated ephemeral same-origin `BrowserWindow`, and logs to redacted `logs/fleet_meshctrl_audit.jsonl`.
- **Installer, hardware & BIOS/VBIOS guardrails:** HTTPS-only downloads with SHA-256 & Authenticode trust classification; protected-path enforcement (`Test-ProtectedPath` + `catalog/cleanup_protected_paths.json`); critical OS process/service/driver blocklists; BitLocker no-bypass policy; WinPE USB `FriendlyName` confirmation; CPU/GPU BIOS UNC/traversal/script-extension blocking, GPU flasher allowlist (`nvflash`, `nvflash64`, `amdvbflash`, `atiflash`), AC/BitLocker preflight, and `ConfirmDangerous` gate.
- **Restore Points & Undo Persistence:** Restore points precede `net_reset`, `wu_reset`, `wmi_repair`, `chkdsk_schedule`, `clean_old_profiles`, and `clean_winold`; undo snapshots live in `config/state/undo_store.json`.
- **Credential & Lockout Safety:** `stdin`-only credential piping; Workgroup unjoin blocked without an enabled local admin.

---

## 4. Headless CLI Mode
- `ITToolkit.exe --list`
- `ITToolkit.exe --run <actionId> [--mode Preview|Apply|Undo] [--param key=value] [--json] [--silent]`
- `ITToolkit.exe --report [--lab NAME] [--room NUM] [--technician NAME]`
- **Exit codes:** `0` = ok/warn, `1` = fail/error, `2` = needs admin, `3` = bad arguments.

---

## 5. Documentation Guides (`docs/`)
- **[Baseline Audit (ITK-001)](docs/BASELINE_AUDIT.md)** — Historical `bc02bd9` inventory and M0–M10 readiness matrix.
- **[Privilege & Elevation Matrix (ITK-002)](docs/PRIVILEGE_MATRIX.md)** — Startup lifecycle, standard-user vs admin matrix, and dual-account manual checklist.
- **[WinPE Recovery Guide](docs/WINPE_RECOVERY_GUIDE.md)** — ADK/WinPE prerequisites, UEFI/Secure Boot notes, USB/ISO staging, and safe recovery procedures.
- **[Windows Compatibility Matrix](docs/WINDOWS_COMPATIBILITY.md)** — Supported Windows 10/11 versions, architecture assumptions, and firmware notes.
- **[Troubleshooting, Security & Recovery Playbook](docs/TROUBLESHOOTING_SECURITY_RECOVERY.md)** — Standalone vs Fleet matrix (M0–M9), security model, operational troubleshooting, and offline recovery.
- **[Data Privacy, Local Storage & Retention](docs/DATA_PRIVACY_RETENTION.md)** — Local storage paths, DPAPI/ephemeral tokens, redaction policy, retention controls, and purge instructions.
- **[MeshCentral 1.1.57 Compatibility & Security Audit](docs/MESHCTRL_1_1_57_COMPAT.md)** — Offline command compatibility snapshot, vendored `meshctrl.js` patches, and live verification checklist.
- **[Third-Party Licenses & Redistribution](docs/THIRD_PARTY_LICENSES.md)** — Runtime deps (`ws`, `minimist`), Apache-2.0 vendored `meshctrl.js`, font licenses, and external tools.

---

## 6. Automated Tests
- **21 Node.js (`node:test`) suites** (**all wired in `.github/workflows/ci.yml`**):
  - *Unit (2):* `engine.test.js`, `health_score.test.js`.
  - *Windows Integration (19):* `phase0.test.js`, `phase1.test.js`, `scripts.test.js`, `domain.test.js`, `drivers.test.js`, `internals.test.js`, `storage.test.js`, `labcleanup.test.js`, `security_foundation.test.js`, `network_toolbox.test.js`, `troubleshoot.test.js`, `packages_m3.test.js` (incl. CPU/GPU BIOS guards), `hardware_m4.test.js`, `provisioning_m5.test.js`, `assets_m6.test.js`, `winpe_m7.test.js`, `fleet_m8.test.js`, `fleet_meshctrl.test.js`, `integrations_m9_m10.test.js`.
- **PowerShell Pester tests:** `test/common.Tests.ps1`.
- **CI:** `.github/workflows/ci.yml` runs PowerShell 5.1 AST checks across all **106 `.ps1` scripts**, catalog & `integrity.json` validation (**74** actions, **11** workflows, **5** baselines, **6** provisioning profiles, Health Score V2 weight sum **100**, **8** integrations, **129** integrity entries), unit tests, and all 19 Windows integration suites on `windows-latest`.
