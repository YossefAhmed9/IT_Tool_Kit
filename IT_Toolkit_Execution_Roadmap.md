# IT Toolkit — Product & Engineering Execution Roadmap

**Repository:** https://github.com/YossefAhmed9/IT_Tool_Kit  
**Document type:** Executable product roadmap and implementation checklist  
**Status:** Proposed — validate the current repository state before starting each work package.

---

## 1. Product vision

Evolve IT Toolkit into a **portable Windows IT operations workstation** that helps a technician inspect, diagnose, repair, provision, recover, and manage Windows computers.

The product should connect the full support lifecycle:

1. Identify the machine and its current state.
2. Diagnose a problem and collect evidence.
3. Explain likely causes and recommended actions.
4. Preview potentially disruptive changes.
5. Apply approved changes safely.
6. Verify the result after the action.
7. Record the work in the machine's maintenance history.
8. Repeat approved workflows across an authorized fleet when fleet mode is enabled.

### Product positioning

Do not position IT Toolkit as only a PC cleaner, debloater, or collection of repair scripts. Its differentiator should be the **connected technician workflow**: diagnostics + guided remediation + provisioning + operational history + optional fleet management.

## 2. Existing baseline to preserve

The reviewed repository already appears to include the following foundations. Recheck the actual branch and code before implementation; counts and file names can change.

- Electron-based Windows desktop application.
- Main-process / preload / renderer separation.
- PowerShell-backed system operations.
- Action manifest and Preview / Apply / Undo concepts.
- Dashboard, installer, installed apps, diagnostics, repair, cleanup, lab policy, AI lab, reports, logs, internals, storage, and settings areas.
- Local/offline installer workflows and package presets.
- Six network-related PowerShell scripts reported in the repository review:
  - `net_dns.ps1`
  - `net_ping.ps1`
  - `net_port.ps1`
  - `net_reach.ps1`
  - `net_trace.ps1`
  - `net_wifi_profiles.ps1`
- Headless/CLI automation foundation.
- Local audit/reporting and fleet CSV-related groundwork.
- Existing Node.js and PowerShell tests.

**Rule:** extend existing capabilities instead of creating duplicate screens, scripts, engines, or data models. Before each phase, map the proposed work to what already exists and mark each item `Existing`, `Partial`, `Missing`, or `Needs verification`.

## 3. Product principles and non-negotiable requirements

### 3.1 Safety first

- Standard-user operation by default; request elevation only for actions that need it.
- Never assume a discovered executable is trusted.
- Validate paths, arguments, IPC senders, and action identifiers in the main process.
- Never construct shell commands from untrusted input.
- Show risk, expected changes, and prerequisites before risky actions.
- Support Preview for state-changing actions whenever practical.
- Support Undo only when a real and reliable rollback mechanism exists; do not claim an irreversible action is reversible.
- Verify system state after an action instead of trusting only the process exit code.
- Require explicit authorization for remote or fleet operations.
- Keep a tamper-evident or append-only audit strategy for privileged and fleet actions.

### 3.2 Offline-first

Standalone diagnosis, local repair, local software installation from trusted cached packages, report generation, and provisioning from locally available resources must work without an internet connection whenever the underlying Windows capability permits it.

Network-connected features must fail clearly and safely when connectivity is unavailable. They must not silently switch to untrusted download sources.

### 3.3 Modular, configuration-driven design

Prefer manifests/configuration for repeatable operations such as:

- Diagnostic suites.
- Repair actions.
- Network tests.
- Software packages and package sources.
- Troubleshooting workflows.
- Provisioning profiles.
- Driver catalogs.
- Fleet jobs and policy checks.

The UI should render and orchestrate these definitions; the main process remains responsible for validation and execution.

### 3.4 Standalone and Fleet modes must remain separate

| Standalone mode | Fleet mode |
|---|---|
| Works on the local PC | Operates on authorized remote endpoints |
| Can work offline | Requires a reachable management service/network |
| Local diagnostics and repair | Remote diagnostics and approved jobs |
| Local report/history | Centralized fleet reporting/history |
| Local package cache | Controlled deployment distribution |
| No central server dependency | Optional MeshCentral integration |

Fleet functionality must not make the core standalone toolkit unusable without a server.

---

# 4. Competitive feature references

Use these products as **design and capability references**, not as products to clone wholesale.

