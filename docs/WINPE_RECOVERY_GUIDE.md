# WinPE Recovery Environment Guide

This guide covers preparing, verifying, building, and operating the IT Toolkit bootable Windows Preinstallation Environment (WinPE) recovery media.

## 1. Prerequisites

Workspace staging (`StageWorkspace`) and manifest verification work **without** the Windows ADK. Building bootable `.iso` or USB media requires:

- **Windows Assessment and Deployment Kit (ADK)** — install **Deployment Tools**.
- **Windows PE Add-on for the Windows ADK** — installed matching the ADK version.
- Official download and installation guidance:  
  <https://learn.microsoft.com/en-us/windows-hardware/get-started/adk-install>
- Default expected installation root:  
  `C:\Program Files (x86)\Windows Kits\10\Assessment and Deployment Kit`
- Administrator privileges for `BuildIso` (`Apply`) and `CreateUsb` (`Apply`).

Check readiness from Windows PowerShell 5.1:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\winpe_builder.ps1 -Operation Detect
```

This reports ADK/WinPE Add-on paths (`copype.cmd`, `MakeWinPEMedia.cmd`, `dism.exe`) and enumerates **removable USB disks only** (`BusType = USB`, non-system, non-boot).

## 2. Staging the Offline Toolkit Workspace

Stage offline-capable scripts, `catalog/actions.json`, `startnet.cmd`, and SHA-256 manifest hashes into a dedicated folder:

```powershell
# Preview (no files written)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\winpe_builder.ps1 -Mode Preview -Operation StageWorkspace -WorkspaceDir D:\WinPE_Stage

# Apply (copies toolkit files, writes ITToolkit\startnet.cmd and winpe_manifest.json)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\winpe_builder.ps1 -Mode Apply -Operation StageWorkspace -WorkspaceDir D:\WinPE_Stage
```

Optional: pass `-DriversDir D:\DriverPacks\WinPE` to record a storage/network driver directory and count `.inf` files.

### Verifying `winpe_manifest.json` Integrity

`winpe_manifest.json` (`schemaVersion: 1`) records `buildVersion`, `architecture`, `stagedAt`, `driverPackDir`, and `files[] { rel, sha256, bytes }`. Verify integrity in Node before imaging or handing media to field technicians:

```js
const { verifyWinPeManifest } = require('./src/main/engine/winpe-engine');
const check = verifyWinPeManifest('D:\\WinPE_Stage');
console.log(check.ok, check.checkedCount, check.missing, check.mismatches);
```

Verification enforces strict path containment inside `workspaceDir` (rejecting traversal and escaping symlinks) and checks every file's SHA-256 hash.

## 3. Building an ISO and Creating a Bootable USB Safely

### Build Bootable ISO

Use a fresh directory (not containing existing `media\`) for `copype.cmd` initialization, and avoid quotes or shell metacharacters (`& | < > ^ % ! ;`) in paths:

```powershell
# Preview exact commands
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\winpe_builder.ps1 -Mode Preview -Operation BuildIso -WorkspaceDir D:\WinPE_amd64 -IsoPath D:\ISOs\ITToolkit_WinPE.iso

# Apply (requires Administrator + ADK + WinPE Add-on)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\winpe_builder.ps1 -Mode Apply -Operation BuildIso -WorkspaceDir D:\WinPE_amd64 -IsoPath D:\ISOs\ITToolkit_WinPE.iso
```

### Create Bootable USB (Hard Safety Gates)

`CreateUsb` enforces strict checks in **both Preview and Apply** modes (and in `WinPeEngine.createUsb` before invoking PowerShell):

1. `DiskNumber` must be a non-negative integer and must exist.
2. Target disk `BusType` must equal `USB`.
3. Target disk must have `IsSystem = $false` and `IsBoot = $false`.
4. `ConfirmDeviceName` must match the target USB disk's exact `FriendlyName` (trimmed, case-sensitive).
5. In `Apply` mode, the verified USB disk must have exactly one assigned drive letter distinct from `SystemDrive`.

```powershell
# Preview first — verify diskNumber, friendlyName, sizeGb, and driveLetters
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\winpe_builder.ps1 -Mode Preview -Operation CreateUsb -WorkspaceDir D:\WinPE_amd64 -DiskNumber 2 -ConfirmDeviceName "SanDisk Ultra USB"

