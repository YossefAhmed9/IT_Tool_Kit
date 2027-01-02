# Windows Support Matrix (M10)

| Platform | Architecture | Status | Notes |
|---|---|---|---|
| Windows 11 22H2 / 23H2 / 24H2 | x64 (`amd64`) | Supported (Primary) | Target baseline for `ITToolkit.exe` and PowerShell 5.1 scripts |
| Windows 10 21H2 / 22H2 | x64 (`amd64`) | Supported | Tested via Windows CI (`windows-latest`) syntax/integration suites |
| Windows 10/11 | x86 (32-bit) | Unsupported | Portable Electron 35 build targets x64 |
| Windows 11 | ARM64 | Best-effort / Untested | PowerShell scripts run via emulation; no native ARM64 release binary |

## Release Verification Checklist
- [ ] Standard-user startup (`autoElevateOnStart: false`) — no unexpected UAC prompt.
- [ ] Administrator elevation via `[ ELEVATE ]` — relaunches with `--no-auto-elevate`.
- [ ] Offline & limited-network operation — local diagnostics, IP config, cached installs, and reporting function without internet.
- [ ] UEFI / Secure Boot compatibility — WinPE uses Microsoft-signed Windows ADK bootloaders.
- [ ] Interruption, timeout, cancellation, and reboot resumption — tested for installer queue, Network Toolbox, Provisioning Wizard, and Fleet jobs.
- [ ] PowerShell 5.1 AST parsing, `integrity.json`, unit tests, and Windows integration suites green in CI.
