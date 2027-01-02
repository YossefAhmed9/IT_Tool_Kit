(() => {
  'use strict';

  const FLEET_TABS = [
    { id: 'overview', label: 'Overview' },
    { id: 'devices', label: 'Devices' },
    { id: 'diagnostics', label: 'Diagnostics' },
    { id: 'deployments', label: 'Deployments' },
    { id: 'settings', label: 'Settings' },
  ];

  const REMOTE_DIAG_ACTIONS = [
    { id: 'diag_hardware', label: 'Hardware Diagnostics (diag_hardware)' },
    { id: 'diag_storage', label: 'Storage Diagnostics (diag_storage)' },
    { id: 'diag_memory', label: 'Memory Diagnostics (diag_memory)' },
    { id: 'diag_drivers', label: 'Driver Diagnostics (diag_drivers)' },
    { id: 'diag_windows', label: 'Windows OS Diagnostics (diag_windows)' },
    { id: 'diag_events', label: 'Event Log Diagnostics (diag_events)' },
    { id: 'diag_startup', label: 'Startup Diagnostics (diag_startup)' },
    { id: 'diag_security', label: 'Security Diagnostics (diag_security)' },
    { id: 'diag_network', label: 'Network Diagnostics (diag_network)' },
    { id: 'diag_peripherals', label: 'Peripherals Diagnostics (diag_peripherals)' },
    { id: 'diag_domain', label: 'Domain Diagnostics (diag_domain)' },
    { id: 'net_adapters_ip', label: 'Network Adapters & IP (net_adapters_ip)' },
    { id: 'net_reach', label: 'Network Reachability (net_reach)' },
    { id: 'asset_collect', label: 'Collect Asset Snapshot (asset_collect)' },
  ];

  const DEPLOY_MODES = ['Check', 'Apply', 'Persist', 'Remove', 'Undo'];

  const local = {
    ctx: null,
    root: null,
    mounted: false,
    loaded: false,
    activeTab: 'overview',
    busy: false,
    busyCount: 0,
    config: {
      enabled: false,
      serverUrl: '',
      allowedGroups: [],
      role: 'viewer',
      maxConcurrency: 3,
      jobTtlSec: 900,
      staleAfterHours: 72,
      maintenanceWindows: [],
      automationPolicies: [],
      credentialsStored: false,
    },
    dashboard: null,
    devices: [],
    jobs: [],
    deviceFilterGroup: 'ALL',
    deviceSearch: '',
    includeDeleted: false,
    diagForm: {
      actionId: 'diag_hardware',
      groupName: '',
      targetNodeIds: new Set(),
    },
    lastDiagJob: null,
    lastComparisonExport: null,
    deployForm: {
      actionId: '',
      mode: 'Apply',
      targetNodeIds: new Set(),
      pilotNodeId: '',
      paramsJson: '{}',
      allowBulkDestructive: false,
    },
    selectedJobId: null,
    settingsForm: {
      enabled: false,
      serverUrl: '',
      allowedGroupsText: '',
      role: 'viewer',
      maxConcurrency: 3,
      jobTtlSec: 900,
      staleAfterHours: 72,
    },
    settingsFormDirty: false,
    testConnResult: null,
    policyForm: {
      id: '',
      name: '',
      actionId: 'diag_hardware',
      schedule: '0 3 * * 0',
      risk: 'safe',
      targetGroupsText: '',
      requiresHumanApproval: false,
      enabled: true,
    },
  };

  function getApi() {
    return (typeof window !== 'undefined' && window.ittoolkit) ? window.ittoolkit : null;
  }

  function getFleetApi() {
    const api = getApi();
    return (api && api.fleet) ? api.fleet : null;
  }

  function esc(value) {
    if (local.ctx && typeof local.ctx.escapeHtml === 'function') {
      return local.ctx.escapeHtml(value);
    }
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDate(raw) {
    if (!raw) return '-';
    if (local.ctx && typeof local.ctx.formatDateYmd === 'function') {
      return local.ctx.formatDateYmd(raw);
    }
    const s = String(raw).trim();
    return s.includes('T') ? s.slice(0, 16).replace('T', ' ') : s;
  }

  function makeAsciiBar(pct) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    if (local.ctx && typeof local.ctx.asciiBar === 'function') {
      return local.ctx.asciiBar(clamped);
    }
    const filled = Math.round((clamped / 100) * 20);
    return `[${'█'.repeat(filled)}${'░'.repeat(20 - filled)}] ${clamped}%`;
  }

  function toast(msg, kind = 'info', durationMs = 3000) {
    if (local.ctx && typeof local.ctx.showToast === 'function') {
      local.ctx.showToast(msg, kind, durationMs);
    }
  }

  function setBusy(delta, label) {
    local.busyCount = Math.max(0, local.busyCount + delta);
    local.busy = local.busyCount > 0;
    if (local.ctx && typeof local.ctx.setBusy === 'function') {
      local.ctx.setBusy(delta, label);
    }
  }

  function confirmAction(title, desc, cmd, runLabel = 'RUN', isDanger = false) {
    if (local.ctx && typeof local.ctx.confirmAction === 'function') {
      return local.ctx.confirmAction(title, desc, cmd, runLabel, isDanger);
    }
    return Promise.resolve(false);
  }

  function openFormModal(opts) {
    if (local.ctx && typeof local.ctx.openFormModal === 'function') {
      return local.ctx.openFormModal(opts);
    }
    return Promise.resolve(null);
  }

  function getManifestActions() {
    const st = (local.ctx && local.ctx.state) ? local.ctx.state : {};
    return Array.isArray(st.actions) ? st.actions : [];
  }

  function statusBadgeClass(status) {
    const s = String(status || '').trim().toLowerCase();
    if (s === 'ok' || s === 'completed' || s === 'pilot_passed' || s === 'online' || s === 'verified') return 'success';
    if (s === 'warn' || s === 'warning' || s === 'pending_approval' || s === 'offline_skipped' || s === 'expired' || s === 'stale' || s === 'partial_failed' || s === 'running' || s === 'cancelled') return 'warning';
    if (s === 'fail' || s === 'failed' || s === 'pilot_failed' || s === 'error' || s === 'destructive' || s === 'deleted') return 'error';
    return 'info';
  }

  function riskBadgeClass(risk) {
    const r = String(risk || 'safe').toLowerCase();
    if (r === 'destructive') return 'error';
    if (r === 'caution') return 'warning';
    return 'success';
  }

  function syncSettingsFormFromConfig(cfg) {
    const c = cfg || {};
    local.settingsForm = {
      enabled: Boolean(c.enabled),
      serverUrl: String(c.serverUrl || ''),
      allowedGroupsText: Array.isArray(c.allowedGroups) ? c.allowedGroups.join(', ') : '',
      role: String(c.role || 'viewer'),
      maxConcurrency: Number(c.maxConcurrency || 3),
      jobTtlSec: Number(c.jobTtlSec || 900),
      staleAfterHours: Number(c.staleAfterHours || 72),
    };
    local.settingsFormDirty = false;
  }

  function getUniqueGroups() {
    const set = new Set();
    for (const d of local.devices) {
      if (d && d.groupName) set.add(String(d.groupName));
    }
    if (local.config && Array.isArray(local.config.allowedGroups)) {
      for (const g of local.config.allowedGroups) {
        if (g) set.add(String(g));
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  function getFilteredDevices() {
    const q = local.deviceSearch.trim().toLowerCase();
    return local.devices.filter((d) => {
      if (!d) return false;
      if (!local.includeDeleted && d.tombstoned) return false;
      if (local.deviceFilterGroup !== 'ALL' && String(d.groupName || '') !== local.deviceFilterGroup) return false;
      if (q) {
        const hay = `${d.name || ''} ${d.nodeId || ''} ${d.groupName || ''} ${d.machineId || ''} ${d.ipAddress || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function getSelectedActionObj() {
    const list = getManifestActions();
    return list.find((a) => a && a.id === local.deployForm.actionId) || null;
  }

  function renderStandaloneBanner() {
    if (local.config && local.config.enabled) return '';
    return `
      <div class="callout info fleet-standalone-banner">
        <span class="mono"><b>Fleet Mode is Optional &amp; Disabled</b> &mdash; Standalone IT Toolkit works 100% independently and offline without MeshCentral.</span>
        <button class="retro-btn compact" data-fleet-tab="settings">[ CONFIGURE FLEET ]</button>
      </div>`;
  }

  function renderHeader() {
    const enabled = Boolean(local.config && local.config.enabled);
    const credStored = Boolean(local.config && local.config.credentialsStored);
    return `
      <div class="screen-header">
        <div>
          <h1>FLEET &amp; MESHCENTRAL</h1>
          <div class="screen-sub mono">OPTIONAL MULTI-ENDPOINT INVENTORY, READ-ONLY DIAGNOSTICS &amp; PILOT-FIRST DEPLOYMENTS</div>
        </div>
        <div class="spacer"></div>
        <span class="badge ${enabled ? 'success' : 'info'}">${enabled ? 'FLEET ENABLED' : 'STANDALONE MODE'}</span>
        <span class="badge ${credStored ? 'success' : 'warning'}">DPAPI: ${credStored ? 'STORED' : 'NOT STORED'}</span>
        <span class="badge">ROLE: ${esc(String((local.config && local.config.role) || 'viewer').toUpperCase())}</span>
      </div>
      ${renderStandaloneBanner()}
      <div class="tabs fleet-tabs">
        ${FLEET_TABS.map((t) => `
          <button class="retro-btn ${local.activeTab === t.id ? 'primary' : ''}" data-fleet-tab="${esc(t.id)}">[ ${esc(t.label)} ]</button>
        `).join('')}
      </div>`;
  }

  function renderOverviewTab() {
    const dash = local.dashboard;
    const counts = (dash && dash.counts) || { total: 0, online: 0, offline: 0, stale: 0, tombstoned: 0, failedJobs: 0 };
    const groups = (dash && Array.isArray(dash.groups)) ? dash.groups : [];
    const alerts = (dash && dash.alerts) || { offlineStale: [], failedDeployments: [] };
    const drift = (dash && Array.isArray(dash.complianceDrift)) ? dash.complianceDrift : [];
    const trends = (dash && Array.isArray(dash.healthTrends)) ? dash.healthTrends : [];
    const windows = (dash && Array.isArray(dash.maintenanceWindows)) ? dash.maintenanceWindows : [];
    const approvals = (dash && Array.isArray(dash.pendingAutomationApprovals)) ? dash.pendingAutomationApprovals : [];

    return `
      <div class="inline-actions" style="margin-bottom:12px;">
        <button class="retro-btn primary" data-fleet-action="refresh-all" ${local.busy ? 'disabled' : ''}>[ REFRESH DASHBOARD ]</button>
        ${local.config && local.config.enabled ? `<button class="retro-btn" data-fleet-action="sync-devices" ${local.busy ? 'disabled' : ''}>[ SYNC DEVICES ]</button>` : ''}
      </div>

      <div class="fleet-kpi-grid">
        <div class="retro-card fleet-kpi-card"><div class="retro-card-header"><h3>TOTAL</h3></div><div class="retro-card-body"><div class="fleet-kpi-val mono">${esc(counts.total)}</div></div></div>
        <div class="retro-card fleet-kpi-card"><div class="retro-card-header"><h3>ONLINE</h3><span class="led success"></span></div><div class="retro-card-body"><div class="fleet-kpi-val mono" style="color:var(--success);">${esc(counts.online)}</div></div></div>
        <div class="retro-card fleet-kpi-card"><div class="retro-card-header"><h3>OFFLINE</h3><span class="led warning"></span></div><div class="retro-card-body"><div class="fleet-kpi-val mono" style="color:var(--warning);">${esc(counts.offline)}</div></div></div>
        <div class="retro-card fleet-kpi-card"><div class="retro-card-header"><h3>STALE</h3></div><div class="retro-card-body"><div class="fleet-kpi-val mono" style="color:var(--warning);">${esc(counts.stale)}</div></div></div>
        <div class="retro-card fleet-kpi-card"><div class="retro-card-header"><h3>TOMBSTONED</h3></div><div class="retro-card-body"><div class="fleet-kpi-val mono muted">${esc(counts.tombstoned)}</div></div></div>
        <div class="retro-card fleet-kpi-card"><div class="retro-card-header"><h3>FAILED JOBS</h3><span class="led ${counts.failedJobs > 0 ? 'error' : ''}"></span></div><div class="retro-card-body"><div class="fleet-kpi-val mono" style="color:${counts.failedJobs > 0 ? 'var(--error)' : 'var(--text)'};">${esc(counts.failedJobs)}</div></div></div>
      </div>

      <div class="retro-card fleet-section">
        <div class="retro-card-header"><h3>LAB / GROUP SUMMARY (${groups.length})</h3></div>
        <div class="retro-card-body table-wrap">
          <table class="retro-table">
            <thead><tr><th>Group</th><th>Total</th><th>Online</th><th>Offline</th><th>Stale</th><th>Avg Health Score</th></tr></thead>
            <tbody>
              ${groups.length ? groups.map((g) => `
                <tr>
                  <td><b>${esc(g.name)}</b></td>
                  <td class="cell-mono">${esc(g.total)}</td>
                  <td class="cell-mono" style="color:var(--success);">${esc(g.online)}</td>
                  <td class="cell-mono">${esc(g.offline)}</td>
                  <td class="cell-mono">${esc(g.stale)}</td>
                  <td class="cell-mono">${g.averageHealthScore !== null && g.averageHealthScore !== undefined ? `${esc(g.averageHealthScore)}/100` : 'N/A'}</td>
                </tr>`).join('') : '<tr><td colspan="6"><div class="empty-inline mono">No synced fleet groups yet.</div></td></tr>'}
            </tbody>
          </table>
        </div>
      </div>

      <div class="two-col fleet-grid">
        <div class="retro-card fleet-section">
          <div class="retro-card-header"><h3>OFFLINE / STALE ALERTS</h3><span class="badge ${alerts.offlineStale.length ? 'warning' : 'success'}">${esc(alerts.offlineStale.length)}</span></div>
          <div class="retro-card-body fleet-list">
            ${alerts.offlineStale.length ? alerts.offlineStale.map((a) => `
              <div class="check-item">
                <span class="badge warning">STALE</span>
                <div><b>${esc(a.name)}</b> <span class="muted mono">(${esc(a.groupName)})</span><div class="mono muted">Last seen: ${esc(formatDate(a.lastSeenAt))}</div></div>
              </div>`).join('') : '<div class="empty-inline mono">No stale offline devices.</div>'}
          </div>
        </div>
        <div class="retro-card fleet-section">
          <div class="retro-card-header"><h3>FAILED DEPLOYMENTS</h3><span class="badge ${alerts.failedDeployments.length ? 'error' : 'success'}">${esc(alerts.failedDeployments.length)}</span></div>
          <div class="retro-card-body fleet-list">
            ${alerts.failedDeployments.length ? alerts.failedDeployments.map((f) => `
              <div class="check-item">
                <span class="badge error">${esc(String(f.status || 'failed').toUpperCase())}</span>
                <div><b class="mono">${esc(f.actionId)}</b> <span class="muted mono">${esc(f.jobId)}</span><div class="mono muted">${esc(formatDate(f.completedAt))}</div></div>
              </div>`).join('') : '<div class="empty-inline mono">No failed deployments recorded.</div>'}
          </div>
        </div>
      </div>

      <div class="two-col fleet-grid">
        <div class="retro-card fleet-section">
          <div class="retro-card-header"><h3>COMPLIANCE DRIFT (${drift.length})</h3></div>
          <div class="retro-card-body fleet-list">
            ${drift.length ? drift.map((d) => `
              <div class="check-item">
                <span class="badge warning">DRIFT</span>
                <div>
                  <b>${esc(d.name)}</b> <span class="muted mono">(${esc(d.groupName || '-')})</span>
                  <div class="fleet-badge-row">${(d.reasons || []).map((r) => `<span class="badge error">${esc(r)}</span>`).join(' ')} ${d.lastHealthScore !== null ? `<span class="badge">${esc(d.lastHealthScore)}/100</span>` : ''}</div>
                </div>
              </div>`).join('') : '<div class="empty-inline mono">No compliance drift detected.</div>'}
          </div>
        </div>
        <div class="retro-card fleet-section">
          <div class="retro-card-header"><h3>HEALTH TRENDS (${trends.length})</h3></div>
          <div class="retro-card-body fleet-list">
            ${trends.length ? trends.slice(-14).map((t) => `
              <div class="check-item">
                <span class="mono muted">${esc(t.date)}</span>
                <div class="ascii-bar ${t.averageScore >= 85 ? 'ok' : t.averageScore >= 60 ? 'warn' : 'error'}">${esc(makeAsciiBar(t.averageScore))}</div>
                <span class="badge">${esc(t.sampleCount)} n</span>
              </div>`).join('') : '<div class="empty-inline mono">No fleet diagnostic health history yet.</div>'}
          </div>
        </div>
      </div>

      <div class="two-col fleet-grid">
        <div class="retro-card fleet-section">
          <div class="retro-card-header"><h3>MAINTENANCE WINDOWS (${windows.length})</h3></div>
          <div class="retro-card-body fleet-list">
            ${windows.length ? windows.map((w) => `
              <div class="check-item">
                <span class="badge ${w.enabled ? 'success' : ''}">${w.enabled ? 'ON' : 'OFF'}</span>
                <div><b>${esc(w.name || w.id)}</b> &mdash; <span class="mono">${esc(w.groupName || '*')} | ${esc(w.dayOfWeek || '*')} ${esc(w.startTime)}-${esc(w.endTime)}</span></div>
              </div>`).join('') : '<div class="empty-inline mono">No maintenance windows configured.</div>'}
          </div>
        </div>
        <div class="retro-card fleet-section">
          <div class="retro-card-header"><h3>PENDING AUTOMATION APPROVALS (${approvals.length})</h3></div>
          <div class="retro-card-body fleet-list">
            ${approvals.length ? approvals.map((a) => `
              <div class="check-item">
                <span class="badge ${a.kind === 'job' ? 'warning' : 'info'}">${esc(String(a.kind || 'approval').toUpperCase())}</span>
                <div style="flex:1;min-width:0;">
                  <b class="mono">${esc(a.kind === 'job' ? a.actionId : (a.name || a.policyId))}</b>
                  <span class="badge ${riskBadgeClass(a.risk)}">${esc(a.risk || 'safe')}</span>
                  <div class="mono muted">${a.kind === 'job' ? `${esc(a.status)} · ${esc(a.targetCount)} target(s) · exp ${esc(formatDate(a.expiresAt))}` : `Schedule: ${esc(a.schedule)} · requires human approval`}</div>
                </div>
                ${a.kind === 'job' ? `<button class="retro-btn compact" data-fleet-jump-job="${esc(a.jobId)}">[ REVIEW ]</button>` : ''}
              </div>`).join('') : '<div class="empty-inline mono">No pending approvals.</div>'}
          </div>
        </div>
      </div>`;
  }

  function renderDeviceRowsHtml(filtered) {
    return filtered.length ? filtered.map((d) => {
      const stLabel = d.tombstoned ? 'DELETED' : (d.online ? 'ONLINE' : (d.stale ? 'STALE' : 'OFFLINE'));
      const stCls = d.tombstoned ? 'error' : (d.online ? 'success' : 'warning');
      const dupFlags = Array.isArray(d.duplicateFlags) ? d.duplicateFlags : [];
      return `
        <tr>
          <td><b>${esc(d.name || d.nodeId)}</b><div class="mono muted">${esc(d.nodeId)}</div></td>
          <td class="cell-mono">${esc(d.groupName || 'Ungrouped')}</td>
          <td>
            <span class="badge ${stCls}">${esc(stLabel)}</span>
            <div class="mono muted">${esc(formatDate(d.lastSeenAt))}</div>
          </td>
          <td>
            <div class="fleet-badge-row">
              ${d.tombstoned ? '<span class="badge error">TOMBSTONED</span>' : ''}
              ${d.syncState === 'renamed' ? `<span class="badge info" title="Renamed from ${esc(d.renamedFrom || '')}">RENAMED</span>` : ''}
              ${d.syncState === 'new' ? '<span class="badge success">NEW</span>' : ''}
              ${dupFlags.map((f) => `<span class="badge warning">${esc(f)}</span>`).join('')}
              ${(!d.tombstoned && !dupFlags.length && d.syncState !== 'renamed' && d.syncState !== 'new') ? '<span class="muted mono">-</span>' : ''}
            </div>
          </td>
          <td class="cell-mono">${esc(d.machineId || '-')}</td>
          <td class="cell-mono">${Number.isFinite(d.lastHealthScore) ? `<b>${esc(d.lastHealthScore)}/100</b>` : '<span class="muted">N/A</span>'}</td>
          <td class="cell-mono cell-wrap">${esc(d.osVersion || 'Unknown')}${d.ipAddress ? `<div>${esc(d.ipAddress)}</div>` : ''}</td>
        </tr>`;
    }).join('') : '<tr><td colspan="7"><div class="empty-inline mono">No devices match the current filter.</div></td></tr>';
  }

  function renderDevicesTab() {
    const groups = getUniqueGroups();
    const filtered = getFilteredDevices();
    return `
      <div class="retro-card fleet-section">
        <div class="retro-card-header">
          <h3 id="fleet-devices-count">FLEET DEVICES (${filtered.length})</h3>
          <div class="inline-actions">
            <button class="retro-btn primary compact" data-fleet-action="sync-devices" ${(!local.config.enabled || local.busy) ? 'disabled' : ''}>[ SYNC DEVICES ]</button>
            <button class="retro-btn compact" data-fleet-action="refresh-devices" ${local.busy ? 'disabled' : ''}>[ REFRESH ]</button>
          </div>
        </div>
        <div class="retro-card-body">
          <div class="inline-actions" style="margin-bottom:10px;">
            <input id="fleet-device-search" type="text" placeholder="Search hostname, group, node ID, asset ID..." value="${esc(local.deviceSearch)}" />
            <select id="fleet-device-group" aria-label="Filter devices by group">
              <option value="ALL">All Groups</option>
              ${groups.map((g) => `<option value="${esc(g)}" ${local.deviceFilterGroup === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
            </select>
            <label class="net-check-row" style="margin-top:0;">
              <input id="fleet-include-deleted" type="checkbox" ${local.includeDeleted ? 'checked' : ''} />
              <span class="mono">Include Deleted / Tombstoned</span>
            </label>
          </div>

          <div class="table-wrap">
            <table class="retro-table fleet-device-table">
              <thead>
                <tr>
                  <th>Hostname</th>
                  <th>Group</th>
                  <th>Status / Last Seen</th>
                  <th>Flags</th>
                  <th>Mapped Asset (machineId)</th>
                  <th>Health Score</th>
                  <th>OS / IP</th>
                </tr>
              </thead>
              <tbody>
                ${renderDeviceRowsHtml(filtered)}
              </tbody>
            </table>
          </div>
        </div>
      </div>`;
  }

  function renderJobResultsTable(job) {
    if (!job || !job.resultsByNode || typeof job.resultsByNode !== 'object') {
      return '<div class="empty-inline mono">No per-node results recorded yet.</div>';
    }
    const entries = Object.values(job.resultsByNode);
    if (!entries.length) {
      return '<div class="empty-inline mono">No per-node results recorded yet.</div>';
    }
    return `
      <div class="table-wrap fleet-node-results">
        <table class="retro-table">
          <thead>
            <tr>
              <th>Node</th>
              <th>Phase</th>
              <th>Outcome</th>
              <th>Verified</th>
              <th>Health</th>
              <th>Summary</th>
              <th>Completed</th>
            </tr>
          </thead>
          <tbody>
            ${entries.map((r) => {
              const st = String(r.status || 'unknown');
              const bCls = statusBadgeClass(st);
              const ver = r.verification || null;
              const verText = ver ? `${ver.verified ? 'YES' : 'NO'} (${ver.status || '-'})` : '-';
              return `
                <tr>
                  <td><b>${esc(r.name || r.nodeId)}</b><div class="mono muted">${esc(r.nodeId)}</div></td>
                  <td class="cell-mono">${esc(r.phase || 'check')}</td>
                  <td><span class="badge ${bCls}">${esc(st.toUpperCase())}</span></td>
                  <td class="cell-mono">${esc(verText)}${ver && ver.summary ? `<div class="muted">${esc(ver.summary)}</div>` : ''}</td>
                  <td class="cell-mono">${Number.isFinite(r.healthScore) ? `${esc(r.healthScore)}/100` : '-'}</td>
                  <td class="cell-wrap">${esc(r.summary || '')}</td>
                  <td class="cell-mono">${esc(formatDate(r.completedAt))}</td>
                </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`;
  }

  function renderDiagnosticsTab() {
    const groups = getUniqueGroups();
    const activeDevices = local.devices.filter((d) => d && !d.tombstoned);
    const job = local.lastDiagJob || local.jobs.find((j) => j && j.type === 'diagnostic') || null;
    const comp = local.lastComparisonExport;

    return `
      <div class="retro-card fleet-diag-panel">
        <div class="retro-card-header">
          <h3>READ-ONLY REMOTE DIAGNOSTICS</h3>
          <span class="badge success">14 ALLOWLISTED ACTIONS &bull; NO ARBITRARY SHELL</span>
        </div>
        <div class="retro-card-body">
          <div class="two-col">
            <div class="form-field">
              <label for="fleet-diag-action">Allowlisted Diagnostic Action (14 IDs)</label>
              <select id="fleet-diag-action">
                ${REMOTE_DIAG_ACTIONS.map((a) => `<option value="${esc(a.id)}" ${local.diagForm.actionId === a.id ? 'selected' : ''}>${esc(a.label)}</option>`).join('')}
              </select>
            </div>
            <div class="form-field">
              <label for="fleet-diag-group">Target Group (Optional if devices checked)</label>
              <select id="fleet-diag-group">
                <option value="">-- Select Group --</option>
                ${groups.map((g) => `<option value="${esc(g)}" ${local.diagForm.groupName === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}
              </select>
            </div>
          </div>

          <div class="form-field" style="margin-top:8px;">
            <label>Target Devices (${local.diagForm.targetNodeIds.size} selected)</label>
            <div class="fleet-list" style="max-height:170px;overflow-y:auto;border:1px solid var(--border);background:var(--bg);padding:8px;">
              ${activeDevices.length ? activeDevices.map((d) => `
                <label class="net-check-row" style="margin-top:0;margin-right:6px;margin-bottom:6px;">
                  <input type="checkbox" data-fleet-diag-node="${esc(d.nodeId)}" ${local.diagForm.targetNodeIds.has(d.nodeId) ? 'checked' : ''} />
                  <span class="mono">${esc(d.name)} (${esc(d.groupName || '-')}) &bull; ${d.online ? 'ON' : 'OFF'}</span>
                </label>`).join('') : '<div class="empty-inline mono">No active devices synced yet.</div>'}
            </div>
          </div>

          <div class="inline-actions" style="margin-top:10px;">
            <button class="retro-btn primary" data-fleet-action="run-diag" ${(!local.config.enabled || local.busy) ? 'disabled' : ''}>[ RUN REMOTE DIAGNOSTIC ]</button>
            <button class="retro-btn" data-fleet-action="export-comparison" ${local.busy ? 'disabled' : ''}>[ EXPORT LAB COMPARISON ]</button>
          </div>

          ${comp ? `
            <div class="callout info" style="margin-top:12px;margin-bottom:0;">
              <div class="mono">Exported lab comparison for <b>${esc(comp.groupName)}</b> (${esc(comp.summary ? comp.summary.totalDevices : 0)} device(s)).</div>
              <div class="inline-actions">
                ${comp.htmlPath ? `<button class="retro-btn compact" data-fleet-open-path="${esc(comp.htmlPath)}">[ OPEN HTML ]</button>` : ''}
                ${comp.jsonPath ? `<button class="retro-btn compact" data-fleet-open-path="${esc(comp.jsonPath)}">[ OPEN JSON ]</button>` : ''}
              </div>
            </div>` : ''}
        </div>
      </div>

      <div class="retro-card fleet-section">
        <div class="retro-card-header">
          <h3>DIAGNOSTIC JOB RESULTS ${job ? `&mdash; ${esc(job.actionId)}` : ''}</h3>
          ${job ? `<span class="badge ${statusBadgeClass(job.status)}">${esc(String(job.status || '').toUpperCase())}</span>` : ''}
        </div>
        <div class="retro-card-body">
          ${job ? `
            <div class="kv-grid" style="margin-bottom:10px;">
              <div><div class="kv-label">Job ID</div><div class="kv-value mono">${esc(job.jobId)}</div></div>
              <div><div class="kv-label">OK</div><div class="kv-value mono" style="color:var(--success);">${esc((job.counts && job.counts.ok) || 0)}</div></div>
              <div><div class="kv-label">Warn</div><div class="kv-value mono" style="color:var(--warning);">${esc((job.counts && job.counts.warn) || 0)}</div></div>
              <div><div class="kv-label">Fail</div><div class="kv-value mono" style="color:var(--error);">${esc((job.counts && job.counts.fail) || 0)}</div></div>
              <div><div class="kv-label">offline_skipped</div><div class="kv-value mono">${esc((job.counts && job.counts.offlineSkipped) || 0)}</div></div>
              <div><div class="kv-label">expired</div><div class="kv-value mono">${esc((job.counts && job.counts.expired) || 0)}</div></div>
            </div>
            ${renderJobResultsTable(job)}
          ` : '<div class="empty-inline mono">Run a remote diagnostic to view per-node outcomes (offline_skipped, expired, completed).</div>'}
        </div>
      </div>`;
  }

  function renderDeploymentsTab() {
    const actions = getManifestActions();
    if (!local.deployForm.actionId && actions.length > 0) {
      local.deployForm.actionId = actions[0].id;
    }
    const selAction = getSelectedActionObj();
    const activeDevices = local.devices.filter((d) => d && !d.tombstoned);
    const chosenTargets = activeDevices.filter((d) => local.deployForm.targetNodeIds.has(d.nodeId));
    if (chosenTargets.length > 0 && !chosenTargets.some((d) => d.nodeId === local.deployForm.pilotNodeId)) {
      local.deployForm.pilotNodeId = chosenTargets[0].nodeId;
    }
    const selectedJob = local.jobs.find((j) => j && j.jobId === local.selectedJobId) || null;
    const isDestructive = Boolean(selAction && selAction.risk === 'destructive');

    return `
      <div class="retro-card fleet-deploy-panel">
        <div class="retro-card-header">
          <h3>CREATE STAGED DEPLOYMENT (PILOT-FIRST)</h3>
          ${selAction ? `<span class="badge ${riskBadgeClass(selAction.risk)}">RISK: ${esc(selAction.risk || 'safe')}</span>` : ''}
        </div>
        <div class="retro-card-body">
          <div class="two-col">
            <div class="form-field">
              <label for="fleet-dep-action">Action ID (from Manifest)</label>
              <select id="fleet-dep-action">
                ${actions.length ? actions.map((a) => `<option value="${esc(a.id)}" ${local.deployForm.actionId === a.id ? 'selected' : ''}>${esc(a.id)} &mdash; ${esc(a.title || a.id)} [${esc(a.risk || 'safe')}]</option>`).join('') : '<option value="">No manifest actions loaded</option>'}
              </select>
            </div>
            <div class="form-field">
              <label for="fleet-dep-mode">Mode</label>
              <select id="fleet-dep-mode">
                ${DEPLOY_MODES.map((m) => `<option value="${esc(m)}" ${local.deployForm.mode === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
              </select>
            </div>
          </div>

          <div class="form-field" style="margin-top:8px;">
            <label>Target Devices (${chosenTargets.length} selected; &gt;1 triggers mandatory pilot-first rollout)</label>
            <div class="fleet-list" style="max-height:160px;overflow-y:auto;border:1px solid var(--border);background:var(--bg);padding:8px;">
              ${activeDevices.length ? activeDevices.map((d) => `
                <label class="net-check-row" style="margin-top:0;margin-right:6px;margin-bottom:6px;">
                  <input type="checkbox" data-fleet-dep-node="${esc(d.nodeId)}" ${local.deployForm.targetNodeIds.has(d.nodeId) ? 'checked' : ''} />
                  <span class="mono">${esc(d.name)} (${esc(d.groupName || '-')}) &bull; ${d.online ? 'ON' : 'OFF'}</span>
                </label>`).join('') : '<div class="empty-inline mono">Sync fleet devices first to target endpoints.</div>'}
            </div>
          </div>

          <div class="two-col" style="margin-top:8px;">
            <div class="form-field">
              <label for="fleet-dep-pilot">Pilot Device</label>
              <select id="fleet-dep-pilot">
                ${chosenTargets.length ? chosenTargets.map((d) => `<option value="${esc(d.nodeId)}" ${local.deployForm.pilotNodeId === d.nodeId ? 'selected' : ''}>${esc(d.name)} (${esc(d.nodeId)})</option>`).join('') : '<option value="">Select target devices first</option>'}
              </select>
            </div>
            <div class="form-field">
              <label for="fleet-dep-params">Action Params (JSON, no secrets)</label>
              <input id="fleet-dep-params" type="text" value="${esc(local.deployForm.paramsJson)}" placeholder="{}" />
            </div>
          </div>

          <div class="callout ${isDestructive ? 'error' : 'warning'}" style="margin-top:10px;margin-bottom:10px;">
            <label class="net-check-row" style="margin-top:0;border-color:var(--error);">
              <input id="fleet-allow-bulk-destructive" type="checkbox" ${local.deployForm.allowBulkDestructive ? 'checked' : ''} />
              <span class="mono"><b>allowBulkDestructive</b> &mdash; Opt-in required to deploy a destructive action to &gt;1 device (unchecked by default).</span>
            </label>
          </div>

          <div class="inline-actions">
            <button class="retro-btn primary" data-fleet-action="create-deploy" ${local.busy ? 'disabled' : ''}>[ CREATE DEPLOYMENT ]</button>
            <button class="retro-btn" data-fleet-action="refresh-jobs" ${local.busy ? 'disabled' : ''}>[ REFRESH JOBS ]</button>
          </div>
        </div>
      </div>

      <div class="retro-card fleet-section">
        <div class="retro-card-header"><h3>JOBS QUEUE (${local.jobs.length})</h3></div>
        <div class="retro-card-body table-wrap">
          <table class="retro-table fleet-jobs-table">
            <thead>
              <tr>
                <th>Job ID</th>
                <th>Type</th>
                <th>Action</th>
                <th>Risk</th>
                <th>Targets / Pilot</th>
                <th>Status</th>
                <th>Created</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${local.jobs.length ? local.jobs.map((j) => {
                const isDep = j.type === 'deployment';
                const canPilot = isDep && j.pilotRequired && !j.pilotCompleted && j.status === 'pending_approval';
                const canSingle = isDep && !j.pilotRequired && j.status === 'pending_approval';
                const canRollout = isDep && j.pilotRequired && j.pilotCompleted && j.status === 'pilot_passed';
                const canCancel = j.status === 'pending_approval' || j.status === 'pilot_passed' || j.status === 'running';
                const targetsCount = Array.isArray(j.targetNodeIds) ? j.targetNodeIds.length : 0;
                return `
                  <tr class="${local.selectedJobId === j.jobId ? 'selected' : ''}">
                    <td class="cell-mono">${esc(j.jobId)}</td>
                    <td><span class="badge">${esc(j.type || 'job')}</span></td>
                    <td class="cell-mono"><b>${esc(j.actionId)}</b></td>
                    <td><span class="badge ${riskBadgeClass(j.risk)}">${esc(j.risk || 'safe')}</span></td>
                    <td class="cell-mono">${esc(targetsCount)}${j.pilotNodeId ? ` / ${esc(j.pilotNodeId)}` : ''}</td>
                    <td><span class="badge ${statusBadgeClass(j.status)}">${esc(String(j.status || '').toUpperCase())}</span></td>
                    <td class="cell-mono">${esc(formatDate(j.createdAt))}</td>
                    <td>
                      <div class="inline-actions">
                        ${canPilot ? `<button class="retro-btn primary compact" data-fleet-approve-job="${esc(j.jobId)}" data-fleet-approve-label="PILOT" ${(!local.config.enabled || local.busy) ? 'disabled' : ''}>[ APPROVE &amp; RUN PILOT ]</button>` : ''}
                        ${canSingle ? `<button class="retro-btn primary compact" data-fleet-approve-job="${esc(j.jobId)}" data-fleet-approve-label="SINGLE" ${(!local.config.enabled || local.busy) ? 'disabled' : ''}>[ APPROVE &amp; RUN ]</button>` : ''}
                        ${canRollout ? `<button class="retro-btn primary compact" data-fleet-approve-job="${esc(j.jobId)}" data-fleet-approve-label="ROLLOUT" ${(!local.config.enabled || local.busy) ? 'disabled' : ''}>[ APPROVE &amp; ROLLOUT GROUP ]</button>` : ''}
                        ${canCancel ? `<button class="retro-btn danger compact" data-fleet-cancel-job="${esc(j.jobId)}" ${local.busy ? 'disabled' : ''}>[ CANCEL ]</button>` : ''}
                        <button class="retro-btn compact" data-fleet-view-job="${esc(j.jobId)}">[ DETAILS ]</button>
                      </div>
                    </td>
                  </tr>`;
              }).join('') : '<tr><td colspan="8"><div class="empty-inline mono">No fleet jobs queued yet.</div></td></tr>'}
            </tbody>
          </table>
        </div>
      </div>

      ${selectedJob ? `
        <div class="retro-card fleet-section">
          <div class="retro-card-header">
            <h3>JOB DETAILS &mdash; ${esc(selectedJob.jobId)}</h3>
            <div class="inline-actions">
              <span class="badge ${statusBadgeClass(selectedJob.status)}">${esc(String(selectedJob.status || '').toUpperCase())}</span>
              <button type="button" class="retro-btn compact" data-fleet-action="close-job-details">[ CLOSE ]</button>
            </div>
          </div>
          <div class="retro-card-body">
            ${Array.isArray(selectedJob.approvals) && selectedJob.approvals.length ? `
              <div class="kv-label">APPROVAL TRAIL</div>
              <div class="pre-box" style="margin-bottom:12px;">${esc(selectedJob.approvals.map((a) => `[${a.phase}] ${a.approvedBy} (${a.role}) @ ${a.approvedAt} — ${a.approvalNote || '(no note)'}`).join('\n'))}</div>` : ''}
            <div class="kv-label" style="margin-bottom:6px;">PER-NODE VERIFICATION RESULTS</div>
            ${renderJobResultsTable(selectedJob)}
          </div>
        </div>` : ''}`;
  }

  function renderSettingsTab() {
    const f = local.settingsForm;
    const credStored = Boolean(local.config && local.config.credentialsStored);
    const policies = (local.config && Array.isArray(local.config.automationPolicies)) ? local.config.automationPolicies : [];
    const actions = getManifestActions();
    const policyRisk = String(local.policyForm.risk || 'safe').toLowerCase();
    const approvalLocked = policyRisk === 'caution' || policyRisk === 'destructive';
    const effectiveApproval = approvalLocked ? true : Boolean(local.policyForm.requiresHumanApproval);

    const policyActionChoices = [
      ...REMOTE_DIAG_ACTIONS.map((a) => ({ id: a.id, label: `[DIAG] ${a.id}` })),
      ...actions.filter((a) => a && a.id && !REMOTE_DIAG_ACTIONS.some((d) => d.id === a.id)).map((a) => ({ id: a.id, label: `[${String(a.risk || 'safe').toUpperCase()}] ${a.id}` })),
    ];

    return `
      <div class="two-col fleet-settings-grid">
        <div class="retro-card fleet-section">
          <div class="retro-card-header"><h3>MESHCENTRAL FLEET SETTINGS</h3></div>
          <div class="retro-card-body">
            <div class="setting-row">
              <span>Enable Fleet Mode</span>
              <input id="fleet-set-enabled" type="checkbox" ${f.enabled ? 'checked' : ''} />
            </div>
            <div class="form-field" style="margin-top:8px;">
              <label for="fleet-set-url">MeshCentral Server URL (https:// required; http:// only localhost/127.0.0.1)</label>
              <input id="fleet-set-url" type="text" placeholder="https://mesh.campus.edu" value="${esc(f.serverUrl)}" />
            </div>
            <div class="form-field">
              <label for="fleet-set-groups">Allowed Groups (comma-separated)</label>
              <input id="fleet-set-groups" type="text" placeholder="AI-Lab-A, Lab-B204" value="${esc(f.allowedGroupsText)}" />
            </div>
            <div class="two-col">
              <div class="form-field">
                <label for="fleet-set-role">Default Role</label>
                <select id="fleet-set-role">
                  <option value="viewer" ${f.role === 'viewer' ? 'selected' : ''}>viewer</option>
                  <option value="operator" ${f.role === 'operator' ? 'selected' : ''}>operator</option>
                  <option value="admin" ${f.role === 'admin' ? 'selected' : ''}>admin</option>
                </select>
              </div>
              <div class="form-field">
                <label for="fleet-set-conc">Max Concurrency (1-20)</label>
                <input id="fleet-set-conc" type="number" min="1" max="20" value="${esc(f.maxConcurrency)}" />
              </div>
            </div>
            <div class="two-col">
              <div class="form-field">
                <label for="fleet-set-ttl">Job TTL (sec, 60-86400)</label>
                <input id="fleet-set-ttl" type="number" min="60" max="86400" value="${esc(f.jobTtlSec)}" />
              </div>
              <div class="form-field">
                <label for="fleet-set-stale">Stale After (hours)</label>
                <input id="fleet-set-stale" type="number" min="1" max="8760" value="${esc(f.staleAfterHours)}" />
              </div>
            </div>
            <div class="inline-actions" style="margin-top:10px;">
              <button class="retro-btn primary" data-fleet-action="save-settings" ${local.busy ? 'disabled' : ''}>[ SAVE SETTINGS ]</button>
              <button class="retro-btn" data-fleet-action="test-conn" ${local.busy ? 'disabled' : ''}>[ TEST CONNECTION ]</button>
            </div>
            ${local.testConnResult ? `
              <div class="callout ${local.testConnResult.ok ? 'info' : 'warning'}" style="margin-top:10px;margin-bottom:0;">
                <div class="mono">${local.testConnResult.ok
                  ? `CONNECTED &mdash; Version: ${esc(local.testConnResult.serverVersion || 'unknown')}, Groups: ${esc(local.testConnResult.groupCount ?? 0)}, Latency: ${esc(local.testConnResult.latencyMs ?? 0)} ms`
                  : `CONNECTION FAILED &mdash; ${esc(local.testConnResult.message || 'Unknown error')}`}</div>
              </div>` : ''}
          </div>
        </div>

        <div class="retro-card fleet-dpapi-card">
          <div class="retro-card-header">
            <h3>DPAPI CREDENTIAL MANAGER</h3>
            <span class="badge ${credStored ? 'success' : 'warning'}">${credStored ? 'STORED' : 'NOT STORED'}</span>
          </div>
          <div class="retro-card-body">
            <div class="callout info" style="margin-bottom:10px;">
              <span class="mono">Credentials are encrypted with Windows DPAPI (CurrentUser scope). Stored secrets are <b>never</b> displayed back in the UI, logs, or config files.</span>
            </div>
            <div class="form-field">
              <label for="fleet-cred-user">Username (or "bearer" for token auth)</label>
              <input id="fleet-cred-user" type="text" autocomplete="off" placeholder="admin or bearer" />
            </div>
            <div class="form-field">
              <label for="fleet-cred-secret">Token / Password (cleared immediately after submit)</label>
              <input id="fleet-cred-secret" type="password" autocomplete="off" placeholder="Enter secret token or password" />
            </div>
            <div class="inline-actions" style="margin-top:10px;">
              <button class="retro-btn primary" data-fleet-action="save-creds" ${local.busy ? 'disabled' : ''}>[ SAVE TO DPAPI ]</button>
              <button class="retro-btn danger" data-fleet-action="clear-creds" ${(!credStored || local.busy) ? 'disabled' : ''}>[ CLEAR CREDENTIALS ]</button>
            </div>
          </div>
        </div>
      </div>

      <div class="retro-card fleet-policy-card">
        <div class="retro-card-header"><h3>AUTOMATION POLICY EDITOR (${policies.length})</h3></div>
        <div class="retro-card-body">
          <div class="table-wrap" style="margin-bottom:14px;">
            <table class="retro-table">
              <thead><tr><th>ID</th><th>Name</th><th>Action</th><th>Schedule</th><th>Risk</th><th>Human Approval</th><th>Groups</th><th>Enabled</th></tr></thead>
              <tbody>
                ${policies.length ? policies.map((p) => `
                  <tr>
                    <td class="cell-mono"><b>${esc(p.id)}</b></td>
                    <td>${esc(p.name)}</td>
                    <td class="cell-mono">${esc(p.actionId)}</td>
                    <td class="cell-mono">${esc(p.schedule)}</td>
                    <td><span class="badge ${riskBadgeClass(p.risk)}">${esc(p.risk)}</span></td>
                    <td><span class="badge ${p.requiresHumanApproval ? 'warning' : 'success'}">${p.requiresHumanApproval ? 'REQUIRED' : 'OPTIONAL'}</span></td>
                    <td class="cell-mono">${esc((p.targetGroups || []).join(', ') || '*')}</td>
                    <td class="cell-mono">${p.enabled ? 'YES' : 'NO'}</td>
                  </tr>`).join('') : '<tr><td colspan="8"><div class="empty-inline mono">No automation policies saved yet.</div></td></tr>'}
              </tbody>
            </table>
          </div>

          <div class="two-col">
            <div class="form-field">
              <label for="fleet-pol-id">Policy ID (alphanumeric, _ or -)</label>
              <input id="fleet-pol-id" type="text" placeholder="weekly_hw_audit" value="${esc(local.policyForm.id)}" />
            </div>
            <div class="form-field">
              <label for="fleet-pol-name">Policy Name</label>
              <input id="fleet-pol-name" type="text" placeholder="Weekly Hardware Audit" value="${esc(local.policyForm.name)}" />
            </div>
          </div>
          <div class="two-col">
            <div class="form-field">
              <label for="fleet-pol-action">Action ID</label>
              <select id="fleet-pol-action">
                ${policyActionChoices.map((c) => `<option value="${esc(c.id)}" ${local.policyForm.actionId === c.id ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
              </select>
            </div>
            <div class="form-field">
              <label for="fleet-pol-schedule">Schedule (cron-like safe string)</label>
              <input id="fleet-pol-schedule" type="text" placeholder="0 3 * * 0" value="${esc(local.policyForm.schedule)}" />
            </div>
          </div>
          <div class="two-col">
            <div class="form-field">
              <label for="fleet-pol-risk">Risk Level</label>
              <select id="fleet-pol-risk">
                <option value="safe" ${policyRisk === 'safe' ? 'selected' : ''}>safe</option>
                <option value="caution" ${policyRisk === 'caution' ? 'selected' : ''}>caution (forces human approval)</option>
                <option value="destructive" ${policyRisk === 'destructive' ? 'selected' : ''}>destructive (forces human approval)</option>
              </select>
            </div>
            <div class="form-field">
              <label for="fleet-pol-groups">Target Groups (comma-separated)</label>
              <input id="fleet-pol-groups" type="text" placeholder="AI-Lab-A" value="${esc(local.policyForm.targetGroupsText)}" />
            </div>
          </div>
          <div class="inline-actions" style="margin-top:8px;">
            <label class="net-check-row" style="margin-top:0;">
              <input id="fleet-pol-approval" type="checkbox" ${effectiveApproval ? 'checked' : ''} ${approvalLocked ? 'disabled' : ''} />
              <span class="mono">Requires Human Approval ${approvalLocked ? '(ENFORCED FOR CAUTION / DESTRUCTIVE)' : ''}</span>
            </label>
            <label class="net-check-row" style="margin-top:0;">
              <input id="fleet-pol-enabled" type="checkbox" ${local.policyForm.enabled ? 'checked' : ''} />
              <span class="mono">Enabled</span>
            </label>
            <div class="spacer"></div>
            <button class="retro-btn primary" data-fleet-action="save-policy" ${local.busy ? 'disabled' : ''}>[ SAVE AUTOMATION POLICY ]</button>
          </div>
        </div>
      </div>`;
  }

  function render() {
    if (!local.root) return;
    if (!getFleetApi()) {
      local.root.innerHTML = `
        <div class="fleet-root">
          <div class="screen-header"><h1>FLEET &amp; MESHCENTRAL</h1></div>
          <div class="callout warning"><span class="mono">Fleet IPC API is unavailable in this session. Standalone IT Toolkit continues working offline.</span></div>
        </div>`;
      return;
    }

    let bodyHtml = '';
    if (local.activeTab === 'overview') bodyHtml = renderOverviewTab();
    else if (local.activeTab === 'devices') bodyHtml = renderDevicesTab();
    else if (local.activeTab === 'diagnostics') bodyHtml = renderDiagnosticsTab();
    else if (local.activeTab === 'deployments') bodyHtml = renderDeploymentsTab();
    else bodyHtml = renderSettingsTab();

    local.root.innerHTML = `
      <div class="fleet-root">
        ${renderHeader()}
        ${bodyHtml}
      </div>`;
  }

  async function refreshAll({ resetSettingsForm = false } = {}) {
    const fleet = getFleetApi();
    if (!fleet) {
      render();
      return;
    }
    setBusy(1, 'LOADING FLEET DATA');
    try {
      const [cfg, dash, devs, jobs] = await Promise.all([
        fleet.getConfig(),
        fleet.getDashboard(),
        fleet.listDevices({ includeDeleted: true }),
        fleet.listJobs(),
      ]);
      if (cfg && typeof cfg === 'object') {
        local.config = cfg;
        if (resetSettingsForm || !local.settingsFormDirty) {
          syncSettingsFormFromConfig(cfg);
        }
      }
      local.dashboard = dash || null;
      local.devices = Array.isArray(devs) ? devs : [];
      local.jobs = Array.isArray(jobs) ? jobs : [];
      local.loaded = true;
    } catch (err) {
      toast(`Failed to load fleet state: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleSyncDevices() {
    if (local.busyCount > 0) return;
    const fleet = getFleetApi();
    if (!fleet) return;
    setBusy(1, 'SYNCING FLEET DEVICES');
    render();
    try {
      const res = await fleet.syncDevices();
      const c = (res && res.counts) || {};
      toast(`Synced ${c.active ?? 0} device(s) (${c.online ?? 0} online, ${c.duplicates ?? 0} dup)`, 'success', 3500);
      await refreshAll();
    } catch (err) {
      toast(`Sync failed: ${err.message || err}`, 'error', 4000);
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleRunDiag() {
    if (local.busyCount > 0) return;
    const fleet = getFleetApi();
    if (!fleet) return;
    const actionId = local.diagForm.actionId;
    if (!REMOTE_DIAG_ACTIONS.some((a) => a.id === actionId)) {
      toast('Selected action is not in the 14 allowlisted read-only diagnostics', 'error');
      return;
    }
    const targetNodeIds = Array.from(local.diagForm.targetNodeIds);
    const groupName = local.diagForm.groupName.trim();
    if (!targetNodeIds.length && !groupName) {
      toast('Select at least one target device or a group', 'warning');
      return;
    }
    setBusy(1, `RUNNING ${actionId.toUpperCase()}`);
    render();
    try {
      const job = await fleet.runRemoteDiagnostic({ actionId, targetNodeIds, groupName });
      local.lastDiagJob = job;
      toast(`Remote diagnostic finished: ${job.status || 'done'}`, job.status === 'completed' ? 'success' : 'warning');
      await refreshAll();
    } catch (err) {
      toast(`Diagnostic failed: ${err.message || err}`, 'error', 4000);
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleExportComparison() {
    const fleet = getFleetApi();
    if (!fleet) return;
    const groupName = local.diagForm.groupName.trim() || getUniqueGroups()[0] || '';
    if (!groupName) {
      toast('Select a group to export a lab comparison report', 'warning');
      return;
    }
    setBusy(1, 'EXPORTING LAB COMPARISON');
    try {
      const res = await fleet.exportLabComparison(groupName);
      local.lastComparisonExport = res;
      toast(`Lab comparison exported for ${groupName}`, 'success');
    } catch (err) {
      toast(`Export failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleCreateDeployment() {
    if (local.busyCount > 0) return;
    const fleet = getFleetApi();
    if (!fleet) return;
    const actionId = local.deployForm.actionId.trim();
    if (!actionId) {
      toast('Select a manifest Action ID', 'warning');
      return;
    }
    const targetNodeIds = Array.from(local.deployForm.targetNodeIds);
    if (!targetNodeIds.length) {
      toast('Select at least one target device', 'warning');
      return;
    }
    let params = {};
    const rawParams = local.deployForm.paramsJson.trim();
    if (rawParams) {
      try {
        const parsed = JSON.parse(rawParams);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Params JSON must be an object');
        }
        params = parsed;
      } catch (err) {
        toast(`Invalid Params JSON: ${err.message}`, 'error');
        return;
      }
    }

    const selAction = getSelectedActionObj();
    if (selAction && selAction.risk === 'destructive' && targetNodeIds.length > 1 && !local.deployForm.allowBulkDestructive) {
      toast('Bulk destructive action requires checking allowBulkDestructive explicitly', 'warning', 4500);
      return;
    }

    setBusy(1, 'CREATING DEPLOYMENT JOB');
    render();
    try {
      const job = await fleet.createDeployment({
        actionId,
        mode: local.deployForm.mode,
        params,
        targetNodeIds,
        pilotNodeId: local.deployForm.pilotNodeId || targetNodeIds[0],
        allowBulkDestructive: Boolean(local.deployForm.allowBulkDestructive),
      });
      local.selectedJobId = job.jobId;
      local.deployForm.allowBulkDestructive = false;
      toast(`Created deployment ${job.jobId} (pending approval)`, 'success');
      await refreshAll();
    } catch (err) {
      toast(`Create deployment failed: ${err.message || err}`, 'error', 4500);
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleApproveJob(jobId, phaseLabel) {
    if (local.busyCount > 0) return;
    const fleet = getFleetApi();
    if (!fleet) return;
    const job = local.jobs.find((j) => j && j.jobId === jobId);
    if (!job) return;
    const defaultRole = (local.config.role === 'admin' || local.config.role === 'operator') ? local.config.role : 'operator';

    const titleMap = {
      PILOT: 'Approve & Run Pilot Deployment',
      ROLLOUT: 'Approve & Rollout to Group',
      SINGLE: 'Approve & Run Deployment',
    };

    const approval = await openFormModal({
      title: titleMap[phaseLabel] || 'Approve Deployment',
      html: `
        <div class="callout ${job.risk === 'destructive' ? 'error' : 'warning'}" style="margin-bottom:10px;">
          <div class="mono">Job <b>${esc(job.jobId)}</b> &bull; Action: <b>${esc(job.actionId)}</b> (${esc(job.mode)}, risk=${esc(job.risk || 'safe')})</div>
        </div>
        <div class="form-field">
          <label for="fleet-appr-by">Approved By (required)</label>
          <input id="fleet-appr-by" type="text" placeholder="Technician full name" />
        </div>
        <div class="form-field">
          <label for="fleet-appr-role">Role</label>
          <select id="fleet-appr-role">
            <option value="operator" ${defaultRole === 'operator' ? 'selected' : ''}>operator</option>
            <option value="admin" ${defaultRole === 'admin' ? 'selected' : ''}>admin</option>
          </select>
        </div>
        <div class="form-field">
          <label for="fleet-appr-note">Approval Note</label>
          <input id="fleet-appr-note" type="text" placeholder="Ticket # or verification note" />
        </div>
        <div id="fleet-appr-err" class="mono hidden" style="color:var(--error);"></div>`,
      okLabel: phaseLabel === 'ROLLOUT' ? 'APPROVE & ROLLOUT' : (phaseLabel === 'PILOT' ? 'APPROVE & RUN PILOT' : 'APPROVE & RUN'),
      cancelLabel: 'CANCEL',
      onRender: () => {
        const okBtn = document.getElementById('form-modal-ok');
        if (okBtn && job.risk === 'destructive') okBtn.className = 'retro-btn danger';
      },
      onConfirm: (root) => {
        const byEl = root.querySelector('#fleet-appr-by');
        const roleEl = root.querySelector('#fleet-appr-role');
        const noteEl = root.querySelector('#fleet-appr-note');
        const errEl = root.querySelector('#fleet-appr-err');
        const approvedBy = byEl ? byEl.value.trim() : '';
        if (!approvedBy) {
          if (errEl) {
            errEl.textContent = 'Approved By is required.';
            errEl.classList.remove('hidden');
          }
          return false;
        }
        return {
          approvedBy,
          role: roleEl ? roleEl.value : 'operator',
          approvalNote: noteEl ? noteEl.value.trim() : '',
        };
      },
    });
    if (!approval) return;
    if (local.busyCount > 0) return;

    setBusy(1, 'EXECUTING APPROVED DEPLOYMENT');
    render();
    try {
      const updated = await fleet.approveAndRunDeployment(jobId, approval);
      local.selectedJobId = updated.jobId;
      toast(`Deployment ${updated.status || 'updated'}`, updated.status === 'completed' || updated.status === 'pilot_passed' ? 'success' : 'warning', 4000);
      await refreshAll();
    } catch (err) {
      toast(`Approval/run failed: ${err.message || err}`, 'error', 4500);
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleCancelJob(jobId) {
    if (local.busyCount > 0) return;
    const fleet = getFleetApi();
    if (!fleet) return;
    const ok = await confirmAction('Cancel Fleet Job', `Cancel job ${jobId}? Pending or running rollout will be halted.`, jobId, 'CANCEL JOB', true);
    if (!ok) return;
    if (local.busyCount > 0) return;
    setBusy(1, 'CANCELLING JOB');
    render();
    try {
      await fleet.cancelJob(jobId);
      toast(`Cancelled job ${jobId}`, 'warning');
      await refreshAll();
    } catch (err) {
      toast(`Cancel failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleSaveSettings() {
    if (local.busyCount > 0) return;
    const fleet = getFleetApi();
    if (!fleet) return;
    const allowedGroups = local.settingsForm.allowedGroupsText
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean);
    const partial = {
      enabled: Boolean(local.settingsForm.enabled),
      serverUrl: local.settingsForm.serverUrl.trim(),
      allowedGroups,
      role: local.settingsForm.role,
      maxConcurrency: Math.max(1, Math.min(20, Number.parseInt(local.settingsForm.maxConcurrency, 10) || 3)),
      jobTtlSec: Math.max(60, Math.min(86400, Number.parseInt(local.settingsForm.jobTtlSec, 10) || 900)),
      staleAfterHours: Math.max(1, Math.min(8760, Number.parseInt(local.settingsForm.staleAfterHours, 10) || 72)),
    };
    setBusy(1, 'SAVING FLEET SETTINGS');
    render();
    try {
      const saved = await fleet.saveConfig(partial);
      local.config = saved;
      syncSettingsFormFromConfig(saved);
      toast('Fleet settings saved', 'success');
      await refreshAll({ resetSettingsForm: true });
    } catch (err) {
      toast(`Save settings failed: ${err.message || err}`, 'error', 4500);
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleTestConnection() {
    const fleet = getFleetApi();
    if (!fleet) return;
    setBusy(1, 'TESTING MESHCENTRAL');
    try {
      const res = await fleet.testConnection();
      local.testConnResult = res;
      toast(res && res.ok ? 'MeshCentral connection OK' : (res && res.message) || 'Connection test failed', res && res.ok ? 'success' : 'warning');
    } catch (err) {
      local.testConnResult = { ok: false, message: err.message || String(err) };
      toast(`Connection test failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleSaveCredentials() {
    if (local.busyCount > 0) return;
    const fleet = getFleetApi();
    if (!fleet || !local.root) return;
    const userEl = local.root.querySelector('#fleet-cred-user');
    const secretEl = local.root.querySelector('#fleet-cred-secret');
    const username = userEl ? userEl.value.trim() : '';
    let tokenOrPassword = secretEl ? secretEl.value : '';
    // Clear input immediately so secret never lingers in the DOM
    if (secretEl) secretEl.value = '';
    if (!username || !tokenOrPassword) {
      tokenOrPassword = '';
      toast('Enter both Username and Token / Password', 'warning');
      return;
    }
    setBusy(1, 'SAVING TO DPAPI');
    render();
    try {
      await fleet.saveCredentials({ username, tokenOrPassword });
      tokenOrPassword = '';
      if (userEl) userEl.value = '';
      toast('Credentials saved to Windows DPAPI store', 'success');
      await refreshAll();
    } catch (err) {
      tokenOrPassword = '';
      toast(`DPAPI save failed: ${err.message || err}`, 'error', 4000);
    } finally {
      tokenOrPassword = '';
      setBusy(-1);
      render();
    }
  }

  async function handleClearCredentials() {
    if (local.busyCount > 0) return;
    const fleet = getFleetApi();
    if (!fleet) return;
    const ok = await confirmAction('Clear DPAPI Credentials', 'Remove stored MeshCentral credentials from Windows DPAPI CurrentUser store?', 'cred_store.ps1 -Operation Delete', 'CLEAR', true);
    if (!ok) return;
    if (local.busyCount > 0) return;
    setBusy(1, 'CLEARING DPAPI CREDENTIALS');
    render();
    try {
      await fleet.clearCredentials();
      toast('DPAPI credentials cleared', 'warning');
      await refreshAll();
    } catch (err) {
      toast(`Clear failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleSavePolicy() {
    if (local.busyCount > 0) return;
    const fleet = getFleetApi();
    if (!fleet) return;
    const risk = String(local.policyForm.risk || 'safe').toLowerCase();
    const enforcedApproval = (risk === 'caution' || risk === 'destructive') ? true : Boolean(local.policyForm.requiresHumanApproval);
    const targetGroups = local.policyForm.targetGroupsText
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean);
    const policy = {
      id: local.policyForm.id.trim(),
      name: local.policyForm.name.trim(),
      actionId: local.policyForm.actionId.trim(),
      schedule: local.policyForm.schedule.trim(),
      risk,
      targetGroups,
      requiresHumanApproval: enforcedApproval,
      enabled: Boolean(local.policyForm.enabled),
    };
    setBusy(1, 'SAVING AUTOMATION POLICY');
    render();
    try {
      await fleet.saveAutomationPolicy(policy);
      toast(`Saved policy "${policy.id}" (requiresHumanApproval=${enforcedApproval})`, 'success');
      await refreshAll();
    } catch (err) {
      toast(`Save policy failed: ${err.message || err}`, 'error', 4500);
    } finally {
      setBusy(-1);
      render();
    }
  }

  function bindEvents() {
    if (!local.root) return;

    local.root.addEventListener('input', (ev) => {
      const t = ev.target;
      if (!t || !t.id) return;
      if (t.id === 'fleet-device-search') {
        local.deviceSearch = t.value;
        const filtered = getFilteredDevices();
        const tbody = local.root.querySelector('.fleet-device-table tbody');
        const heading = local.root.querySelector('#fleet-devices-count');
        if (tbody) tbody.innerHTML = renderDeviceRowsHtml(filtered);
        if (heading) heading.textContent = `FLEET DEVICES (${filtered.length})`;
      } else if (t.id === 'fleet-dep-params') {
        local.deployForm.paramsJson = t.value;
      } else if (t.id === 'fleet-set-url') {
        local.settingsForm.serverUrl = t.value;
        local.settingsFormDirty = true;
      } else if (t.id === 'fleet-set-groups') {
        local.settingsForm.allowedGroupsText = t.value;
        local.settingsFormDirty = true;
      } else if (t.id === 'fleet-set-conc') {
        local.settingsForm.maxConcurrency = t.value;
        local.settingsFormDirty = true;
      } else if (t.id === 'fleet-set-ttl') {
        local.settingsForm.jobTtlSec = t.value;
        local.settingsFormDirty = true;
      } else if (t.id === 'fleet-set-stale') {
        local.settingsForm.staleAfterHours = t.value;
        local.settingsFormDirty = true;
      } else if (t.id === 'fleet-pol-id') {
        local.policyForm.id = t.value;
      } else if (t.id === 'fleet-pol-name') {
        local.policyForm.name = t.value;
      } else if (t.id === 'fleet-pol-schedule') {
        local.policyForm.schedule = t.value;
      } else if (t.id === 'fleet-pol-groups') {
        local.policyForm.targetGroupsText = t.value;
      }
    });

    local.root.addEventListener('change', (ev) => {
      const t = ev.target;
      if (!t) return;
      if (t.id === 'fleet-device-group') {
        local.deviceFilterGroup = t.value;
        render();
      } else if (t.id === 'fleet-include-deleted') {
        local.includeDeleted = Boolean(t.checked);
        render();
      } else if (t.id === 'fleet-diag-action') {
        local.diagForm.actionId = t.value;
      } else if (t.id === 'fleet-diag-group') {
        local.diagForm.groupName = t.value;
      } else if (t.dataset && t.dataset.fleetDiagNode) {
        if (t.checked) local.diagForm.targetNodeIds.add(t.dataset.fleetDiagNode);
        else local.diagForm.targetNodeIds.delete(t.dataset.fleetDiagNode);
        render();
      } else if (t.id === 'fleet-dep-action') {
        local.deployForm.actionId = t.value;
        render();
      } else if (t.id === 'fleet-dep-mode') {
        local.deployForm.mode = t.value;
      } else if (t.id === 'fleet-dep-pilot') {
        local.deployForm.pilotNodeId = t.value;
      } else if (t.id === 'fleet-allow-bulk-destructive') {
        local.deployForm.allowBulkDestructive = Boolean(t.checked);
      } else if (t.dataset && t.dataset.fleetDepNode) {
        if (t.checked) local.deployForm.targetNodeIds.add(t.dataset.fleetDepNode);
        else local.deployForm.targetNodeIds.delete(t.dataset.fleetDepNode);
        render();
      } else if (t.id === 'fleet-set-enabled') {
        local.settingsForm.enabled = Boolean(t.checked);
        local.settingsFormDirty = true;
      } else if (t.id === 'fleet-set-role') {
        local.settingsForm.role = t.value;
        local.settingsFormDirty = true;
      } else if (t.id === 'fleet-pol-action') {
        local.policyForm.actionId = t.value;
      } else if (t.id === 'fleet-pol-risk') {
        local.policyForm.risk = t.value;
        if (t.value === 'caution' || t.value === 'destructive') {
          local.policyForm.requiresHumanApproval = true;
        }
        render();
      } else if (t.id === 'fleet-pol-approval') {
        const risk = String(local.policyForm.risk || 'safe').toLowerCase();
        local.policyForm.requiresHumanApproval = (risk === 'caution' || risk === 'destructive') ? true : Boolean(t.checked);
      } else if (t.id === 'fleet-pol-enabled') {
        local.policyForm.enabled = Boolean(t.checked);
      }
    });

    local.root.addEventListener('click', (ev) => {
      const tabBtn = ev.target.closest('[data-fleet-tab]');
      if (tabBtn) {
        local.activeTab = tabBtn.dataset.fleetTab;
        render();
        return;
      }

      const jumpJobBtn = ev.target.closest('[data-fleet-jump-job]');
      if (jumpJobBtn) {
        local.selectedJobId = jumpJobBtn.dataset.fleetJumpJob;
        local.activeTab = 'deployments';
        render();
        return;
      }

      const openPathBtn = ev.target.closest('[data-fleet-open-path]');
      if (openPathBtn) {
        const api = getApi();
        const p = openPathBtn.dataset.fleetOpenPath;
        if (p && api && api.system && typeof api.system.openPath === 'function') {
          api.system.openPath(p);
        }
        return;
      }

      const approveBtn = ev.target.closest('[data-fleet-approve-job]');
      if (approveBtn && !approveBtn.disabled) {
        handleApproveJob(approveBtn.dataset.fleetApproveJob, approveBtn.dataset.fleetApproveLabel || 'SINGLE');
        return;
      }

      const cancelBtn = ev.target.closest('[data-fleet-cancel-job]');
      if (cancelBtn && !cancelBtn.disabled) {
        handleCancelJob(cancelBtn.dataset.fleetCancelJob);
        return;
      }

      const viewJobBtn = ev.target.closest('[data-fleet-view-job]');
      if (viewJobBtn) {
        const jid = viewJobBtn.dataset.fleetViewJob;
        local.selectedJobId = local.selectedJobId === jid ? null : jid;
        render();
        return;
      }

      const actionBtn = ev.target.closest('[data-fleet-action]');
      if (actionBtn && !actionBtn.disabled) {
        const act = actionBtn.dataset.fleetAction;
        if (act === 'refresh-all' || act === 'refresh-devices' || act === 'refresh-jobs') refreshAll();
        else if (act === 'sync-devices') handleSyncDevices();
        else if (act === 'run-diag') handleRunDiag();
        else if (act === 'export-comparison') handleExportComparison();
        else if (act === 'create-deploy') handleCreateDeployment();
        else if (act === 'save-settings') handleSaveSettings();
        else if (act === 'test-conn') handleTestConnection();
        else if (act === 'save-creds') handleSaveCredentials();
        else if (act === 'clear-creds') handleClearCredentials();
        else if (act === 'save-policy') handleSavePolicy();
        else if (act === 'close-job-details') { local.selectedJobId = null; render(); }
      }
    });
  }

  function mount(ctx) {
    local.ctx = ctx || local.ctx;
    local.root = document.getElementById('screen-fleet');
    if (!local.root) return;
    if (!local.mounted) {
      bindEvents();
      local.mounted = true;
    }
    render();
  }

  function onShow(ctx) {
    local.ctx = ctx || local.ctx;
    if (!local.mounted) {
      mount(local.ctx);
    }
    if (!local.loaded) {
      refreshAll({ resetSettingsForm: true });
    } else {
      render();
    }
  }

  function onProgress(_data) {
    // Fleet operations report final per-node outcomes in structured job results.
  }

  window.ITToolkitScreens = window.ITToolkitScreens || {};
  window.ITToolkitScreens.fleet = {
    mount,
    onShow,
    onProgress,
  };
})();
