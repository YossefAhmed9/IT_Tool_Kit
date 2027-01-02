# Standalone vs Fleet Edition Matrix (M10)

Standalone IT Toolkit and optional Fleet Mode (MeshCentral integration) remain strictly separated. Standalone never requires a server or network connection.

| Capability | Standalone Mode | Fleet Mode (Optional) |
|---|---|---|
| Target scope | Local PC | Authorized remote endpoints |
| Server dependency | None | Reachable MeshCentral HTTPS server |
| Offline operation | Full (local diagnostics, repair, cache, reports) | Requires connectivity |
| Diagnostics & Network Toolbox | Local execution | Allowlisted read-only remote jobs |
| Guided Troubleshooting | Local preview/apply/verify | Pilot-first approved remote deployments |
| Software & Patch Management | Local cache + optional WinGet | Controlled staged rollout |
| Asset Inventory & Health V2 | Local `config/assets/*.json` | Synchronized endpoint map |
| Recovery (WinPE) | Local bootable USB/ISO builder | N/A (physical boot media) |
| Credentials | None stored / `stdin`-only domain creds | Windows DPAPI (`fleet_cred.dpapi`) |
| Audit trail | Local redacted `logs/audit.jsonl` | Audited approvals, nonces & job IDs |
