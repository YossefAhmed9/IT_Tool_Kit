# IT Toolkit

> Portable Windows USB toolkit for IT staff, campus lab technicians, and power users — zero installation, zero runtime npm dependencies, Electron 35 + Windows PowerShell 5.1.

[![CI](https://github.com/YossefAhmed9/IT_Tool_Kit/actions/workflows/ci.yml/badge.svg)](https://github.com/YossefAhmed9/IT_Tool_Kit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20x64-0078D6.svg)](#quick-start)
[![Electron](https://img.shields.io/badge/Electron-35-47848F.svg)](package.json)
[![PowerShell](https://img.shields.io/badge/PowerShell-5.1-5391FE.svg)](#how-its-implemented)
[![Runtime Deps](https://img.shields.io/badge/Runtime%20Deps-0-brightgreen.svg)](package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-orange.svg)](CONTRIBUTING.md)

**IT Toolkit** bundles software deployment, update management, installed-app health checks, parallel PC diagnostics, network toolbox, guided troubleshooting, guided system repairs, disk cleanup, campus lab policy enforcement, hardware/driver/printer management, workstation provisioning, asset inventory & Health Score V2, AI lab provisioning, Windows Internals, Storage & VSS recovery, WinPE rescue staging, optional MeshCentral Fleet management, advanced diagnostics integrations, and A4 PDF/HTML/JSON/CSV reporting into a single portable `ITToolkit.exe`.

---

## Why IT Toolkit?

- **Portable & USB-ready:** Single-file Windows executable (`ITToolkit.exe`) with zero installation required. Detects write-protected USB media automatically and falls back to `%TEMP%\ITToolkit\` for logs, reports, and state.
- **Zero runtime npm dependencies:** `electron` and `electron-builder` are the only two `devDependencies`. Orchestration runs on Node.js built-ins; the UI uses plain HTML5, CSS3, and ES2022+ JavaScript with locally bundled fonts (air-gap safe).
- **Least privilege by default (`asInvoker`):** Starts as a standard user. Admin-only features display an `ADMIN` badge and unlock via one-click **`[ ELEVATE ]`** UAC relaunch (plus recovery tips if UAC rejects domain credentials).
- **Safe & auditable by design:** Sandboxed renderer (`sandbox: true` + CSP), **134** validated IPC handlers, unified `-Mode Preview|Apply|Undo` lifecycle, SHA-256 `integrity.json` verification of all **121 tracked files** under `scripts/` and `catalog/`, DPAPI credential vault (`scripts/cred_store.ps1`), protected-path guardrails, System Restore Points before risky changes, undo snapshots, and an append-only redacted `logs/audit.jsonl` journal.
- **Automation-friendly:** Full headless CLI mode (`--list`, `--run`, `--report`) with documented exit codes (`0/1/2/3`).

---

## Standalone vs Fleet Mode

| Capability | Standalone Mode (Default) | Fleet Mode (Optional MeshCentral) |
| --- | --- | --- |
| **Server dependency** | None — works fully offline | Requires authorized MeshCentral server |
| **Target scope** | Local PC | Authorized remote endpoints & device groups |
| **Diagnostics & Troubleshooting** | Local Network Toolbox, 11 workflows, 8 adv tools | Allowlisted remote diagnostics with JSON collection |
| **Repairs & Deployments** | Local Preview/Apply/Undo, Update Center, Provisioning | Role-approved pilot-first rollouts; bulk-destructive blocked |
| **Credentials & Security** | Local `stdin`-only creds, no stored Wi-Fi keys | Windows DPAPI vault (`cred_store.ps1`), replay/expiry guards |
| **History & Reporting** | Local Asset Inventory, Health Score V2, PDF/HTML/JSON/CSV | Centralized job tracking, drift/offline alerts, fleet reports |

---

## Features Overview (22 Screens · 73 Manifest Actions · 11 Workflows)

| Screen | Shortcut | Key Capabilities |
| --- | --- | --- |
| **`[01]` Dashboard** | `Ctrl+1` | 3-second live CPU, RAM, Disk C:, GPU, and Battery gauges; System Identity; Health Score; Lab Standard compliance meter; clickable alerts; quick actions |
| **`[02]` Install** | `Ctrl+2` | **41-app catalog** across 9 categories (+ `Campus Software` offline discovery), **6 built-in presets**, custom presets, runtimes-first ordering, SHA-256 checks, 2 GB free-space guard, Offline Mode |
| **`[03]` Apps** | `Ctrl+3` | Full installed-software inventory, catalog matching, bulk & per-app health checks, fix/repair/uninstall, CSV export |
| **`[04]` Diagnose** | `Ctrl+4` | **14 diagnose + 1 security manifest actions** run 3-way parallel (Hardware, Storage + Speed Test, Memory, Drivers, Windows OS, Event Logs, Startup, Security, Network, Peripherals, Lab Standard, Domain & UAC) |
| **`[05]` Repair** | `Ctrl+5` | **20 manifest-driven repair actions** with risk badges (`SAFE`/`CAUTION`/`DESTRUCTIVE`), `[ PREVIEW ]`, `[ RUN ]`, and `[ UNDO ]` (incl. Domain Trust Repair, Local Admin Rescue, GPU Drivers, Policy/IFEO Unlocker, SFC, DISM, resets) |
| **`[06]` Cleanup** | `Ctrl+6` | **11 disk & cache cleanup actions** with `[ SCAN ALL ]`, byte estimates, opt-in browser options, `Windows.old` double-confirm, and locked-file skipping |
| **`[07]` Lab Policy** | `Ctrl+7` | **8 ordered campus standard tasks** (`Check \| Apply \| Persist \| Remove`), SYSTEM scheduled tasks, drift detection, and default Windows wallpaper fallback |
| **`[08]` AI Lab** | `Ctrl+8` | **6 tabs:** NVIDIA GPU/CUDA PyTorch compatibility matrix, Python/Conda detection, 5 venv templates + smoke tests, Ollama/LM Studio status, WSL2 & Docker, and 6 course profiles |
| **`[09]` Reports** | `Ctrl+9` | Generates **A4 PDF**, styled **HTML**, and **JSON** workstation reports plus **Fleet CSV Merge** across multiple lab PCs |
| **`[10]` Logs** | `Ctrl+0` | Live filterable **Session Log** (`ALL/INFO/WARN/ERROR`) with export, plus append-only redacted **Audit Journal** (`logs/audit.jsonl`) |
| **`[11]` Internals** | — | Process Explorer & Control, Locked File Unlocker (Restart Manager), Autoruns Manager, Service Controller, Policy & IFEO Unlocker |
| **`[12]` Storage** | — | Recursive Disk Space Analyzer, Disks/Partitions/SMART Inspector, BitLocker Manager, Volume Shadow Copy (VSS) browser & file recovery |
| **`[13]` Settings** | — | Dark Phosphor & Paper Light themes, font scaling, CRT scanlines, boot animation, auto-elevate toggle, Offline Mode, Campus driver source, report defaults, Integrity & Security verification |
| **`[14]` Network** | — | **7-tab Network Toolbox:** Connectivity (incl. authorized `/24–/32` subnet discovery), IP Configuration, DNS, Ports & Connections, Routing, Wi-Fi (names only, no keys), Diagnostic Profiles & Bundle export |
| **`[15]` Troubleshoot** | — | **11 guided deterministic workflows** (`no_internet`, `slow_computer`, `high_cpu_usage`, `high_ram_usage`, `windows_update_failure`, `domain_connectivity`, `gpu_display_problem`, `printer_not_working`, `disk_almost_full`, `windows_startup_problem`, `bsod_crash_investigation`) with Preview/Apply/Undo and post-action verification |
| **`[16]` Updates** | — | **Update Center (M3):** trusted local + WinGet adapters (optional Chocolatey/Scoop evaluation), trust badges (`Verified`/`Signed`/`Unknown`/`Invalid`), bulk updates, exclusions/pins, **5 baselines**, import/export lists, offline cache metadata, vendor-gated rollback, scheduled checks |
| **`[17]` Hardware** | — | **Hardware Manager (M4):** driver inventory, model pack export/import/diff, guarded removal, printer & spooler inventory, host/port test, job clearing, add/remove printers, default printer, test page, report export |
| **`[18]` Provision** | — | **Provisioning Wizard (M5):** **6 profiles** (General Lab, AI Lab, Programming Lab, Staff, IT Tech, Custom), preflight, preview plan, idempotent/resumable checkpoints, optional domain-join guard, report & asset registration |
| **`[19]` Assets** | — | **Asset Inventory & Health Score V2 (M6):** local machine records, lab/room/group assignment, maintenance logs, retention/purge, weighted **7-category score (weights sum to 100)**, critical flags, itemized deductions, incomplete flags, trends |
| **`[20]` Recovery** | — | **WinPE Recovery Companion (M7):** ADK/WinPE workspace setup, manifest-hashed ISO/USB staging with explicit target-device confirmation, offline drivers/scripts, offline inspection/recovery tools (never bypasses BitLocker) |
| **`[21]` Fleet** | — | **Optional Fleet Mode (M8):** disabled-by-default MeshCentral integration, DPAPI credentials, device/group sync & asset mapping, remote diagnostics, role-approved pilot-first rollouts, bulk-destructive lock, maintenance windows |
| **`[22]` Adv Diag** | — | **Advanced Diagnostics & Integrations (M9):** **8 built-in & external tools** (Process Explorer, Process Monitor, RAMMap, TCPView, Crash Dump Analyzer, Driver Store Inspector, Advanced Event Correlator, Autoruns) with signature/hash/license checks & asset attachment |

### Highlighted Domain & Driver Capabilities

- **Domain & UAC Check (`diag_domain.ps1`):** Checks AD/Workgroup membership and exact UAC credential formats, DNS/DC reachability (TCP `53/88/389/445`), `NETLOGON` errors (last 14 days) & trust health, Kerberos clock skew (`w32tm /stripchart`), and local break-glass admins via ADSI `WinNT://`.
- **Domain Trust Repair (`repair_domain_trust.ps1`):** In-place secure channel repair (0 reboots), optional Workgroup fallback guarded by a **local-admin lockout check**, and Workgroup → Domain rejoin pre-filled from `last_domain.json` (domain name only, zero credentials stored).
- **Enable Existing Local Admin (`repair_enable_local_admin.ps1`):** Re-enables an existing disabled/locked local account via ADSI (never creates a new account) with optional password reset via `stdin` and undo support.
- **GPU & Drivers Check + Repair (`diag_drivers.ps1`, `repair_gpu_drivers.ps1`):** Identifies Intel (`VEN_8086`), AMD (`VEN_1002`), and NVIDIA (`VEN_10DE`) GPUs via PCI IDs even when Windows falls back to `Microsoft Basic Display Adapter`; checks resolution/DPI scaling and tests 7 official vendor hosts in parallel. **Fix Graphics Drivers (Intel / AMD / NVIDIA)** re-enables disabled adapters, installs offline USB/UNC (`.inf`/`.cab`) or GitHub Release / Campus URL packs (optional SHA-256 verification), auto-fetches from **Microsoft Update Catalog** by PCI ID (`.cab`), falls back to Windows Update, and provides working mirror & GitHub links.

### Headless CLI Mode

Run automation tasks (e.g., MeshCentral, scripting, scheduled checks) without opening the GUI:

```powershell
ITToolkit.exe --list
ITToolkit.exe --run <actionId> [--mode Preview|Apply|Undo] [--param key=value] [--json] [--silent]
ITToolkit.exe --report [--lab NAME] [--room NUM] [--technician NAME]
```

- **Exit codes:** `0` = ok/warn, `1` = fail/error, `2` = needs admin, `3` = bad arguments.
- **Optional domain automation env vars:** `ITTOOLKIT_DOMAIN_USER` and `ITTOOLKIT_DOMAIN_PASS`.

### Documentation Guides (`docs/`)

- **[Baseline Audit (ITK-001)](docs/BASELINE_AUDIT.md)** — Repository inventory and M0–M10 readiness matrix.
- **[Privilege & Elevation Matrix (ITK-002)](docs/PRIVILEGE_MATRIX.md)** — Startup lifecycle, standard-user vs admin matrix, and dual-account manual test checklist.
- **[WinPE Recovery Guide](docs/WINPE_RECOVERY_GUIDE.md)** — Windows ADK/WinPE prerequisites, UEFI/Secure Boot notes, USB/ISO staging, and safe recovery procedures.
- **[Windows Compatibility Matrix](docs/WINDOWS_COMPATIBILITY.md)** — Supported Windows 10/11 versions, architecture assumptions, and feature notes.
- **[Troubleshooting, Security & Recovery Playbook](docs/TROUBLESHOOTING_SECURITY_RECOVERY.md)** — Common operational issues, security architecture, and recovery workflows.
- **[Data Privacy, Local Storage & Retention](docs/DATA_PRIVACY_RETENTION.md)** — What is stored locally, secret redaction rules, retention controls, and purge options.
- **[Third-Party Licenses & Redistribution](docs/THIRD_PARTY_LICENSES.md)** — Font licenses and external integration redistribution rules.

---

## How It's Implemented

### Four-Tier Multi-Process Architecture

```mermaid
flowchart TD
    UI["Renderer Process (src/renderer/: index.html, styles.css, app.js, 9 screens/*.js)"]
    CLI["Headless CLI (src/main/cli.js)"]
    PRE["Preload Bridge (src/main/preload.js · contextBridge · 26 namespaces)"]
    MAIN["Main Process (src/main/main.js · 134 wrapped IPC handlers · validators.js)"]
    ENG["Core Engine (src/main/engine.js + 11 domain modules in src/main/engine/)"]
    META["catalog/*.json · integrity.json (121) · audit.jsonl · undo_store.json"]
    PS["PowerShell 5.1 Scripts (98 .ps1) & Python Smoke Tests (5 .py)"]
    OS["Windows 10/11 OS (CIM/WMI, Registry, DISM, winget, pnputil, VSS, DPAPI, Restart Manager)"]

    UI --> PRE
    PRE --> MAIN
    CLI --> ENG
    MAIN --> ENG
    ENG --> META
    ENG --> PS
    PS --> OS
```

### Engineering Pillars

1. **Framework-free UI & air-gap fonts (`src/renderer/`, `assets/fonts/`):**
   Plain HTML5, CSS3 custom properties (`styles.css` — 0px sharp corners, 2px borders, hard offset shadows, Dark Phosphor & Paper Light themes), and vanilla ES2022+ JavaScript (`app.js`). Fonts (`Inter`, `JetBrains Mono`) are bundled locally under `assets/fonts/` with zero CDN calls.
2. **Strict Electron IPC boundary (`src/main/main.js`, `src/main/preload.js`, `src/main/ipc/validators.js`):**
   `sandbox: true`, `contextIsolation: true`, and `nodeIntegration: false`. Only **26** explicit scoped namespaces (`window`, `system`, `catalog`, `actions`, `integrity`, `installer`, `apps`, `diagnose`, `repair`, `cleanup`, `ai`, `internals`, `storage`, `reports`, `settings`, `logs`, `scripts`, `network`, `troubleshoot`, `packages`, `hardware`, `provisioning`, `assets`, `winpe`, `fleet`, `integrations`) are exposed via `contextBridge`, and all **134** `ipcMain.handle` registrations pass through `handleIpc` / `wrapIpcHandler`.
3. **Manifest-driven Action Engine (`src/main/engine.js`, `catalog/*.json`):**
   At startup `validateActionsManifest()` validates unique IDs, categories, risk levels, parameter definitions, and script existence for all **73 actions** alongside **11 workflows**, **5 baselines**, **6 provisioning profiles**, **8 integrations**, and **7 Health Score V2 categories**. Every action spawns hidden `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ...` streaming `PROGRESS:<0-100>|<msg>` lines and ending with one `RESULT:<json>` payload.
4. **Embedded C# / .NET Interop inside PowerShell 5.1:**
   Performance-critical and low-level Windows APIs use `Add-Type` C# directly inside PowerShell 5.1 scripts — zero native Node addons to compile:
   - `scripts/sys_file_locks.ps1` P/Invokes `rstrtmgr.dll` (Windows Restart Manager: `RmStartSession`, `RmRegisterResources`, `RmGetList`) to identify locking processes safely.
   - `scripts/storage_space_analyzer.ps1` runs a compiled `.NET DirectoryInfo` recursive scanner for fast folder ranking, largest-file discovery, and extension categorization.
5. **Defense-in-Depth Safety & Integrity Controls:**
   - **Integrity verification:** `tools/generate_integrity.js` hashes all **121 tracked files** in `scripts/` and `catalog/` into `integrity.json` (LF line endings pinned by `.gitattributes`). Any mismatch, missing file, or untracked file blocks mutating `Apply`/`Undo` actions while keeping `Preview` and safe diagnostics usable.
   - **Protected-path enforcement:** `Test-ProtectedPath` + `catalog/cleanup_protected_paths.json` guard OS roots, user folders, traversal attempts, and allowlisted paths.
   - **Credential safety:** Secrets flow strictly via `stdin` (never CLI args, never logged, cleared from the modal DOM). Fleet credentials use Windows DPAPI (`scripts/cred_store.ps1`).
   - **Critical OS blocklists & lockout guards:** Process/service controllers block core OS targets (`System`, PID 4, `lsass`, `csrss`, `RpcSs`, etc.), driver removal guards boot/storage/network drivers, WinPE USB creation requires naming the target device, and Domain Trust Repair refuses Workgroup unjoin without an enabled local admin.
   - **Reversibility & audit:** Restore points precede high-risk actions, `config/state/undo_store.json` stores undo snapshots, and `logs/audit.jsonl` records an append-only redacted history.
6. **Offscreen A4 PDF Reporting (`src/main/main.js`, `src/main/engine.js`):**
   `buildReportHtml()` generates XSS-safe print-styled HTML (`escapeHtml()`), and a hidden offscreen `BrowserWindow` prints directly to A4 PDF via `webContents.printToPDF()`.
7. **Automated Testing (`test/`):**
   **13 core Node.js (`node:test`) suites** (unit tests, Health Score V2, PowerShell AST syntax checks, live safe diagnostics, security foundation, network toolbox, troubleshoot workflows, sandbox cleanup/VSS/policy-unlock round-trips, `stdin` credential non-leak tests, and headless Electron CLI tests) plus PowerShell Pester tests in `test/common.Tests.ps1`. Seven additional milestone suites (`packages_m3`, `hardware_m4`, `provisioning_m5`, `assets_m6`, `winpe_m7`, `fleet_m8`, `integrations_m9_m10`) are wired in `.github/workflows/ci.yml`.

---

## Project Layout

```text
IT_Tool_Kit/
├── .github/                  # CODEOWNERS, Issue/PR templates, Windows CI workflow
├── assets/fonts/             # Bundled Inter & JetBrains Mono fonts (SIL OFL 1.1)
├── catalog/                  # actions (73), apps (41), presets (6), cleanup_tasks (8), workflows (11), baselines (5), provisioning_profiles (6), health_score_v2, integrations (8)
├── docs/                     # 7 architecture, security, privacy, compatibility, WinPE & license guides
├── scripts/                  # 98 PowerShell 5.1 scripts + 5 Python AI smoke tests + common/ + labcleanup/
├── src/
│   ├── main/                 # main.js, engine.js, cli.js, preload.js, ipc/validators.js, engine/*.js (11 modules)
│   └── renderer/             # index.html, styles.css, app.js, screens/*.js (9 plugins)
├── test/                     # 13 existing Node.js suites + common.Tests.ps1 (Pester); 7 M3–M10 suites wired in CI
├── tools/                    # generate_integrity.js, generate_release_manifest.js, gha_reporter.js
├── integrity.json            # SHA-256 hashes for all 121 files in scripts/ and catalog/
└── package.json              # Scripts, metadata, and electron-builder portable config
```

Optional USB sidecar folders (gitignored, created at runtime or supplied by IT staff):
`installers/` · `portable/` · `drivers/` · `assets/campus/` · `config/` · `logs/` · `reports/`

---

## Quick Start

### Prerequisites
- Windows 10 or Windows 11 (x64)
- Node.js 20+ (CI uses Node.js 22)
- Windows PowerShell 5.1 (built into Windows)

### Run from Source

```powershell
git clone https://github.com/YossefAhmed9/IT_Tool_Kit.git
cd IT_Tool_Kit
npm install
npm start
```

> **PowerShell Tip:** If `npm.ps1` is blocked by execution policy on your machine, use `npm.cmd` (e.g., `npm.cmd start`, `npm.cmd test`, `npm.cmd run build`).

### Test, Integrity & Build

```powershell
npm run test:unit    # Fast pure unit tests
npm test             # Run Node.js test suites (--test-concurrency=2)
npm run integrity    # Regenerate integrity.json after editing scripts/ or catalog/
npm run build        # Regenerate integrity.json and output dist/ITToolkit.exe
```

### Deploy on USB
Copy `dist/ITToolkit.exe` to a USB drive and double-click it — no installation needed. Optionally place offline `.exe`/`.msi` installers under `installers/<appId>/`, portable `.zip` archives under `portable/<appId>/`, Intel/AMD/NVIDIA `.inf` driver packs under `drivers/`, or campus branding images under `assets/campus/`.

---

## Open for Volunteers & Contributors

We warmly welcome volunteers — whether you are a sysadmin, PowerShell scripter, Electron/JS developer, campus IT student, tester, or technical writer!

### Great Ways to Get Involved
- **Field Testing & Clean-VM Validation:** Test Provisioning profiles, Driver pack export/import, UEFI/Secure Boot WinPE USB creation, and dual-account standard-user vs admin flows on isolated hardware.
- **Expand the Software Catalog & Baselines:** Add verified apps (`catalog/apps.json`), presets (`catalog/presets.json`), and workstation baselines (`catalog/baselines.json`).
- **New Diagnostics, Cleanups & Workflows:** Submit PowerShell 5.1 scripts obeying the `-Mode Preview|Apply|Undo` contract or deterministic troubleshooting workflows (`catalog/workflows.json`).
- **Localization & RTL Support:** Help prepare UI strings and layout styles for Arabic/RTL and other languages.
- **Screenshots, Demo Video & Code Signing:** Help produce README screenshots/walkthrough video and reproducible signing automation.

Start with **[CONTRIBUTING.md](CONTRIBUTING.md)**, review our **[Code of Conduct](CODE_OF_CONDUCT.md)** and **[Security Policy](SECURITY.md)**, and browse [Issues](https://github.com/YossefAhmed9/IT_Tool_Kit/issues) or open a new proposal using our Issue Templates.

---

## Contributors

| Contributor | Role | Contributions |
| --- | --- | --- |
| **Yossef Ahmed Abd El Raheem** ([@YossefAhmed9](https://github.com/YossefAhmed9)) | Creator & Lead Maintainer | Product vision, campus lab requirements, direction, field testing, and repository stewardship |
| **Antigravity** (Google DeepMind) | AI Contributor & Co-Author | Multi-process architecture & `ToolkitEngine`, manifest-driven actions, PowerShell 5.1 modules, Internals & Storage subsystems, Domain & GPU repairs, automated tests, docs, and GitHub setup |

See **[CONTRIBUTORS.md](CONTRIBUTORS.md)** — add yourself when you submit your first pull request!

---

## License & Third-Party Notices

- **Code:** Released under the [MIT License](LICENSE).
- **Bundled Fonts (`assets/fonts/`):** `Inter` and `JetBrains Mono` are distributed under the SIL Open Font License 1.1.
