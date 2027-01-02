# IT Toolkit — Privilege & Elevation Matrix (ITK-002)

| Field | Value |
|---|---|
| **Audit Date** | 2027-01-02 |
| **Baseline Commit** | `bc02bd9` (`v1.2.0`) |
| **Roadmap Reference** | **ITK-002** in [`IT_Toolkit_Execution_Roadmap.md`](../IT_Toolkit_Execution_Roadmap.md) |
| **Manifest Source** | `catalog/actions.json` (51 baseline actions + 9 planned M1 Network Toolbox actions) |

> **Current State Note:** This document preserves the historical `bc02bd9` (ITK-002) baseline privilege audit verbatim.
> For current post-M0–M10, JARVIS MeshCentral 1.1.57 Fleet Console, Domain Problem Solver, and CPU & GPU BIOS state (**22 screens**, **74 actions**, **156 wrapped IPC handlers**, **27 preload namespaces**, **129 integrity-tracked files**), see [`ARCHITECTURE.md`](../ARCHITECTURE.md), [`FEATURES.md`](../FEATURES.md), [`SECURITY.md`](../SECURITY.md), and [`TROUBLESHOOTING_SECURITY_RECOVERY.md`](TROUBLESHOOTING_SECURITY_RECOVERY.md).

> **Scope:** Documents the real startup/elevation lifecycle, every baseline action's privilege contract and exact standard-user vs administrator behavior, every privileged/high-risk IPC channel, and a repeatable manual verification checklist.

---

## 1. Startup & Elevation Model

### 1.1 Packaging Manifest
- `package.json` → `build.win.requestedExecutionLevel`: **`"asInvoker"`**.
- Launching `ITToolkit.exe` (or `electron .` in dev) **never triggers a mandatory Windows OS UAC prompt before the app starts**. The process always begins with the caller's token (standard user or already-elevated administrator).

### 1.2 Auto-Elevation Configuration & Opt-Out
| Control | Location | Default / Trigger | Effect |
|---|---|---|---|
| `autoElevateOnStart` | `DEFAULT_SETTINGS` in `src/main/engine.js` (persisted in `config/settings.json`) | `true` | If `!state.isAdmin && settings.autoElevateOnStart !== false && !info.noAutoElevate`, renderer startup invokes `system:elevate`. |
| `--no-auto-elevate` | CLI argv (`src/main/main.js`) | Absent by default | Sets `system:info.noAutoElevate = true` and suppresses startup auto-elevation. Also appended automatically by `engine.elevate()` so a relaunched instance never loops. |
| `ITTOOLKIT_NO_AUTO_ELEVATE=1` | Environment variable (`src/main/main.js`) | Unset by default | Same effect as `--no-auto-elevate` (useful for CI, automated tests, and restricted lab user sessions). |

> **Roadmap Note:** While `requestedExecutionLevel` is `"asInvoker"`, `autoElevateOnStart` currently defaults to `true`. For strict "standard-user by default, elevate only when needed" behavior (M0 roadmap principle), launch with `--no-auto-elevate` / `ITTOOLKIT_NO_AUTO_ELEVATE=1` or toggle off `autoElevateOnStart` in `[13] Settings`.

### 1.3 Relaunch Mechanism (`scripts/elevate_relaunch.ps1`)
When `engine.elevate()` (`src/main/engine.js`) runs:
1. Packaged mode passes `-ExePath (PORTABLE_EXECUTABLE_FILE || process.execPath)`, `-ArgumentList "--no-auto-elevate"`, `-WorkingDirectory this.externalRoot`.
2. Dev mode passes `-ExePath process.execPath`, `-ArgumentList ". --no-auto-elevate"`, `-WorkingDirectory this.externalRoot`.
3. `scripts/elevate_relaunch.ps1` calls `Start-Process -FilePath $ExePath -Verb RunAs` (triggering the Windows UAC consent/credential prompt).
4. If `Start-Process` succeeds (`status: 'ok'`), `main.js` calls `app.quit()` so only the elevated instance remains.
5. If UAC is declined or fails (`status: 'fail'`), the current instance stays open in **USER** mode and logs `ELEVATION DECLINED`.

