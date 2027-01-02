(() => {
  'use strict';

  const FLEET_TABS = [
    { id: 'console', label: 'JARVIS Console' },
    { id: 'overview', label: 'Overview' },
    { id: 'devices', label: 'Devices' },
    { id: 'diagnostics', label: 'Diagnostics' },
    { id: 'deployments', label: 'Deployments' },
    { id: 'settings', label: 'Settings' },
  ];

  const DEFAULT_FC_TABS = ['power', 'message', 'run', 'files', 'quick', 'remote', 'info', 'manage'];

  const FC_TAB_LABELS = {
    power: 'Power',
    message: 'Message',
    run: 'Run',
    files: 'Files',
    quick: 'Quick',
    remote: 'Remote',
    info: 'Info',
    manage: 'Manage',
    admin: 'Admin',
  };

  const FC_TARGET_MODE_LABELS = {
    single: 'Single PC (exactly 1 selected)',
    many: 'Multi-PC (1 or more selected)',
    group: 'Lab / Group (select lab or PCs in lab)',
    device_or_none: 'Single PC or Server (0 or 1 selected)',
    none: 'Server command (no PC target needed)',
  };

  const FC_QUICK_WEB_SECTIONS = [
    { section: 'desktop', label: 'OPEN WEB: DESKTOP' },
    { section: 'terminal', label: 'TERMINAL' },
    { section: 'files', label: 'FILES' },
    { section: 'details', label: 'DETAILS' },
    { section: 'events', label: 'EVENTS' },
    { section: 'console', label: 'CONSOLE' },
  ];

  const MAX_LIVE_EVENTS = 200;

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
    activeTab: 'console',
    busy: false,
    busyCount: 0,
    fc: {
      loaded: false,
      subscribedLive: false,
      subscribedStatus: false,
      unsubLive: null,
      unsubStatus: null,
      status: {
        signedIn: false,
        locked: true,
        lockReason: 'locked',
        username: '',
        isAdmin: false,
        serverUrl: '',
        pinnedFingerprint: '',
        hasEphemeralToken: false,
        inactivityLockMinutes: 10,
        inactivityRemainingMs: 0,
        dryRun: true,
        liveEventsActive: false,
        lastFetchedAt: null,
      },
      serverUrl: '',
      serverUrlDirty: false,
      lockDeadlineMs: 0,
      countdownTimer: null,
      tree: {
        fetchedAt: null,
        labs: [],
        totals: { labs: 0, devices: 0, online: 0, offline: 0, amt: 0 },
      },
      search: '',
      filter: 'all',
      collapsedLabs: new Set(),
      selectedDeviceIds: new Set(),
      selectedLabIds: new Set(),
      actionTabs: DEFAULT_FC_TABS.slice(),
      actions: [],
      activeTab: 'power',
      selectedActionId: '',
      formValues: {},
      previewResult: null,
      activeBatch: null,
      rightSubTab: 'none',
      liveEventFilter: '',
      liveEvents: [],
      auditEntries: [],
      auditLoaded: false,
    },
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

  function getFleetCtrlApi() {
    const api = getApi();
    return (api && api.fleetCtrl) ? api.fleetCtrl : null;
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

  /* ── JARVIS 3-Pane Fleet Console (MeshCentral 1.1.57) ──────────────────── */

  function formatMmSs(ms) {
    const totalSec = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
    const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const ss = String(totalSec % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  function formatShortTime(iso) {
    if (!iso) return '-';
    const s = String(iso);
    if (s.includes('T')) return s.slice(11, 19);
    return s;
  }

  function fcLevelClass(level) {
    const l = String(level || 'A').trim().toUpperCase();
    if (l === 'D') return 'fleet-level-d';
    if (l === 'C') return 'fleet-level-c';
    if (l === 'B') return 'fleet-level-b';
    return 'fleet-level-a';
  }

  function fcResultStateClass(state) {
    const s = String(state || 'pending').trim().toLowerCase();
    if (s === 'sent') return 'fleet-state-sent';
    if (s === 'succeeded') return 'fleet-state-succeeded';
    if (s === 'failed') return 'fleet-state-failed';
    if (s === 'offline') return 'fleet-state-offline';
    if (s === 'timed out' || s === 'timeout') return 'fleet-state-timeout';
    if (s === 'running') return 'fleet-state-running';
    return 'fleet-state-pending';
  }

  function getFcDeviceMap() {
    const map = new Map();
    const labs = (local.fc.tree && Array.isArray(local.fc.tree.labs)) ? local.fc.tree.labs : [];
    for (const lab of labs) {
      if (!lab) continue;
      const devs = Array.isArray(lab.devices) ? lab.devices : [];
      for (const dev of devs) {
        if (dev && dev.id) map.set(dev.id, { device: dev, lab });
      }
    }
    return map;
  }

  function getFcLabMap() {
    const map = new Map();
    const labs = (local.fc.tree && Array.isArray(local.fc.tree.labs)) ? local.fc.tree.labs : [];
    for (const lab of labs) {
      if (lab && lab.id) map.set(lab.id, lab);
    }
    return map;
  }

  function pruneFcSelections() {
    const devMap = getFcDeviceMap();
    const labMap = getFcLabMap();
    for (const id of Array.from(local.fc.selectedDeviceIds)) {
      if (!devMap.has(id)) local.fc.selectedDeviceIds.delete(id);
    }
    for (const id of Array.from(local.fc.selectedLabIds)) {
      if (!labMap.has(id)) local.fc.selectedLabIds.delete(id);
    }
  }

  function getFilteredFcTree() {
    const labs = (local.fc.tree && Array.isArray(local.fc.tree.labs)) ? local.fc.tree.labs : [];
    const q = String(local.fc.search || '').trim().toLowerCase();
    const flt = String(local.fc.filter || 'all').toLowerCase();
    const hideEmpty = Boolean(q) || flt !== 'all';
    const out = [];

    for (const lab of labs) {
      if (!lab) continue;
      const allDevs = Array.isArray(lab.devices) ? lab.devices : [];
      const matched = allDevs.filter((d) => {
        if (!d) return false;
        if (flt === 'online' && !d.online) return false;
        if (flt === 'offline' && d.online) return false;
        if (flt === 'amt' && !d.amt) return false;
        if (q) {
          const hay = [
            d.name || '',
            d.ip || '',
            d.osdesc || '',
            lab.name || '',
            d.desc || '',
            Array.isArray(d.tags) ? d.tags.join(' ') : '',
            Array.isArray(d.users) ? d.users.join(' ') : '',
          ].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      if (hideEmpty && matched.length === 0) continue;
      let onlineCount = 0;
      for (const d of allDevs) {
        if (d && d.online) onlineCount += 1;
      }
      out.push({
        id: lab.id,
        name: lab.name || lab.id,
        totalAll: allDevs.length,
        onlineAll: onlineCount,
        devices: matched,
      });
    }
    return out;
  }

  function getFcVisibleActionTabs() {
    const isAdmin = Boolean(local.fc.status && local.fc.status.isAdmin === true);
    const raw = Array.isArray(local.fc.actionTabs) && local.fc.actionTabs.length
      ? local.fc.actionTabs
      : DEFAULT_FC_TABS;
    return raw.filter((t) => t !== 'admin' || isAdmin);
  }

  function getFcActionsForTab(tabId) {
    const isAdmin = Boolean(local.fc.status && local.fc.status.isAdmin === true);
    return (Array.isArray(local.fc.actions) ? local.fc.actions : []).filter((a) => {
      if (!a || a.tab !== tabId) return false;
      if (a.adminOnly && !isAdmin) return false;
      return true;
    });
  }

  function getFcSelectedAction() {
    const isAdmin = Boolean(local.fc.status && local.fc.status.isAdmin === true);
    const found = (Array.isArray(local.fc.actions) ? local.fc.actions : []).find(
      (a) => a && a.id === local.fc.selectedActionId
    );
    if (!found) return null;
    if (found.adminOnly && !isAdmin) return null;
    return found;
  }

  function initFcFormDefaults(action) {
    const next = {};
    const fields = (action && Array.isArray(action.fields)) ? action.fields : [];
    for (const f of fields) {
      if (!f || !f.name) continue;
      if (f.type === 'password' || f.sensitive) {
        next[f.name] = '';
      } else if (f.type === 'checkbox') {
        next[f.name] = Boolean(f.default === true);
      } else if (f.default !== undefined && f.default !== null) {
        next[f.name] = String(f.default);
      } else {
        next[f.name] = '';
      }
    }
    local.fc.formValues = next;
  }

  function scrubFcSensitiveFields(action, formObj) {
    const fields = (action && Array.isArray(action.fields)) ? action.fields : [];
    for (const f of fields) {
      if (!f || !f.name) continue;
      if (f.type === 'password' || f.sensitive) {
        if (formObj) formObj[f.name] = '';
        if (local.fc.formValues) local.fc.formValues[f.name] = '';
        if (local.root) {
          const inputs = local.root.querySelectorAll('input[type="password"][data-fc-field]');
          inputs.forEach((el) => {
            if (el.dataset && el.dataset.fcField === f.name) el.value = '';
          });
        }
      }
    }
  }

  function resolveFcTargets(action) {
    const mode = action ? action.targetMode : 'many';
    const devMap = getFcDeviceMap();
    const labMap = getFcLabMap();

    if (mode === 'none') {
      return { targetIds: [], targetNames: {}, error: '' };
    }
    if (mode === 'group') {
      const labIds = [];
      const seen = new Set();
      for (const lid of local.fc.selectedLabIds) {
        if (labMap.has(lid) && !seen.has(lid)) {
          seen.add(lid);
          labIds.push(lid);
        }
      }
      if (!labIds.length) {
        for (const devId of local.fc.selectedDeviceIds) {
          const entry = devMap.get(devId);
          const lid = entry ? entry.lab.id : '';
          if (lid && !seen.has(lid)) {
            seen.add(lid);
            labIds.push(lid);
          }
        }
      }
      const targetNames = {};
      for (const lid of labIds) {
        const lab = labMap.get(lid);
        targetNames[lid] = lab ? lab.name : lid;
      }
      return {
        targetIds: labIds,
        targetNames,
        error: labIds.length < 1 ? 'Select at least 1 Lab (or PC inside a Lab).' : '',
      };
    }

    const devIds = Array.from(local.fc.selectedDeviceIds).filter((id) => devMap.has(id));
    const targetNames = {};
    for (const id of devIds) {
      const entry = devMap.get(id);
      targetNames[id] = entry ? entry.device.name : id;
    }

    if (mode === 'single') {
      return {
        targetIds: devIds,
        targetNames,
        error: devIds.length !== 1 ? 'Select exactly 1 PC for this action.' : '',
      };
    }
    if (mode === 'device_or_none') {
      return {
        targetIds: devIds,
        targetNames,
        error: devIds.length > 1 ? 'Select 0 or 1 PC for this action.' : '',
      };
    }
    return {
      targetIds: devIds,
      targetNames,
      error: devIds.length < 1 ? 'Select at least 1 PC.' : '',
    };
  }

  function computeLocalExpectedConfirm(action, targetIds, targetNames, formValues) {
    if (targetIds.length > 1) return 'ALL SELECTED';
    if (targetIds.length === 1) {
      const id = targetIds[0];
      const mapped = targetNames && typeof targetNames === 'object' ? targetNames[id] : '';
      return String(mapped || '').trim() || id;
    }
    const f = formValues || {};
    const candidate = f.name || f.user || f.userid || f.groupid || f.id || f.devicename
      || (action.id === 'login_tokens' ? (f.mode || 'list') : '')
      || (action.id === 'broadcast' ? 'BROADCAST' : '');
    return String(candidate || '').trim() || action.id;
  }

  function stopFcCountdown() {
    if (local.fc.countdownTimer) {
      clearInterval(local.fc.countdownTimer);
      local.fc.countdownTimer = null;
    }
  }

  function updateFcCountdownEl() {
    if (!local.root) return;
    const el = local.root.querySelector('#fc-lock-countdown');
    if (!el) return;
    const rem = Math.max(0, local.fc.lockDeadlineMs - Date.now());
    el.textContent = `LOCK IN ${formatMmSs(rem)}`;
    if (rem <= 0) {
      stopFcCountdown();
    }
  }

  function startFcCountdown(remainingMs) {
    stopFcCountdown();
    const safeMs = Number(remainingMs);
    const defaultMs = Number((local.fc.status && local.fc.status.inactivityLockMinutes) || 10) * 60000;
    const dur = (Number.isFinite(safeMs) && safeMs > 0) ? safeMs : defaultMs;
    local.fc.lockDeadlineMs = Date.now() + dur;
    updateFcCountdownEl();
    local.fc.countdownTimer = setInterval(updateFcCountdownEl, 1000);
    if (local.fc.countdownTimer && typeof local.fc.countdownTimer.unref === 'function') {
      local.fc.countdownTimer.unref();
    }
  }

  function applyFcStatus(nextStatus) {
    if (!nextStatus || typeof nextStatus !== 'object') return;
    const prevAdmin = Boolean(local.fc.status && local.fc.status.isAdmin);
    const prevSignedIn = Boolean(local.fc.status && local.fc.status.signedIn);
    local.fc.status = {
      ...local.fc.status,
      ...nextStatus,
      signedIn: Boolean(nextStatus.signedIn === true),
      locked: nextStatus.signedIn === true ? false : true,
      isAdmin: nextStatus.signedIn === true ? Boolean(nextStatus.isAdmin === true) : false,
      dryRun: typeof nextStatus.dryRun === 'boolean' ? nextStatus.dryRun : Boolean(local.fc.status.dryRun),
    };
    if (!local.fc.serverUrlDirty && typeof local.fc.status.serverUrl === 'string' && local.fc.status.serverUrl) {
      local.fc.serverUrl = local.fc.status.serverUrl;
    }

    if (local.fc.status.signedIn) {
      const remMs = Number(local.fc.status.inactivityRemainingMs);
      startFcCountdown(Number.isFinite(remMs) && remMs > 0 ? remMs : undefined);
    } else {
      stopFcCountdown();
      local.fc.lockDeadlineMs = 0;
      local.fc.status.liveEventsActive = false;
      scrubFcSensitiveFields(getFcSelectedAction(), null);
      if (prevSignedIn) {
        local.fc.tree = {
          fetchedAt: null,
          labs: [],
          totals: { labs: 0, devices: 0, online: 0, offline: 0, amt: 0 },
        };
        local.fc.selectedDeviceIds.clear();
        local.fc.selectedLabIds.clear();
        local.fc.previewResult = null;
      }
      if (local.fc.activeTab === 'admin') {
        local.fc.activeTab = 'power';
        local.fc.selectedActionId = '';
        local.fc.formValues = {};
      }
    }

    if (prevAdmin !== local.fc.status.isAdmin || prevSignedIn !== local.fc.status.signedIn) {
      if (local.fc.activeTab === 'admin' && !local.fc.status.isAdmin) {
        local.fc.activeTab = 'power';
        local.fc.selectedActionId = '';
        local.fc.formValues = {};
      }
      if (local.mounted) {
        void loadFcActions();
      }
    }
  }

  function appendFcLiveEvent(evt) {
    if (!evt || typeof evt !== 'object') return;
    local.fc.liveEvents.push({
      ts: evt.ts || new Date().toISOString(),
      line: evt.line !== undefined ? String(evt.line) : '',
      error: evt.error !== undefined ? String(evt.error) : '',
    });
    if (local.fc.liveEvents.length > MAX_LIVE_EVENTS) {
      local.fc.liveEvents.splice(0, local.fc.liveEvents.length - MAX_LIVE_EVENTS);
    }
    if (local.activeTab === 'console' && local.root) {
      const evTabBtn = local.root.querySelector('[data-fc-right-tab="events"]');
      if (evTabBtn) evTabBtn.textContent = `[ LIVE EVENTS (${local.fc.liveEvents.length}) ]`;
      if (local.fc.rightSubTab === 'events') {
        const box = local.root.querySelector('.fleet-events-box');
        if (box) {
          box.innerHTML = renderFcLiveEventsInnerHtml();
          box.scrollTop = box.scrollHeight;
        }
      }
    }
  }

  function ensureFcSubscribed() {
    const fcApi = getFleetCtrlApi();
    if (!fcApi) return;
    if (!local.fc.subscribedLive && typeof fcApi.onLiveEvent === 'function') {
      const unsub = fcApi.onLiveEvent((evt) => {
        appendFcLiveEvent(evt);
      });
      local.fc.unsubLive = typeof unsub === 'function' ? unsub : null;
      local.fc.subscribedLive = true;
    }
    if (!local.fc.subscribedStatus && typeof fcApi.onStatusChanged === 'function') {
      const unsub = fcApi.onStatusChanged((status) => {
        applyFcStatus(status);
        if (local.activeTab === 'console') render();
      });
      local.fc.unsubStatus = typeof unsub === 'function' ? unsub : null;
      local.fc.subscribedStatus = true;
    }
  }

  function syncLabCheckboxStates() {
    if (!local.root || local.activeTab !== 'console') return;
    const filteredLabs = getFilteredFcTree();
    const labById = new Map(filteredLabs.map((l) => [l.id, l]));
    local.root.querySelectorAll('[data-fc-lab-check]').forEach((cb) => {
      const lid = cb.dataset.fcLabCheck;
      const lab = labById.get(lid);
      if (!lab || lab.devices.length === 0) {
        cb.checked = local.fc.selectedLabIds.has(lid);
        cb.indeterminate = false;
        return;
      }
      let selCount = 0;
      for (const d of lab.devices) {
        if (local.fc.selectedDeviceIds.has(d.id)) selCount += 1;
      }
      cb.checked = selCount === lab.devices.length;
      cb.indeterminate = selCount > 0 && selCount < lab.devices.length;
    });
  }

  function updateFcSelectionCounters() {
    if (!local.root || local.activeTab !== 'console') return;
    const selEl = local.root.querySelector('#fc-sel-count');
    if (selEl) selEl.textContent = `${local.fc.selectedDeviceIds.size} SELECTED`;
    const sumEl = local.root.querySelector('#fc-target-summary');
    if (sumEl) sumEl.outerHTML = renderFcTargetSummaryHtml();
    const quickWebEl = local.root.querySelector('#fc-quick-web-bar');
    if (quickWebEl) quickWebEl.outerHTML = renderFcQuickWebHtml();
    syncLabCheckboxStates();
  }

  function renderFcTreeBodyHtml() {
    if (!local.fc.status.signedIn) {
      return '<div class="empty-inline mono">Sign in with 2FA to load live JARVIS labs &amp; PCs.</div>';
    }
    const labs = getFilteredFcTree();
    if (!labs.length) {
      const hasAny = local.fc.tree && Array.isArray(local.fc.tree.labs) && local.fc.tree.labs.length > 0;
      return `<div class="empty-inline mono">${hasAny ? 'No devices match search/filter.' : 'No labs loaded yet. Click [ REFRESH TREE ].'}</div>`;
    }
    return labs.map((lab) => {
      const collapsed = local.fc.collapsedLabs.has(lab.id);
      return `
        <div class="fleet-tree-lab">
          <div class="fleet-tree-lab-head">
            <button type="button" class="retro-btn compact fleet-tree-lab-toggle" data-fc-toggle-lab="${esc(lab.id)}" aria-label="Toggle lab">${collapsed ? '+' : '-'}</button>
            <input type="checkbox" data-fc-lab-check="${esc(lab.id)}" aria-label="Select lab ${esc(lab.name)}" />
            <span class="fleet-tree-lab-name" title="${esc(lab.name)}">${esc(lab.name)}</span>
            <span class="badge mono">${esc(lab.onlineAll)}/${esc(lab.totalAll)}</span>
          </div>
          ${collapsed ? '' : `
            <div class="fleet-tree-devs">
              ${lab.devices.length ? lab.devices.map((d) => {
                const checked = local.fc.selectedDeviceIds.has(d.id);
                const metaParts = [d.ip || '', d.osdesc || ''].filter(Boolean);
                return `
                  <div class="fleet-tree-dev ${checked ? 'selected' : ''}">
                    <input type="checkbox" data-fc-dev-check="${esc(d.id)}" data-fc-dev-lab="${esc(lab.id)}" ${checked ? 'checked' : ''} aria-label="Select ${esc(d.name)}" />
                    <span class="led ${d.online ? 'success fleet-led-online' : 'fleet-led-offline'}" title="${d.online ? 'Online' : 'Offline'}"></span>
                    <div class="fleet-tree-dev-info">
                      <div class="fleet-tree-dev-name" title="${esc(d.name)}">${esc(d.name)}</div>
                      <div class="fleet-tree-dev-meta mono" title="${esc(metaParts.join(' · '))}">${esc(metaParts.join(' · ') || 'No OS/IP')}</div>
                    </div>
                    ${d.amt ? '<span class="badge info">AMT</span>' : ''}
                    <button type="button" class="retro-btn compact fleet-tree-web-btn" data-fc-open-web="${esc(d.id)}" data-fc-web-section="desktop">[ WEB ]</button>
                  </div>`;
              }).join('') : '<div class="empty-inline mono" style="padding:4px 8px;">No PCs in lab.</div>'}
            </div>`}
        </div>`;
    }).join('');
  }

  function renderFcActionFormHtml() {
    const action = getFcSelectedAction();
    if (!action) {
      return '<div class="empty-inline mono">Select an action above to configure parameters and run.</div>';
    }
    const targetInfo = resolveFcTargets(action);
    const isDryRun = Boolean(local.fc.status.dryRun);
    const fields = Array.isArray(action.fields) ? action.fields : [];
    const targetLabel = FC_TARGET_MODE_LABELS[action.targetMode] || action.targetMode || 'Any';

    return `
      <div class="fleet-act-form">
        <div class="fleet-act-form-head">
          <div>
            <h3>${esc(action.label)}</h3>
            <div class="mono muted">${esc(action.command)} &bull; ${esc(targetLabel)}</div>
          </div>
          <span class="badge ${fcLevelClass(action.level)}">LEVEL ${esc(action.level)}</span>
        </div>
        <div class="fleet-act-desc">${esc(action.description || '')}</div>
        <div class="fleet-act-hints">
          ${action.autoRetryForbidden ? '<span class="badge warning">NO AUTO-RETRY</span>' : ''}
          ${action.noProofCompletion ? '<span class="badge info">SENT = NO PROOF</span>' : ''}
          ${action.interactive ? '<span class="badge warning">INTERACTIVE</span>' : ''}
          ${action.amtOnly ? '<span class="badge info">AMT ONLY</span>' : ''}
          ${action.scriptName ? `<span class="badge">SCRIPT: ${esc(action.scriptName)}</span>` : ''}
        </div>
        ${targetInfo.error ? `<div class="callout warning" style="margin:6px 0;"><span class="mono">${esc(targetInfo.error)}</span></div>` : ''}
        ${fields.length ? `
          <div class="fleet-act-fields">
            ${fields.map((f) => {
              const fid = `fc-fld-${f.name}`;
              const val = Object.prototype.hasOwnProperty.call(local.fc.formValues, f.name)
                ? local.fc.formValues[f.name]
                : (f.default !== undefined && f.default !== null ? f.default : '');
              if (f.type === 'checkbox') {
                return `
                  <label class="fleet-act-checkbox-row" for="${esc(fid)}">
                    <input id="${esc(fid)}" type="checkbox" data-fc-field="${esc(f.name)}" ${val === true ? 'checked' : ''} />
                    <span class="mono">${esc(f.label || f.name)}</span>
                  </label>`;
              }
              if (f.type === 'textarea') {
                return `
                  <div class="fleet-act-field">
                    <label for="${esc(fid)}">${esc(f.label || f.name)}${f.required ? ' *' : ''}</label>
                    <textarea id="${esc(fid)}" rows="3" data-fc-field="${esc(f.name)}" placeholder="${esc(f.placeholder || '')}">${esc(val)}</textarea>
                  </div>`;
              }
              if (f.type === 'select') {
                const opts = Array.isArray(f.options) ? f.options : [];
                return `
                  <div class="fleet-act-field">
                    <label for="${esc(fid)}">${esc(f.label || f.name)}${f.required ? ' *' : ''}</label>
                    <select id="${esc(fid)}" data-fc-field="${esc(f.name)}">
                      ${opts.map((o) => `<option value="${esc(o)}" ${String(val) === String(o) ? 'selected' : ''}>${esc(o === '' ? '(none)' : o)}</option>`).join('')}
                    </select>
                  </div>`;
              }
              const inputType = f.type === 'number'
                ? 'number'
                : (f.type === 'password' || f.sensitive)
                  ? 'password'
                  : f.type === 'url'
                    ? 'url'
                    : 'text';
              const minAttr = (f.type === 'number' && f.min !== undefined) ? ` min="${esc(f.min)}"` : '';
              const maxAttr = (f.type === 'number' && f.max !== undefined) ? ` max="${esc(f.max)}"` : '';
              const acAttr = inputType === 'password' ? ' autocomplete="off"' : '';
              return `
                <div class="fleet-act-field">
                  <label for="${esc(fid)}">${esc(f.label || f.name)}${f.required ? ' *' : ''}</label>
                  <input id="${esc(fid)}" type="${inputType}" data-fc-field="${esc(f.name)}" value="${inputType === 'password' ? '' : esc(val)}" placeholder="${esc(f.placeholder || '')}"${minAttr}${maxAttr}${acAttr} />
                </div>`;
            }).join('')}
          </div>` : '<div class="mono muted" style="margin:6px 0;">No additional parameters required.</div>'}
        <div class="inline-actions" style="margin-top:10px;">
          <button type="button" class="retro-btn" data-fc-action="preview-action" ${local.busy ? 'disabled' : ''}>[ PREVIEW DRY-RUN ]</button>
          <button type="button" class="retro-btn ${isDryRun ? 'primary' : (action.level === 'D' || action.level === 'C' ? 'danger' : 'primary')}" data-fc-action="run-action" ${local.busy ? 'disabled' : ''}>[ ${isDryRun ? 'DRY-RUN PREVIEW' : 'RUN ACTION'} ]</button>
        </div>
      </div>`;
  }

  function renderFcQuickWebHtml() {
    const devMap = getFcDeviceMap();
    const selIds = Array.from(local.fc.selectedDeviceIds).filter((id) => devMap.has(id));
    const singleDev = selIds.length === 1 ? devMap.get(selIds[0]).device : null;
    return `
      <div class="fleet-quick-web" id="fc-quick-web-bar">
        <div class="kv-label">WEB UI SHORTCUTS ${singleDev ? `&mdash; ${esc(singleDev.name)}` : '(select exactly 1 PC)'}</div>
        <div class="inline-actions" style="margin-top:6px;">
          ${FC_QUICK_WEB_SECTIONS.map((item) => `
            <button type="button" class="retro-btn compact" data-fc-open-web="${singleDev ? esc(singleDev.id) : ''}" data-fc-web-section="${esc(item.section)}" ${singleDev ? '' : 'disabled'}>[ ${esc(item.label)} ]</button>
          `).join('')}
        </div>
      </div>`;
  }

  function renderFcTargetSummaryHtml() {
    const action = getFcSelectedAction();
    const targetInfo = resolveFcTargets(action);
    const names = targetInfo.targetIds.map((id) => targetInfo.targetNames[id] || id);
    const sample = names.slice(0, 5);
    const extra = Math.max(0, names.length - sample.length);
    const isDryRun = Boolean(local.fc.status.dryRun);
    const modeDesc = action && action.targetMode === 'group' ? 'lab(s)' : 'PC(s)';
    return `
      <div class="fleet-target-summary" id="fc-target-summary">
        <div class="fleet-target-summary-head">
          <b class="mono">${esc(action && action.targetMode === 'none' ? 'SERVER TARGET' : `${targetInfo.targetIds.length} ${modeDesc.toUpperCase()} SELECTED`)}</b>
          <span class="badge ${isDryRun ? 'warning fleet-dryrun-on' : 'error fleet-dryrun-off'}">${isDryRun ? 'DRY-RUN: ON' : 'LIVE MODE'}</span>
        </div>
        ${action && action.targetMode === 'none'
          ? '<div class="mono muted">Targets JARVIS server directly (no endpoint selection needed).</div>'
          : (sample.length
            ? `<div class="mono muted">${esc(sample.join(', '))}${extra > 0 ? ` (+${esc(extra)} more)` : ''}</div>`
            : '<div class="mono muted">Check PCs or Labs in the left tree.</div>')}
        ${action ? `<div class="mono" style="margin-top:4px;">Safety: <span class="badge ${fcLevelClass(action.level)}">LEVEL ${esc(action.level)}</span> ${action.level === 'A' ? 'Read-only (runs immediately)' : action.level === 'B' ? 'User-visible (target count shown)' : action.level === 'C' ? 'Disruptive (confirmation required)' : 'Destructive/Admin (typed name required)'}</div>` : ''}
      </div>`;
  }

  function renderFcPreviewHtml() {
    const p = local.fc.previewResult;
    if (!p) return '';
    const invs = Array.isArray(p.invocations) ? p.invocations : [];
    return `
      <div class="fleet-preview-box">
        <div class="fleet-batch-head">
          <b>DRY-RUN PREVIEW</b>
          <span class="badge warning">${esc(p.targetCount ?? invs.length)} TARGET(S)</span>
        </div>
        ${p.expectedConfirm ? `<div class="mono muted" style="margin-bottom:4px;">Level D confirm string: <b>${esc(p.expectedConfirm)}</b></div>` : ''}
        <div class="fleet-results-list" style="max-height:160px;">
          ${invs.map((inv) => `
            <div class="fleet-result-item">
              <div class="fleet-result-head">
                <b class="mono">${esc(inv.targetName || inv.targetId || '(server)')}</b>
                ${inv.offline ? '<span class="badge fleet-state-offline">OFFLINE</span>' : `<span class="badge ${fcResultStateClass(inv.expectState)}">${esc(inv.expectState || 'READY')}</span>`}
              </div>
              <div class="mono muted">${esc(inv.command)} ${esc(Array.isArray(inv.args) ? inv.args.join(' ') : '')}</div>
            </div>`).join('')}
        </div>
      </div>`;
  }

  function renderFcBatchHtml() {
    const b = local.fc.activeBatch;
    if (!b) {
      return `
        <div class="fleet-batch-box" id="fc-batch-section">
          <div class="empty-inline mono">No batch executed in this session yet.</div>
        </div>`;
    }
    const s = b.summary || {};
    const results = Array.isArray(b.results) ? b.results : [];
    const total = Number(s.total ?? results.length);
    const done = Number(s.Sent || 0) + Number(s.Succeeded || 0) + Number(s.Failed || 0) + Number(s.Offline || 0) + Number(s['Timed out'] || 0);
    const pct = total > 0 ? Math.round((done / total) * 100) : 100;
    const isRunning = b.status === 'running';
    const failCount = Number(s.Failed || 0) + Number(s['Timed out'] || 0);
    const canRetry = !isRunning && !b.dryRun && failCount > 0;

    return `
      <div class="fleet-batch-box" id="fc-batch-section">
        <div class="fleet-batch-head">
          <div>
            <b class="mono">${esc(b.actionLabel || b.actionId || b.command)}</b>
            <span class="badge ${b.dryRun ? 'warning' : (isRunning ? 'primary' : b.status === 'cancelled' ? 'warning' : 'success')}">${esc(b.dryRun ? 'DRY-RUN' : String(b.status || '').toUpperCase())}</span>
          </div>
          <div class="inline-actions">
            ${isRunning ? `<button type="button" class="retro-btn danger compact" data-fc-action="cancel-batch">[ CANCEL BATCH ]</button>` : ''}
            ${canRetry ? `<button type="button" class="retro-btn primary compact" data-fc-action="retry-failed" ${local.busy ? 'disabled' : ''}>[ RETRY FAILED (${esc(failCount)}) ]</button>` : ''}
          </div>
        </div>
        <div class="ascii-bar ${failCount > 0 ? 'warn' : 'ok'} fleet-batch-bar">${esc(makeAsciiBar(pct))}</div>
        <div class="fleet-batch-counts mono">
          <span class="badge fleet-state-sent">SENT: ${esc(s.Sent || 0)}</span>
          <span class="badge fleet-state-succeeded">OK: ${esc(s.Succeeded || 0)}</span>
          <span class="badge fleet-state-failed">FAIL: ${esc(s.Failed || 0)}</span>
          <span class="badge fleet-state-offline">OFF: ${esc(s.Offline || 0)}</span>
          <span class="badge fleet-state-timeout">TO: ${esc(s['Timed out'] || 0)}</span>
          <span class="muted">${esc(done)}/${esc(total)}</span>
        </div>
        <div class="fleet-results-list">
          ${results.map((r) => {
            const detailText = r.detail || '';
            const outText = r.output || (r.json ? JSON.stringify(r.json, null, 2) : '');
            const argsText = Array.isArray(r.args) ? r.args.join(' ') : '';
            const hasDetails = Boolean(detailText || outText || argsText);
            return `
              <div class="fleet-result-item">
                <div class="fleet-result-head">
                  <b class="mono">${esc(r.targetName || r.targetId || '(server)')}</b>
                  <div class="inline-actions" style="gap:6px;">
                    <span class="mono muted">${esc(r.durationMs || 0)}ms</span>
                    <span class="badge ${fcResultStateClass(r.state)}">${esc(r.state || 'Pending')}</span>
                  </div>
                </div>
                ${hasDetails ? `
                  <details class="fleet-result-details">
                    <summary class="mono">${esc(detailText ? detailText.slice(0, 72) : 'View command / output')}</summary>
                    ${argsText ? `<div class="mono muted" style="margin-top:4px;">$ ${esc(r.command)} ${esc(argsText)}</div>` : ''}
                    ${detailText ? `<pre class="fleet-result-pre mono">${esc(detailText)}</pre>` : ''}
                    ${outText && outText !== detailText ? `<pre class="fleet-result-pre mono">${esc(outText)}</pre>` : ''}
                  </details>` : ''}
              </div>`;
          }).join('')}
        </div>
      </div>`;
  }

  function renderFcLiveEventsInnerHtml() {
    if (!local.fc.liveEvents.length) {
      return '<div class="empty-inline mono">No live events received yet.</div>';
    }
    return local.fc.liveEvents.map((ev) => {
      if (ev.error) {
        return `<div class="fleet-event-line fleet-event-err mono">[${esc(formatShortTime(ev.ts))}] ERR: ${esc(ev.error)}</div>`;
      }
      return `<div class="fleet-event-line mono">[${esc(formatShortTime(ev.ts))}] ${esc(ev.line)}</div>`;
    }).join('');
  }

  function renderFcSubPanelHtml() {
    const active = local.fc.rightSubTab;
    const streamActive = Boolean(local.fc.status.liveEventsActive);
    return `
      <div class="fleet-subpanel">
        <div class="fleet-subpanel-tabs">
          <button type="button" class="retro-btn compact ${active === 'events' ? 'primary' : ''}" data-fc-right-tab="events">[ LIVE EVENTS (${local.fc.liveEvents.length}) ]</button>
          <button type="button" class="retro-btn compact ${active === 'audit' ? 'primary' : ''}" data-fc-right-tab="audit">[ AUDIT LOG (${local.fc.auditEntries.length}) ]</button>
          ${active !== 'none' ? '<button type="button" class="retro-btn compact" data-fc-right-tab="none">[ HIDE ]</button>' : ''}
        </div>
        ${active === 'events' ? `
          <div class="inline-actions" style="margin-bottom:6px;">
            <input id="fc-event-filter" type="text" placeholder="Filter (optional)..." value="${esc(local.fc.liveEventFilter)}" style="flex:1;min-width:100px;" />
            ${streamActive
              ? '<button type="button" class="retro-btn danger compact" data-fc-action="stop-events">[ STOP ]</button>'
              : `<button type="button" class="retro-btn primary compact" data-fc-action="start-events" ${!local.fc.status.signedIn ? 'disabled' : ''}>[ STREAM ]</button>`}
            <button type="button" class="retro-btn compact" data-fc-action="clear-events">[ CLEAR ]</button>
          </div>
          <div class="fleet-events-box">${renderFcLiveEventsInnerHtml()}</div>` : ''}
        ${active === 'audit' ? `
          <div class="inline-actions" style="margin-bottom:6px;">
            <button type="button" class="retro-btn compact" data-fc-action="refresh-audit" ${local.busy ? 'disabled' : ''}>[ REFRESH AUDIT ]</button>
          </div>
          <div class="fleet-audit-box">
            ${local.fc.auditEntries.length ? local.fc.auditEntries.map((e) => `
              <div class="fleet-audit-row mono">
                <div>
                  <span class="muted">${esc(formatDate(e.timestamp))}</span>
                  <b>${esc(e.account || '-')}</b>
                  <span class="badge ${fcLevelClass(e.level)}">${esc(String(e.level || 'A').toUpperCase())}</span>
                  ${e.dryRun ? '<span class="badge warning">DRY</span>' : ''}
                </div>
                <div><b>${esc(e.command || e.actionId)}</b> &mdash; ${esc(e.summary || '')}</div>
              </div>`).join('') : '<div class="empty-inline mono">No fleet audit entries yet.</div>'}
          </div>` : ''}
      </div>`;
  }

  function renderConsoleTab() {
    if (!getFleetCtrlApi()) {
      return `
        <div class="callout warning">
          <span class="mono">JARVIS Fleet Controller IPC API (<code>fleetCtrl</code>) is unavailable in this session. Existing M8 Fleet tabs and standalone IT Toolkit remain available.</span>
        </div>`;
    }
    const st = local.fc.status;
    const isSignedIn = Boolean(st.signedIn);
    const isDryRun = Boolean(st.dryRun);
    const pinned = Boolean(st.pinnedFingerprint);
    const remMs = isSignedIn ? Math.max(0, local.fc.lockDeadlineMs - Date.now()) : 0;
    const visTabs = getFcVisibleActionTabs();
    if (!visTabs.includes(local.fc.activeTab)) {
      local.fc.activeTab = visTabs[0] || 'power';
    }
    const tabActions = getFcActionsForTab(local.fc.activeTab);
    if (tabActions.length && !tabActions.some((a) => a.id === local.fc.selectedActionId)) {
      local.fc.selectedActionId = tabActions[0].id;
      initFcFormDefaults(tabActions[0]);
    }

    return `
      <div class="fleet-conn-bar">
        <div class="fleet-conn-row">
          <input id="fc-server-url" class="fleet-conn-url" type="text" placeholder="https://jarvis.campus.edu" value="${esc(local.fc.serverUrl)}" aria-label="JARVIS Server URL" />
          <span class="badge ${pinned ? 'success' : 'warning'}" title="${esc(st.pinnedFingerprint || 'No pinned certificate')}">${pinned ? 'CERT: PINNED' : 'CERT: UNPINNED'}</span>
          <button type="button" class="retro-btn compact" data-fc-action="inspect-cert" ${local.busy ? 'disabled' : ''}>[ INSPECT / PIN CERT ]</button>
          ${isSignedIn
            ? '<button type="button" class="retro-btn danger compact" data-fc-action="lock">[ LOCK NOW ]</button>'
            : `<button type="button" class="retro-btn primary compact" data-fc-action="sign-in" ${local.busy ? 'disabled' : ''}>[ SIGN IN (2FA) ]</button>`}
          <button type="button" class="retro-btn compact ${isDryRun ? 'fleet-dryrun-on' : 'danger fleet-dryrun-off'}" data-fc-action="toggle-dry-run">[ DRY-RUN: ${isDryRun ? 'ON' : 'OFF'} ]</button>
          <button type="button" class="retro-btn compact" data-fc-action="refresh-tree" ${(!isSignedIn || local.busy) ? 'disabled' : ''}>[ REFRESH TREE ]</button>
          <button type="button" class="retro-btn compact" data-fc-action="open-web-server">[ OPEN WEB UI ]</button>
        </div>
        ${isSignedIn ? `
          <div class="fleet-session-strip mono">
            <span class="badge">USER: ${esc(st.username || '-')}</span>
            <span class="badge ${st.isAdmin ? 'warning' : 'info'}">${st.isAdmin ? 'ADMIN' : 'LIMITED'}</span>
            <span class="badge ${st.hasEphemeralToken ? 'success' : 'warning'}">${st.hasEphemeralToken ? 'TOKEN: RAM' : 'SESSION: RAM'}</span>
            <span class="badge info fleet-countdown" id="fc-lock-countdown">LOCK IN ${esc(formatMmSs(remMs))}</span>
            ${st.lastFetchedAt ? `<span class="muted">Synced: ${esc(formatShortTime(st.lastFetchedAt))}</span>` : ''}
          </div>` : ''}
      </div>

      <div class="fleet-3pane">
        <div class="fleet-pane-left">
          <div class="fleet-pane-head">
            <h3>LABS &amp; PCS</h3>
            <span class="badge mono" id="fc-sel-count">${esc(local.fc.selectedDeviceIds.size)} SELECTED</span>
          </div>
          <div class="fleet-pane-body">
            <input id="fc-tree-search" type="text" placeholder="Search labs, PCs, IP, OS..." value="${esc(local.fc.search)}" aria-label="Search labs and PCs" />
            <div class="fleet-tree-filters">
              ${['all', 'online', 'offline', 'amt'].map((flt) => `
                <button type="button" class="retro-btn compact ${local.fc.filter === flt ? 'primary' : ''}" data-fc-filter="${flt}">${flt === 'amt' ? 'AMT' : flt.charAt(0).toUpperCase() + flt.slice(1)}</button>
              `).join('')}
            </div>
            <div class="inline-actions" style="margin-bottom:8px;">
              <button type="button" class="retro-btn compact" data-fc-action="select-all" ${!isSignedIn ? 'disabled' : ''}>[ SELECT ALL ]</button>
              <button type="button" class="retro-btn compact" data-fc-action="clear-selection">[ CLEAR ]</button>
            </div>
            <div class="fleet-tree-list" id="fc-tree-body">
              ${renderFcTreeBodyHtml()}
            </div>
          </div>
        </div>

        <div class="fleet-pane-middle">
          <div class="fleet-pane-head">
            <h3>ACTIONS</h3>
            <span class="badge ${isDryRun ? 'warning fleet-dryrun-on' : 'error fleet-dryrun-off'}">${isDryRun ? 'DRY-RUN' : 'LIVE'}</span>
          </div>
          <div class="fleet-pane-body">
            <div class="fleet-act-tabs">
              ${visTabs.map((t) => `
                <button type="button" class="retro-btn compact ${local.fc.activeTab === t ? 'primary' : ''}" data-fc-tab="${esc(t)}">${esc(FC_TAB_LABELS[t] || t)}</button>
              `).join('')}
            </div>
            <div class="fleet-act-list">
              ${tabActions.length ? tabActions.map((a) => `
                <button type="button" class="retro-btn fleet-act-btn ${local.fc.selectedActionId === a.id ? 'active' : ''}" data-fc-select-action="${esc(a.id)}">
                  <div class="fleet-act-btn-main">
                    <b>${esc(a.label)}</b>
                    <span class="mono muted">${esc(a.command)}${a.amtOnly ? ' · AMT' : ''}</span>
                  </div>
                  <span class="badge ${fcLevelClass(a.level)}">${esc(a.level)}</span>
                </button>
              `).join('') : '<div class="empty-inline mono">No actions available in this category.</div>'}
            </div>
            ${renderFcActionFormHtml()}
            ${renderFcQuickWebHtml()}
          </div>
        </div>

        <div class="fleet-pane-right">
          <div class="fleet-pane-head">
            <h3>QUEUE &amp; RESULTS</h3>
          </div>
          <div class="fleet-pane-body">
            ${renderFcTargetSummaryHtml()}
            ${renderFcPreviewHtml()}
            ${renderFcBatchHtml()}
            ${renderFcSubPanelHtml()}
          </div>
        </div>
      </div>`;
  }

  function updateBatchSectionDom() {
    if (!local.root || local.activeTab !== 'console') return;
    const el = local.root.querySelector('#fc-batch-section');
    if (el) {
      el.outerHTML = renderFcBatchHtml();
    }
  }

  async function refreshFcStatus() {
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.getStatus !== 'function') return;
    const status = await fcApi.getStatus();
    applyFcStatus(status);
  }

  async function loadFcActions() {
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.listActions !== 'function') return;
    const res = await fcApi.listActions();
    if (res && Array.isArray(res.tabs)) local.fc.actionTabs = res.tabs;
    if (res && Array.isArray(res.actions)) local.fc.actions = res.actions;
    const visTabs = getFcVisibleActionTabs();
    if (!visTabs.includes(local.fc.activeTab)) local.fc.activeTab = visTabs[0] || 'power';
    const tabActs = getFcActionsForTab(local.fc.activeTab);
    if (tabActs.length && !tabActs.some((a) => a.id === local.fc.selectedActionId)) {
      local.fc.selectedActionId = tabActs[0].id;
      initFcFormDefaults(tabActs[0]);
    }
    if (local.activeTab === 'console') render();
  }

  async function refreshFcInventory({ useCache = false } = {}) {
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.getInventory !== 'function') return;
    if (!local.fc.status.signedIn) return;
    setBusy(1, 'LOADING JARVIS INVENTORY');
    try {
      const tree = await fcApi.getInventory({ useCache });
      if (tree && Array.isArray(tree.labs)) {
        local.fc.tree = tree;
        local.fc.status.lastFetchedAt = tree.fetchedAt || new Date().toISOString();
        pruneFcSelections();
      }
    } catch (err) {
      toast(`Inventory fetch failed: ${err.message || err}`, 'error', 4500);
    } finally {
      setBusy(-1);
      if (local.activeTab === 'console') render();
    }
  }

  async function refreshFcAudit() {
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.listAudit !== 'function') return;
    try {
      const entries = await fcApi.listAudit(100);
      local.fc.auditEntries = Array.isArray(entries) ? entries : [];
      local.fc.auditLoaded = true;
    } catch (err) {
      toast(`Audit load failed: ${err.message || err}`, 'error');
    }
    if (local.activeTab === 'console') render();
  }

  async function refreshFcAll() {
    const fcApi = getFleetCtrlApi();
    if (!fcApi) {
      render();
      return;
    }
    setBusy(1, 'LOADING JARVIS CONSOLE');
    try {
      await refreshFcStatus();
      await loadFcActions();
      if (local.fc.status.signedIn) {
        await refreshFcInventory({ useCache: false });
      }
      local.fc.loaded = true;
    } catch (err) {
      toast(`Failed to load JARVIS console: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleFcInspectCert() {
    if (local.busyCount > 0) return;
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.inspectCert !== 'function') return;
    const url = local.fc.serverUrl.trim();
    if (!url) {
      toast('Enter a JARVIS Server URL (e.g. https://jarvis.campus.edu) first.', 'warning');
      return;
    }
    setBusy(1, 'INSPECTING TLS CERTIFICATE');
    let cert = null;
    try {
      cert = await fcApi.inspectCert(url);
    } catch (err) {
      toast(`Certificate inspect failed: ${err.message || err}`, 'error', 4500);
      return;
    } finally {
      setBusy(-1);
    }
    if (!cert || !cert.fingerprint256) {
      toast('Server did not return a valid SHA-256 certificate fingerprint.', 'error');
      return;
    }
    const fpDisplay = cert.fingerprintColon || cert.fingerprint256;
    const confirmed = await openFormModal({
      title: 'Inspect & Pin TLS Certificate',
      html: `
        <div class="callout ${cert.selfSigned ? 'warning' : 'info'}" style="margin-bottom:10px;">
          <span class="mono">Verify this SHA-256 fingerprint out-of-band before pinning. MeshCtrl will reject mismatched certificates.</span>
        </div>
        <div class="fleet-cert-grid">
          <div><div class="kv-label">Server URL</div><div class="kv-value mono">${esc(cert.serverUrl || url)}</div></div>
          <div><div class="kv-label">Trust Type</div><div><span class="badge ${cert.selfSigned ? 'warning' : 'success'}">${cert.selfSigned ? 'SELF-SIGNED' : 'CA-SIGNED'}</span></div></div>
          <div><div class="kv-label">Subject CN</div><div class="kv-value mono">${esc(cert.subjectCN || '-')}</div></div>
          <div><div class="kv-label">Issuer CN</div><div class="kv-value mono">${esc(cert.issuerCN || '-')}</div></div>
          <div><div class="kv-label">Valid From</div><div class="kv-value mono">${esc(cert.validFrom || '-')}</div></div>
          <div><div class="kv-label">Valid To</div><div class="kv-value mono">${esc(cert.validTo || '-')}</div></div>
        </div>
        <div class="form-field" style="margin-top:10px;">
          <label>SHA-256 Fingerprint</label>
          <div class="cmd-box mono fleet-cert-fp">${esc(fpDisplay)}</div>
        </div>`,
      okLabel: 'PIN FINGERPRINT',
      cancelLabel: 'CANCEL',
    });
    if (!confirmed || local.busyCount > 0) return;
    setBusy(1, 'PINNING CERTIFICATE');
    try {
      const pinned = await fcApi.pinCert(url, cert.fingerprint256);
      local.fc.serverUrlDirty = false;
      toast(`Pinned TLS fingerprint for ${(pinned && pinned.serverUrl) || url}`, 'success', 3500);
      await refreshFcStatus();
    } catch (err) {
      toast(`Pin certificate failed: ${err.message || err}`, 'error', 4500);
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleFcSignIn() {
    if (local.busyCount > 0) return;
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.signIn !== 'function') return;
    const serverUrl = local.fc.serverUrl.trim();
    if (!serverUrl) {
      toast('Enter a JARVIS Server URL and pin its certificate first.', 'warning');
      return;
    }
    let creds = null;
    try {
      creds = await openFormModal({
        title: 'Sign In to JARVIS (2FA)',
        html: `
          <div class="callout info" style="margin-bottom:10px;">
            <span class="mono">Zero secrets stored on USB &mdash; ephemeral token in RAM only.</span>
          </div>
          <div class="form-field">
            <label for="fc-login-server">Server URL</label>
            <input id="fc-login-server" type="text" value="${esc(serverUrl)}" readonly />
          </div>
          <div class="form-field">
            <label for="fc-login-user">Username</label>
            <input id="fc-login-user" type="text" autocomplete="off" placeholder="fleet-operator" />
          </div>
          <div class="form-field">
            <label for="fc-login-pass">Password</label>
            <input id="fc-login-pass" type="password" autocomplete="off" placeholder="Enter password" />
          </div>
          <div class="form-field">
            <label for="fc-login-2fa">2FA Code (TOTP, optional if not enabled)</label>
            <input id="fc-login-2fa" type="text" inputmode="numeric" autocomplete="off" placeholder="123456" />
          </div>
          <div id="fc-login-err" class="mono hidden" style="color:var(--error);margin-top:6px;"></div>`,
        okLabel: 'SIGN IN',
        cancelLabel: 'CANCEL',
        onConfirm: (root) => {
          const userEl = root.querySelector('#fc-login-user');
          const passEl = root.querySelector('#fc-login-pass');
          const totpEl = root.querySelector('#fc-login-2fa');
          const errEl = root.querySelector('#fc-login-err');
          const username = userEl ? userEl.value.trim() : '';
          const password = passEl ? passEl.value : '';
          const token2fa = totpEl ? totpEl.value.trim() : '';
          if (passEl) passEl.value = '';
          if (totpEl) totpEl.value = '';
          if (!username || !password) {
            if (errEl) {
              errEl.textContent = !username
                ? 'Username is required.'
                : 'Password is required (cleared from field for safety).';
              errEl.classList.remove('hidden');
            }
            return false;
          }
          if (userEl) userEl.value = '';
          return { username, password, token2fa };
        },
      });
    } finally {
      if (typeof document !== 'undefined') {
        const pEl = document.getElementById('fc-login-pass');
        const tEl = document.getElementById('fc-login-2fa');
        if (pEl) pEl.value = '';
        if (tEl) tEl.value = '';
      }
    }
    if (!creds || local.busyCount > 0) {
      if (creds) {
        creds.password = '';
        creds.token2fa = '';
        creds.username = '';
      }
      return;
    }

    setBusy(1, 'SIGNING IN TO JARVIS');
    try {
      const res = await fcApi.signIn({
        serverUrl,
        username: creds.username,
        password: creds.password,
        token2fa: creds.token2fa,
      });
      creds.password = '';
      creds.token2fa = '';
      creds.username = '';
      await refreshFcStatus();
      await loadFcActions();
      if (local.fc.status.signedIn) {
        await refreshFcInventory({ useCache: false });
        if (local.fc.rightSubTab === 'audit') await refreshFcAudit();
      }
      if (res && res.warning) {
        toast(res.warning, 'warning', 5500);
      } else {
        toast(`Signed in as ${local.fc.status.username || 'user'} (${local.fc.status.isAdmin ? 'ADMIN' : 'LIMITED'})`, 'success');
      }
    } catch (err) {
      toast(`Sign-in failed: ${err.message || err}`, 'error', 4500);
    } finally {
      creds.password = '';
      creds.token2fa = '';
      creds.username = '';
      setBusy(-1);
      render();
    }
  }

  async function handleFcLock() {
    if (local.busyCount > 0) return;
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.lock !== 'function') return;
    setBusy(1, 'LOCKING FLEET SESSION');
    try {
      const status = await fcApi.lock();
      applyFcStatus(status || { signedIn: false, locked: true, isAdmin: false });
      toast('JARVIS session locked and ephemeral token cleared.', 'info');
    } catch (err) {
      toast(`Lock failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleFcToggleDryRun() {
    if (local.busyCount > 0) return;
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.setDryRun !== 'function') return;
    const nextVal = !Boolean(local.fc.status.dryRun);
    if (!nextVal) {
      const ok = await confirmAction(
        'Disable Dry-Run Mode',
        'Actions will execute LIVE against selected JARVIS endpoints. Keep Dry-Run ON when previewing commands.',
        'setDryRun(false)',
        'GO LIVE',
        true
      );
      if (!ok || local.busyCount > 0) return;
    }
    setBusy(1, nextVal ? 'ENABLING DRY-RUN' : 'DISABLING DRY-RUN');
    try {
      const res = await fcApi.setDryRun(nextVal);
      local.fc.status.dryRun = (res && typeof res.dryRun === 'boolean') ? res.dryRun : nextVal;
      toast(local.fc.status.dryRun ? 'Dry-Run enabled (preview only).' : 'Dry-Run OFF — LIVE execution active!', local.fc.status.dryRun ? 'info' : 'warning', 3500);
    } catch (err) {
      toast(`Dry-Run toggle failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleFcOpenWebUi(nodeId, section) {
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.openWebUi !== 'function') {
      toast('Web UI window API is unavailable.', 'warning');
      return;
    }
    try {
      await fcApi.openWebUi({
        nodeId: nodeId || '',
        section: section || (nodeId ? 'desktop' : 'server'),
      });
    } catch (err) {
      toast(`Open Web UI failed: ${err.message || err}`, 'error', 4000);
    }
  }

  function collectFcFormValues(action) {
    const out = {};
    const fields = (action && Array.isArray(action.fields)) ? action.fields : [];
    for (const f of fields) {
      if (!f || !f.name) continue;
      if (f.type === 'checkbox') {
        out[f.name] = Boolean(local.fc.formValues[f.name] === true);
      } else {
        const raw = local.fc.formValues[f.name];
        out[f.name] = raw === undefined || raw === null ? '' : String(raw);
      }
    }
    return out;
  }

  async function handleFcPreviewAction() {
    if (local.busyCount > 0) return;
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.previewAction !== 'function') return;
    const action = getFcSelectedAction();
    if (!action) {
      toast('Select an action first.', 'warning');
      return;
    }
    const targetInfo = resolveFcTargets(action);
    if (targetInfo.error) {
      toast(targetInfo.error, 'warning');
      return;
    }
    const formValues = collectFcFormValues(action);
    scrubFcSensitiveFields(action, null);
    setBusy(1, 'PREVIEWING ACTION');
    try {
      const preview = await fcApi.previewAction({
        actionId: action.id,
        targetIds: targetInfo.targetIds,
        targetNames: targetInfo.targetNames,
        formValues,
      });
      local.fc.previewResult = preview || null;
      toast(`Preview ready for ${(preview && preview.targetCount) || targetInfo.targetIds.length} target(s).`, 'info');
    } catch (err) {
      toast(`Preview failed: ${err.message || err}`, 'error', 4500);
    } finally {
      scrubFcSensitiveFields(action, formValues);
      setBusy(-1);
      render();
    }
  }

  async function handleFcRunAction() {
    if (local.busyCount > 0) return;
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.executeAction !== 'function') return;
    const action = getFcSelectedAction();
    if (!action) {
      toast('Select an action first.', 'warning');
      return;
    }
    const isAdmin = Boolean(local.fc.status && local.fc.status.isAdmin === true);
    if (action.adminOnly && !isAdmin) {
      toast('This action requires JARVIS administrator rights.', 'error');
      return;
    }
    const isDryRun = Boolean(local.fc.status.dryRun);
    if (!isDryRun && !local.fc.status.signedIn) {
      toast('Sign in to JARVIS first before executing live actions.', 'warning');
      return;
    }
    const targetInfo = resolveFcTargets(action);
    if (targetInfo.error) {
      toast(targetInfo.error, 'warning');
      return;
    }
    const formValues = collectFcFormValues(action);
    scrubFcSensitiveFields(action, null);

    // Quick client-side required check before modals
    for (const f of (Array.isArray(action.fields) ? action.fields : [])) {
      if (f && f.required && f.type !== 'checkbox') {
        const v = String(formValues[f.name] === undefined || formValues[f.name] === null ? '' : formValues[f.name]).trim();
        if (!v) {
          scrubFcSensitiveFields(action, formValues);
          toast(`${f.label || f.name} is required.`, 'warning');
          return;
        }
      }
    }

    const targetNamesList = targetInfo.targetIds.map((id) => targetInfo.targetNames[id] || id);
    const targetSummary = action.targetMode === 'none'
      ? '(JARVIS server)'
      : targetNamesList.length <= 3
        ? targetNamesList.join(', ')
        : `${targetNamesList.length} target(s): ${targetNamesList.slice(0, 3).join(', ')}...`;

    let confirmText = '';
    try {
      if (action.level === 'C') {
        const ok = await confirmAction(
          `Level C Confirmation — ${action.label}`,
          `${action.description || action.command} Target(s): ${targetSummary}. Mode: ${isDryRun ? 'DRY-RUN (preview only)' : 'LIVE EXECUTION'}.${action.autoRetryForbidden ? ' Auto-retry disabled.' : ''}`,
          `${action.command} -> ${targetSummary}`,
          isDryRun ? 'RUN DRY-RUN' : 'EXECUTE',
          true
        );
        if (!ok) return;
      } else if (action.level === 'D') {
        let expectedConfirm = computeLocalExpectedConfirm(action, targetInfo.targetIds, targetInfo.targetNames, formValues);
        if (typeof fcApi.previewAction === 'function') {
          try {
            const preview = await fcApi.previewAction({
              actionId: action.id,
              targetIds: targetInfo.targetIds,
              targetNames: targetInfo.targetNames,
              formValues,
            });
            if (preview && typeof preview.expectedConfirm === 'string' && preview.expectedConfirm.trim()) {
              expectedConfirm = preview.expectedConfirm.trim();
            }
            local.fc.previewResult = preview || local.fc.previewResult;
          } catch (err) {
            toast(`Validation failed: ${err.message || err}`, 'error', 4500);
            return;
          }
        }
        const typed = await openFormModal({
          title: `Level D Confirmation — ${action.label}`,
          html: `
            <div class="callout error" style="margin-bottom:10px;">
              <div class="mono"><b>LEVEL D — DESTRUCTIVE / ADMINISTRATIVE ACTION</b></div>
              <div class="mono">Command: <b>${esc(action.command)}</b> &bull; Targets: <b>${esc(targetSummary)}</b> &bull; Mode: <b>${isDryRun ? 'DRY-RUN (NO LIVE CHANGE)' : 'LIVE'}</b></div>
            </div>
            <div class="form-field">
              <label for="fc-leveld-confirm">Type exactly <b class="mono">${esc(expectedConfirm)}</b> to confirm:</label>
              <input id="fc-leveld-confirm" type="text" autocomplete="off" placeholder="${esc(expectedConfirm)}" />
            </div>
            <div id="fc-leveld-err" class="mono hidden" style="color:var(--error);margin-top:6px;"></div>`,
          okLabel: isDryRun ? 'CONFIRM DRY-RUN' : 'CONFIRM & EXECUTE',
          cancelLabel: 'CANCEL',
          onRender: () => {
            const okBtn = typeof document !== 'undefined' ? document.getElementById('form-modal-ok') : null;
            if (okBtn) okBtn.className = 'retro-btn danger';
          },
          onConfirm: (root) => {
            const inputEl = root.querySelector('#fc-leveld-confirm');
            const errEl = root.querySelector('#fc-leveld-err');
            const val = inputEl ? inputEl.value.trim() : '';
            if (!val || val !== expectedConfirm) {
              if (errEl) {
                errEl.textContent = `Confirmation mismatch. Type exactly "${expectedConfirm}".`;
                errEl.classList.remove('hidden');
              }
              return false;
            }
            return val;
          },
        });
        if (!typed) return;
        confirmText = typed;
      }

      if (local.busyCount > 0) return;
      setBusy(1, `${isDryRun ? 'DRY-RUN' : 'RUNNING'} ${action.command.toUpperCase()}`);
      render();
      const batch = await fcApi.executeAction({
        actionId: action.id,
        targetIds: targetInfo.targetIds,
        targetNames: targetInfo.targetNames,
        formValues,
        confirmText,
      });
      if (batch) local.fc.activeBatch = batch;
      const s = (batch && batch.summary) || {};
      toast(
        isDryRun
          ? `Dry-run complete: ${s.total || 0} target(s) previewed.`
          : `Batch finished — OK:${s.Succeeded || 0} Sent:${s.Sent || 0} Fail:${s.Failed || 0} Off:${s.Offline || 0} TO:${s['Timed out'] || 0}`,
        (s.Failed || s['Timed out']) ? 'warning' : 'success',
        4000
      );
      if (local.fc.rightSubTab === 'audit') await refreshFcAudit();
    } catch (err) {
      toast(`Action failed: ${err.message || err}`, 'error', 4500);
    } finally {
      scrubFcSensitiveFields(action, formValues);
      setBusy(-1);
      render();
    }
  }

  async function handleFcCancelBatch() {
    const fcApi = getFleetCtrlApi();
    const b = local.fc.activeBatch;
    if (!fcApi || typeof fcApi.cancelBatch !== 'function' || !b || !b.batchId) return;
    try {
      const updated = await fcApi.cancelBatch(b.batchId);
      if (updated) local.fc.activeBatch = updated;
      toast(`Cancelled batch ${b.batchId}.`, 'warning');
      render();
    } catch (err) {
      toast(`Cancel batch failed: ${err.message || err}`, 'error');
    }
  }

  async function handleFcRetryFailed() {
    if (local.busyCount > 0) return;
    const fcApi = getFleetCtrlApi();
    const b = local.fc.activeBatch;
    if (!fcApi || typeof fcApi.retryFailed !== 'function' || !b || !b.batchId) return;
    if (b.autoRetryForbidden) {
      const ok = await confirmAction(
        'Manual Retry Failed Targets',
        `Retry failed / timed-out targets for ${b.actionLabel || b.command}? This action forbids automatic retries — confirm only if re-running is safe.`,
        `retryFailed(${b.batchId})`,
        'RETRY FAILED',
        true
      );
      if (!ok || local.busyCount > 0) return;
    }
    setBusy(1, 'RETRYING FAILED TARGETS');
    render();
    try {
      const retried = await fcApi.retryFailed(b.batchId);
      if (retried) local.fc.activeBatch = retried;
      toast('Retry batch completed.', 'info');
      if (local.fc.rightSubTab === 'audit') await refreshFcAudit();
    } catch (err) {
      toast(`Retry failed: ${err.message || err}`, 'error', 4500);
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleFcStartEvents() {
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.startLiveEvents !== 'function') return;
    try {
      await fcApi.startLiveEvents(local.fc.liveEventFilter.trim());
      local.fc.status.liveEventsActive = true;
      toast('Live event stream started.', 'info');
      render();
    } catch (err) {
      toast(`Start events failed: ${err.message || err}`, 'error', 4000);
    }
  }

  async function handleFcStopEvents() {
    const fcApi = getFleetCtrlApi();
    if (!fcApi || typeof fcApi.stopLiveEvents !== 'function') return;
    try {
      await fcApi.stopLiveEvents();
      local.fc.status.liveEventsActive = false;
      toast('Live event stream stopped.', 'info');
      render();
    } catch (err) {
      toast(`Stop events failed: ${err.message || err}`, 'error');
    }
  }

  function render() {
    if (!local.root) return;
    const hasM8 = Boolean(getFleetApi());
    const hasFc = Boolean(getFleetCtrlApi());
    if (!hasM8 && !hasFc) {
      local.root.innerHTML = `
        <div class="fleet-root">
          <div class="screen-header"><h1>FLEET &amp; MESHCENTRAL</h1></div>
          <div class="callout warning"><span class="mono">Fleet IPC API is unavailable in this session. Standalone IT Toolkit continues working offline.</span></div>
        </div>`;
      return;
    }

    let bodyHtml = '';
    if (local.activeTab === 'console') {
      bodyHtml = renderConsoleTab();
    } else if (!hasM8) {
      bodyHtml = '<div class="callout warning"><span class="mono">Legacy M8 Fleet IPC API is unavailable in this session.</span></div>';
    } else if (local.activeTab === 'overview') {
      bodyHtml = renderOverviewTab();
    } else if (local.activeTab === 'devices') {
      bodyHtml = renderDevicesTab();
    } else if (local.activeTab === 'diagnostics') {
      bodyHtml = renderDiagnosticsTab();
    } else if (local.activeTab === 'deployments') {
      bodyHtml = renderDeploymentsTab();
    } else {
      bodyHtml = renderSettingsTab();
    }

    local.root.innerHTML = `
      <div class="fleet-root">
        ${renderHeader()}
        ${bodyHtml}
      </div>`;

    if (local.activeTab === 'console') {
      syncLabCheckboxStates();
      if (local.fc.status.signedIn) updateFcCountdownEl();
    }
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
      if (!t) return;
      if (t.dataset && t.dataset.fcField) {
        if (t.type !== 'checkbox') local.fc.formValues[t.dataset.fcField] = t.value;
        return;
      }
      if (!t.id) return;
      if (t.id === 'fc-server-url') {
        local.fc.serverUrl = t.value;
        local.fc.serverUrlDirty = true;
      } else if (t.id === 'fc-tree-search') {
        local.fc.search = t.value;
        const body = local.root.querySelector('#fc-tree-body');
        if (body) body.innerHTML = renderFcTreeBodyHtml();
        syncLabCheckboxStates();
      } else if (t.id === 'fc-event-filter') {
        local.fc.liveEventFilter = t.value;
      } else if (t.id === 'fleet-device-search') {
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
      if (t.dataset && t.dataset.fcField) {
        local.fc.formValues[t.dataset.fcField] = t.type === 'checkbox' ? Boolean(t.checked) : t.value;
        return;
      }
      if (t.dataset && t.dataset.fcLabCheck) {
        const lid = t.dataset.fcLabCheck;
        const filteredLabs = getFilteredFcTree();
        const lab = filteredLabs.find((l) => l.id === lid) || getFcLabMap().get(lid);
        const devs = (lab && Array.isArray(lab.devices)) ? lab.devices : [];
        if (t.checked) {
          local.fc.selectedLabIds.add(lid);
          for (const d of devs) {
            if (d && d.id) local.fc.selectedDeviceIds.add(d.id);
          }
        } else {
          local.fc.selectedLabIds.delete(lid);
          for (const d of devs) {
            if (d && d.id) local.fc.selectedDeviceIds.delete(d.id);
          }
        }
        const body = local.root.querySelector('#fc-tree-body');
        if (body) body.innerHTML = renderFcTreeBodyHtml();
        updateFcSelectionCounters();
        return;
      }
      if (t.dataset && t.dataset.fcDevCheck) {
        const devId = t.dataset.fcDevCheck;
        const lid = t.dataset.fcDevLab || '';
        if (t.checked) {
          local.fc.selectedDeviceIds.add(devId);
        } else {
          local.fc.selectedDeviceIds.delete(devId);
          if (lid) local.fc.selectedLabIds.delete(lid);
        }
        const row = t.closest('.fleet-tree-dev');
        if (row) row.classList.toggle('selected', Boolean(t.checked));
        updateFcSelectionCounters();
        return;
      }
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
        if (local.activeTab === 'console' && !local.fc.loaded && getFleetCtrlApi()) {
          void refreshFcAll();
          return;
        }
        if (local.activeTab !== 'console' && !local.loaded && getFleetApi()) {
          void refreshAll({ resetSettingsForm: true });
          return;
        }
        render();
        return;
      }

      const fcFilterBtn = ev.target.closest('[data-fc-filter]');
      if (fcFilterBtn) {
        local.fc.filter = fcFilterBtn.dataset.fcFilter;
        render();
        return;
      }

      const fcToggleLabBtn = ev.target.closest('[data-fc-toggle-lab]');
      if (fcToggleLabBtn) {
        const lid = fcToggleLabBtn.dataset.fcToggleLab;
        if (local.fc.collapsedLabs.has(lid)) local.fc.collapsedLabs.delete(lid);
        else local.fc.collapsedLabs.add(lid);
        const body = local.root.querySelector('#fc-tree-body');
        if (body) body.innerHTML = renderFcTreeBodyHtml();
        syncLabCheckboxStates();
        return;
      }

      const fcOpenWebBtn = ev.target.closest('[data-fc-open-web]');
      if (fcOpenWebBtn && !fcOpenWebBtn.disabled) {
        const nodeId = fcOpenWebBtn.dataset.fcOpenWeb || '';
        const section = fcOpenWebBtn.dataset.fcWebSection || (nodeId ? 'desktop' : 'server');
        void handleFcOpenWebUi(nodeId, section);
        return;
      }

      const fcTabBtn = ev.target.closest('[data-fc-tab]');
      if (fcTabBtn) {
        const nextTab = fcTabBtn.dataset.fcTab;
        if (nextTab === 'admin' && local.fc.status.isAdmin !== true) return;
        const prevAct = getFcSelectedAction();
        scrubFcSensitiveFields(prevAct, null);
        local.fc.activeTab = nextTab;
        const tabActs = getFcActionsForTab(nextTab);
        local.fc.selectedActionId = tabActs.length ? tabActs[0].id : '';
        initFcFormDefaults(tabActs.length ? tabActs[0] : null);
        local.fc.previewResult = null;
        render();
        return;
      }

      const fcSelectActBtn = ev.target.closest('[data-fc-select-action]');
      if (fcSelectActBtn) {
        const prevAct = getFcSelectedAction();
        scrubFcSensitiveFields(prevAct, null);
        const aid = fcSelectActBtn.dataset.fcSelectAction;
        const actObj = (local.fc.actions || []).find((a) => a && a.id === aid) || null;
        if (actObj && actObj.adminOnly && local.fc.status.isAdmin !== true) return;
        local.fc.selectedActionId = aid;
        initFcFormDefaults(actObj);
        local.fc.previewResult = null;
        render();
        return;
      }

      const fcRightTabBtn = ev.target.closest('[data-fc-right-tab]');
      if (fcRightTabBtn) {
        const rt = fcRightTabBtn.dataset.fcRightTab;
        local.fc.rightSubTab = rt;
        if (rt === 'audit' && !local.fc.auditLoaded) {
          void refreshFcAudit();
          return;
        }
        render();
        return;
      }

      const fcActionBtn = ev.target.closest('[data-fc-action]');
      if (fcActionBtn && !fcActionBtn.disabled) {
        const act = fcActionBtn.dataset.fcAction;
        if (act === 'inspect-cert') void handleFcInspectCert();
        else if (act === 'sign-in') void handleFcSignIn();
        else if (act === 'lock') void handleFcLock();
        else if (act === 'toggle-dry-run') void handleFcToggleDryRun();
        else if (act === 'refresh-tree') void refreshFcInventory({ useCache: false });
        else if (act === 'open-web-server') void handleFcOpenWebUi('', 'server');
        else if (act === 'select-all') {
          const visLabs = getFilteredFcTree();
          for (const lab of visLabs) {
            for (const d of lab.devices) {
              if (d && d.id) local.fc.selectedDeviceIds.add(d.id);
            }
          }
          render();
        } else if (act === 'clear-selection') {
          local.fc.selectedDeviceIds.clear();
          local.fc.selectedLabIds.clear();
          render();
        } else if (act === 'preview-action') void handleFcPreviewAction();
        else if (act === 'run-action') void handleFcRunAction();
        else if (act === 'cancel-batch') void handleFcCancelBatch();
        else if (act === 'retry-failed') void handleFcRetryFailed();
        else if (act === 'start-events') void handleFcStartEvents();
        else if (act === 'stop-events') void handleFcStopEvents();
        else if (act === 'clear-events') {
          local.fc.liveEvents = [];
          render();
        } else if (act === 'refresh-audit') void refreshFcAudit();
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
    ensureFcSubscribed();
    render();
  }

  function onShow(ctx) {
    local.ctx = ctx || local.ctx;
    if (!local.mounted) {
      mount(local.ctx);
    } else {
      ensureFcSubscribed();
    }
    if (local.activeTab === 'console') {
      if (!local.fc.loaded && getFleetCtrlApi()) {
        void refreshFcAll();
      } else {
        render();
      }
      return;
    }
    if (!local.loaded && getFleetApi()) {
      void refreshAll({ resetSettingsForm: true });
    } else {
      render();
    }
  }

  function onProgress(data) {
    if (!data || typeof data !== 'object') return;
    if (data.source === 'fleet_ctrl') {
      const batch = (data.batch && typeof data.batch === 'object') ? data.batch : data;
      if (batch && batch.batchId) {
        local.fc.activeBatch = batch;
        if (local.activeTab === 'console' && local.root) {
          updateBatchSectionDom();
        }
      }
    }
  }

  window.ITToolkitScreens = window.ITToolkitScreens || {};
  window.ITToolkitScreens.fleet = {
    mount,
    onShow,
    onProgress,
  };
})();
