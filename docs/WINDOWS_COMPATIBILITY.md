# Windows Compatibility Matrix

Reference guide for supported operating systems, architectures, shell runtimes, firmware constraints, connectivity modes, and privilege requirements in **IT Toolkit** (`v1.2.0`, see [`package.json`](../package.json)).

---

## 1. Operating System Support Matrix

| Windows Version | Release | Build | Status | Notes |
| --- | --- | --- | --- | --- |
| Windows 10 (x64) | 21H2 | 19044 | Supported | Security-update servicing ended for Home/Pro; Enterprise/LTSC remain compatible. |
| Windows 10 (x64) | 22H2 | 19045 | Supported | Primary Windows 10 baseline for lab PCs. |
| Windows 11 (x64) | 22H2 | 22621 | Supported | Compatible; recommend updating to 23H2/24H2 where supported. |
| Windows 11 (x64) | 23H2 | 22631 | Supported | Primary Windows 11 compatibility target. |
| Windows 11 (x64) | 24H2 | 26100 | Supported | Verified against built-in Windows PowerShell 5.1 and Electron 35 runtime. |
| Windows 7 / 8 / 8.1 | — | — | Unsupported | Electron 35 and modern CIM/WinGet cmdlets are unavailable. |
| Windows Server | 2019 / 2022 / 2025 | — | Unverified | Core scripts may work, but desktop/WinGet/UI workflows are not officially tested. |

---

## 2. CPU Architecture Assumptions

| Architecture | Status | Details |
| --- | --- | --- |
| `x64` (64-bit Intel/AMD) | **Supported** | Matches [`package.json`](../package.json) portable Windows build target (`dist/ITToolkit.exe`) and bundled driver/installer packs. |
| `ia32` (32-bit x86) | **Unsupported** | Electron 35 build and modern lab tools target 64-bit Windows only. |
| `arm64` (Windows on ARM) | **Unverified** | Emulation may run the UI, but kernel drivers, PCI/GPU repair packs, and native installers are untested on ARM64. |

See [`tools/generate_release_manifest.js`](../tools/generate_release_manifest.js) for machine-readable `supportedArchitectures` / `unsupportedArchitectures` metadata emitted during release packaging.

---

## 3. PowerShell & Runtime Baseline

- **Windows PowerShell 5.1 (`powershell.exe`)** is the mandatory baseline for every script in `scripts/`. PowerShell 7+ (`pwsh`) is **not** required.
- Scripts avoid PS 7-only syntax (`??`, `?.`, `?:`, `&&`, `||`, `ForEach-Object -Parallel`).
- Scripts are invoked explicitly as `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File <script>`.
- If Group Policy blocks PowerShell script execution completely, the UI shows the **`SCRIPTS BLOCKED BY POLICY`** banner and disables script-backed actions.
- **Developer tip:** When `npm.ps1` is blocked by execution policy, run `npm.cmd` (e.g., `npm.cmd test`, `npm.cmd run build`).
- **Node.js requirement (source builds only):** Node.js 20+ (CI uses Node.js 22); packaged `ITToolkit.exe` embeds its own runtime with only **2 minimal runtime npm dependencies** (`ws`, `minimist`, unpacked via `asarUnpack` for optional MeshCentral `meshctrl.js` 1.1.57).

---

## 4. UEFI, Secure Boot & Hardware Notes

- **UEFI & Secure Boot:** IT Toolkit does not modify Secure Boot keys or bootloaders.
- **CPU & GPU BIOS / Firmware Manager (`[16] Updates` -> `CPU & GPU BIOS`):** `pkg_bios_firmware.ps1` inspects CPU microcode, motherboard UEFI/BIOS, and GPU VBIOS versions; checks Windows Update firmware updates (offline-aware); verifies local packages via SHA-256 and Authenticode (blocking UNC/traversal/script extensions); backs up GPU VBIOS (`.rom`/`.bin`) to `backups/bios/`; launches vendor CPU updaters or allowlisted GPU flashers (`nvflash`, `nvflash64`, `amdvbflash`, `atiflash`); and optionally reboots to UEFI setup — gated by AC power, BitLocker preflight, and explicit `ConfirmDangerous` confirmation.
- **BitLocker & Firmware/Driver Updates:** Suspending BitLocker before BIOS/UEFI or firmware updates requires Administrator privileges (`storage_bitlocker`). IT Toolkit **never** bypasses or weakens BitLocker encryption.
- **Unsigned / Third-Party Drivers:** Windows 10/11 x64 with Secure Boot enforces kernel-mode driver signing. `repair_gpu_drivers.ps1` and `drv_manage.ps1` rely on `pnputil` and signed vendor/Microsoft Update Catalog packages.
- **Hardware Telemetry:** Thermal zone readings (`diag_hardware.ps1`) and SMART reliability counters (`diag_storage.ps1`, `storage_disks_smart.ps1`) depend on OEM firmware/WMI support and elevation.

---

## 5. Offline & Limited-Network Behavior

- **Air-gap safe UI:** Fonts (`Inter`, `JetBrains Mono`) are bundled locally under `assets/fonts/` and Content Security Policy enforces `connect-src 'none'` in [`src/renderer/index.html`](../src/renderer/index.html).
- **Offline-capable features:** Local diagnostics, guided local troubleshooting, cleanup, repairs that do not require downloads (`sfc`, `dns_flush`, `reset_spooler`, `reset_audio`), local/USB installers (`installers/`, `portable/`), local `.inf`/`.cab` driver packs (`drivers/`), Lab Policy, Internals, Storage/VSS, and PDF/HTML/JSON/CSV report generation.
- **Online-dependent features:** WinGet/Chocolatey/Scoop remote downloads, Microsoft Update Catalog PCI lookup, Windows Update fallback, external reachability tests (`net_reach`, `net_dns`, `net_trace`), and optional Fleet/MeshCentral server connections.
- **Graceful degradation:** Enabling **Offline Mode** in Settings (`offlineMode: true` in `config/settings.json`) suppresses online download attempts so features fail clearly instead of timing out or falling back to untrusted sources.

---

## 6. Standard-User vs Administrator Execution

- Packaged builds use `requestedExecutionLevel: "asInvoker"` ([`package.json`](../package.json)), so Windows never forces a UAC prompt before the app launches.
- Startup auto-elevation is controlled by `autoElevateOnStart` in `config/settings.json` and can be bypassed with `--no-auto-elevate` or `ITTOOLKIT_NO_AUTO_ELEVATE=1`.
- Standard users can run safe diagnostics, read-only inventory, network inspection, user-scoped cleanups, and `Preview` checks.
- Administrator elevation unlocks machine-wide repairs (`sfc`, `dism`, `wu_reset`, `net_reset`, `reset_spooler`, `chkdsk_schedule`), SMART/BitLocker/VSS controls, Lab Policy persistence, and machine-level installers/drivers.
- In headless CLI mode (`--run <actionId>`), admin-required actions return exit code **`2`** when run unelevated.
- For the complete per-action privilege table, see [`PRIVILEGE_MATRIX.md`](PRIVILEGE_MATRIX.md).