### 1.4 Pending Admin Install Handoff
When a standard user selects apps on `[02] Install` where `selectionNeedsAdmin(ids)` is `true` (`src/renderer/app.js` lines 3509–3516):
1. `installer:savePending(ids, true)` writes `config/state/pending_install.json` (`{ appIds, autoStart: true, savedAt }`).
2. `system:elevate()` launches the UAC relaunch.
   - **If elevation is cancelled/fails:** renderer clears the file via `installer:savePending([], false)` and shows a toast pointing to `[ CAN'T ELEVATE? ]`.
   - **If elevation succeeds:** the new elevated instance runs `init()`. Once `state.isAdmin` is `true`, it calls `installer:consumePending()` (10-minute TTL via `maxAgeMs = 10 * 60 * 1000`, deletes the file immediately after reading), switches to `[02] Install`, restores `state.selectedAppIds`, and auto-clicks `#btn-install-run`.

### 1.5 Standard-User vs Administrator Startup Behavior

| Aspect | Standard User (`isAdmin: false`) | Administrator (`isAdmin: true`) |
|---|---|---|
| Top-bar badge | `USER` (`badge primary`), `[ ELEVATE ]` button visible | `ADMIN` (`badge success`), `[ ELEVATE ]` button hidden |
| Startup with `autoElevateOnStart: true` (no opt-out flag) | Triggers UAC prompt via `elevate_relaunch.ps1`; if declined, stays in USER mode with toast recommending `[ FIX DOMAIN ]` | Skips UAC prompt; continues directly to UI |
| Startup with `--no-auto-elevate`, `ITTOOLKIT_NO_AUTO_ELEVATE=1`, or `autoElevateOnStart: false` | Remains in USER mode with zero UAC prompts | Continues directly as ADMIN |
| `pending_install.json` | Not consumed | Consumed if ≤10 min old, deleted, queue restored and auto-started |
| `isReadOnlyUsb` fallback | If toolkit root is not writable, writes logs/config/reports to writable fallback (`writableRoot`) | Same behavior |
| Lab Policy (`[07]`) check | `checkCleanupAll(false)` marks all 8 tasks `Needs Admin` without running scripts | Runs `-Mode Check` on each of the 8 `labcleanup/*.ps1` tasks |
| Headless CLI (`--run <id>`) | Returns exit code **`2`** if script emits `status: 'needs_admin'` | Runs full privileged operation; exit `0`/`1` |

### 1.6 All UAC Trigger Points
1. **Startup auto-elevation** (`src/renderer/app.js` line 3909) — guarded by `!state.isAdmin && settings.autoElevateOnStart !== false && !info.noAutoElevate`.
2. **Top-bar `[ ELEVATE ]` button** — calls `window.ittoolkit.system.elevate()`.
3. **Installer queue (`[02] Install`)** — saves `pending_install.json` and calls `system.elevate()` when `selectionNeedsAdmin(ids)` is true.
4. **In-screen elevate buttons (`src/renderer/app.js`)** — explicit buttons across admin-gated panels (including BitLocker `#btn-stg-bl-elevate`, VSS `#btn-stg-vss-elevate`, Internals/Repair/Cleanup/Lab Policy elevate triggers at lines 1559, 2295, 2667, 2675, 2737, 2925, 3028, 3062, 3424).

### 1.7 Cross-Cutting Engine Guards
- **Integrity lock:** When `integrity.json` verification fails (`isApplyBlocked()`), `engine.runAction()` blocks `Apply` and `Undo` for every action where `action.risk !== 'safe'` (returns `status: 'fail'`, `data.integrityBlocked: true`). `Preview` and `safe` diagnostics remain open. `cleanup:runTask`, `apps:repair`, and `apps:uninstall` are also blocked when integrity fails.
- **Pre-action Restore Point (`RESTORE_POINT_ACTIONS`):** `net_reset`, `wu_reset`, `wmi_repair`, `chkdsk_schedule`, `clean_old_profiles`, and `clean_winold` call `restore_point.ps1` before `Apply`. If the caller is non-admin, `restore_point.ps1` returns `needs_admin` and aborts the action before mutating the system.
- **Credential piping (`requiresCredentials: true`):** Only `repair_domain_trust` sets `requiresCredentials: true` in `catalog/actions.json`. Credentials are passed via child-process `stdin` (`-ReadCredentialsFromStdin`), never CLI arguments or logs.

---

## 2. Action Privilege Matrix

### 2.1 Baseline Actions (`catalog/actions.json` — All 51 Actions)

