# MeshCentral `meshctrl.js` 1.1.57 Compatibility Audit (Phase 0)

Verified offline on **2027-01-02** by executing the bundled `src/main/engine/fleet/vendor/meshctrl.js` (upstream tag `Ylianst/MeshCentral@1.1.57`, Apache-2.0) under Electron's Node runtime (`ELECTRON_RUN_AS_NODE=1`) against `help` and `help <command>`.

Raw structured output is stored in [`src/main/engine/fleet/compat_1_1_57.json`](../src/main/engine/fleet/compat_1_1_57.json).

---

## Security Patches Applied to Vendored `meshctrl.js`

Upstream MeshCentral 1.1.57 `meshctrl.js` has two gaps relative to IT Toolkit's security requirements:

1. **No `MESHCTRL_*` environment-variable support upstream (`ENV_REFS: []`).**
   - **Patch 1:** Immediately after `minimist` parses CLI arguments, read `MESHCTRL_LOGINUSER`, `MESHCTRL_LOGINPASS`, `MESHCTRL_TOKEN`, and `MESHCTRL_LOGINKEY` from `process.env` (when not passed as flags) and immediately `delete` all four variables from `process.env` so credentials never appear on argv or leak to child processes.
2. **TLS verification disabled upstream (`rejectUnauthorized: false` with a stub `onVerifyServer` returning `null`).**
   - **Patch 2:** When `MESHCTRL_CERT_FINGERPRINT` is provided (normalized uppercase hex SHA-256), read and immediately delete it from `process.env`, then enforce constant-time `crypto.timingSafeEqual` verification of the peer certificate's `fingerprint256` on:
     - Primary control WebSocket via custom `https.Agent` `createConnection` (aborts with `TLS_FINGERPRINT_MISMATCH` **before** sending HTTP Upgrade or `x-meshauth` headers).
     - `AgentDownload` HTTPS request via `_attachPinnedTlsGuard(req, null)`.
     - Tunnel WebSocket (`Shell`, `Upload`, `Download`) via `_attachPinnedTlsGuard`.

---

## Command Verification Matrix (51 checked: 50 supported, 1 unsupported)

- **Excluded intentionally from toolkit buttons** (per `IT Toolkit Fleet tab plan.md` Section 4): `Config` (edits server local `config.json`), `IndexAgentErrorLog` (internal server diagnostic).
- **Unsupported in 1.1.57:** `ServerVersion` — NOT in `possibleCommands`; `help ServerVersion` returns the generic help menu. **Use `ServerInfo --json` instead.**

### Verified Power, Message, Run, Files & Remote Commands

| Command | Supported | Verified Flags |
|---|---|---|
| `DevicePower` | Yes | `--id`, `--wake`, `--sleep`, `--reset`, `--off`, `--amton`, `--amtoff`, `--amtreset` |
| `DeviceMessage` | Yes | `--id`, `--msg`, `--title`, `--timeout` |
| `GroupMessage` | Yes | `--id`, `--msg`, `--title`, `--timeout` |
| `DeviceToast` | Yes | `--id`, `--msg`, `--title` |
| `GroupToast` | Yes | `--id`, `--msg`, `--title` |
| `DeviceOpenUrl` | Yes | `--id`, `--openurl` |
| `RunCommand` | Yes | `--id`, `--run`, `--powershell`, `--reply`, `--runasuser`, `--runasuseronly` |
| `Shell` | Yes | `--id` (interactive single-device tunnel) |
| `Upload` | Yes | `--id`, `--file`, `--target` |
| `Download` | Yes | `--id`, `--file`, `--target` |
| `WebRelay` | Yes | `--id`, `--type` (`http`,`https`), `--port` |
| `DeviceSharing` | Yes | `--id`, `--add`, `--remove`, `--start`, `--end`, `--duration`, `--daily`, `--weekly`, `--type`, `--consent`, `--port`, `--viewonly` |

### Verified Info & Reports Commands

| Command | Supported | Verified Flags |
|---|---|---|
| `ListDevices` | Yes | `--json`, `--id`, `--group`, `--count`, `--csv`, `--filter`, `--filterid`, `--details` |
| `ListDeviceGroups` | Yes | `--json`, `--csv` |
| `DeviceInfo` | Yes | `--id`, `--json` |
| `ListEvents` | Yes | `--userid`, `--id`, `--limit`, `--raw`, `--json` |
| `ShowEvents` | Yes | `--filter` (streaming feed) |
| `Report` | Yes | `--type` (`sessions`,`traffic`,`logins`,`db`), `--devicegroup`, `--groupby`, `--start`, `--end`, `--showtraffic`, `--json` |
| `ServerInfo` | Yes | `--json` |
| `ServerVersion` | **No** | Not in 1.1.57 `possibleCommands`; use `ServerInfo --json` |
| `UserInfo` | Yes | `--json` |
| `Help` | Yes | `[action]` |

### Verified Management & Admin Commands

All remaining 28 management and server administration commands passed `help <action>` verification in `compat_1_1_57.json`:
- **Device & Lab Management:** `EditDevice`, `MoveToDeviceGroup`, `RemoveDevice`, `AddLocalDevice`, `AddAmtDevice`, `AddDeviceGroup`, `EditDeviceGroup`, `RemoveDeviceGroup`, `AgentDownload` (`--id`, `--type`, `--installflags 0|1|2`), `GenerateInviteLink` (`--id`/`--group`, `--hours`, `--flags`), `SendInviteEmail` (`--id`/`--group`, `--email`, `--name`, `--message`).
- **Admin (hidden unless signed-in account has admin rights):** `ListUsers`, `ListUserSessions`, `AddUser`, `EditUser`, `RemoveUser`, `ListUserGroups`, `AddUserGroup`, `RemoveUserGroup`, `AddToUserGroup`, `RemoveFromUserGroup`, `RemoveAllUsersFromUserGroup`, `ListUsersOfDeviceGroup`, `AddUserToDeviceGroup`, `RemoveUserFromDeviceGroup`, `AddUserToDevice`, `RemoveUserFromDevice`, `LoginTokens` (`--add`, `--remove`, `--expire`, `--json`), `Broadcast`.

## Live Server Verification Pending

The following require credentials and network access to the campus **JARVIS (MeshCentral 1.1.57)** server and are **not yet verified live**:
- Capturing JARVIS's real SHA-256 TLS certificate fingerprint.
- End-to-end 2FA sign-in + ephemeral token creation (`LoginTokens --add fleet --expire 60 --json`) and revocation (`--remove`).
- Validating `ListDeviceGroups` / `ListDevices --details --json` JSON schema against real lab PCs.
- Executing Level B/C/D commands on a designated **test lab** endpoint first (keep Dry-Run enabled during initial connection).
