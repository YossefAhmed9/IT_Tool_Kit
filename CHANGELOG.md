# Changelog

## Unreleased (Post-v1.2.0)
- **Open-Source GitHub Setup:** Added MIT `LICENSE`, `CONTRIBUTING.md`, `CONTRIBUTORS.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `.gitattributes` (LF line endings for `integrity.json`), refreshed `.gitignore`, `package.json` metadata/test scripts, `.github/CODEOWNERS`, structured Issue/PR templates, and Windows CI workflow (`.github/workflows/ci.yml`).
- **Domain & UAC / Local Admin Rescue:** Added `diag_domain.ps1`, `repair_domain_trust.ps1` (in-place secure channel repair, `stdin`-only credentials, lockout-guarded Workgroup fallback, `last_domain.json` rejoin pre-fill), `repair_enable_local_admin.ps1` (ADSI enable existing local account with undo), and `autoElevateOnStart` setting.
- **Intel / AMD / NVIDIA & Campus GPU Drivers:** Enhanced `diag_drivers.ps1` (PCI ID vendor detection, Basic Display Adapter & resolution/DPI checks, parallel 7-host campus reachability) and `repair_gpu_drivers.ps1` (offline USB/UNC `.inf`/`.cab`, GitHub Release / Campus URL packs, Microsoft Update Catalog PCI ID `.cab` auto-fetch, Windows Update fallback, mirror & GitHub links), and added 4 GitHub driver tools to `catalog/apps.json` (expanding the catalog to **41 apps**).
- **Internals Screen (`[11]`):** Added Process Explorer & Process Control (`sys_processes.ps1`, `sys_process_control.ps1`), Locked File Unlocker via Windows Restart Manager (`sys_file_locks.ps1`), Autoruns Manager (`sys_autoruns.ps1`), Service Controller (`sys_services.ps1`), and Policy & IFEO Unlocker (`internals_policy_unlock.ps1`).
- **Storage Screen (`[12]`):** Added WizTree-style Disk Space Analyzer (`storage_space_analyzer.ps1`), Disks/Partitions/SMART Inspector (`storage_disks_smart.ps1`), BitLocker Manager (`storage_bitlocker.ps1`), and Volume Shadow Copy browser & file recovery (`storage_vss.ps1`).
- **Lab Policy (`[07]`):** Expanded to **8 ordered tasks** with `cleanup_gpu_restart.ps1` and default Windows wallpaper fallback (`Resolve-LabImageSource` in `labcleanup_common.ps1`).
- **Standalone Network Utilities:** Added 6 `common.ps1`-compliant scripts (`net_dns.ps1`, `net_ping.ps1`, `net_port.ps1`, `net_reach.ps1`, `net_trace.ps1`, `net_wifi_profiles.ps1`) ready for a future Network Toolbox UI.
- **Tests & Manifest:** Expanded `catalog/actions.json` to **50 actions**, `integrity.json` to **98 tracked files**, and the Node.js test suite to **70 tests** across 10 files (plus Pester `test/common.Tests.ps1`).

## v1.2.0 — 2026-12-20 (Phase 1: General Cleanup and Resets)
- Renamed **Lab Cleanup** screen to **Lab Policy** (`[07]`) to distinguish policy enforcement from disk cleanup.
- Added new **Cleanup** screen (`[06]`) rendered from `catalog/actions.json` (`category: "cleanup"`) with `[ SCAN ALL ]`, `[ SELECT SAFE ]`, `[ CLEAR ]`, `[ CLEAN SELECTED ]`, per-row size previews, inline opt-in options (`MinAgeDays`, `IncludeCookies`, `IncludeHistory`), and double-confirm for `Windows.old`.
- Added 11 cleanup scripts (`scripts/clean_*.ps1`): `clean_temp`, `clean_wu_cache`, `clean_delivery_opt`, `clean_thumbs_icons`, `clean_wer_dumps`, `clean_browsers`, `clean_app_caches`, `clean_recycle`, `clean_old_profiles`, `clean_winold`, `clean_dism` — all supporting `-Mode Preview|Apply|Undo`, `Test-ProtectedPath` enforcement, locked-file skipping, and exact `bytesFreed` reporting.
- Added 7 reset scripts (`scripts/reset_*.ps1`): `reset_spooler`, `reset_audio`, `reset_store_cache`, `reset_icon_search`, `reset_gpo`, `reset_office_repair`, and `reset_browser` (with policy backup/Undo) — with post-apply verification.
- Updated `catalog/actions.json` to **37 actions** (11 cleanup, 15 repair, 11 diagnostic/security/network/lab) and `catalog/cleanup_protected_paths.json` with `protectedUsers`.
- Added `clean_old_profiles` and `clean_winold` to `RESTORE_POINT_ACTIONS` in `src/main/engine.js` and updated `runAction` parameter forwarding for defaults and booleans.
- Expanded Pester protected-path negative/traversal tests (`test/common.Tests.ps1`) and added `test/phase1.test.js` (Preview contract across all 18 new scripts, negative Documents refusal test, exact `bytesFreed` sandbox test, unattended CLI `clean_temp --mode Apply --json`).

## v1.1.0 — 2026-12-20 (Phase 0: Foundation Hardening)
- Added manifest-driven action registry (`catalog/actions.json`, schema v1) covering 14 repair actions and 11 diagnostic actions.
- Extended PowerShell script helpers in `scripts/common/common.ps1` with `Write-Change`, `Test-ProtectedPath`, `Get-FolderSizeSafe`, and additive `Write-Result` fields (`changed`, `bytesFreed`, `undo`, `risk`, `needsAdmin`).
- Added `catalog/cleanup_protected_paths.json` allowlist for protected system/lab directories.
- Migrated `net_reset` (`scripts/reset_net.ps1`) and `wu_reset` (`scripts/reset_wu.ps1`) to the unified `-Mode Preview|Apply|Undo` lifecycle with undo snapshot storage (`config/state/undo_store.json`).
- Added append-only audit journal (`logs/audit.jsonl`) with read-only USB fallback and a new Audit Journal view on the Logs screen.
- Added headless CLI mode (`--list`, `--run <id> [--mode Preview|Apply|Undo] [--param k=v] [--json] [--silent]`, `--report`) with documented exit codes (0, 1, 2, 3).
- Added build-time SHA-256 integrity manifest generator (`tools/generate_integrity.js` -> `integrity.json`), startup verification banner, Apply-mode blocking on mismatch, and deliberate regenerate override in Settings.
- Updated Repair screen to render dynamically from `catalog/actions.json` with risk badges, `[ PREVIEW ]`, `[ RUN ]`, and `[ UNDO ]`.
- Added Pester tests (`test/common.Tests.ps1`) and Phase 0 Node tests (`test/phase0.test.js`).

## v1.0.0 — 2026-12-20
- Initial portable Electron 35 + PowerShell 5.1 release with 10 screens, 37-app catalog, 6 presets, inventory & health engine, 11 diagnostic scripts, 14 repair actions, 7 lab cleanup wrappers, AI Lab (GPU/Python/Envs/LLM/WSL/Course Profiles), A4 PDF/HTML/JSON/CSV reports, and retro-modern Dark/Paper Light themes.