| Action ID | Category | Script | Risk | `needsAdmin` | Preview | Undo | Standard User Behavior | Admin Behavior |
|---|---|---|---|---|---|---|---|---|
| `clean_temp` | `cleanup` | `clean_temp.ps1` | `caution` | `false` | `true` | `false` | Scans/deletes `%TEMP%` files older than `MinAgeDays` (skips protected paths & reparse points). | Same plus `C:\Windows\Temp` (unless `ITTOOLKIT_CLEAN_TEMP_USER_ONLY=1`). |
| `clean_wu_cache` | `cleanup` | `clean_wu_cache.ps1` | `caution` | `true` | `true` | `false` | Returns `needs_admin` (no mutation). | Stops `wuauserv`/`bits`, clears `SoftwareDistribution\Download`, restarts services. |
| `clean_delivery_opt` | `cleanup` | `clean_delivery_opt.ps1` | `safe` | `true` | `true` | `false` | Preview warns to run as Admin; Apply returns `needs_admin`. | Clears Delivery Optimization NetworkService cache. |
| `clean_thumbs_icons` | `cleanup` | `clean_thumbs_icons.ps1` | `safe` | `false` | `true` | `false` | Removes unlocked `thumbcache_*.db`, `iconcache_*.db`, `IconCache.db` in `%LOCALAPPDATA%` (skips locked). | Same (current user `%LOCALAPPDATA%`). |
| `clean_wer_dumps` | `cleanup` | `clean_wer_dumps.ps1` | `safe` | `true` | `true` | `false` | Returns `needs_admin` on Apply. | Removes WER archives, Minidumps, and `MEMORY.DMP`. |
| `clean_browsers` | `cleanup` | `clean_browsers.ps1` | `caution` | `false` | `true` | `false` | Clears current user Chrome/Edge/Firefox caches (cookies/history opt-in). | Same (current user `%LOCALAPPDATA%` / `%APPDATA%`). |
| `clean_app_caches` | `cleanup` | `clean_app_caches.ps1` | `safe` | `false` | `true` | `false` | Clears current user Teams, Zoom, Office, VS Code, Gradle, and Dart Pub caches. | Same (current user profile). |
| `clean_recycle` | `cleanup` | `clean_recycle.ps1` | `caution` | `false` | `true` | `false` | Counts/empties current user Recycle Bin across drives via Shell COM / `Clear-RecycleBin`. | Empties Recycle Bin (elevated token; system/other-SID items if accessible). |
| `clean_old_profiles` | `cleanup` | `clean_old_profiles.ps1` | `destructive` | `true` | `true` | `false` | Restore point check and script return `needs_admin` (blocked before mutation). | Creates restore point, then removes inactive non-admin, non-allowlisted user profiles. |
| `clean_winold` | `cleanup` | `clean_winold.ps1` | `destructive` | `true` | `true` | `false` | Restore point check and script return `needs_admin` (blocked before mutation). | Creates restore point, then permanently removes `C:\Windows.old`. |
| `clean_dism` | `cleanup` | `clean_dism.ps1` | `caution` | `true` | `true` | `false` | Returns `needs_admin` (cannot analyze/clean WinSxS). | Runs `DISM /StartComponentCleanup`. |
| `sfc` | `repair` | `fix_run.ps1` | `caution` | `true` | `false` | `false` | Returns `needs_admin` (`ADMIN-LOCKED`). | Runs `sfc /scannow` (600s timeout). |
| `dism` | `repair` | `fix_run.ps1` | `caution` | `true` | `false` | `false` | Returns `needs_admin` (`ADMIN-LOCKED`). | Runs `DISM /Online /Cleanup-Image /RestoreHealth` (600s timeout). |
| `net_reset` | `repair` | `reset_net.ps1` | `caution` | `true` | `true` | `false` | Restore point pre-check and script return `needs_admin`. | Creates restore point; resets Winsock, IP stack, and flushes DNS. |
| `dns_flush` | `repair` | `fix_run.ps1` | `safe` | `false` | `false` | `false` | Runs `ipconfig /flushdns` successfully. | Same. |
| `wu_reset` | `repair` | `reset_wu.ps1` | `caution` | `true` | `true` | `true` | Restore point pre-check and script return `needs_admin`. | Creates restore point; stops WU services, renames `SoftwareDistribution` & `catroot2`; saves undo snapshot. |
| `reset_spooler` | `repair` | `reset_spooler.ps1` | `caution` | `true` | `true` | `false` | Returns `needs_admin`. | Stops Spooler, clears `PRINTERS` queue, restarts and verifies empty. |
| `reset_audio` | `repair` | `reset_audio.ps1` | `safe` | `true` | `true` | `false` | Returns `needs_admin`. | Restarts `AudioEndpointBuilder` and `Audiosrv`, verifies running. |
| `reset_store_cache` | `repair` | `reset_store_cache.ps1` | `safe` | `false` | `true` | `false` | Runs `wsreset.exe` (30s timeout) against user Store `LocalCache`. | Same. |
| `reset_icon_search` | `repair` | `reset_icon_search.ps1` | `caution` | `true` | `true` | `false` | Returns `needs_admin`. | Clears icon cache DBs, restarts Explorer, resets `WSearch` index. |
| `reset_gpo` | `repair` | `reset_gpo.ps1` | `safe` | `false` | `true` | `false` | Runs `gpupdate /force` non-interactively (user-scope policies; computer-scope policies may require elevation/domain). | Full computer + user `gpupdate /force`. |
| `repair_domain_trust` | `repair` | `repair_domain_trust.ps1` | `caution` | `true` | `true` | `false` | Returns `needs_admin` on Apply. *(Accepts credentials via `stdin` only.)* | Resets public DNS to DHCP, starts AD services, `klist purge`, W32Time sync, LDAP check, 3-stage in-place repair (optional fallback unjoin). |
| `domain_fix_toolkit` | `repair` | `repair_domain_methods.ps1` | `caution` | `false` | `true` | `false` | Runs without local UAC: `UserQuickFix` (DNS/Kerberos), `AdLdapCheckRepair` (LDAP w/ optional creds), `RemoteWinRM`, or `ExportBundle`. | Same plus elevated local service/state visibility where available. |
| `enable_local_admin` | `repair` | `repair_enable_local_admin.ps1` | `caution` | `true` | `true` | `true` | Returns `needs_admin`. | Enables existing local account via ADSI (no new user creation), optional admin group add + password update; saves undo snapshot. |
| `repair_gpu_drivers` | `repair` | `repair_gpu_drivers.ps1` | `caution` | `true` | `true` | `false` | Returns `needs_admin`. | Re-enables display adapter, installs USB/UNC/GitHub `.inf`/`.cab` via `pnputil`, MS Update Catalog PCI fetch, or Windows Update fallback. |
| `internals_policy_unlock` | `repair` | `internals_policy_unlock.ps1` | `caution` | `false` | `true` | `true` | Scans/removes `HKCU` policy lockouts; skips `HKLM` values with `warn` or returns `needs_admin` if only `HKLM` items need restore. | Scans/removes both `HKCU` and `HKLM` TaskMgr/Regedit/CMD/Explorer/WU/Defender/IFEO lockouts; reversible via undo snapshot. |
| `reset_office_repair` | `repair` | `reset_office_repair.ps1` | `caution` | `true` | `true` | `false` | Returns `needs_admin`. | Launches `OfficeClickToRun.exe` silent Quick Repair if installed. |
| `reset_browser` | `repair` | `reset_browser.ps1` | `caution` | `false` | `true` | `true` | Removes `HKCU` Chrome/Edge/Firefox policies (undoable) and optional user extensions. | Removes both `HKCU` and `HKLM` browser policies (undoable) and optional user extensions. |
| `wmi_repair` | `repair` | `fix_run.ps1` | `caution` | `true` | `false` | `false` | Restore point pre-check and script return `needs_admin`. | Creates restore point; runs `winmgmt /verifyrepository` and salvage if inconsistent. |
| `time_sync` | `repair` | `fix_run.ps1` | `safe` | `true` | `false` | `false` | Returns `needs_admin` (`ADMIN-LOCKED`). | Starts `W32Time` if needed and runs `w32tm /resync /force`. |
| `chkdsk_schedule` | `repair` | `fix_run.ps1` | `destructive` | `true` | `false` | `false` | Restore point pre-check and script return `needs_admin`. | Creates restore point; schedules `chkdsk C: /f` on next reboot. |
| `diag_hardware` | `diagnose` | `diag_hardware.ps1` | `safe` | `false` | `false` | `false` | Runs CPU/RAM/BIOS/board checks; `hw_temp` subtest reports `needs_admin`. | Runs all hardware checks including CPU thermal zone temperature. |
| `diag_storage` | `diagnose` | `diag_storage.ps1` | `safe` | `false` | `false` | `false` | Runs free space checks; `st_smart` subtest reports `needs_admin`. | Runs free space, SMART health, and storage checks. |
| `diag_memory` | `diagnose` | `diag_memory.ps1` | `safe` | `false` | `false` | `false` | Full RAM usage and top 5 memory processes check. | Same (sees full process names/owners). |
| `diag_drivers` | `diagnose` | `diag_drivers.ps1` | `safe` | `false` | `false` | `false` | Full PnP problem devices, GPU PCI ID/driver, DPI/resolution, and 7-host reachability checks. | Same. |
| `diag_windows` | `diagnose` | `diag_windows.ps1` | `safe` | `false` | `false` | `false` | Checks activation, update age, pending reboot, and uptime. | Same (fuller WMI/update visibility where restricted). |
| `diag_events` | `diagnose` | `diag_events.ps1` | `safe` | `false` | `false` | `false` | Reads accessible System/App, BSOD/KP41, and disk/NTFS events (restricted channels skipped gracefully). | Reads full System/App/Security event log channels. |
| `diag_startup` | `diagnose` | `diag_startup.ps1` | `safe` | `false` | `false` | `false` | Counts startup items and stopped automatic services. | Same. |
| `diag_security` | `security` | `diag_security.ps1` | `safe` | `false` | `false` | `false` | Checks Defender/firewall/local admins; `sec_bitlocker` and `sec_smb1` subtests report `needs_admin`. | Full Defender, firewall, local admins, BitLocker, and SMBv1 checks. |
| `diag_network` | `network` | `diag_network.ps1` | `safe` | `false` | `false` | `false` | Checks active adapters, gateway ping, DNS, internet, and time sync. | Same. |
| `diag_peripherals` | `diagnose` | `diag_peripherals.ps1` | `safe` | `false` | `false` | `false` | Checks printer error states and print jobs stuck >1 hour. | Same. |
| `diag_lab` | `lab` | `diag_lab.ps1` | `safe` | `false` | `false` | `false` | Verifies required apps in configured lab preset (`ai_lab_standard` default). | Same. |
| `diag_domain` | `diagnose` | `diag_domain.ps1` | `safe` | `false` | `false` | `false` | Runs AD/DC/DNS/Kerberos/NETLOGON/ADSI checks; privileged W32Time query reports `needs_admin` if service up (or `warn` if down). | Full domain, Kerberos skew, W32Time, trust, and ADSI local admin inspection. |
| `internals_process_control` | `internals` | `sys_process_control.ps1` | `caution` | `false` | `true` | `false` | Controls own processes (critical OS blocklist enforced); returns `needs_admin` on access denied for elevated/other-user PIDs. | Controls any non-blocklisted process (kill/tree/suspend/resume/priority). |
| `internals_file_locks` | `internals` | `sys_file_locks.ps1` | `caution` | `false` | `true` | `false` | Restart Manager inspection & unlocking for accessible files/own lockers; access-denied paths/services fail gracefully. | Full file lock detection, locker termination, and force delete (protected paths still guarded). |
| `internals_autoruns` | `internals` | `sys_autoruns.ps1` | `caution` | `false` | `true` | `false` | Lists all entries; toggles `User` scope entries; returns `needs_admin` for `Machine` scope toggles (Winlogon entries always read-only). | Lists and toggles both `User` and `Machine` Run/Startup/Scheduled Task entries (Winlogon remains read-only). |
| `internals_services` | `internals` | `sys_services.ps1` | `caution` | `true` | `true` | `false` | `List` works read-only (`isAdmin: false`); `Start`/`Stop`/`Restart`/startup-type return `needs_admin`. | Full service control (blocks stopping/disabling critical services such as `RpcSs`). |
| `storage_space_analyzer` | `storage` | `storage_space_analyzer.ps1` | `safe` | `false` | `false` | `false` | Scans accessible folders/files (`DirectoryInfo`), skips access-denied paths. | Scans full volume including protected system/other-user directories. |
| `storage_disks_smart` | `storage` | `storage_disks_smart.ps1` | `safe` | `false` | `false` | `false` | Returns disks, partitions, volumes, and available metadata (`isAdmin: false`). | Returns full SMART reliability counters and restricted storage fields. |
| `storage_bitlocker` | `storage` | `storage_bitlocker.ps1` | `caution` | `true` | `true` | `false` | Immediately returns `needs_admin` for all operations (Status/Suspend/Resume/ExportKey). | Full Status, Suspend/Resume (`RebootCount`), and file-only `ExportKey` (key never logged or printed). |
| `storage_vss` | `storage` | `storage_vss.ps1` | `caution` | `true` | `true` | `false` | Returns `needs_admin` for `List`, `Browse`, `Restore`, and `Create` (outside test mode). | Lists, traversal-guarded browses/restores deleted files, and creates `C:\` shadow copies. |

**Baseline Summary:** 51 total actions — **23** with `needsAdmin: true`, **28** with `needsAdmin: false`; **31** with `supportsPreview: true`; **4** with `supportsUndo: true` (`wu_reset`, `enable_local_admin`, `internals_policy_unlock`, `reset_browser`); **3** `destructive` (`clean_old_profiles`, `clean_winold`, `chkdsk_schedule`).

---

### 2.2 Planned M1 Network Toolbox Actions (9 Actions — Not Yet in `catalog/actions.json`)

> The first 6 scripts already exist under `scripts/net_*.ps1` and emit structured `RESULT:` JSON with `NeedsAdmin: false` and `Risk: 'safe'`. The remaining 3 scripts will be authored in M1. None expose Wi-Fi passwords (`key=clear` is prohibited).

| Action ID | Category | Script | Risk | `needsAdmin` | Preview | Undo | Standard User Behavior | Admin Behavior |
|---|---|---|---|---|---|---|---|---|
| `net_ping` *(existing script)* | `network` | `net_ping.ps1` | `safe` | `false` | `false` | `false` | ICMP echo count (1–20), default gateway fallback, latency/loss stats. | Same. |
| `net_dns` *(existing script)* | `network` | `net_dns.ps1` | `safe` | `false` | `false` | `false` | `Resolve-DnsName` (`DnsOnly`) against system or specified DNS server; M1 expands beyond `A` records. | Same. |
| `net_port` *(existing script)* | `network` | `net_port.ps1` | `safe` | `false` | `false` | `false` | TCP connect probe (`Port` 1–65535, `TimeoutMs` 200–15000). | Same. |
| `net_reach` *(existing script)* | `network` | `net_reach.ps1` | `safe` | `false` | `false` | `false` | Gateway ping, DNS, `msftconnecttest.com`, optional SMB 445 server & printer ports (9100/631/515). | Same. |
| `net_trace` *(existing script)* | `network` | `net_trace.ps1` | `safe` | `false` | `false` | `false` | `tracert.exe -d -h <1..30> -w 800` with parsed hop latencies and reach status. | Same. |
| `net_wifi_profiles` *(existing script)* | `network` | `net_wifi_profiles.ps1` | `safe` | `false` | `false` | `false` | Lists saved Wi-Fi profile names and current SSID/signal/state; returns `unsupported` if no WLAN adapter/service. **Never reads `key=clear`.** | Same. |
| `net_adapters_ip` *(planned M1)* | `network` | `net_adapters_ip.ps1` | `safe` | `false` | `false` | `false` | Lists adapter state, MAC, IPv4/IPv6, subnet, gateway, DHCP, and DNS servers. | Same. |
| `net_connections` *(planned M1)* | `network` | `net_connections.ps1` | `safe` | `false` | `false` | `false` | Lists listening TCP/UDP ports and active connections; owning executable paths/names may be restricted for elevated/SYSTEM PIDs. | Same plus full owning process path visibility. |
| `net_subnet_scan` *(planned M1)* | `network` | `net_subnet_scan.ps1` | `caution` | `false` | `true` | `false` | Preview shows authorized CIDR scope/host count; Apply requires explicit scope confirmation with rate/concurrency/timeout limits and cancellation. | Same (optional ARP/neighbor detail if elevated). |

---

## 3. Privileged & High-Risk IPC Channel Matrix

All channels below are registered in `src/main/main.js` unless marked *Planned*. **At commit `bc02bd9`, none of the handlers perform sender validation (`event.senderFrame`)**.

| IPC Channel | Privilege / Side Effect | Current Validation / Guard | Risk / Gap (at `bc02bd9`) | Planned M0/M1/M2 Hardening |
|---|---|---|---|---|
| `system:elevate` | Triggers UAC relaunch (`elevate_relaunch.ps1`, `-Verb RunAs`) and quits current app if accepted | Passes fixed `--no-auto-elevate` args and `engine.externalRoot` | No sender check; renderer can repeatedly prompt UAC | Validate sender frame; debounce/guard against duplicate UAC prompts |
| `actions:run` | Dispatches manifest actions (`Preview` / `Apply` / `Undo`), restore points, `stdin` creds, audit journal | Validates `actionId` in `actions.json`, `mode` enum, `supportsPreview`/`supportsUndo`, integrity lock | No sender check; param values converted via `String(val)` without strict per-param schema enforcement | Sender check; strict param type/regex/range validation; canonical path params; normalized result shape |
| `installer:run` | Downloads `https://` installers, executes silent `.exe`/`.msi`/portable `.zip`/WinGet installs | `https://` check for URLs; optional `inst.sha256` check; `Scope` passed to `install_run.ps1` | 0/41 catalog apps have `sha256`; no Authenticode check; no sender check | Trust state model (`Verified`/`Signed`/`Unknown`/`Invalid`), SHA-256 + Authenticode checks, sender check |
| `installer:uninstall` | Spawns `uninstall_run.ps1` with caller-supplied `args` array | None in `main.js` (raw `args` forwarded directly) | **High:** renderer can pass arbitrary flags/commands to `uninstall_run.ps1` | Replace raw `args` with typed payload validated against approved IDs / registry entries |
| `apps:fix` / `apps:repair` / `apps:uninstall` | Reinstalls dependencies, runs `msiexec.exe /fa`, or executes uninstall commands via `uninstall_run.ps1` | `repairApp` & `uninstallApp` check `isApplyBlocked()` | Trusts renderer-supplied `appObj.uninstallString` / `quietUninstall` / `wingetId` | Look up target app in server-side `engine.lastInventory` by canonical ID instead of trusting renderer strings |
| `diagnose:runOne` | Runs diagnostic script with optional `-Test` argument | Adds `-DriversRoot`/`-DriverSource` for `diag_drivers.ps1` | **High:** forwards arbitrary `script` string to `engine.runScript` (not allowlisted to `DIAG_SCRIPTS`) | Strict allowlist against `DIAG_SCRIPTS` + validate `testId` format |
| `ai:runTab` | Runs AI Lab script with 600s timeout and caller-supplied `args` | None in `main.js` | **High:** forwards arbitrary `script` and `args` to `engine.runScript` | Strict allowlist (`ai_gpu.ps1`, `ai_python.ps1`, `ai_env_*.ps1`, `ai_llm.ps1`, `ai_virt.ps1`) + typed flag validation |
| `ai:deleteEnv` | Deletes AI Python virtual environment via `ai_env_delete.ps1 -Template <template>` | None in `main.js` | No allowlist/format check on `template` | Allowlist against `catalog/envs/*.txt` basenames + path containment |
| `cleanup:runTask` / `cleanup:runAll` | Runs Lab Policy scripts (`scripts/labcleanup/*.ps1`) with `-Mode` | Blocks non-`Check` when integrity fails; resolves `taskId` in `cleanup_tasks.json` | No sender check; `mode` not validated in `main.js` against `Check`/`Preview`/`Apply` | Sender check + strict `mode` enum validation |
| `storage:analyzeSpace` | Spawns `storage_space_analyzer.ps1` against `rootPath` (90s timeout) | Numeric args stringified | `rootPath` not canonicalized/validated; no sender check | Validate/canonicalize drive/directory path and clamp numeric bounds |
| `storage:openDiskMgmt` | Detached spawn of `mmc.exe diskmgmt.msc` | Hardcoded executable & arg | No sender check | Sender check + confirm/log |
| `system:openPath` / `system:openFolder` / `system:openExternal` | Opens local file/folder in OS shell or URL in browser | `openExternal` checks `^https?://`; `openFolder` checks `logs/reports/config/root` map | `openPath` & `openFolder` fallback accept **any** arbitrary path (could execute arbitrary local file/exe) | Restrict `openFolder` strictly to allowlist keys; restrict `openPath` to canonical paths inside `writableRoot`/`externalRoot` and safe extensions (`.pdf/.html/.json/.csv/.log/.txt`) |
| `integrity:regenerate` | Overwrites `integrity.json` with current SHA-256 hashes of `scripts/` and `catalog/` | Appends audit entry | Bypass risk if invoked programmatically without explicit human approval | Sender check + require explicit user confirmation flag / rate-limit |
| `reports:mergeCsv` | Reads JSON report files and writes merged lab CSV | Writes to `writableRoot/reports` | Uses `path.join(dir, f)` without basename/traversal guard | Restrict filenames to basename match `^[A-Za-z0-9._-]+\.json$` contained inside `reports/` |
| `settings:update` | Merges partial object into `config/settings.json` | None (spreads arbitrary keys) | Renderer can inject arbitrary keys or disable `autoElevateOnStart`/`confirmBeforeAction`/change `driverSourcePath` | Allowlist keys and validate value types/bounds (e.g., `driverSourcePath`, `logRetentionDays`) |
| `scripts:cancel` *(planned M0)* | Terminates an active child PowerShell script process tree by run ID | Not yet implemented | Must prevent cancelling unrelated OS PIDs | Track active `ChildProcess` handles in main engine map keyed by generated run token |
| `network:*` *(planned M1)* | Wraps 9 Network Toolbox actions + profile load/save/import/export + bundle export | Not yet implemented | Subnet discovery could scan unauthorized networks if unguarded | Strict action ID allowlist, `Test-SafeHostName` + CIDR validation, explicit authorization & rate limits, never expose Wi-Fi keys |
| `troubleshoot:*` *(planned M2)* | Runs deterministic workflow checks from `catalog/workflows.json` and proposes repairs | Not yet implemented | Must never auto-apply mutations from rule matches | Read-only diagnosis separated from remediation; all mutations route through validated `actions:run` after explicit approval |

