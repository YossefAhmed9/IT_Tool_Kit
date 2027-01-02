# Third-Party Dependencies & Licenses (M10)

IT Toolkit itself is licensed under the **MIT License** (`LICENSE`) and has **zero runtime npm dependencies**.

## Build / Development Dependencies
| Package | License | Purpose |
|---|---|---|
| `electron` (`^35.0.0`) | MIT | Desktop runtime & sandboxed Chromium/Node shell |
| `electron-builder` (`^26.0.12`) | MIT | Portable Windows executable packaging |

## Bundled Assets
| Asset | License | Location |
|---|---|---|
| Inter fonts (`Inter-Regular.ttf`, `Inter-SemiBold.ttf`) | SIL Open Font License 1.1 | `assets/fonts/` |
| JetBrains Mono fonts (`JetBrainsMono-Regular.ttf`, `JetBrainsMono-Bold.ttf`) | SIL Open Font License 1.1 | `assets/fonts/` |

## External Integrations (NOT Bundled)
The following utilities are referenced in `catalog/integrations.json` strictly as optional external integrations. They are **not redistributed** inside IT Toolkit due to license terms:
- Microsoft Sysinternals Suite (Process Explorer, Process Monitor, RAMMap, TCPView, Autoruns) — Microsoft Sysinternals EULA
- WinDbg — Microsoft Windows SDK / Store License
- Optional package managers (WinGet, Chocolatey, Scoop) and MeshCentral — governed by their respective upstream licenses
