# IT Toolkit

> Portable Windows USB toolkit for IT staff, campus lab technicians, and power users — zero installation, zero runtime npm dependencies, Electron 35 + Windows PowerShell 5.1.

[![CI](https://github.com/YossefAhmed9/IT_Tool_Kit/actions/workflows/ci.yml/badge.svg)](https://github.com/YossefAhmed9/IT_Tool_Kit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20x64-0078D6.svg)](#quick-start)
[![Electron](https://img.shields.io/badge/Electron-35-47848F.svg)](package.json)
[![PowerShell](https://img.shields.io/badge/PowerShell-5.1-5391FE.svg)](#how-its-implemented)
[![Runtime Deps](https://img.shields.io/badge/Runtime%20Deps-0-brightgreen.svg)](package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-orange.svg)](CONTRIBUTING.md)

**IT Toolkit** bundles software deployment, installed-app health checks, parallel PC diagnostics, guided system repairs, disk cleanup, campus lab policy enforcement, AI lab provisioning, Windows Internals utilities, Storage & VSS recovery, and A4 PDF/HTML/JSON/CSV reporting into a single portable `ITToolkit.exe`.

---

## Why IT Toolkit?

- **Portable & USB-ready:** Single-file Windows executable (`ITToolkit.exe`) with zero installation required. Detects write-protected USB media automatically and falls back to `%TEMP%\ITToolkit\` for logs, reports, and state.
- **Zero runtime npm dependencies:** `electron` and `electron-builder` are the only two `devDependencies`. Orchestration runs on Node.js built-ins; the UI uses plain HTML5, CSS3, and ES2022+ JavaScript with locally bundled fonts (air-gap safe).
- **Least privilege by default (`asInvoker`):** Starts as a standard user. Admin-only features display an `ADMIN` badge and unlock via one-click **`[ ELEVATE ]`** UAC relaunch (plus recovery tips if UAC rejects domain credentials).
- **Safe & auditable by design:** Unified `-Mode Preview|Apply|Undo` lifecycle, SHA-256 `integrity.json` verification of all **98 tracked files** under `scripts/` and `catalog/`, protected-path guardrails, System Restore Points before risky changes, undo snapshots, and an append-only `logs/audit.jsonl` journal.
- **Automation-friendly:** Full headless CLI mode (`--list`, `--run`, `--report`) with documented exit codes (`0/1/2/3`).

---

## Features Overview (13 Screens · 50 Manifest Actions)

| Screen | Shortcut | Key Capabilities |
| --- | --- | --- |
| **`[01]` Dashboard** | `Ctrl+1` | 3-second live CPU, RAM, Disk C:, GPU, and Battery gauges; System Identity; Health Score (0–100); Lab Standard compliance meter; clickable alerts; quick actions |
| **`[02]` Install** | `Ctrl+2` | **41-app catalog** across 9 categories (+ `Campus Software` for auto-discovered offline `.exe`/`.msi`/`.zip` files, including 4 GitHub driver tools under `Drivers`: OpenDriverUpdater, Driver Store Explorer / RAPR, TinyNvidiaUpdateChecker, Radeon Software Slimmer), **6 built-in presets**, custom presets, dependency & runtimes-first ordering, SHA-256 checks, 2 GB free-space guard, Offline Mode |
| **`[03]` Apps** | `Ctrl+3` | Full installed-software inventory, catalog matching (winget ID / registry glob / exe path), bulk & per-app health checks (`HEALTHY`/`WARNING`/`BROKEN`/`OUTDATED`/`UNKNOWN`), fix/repair/uninstall, CSV export |
| **`[04]` Diagnose** | `Ctrl+4` | **12 diagnostic suites** run 3-way parallel (Hardware, Storage + Disk Speed Test, Memory, Drivers, Windows OS, Event Logs, Startup/Services, Security, Network, Peripherals, Lab Standard, Domain & UAC) with `ALL/FAIL/WARN/OK/ADMIN` filters |
| **`[05]` Repair** | `Ctrl+5` | **19 manifest-driven repair actions** with risk badges (`SAFE`/`CAUTION`/`DESTRUCTIVE`), `[ PREVIEW ]`, `[ RUN ]`, and `[ UNDO ]` — including Domain Trust Repair, Enable Existing Local Admin, Fix Graphics Drivers (Intel/AMD/NVIDIA), Policy & IFEO Unlocker, SFC, DISM, Network, Windows Update, Spooler, Audio, Store, Icon/Search, GPO, Office Quick Repair, Browser Policies, WMI, Time Sync, and CHKDSK |
| **`[06]` Cleanup** | `Ctrl+6` | **11 disk & cache cleanup actions** (`temp`, `wu_cache`, `delivery_opt`, `thumbs_icons`, `wer_dumps`, `browsers` with opt-in cookies/history, `app_caches`, `recycle`, `old_profiles`, `winold` double-confirm, `dism`) with `[ SCAN ALL ]`, byte estimates, and locked-file skipping |
| **`[07]` Lab Policy** | `Ctrl+7` | **8 ordered campus standard tasks** (`wallpaper`, `lockscreen`, `desktop`, `taskbar`, `nosleep`, `startup_task`, `shutdown_task`, `gpu_restart`) with `Check \| Apply \| Persist \| Remove` modes, SYSTEM scheduled tasks, drift detection, and default Windows wallpaper fallback |
| **`[08]` AI Lab** | `Ctrl+8` | **6 tabs:** NVIDIA GPU/CUDA PyTorch compatibility matrix, Python/Conda detection (excludes Windows Store stubs), 5 venv templates + smoke tests (`ml_basic`, `dl_cpu`, `dl_cuda`, `nlp`, `cv`), Ollama/LM Studio status, WSL2 & Docker, and 6 course profiles |
| **`[09]` Reports** | `Ctrl+9` | Generates **A4 PDF**, styled **HTML**, and **JSON** workstation reports plus **Fleet CSV Merge** across multiple lab PCs |
| **`[10]` Logs** | `Ctrl+0` | Live filterable **Session Log** (`ALL/INFO/WARN/ERROR`) with export, plus append-only **Audit Journal** (`logs/audit.jsonl`) |
| **`[11]` Internals** | — | Process Explorer (with Authenticode signature & TCP port inspection), Process Control (kill/tree/suspend/resume/priority with critical-OS blocklist), Locked File Unlocker (Windows Restart Manager), Autoruns Manager (Run/Startup/Scheduled Tasks/Winlogon), Service Controller, and Policy & IFEO Unlocker |
| **`[12]` Storage** | — | WizTree-style recursive Disk Space Analyzer (folders, largest files, category breakdown), Disks/Partitions/SMART Inspector, BitLocker Manager (status/suspend/resume/recovery key export), and Volume Shadow Copy (VSS) browser & file recovery |
| **`[13]` Settings** | — | Dark Phosphor & Paper Light themes, font scaling (`0.9x`/`1.0x`/`1.15x`), CRT scanlines, boot animation, auto-elevate toggle, Offline Mode, Campus driver source (UNC/URL), report defaults, and live Integrity & Security verification |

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

### Ready-to-Wire Standalone Network Scripts

Six standalone utility scripts already live in `scripts/` and follow the `common.ps1` contract, waiting to be wired into a future Network Toolbox UI:

`net_dns.ps1` · `net_ping.ps1` · `net_port.ps1` · `net_reach.ps1` · `net_trace.ps1` · `net_wifi_profiles.ps1`

---

## How It's Implemented

### Four-Tier Multi-Process Architecture

```mermaid
flowchart TD
    UI["Renderer Process (src/renderer/: index.html, styles.css, app.js)"]
    CLI["Headless CLI (src/main/cli.js)"]
    PRE["Preload Bridge (src/main/preload.js · contextBridge window.ittoolkit)"]
    MAIN["Main Process (src/main/main.js · BrowserWindow & ipcMain)"]
    ENG["Core Engine (src/main/engine.js · ToolkitEngine EventEmitter)"]
    META["catalog/actions.json · integrity.json · audit.jsonl · undo_store.json"]
    PS["PowerShell 5.1 Scripts (80 .ps1) & Python Smoke Tests (5 .py)"]
    OS["Windows 10/11 OS (CIM/WMI, Registry, DISM, winget, pnputil, VSS, Restart Manager)"]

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
2. **Strict Electron IPC boundary (`src/main/main.js`, `src/main/preload.js`):**
   `contextIsolation: true` and `nodeIntegration: false`. Only explicit scoped namespaces (`window`, `system`, `catalog`, `actions`, `integrity`, `installer`, `apps`, `diagnose`, `repair`, `cleanup`, `ai`, `internals`, `storage`, `reports`, `settings`, `logs`, `scripts`) are exposed via `contextBridge`.
3. **Manifest-driven Action Engine (`src/main/engine.js`, `catalog/actions.json`):**
   At startup `validateActionsManifest()` validates unique IDs, categories, risk levels, parameter definitions, and script existence for all **50 actions**. Every action spawns hidden `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ...` streaming `PROGRESS:<0-100>|<msg>` lines and ending with one `RESULT:<json>` payload.
4. **Embedded C# / .NET Interop inside PowerShell 5.1:**
   Performance-critical and low-level Windows APIs use `Add-Type` C# directly inside PowerShell 5.1 scripts — zero native Node addons to compile:
   - `scripts/sys_file_locks.ps1` P/Invokes `rstrtmgr.dll` (Windows Restart Manager: `RmStartSession`, `RmRegisterResources`, `RmGetList`) to identify locking processes safely.
   - `scripts/storage_space_analyzer.ps1` runs a compiled `.NET DirectoryInfo` recursive scanner for fast folder ranking, largest-file discovery, and extension categorization.
5. **Defense-in-Depth Safety & Integrity Controls:**
   - **Integrity verification:** `tools/generate_integrity.js` hashes all **98 tracked files** in `scripts/` and `catalog/` into `integrity.json` (LF line endings pinned by `.gitattributes`). Any mismatch, missing file, or untracked file blocks mutating `Apply`/`Undo` actions while keeping `Preview` and safe diagnostics usable.
   - **Protected-path enforcement:** `Test-ProtectedPath` + `catalog/cleanup_protected_paths.json` guard OS roots, user folders, traversal attempts, and allowlisted paths.
   - **Credential safety:** Secrets flow strictly via `stdin` (never CLI args, never logged, cleared from the modal DOM).
   - **Critical OS blocklists & lockout guards:** Process/service controllers block core OS targets (`System`, PID 4, `lsass`, `csrss`, `RpcSs`, etc.), and Domain Trust Repair refuses Workgroup unjoin without an enabled local admin.
   - **Reversibility & audit:** Restore points precede high-risk actions, `config/state/undo_store.json` stores undo snapshots, and `logs/audit.jsonl` records an append-only history.
6. **Offscreen A4 PDF Reporting (`src/main/main.js`, `src/main/engine.js`):**
   `buildReportHtml()` generates XSS-safe print-styled HTML (`escapeHtml()`), and a hidden offscreen `BrowserWindow` prints directly to A4 PDF via `webContents.printToPDF()`.
7. **Automated Testing (`test/`):**
   **70 Node.js (`node:test`) tests** across 10 files (pure unit tests, PowerShell AST syntax checks, live safe diagnostics, isolated sandbox cleanup/VSS/policy-unlock round-trips, `stdin` credential non-leak tests, and headless Electron CLI tests) plus PowerShell Pester tests in `test/common.Tests.ps1`.

---

## Project Layout

```text
IT_Tool_Kit/
├── .github/                  # CODEOWNERS, Issue/PR templates, Windows CI workflow
├── assets/fonts/             # Bundled Inter & JetBrains Mono fonts (SIL OFL 1.1)
├── catalog/                  # actions.json (50), apps.json (41), presets.json (6), cleanup_tasks.json (8), envs/
├── scripts/                  # 80 PowerShell 5.1 scripts + 5 Python AI smoke tests + common/ + labcleanup/
├── src/
│   ├── main/                 # main.js, engine.js, cli.js, preload.js
│   └── renderer/             # index.html, styles.css, app.js
├── test/                     # 10 Node.js test suites (70 tests) + common.Tests.ps1 (Pester)
├── tools/                    # generate_integrity.js (SHA-256 manifest builder)
├── integrity.json            # SHA-256 hashes for all 98 files in scripts/ and catalog/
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
npm test             # Full 70-test Node.js suite (--test-concurrency=2)
npm run integrity    # Regenerate integrity.json after editing scripts/ or catalog/
npm run build        # Regenerate integrity.json and output dist/ITToolkit.exe
```

### Deploy on USB
Copy `dist/ITToolkit.exe` to a USB drive and double-click it — no installation needed. Optionally place offline `.exe`/`.msi` installers under `installers/<appId>/`, portable `.zip` archives under `portable/<appId>/`, Intel/AMD/NVIDIA `.inf` driver packs under `drivers/`, or campus branding images under `assets/campus/`.

---

## Open for Volunteers & Contributors

We warmly welcome volunteers — whether you are a sysadmin, PowerShell scripter, Electron/JS developer, campus IT student, tester, or technical writer!

### Great Ways to Get Involved
- **Network Toolbox UI (`good first issue`):** Wire the 6 existing standalone scripts (`scripts/net_*.ps1`) into a dedicated UI screen or tab and register them in `catalog/actions.json`.
- **Expand the Software Catalog:** Add verified apps (`catalog/apps.json`) and lab presets (`catalog/presets.json`).
- **New Diagnostics, Cleanups & Repairs:** Submit new PowerShell 5.1 scripts obeying the `-Mode Preview|Apply|Undo` contract.
- **Fleet & Reporting Enhancements:** Help plan fleet dashboards, compliance baselines, or richer CSV/PDF exports.
- **Localization & RTL Support:** Help prepare UI strings and layout styles for Arabic/RTL and other languages.
- **Testing & Documentation:** Test on real Windows 10/11 lab PCs, file bug reports, or contribute screenshots and guides.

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
