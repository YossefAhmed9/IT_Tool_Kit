# IT Toolkit — Privilege & Elevation Matrix (ITK-002)

IT Toolkit follows a **standard-user-first** security posture (`DEFAULT_SETTINGS.autoElevateOnStart = false`). Users opt in to elevation via `[ ELEVATE ]` or Settings only when an action requires administrator rights.

---

## Privilege Matrix

| Feature / Action Group | Standard User | Administrator | Notes / Expected Behavior |
|---|---|---|---|
| App startup & dashboard | Allowed | Allowed | No automatic UAC prompt unless user explicitly enables `autoElevateOnStart` |
| System identity, status, live metrics | Allowed | Allowed | Read-only WMI/CIM queries |
| All 12 `diag_*.ps1` suites | Allowed (partial for some checks) | Full | Checks needing elevation return `needs_admin` or `warn`, never silent failure |
| All Network Toolbox checks (`net_ping`, `net_dns`, `net_port`, `net_reach`, `net_trace`, `net_wifi_profiles`, `net_ipconfig`, `net_connections`, `net_discover`, `dns_flush`) | Allowed | Allowed | `net_discover` additionally requires explicit authorization checkbox & private `/24`–`/30` CIDR |
| `clean_temp` (user `%TEMP%`), `clean_thumbs_icons`, `clean_app_caches`, `clean_browsers`, `clean_recycle` | Allowed | Allowed | `clean_temp` cleans `Windows\Temp` only when elevated |
| `clean_wu_cache`, `clean_delivery_opt`, `clean_wer_dumps`, `clean_old_profiles`, `clean_winold`, `clean_dism` | Blocked (`needs_admin`) | Allowed | Integrity check enforced; restore point for destructive tasks |
| `net_reset`, `wu_reset`, `reset_spooler`, `reset_audio`, `reset_icon_search`, `repair_domain_trust`, `enable_local_admin`, `repair_gpu_drivers`, `wmi_repair`, `time_sync`, `chkdsk_schedule`, `sfc`, `dism`, `reset_office_repair` | Blocked (`needs_admin`) | Allowed | Prompts `[ ELEVATE ]` clearly when standard user |
| `domain_fix_toolkit` (`UserQuickFix`, LDAP check, WinRM, offline export) | Allowed | Allowed | Designed to operate without local UAC elevation |
| `internals_policy_unlock`, `reset_browser`, `reset_gpo`, `reset_store_cache` | Allowed (HKCU scope) | Allowed (HKCU + HKLM) | Undo snapshots stored for reversible policy unlocks |
| `internals_process_control`, `internals_file_locks`, `internals_autoruns` | User-owned targets | System-wide | Critical OS process blocklist always enforced |
| `internals_services` (List / Start / Stop / Restart) | List only | Full | Blocks stopping/disabling critical OS services |
| `storage_space_analyzer`, `storage_disks_smart` | Allowed | Allowed | Read-only inspection |
| `storage_bitlocker`, `storage_vss` | Blocked (`needs_admin`) | Allowed | Recovery keys are redacted from logs/audit |
| Lab Policy (`scripts/labcleanup/*`) | `CANNOT CHECK` | Full | Reports `needs_admin` without altering system |
| AI Lab (`ai_gpu`, `ai_python`, `ai_env_*`, `ai_llm`, `ai_virt`) | Allowed | Allowed | User-scoped Python venvs |
| Reports, Logs, Network Profiles | Allowed | Allowed | Falls back to `%TEMP%\ITToolkit` on read-only USB |

---

## Manual Windows Verification Checklist

1. Launch `ITToolkit.exe` as a **standard user** -> confirm **no UAC prompt** appears and badge shows `USER`.
2. Open `[13] Network` as standard user -> run `IP Config`, `Ping`, `DNS Lookup`, `TCP Port`, `Wi-Fi`, and a Network Bundle -> confirm structured results and HTML/JSON reports export cleanly.
3. Confirm `net_discover` refuses to run with the authorization box unchecked and rejects public CIDRs like `8.8.8.0/24`.
4. Attempt a privileged repair (e.g. `wu_reset` or `net_reset`) as standard user -> confirm safe `needs_admin` response without crashing.
5. Click `[ ELEVATE ]` -> confirm UAC prompt appears, relaunches with `--no-auto-elevate`, and badge shows `ADMIN`.
6. Confirm privileged actions run cleanly as administrator and audit entries in `logs/audit.jsonl` contain no passwords, tokens, Wi-Fi keys, or BitLocker recovery keys.