# Apply (ERASES ALL DATA on the confirmed USB disk)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\winpe_builder.ps1 -Mode Apply -Operation CreateUsb -WorkspaceDir D:\WinPE_amd64 -DiskNumber 2 -ConfirmDeviceName "SanDisk Ultra USB"
```

After creating the bootable USB, copy the staged `ITToolkit\` folder and `winpe_manifest.json` onto the USB (or inject them into the mounted `boot.wim` before building the final ISO).

## 4. UEFI & Secure Boot Compatibility

- **Windows UEFI CA 2011 vs. 2023**: Older systems and WinPE builds rely on Microsoft Windows Production PCA 2011 bootloaders (`bootx64.efi`). Newer systems with the 2023 DB/DBX revocations require WinPE media built from an updated Windows ADK/WinPE Add-on signed with **Windows UEFI CA 2023** (or updated boot media matching the device's UEFI Secure Boot certificate store).
- Keep the Windows ADK and WinPE Add-on updated with current servicing releases before deploying to new hardware.
- Only include WHQL/properly signed `.inf` storage and NIC drivers when injecting drivers into `boot.wim`; unsigned drivers will fail to load under Secure Boot and driver signature enforcement.
- Do **not** disable Secure Boot permanently on production endpoints. If temporary troubleshooting changes are required by policy, document and restore Secure Boot afterward.

## 5. BitLocker Policy

**IT Toolkit NEVER bypasses, cracks, extracts, or logs BitLocker recovery keys.**

- `winpe_offline_tools.ps1` inspects lock state read-only (`Get-BitLockerVolume` with `manage-bde -status` fallback).
- Operations targeting a **BitLocker-locked** volume (`OfflineDriverExport`, `CrashDumpCheck`, `SafeDataCopy`) fail closed with `blocked = true` and `bitLockerLocked = true`.
- Authorized technicians must unlock the volume manually in WinPE using valid recovery credentials before accessing protected data:

```cmd
manage-bde -status C:
manage-bde -unlock C: -RecoveryPassword <48-digit-recovery-key>
```

Never record the 48-digit recovery password in logs, tickets, screenshots, or reports.

## 6. External Log & Report Preservation

In WinPE, `X:\` is a volatile RAM disk — all files written there are lost on reboot. Always save diagnostic output and `SafeDataCopy` logs to a **writable external USB volume** (distinct from the source disk):

- `SafeDataCopy` writes `<DestPath>\safe_copy.log` with UTC timestamp, source/destination, copied/skipped counts, and redacted error messages.
- Direct any JSON/HTML reports or exported driver packs (`OfflineDriverExport`) to an external recovery drive (for example `E:\RecoveryLogs\<TicketID>`).

## 7. Manual UEFI Hardware Boot & Offline Diagnostics Checklist

- [ ] Build/stage workspace and confirm `verifyWinPeManifest()` returns `ok: true`, `missing: []`, `mismatches: []`.
- [ ] Confirm boot media was generated from an ADK/WinPE Add-on version compatible with the target fleet's Secure Boot CA (2011 / 2023).
- [ ] Verify target USB drive `FriendlyName`, capacity, and `BusType = USB` before running `CreateUsb`.
- [ ] Boot a test UEFI machine from the USB/ISO via the one-time boot menu (F12 / F9 / F11) with Secure Boot **enabled**.
- [ ] Confirm `wpeinit` finishes cleanly and network/storage adapters enumerate (inject missing WinPE NIC/NVMe drivers if needed).
- [ ] Run `InspectDisksAndImages` to verify offline OS detection (`ntoskrnl.exe`) and accurate BitLocker lock reporting.
- [ ] On an encrypted test volume, confirm `SafeDataCopy` is **blocked** while locked, and succeeds only after authorized manual unlock with a valid recovery key.
- [ ] Run `CrashDumpCheck` and read-only `BootRepairDiag` (`bcdedit /enum`) and confirm no unauthorized disk changes occur.
- [ ] Verify `safe_copy.log` and any exported driver packages persist on the external writable USB after reboot.
- [ ] Confirm BitLocker remains properly protected and Secure Boot remains enabled when handing the machine back.
