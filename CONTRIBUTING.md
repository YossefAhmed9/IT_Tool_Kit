# Contributing to IT Toolkit

Thank you for your interest in contributing to **IT Toolkit**! This project is
built for real-world IT staff, campus lab technicians, and volunteers who want
a fast, zero-bloat, portable Windows toolkit. First-time contributors, bug
reporters, testers, and writers are all very welcome.

Before participating, please review our [Code of Conduct](CODE_OF_CONDUCT.md)
and [Security Policy](SECURITY.md).

## Ways Volunteers Can Help

You do not need to write complex C# or Electron internals to make a big impact:

- **Field test on Windows 10/11 labs & UEFI/Secure Boot WinPE:** Validate provisioning profiles, driver pack export/import, UEFI/Secure Boot WinPE USB creation, and dual-account standard-user vs admin flows on isolated hardware.
- **Verify JARVIS MeshCentral 1.1.57 live labs:** Help validate certificate fingerprint capture, 2FA + ephemeral token lifecycle, live JSON schemas, and Level B/C/D dry-run/test-lab executions (see [`docs/MESHCTRL_1_1_57_COMPAT.md`](docs/MESHCTRL_1_1_57_COMPAT.md)).
- **Expand verified catalogs & workflows:** Add real `winget` IDs, registry detection globs, and executable paths to `catalog/apps.json` and `catalog/presets.json`, new baselines in `catalog/baselines.json`, or deterministic workflows in `catalog/workflows.json`.
- **Add diagnostics, cleanups, or repairs:** Write new PowerShell 5.1 scripts following the unified `-Mode Preview|Apply|Undo` contract.
- **Improve UI polish & accessibility:** Enhance keyboard navigation, contrast in Dark Phosphor / Paper Light themes, and layout responsiveness across all 22 screens.
- **Documentation, screenshots & localization prep:** Improve guides, add screenshots/walkthroughs, help with reproducible code signing, or prepare Arabic/RTL and internationalization support.

