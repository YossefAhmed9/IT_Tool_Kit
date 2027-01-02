# WinPE Recovery Guide (M7 / M10)

## Prerequisites
- **Windows Assessment and Deployment Kit (ADK)** for Windows 10/11
- **Windows PE Add-on for the ADK** (`copype.cmd`, `MakeWinPEMedia.cmd`)
- Target removable **USB flash drive** (8 GB+ recommended; **never** an internal/system disk)

## UEFI & Secure Boot Compatibility
- Always build WinPE workspaces using official Microsoft-signed Windows ADK bootloaders so Secure Boot remains supported on modern UEFI workstations.
- Never disable Secure Boot permanently; document temporary BIOS overrides if legacy test hardware requires them.

## BitLocker Policy
IT Toolkit **never attempts to bypass BitLocker**. To inspect or recover files from a BitLocker-encrypted volume inside WinPE, the technician must supply the legitimate 48-digit recovery key or protector password.

## Safety Rules
- Target disks are blocked if `DiskNumber < 1`, `IsBoot`, `IsSystem`, or `BusType != USB`.
- Formatting or writing USB media requires exact matching confirmation of the device's `FriendlyName`.
- Preserve logs to an external writable drive when normal Windows cannot boot.
