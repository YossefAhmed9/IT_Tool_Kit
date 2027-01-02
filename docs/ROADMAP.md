# IT Toolkit — Execution Roadmap Tracking

This file tracks milestone execution and key design decisions based on the Product & Engineering Execution Roadmap.

---

## Completed Milestones (M0–M10)

- [x] **M0 — Foundation, Security, and Architecture** (`ITK-001`–`ITK-005`): Baseline audit, privilege matrix, standard-user default (`autoElevateOnStart: false`), IPC sender/frame validation, strict payload validators, dynamic script allowlist, v2 action/result schema, secret redaction, installer trust states (`Verified`/`Signed`/`Unknown`/`Invalid`), cancellation tracking (`test/security.test.js`).
- [x] **M1 — Network Toolbox** (`ITK-006`–`ITK-010`): 7-tab `[13] Network` screen, 9 `net_*.ps1` scripts (enhanced `ping`/`dns`/`wifi`, new `ipconfig`/`connections`/`discover`), `NetworkEngine` with profiles CRUD, import/export, redacted JSON/HTML bundle reporting, and authorized RFC1918 `/24`–`/30` discovery (`test/network.unit.test.js`, `test/network.test.js`).
- [x] **M2 — Guided Troubleshooting Engine** (`ITK-011`, `ITK-012`, all 11 workflows): `catalog/workflows.json`, `TroubleshootEngine` with deterministic branching (`stopOnFail` → `Skipped`), approval-gated remediation, Preview/Apply/Undo, post-action re-verification (`resolved`/`partially_resolved`/`unresolved`), export + asset history link, `[14] Troubleshoot` UI (`test/troubleshoot.unit.test.js`).
- [x] **M3 — Advanced Software and Patch Management**: `scripts/pkg_winget.ps1`, `PackageEngine` adapter interface (`local`, `winget`, optional `chocolatey`/`scoop`), third-party safety warning, exclusions, pins, opt-in schedule (`autoInstallOptIn: false`), baselines, export/import, offline cache, Update Center tabs on `[02] Install` (`test/packages.unit.test.js`).
- [x] **M4 — Hardware Management: Drivers and Printers**: `scripts/hw_drivers.ps1`, `scripts/hw_printers.ps1`, `HardwareEngine` with boot-critical removal guard, backup manifest diff, guarded queue clear, printer connectivity separation, report export, `[15] Hardware` UI (`test/hardware.unit.test.js`).
- [x] **M5 — Windows Provisioning Wizard**: `catalog/provisioning_profiles.json` (6 versioned profiles), `scripts/prov_apply.ps1`, resumable `ProvisioningEngine` with preflight, preview plan, retries, reboot pause/resume, domain-join authorization guard, HTML/JSON reports, asset registration, `[16] Provision` UI (`test/provisioning.unit.test.js`).
- [x] **M6 — Asset Inventory, Maintenance History & Health Score V2**: `health-score-v2.js` (7 weighted categories, critical issues, evidence deductions, incomplete coverage never treated as pass, trend diffs), `AssetEngine` (SHA-256 machine IDs, maintenance records, redacted export, pruning), `[17] Assets` UI (`test/assets_healthv2.unit.test.js`).
- [x] **M7 — Bootable IT Recovery Environment (WinPE)**: `scripts/winpe_builder.ps1`, `RecoveryEngine` with exact-name USB safety gate (blocks internal/system/non-USB disks), SHA-256 WinPE build manifest, BitLocker non-bypass policy, offline inspection, `[18] Recovery` UI (`test/recovery.unit.test.js`).
- [x] **M8 — Fleet Management and MeshCentral Integration**: Optional standalone-isolated `FleetEngine`, DPAPI credential script `scripts/fleet_cred.ps1`, M8.1 sync (renamed/duplicate/deleted handling), M8.2 allowlisted read-only diagnostics, M8.3 RBAC + approval + pilot-first + destructive-bulk-blocked deployments + replay protection, M8.4 dashboard alerts, `[19] Fleet` UI (`test/fleet.unit.test.js`).
- [x] **M9 — Advanced Diagnostics and Integrations**: `catalog/integrations.json` (built-in vs external with licensing/non-redistribution status), `adv_driverstore.ps1`, `adv_minidump.ps1`, `adv_events.ps1`, `adv_rammap.ps1`, `IntegrationsEngine` with external SHA-256 verification and asset report attachment, Integrations tab on `[11] Internals` (`test/integrations.unit.test.js`).
- [x] **M10 — Release Hardening and Documentation**: `tools/generate_release_manifest.js` (`release-manifest.json` + `SHA256SUMS.txt`), `WINDOWS_SUPPORT_MATRIX.md`, `STANDALONE_VS_FLEET.md`, `RECOVERY_GUIDE.md`, `DATA_AND_PRIVACY.md`, `THIRD_PARTY_LICENSES.md`, `RELEASE_NOTES.md`, and `test/release.unit.test.js`.

## Remaining Windows Host / CI Verification

- [ ] Run PowerShell 5.1 AST parser and Windows integration test suites (`test/phase0.test.js`, `phase1`, `scripts`, `domain`, `drivers`, `internals`, `storage`, `labcleanup`, `network`) on a Windows host or GitHub Actions (`windows-latest`).
- [ ] Run manual Windows standard-user / admin UAC, WinPE UEFI/Secure Boot, driver pack export/import, and isolated MeshCentral endpoint acceptance tests.
