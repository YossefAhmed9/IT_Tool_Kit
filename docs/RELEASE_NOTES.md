# IT Toolkit — Release Notes (M0–M10 Roadmap Edition)

## 1.3 — Technician Edition (M0, M1, M2, M3 foundation)
- **M0 Foundation & Security:** Standard-user default (`autoElevateOnStart: false`), IPC sender/frame URL verification, strict payload validators, dynamic script allowlisting, secret redaction (`logs`, `audit`, `reports`), installer trust states (`Verified`/`Signed`/`Unknown`/`Invalid`), v2 action/result schema, and process cancellation tracking.
- **M1 Network Toolbox (`[13] Network`):** 7-tab workspace wrapping 9 `net_*.ps1` scripts (offline IP config & routes, ping with `TimeoutMs`, DNS `A`/`AAAA`/`CNAME`/`MX`/`TXT`, TCP ports & connections, traceroute, Wi-Fi metadata with zero credential access, reusable profiles with JSON import/export, redacted JSON/HTML bundle reporting, and authorized private `/24`–`/30` subnet discovery).
- **M2 Guided Troubleshooting (`[14] Troubleshoot`):** All 11 deterministic workflows with branching (`stopOnFail` -> `Skipped`), approval-gated remediation, Preview/Apply/Undo lifecycle, automatic post-action re-verification (`resolved`/`partially_resolved`/`unresolved`), and report/maintenance export.

## 1.4 — Hardware & Provisioning (M3, M4, M5)
- **M3 Software & Patch Management:** Package-source adapter interface (`local`, `winget`, optional `chocolatey`/`scoop`), Update Center UI in `[02] Install`, exclusions, pinned versions, opt-in scheduling (`autoInstallOptIn: false`), baselines, export/import, and offline download cache.
- **M4 Hardware Management (`[15] Hardware`):** Driver Manager (inventory, model packs, backup diff, boot-critical removal guard) and Printer Manager (inventory, jobs, guarded queue clear, connectivity separation, default/test page, report export).
- **M5 Provisioning Wizard (`[16] Provision`):** 6 versioned workstation profiles with preflight, preview plan, resumable step state machine, retries, reboot pause/resume, domain-join authorization guard, final HTML/JSON report, and asset registration.

## 1.5 — Recovery Edition (M6, M7, M9)
- **M6 Asset Inventory & Health Score V2 (`[17] Assets`):** Privacy-hashed machine IDs, maintenance history, 7-category weighted Health Score V2 (explicit critical issues, evidence deductions, incomplete coverage never treated as pass), and scan trends.
- **M7 Recovery (`[18] Recovery`):** Windows ADK WinPE prerequisite checks, workspace/ISO manifest builder, exact-name USB confirmation safety gate, offline image inspection, and BitLocker non-bypass policy.
- **M9 Advanced Diagnostics & Integrations:** `catalog/integrations.json` clearly marking built-in vs external tools, plus Driver Store, Minidump/BugCheck, Event Correlator, and Memory Breakdown scripts.

## 2.0 — Fleet Edition (M8, M10)
- **M8 Fleet Management (`[19] Fleet`):** Optional MeshCentral HTTPS integration kept completely separate from standalone mode, Windows DPAPI credential storage, inventory sync (renamed/duplicate/deleted handling), allowlisted read-only remote diagnostics, RBAC + explicit approval + pilot-first + destructive-bulk-blocked deployments, replay nonce protection, and dashboard alerts.
- **M10 Release Hardening:** Deterministic `release-manifest.json` + `SHA256SUMS.txt` generator (`npm run release:manifest`), Windows support matrix, Standalone vs Fleet matrix, Recovery guide, Data/Privacy doc, Third-Party Licenses doc, and full release validation unit tests.

## Migration Notes
- Existing `config/settings.json` files continue to load cleanly; `autoElevateOnStart` now defaults to `false` for new setups.
- Legacy `runAction()` / `runScript()` result fields remain intact alongside new v2 schema fields.
