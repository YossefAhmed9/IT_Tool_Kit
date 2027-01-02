# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `1.2.x` / `main` | Yes |
| `< 1.2` | No |

## Reporting a Vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**

To report a vulnerability privately:

1. Open a private advisory via GitHub Security Advisories:
   **https://github.com/YossefAhmed9/IT_Tool_Kit/security/advisories/new**
2. Include a clear description, affected script/file or screen, Windows version,
   reproduction steps, and potential impact.
3. Avoid including real passwords, domain secrets, or personal data in reports.

The maintainer (`@YossefAhmed9`) will acknowledge reports and coordinate a fix
and disclosure timeline as promptly as possible.

## Built-In Security Posture

Because IT Toolkit executes Windows system administration scripts, it enforces
multiple defense-in-depth controls:

- **Least privilege by default (`asInvoker`):** Launches as a standard user.
  Admin-required actions are badged and gated behind explicit UAC elevation.
- **Sandboxed Electron renderer & strict CSP:** `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, an explicit `Content-Security-Policy` meta tag (`connect-src 'none'`), and **27** scoped `contextBridge` namespaces (`window.ittoolkit`) in `src/main/preload.js`. All **156** `ipcMain.handle` registrations pass through `handleIpc` / `wrapIpcHandler` with sender verification and payload/allowlist validation (`src/main/ipc/validators.js`). No raw `fs`, `ipcRenderer`, or `child_process` primitives are exposed to the renderer.
- **Script & catalog integrity (`integrity.json`):** At startup, IT Toolkit verifies SHA-256 hashes of all **129 tracked files** under `scripts/` and `catalog/`. Any modified, missing, or untracked file triggers a red banner and blocks mutating `Apply` and `Undo` actions while leaving `Preview` and safe diagnostics available.
- **Protected-path guardrails (`Test-ProtectedPath`):** Shared helper in `scripts/common/common.ps1` combined with `catalog/cleanup_protected_paths.json` blocks deletions inside critical OS roots, user personal directories (`Documents`, `Desktop`, `Downloads`, `OneDrive`, etc.), path traversal sequences, and allowlisted paths.
- **In-memory credential handling & secret redaction:** Sensitive actions (`repair_domain_trust`, `enable_local_admin`) accept credentials solely via `stdin` (or optional automation env vars `ITTOOLKIT_DOMAIN_USER` / `ITTOOLKIT_DOMAIN_PASS` for headless domain runs). Passwords are never placed in CLI arguments, never saved to disk, never written to session logs or `logs/audit.jsonl`, and are cleared from the modal on close. Centralized redaction (`redactSensitiveText` / `redactObject` in `src/main/engine/security-utils.js`) scrubs passwords, tokens, PEM private keys, Wi-Fi `Key Content`, and BitLocker recovery keys across logs, audit journals, and reports.
- **Optional Fleet & JARVIS MeshCentral 1.1.57 controls:** Disabled/locked by default; standalone mode requires no server. M8 Fleet credentials use Windows DPAPI (`scripts/cred_store.ps1`). Vendored `src/main/engine/fleet/vendor/meshctrl.js` carries 2 documented security patches: `MESHCTRL_*` env vars are read and immediately deleted from `process.env` (CLI credential flags are blocked on `argv`), and TLS certificate pinning uses mandatory SHA-256 verification via `crypto.timingSafeEqual`. Sessions use ephemeral `LoginTokens` with inactivity auto-lock and revocation on lock/exit; `jarvis-webui` opens in a sandboxed, ephemeral, same-origin `BrowserWindow` with `X509Certificate` pinning; Level D actions require typed target-name confirmations; and actions are recorded in redacted `logs/fleet_meshctrl_audit.jsonl`.
- **Download integrity & installer trust classification:** Remote installer URLs require `https://` and verify SHA-256 hashes when provided. `classifyInstallerTrust` and `inspectAuthenticodeSignature` classify installers and external tools as `Verified`, `Signed`, `Unknown`, or `Invalid` via SHA-256 manifest checks and Authenticode inspection. Optional `catalog.json` GPU driver packages support SHA-256 verification.
- **Critical OS blocklists & hardware/BIOS guardrails:** `sys_process_control.ps1` blocks terminating or suspending core Windows processes (`System`, `lsass`, `csrss`, `winlogon`, `services`, `svchost`, `explorer`, PID 4). `sys_services.ps1` blocks stopping or disabling critical OS services (`RpcSs`). Guarded driver removal blocks boot/storage/network/critical drivers. WinPE recovery never bypasses BitLocker and requires exact USB `FriendlyName` confirmation (`BusType = USB`, non-system, non-boot). CPU/GPU BIOS operations (`pkg_bios_firmware.ps1`) block UNC paths, traversal segments, and dangerous script extensions, enforce an allowlist for GPU flashers (`nvflash`, `nvflash64`, `amdvbflash`, `atiflash`), run AC power/BitLocker preflight checks, and require `ConfirmDangerous` before Apply.
- **Domain lockout guard:** `repair_domain_trust.ps1` refuses to unjoin a PC to a Workgroup if no enabled local administrator account exists.
- **Restore points & audit trail:** Risky mutations attempt a System Restore Point first, reversible actions store snapshots in `config/state/undo_store.json`, and action executions are logged to the append-only redacted `logs/audit.jsonl` (and `logs/fleet_meshctrl_audit.jsonl` for JARVIS Fleet actions).

## Security Guidelines for Contributors

- Never disable `sandbox: true` or `contextIsolation`, never enable `nodeIntegration`, and preserve the strict CSP meta tag in `src/renderer/index.html`.
- Register all new IPC handlers via `handleIpc` / `wrapIpcHandler` with explicit validators in `src/main/ipc/validators.js`.
- Never weaken or bypass TLS certificate pinning (`MESHCTRL_CERT_FINGERPRINT` / `setCertificateVerifyProc`) or remove `MESHCTRL_*` env-var cleanup.
- Never pass passwords, tokens, or secrets via CLI flags or environment logs.
- Always call `Test-ProtectedPath` before deleting any file or directory.
- Always run `npm run integrity` (or `node tools/generate_integrity.js`) after intentional changes to `scripts/` or `catalog/`.
