# IT Toolkit: Fleet tab plan

For Yossef · build spec for Antigravity · 2 January 2027

## 1. Goal and ground rules

Add a **Fleet** screen that controls one PC, several PCs, one lab, several labs or all labs through the JARVIS MeshCentral server.

The action list comes from the current `meshctrl.js` source on GitHub and the MeshCentral device tabs documentation. JARVIS runs 1.1.57, so some commands or options may differ. Phase 0 checks this before any code is written. Features that exist only in the web UI, or only as plugins, may not all appear in those two sources.

- Electron, vanilla HTML/CSS/JS, Node engine. No new framework.
- Bundle `meshctrl.js` from the installed server, with `ws` and `minimist`.
- Run it with `execFile` and `ELECTRON_RUN_AS_NODE=1`. Never build a shell command string.
- Assume one lab = one MeshCentral device group.

## 2. Security requirements

- Sign in with a dedicated MeshCentral account, with 2FA. Never store a password, token or server login key on the USB.
- Pass credentials through `MESHCTRL_LOGINUSER`, `MESHCTRL_LOGINPASS` and `MESHCTRL_TOKEN` environment variables, not command-line arguments. Confirm 1.1.57 supports this.
- `meshctrl.js` turns off TLS certificate checking. Add a check in the toolkit that compares the server certificate fingerprint with a saved one before sign-in, and make the bundled `meshctrl` enforce the same fingerprint.
- A 2FA code expires quickly, so it cannot be reused for many calls. After sign-in, create a short-lived login token (`LoginTokens --add fleet --expire 60`), keep it in memory, and remove it on lock or exit. Test this in Phase 0.
- Lock after 10 minutes of inactivity.
- Log every action: time, account, command, targets, result. Never log secrets.

## 3. Screen layout

| Area | Contents |
| --- | --- |
| Left | Tree of labs and PCs with checkboxes, online dot, search box, filters |
| Middle | Action buttons in tabs: Power, Message, Run, Files, Remote, Info, Manage, Admin |
| Right | Selected count, confirmation, progress and per-PC results, Retry failed |

Safety levels used below:

- **A**: read only, runs immediately.
- **B**: visible to the user of the PC, shows the target count.
- **C**: disruptive, needs a confirmation dialog.
- **D**: destructive or administrative, needs typing the target name.

## 4. Every MeshCtrl command

### Power, messages and remote work

| Button | Command | Targets | Level |
| --- | --- | --- | --- |
| Wake | `DevicePower --wake` | Many | B |
| Sleep | `DevicePower --sleep` | Many | C |
| Restart | `DevicePower --reset` | Many | C |
| Shut down | `DevicePower --off` | Many | C |
| Intel AMT on, off, reset | `DevicePower --amton / --amtoff / --amtreset` | AMT PCs | C |
| Message box | `DeviceMessage`, `GroupMessage` | PC, lab | B |
| Notification | `DeviceToast`, `GroupToast` | PC, lab | B |
| Open link | `DeviceOpenUrl` | Loop per PC | B |
| Run command or program | `RunCommand` (`--powershell`, `--runasuser`, `--runasuseronly`, `--reply`) | Loop per PC | C |
| Interactive shell | `Shell` | One PC | C |
| Send file | `Upload` | Loop per PC | C |
| Get file | `Download` | Loop per PC | B |
| Web relay to a PC’s HTTP or HTTPS service | `WebRelay` | One PC | B |
| Share links: list, add, remove | `DeviceSharing` | One PC | D |

### Information and reports

All are level A.

| Button | Command |
| --- | --- |
| List PCs, with filters and full details | `ListDevices` |
| List labs | `ListDeviceGroups` |
| PC details | `DeviceInfo` |
| Event history | `ListEvents` |
| Live events feed | `ShowEvents` |
| CSV reports: sessions, traffic, logins, database | `Report` |
| Server information and version | `ServerInfo`, `ServerVersion` |
| My account | `UserInfo` |
| Command help | `Help` |

### Device and lab management

| Button | Command | Level |
| --- | --- | --- |
| Rename, describe, tag, set icon or consent | `EditDevice` | C |
| Move PC to another lab | `MoveToDeviceGroup` | D |
| Delete PC | `RemoveDevice` | D |
| Add agentless device | `AddLocalDevice` | D |
| Add Intel AMT device | `AddAmtDevice` | D |
| Create, edit, delete lab | `AddDeviceGroup`, `EditDeviceGroup`, `RemoveDeviceGroup` | D |
| Download agent installer | `AgentDownload` | B |
| Create agent invite link | `GenerateInviteLink` | D |
| Email agent invite | `SendInviteEmail` | D |