---

## 4. Standard-User vs Administrator Verification Checklist

Execute on a clean Windows 10/11 test PC (once as a **Standard User** account, once as an **Administrator** account) and record pass/fail + evidence:

- [ ] **Startup (`asInvoker`):** Confirm `ITToolkit.exe` launches without a pre-window OS UAC prompt in both accounts.
- [ ] **Auto-elevate opt-out:** Launch with `--no-auto-elevate` and separately with `ITTOOLKIT_NO_AUTO_ELEVATE=1` as Standard User; verify zero UAC prompts, `USER` badge shown, and `[ ELEVATE ]` button visible.
- [ ] **Auto-elevate prompt & decline:** Launch as Standard User with `autoElevateOnStart: true` (no opt-out flag); decline UAC; verify app stays open in `USER` mode, logs `ELEVATION DECLINED`, and does not loop.
- [ ] **Auto-elevate accept:** Repeat and accept UAC; verify old process exits, elevated instance starts with `--no-auto-elevate`, shows `ADMIN` badge, and hides `[ ELEVATE ]`.
- [ ] **Pending install handoff:** As Standard User, select an admin app on `[02] Install` and click Run; verify `pending_install.json` is written, accept UAC, confirm elevated app opens `[02] Install`, deletes `pending_install.json`, and auto-starts the queue. Repeat declining UAC and confirm `pending_install.json` is cleared.
- [ ] **Non-admin actions (`needsAdmin: false`):** Verify all 28 baseline `needsAdmin: false` actions run in `USER` mode without unexpected UAC prompts (including `clean_temp` `%TEMP%`-only scoping, `reset_browser` `HKCU`-only scoping, `internals_policy_unlock` `HKCU` vs `HKLM` skip warning, `internals_autoruns` `User` toggle vs `Machine` `needs_admin`, `internals_process_control` own vs elevated PID `needs_admin`, and `domain_fix_toolkit` `UserQuickFix`).
- [ ] **Admin actions (`needsAdmin: true`):** Verify all 23 baseline `needsAdmin: true` actions return `status: 'needs_admin'` (no partial mutation) as Standard User and succeed (or report genuine system state) as Administrator.
- [ ] **Partial diagnostic subtests:** Run `diag_hardware`, `diag_storage`, `diag_security`, and `diag_domain` as Standard User; confirm `hw_temp`, `st_smart`, `sec_bitlocker`, `sec_smb1`, and restricted W32Time report `needs_admin` (not false `ok`/`fail`).
- [ ] **Restore point gate:** Verify the 6 `RESTORE_POINT_ACTIONS` (`net_reset`, `wu_reset`, `wmi_repair`, `chkdsk_schedule`, `clean_old_profiles`, `clean_winold`) fail cleanly with `needs_admin` before modifying anything as Standard User, and call `restore_point.ps1` first as Admin.
- [ ] **Undo round-trip:** As Admin, test Preview → Apply → Undo for `wu_reset`, `enable_local_admin`, `internals_policy_unlock`, and `reset_browser` (in an isolated VM/test account).
- [ ] **Integrity lock:** Temporarily alter a copy of a tracked script (never commit), confirm `Apply`/`Undo` for `caution`/`destructive` actions return `integrityBlocked: true` while `Preview` and `safe` diagnostics still run.
- [ ] **Secret non-exposure:**
  - Confirm `net_wifi_profiles.ps1` returns profile names only (no `key=clear` / passwords).
  - Confirm `storage_bitlocker.ps1 -Operation ExportKey` writes only to the target `.txt` file and contains zero recovery digits in stdout, `RESULT:`, `logs/*.log`, or `logs/audit.jsonl`.
  - Confirm `repair_domain_trust` receives credentials via `stdin` only and never writes passwords to process command line, logs, or audit entries.
- [ ] **Read-only USB mode:** Run from a read-only folder as Standard User; verify `isReadOnlyUsb` badge displays and logs/config/reports redirect to `writableRoot`.
- [ ] **CLI exit codes:** Verify `--run sfc` returns exit code **`2`** as Standard User, `--run dns_flush` returns **`0`**, `--run unknown_id` returns **`3`**.
- [ ] **Lab Policy (`[07]`):** Confirm `checkCleanupAll` reports `Needs Admin` without executing scripts as Standard User, and evaluates all 8 tasks properly as Admin.
- [ ] **M1 Network Toolbox (once built):** Confirm all 9 M1 actions run as Standard User without UAC prompts, Wi-Fi keys remain hidden, and `net_subnet_scan` enforces explicit scope confirmation and cancellation.
