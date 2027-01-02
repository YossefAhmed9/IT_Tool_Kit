# Third-Party Licenses & Redistribution Status

Overview of the license for **IT Toolkit**, its runtime and build-time dependencies, vendored components, bundled fonts, and optional/external tools referenced by the toolkit.

> **Minimal runtime npm dependencies:** [`package.json`](../package.json) declares only two runtime `dependencies` (`minimist` and `ws`, unpacked via `asarUnpack` to support the vendored MeshCentral `meshctrl.js` 1.1.57 CLI) and two `devDependencies` (`electron` and `electron-builder`).

---

## 1. IT Toolkit License

- **Product:** IT Toolkit (`it-toolkit`)
- **License:** MIT License — see [`LICENSE`](../LICENSE)
- **Copyright:** Copyright (c) 2026 Yossef Ahmed Abd El Raheem

---

## 2. Runtime Dependencies (`dependencies`) & Vendored Code

| Component / Package | Version (`package.json`) | License | Bundling / Notes |
| --- | --- | --- | --- |
| `ws` | `^8.23.4` (`8.23.4` installed) | MIT | Runtime WebSocket client used by vendored `meshctrl.js` (`asarUnpack: node_modules/ws/**`). Copyright Einar Otto Stangvik. |
| `minimist` | `^1.2.8` (`1.2.8` installed) | MIT | Runtime CLI flag parser used by vendored `meshctrl.js` (`asarUnpack: node_modules/minimist/**`). Copyright James Halliday. |
| Vendored `meshctrl.js` (`src/main/engine/fleet/vendor/meshctrl.js`) | Upstream MeshCentral `1.1.57` | Apache-2.0 | Copyright Intel Corporation 2018-2022; author Ylian Saint-Hilaire (`Ylianst/MeshCentral@1.1.57`). Unpacked via `asarUnpack`. **Modified by IT Toolkit with 2 documented security patches:** (1) read credentials from `MESHCTRL_LOGINUSER`, `MESHCTRL_LOGINPASS`, `MESHCTRL_TOKEN`, and `MESHCTRL_LOGINKEY` env vars and immediately `delete` them from `process.env`; (2) enforce mandatory SHA-256 TLS certificate fingerprint pinning via `crypto.timingSafeEqual` when `MESHCTRL_CERT_FINGERPRINT` is set (also immediately deleted from `process.env`). See [`MESHCTRL_1_1_57_COMPAT.md`](MESHCTRL_1_1_57_COMPAT.md). |

---

## 3. Build-Time Dependencies (`devDependencies`)

| Package | Version Range (`package.json`) | License | Bundling / Notes |
| --- | --- | --- | --- |
| `electron` | `^35.0.0` | MIT (with Chromium & Node.js third-party notices) | Packaged runtime inside `dist/ITToolkit.exe`; upstream notices ship in `dist/win-unpacked/LICENSE.electron.txt` and `LICENSES.chromium.html`. |
| `electron-builder` | `^26.0.12` | MIT | Build-time only; used to produce the Windows portable executable. Not executed at runtime. |

Run `npm.cmd ls --all` locally for the transitive lockfile tree recorded in `package-lock.json`.

---

## 4. Bundled Fonts (`assets/fonts/`)

| Font Family | Files | License | Notes |
| --- | --- | --- | --- |
| **Inter** | `assets/fonts/Inter-Regular.ttf`, `assets/fonts/Inter-SemiBold.ttf` | SIL Open Font License 1.1 (OFL-1.1) | Bundled locally for air-gap safe UI rendering (zero CDN requests). |
| **JetBrains Mono** | `assets/fonts/JetBrainsMono-Regular.ttf`, `assets/fonts/JetBrainsMono-Bold.ttf` | SIL Open Font License 1.1 (OFL-1.1) | Bundled locally for retro terminal monospace typography. |

---

## 5. External & Optional Tools (Not Bundled)

IT Toolkit does **not** bundle or redistribute the external tools and services below. Administrators install or connect them separately under each vendor's own license terms.

| Tool / Platform | Typical License | Bundled? | Redistribution / Usage Notes |
| --- | --- | --- | --- |
| **Microsoft WinGet** (`winget.exe`) | MIT (CLI) / Microsoft App Installer terms | No | Pre-installed on modern Windows 10/11 via Microsoft Store / App Installer; package contents remain under upstream vendor licenses. |
| **Chocolatey** (`choco.exe`) | Apache-2.0 (CLI OSS) / Commercial editions vary | No | Optional third-party package source (`enabledOptionalSources`); community install scripts execute from external repositories and are opt-in only. |
| **Scoop** (`scoop.ps1`) | Unlicense (CLI) / Upstream app licenses vary | No | Optional third-party package source (`enabledOptionalSources`); user-scoped CLI maintained externally. |
| **Microsoft Sysinternals** | Microsoft Sysinternals Software License Terms (EULA) | No | Proprietary freeware; **do not redistribute** inside the toolkit repo or release builds without Microsoft permission. Users download directly from Microsoft Learn. |
| **MeshCentral** (Server & Agent) | Apache-2.0 | No (CLI client `meshctrl.js` vendored separately; see Section 2) | Optional self-hosted remote management server & agent for Fleet mode. Deployed and maintained separately on authorized infrastructure. |
| **Windows ADK / WinPE** | Microsoft Windows ADK EULA | No | Separately downloaded from Microsoft for building optional offline WinPE rescue media. Check Microsoft redistribution terms before sharing custom images. |
| **OSDCloud** | MIT | No | Optional PowerShell-based bare-metal/WinPE deployment integration maintained externally. |
| **Windows Autopilot** | Microsoft Commercial Service Terms | No | Cloud provisioning service requiring appropriate Microsoft Intune / Entra ID licensing; standalone IT Toolkit operates independently. |

---

## 6. User-Supplied Sidecar Folders

Gitignored sidecar directories supplied by IT staff (`installers/`, `portable/`, `drivers/`, `assets/campus/`) are **not** part of the MIT-licensed repository or release binaries. Operators are responsible for ensuring they hold valid licenses and redistribution rights for any vendor `.exe`, `.msi`, `.zip`, `.iso`, `.inf`, or `.cab` files placed on deployment media.

---

## 7. Notice Requirements

When redistributing **IT Toolkit** binaries or source:

1. Retain [`LICENSE`](../LICENSE) (MIT notice).
2. Retain Apache-2.0 attribution and modification notices for vendored `src/main/engine/fleet/vendor/meshctrl.js` (Intel Corporation / Ylian Saint-Hilaire, upstream MeshCentral 1.1.57 + IT Toolkit's 2 documented security patches) and MIT notices for `ws` and `minimist`.
3. Retain the packaged Chromium/Electron notices (`LICENSE.electron.txt`, `LICENSES.chromium.html`) generated by `electron-builder`.
4. Retain OFL-1.1 attribution when redistributing `assets/fonts/` (`Inter`, `JetBrains Mono`).
5. Do not bundle non-redistributable third-party installers or Sysinternals binaries unless explicitly licensed to do so.