### Server administration (Admin tab)

Show this tab only if the signed-in account has the rights. All changes are level D.

| Area | Commands |
| --- | --- |
| Accounts | `ListUsers`, `ListUserSessions`, `AddUser`, `EditUser`, `RemoveUser` |
| User groups | `ListUserGroups`, `AddUserGroup`, `RemoveUserGroup`, `AddToUserGroup`, `RemoveFromUserGroup`, `RemoveAllUsersFromUserGroup` |
| Lab permissions | `ListUsersOfDeviceGroup`, `AddUserToDeviceGroup`, `RemoveUserFromDeviceGroup` |
| PC permissions | `AddUserToDevice`, `RemoveUserFromDevice` |
| Sign-in tokens | `LoginTokens` |
| Message to signed-in MeshCentral users, not lab PCs | `Broadcast` |

### Not buttons in the toolkit

- `Config` edits the server’s `config.json` as a local file. Run it only on the server.
- `IndexAgentErrorLog` is a hidden internal diagnostic. Leave it out.

## 5. Web UI features

Open these in a separate Electron window showing the JARVIS web page for the chosen PC. Do not rebuild them. Use a sandboxed window with Node integration off, and let the user sign in on that page.

| Area | What you get |
| --- | --- |
| Desktop | View and control, ask for consent, privacy bar, special keys, quality, scaling and frame rate, clipboard send and receive, screenshot, session recording, guest sharing, lock PC, notification, open link, chat, full screen |
| Remote access | RDP, Web-RDP, Web-VNC, Web-SSH, XTerm, SSH, SCP, HTTP, HTTPS, MQTT login |
| Terminal | Admin or user Command Prompt and PowerShell, SSH on Linux |
| Files | Browse, upload, download and manage files |
| Details | OS, network, BIOS, motherboard, memory, storage, CPU and RAM use |
| Other tabs | Notes, event log, 7-day power history, Intel AMT, software and registry where the version has them |
| Agent console | Agent diagnostic commands; type `help` to list them |
| Maintenance | Uninstall agent, level D |
| Server pages | Backup, restore, update, server files and server console, level D |

## 6. Quick actions

These are ready-made `RunCommand` buttons, not separate MeshCentral features. Each is a reviewed script stored in `scripts/fleet/`.

- Start a chosen program, as the logged-in user.
- Close a chosen program (C).
- Sign out the current user (C).
- Lock the screen.
- Apply the existing Lab Cleanup tasks (C).
- Install an app from the toolkit catalog silently (C).
- Check disk space, uptime and logged-in user (A).

## 7. Engine design

```text
engine/fleet/
  auth.js       sign in, token, lock
  meshctrl.js   one wrapper around execFile
  inventory.js  labs, PCs, online state
  actions.js    registry: id, tab, command, args, level, targets
  queue.js      10 at a time, timeout, cancel, retry
  audit.js      log file
```

- The action registry creates the buttons and input forms, so adding an action means adding one entry.
- The renderer sends only an action ID, device IDs and form values. The engine validates all three.
- Result states: Sent, Succeeded, Failed, Offline, Timed out. Use **Sent** when MeshCentral gives no proof the action finished.
- Never retry power or run actions automatically.

## 8. Build phases

| Phase | Work | Done when |
| --- | --- | --- |
| 0. Verify | Run `meshctrl help` for each command on 1.1.57. Test sign-in, 2FA, token and certificate check. Save real JSON output. | A written list of supported commands and options |
| 1. Connect | Sign-in, lock, lab tree, online state, filters | Tree matches the web UI |
| 2. Core | Queue, results, audit, messages, links, power | Passes on 1 PC, then 1 lab |
| 3. Run and files | Run, shell, upload, download, quick actions | Output and errors shown per PC |
| 4. Web window | Desktop, terminal, files and other web UI features | Opens the correct PC |
| 5. Manage and info | Reports, device and lab management | Tested on a test lab only |
| 6. Admin | Accounts, permissions, tokens, sharing | Hidden from a limited account |

## 9. Instructions for Antigravity

1. Build one phase at a time and stop after each for review.
2. Do not guess command options. Use the Phase 0 help output.
3. Do not change existing screens except to add Fleet to the navigation.
4. Add a dry-run mode that shows targets and arguments without sending anything, and keep it on during development.
5. Never test level C or D actions outside the test lab.
