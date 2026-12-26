# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `1.2.x` | Yes       |
| `< 1.2` | No        |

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
- **Sandboxed Electron renderer:** `contextIsolation: true`,
  `nodeIntegration: false`, and an explicit `contextBridge` API
  (`window.ittoolkit`) in `src/main/preload.js`. No raw `fs`, `ipcRenderer`, or
  `child_process` primitives are exposed to the renderer.
- **Script & catalog integrity (`integrity.json`):** At startup, IT Toolkit
  verifies SHA-256 hashes of all **98 tracked files** under `scripts/` and
  `catalog/`. Any modified, missing, or untracked file triggers a red banner and
  blocks mutating `Apply` and `Undo` actions while leaving `Preview` and safe
  diagnostics available.
- **Protected-path guardrails (`Test-ProtectedPath`):** Shared helper in
  `scripts/common/common.ps1` combined with
  `catalog/cleanup_protected_paths.json` blocks deletions inside critical OS
  roots, user personal directories (`Documents`, `Desktop`, `Downloads`,
  `OneDrive`, etc.), path traversal sequences, and allowlisted paths.
- **In-memory credential handling:** Sensitive actions (`repair_domain_trust`,
  `enable_local_admin`) accept credentials solely via `stdin` (or optional
  automation env vars `ITTOOLKIT_DOMAIN_USER` / `ITTOOLKIT_DOMAIN_PASS` for
  headless domain runs). Passwords are never placed in CLI arguments, never
  saved to disk, never written to session logs or `logs/audit.jsonl`, and are
  cleared from the modal on close.
- **Download integrity:** Remote installer URLs require `https://` and verify
  SHA-256 hashes when provided. Optional `catalog.json` GPU driver packages
  support SHA-256 verification.
- **Critical OS blocklists:** `sys_process_control.ps1` blocks terminating or
  suspending core Windows processes (such as `System`, `lsass`, `csrss`,
  `winlogon`, `services`, `svchost`, `explorer`, and PID 4). `sys_services.ps1`
  blocks stopping or disabling critical OS services (such as `RpcSs`).
- **Domain lockout guard:** `repair_domain_trust.ps1` refuses to unjoin a PC to
  a Workgroup if no enabled local administrator account exists.
- **Restore points & audit trail:** Risky mutations attempt a System Restore
  Point first, reversible actions store snapshots in
  `config/state/undo_store.json`, and action executions are logged to the
  append-only `logs/audit.jsonl`.

## Security Guidelines for Contributors

- Never disable `contextIsolation` or enable `nodeIntegration`.
- Never pass passwords, tokens, or secrets via CLI flags or environment logs.
- Always call `Test-ProtectedPath` before deleting any file or directory.
- Always run `npm run integrity` (or `node tools/generate_integrity.js`) after
  intentional changes to `scripts/` or `catalog/`.
