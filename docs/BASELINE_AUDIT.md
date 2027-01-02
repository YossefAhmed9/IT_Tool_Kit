# IT Toolkit — Baseline Feature Audit (ITK-001)

**Audit scope:** Repository `YossefAhmed9/IT_Tool_Kit` at M0/M1 transition (v1.2.0 baseline -> M0 Foundation & M1 Network Toolbox).  
**Status legend:** `Existing` | `Partial` | `Missing` | `Needs verification`

---

## 1. Platform & Security Foundation (M0)

| Capability | Status | Location / Notes |
|---|---|---|
| Electron main/preload/renderer separation (`contextIsolation: true`, `nodeIntegration: false`) | Existing | `src/main/main.js`, `src/main/preload.js` |
| Standard-user startup default (`autoElevateOnStart: false`) | Existing | `src/main/engine.js` (`DEFAULT_SETTINGS`), `src/renderer/app.js` |
| IPC sender & frame URL validation | Existing | `src/main/ipc/security.js` (`validateIpcSender`, `createSecureIpcRegistrar`) |
| Strict IPC payload validators & script allowlist | Existing | `src/main/ipc/security.js`, `src/main/engine.js` (`_getAllowedScripts`) |
| Action metadata v2 (`timeoutMs`, `prerequisites`, `verification`, `rollbackNote`) | Existing | `src/shared/schemas/action-result.js`, `catalog/actions.json` |
| Operation result v2 (`resultSchemaVersion`, `findings`, `warnings`, `changes`, `verification`, `outputRef`, `rollbackRef`) | Existing | `src/shared/schemas/action-result.js` |
| Process cancellation, timeout & tree cleanup | Existing | `src/main/engine.js` (`activeProcesses`, `killProcessTree`, `cancelOperation`, `cancelAllOperations`) |
| Secret redaction (Wi-Fi keys, BitLocker keys, tokens, passwords, CLI flags) | Existing | `src/main/services/redaction.js` |
| Installer trust classification (`Verified`, `Signed`, `Unknown`, `Invalid`) | Existing | `src/main/services/installer-trust.js`, `src/main/engine.js` (`_autoDiscoverLocalPrograms` defaults to `Unknown`) |
| Authenticode inspection during installer preflight | Partial | Classifier exists; live Authenticode check in `install_run.ps1` pending M3 |
| Domain/MDM-managed policy detection & warning | Partial | `diag_domain.ps1` and `internals_policy_unlock.ps1` detect policies; unified MDM/Intune badge pending |
| SHA-256 toolkit integrity manifest (`integrity.json`) | Existing | `tools/generate_integrity.js`, `ToolkitEngine.verifyIntegrity()` |
| Append-only audit journal (`logs/audit.jsonl`) | Existing | `ToolkitEngine.appendAuditEntry()` (redacted) |
| Headless CLI automation (`--list`, `--run`, `--report`) | Existing | `src/main/cli.js` |
| Incremental splitting of oversized `engine.js` / `app.js` | Partial | Extracted `network-engine.js`, `ipc/security.js`, `redaction.js`, `installer-trust.js`, `action-result.js`, `network.js`; remaining domains split incrementally |
| Windows standard-user & admin elevation verification | Needs verification | Documented in `docs/PRIVILEGE_MATRIX.md`; requires Windows test host |

---

## 2. Network Toolbox (M1)

| Capability | Status | Location / Notes |
|---|---|---|
| 7-tab Network Toolbox screen (`[13] Network`) | Existing | `src/renderer/index.html`, `src/renderer/network.js` |
| Connectivity (Ping with `TimeoutMs`, Reachability for gateway/DNS/internet/SMB/printer) | Existing | `scripts/net_ping.ps1`, `scripts/net_reach.ps1` |
| IP Configuration & local routes (offline-capable) | Existing | `scripts/net_ipconfig.ps1` |
| DNS lookup (A/AAAA/CNAME/MX/TXT, custom server) & DNS cache flush | Existing | `scripts/net_dns.ps1`, `dns_flush` action |
| TCP port test & active/listening connections with PID/process | Existing | `scripts/net_port.ps1`, `scripts/net_connections.ps1` |
| Routing table & traceroute with partial-result handling | Existing | `scripts/net_trace.ps1`, `scripts/net_ipconfig.ps1` |
| Wi-Fi metadata & saved profile names (no credentials accessed) | Existing | `scripts/net_wifi_profiles.ps1` |
| Reusable network profiles with CRUD & JSON import/export | Existing | `src/main/engine/network-engine.js` |
| One-click diagnostic bundle (JSON + HTML report, `Unknown` != pass) | Existing | `NetworkEngine.runDiagnosticBundle()` |
| Authorized private subnet discovery (`/24`–`/30`, bounded concurrency, cancellation) | Existing | `scripts/net_discover.ps1`, `network-engine.js` |
| Windows runtime integration test execution | Needs verification | `test/network.test.js` added to `.github/workflows/ci.yml` |

---

## 3. Existing Screens & Later Milestones (M2–M10)

| Milestone / Area | Status | Notes |
|---|---|---|
| Dashboard, Install, Apps, Diagnose, Repair, Cleanup, Lab Policy, AI Lab, Reports, Logs, Internals, Storage, Settings | Existing | Preserved unchanged in core behavior (14 screens total with Network) |
| M2 — Guided Troubleshooting Engine | Missing | Next recommended vertical slice after M1 (`No Internet`, `Slow Computer` workflows) |
| M3 — Advanced Software & Patch Management (Update Center, WinGet adapter, pinned versions) | Partial | Offline catalog, WinGet install/uninstall, and `inv_health.ps1` exist; Update Center UI & adapters missing |
| M4 — Hardware Management (Driver packs & Printer Manager) | Partial | `diag_drivers.ps1`, `repair_gpu_drivers.ps1`, `diag_peripherals.ps1`, `reset_spooler.ps1` exist |
| M5 — Windows Provisioning Wizard | Partial | Presets & AI profiles exist; stateful resumable wizard missing |
| M6 — Asset Inventory & Maintenance History / Health Score V2 | Partial | Local JSON/CSV reports & Health Score v1 exist |
| M7 — Bootable IT Recovery Environment (WinPE) | Missing | Separate companion track |
| M8 — Fleet Management & MeshCentral Integration | Missing | Optional server-backed track (kept separate from standalone mode) |
| M9 — Advanced Diagnostics & Integrations | Partial | Built-in Internals (`sys_processes`, `sys_file_locks`, `sys_autoruns`, `sys_services`) exist |
| M10 — Release Hardening & Documentation | Partial | CI AST + integrity + unit/integration suites exist; signing & Windows matrix verification pending |