Check open issues labeled `good first issue` or `help wanted` on
[GitHub Issues](https://github.com/YossefAhmed9/IT_Tool_Kit/issues).

---

## Prerequisites & Local Setup

- **OS:** Windows 10 or Windows 11 (x64)
- **Node.js:** 20+ (CI uses Node.js 22)
- **Shell:** Windows PowerShell 5.1 (`powershell.exe`)
- **Git:** With line endings managed automatically by `.gitattributes`

```powershell
git clone https://github.com/YossefAhmed9/IT_Tool_Kit.git
cd IT_Tool_Kit
npm install
npm start
```

> **Note (PowerShell execution policy):** If `npm` is blocked by Windows
> script execution policy (`npm.ps1 cannot be loaded`), run `npm.cmd` instead
> (for example, `npm.cmd test`, `npm.cmd run integrity`, `npm.cmd run build`).

### Useful Commands

| Command | Purpose |
| --- | --- |
| `npm start` | Launch IT Toolkit from source (Electron 35) |
| `npm run test:unit` | Run fast pure unit tests (`engine.test.js`, `health_score.test.js`) |
| `npm test` | Run all **21** Node.js unit & integration test suites (`--test-concurrency=2`) |
| `npm run integrity` | Regenerate `integrity.json` SHA-256 hashes for `scripts/` and `catalog/` |
| `npm run build` | Regenerate `integrity.json` and build portable `dist/ITToolkit.exe` |

---

## Architecture & Ground Rules

Please keep these core project principles intact:

1. **Minimal runtime npm dependencies:** `package.json` ships only **2 runtime `dependencies`** (`ws` and `minimist`, unpacked via `asarUnpack` solely for vendored MeshCentral `meshctrl.js` 1.1.57) plus `electron` and `electron-builder` as `devDependencies`. Use Node.js built-ins and Electron APIs — do not add new runtime npm dependencies without maintainer discussion/approval.
2. **Framework-free renderer:** `src/renderer/` uses plain HTML5, CSS3 custom properties, and vanilla ES2022+ JavaScript (with modular classic-IIFE screen plugins under `src/renderer/screens/`). Do not introduce React, Vue, Tailwind, or bundler build steps. Use existing CSS theme tokens (no hard-coded hex colors outside theme definitions) and avoid inline `on*=` event attributes (CSP-safe).
3. **Modular, manifest-driven architecture:** Domain engines live in `src/main/engine/` (plus `src/main/engine/fleet/` for JARVIS MeshCtrl 1.1.57), IPC validation lives in `src/main/ipc/validators.js`, and modular UI screens live in `src/renderer/screens/`. Register user-facing actions and metadata in `catalog/` (`actions.json`, `workflows.json`, `baselines.json`, `provisioning_profiles.json`, `health_score_v2.json`, `integrations.json`) instead of hard-coding UI cards.
4. **Windows PowerShell 5.1 compatibility:** All `.ps1` scripts must parse and run on inbox `powershell.exe` (5.1) — avoid PowerShell 7-only syntax (such as `??`, `?.`, ternary `?:`, or `ForEach-Object -Parallel`).
5. **Preserve LF line endings:** All **129 tracked files** under `scripts/` and `catalog/` use LF (`\n`) endings so SHA-256 hashes in `integrity.json` match across developer machines and CI. `.gitattributes` enforces this automatically — do not bypass it.

---

## PowerShell Script Contract

Every script under `scripts/` dot-sources `scripts/common/common.ps1` and emits
structured lines parsed by `ToolkitEngine`:

- **Encoding:** `[Console]::OutputEncoding = [Text.Encoding]::UTF8`
- **Unified lifecycle:** New action scripts accept
  `[ValidateSet('Preview', 'Apply', 'Undo')][string]$Mode = 'Preview'`.
  (Lab Policy scripts under `scripts/labcleanup/` use
  `Check | Apply | Persist | Remove`.)
- **Progress lines:** Emit with `Write-Progress2 -Percent <0-100> -Text <msg>`
  (`PROGRESS:<0-100>|<msg>`).
- **Single result line:** End with exactly one call to `Write-Result`
  (`RESULT:<json>`), keeping core fields (`id`, `status`, `summary`, `data`,
  `messages`) and additive lifecycle fields (`changed`, `bytesFreed`, `undo`,
  `risk`, `needsAdmin`).
  - Valid `status` values: `ok`, `warn`, `fail`, `error`, `unsupported`,
    `needs_admin`.
- **Safety helpers in `scripts/common/common.ps1`:**
  - `Write-Change` — record every mutation (`type`, `target`, `before`, `after`).
  - `Test-ProtectedPath` — **required** before deleting any file or directory.
  - `Get-FolderSizeSafe` — compute folder sizes without failing on locked files.
  - `Test-SafeHostName` — validate hostnames/DNS inputs before network calls.
  - `Test-IsAdmin` — check elevation cleanly.

---

## Step-by-Step Recipes

### 1. Add a New Action (Cleanup, Repair, Internals, or Storage)

1. Create a PowerShell 5.1 script under `scripts/` implementing
   `-Mode Preview|Apply|Undo`, `Write-Progress2`, `Write-Result`, and
   `Test-ProtectedPath` (if touching the filesystem).
2. Add an entry to `catalog/actions.json` with:
   - `id`, `name`, `description`, `category`, `script`
   - `risk` (`safe` | `caution` | `destructive`), `needsAdmin`
   - `supportsPreview`, `supportsUndo`, `params`, `estimatedSeconds`, `tags`
3. Add a test under `test/` (at minimum: AST parse check, manifest validation,
   and `Preview` contract check).
4. Regenerate `integrity.json`:
   ```powershell
   npm run integrity
   ```
5. Run tests and verify zero manifest errors and passing integrity checks.

### 2. Add a New Software Catalog App or Preset

1. Add the app to `catalog/apps.json` with a real, verified `winget` ID,
   `registryDisplayName` glob, and/or `exePaths` array (never invent IDs, URLs,
   or hashes).
2. Optionally add its ID to a preset in `catalog/presets.json`.
3. Run `npm run integrity` and `npm run test:unit`.

### 3. Add a New Diagnostic Check

1. Add a check inside an existing `scripts/diag_*.ps1` script or create a new
   `scripts/diag_<area>.ps1` script returning `data.tests` entries with `id`,
   `category`, `name`, `status`, `summary`, `data`, and `messages` (always an
   array).
2. If creating a new script, register it in `DIAG_SCRIPTS` in
   `src/main/engine.js` and add it to `catalog/actions.json`.
3. Run `npm run integrity` and `test/scripts.test.js` (plus your new test).

---

## Pull Request Checklist

Before opening a pull request, please verify:

- [ ] No new runtime npm dependencies or frontend frameworks added.
- [ ] All modified/added `.ps1` scripts pass PowerShell 5.1 AST parsing with 0 errors.
- [ ] Any script that deletes files or folders checks `Test-ProtectedPath`.
- [ ] LF line endings are preserved (check `git diff`).
- [ ] `npm run integrity` was run if anything in `scripts/` or `catalog/` changed.
- [ ] Relevant tests pass (`npm run test:unit` and any affected `test/*.test.js`).
- [ ] No local installers, logs, reports, configs, secrets, or personal files are staged.
- [ ] Docs (`README.md`, `FEATURES.md`, `ARCHITECTURE.md`, or `CHANGELOG.md`) are updated if behavior changed.
- [ ] Optionally add your name to [CONTRIBUTORS.md](CONTRIBUTORS.md) on your first PR!