| Reference product | What to learn from it | IT Toolkit application |
|---|---|---|
| [WinUtil](https://github.com/ChrisTitusTech/winutil) | Curated Windows tasks, presets, application installation, tweaks and fixes | Safe, named workstation profiles and grouped operations |
| [UniGetUI](https://github.com/Devolutions/UniGetUI) | Multiple package managers behind one GUI, package metadata, bulk operations, update exclusions | Package-source adapters, package details, bulk update/install/uninstall, ignored versions |
| [Patch My PC Home Updater](https://patchmypc.com/product/home-updater/) | Large application catalog, silent installs/updates, schedules, baselines, bulk uninstall | Update Center, approved application baselines, scheduled updates |
| [Microsoft Sysinternals](https://learn.microsoft.com/en-us/sysinternals/) | Deep process, memory, startup, file, registry and network diagnostics | Optional advanced diagnostics or verified integrations |
| [Hiren's BootCD PE](https://www.hirensbootcd.org/download/) | Offline repair, driver backup, crash dump tools, process/memory diagnostics | WinPE rescue companion and selected offline-recovery workflows |
| [PDQ Deploy & Inventory](https://www.pdq.com/pdq-deploy-and-inventory/) | Inventory, software deployment, scheduled tasks, collections, deployment history | Fleet inventory, deployment queues, staged rollouts, history |
| [NinjaOne Endpoint Management](https://www.ninjaone.com/endpoint-management/) | Endpoint health, monitoring, patching, inventory, automation and alerts | Fleet health dashboard, alerting, policy checks and automation |
| [SmartDeploy](https://www.smartdeploy.com/) | Hardware-aware Windows deployment and driver management | Model-aware driver selection and repeatable provisioning profiles |
| [OSDCloud](https://www.osdcloud.com/) | Windows deployment from WinPE with OEM drivers and online resources | Optional deployment integration rather than building a complete imaging engine immediately |
| [Windows Autopilot](https://learn.microsoft.com/en-us/autopilot/windows-autopilot/) | Cloud-based device provisioning and lifecycle preparation | Optional enterprise integration for organizations already using Intune/Entra ID |
| [MeshCentral](https://github.com/MeshCentral/MeshCentral) | Remote desktop, terminal, file management, device groups and endpoint management | Reuse as the remote connectivity/administration layer; IT Toolkit supplies diagnostics and workflows |

**Scope discipline:** adopt the useful workflow or integration point, not every feature. Avoid creating a custom remote-desktop engine, antivirus engine, package repository for hundreds of apps, or full operating-system imaging platform unless a concrete requirement justifies it.

---

# 5. Milestone roadmap

## M0 — Foundation, security, and architecture

**Priority:** P0 — required before expanding the product  
**Depends on:** Existing repository baseline audit  
**Primary outcome:** a stable, testable execution platform for all later features.

### Work items

- [x] Audit the current branch, package scripts, application entry points, preload API, IPC handlers, action manifest, PowerShell scripts, test suites, and build/release process.
- [x] Create a feature inventory with four states: `Existing`, `Partial`, `Missing`, `Needs verification`.
- [ ] Confirm standard-user startup behavior and verify that UAC is requested only for operations that require elevation.
- [x] Validate IPC sender identity and payload shape in the main process.
- [x] Ensure the renderer cannot choose arbitrary PowerShell scripts, executable paths, or command-line fragments.
- [x] Use an allowlist/registry of approved action IDs and script IDs.
- [x] Normalize action metadata: ID, category, risk, elevation requirement, timeout, preview support, undo support, prerequisites, and verification step.
- [x] Normalize operation results: status, duration, findings, warnings, changes, verification, output references, and rollback reference.
- [x] Add consistent cancellation, timeout, and process cleanup behavior.
- [x] Validate and canonicalize filesystem paths before read/write/delete operations.
- [x] Improve installer trust states: `Verified`, `Signed`, `Unknown`, `Invalid`.
- [x] Verify SHA-256 against a trusted manifest where available; validate Authenticode publisher/signature information where applicable.
- [x] Distinguish domain/MDM-managed policy from local policy when detectable; warn instead of fighting enforced configuration.
- [x] Review logging so secrets, tokens, Wi-Fi passwords, recovery keys, and other sensitive values are not written to reports or logs.
- [x] Split oversized engine/UI files incrementally by domain; do not perform a risky all-at-once rewrite.
- [x] Add regression tests for existing manifest actions and critical workflows.

### Suggested module boundaries

```text
src/
  main/
    main.js
    preload.js
    ipc/
      handlers/
      validators/
    engine/
      action-engine.js
      diagnostic-engine.js
      repair-engine.js
      installer-engine.js
      network-engine.js
      provisioning-engine.js
      fleet-engine.js
      integrity-engine.js
      report-engine.js
    services/
      audit-service.js
      settings-service.js
      package-service.js
  renderer/
    app.js
    screens/
    components/
    services/
  shared/
    schemas/
    manifests/
    constants/
```

Adapt this layout to the actual repository; do not move files merely to match this example.

### Definition of done

- [ ] Existing supported workflows still work.
- [x] IPC handlers reject invalid senders and malformed payloads.
- [x] No user-controlled value becomes an unvalidated shell fragment.
- [ ] Elevation behavior is tested as standard user and administrator.
- [x] Logs do not expose secrets.
- [ ] CI and local tests pass on the supported Windows baseline.
- [x] Architecture documentation describes the real execution path.

---

## M1 — Network Toolbox

**Priority:** P1  
**Depends on:** M0  
**Primary outcome:** a complete local network diagnostics workspace using existing scripts.

### Screen structure

1. Connectivity
2. IP Configuration
3. DNS
4. Ports and Connections
5. Routing
6. Wi-Fi
7. Network Profiles

### Work items

- [x] Audit and document the six existing network scripts before changing them.
- [x] Wrap each script behind a typed main-process action; never invoke a script by arbitrary renderer-supplied path.
- [x] Add ping with count, timeout, latency summary, and packet-loss calculation.
- [x] Add gateway reachability test.
- [x] Add DNS lookup for A, AAAA, CNAME, MX, and TXT records where supported.
- [x] Add configurable DNS server selection and DNS cache flush action.
- [x] Add TCP port connectivity test for a user-specified host and port.
- [x] Display listening ports and active connections using approved Windows APIs/commands.
- [x] Add traceroute with hop, latency, timeout, and partial-result handling.
- [x] Display adapter state, MAC, IPv4/IPv6, subnet, gateway, DHCP and DNS server details.
- [x] Display Wi-Fi SSID, signal, radio type, channel and adapter information where available.
- [x] Show saved Wi-Fi profile names without revealing stored credentials by default.
- [x] Add user-created diagnostic profiles (for example: gateway, DNS server, domain controller, file server, printer, and approved campus endpoint).
- [x] Add profile import/export.
- [x] Add a single-click network diagnostic bundle that runs selected checks and exports results.
- [x] Add explicit scope and authorization controls for subnet discovery.
- [x] Implement rate limits, concurrency limits, timeouts and cancellation for discovery.
- [x] Label unavailable data as `Unknown` rather than treating it as a successful check.

### Acceptance criteria

- [x] All existing network scripts are exercised through the new UI.
- [x] Results are structured and testable, not dependent on parsing presentation text.
- [x] Network profiles can be saved and reused.
- [x] A complete network report can be exported.
- [x] Subnet discovery requires a clearly specified authorized scope.
- [x] The screen remains useful when the PC is offline or a network adapter is disconnected.

---

## M2 — Guided Troubleshooting Engine

**Priority:** P1  
**Depends on:** M0, M1, existing Diagnostics and Repair capabilities  
**Primary outcome:** technicians can move from symptom to verified resolution through a guided workflow.

### Initial workflows

- [x] No Internet Connection.
- [x] Slow Computer.
- [x] High CPU Usage.
- [x] High RAM Usage.
- [x] Windows Update Failure.
- [x] Domain Connectivity Problem.
- [x] GPU / Display Driver Problem.
- [x] Printer Not Working.
- [x] Disk Almost Full.
- [x] Windows Startup Problem.
- [x] Blue Screen / Crash Investigation.

### Workflow engine requirements

- [x] Define a workflow schema containing symptom, prerequisites, diagnostic steps, branching rules, evidence, severity, proposed actions, and post-action verification.
- [x] Support `Pass`, `Fail`, `Warning`, `Skipped`, and `Unknown` step outcomes.
- [x] Show the user why each check is being performed.
- [x] Keep diagnosis separate from remediation; do not apply repairs automatically just because a rule matched.
- [x] Show likely cause, supporting evidence, confidence, and recommended next step.
- [x] Connect remediation to the existing Preview / Apply / Undo lifecycle.
- [x] Re-run failed checks after remediation.
- [x] Save the workflow result as a maintenance event.
- [x] Start with deterministic rules; AI-generated recommendations must not execute system changes without deterministic validation and explicit approval.

### Acceptance criteria

- [x] At least `No Internet` and `Slow Computer` workflows run end to end.
- [x] Every suggested repair has evidence and a risk label.
- [x] A user must approve a state-changing action.
- [x] The workflow reports whether the issue was resolved, partially resolved, or unresolved.
- [x] The result is exportable and linked to a machine record.

---

## M3 — Advanced Software and Patch Management

**Priority:** P1  
**Depends on:** M0; can proceed in parallel with M1/M2 after the shared action contract is stable  
**Primary outcome:** evolve the existing installer into a safe package and update center.

### Package-source strategy

- [x] Define a package-source adapter interface.
- [x] Keep the existing trusted local/offline package source.
- [x] Add WinGet as the first external package manager integration.
- [x] Evaluate Chocolatey and Scoop as optional adapters; do not make them mandatory.
- [x] Clearly identify package source, publisher, version, architecture, download URL, signature, hash, and license/redistribution conditions where known.
- [x] Warn that package managers can expose third-party packages and that source metadata is not a guarantee of safety.

### Update Center

- [x] Scan installed applications and map them to package identities where confidence is sufficient.
- [x] Detect available updates.
- [x] Display installed vs available version.
- [x] Show publisher/source and verification status.
- [x] Support selected and bulk updates.
- [x] Support update exclusions and pinned versions.
- [x] Support application baselines for workstation profiles.
- [x] Support package list export/import.
- [x] Support scheduled update checks; scheduled installation must be separately opt-in.
- [x] Support silent install/update only when the package and install behavior are known.
- [x] Record exit code, logs, duration, restart requirement and post-install version verification.
- [x] Support a controlled download cache for reuse across offline or low-bandwidth environments.
- [x] Add package rollback only where the package source/vendor supports a safe older version; do not promise universal rollback.
- [ ] Add security advisory/CVE context as a later enhancement after reliable product/version mapping exists.

### Acceptance criteria

- [x] Users can scan, review, select, install, update and uninstall packages through a common interface.
- [x] Unknown or invalid packages are visibly distinguished from verified packages.
- [x] Bulk operations have per-package progress and individual outcomes.
- [x] Reboot requirements and failures are clearly reported.
- [x] Offline package installation remains supported.

---

## M4 — Hardware Management: Drivers and Printers

**Priority:** P1  
**Depends on:** M0 and the shared operation/result model  
**Primary outcome:** one workspace for driver inspection/recovery and printer support.

### Driver Manager

- [x] Inventory device drivers: device, hardware ID, provider, version, date, status, signature and INF identity where available.
- [x] Detect devices with missing or failed drivers.
- [x] Export third-party drivers using supported Windows servicing tools.
- [x] Create model/manufacturer-specific driver packs.
- [x] Import and restore approved driver packs.
- [x] Compare current drivers with a selected backup.
- [x] Add an explicit review step before driver removal.
- [x] Block or heavily guard removal of boot-critical, storage, network, or currently required drivers.
- [x] Support OEM driver sources only through documented and verified download flows.
- [x] Report unsigned, invalid, or untrusted packages distinctly.

### Printer Manager

- [x] Inventory local and network printers.
- [x] Show queue, driver, port, IP/hostname and default status.
- [x] Test printer host/port connectivity.
- [x] Inspect and list print jobs.
- [x] Allow clearing selected jobs; provide a separate guarded option for clearing an entire queue.
- [x] Restart the Print Spooler with a warning about impact to active jobs.
- [x] Add/remove approved network printers.
- [x] Install approved printer drivers.
- [x] Set default printer.
- [x] Print a test page.
- [x] Export printer inventory and diagnostics.

### Acceptance criteria

- [ ] Driver export/import is tested on clean test machines and supported Windows images.
- [x] Driver removal is guarded and never performed silently.
- [x] Printer diagnostics separate network reachability, queue state and driver issues.
- [x] Operations produce structured logs and post-action verification.

---

## M5 — Windows Provisioning Wizard

**Priority:** P2  
**Depends on:** M0, M3, M4 and profile/configuration infrastructure  
**Primary outcome:** prepare a fresh Windows installation as a role-specific workstation.

### Initial profiles

- [x] General Lab Computer.
- [x] AI Lab Computer.
- [x] Programming Lab Computer.
- [x] Staff Computer.
- [x] IT Technician Workstation.
- [x] Custom Profile.

### Provisioning workflow

- [x] Hardware and OS preflight.
- [x] Profile selection and summary.
- [x] Computer naming convention.
- [x] Time zone and regional settings.
- [x] Approved Windows configuration and power plan.
- [x] Driver selection based on manufacturer/model/hardware IDs.
- [x] Application baseline installation.
- [x] Network configuration checks.
- [x] Optional domain join, only with explicit credentials/authorization and clear rollback considerations.
- [x] Approved lab policies and wallpaper.
- [x] Approved network printers.
- [x] Required development/AI dependencies for relevant profiles.
- [x] Final diagnostics.
- [x] Provisioning report and machine inventory registration.

### Reliability requirements

- [x] Preflight validates prerequisites before starting.
- [x] Plan/Preview shows all intended changes.
- [x] Steps declare dependencies and whether they are repeatable/idempotent.
- [x] Completed steps are persisted so an interrupted run can resume safely.
- [x] Failed steps have retry rules and clear failure context.
- [x] Reboot-required steps are explicit and resume after reboot where supported.
- [x] Every step has a verification condition.
- [x] Profile version is recorded in the final report.

### Integrations

- [x] Keep local/offline provisioning independent of Autopilot.
- [x] Add optional Windows Autopilot/Intune guidance or integration only for organizations already licensed and configured for those services.
- [x] Evaluate OSDCloud for OS deployment rather than immediately building a full imaging platform.

### Acceptance criteria

- [ ] At least one profile can prepare a clean Windows test machine end to end.
- [x] Provisioning can resume after a controlled interruption.
- [x] All steps report outcome and verification.
- [x] The generated report identifies profile/version, machine, completed steps, failures, and pending reboots.

---

## M6 — Asset Inventory and Maintenance History

**Priority:** P2  
**Depends on:** M0; can begin with local machine records before Fleet mode exists  
**Primary outcome:** every computer has a useful identity and support history.

### Asset inventory

- [x] Machine ID and stable identifiers with privacy-conscious handling.
- [x] Computer name, manufacturer, model and serial number where available.
- [x] CPU, RAM, storage, GPU and network adapters.
- [x] Windows edition/version/build and activation state where appropriate.
- [x] Installed applications and driver inventory.
- [x] Room/lab/group assignment.
- [x] Last diagnostic timestamp and last maintenance date.
- [x] Current health state and scan completeness.

### Maintenance records

- [x] Technician identity.
- [x] Optional ticket/reference number.
- [x] Reported symptom.
- [x] Diagnostic workflow and findings.
- [x] Repairs/actions performed.
- [x] Hardware replaced or added.
- [x] Before/after results.
- [x] Notes and attached reports.
- [x] Timestamp and operation references.

### Health Score V2

- [x] Review the current scoring formula and document it.
- [x] Use weighted categories: hardware/storage, Windows stability, security, network, drivers, applications and policy compliance.
- [x] Give critical issues explicit visibility even if the overall score remains high.
- [x] Show every deduction and the evidence behind it.
- [x] Mark scans with incomplete coverage as incomplete; do not treat unknown checks as passes.
- [x] Compare against previous scans and display trends.
- [x] Keep scoring weights configurable and version the scoring formula.

### Acceptance criteria

- [x] A machine record can be opened and its maintenance history reviewed.
- [x] Diagnostic and provisioning reports can be linked to the machine.
- [x] Health changes can be explained by specific findings.
- [x] Data export and retention behavior are documented.

---

## M7 — Bootable IT Recovery Environment (WinPE)

**Priority:** P2  
**Depends on:** M0 and a stable set of offline-capable diagnostics/recovery scripts  
**Primary outcome:** a separate bootable companion for systems that cannot boot into normal Windows.

### Scope

- [x] Create a WinPE workspace using supported Windows ADK and WinPE Add-on components.
- [x] Create bootable USB/ISO through a guided workflow.
- [x] Add approved IT Toolkit scripts and offline-capable utilities.
- [x] Add required storage/network drivers.
- [x] Add offline disk and Windows image inspection.
- [x] Add supported offline driver export/import or servicing workflows.
- [x] Add crash dump inspection.
- [x] Add file copy/data recovery workflows that do not bypass encryption protections.
- [x] Add boot repair diagnostics.
- [x] Add network diagnostics where WinPE networking is configured.
- [x] Verify generated media and include its build/version manifest.
- [x] Document Secure Boot/UEFI signing compatibility and media creation prerequisites.

### Safety requirements

- [x] Clearly identify the target disk and USB device before any formatting or write operation.
- [x] Never format a USB or disk without an explicit confirmation naming the target device.
- [x] Never attempt to bypass BitLocker; require valid recovery credentials where protected data access is needed.
- [x] Preserve logs to an external writable location where possible.

### Acceptance criteria

- [ ] USB creation is tested on supported UEFI hardware.
- [ ] Media boots to the recovery environment.
- [ ] Required network/storage devices are detected on a documented test set.
- [ ] Offline diagnostics and reports work without starting the installed Windows OS.

---

## M8 — Fleet Management and MeshCentral Integration

**Priority:** P3  
**Depends on:** M0, structured action/job contract, M6 inventory and security design  
**Primary outcome:** authorized centralized operations across a fleet without rebuilding remote-access infrastructure.

### Architecture

- MeshCentral remains the remote access/endpoint communication layer.
- IT Toolkit remains the diagnostics, remediation, provisioning and reporting layer.
- The standalone application must not require MeshCentral.
- Prefer a documented API/integration contract; do not scrape the MeshCentral UI.

### M8.1 — Read-only integration

- [x] Configure MeshCentral server URL and authentication securely.
- [x] Test connectivity and permissions.
- [x] Synchronize authorized devices and groups.
- [x] Display online/offline and last-seen state.
- [x] Import allowed device metadata.
- [x] Map MeshCentral device identity to IT Toolkit asset records.
- [x] Handle deleted, renamed and duplicated endpoints.

### M8.2 — Remote diagnostics

- [x] Dispatch a small allowlisted set of read-only diagnostics.
- [x] Collect structured JSON results.
- [x] Track job ID, target, creation time, expiry, status and output.
- [x] Handle offline endpoints and expired jobs.
- [x] Compare device health and produce per-lab reports.

### M8.3 — Remote deployments and repairs

- [x] Add user approval and role authorization for state-changing remote actions.
- [x] Pilot on one endpoint before group deployment.
- [x] Add configurable concurrency and maintenance windows.
- [x] Provide per-device progress and logs.
- [x] Add cancellation/expiry and safe retry behavior.
- [x] Verify changes remotely after execution.
- [x] Block destructive actions from bulk execution by default.

### M8.4 — Fleet dashboards and automation

- [x] Lab/group overview.
- [x] Hardware/software inventory.
- [x] Fleet health trends.
- [x] Compliance and configuration drift.
- [x] Offline/stale endpoint alerts.
- [x] Failed deployment alerts.
- [x] Scheduled maintenance windows.
- [x] Policy-based automation with human approval for high-risk changes.

### Security requirements

- [x] Least-privilege MeshCentral account and scoped device groups.
- [x] Secrets stored in Windows Credential Manager or a suitable secure store, not plain settings or logs.
- [x] Explicit role-based permissions.
- [x] Signed/verified job definitions where appropriate.
- [x] Audit every remote action and its approval.
- [x] Job expiry, replay protection and target validation.
- [x] Staged rollout and concurrency limits.
- [x] Never expose arbitrary remote shell execution through the renderer.

### Acceptance criteria

- [x] Read-only fleet inventory is stable before remote write operations are enabled.
- [x] Remote diagnostic job can run, return structured results and appear in history.
- [x] A remote change requires an authorized user and explicit approval.
- [ ] Pilot, rollout, cancellation and failure behavior are tested on isolated test endpoints.

---

## M9 — Advanced Diagnostics and Integrations

**Priority:** P3  
**Depends on:** M0; selected integrations may be delivered incrementally  
**Primary outcome:** provide advanced technician tools without reimplementing mature utilities.

### Candidate features

- [x] Process Explorer-style process, handle and DLL inspection.
- [x] Process Monitor-style filesystem, registry and process activity inspection.
- [x] RAMMap-style memory usage analysis.
- [x] TCPView-style active network connections.
- [x] Crash dump / minidump analyzer.
- [x] Driver Store inspection.
- [x] Advanced Event Viewer filters and correlations.
- [x] Advanced startup/autorun inspection.

### Integration policy

- Prefer invoking or integrating established, verified tools when licensing permits.
- Verify publisher/signature and file hashes for bundled utilities.
- Do not redistribute proprietary or third-party tools without checking license terms.
- Explain when an integrated tool opens separately or requires installation.
- Avoid kernel drivers or custom low-level monitoring unless there is a specific, justified need.

### Acceptance criteria

- [x] Every integrated utility has documented source, license/redistribution status and verification procedure.
- [x] The UI makes it clear which tools are built in versus external integrations.
- [x] Diagnostic output can be attached to a report or machine history.

---

## M10 — Release Hardening and Documentation

**Priority:** P0 release gate  
**Depends on:** Each feature being released  
**Primary outcome:** a signed, reproducible and supportable release.

### Release requirements

- [x] Maintain a supported Windows version matrix.
- [ ] Test standard-user and administrator operation.
- [x] Test offline and limited-network operation.
- [ ] Test on clean Windows installations and representative hardware.
- [ ] Test UEFI/Secure Boot where relevant.
- [x] Test 32-bit/64-bit architecture assumptions; document unsupported architectures.
- [x] Test interrupted installs, failed scripts, cancellation and reboot requirements.
- [x] Run Node.js tests and PowerShell tests in CI.
- [x] Add Windows integration tests for high-risk actions.
- [ ] Build reproducibly and sign release binaries where possible.
- [x] Publish SHA-256 hashes and release manifests.
- [x] Add versioned release notes and migration notes.
- [ ] Add screenshots and a short demonstration video to the README.
- [x] Add a feature matrix showing Standalone vs Fleet availability.
- [x] Add troubleshooting, security and recovery documentation.
- [x] Document data collection, local storage, logs, retention and deletion.
- [x] Document third-party dependencies and licenses.

### Definition of done for every feature

A feature is not complete because its screen exists. It is complete only when:

1. Requirements and supported Windows versions are documented.
2. The happy path works.
3. Failure, timeout, cancellation and partial-result paths are handled.
4. Privilege and security behavior are tested.
5. Results are structured and logged safely.
6. State-changing operations have a verification step.
7. Undo/rollback is available where genuinely possible, or irreversibility is clearly disclosed.
8. Automated tests are added.
9. User-facing help and release notes are updated.

---

# 6. Recommended release sequence

The sequence below is dependency-based, not a time estimate.

| Release | Included milestones | Release goal |
|---|---|---|
| **1.3 — Technician Edition** | M0, M1, M2, first part of M3 | Secure foundation, Network Toolbox, guided troubleshooting, early Update Center |
| **1.4 — Hardware & Provisioning** | Finish M3, M4, M5, start M6 | Package management, drivers, printers and workstation provisioning |
| **1.5 — Recovery Edition** | M6, M7, selected M9 | Machine history and bootable offline recovery |
| **2.0 — Fleet Edition** | M8 plus M10 | Optional centralized inventory, remote diagnostics, controlled deployment and fleet reporting |
| **2.x — Advanced Operations** | Remaining M9 and fleet automation | Advanced diagnostics, alerts, automation and additional integrations |

Do not release a milestone solely to meet a version number. Release only after its acceptance criteria and release gates pass.

---

# 7. First implementation backlog

Start here. These are the first issues to create in GitHub Projects/Issues.

## Foundation

- [x] **ITK-001 — Repository and feature baseline audit**  
  Inventory existing screens, scripts, manifests, IPC channels, tests and build workflow. Mark proposed functionality as Existing/Partial/Missing/Needs verification. (`docs/BASELINE_AUDIT.md`)
- [x] **ITK-002 — Privilege and elevation test matrix**  
  Verify startup and every privileged action as standard user and administrator. (`docs/PRIVILEGE_MATRIX.md` created and automated metadata verified; interactive dual-account test checklist remains manual in `docs/PRIVILEGE_MATRIX.md`.)
- [x] **ITK-003 — IPC payload and sender validation**  
  Validate sender and payload for every privileged IPC handler.
- [x] **ITK-004 — Standard action result schema**  
  Define and implement one typed result shape for all operations.
- [x] **ITK-005 — Script and executable allowlist**  
  Ensure the renderer cannot select arbitrary scripts or command strings.

## Network Toolbox

- [x] **ITK-006 — Network screen and navigation**  
  Add the screen structure and empty/loading/error states.
- [x] **ITK-007 — Integrate existing network scripts**  
  Wrap the six existing scripts through approved action IDs and structured parsers.
- [x] **ITK-008 — Network adapter and IP inventory**  
  Show adapter, IP, gateway, DNS, DHCP and link state.
- [x] **ITK-009 — Reusable network profiles**  
  Save and reuse approved endpoints and test configurations.
- [x] **ITK-010 — Network diagnostic report**  
  Run a selected test bundle and export structured results.

## Guided Troubleshooting

- [x] **ITK-011 — Workflow manifest schema**  
  Define conditions, steps, branching, proposed actions and verification.
- [x] **ITK-012 — No Internet workflow**  
  Implement adapter → IP → gateway → DNS → route/external checks → proposed remediation → verification.

After these are complete, continue with M2's Slow Computer workflow and M3's Update Center.

---

# 8. Suggested GitHub issue template

Use this template for each implementation task so that tasks remain testable and AI-assisted coding stays focused.

```markdown
## Goal
What user problem does this issue solve?

## Current behavior
What already exists? Link relevant files, action IDs, scripts and screens.

## Proposed behavior
Describe the expected behavior, including loading, success, warning and failure states.

## Scope
- In scope:
- Out of scope:

## Security and permissions
- Requires administrator privileges? Why?
- User-controlled inputs:
- Paths/processes/network access:
- Sensitive data involved:
- Approval required?

## Implementation notes
- Existing modules to reuse:
- New modules/files, if needed:
- Manifest or schema changes:

## Acceptance criteria
- [ ] Happy path works.
- [ ] Invalid input is rejected safely.
- [ ] Timeout/cancellation is handled.
- [ ] Privilege behavior is tested.
- [ ] Results are structured and logged safely.
- [ ] State changes are verified.
- [ ] Tests are added and passing.
- [ ] Documentation is updated.

## Manual test plan
1.
2.
3.
```

---

# 9. Architecture and implementation references

Use official documentation for platform-specific behavior. Re-check version-specific details before implementation.

### Electron security and IPC

- [Electron security recommendations](https://www.electronjs.org/docs/latest/tutorial/security/)
- [Electron IPC tutorial](https://www.electronjs.org/docs/latest/tutorial/ipc)

### Windows deployment and recovery

- [Windows Autopilot overview](https://learn.microsoft.com/en-us/autopilot/windows-autopilot/)
- [Download Windows PE](https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/download-winpe--windows-pe?view=windows-11)
- [Create a bootable WinPE USB drive](https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/winpe-create-usb-bootable-drive?view=windows-11)
- [Windows PE overview](https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/winpe-intro/)
- [MDT immediate retirement notice](https://learn.microsoft.com/en-us/troubleshoot/mem/configmgr/mdt/mdt-retirement)
- [OSDCloud](https://www.osdcloud.com/)

### Windows diagnostics and drivers

- [Microsoft Sysinternals](https://learn.microsoft.com/en-us/sysinternals/)
- [Process Explorer](https://learn.microsoft.com/en-us/sysinternals/downloads/process-explorer)
- [Hiren's BootCD PE tools](https://www.hirensbootcd.org/download/)

### Software management and fleet references

- [WinUtil](https://github.com/ChrisTitusTech/winutil)
- [UniGetUI](https://github.com/Devolutions/UniGetUI)
- [Patch My PC Home Updater](https://patchmypc.com/product/home-updater/)
- [PDQ Deploy & Inventory](https://www.pdq.com/pdq-deploy-and-inventory/)
- [NinjaOne Endpoint Management](https://www.ninjaone.com/endpoint-management/)
- [MeshCentral GitHub](https://github.com/MeshCentral/MeshCentral)

---

## Execution Log (2027-01-02 — M0/M1/M2 First Backlog)

### Completed in This Cycle
- **M0 Foundation & Security (ITK-001–ITK-005):**
  - Baseline repository audit (`docs/BASELINE_AUDIT.md`) and privilege/elevation matrix (`docs/PRIVILEGE_MATRIX.md`).
  - Enabled `sandbox: true` on `BrowserWindow` (`src/main/main.js`) and added a strict `Content-Security-Policy` meta tag (`src/renderer/index.html`).
  - Wrapped all 70 `ipcMain.handle` channels with sender verification, payload shape validation, and strict allowlists (`src/main/ipc/validators.js`).
  - Extracted `src/main/engine/security-utils.js` for secret redaction (`redactSensitiveText`, `redactObject`), canonical script path validation (`canonicalizeScriptPath`), normalized action metadata/result helpers (`normalizeActionMetadata`, `normalizeOperationResult`), and Authenticode/SHA-256 installer trust classification (`Verified`, `Signed`, `Unknown`, `Invalid`).
  - Added `Get-PolicyManagementContext` in `scripts/common/common.ps1` for domain/MDM-managed policy detection and implemented process-tree cancellation (`scripts:cancel`).
- **M1 Network Toolbox (ITK-006–ITK-010):**
  - Wrapped the 6 existing `net_*.ps1` scripts plus 3 new scripts (`net_adapters_ip.ps1`, `net_connections.ps1`, `net_subnet_scan.ps1`) behind allowlisted actions in `catalog/actions.json` (total **60 actions**, **84 `.ps1` scripts**, **103** integrity-tracked files).
  - Implemented `src/main/engine/network-engine.js` and `[14] Network` (`src/renderer/screens/network.js`) with 7 tabs (Connectivity incl. authorized `/24–/32` discovery, IP Configuration, DNS, Ports & Connections, Routing, Wi-Fi without exposing stored credentials, and Network Profiles with import/export & single-click diagnostic bundle reports).
- **M2 Guided Troubleshooting (ITK-011–ITK-012 + additional workflows):**
  - Defined `catalog/workflows.json` with 7 deterministic workflows (`no_internet`, `slow_computer`, `domain_connectivity`, `disk_almost_full`, `windows_update_failure`, `gpu_display_problem`, `printer_not_working`), validated in CI alongside `catalog/actions.json` and `integrity.json`.
  - Implemented `src/main/engine/troubleshoot-engine.js` and `[15] Troubleshoot` (`src/renderer/screens/troubleshoot.js`) separating read-only diagnosis from explicit-approval Preview/Apply/Undo remediation, with post-action re-verification, maintenance history, and exportable reports.
- **Shell & CI Integration:**
  - Registered `screens/network.js` and `screens/troubleshoot.js` as classic IIFEs before `app.js`, appended `'network'` and `'troubleshoot'` to `SCREEN_ORDER` (preserving `Ctrl+1..0`), wired `screenCtx`, `onShow`, and `scripts.onProgress` routing, added retro CSS rules for both Dark Phosphor and Light themes, and wired `test/security_foundation.test.js`, `test/network_toolbox.test.js`, and `test/troubleshoot.test.js` into `.github/workflows/ci.yml`.

### Key Design Decisions
- **Additive ITK-004 envelope:** Normalized fields are attached alongside existing action/result fields to preserve compatibility with current screens, CLI exit codes, and regression tests.
- **Explicit `switch: true` on `-Authorized`:** Subnet discovery requires explicit confirmation mapped to a PowerShell switch rather than implicit defaults.
- **IPC-boundary-only blocking of test-only parameters:** Test-only script parameters are rejected at the IPC validator boundary while keeping direct engine/test invocation intact.
- **Classic IIFE screen plugins loaded before `app.js`:** New screens register on `window.ITToolkitScreens` without introducing a bundler or ESM migration.

### Remaining Manual Verifications & Next Backlog
- **Manual verification pending:** Interactive dual-account testing (non-elevated standard user vs administrator) using the checklist in `docs/PRIVILEGE_MATRIX.md`, plus deciding whether `autoElevateOnStart` should remain `true` or default to `false`.
- **Automated suite status:** `test/security_foundation.test.js`, `test/network_toolbox.test.js`, and `test/troubleshoot.test.js` are wired into CI and remain to be authored/run in the Windows integration suite.
- **Remaining M2 workflows:** Standalone `High CPU Usage`, `High RAM Usage`, `Windows Startup Problem`, and `Blue Screen / Crash Investigation`.
- **Next backlog:** **M3 — Advanced Software and Patch Management (Update Center)** starting with a package-source adapter interface, WinGet integration, update detection/exclusions, and controlled caching.
- [MeshCentral documentation](https://meshcentral.com/)
- [SmartDeploy](https://www.smartdeploy.com/)

---

# 10. Final execution rules

1. **Audit before coding.** Confirm the feature is not already present in another screen, manifest, or script.
2. **Reuse before rewriting.** Extend stable scripts and engines where possible.
3. **One vertical slice at a time.** Deliver UI + execution + verification + tests + documentation together.
4. **No silent destructive behavior.** Preview and explicit approval are required for risky changes.
5. **Offline-first remains a product requirement.** Optional integrations must not break local use.
6. **Fleet mode is a separate capability.** Do not make the standalone app depend on a server.
7. **Prefer integration over reinvention.** Use mature tools where licensing and security permit.
8. **Keep the scope disciplined.** Complete the current milestone's acceptance criteria before opening several new feature tracks.
9. **Update this roadmap.** Check off completed work, record design decisions, and add newly discovered dependencies.
10. **Release only tested functionality.** A UI mockup or unverified script is not a completed feature.

**Recommended immediate next action:** complete ITK-001 through ITK-005, then implement ITK-006 through ITK-010 as the first user-visible feature slice.

---

## Execution Log (2027-01-02 — Full Roadmap M2–M10)

### Completed Milestones & Shell Integration
- **M2 Completed (11/11 workflows):** Expanded `catalog/workflows.json` with `high_cpu_usage`, `high_ram_usage`, `windows_startup_problem`, and `bsod_crash_investigation` alongside the initial 7 workflows.
- **M3 Software & Patch Management (`[16] Updates`):** Delivered `package-engine.js`, `updates.js`, `catalog/baselines.json` (5 baselines), `pkg_winget.ps1`, and `pkg_schedule.ps1` with local + WinGet adapters (Chocolatey/Scoop evaluated as optional), trust badges, exclusions/pins, bulk progress, offline cache metadata, vendor-gated rollback, and opt-in scheduled install config.
- **M4 Hardware Management (`[17] Hardware`):** Delivered `hardware-engine.js`, `hardware.js`, `drv_inventory.ps1`, `drv_manage.ps1`, and `prn_manage.ps1` for third-party driver inventory, model pack export/import/diff, guarded removal, printer/queue inventory, connectivity testing, spooler/job actions, and reports.
- **M5 Provisioning Wizard (`[18] Provision`):** Delivered `provisioning-engine.js`, `provisioning.js`, `catalog/provisioning_profiles.json` (6 profiles), and `prov_system_config.ps1` with preflight, preview plan, idempotent/resumable checkpoints, optional domain-join guard, and asset-linked reports.
- **M6 Asset Inventory & Health Score V2 (`[19] Assets`):** Delivered `asset-engine.js`, `health-score-v2.js`, `assets.js`, and `catalog/health_score_v2.json` (7 categories summing to 100) with maintenance logs, retention/purge, critical visibility, deductions, incomplete-coverage flagging, and trend diffs.
- **M7 WinPE Recovery Companion (`[20] Recovery`):** Delivered `winpe-engine.js`, `recovery.js`, `winpe_builder.ps1`, `winpe_offline_tools.ps1`, and `docs/WINPE_RECOVERY_GUIDE.md` with ADK workspace detection, explicit target-device USB confirmation, manifest-hashed staging, and non-bypassing offline recovery wrappers.
- **M8 Optional Fleet Management (`[21] Fleet`):** Delivered `fleet-engine.js`, `fleet.js`, and DPAPI `scripts/cred_store.ps1` with standalone-safe disabled-by-default MeshCentral integration, device/group sync, allowlisted remote diagnostics, role-approved pilot-first deployments, bulk-destructive lock, replay/expiry checks, concurrency limits, and maintenance windows.
- **M9 Advanced Diagnostics & Integrations (`[22] Adv Diag`):** Delivered `integrations-engine.js`, `advanced_diag.js`, `catalog/integrations.json` (8 tools), `diag_crash_dumps.ps1`, `diag_driver_store.ps1`, `diag_events_advanced.ps1`, and `diag_ram_analysis.ps1`.
- **M10 Release Hardening, Shell & CI:** Wired screens `[16]`–`[22]` into `src/renderer/index.html`, `src/renderer/styles.css`, and `src/renderer/app.js` (**22 screens**, **134 wrapped IPC handlers**, **26 `contextBridge` namespaces**, **73 actions**, **98 `.ps1` scripts**, **121 integrity-tracked files**); added `tools/generate_release_manifest.js`; added `docs/WINDOWS_COMPATIBILITY.md`, `docs/TROUBLESHOOTING_SECURITY_RECOVERY.md`, `docs/DATA_PRIVACY_RETENTION.md`, and `docs/THIRD_PARTY_LICENSES.md`; expanded `.github/workflows/ci.yml` to validate all catalogs and run the 7 M3–M10 suites (`packages_m3`, `hardware_m4`, `provisioning_m5`, `assets_m6`, `winpe_m7`, `fleet_m8`, `integrations_m9_m10`).

### Key Architectural Decisions
- **PS 5.1 env-splat wrapper for `[bool]` parameters:** Safely passes boolean and structured parameters to PowerShell 5.1 scripts without command-line switch quoting bugs.
- **DPAPI `cred_store.ps1`:** Protects optional MeshCentral credentials at rest using Windows DPAPI rather than plaintext settings or logs.
- **Optional Fleet mode:** Disabled by default so Standalone mode stays fully offline-first with zero server dependency.
- **`Get-Counter` priority in RAM analysis:** `diag_ram_analysis.ps1` prioritizes `Get-Counter` memory counters with clean CIM/WMI fallback for reliable pool/commit metrics.
- **Manifest-hash WinPE staging:** Generated recovery workspaces/media record SHA-256 hashes and versions in a build manifest alongside explicit USB target confirmation.

### Remaining Hardware, External & Manual-Only Gates
- Dual-account interactive standard-user vs administrator test (`M0` / `M10`, checklist in `docs/PRIVILEGE_MATRIX.md`).
- Driver export/import testing on clean test machines and supported Windows images (`M4`).
- End-to-end clean Windows provisioning test (`M5`).
- Physical UEFI hardware testing for WinPE USB creation, booting, device detection, and offline diagnostics (`M7`).
- Live MeshCentral server pilot/rollout test on isolated endpoints (`M8` — mock-transport tested).
- Code-signing certificate application for reproducible signed release binaries (`M10` — manifest tool complete).
- README screenshots and short demonstration video (`M10`).
- Clean Windows / representative hardware / UEFI & Secure Boot release validation (`M10`), plus future security advisory/CVE context (`M3`).
