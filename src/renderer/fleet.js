'use strict';

(function () {
  const flState = { tab: 'dashboard', deps: null };
  const el = (id) => document.getElementById(id);
  const esc = (v) => (flState.deps?.escapeHtml ? flState.deps.escapeHtml(v) : String(v ?? ''));
  const toast = (m, k) => flState.deps?.showToast?.(m, k);

  async function refresh() {
    const [cfg, dash, devices, jobs] = await Promise.all([
      window.ittoolkit.fleet.getConfig(),
      window.ittoolkit.fleet.dashboard(),
      window.ittoolkit.fleet.listDevices(),
      window.ittoolkit.fleet.listJobs(),
    ]);
    const body = el('fleet-body');
    if (!body) return;
    body.innerHTML = `
      <div class="callout info" style="margin-bottom:10px;">
        <div><b>OPTIONAL FLEET MODE (MESHCENTRAL):</b> Standalone IT Toolkit never requires a server. Configure MeshCentral only for authorized fleet management. Secrets are stored via Windows DPAPI, never in plain settings.</div>
        <span class="badge ${cfg.enabled ? 'success' : 'info'}">${cfg.enabled ? 'ENABLED' : 'STANDALONE ONLY'}</span>
      </div>
      <div class="kv-grid" style="margin-bottom:12px;">
        <div><div class="kv-label">Role</div><div class="kv-value mono">${esc(cfg.role)}</div></div>
        <div><div class="kv-label">Devices</div><div class="kv-value mono">${dash.totalDevices} (${dash.online} online / ${dash.offline} offline)</div></div>
        <div><div class="kv-label">Stale Alerts</div><div class="kv-value mono">${dash.staleAlerts.length}</div></div>
        <div><div class="kv-label">Failed Jobs</div><div class="kv-value mono">${dash.failedDeploymentAlerts.length}</div></div>
      </div>
      <div class="net-form-row" style="margin-bottom:12px;">
        <label class="mono">Server URL <input id="fl-url" type="text" placeholder="https://mesh.example.org" value="${esc(cfg.serverUrl || '')}" /></label>
        <label class="mono">Role <select id="fl-role"><option value="viewer" ${cfg.role === 'viewer' ? 'selected' : ''}>viewer</option><option value="operator" ${cfg.role === 'operator' ? 'selected' : ''}>operator</option><option value="admin" ${cfg.role === 'admin' ? 'selected' : ''}>admin</option></select></label>
        <label class="mono"><input id="fl-enabled" type="checkbox" ${cfg.enabled ? 'checked' : ''} /> Enable Fleet</label>
        <button id="btn-fl-save" class="retro-btn compact primary">[ SAVE CONFIG ]</button>
        <button id="btn-fl-sync" class="retro-btn compact">[ SYNC INVENTORY ]</button>
      </div>
      <h3>ENDPOINTS (${devices.length})</h3>
      ${devices.length ? `<table class="retro-table" style="margin-bottom:12px;"><thead><tr><th>Name</th><th>Group</th><th>Status</th><th>OS</th><th>Last Seen</th></tr></thead><tbody>${
        devices.map((d) => `<tr><td>${esc(d.name)}</td><td>${esc(d.group)}</td><td>${d.deleted ? 'DELETED' : (d.online ? 'ONLINE' : 'OFFLINE')}</td><td>${esc(d.os)}</td><td class="cell-mono">${esc(d.lastSeen)}</td></tr>`).join('')
      }</tbody></table>` : '<div class="empty-inline mono" style="margin-bottom:12px;">No fleet endpoints synchronized.</div>'}
      <h3>RECENT JOBS (${jobs.length})</h3>
      ${jobs.length ? `<table class="retro-table"><thead><tr><th>Job ID</th><th>Type</th><th>Action</th><th>Status</th><th>Targets</th></tr></thead><tbody>${
        jobs.slice(0, 20).map((j) => `<tr><td class="cell-mono">${esc(j.jobId)}</td><td>${esc(j.type)}</td><td class="cell-mono">${esc(j.actionId)}</td><td>${esc(j.status)}</td><td class="cell-mono">${(j.targetIds || []).length}</td></tr>`).join('')
      }</tbody></table>` : '<div class="empty-inline mono">No remote jobs recorded.</div>'}`;

    el('btn-fl-save').onclick = async () => {
      try {
        await window.ittoolkit.fleet.saveConfig({
          serverUrl: el('fl-url').value.trim(),
          role: el('fl-role').value,
          enabled: el('fl-enabled').checked,
        });
        toast('Fleet config saved', 'success');
        refresh();
      } catch (e) { toast(`Fleet config error: ${e.message || e}`, 'error'); }
    };
    el('btn-fl-sync').onclick = async () => {
      try {
        const res = await window.ittoolkit.fleet.syncInventory();
        toast(`Synced ${res.syncedCount} device(s)`, 'success');
        refresh();
      } catch (e) { toast(`Sync unavailable: ${e.message || e}`, 'warning'); }
    };
  }

  window.FleetUI = { init: (deps) => { flState.deps = deps; }, onActivate: refresh };
})();
