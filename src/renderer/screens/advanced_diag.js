(() => {
  'use strict';

  const DEFAULT_EVENT_PARAMS = {
    LogName: 'System',
    Level: 'Error,Warning',
    Hours: 72,
    Provider: '',
    EventId: 0,
    Limit: 100,
  };

  const local = {
    ctx: null,
    root: null,
    mounted: false,
    loaded: false,
    busyCount: 0,
    tools: [],
    searchDirs: [],
    catalogErrors: [],
    assets: [],
    selectedMachineId: '',
    customPaths: {},
    verifications: {},
    eventParams: { ...DEFAULT_EVENT_PARAMS },
    ramTopCount: 25,
    tcpStateFilter: 'All',
    tcpLimit: 250,
    lastResult: null,
    lastResultToolId: '',
    lastResultToolName: '',
    lastAttachInfo: null,
  };

  function getApi() {
    return (typeof window !== 'undefined' && window.ittoolkit) ? window.ittoolkit : null;
  }

  function getIntegrationsApi() {
    const api = getApi();
    return (api && api.integrations) ? api.integrations : null;
  }

  function getAssetsApi() {
    const api = getApi();
    return (api && api.assets) ? api.assets : null;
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

  function toast(msg, kind = 'info', durationMs = 3000) {
    if (local.ctx && typeof local.ctx.showToast === 'function') {
      local.ctx.showToast(msg, kind, durationMs);
    }
  }

  function setBusy(delta, label) {
    local.busyCount = Math.max(0, local.busyCount + delta);
    if (local.ctx && typeof local.ctx.setBusy === 'function') {
      local.ctx.setBusy(delta, label);
    }
  }

  function safeHttpsUrl(rawUrl) {
    const s = String(rawUrl || '').trim();
    return /^https:\/\//i.test(s) ? s : '';
  }

  function statusBadgeClass(status) {
    const s = String(status || '').trim().toLowerCase();
    if (s === 'ok' || s === 'pass' || s === 'verified') return 'success';
    if (s === 'signed' || s === 'warn' || s === 'warning' || s === 'needs_admin' || s === 'unsupported' || s === 'unverified') return 'warning';
    if (s === 'fail' || s === 'error' || s === 'invalid' || s === 'blocked') return 'error';
    return 'info';
  }

  function getCustomPathFor(tool) {
    if (Object.prototype.hasOwnProperty.call(local.customPaths, tool.id)) {
      return String(local.customPaths[tool.id] || '').trim();
    }
    return '';
  }

  function getEffectiveCandidatePath(tool) {
    return getCustomPathFor(tool) || String(tool.installedPath || '').trim();
  }

  function isLaunchAllowed(tool) {
    const ver = local.verifications[tool.id];
    if (!ver || ver.verified !== true) return false;
    if (String(ver.signatureStatus || '') !== 'Valid') return false;
    if (ver.publisherMatched === false) return false;
    const expectedPath = getEffectiveCandidatePath(tool);
    if (expectedPath && ver.path && ver.candidateKey !== expectedPath) return false;
    if (tool.expectedPublisher && !String(ver.publisher || '').toLowerCase().includes(String(tool.expectedPublisher).toLowerCase())) {
      return false;
    }
    return true;
  }

  function getTrustBadgeInfo(tool) {
    const ver = local.verifications[tool.id];
    if (ver) {
      if (ver.verified) {
        return { cls: 'success', text: `VERIFIED (${ver.trustState || 'Valid'})` };
      }
      return { cls: 'error', text: `BLOCKED (${ver.trustState || 'Invalid'})` };
    }
    if (tool.present) {
      return { cls: 'warning', text: 'UNVERIFIED' };
    }
    return { cls: '', text: 'NOT INSTALLED' };
  }

  function renderAttachBar() {
    const hasResult = Boolean(local.lastResult);
    const hasAsset = Boolean(local.selectedMachineId);
    const assets = Array.isArray(local.assets) ? local.assets : [];

    return `
      <div class="retro-card adv-attach-bar">
        <div class="retro-card-header">
          <h3>ATTACH TO MACHINE HISTORY (M6 ASSETS)</h3>
          <span class="badge ${hasResult ? 'success' : ''}">${hasResult ? `READY: ${esc(local.lastResultToolName || local.lastResultToolId)}` : 'NO RESULT YET'}</span>
        </div>
        <div class="retro-card-body">
          <div class="inline-actions" style="flex-wrap:wrap;">
            <select id="adv-asset-select" aria-label="Select M6 asset record">
              <option value="">-- Select Asset Record --</option>
              ${assets.map((a) => {
                const label = `${a.computerName || 'Unknown'} (${a.machineId})${a.assignment && a.assignment.lab ? ` · ${a.assignment.lab}` : ''}`;
                return `<option value="${esc(a.machineId)}" ${local.selectedMachineId === a.machineId ? 'selected' : ''}>${esc(label)}</option>`;
              }).join('')}
            </select>
            <button class="retro-btn compact" data-adv-action="refresh-assets" ${local.busyCount > 0 ? 'disabled' : ''}>[ REFRESH ASSETS ]</button>
            <button class="retro-btn primary" data-adv-action="attach-history" ${(!hasResult || !hasAsset || local.busyCount > 0) ? 'disabled' : ''}>[ ATTACH TO MACHINE HISTORY ]</button>
          </div>
          ${local.lastAttachInfo ? `
            <div class="callout info" style="margin-top:10px;margin-bottom:0;">
              <span class="mono">Attached <b>${esc(local.lastAttachInfo.fileName || '')}</b> to asset <b>${esc(local.lastAttachInfo.machineId || '(report only)')}</b>${local.lastAttachInfo.maintenanceAttached ? ' (maintenance record added)' : ''}${local.lastAttachInfo.maintenanceError ? ` &mdash; Warning: ${esc(local.lastAttachInfo.maintenanceError)}` : ''}.</span>
              ${local.lastAttachInfo.reportPath ? `<button class="retro-btn compact" data-adv-open-path="${esc(local.lastAttachInfo.reportPath)}">[ OPEN REPORT ]</button>` : ''}
            </div>` : ''}
        </div>
      </div>`;
  }

  function renderBuiltinParams(tool) {
    if (tool.id === 'advanced_event_correlator') {
      const p = local.eventParams;
      return `
        <div class="adv-param-grid">
          <div class="form-field">
            <label for="adv-ev-log">Log</label>
            <select id="adv-ev-log">
              <option value="System" ${p.LogName === 'System' ? 'selected' : ''}>System</option>
              <option value="Application" ${p.LogName === 'Application' ? 'selected' : ''}>Application</option>
              <option value="Setup" ${p.LogName === 'Setup' ? 'selected' : ''}>Setup</option>
            </select>
          </div>
          <div class="form-field">
            <label for="adv-ev-level">Level (comma-sep)</label>
            <input id="adv-ev-level" type="text" value="${esc(p.Level)}" placeholder="Error,Warning" />
          </div>
          <div class="form-field">
            <label for="adv-ev-hours">Hours (1-720)</label>
            <input id="adv-ev-hours" type="number" min="1" max="720" value="${esc(p.Hours)}" />
          </div>
          <div class="form-field">
            <label for="adv-ev-provider">Provider (optional)</label>
            <input id="adv-ev-provider" type="text" value="${esc(p.Provider)}" placeholder="e.g. Disk" />
          </div>
          <div class="form-field">
            <label for="adv-ev-id">Event ID (0=any)</label>
            <input id="adv-ev-id" type="number" min="0" max="999999" value="${esc(p.EventId)}" />
          </div>
          <div class="form-field">
            <label for="adv-ev-limit">Limit (1-500)</label>
            <input id="adv-ev-limit" type="number" min="1" max="500" value="${esc(p.Limit)}" />
          </div>
        </div>`;
    }

    if (tool.id === 'rammap') {
      return `
        <div class="adv-param-grid">
          <div class="form-field">
            <label for="adv-ram-top">TopCount (5-100)</label>
            <input id="adv-ram-top" type="number" min="5" max="100" value="${esc(local.ramTopCount)}" />
          </div>
        </div>`;
    }

    if (tool.id === 'tcpview') {
      return `
        <div class="adv-param-grid">
          <div class="form-field">
            <label for="adv-tcp-state">State Filter</label>
            <select id="adv-tcp-state">
              <option value="All" ${local.tcpStateFilter === 'All' ? 'selected' : ''}>All</option>
              <option value="Listening" ${local.tcpStateFilter === 'Listening' ? 'selected' : ''}>Listening</option>
              <option value="Established" ${local.tcpStateFilter === 'Established' ? 'selected' : ''}>Established</option>
            </select>
          </div>
          <div class="form-field">
            <label for="adv-tcp-limit">Limit (10-1000)</label>
            <input id="adv-tcp-limit" type="number" min="10" max="1000" value="${esc(local.tcpLimit)}" />
          </div>
        </div>`;
    }

    return '<div class="mono muted" style="margin-bottom:8px;">Read-only local inspection (no extra parameters required).</div>';
  }

  function renderBuiltinSection() {
    const builtinTools = local.tools.filter((t) => t && (t.kind === 'builtin' || t.kind === 'hybrid'));

    return `
      <section class="adv-section">
        <div class="adv-section-head">
          <h2>BUILT-IN DIAGNOSTIC TOOLS</h2>
          <span class="badge success">LOCAL &bull; READ-ONLY &bull; NO EXTERNAL BINARY REQUIRED</span>
        </div>
        <div class="adv-tools-grid">
          ${builtinTools.length ? builtinTools.map((t) => `
            <div class="retro-card adv-tool-card">
              <div class="retro-card-header">
                <h3>${esc(t.name)}</h3>
                <div class="inline-actions">
                  <span class="badge ${t.kind === 'hybrid' ? 'info' : 'success'}">${esc(t.kind === 'hybrid' ? 'HYBRID · BUILT-IN VIEW' : 'BUILT-IN')}</span>
                </div>
              </div>
              <div class="retro-card-body">
                <p class="repair-desc">${esc(t.description || '')}</p>
                <div class="adv-tool-meta mono muted">Action ID: <b>${esc(t.builtinActionId || '-')}</b></div>
                ${renderBuiltinParams(t)}
                <div class="inline-actions adv-actions" style="margin-top:10px;">
                  <button class="retro-btn primary compact" data-adv-run="${esc(t.id)}" ${local.busyCount > 0 ? 'disabled' : ''}>[ RUN TOOL ]</button>
                </div>
              </div>
            </div>`).join('') : '<div class="empty-inline mono">No built-in diagnostic tools loaded from catalog.</div>'}
        </div>
      </section>`;
  }

  function renderArrayTable(key, arr) {
    if (!Array.isArray(arr) || arr.length === 0) return '';
    const sample = arr[0];
    if (sample === null || typeof sample !== 'object') {
      return `
        <div style="margin-top:10px;">
          <div class="kv-label">${esc(key)} (${arr.length})</div>
          <div class="pre-box">${esc(arr.slice(0, 100).map((x) => String(x)).join('\n'))}</div>
        </div>`;
    }
    const cols = Array.from(new Set(arr.slice(0, 20).flatMap((row) => (row && typeof row === 'object') ? Object.keys(row) : []))).slice(0, 8);
    if (!cols.length) return '';
    const rows = arr.slice(0, 100);
    return `
      <div style="margin-top:12px;">
        <div class="kv-label" style="margin-bottom:4px;">${esc(key)} (${arr.length}${arr.length > 100 ? ', showing first 100' : ''})</div>
        <div class="table-wrap">
          <table class="retro-table">
            <thead>
              <tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>
            </thead>
            <tbody>
              ${rows.map((row) => `
                <tr>${cols.map((c) => {
                  const val = row && row[c];
                  const txt = (val === null || val === undefined)
                    ? '-'
                    : (typeof val === 'object' ? JSON.stringify(val) : String(val));
                  return `<td class="cell-mono cell-wrap">${esc(txt)}</td>`;
                }).join('')}</tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function renderResultsViewer() {
    const res = local.lastResult;
    if (!res) {
      return `
        <div class="retro-card adv-results-card">
          <div class="retro-card-header"><h3>DIAGNOSTIC RESULT VIEWER</h3><span class="badge">IDLE</span></div>
          <div class="retro-card-body"><div class="empty-inline mono">Run any built-in diagnostic tool above to inspect structured output and optionally attach it to an M6 asset record.</div></div>
        </div>`;
    }

    const status = String(res.status || (res.ok === false ? 'error' : 'ok'));
    const data = (res.data && typeof res.data === 'object') ? res.data : {};
    const messages = Array.isArray(res.messages) ? res.messages.filter(Boolean) : [];
    const scalars = Object.entries(data).filter(([_k, v]) =>
      v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
    );
    const arrays = Object.entries(data).filter(([_k, v]) => Array.isArray(v) && v.length > 0);
    let rawJson = '';
    try {
      rawJson = JSON.stringify(res, null, 2);
    } catch (_) {
      rawJson = String(res.summary || '');
    }

    return `
      <div class="retro-card adv-results-card">
        <div class="retro-card-header">
          <h3>RESULT &mdash; ${esc(local.lastResultToolName || local.lastResultToolId || 'DIAGNOSTIC')}</h3>
          <span class="badge ${statusBadgeClass(status)}">${esc(status.toUpperCase())}</span>
        </div>
        <div class="retro-card-body">
          <div class="mono" style="margin-bottom:8px;"><b>${esc(res.summary || '')}</b></div>
          ${messages.length ? `<div class="pre-box" style="margin-bottom:10px;">${esc(messages.join('\n'))}</div>` : ''}
          ${scalars.length ? `
            <div class="kv-grid adv-results-kv">
              ${scalars.map(([k, v]) => `<div><div class="kv-label">${esc(k)}</div><div class="kv-value mono">${esc(v === null ? '-' : v)}</div></div>`).join('')}
            </div>` : ''}
          ${arrays.map(([k, arr]) => renderArrayTable(k, arr)).join('')}
          <details style="margin-top:12px;">
            <summary class="mono" style="cursor:pointer;color:var(--primary);">VIEW RAW JSON</summary>
            <div class="pre-box">${esc(rawJson)}</div>
          </details>
        </div>
      </div>`;
  }

  function renderExternalSection() {
    const extTools = local.tools.filter((t) => t && (t.kind === 'external' || t.kind === 'hybrid'));

    return `
      <section class="adv-section">
        <div class="adv-section-head">
          <h2>EXTERNAL VERIFIED INTEGRATIONS</h2>
          <span class="badge warning">AUTHENTICODE VERIFIED &bull; NOT REDISTRIBUTED</span>
        </div>
        <div class="callout info adv-policy-note">
          <span class="mono">External Sysinternals utilities are <b>never bundled or redistributed</b> by IT Toolkit. Download directly from Microsoft Learn, place in portable folder (or pick path), verify Microsoft Authenticode signature, then launch.</span>
        </div>
        ${local.searchDirs.length ? `<div class="mono muted" style="margin-bottom:10px;">Search directories: ${esc(local.searchDirs.join(' | '))}</div>` : ''}
        <div class="adv-ext-grid">
          ${extTools.length ? extTools.map((t) => {
            const ver = local.verifications[t.id] || null;
            const trust = getTrustBadgeInfo(t);
            const canLaunch = isLaunchAllowed(t) && local.busyCount === 0;
            const url = safeHttpsUrl(t.sourceUrl);
            const customVal = Object.prototype.hasOwnProperty.call(local.customPaths, t.id) ? local.customPaths[t.id] : '';

            return `
              <div class="retro-card adv-ext-card">
                <div class="retro-card-header">
                  <h3>${esc(t.name)}</h3>
                  <div class="inline-actions">
                    <span class="badge ${t.kind === 'hybrid' ? 'info' : 'warning'}">${esc(String(t.kind || 'external').toUpperCase())}</span>
                    <span class="badge ${trust.cls}">${esc(trust.text)}</span>
                  </div>
                </div>
                <div class="retro-card-body">
                  <p class="repair-desc">${esc(t.description || '')}</p>
                  <div class="kv-grid adv-tool-meta" style="margin:8px 0;">
                    <div><div class="kv-label">Presence</div><div class="kv-value mono"><span class="badge ${t.present ? 'success' : ''}">${t.present ? 'INSTALLED' : 'NOT FOUND'}</span></div></div>
                    <div><div class="kv-label">Expected Publisher</div><div class="kv-value mono">${esc(t.expectedPublisher || '-')}</div></div>
                    <div><div class="kv-label">License</div><div class="kv-value mono">${esc(t.license || '-')}</div></div>
                    <div><div class="kv-label">Redistribution Policy</div><div class="kv-value mono">${esc(t.redistributionPolicy || 'Not redistributed; download from Microsoft Learn')}</div></div>
                    <div><div class="kv-label">Executable Names</div><div class="kv-value mono">${esc((t.exeNames || []).join(', ') || '-')}</div></div>
                    ${url ? `<div><div class="kv-label">Source URL</div><div class="kv-value mono"><span class="ext-link" data-adv-open-url="${esc(url)}">${esc(url)}</span></div></div>` : ''}
                  </div>
                  ${t.installedPath ? `<div class="mono muted" style="margin-bottom:6px;">Detected path: ${esc(t.installedPath)}</div>` : ''}
                  <div class="form-field">
                    <label for="adv-custom-path-${esc(t.id)}">Optional Custom .exe Path (changing resets verification)</label>
                    <input id="adv-custom-path-${esc(t.id)}" data-adv-custom-path="${esc(t.id)}" type="text" placeholder="Optional: C:\\Tools\\Sysinternals\\..." value="${esc(customVal)}" />
                  </div>
                  ${ver ? `
                    <div class="adv-trust-row callout ${ver.verified ? 'info' : 'error'}" style="margin-top:8px;margin-bottom:8px;">
                      <div class="mono">
                        <div><b>Status:</b> ${esc(ver.signatureStatus || 'Unknown')} &bull; <b>Trust:</b> ${esc(ver.trustState || 'Unknown')}</div>
                        <div><b>Publisher:</b> ${esc(ver.publisher || '(unsigned / unknown)')}</div>
                        ${ver.sha256 ? `<div style="word-break:break-all;"><b>SHA-256:</b> ${esc(ver.sha256)}</div>` : ''}
                        <div><b>Detail:</b> ${esc(ver.reason || '')}</div>
                      </div>
                    </div>` : ''}
                  <div class="inline-actions adv-actions" style="margin-top:8px;">
                    <button class="retro-btn compact" data-adv-verify="${esc(t.id)}" ${local.busyCount > 0 ? 'disabled' : ''}>[ VERIFY SIGNATURE ]</button>
                    <button class="retro-btn primary compact" data-adv-launch="${esc(t.id)}" ${canLaunch ? '' : 'disabled'} title="${canLaunch ? 'Launch verified Microsoft-signed executable' : 'Blocked until Microsoft Authenticode verification passes'}">[ LAUNCH EXTERNAL ]</button>
                  </div>
                </div>
              </div>`;
          }).join('') : '<div class="empty-inline mono">No external integration entries loaded.</div>'}
        </div>
      </section>`;
  }

  function render() {
    if (!local.root) return;
    if (!getIntegrationsApi()) {
      local.root.innerHTML = `
        <div class="adv-root">
          <div class="screen-header"><h1>ADVANCED DIAGNOSTICS</h1></div>
          <div class="callout warning"><span class="mono">Integrations IPC API is unavailable in this session.</span></div>
        </div>`;
      return;
    }

    const errorsHtml = local.catalogErrors.length
      ? `<div class="callout error"><div class="mono"><b>Catalog warnings:</b> ${esc(local.catalogErrors.join(' | '))}</div></div>`
      : '';

    local.root.innerHTML = `
      <div class="adv-root">
        <div class="screen-header">
          <div>
            <h1>ADVANCED DIAGNOSTICS</h1>
            <div class="screen-sub mono">BUILT-IN DIAGNOSTIC TOOLS &amp; VERIFIED EXTERNAL SYSINTERNALS INTEGRATIONS</div>
          </div>
          <div class="spacer"></div>
          <button class="retro-btn" data-adv-action="refresh-all" ${local.busyCount > 0 ? 'disabled' : ''}>[ REFRESH TOOLS ]</button>
        </div>
        ${errorsHtml}
        ${renderAttachBar()}
        ${renderBuiltinSection()}
        ${renderResultsViewer()}
        ${renderExternalSection()}
      </div>`;
  }

  async function refreshTools() {
    const api = getIntegrationsApi();
    if (!api) {
      render();
      return;
    }
    setBusy(1, 'LOADING DIAGNOSTIC TOOLS');
    try {
      const res = await api.listTools();
      local.tools = (res && Array.isArray(res.tools)) ? res.tools : [];
      local.searchDirs = (res && Array.isArray(res.searchDirs)) ? res.searchDirs : [];
      local.catalogErrors = (res && Array.isArray(res.errors)) ? res.errors : [];
      local.loaded = true;
    } catch (err) {
      toast(`Failed to load integrations: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function refreshAssets() {
    const assetsApi = getAssetsApi();
    if (!assetsApi || typeof assetsApi.listAssets !== 'function') {
      local.assets = [];
      render();
      return;
    }
    try {
      const list = await assetsApi.listAssets();
      local.assets = Array.isArray(list) ? list : [];
      if (local.selectedMachineId && !local.assets.some((a) => a && a.machineId === local.selectedMachineId)) {
        local.selectedMachineId = '';
      }
      if (!local.selectedMachineId && local.assets.length > 0) {
        local.selectedMachineId = String(local.assets[0].machineId || '');
      }
    } catch (err) {
      toast(`Could not load M6 assets: ${err.message || err}`, 'warning');
    }
    render();
  }

  function buildParamsForTool(toolId) {
    if (toolId === 'advanced_event_correlator') {
      return {
        LogName: local.eventParams.LogName,
        Level: local.eventParams.Level,
        Hours: Number.parseInt(local.eventParams.Hours, 10) || 72,
        Provider: String(local.eventParams.Provider || '').trim(),
        EventId: Number.parseInt(local.eventParams.EventId, 10) || 0,
        Limit: Number.parseInt(local.eventParams.Limit, 10) || 100,
      };
    }
    if (toolId === 'rammap') {
      return { TopCount: Number.parseInt(local.ramTopCount, 10) || 25 };
    }
    if (toolId === 'tcpview') {
      return {
        StateFilter: local.tcpStateFilter || 'All',
        Limit: Number.parseInt(local.tcpLimit, 10) || 250,
      };
    }
    return {};
  }

  async function handleRunBuiltin(toolId) {
    if (local.busyCount > 0) return;
    const api = getIntegrationsApi();
    if (!api) return;
    const tool = local.tools.find((t) => t && t.id === toolId);
    const label = tool ? tool.name : toolId;
    const params = buildParamsForTool(toolId);

    setBusy(1, `RUNNING ${label.toUpperCase()}`);
    render();
    try {
      const res = await api.runBuiltin(toolId, params);
      local.lastResult = res;
      local.lastResultToolId = toolId;
      local.lastResultToolName = label;
      local.lastAttachInfo = null;
      toast(res && res.summary ? res.summary : `${label} completed`, res && (res.status === 'ok' || res.ok !== false) ? 'success' : 'warning');
    } catch (err) {
      local.lastResult = { status: 'error', summary: err.message || String(err), data: {}, messages: [] };
      local.lastResultToolId = toolId;
      local.lastResultToolName = label;
      toast(`${label} failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleVerifyTool(toolId) {
    if (local.busyCount > 0) return;
    const api = getIntegrationsApi();
    if (!api) return;
    const tool = local.tools.find((t) => t && t.id === toolId);
    if (!tool) return;
    const customPath = getCustomPathFor(tool);
    const candidateKey = getEffectiveCandidatePath(tool);

    setBusy(1, `VERIFYING ${tool.name.toUpperCase()}`);
    render();
    try {
      const ver = await api.verifyTool(toolId, customPath);
      local.verifications[toolId] = { ...ver, candidateKey };
      toast(
        ver && ver.verified
          ? `${tool.name} Authenticode verified`
          : `${tool.name} verification blocked: ${(ver && ver.reason) || 'unverified'}`,
        ver && ver.verified ? 'success' : 'error',
        4000
      );
    } catch (err) {
      local.verifications[toolId] = {
        ok: false,
        verified: false,
        trustState: 'Invalid',
        signatureStatus: 'Unknown',
        reason: err.message || String(err),
        candidateKey,
      };
      toast(`Verify failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleLaunchExternal(toolId) {
    if (local.busyCount > 0) return;
    const api = getIntegrationsApi();
    if (!api) return;
    const tool = local.tools.find((t) => t && t.id === toolId);
    if (!tool) return;
    if (!isLaunchAllowed(tool)) {
      toast('Launch blocked: run [ VERIFY SIGNATURE ] and pass Microsoft Authenticode verification first.', 'error', 4000);
      return;
    }
    const customPath = getCustomPathFor(tool);
    setBusy(1, `LAUNCHING ${tool.name.toUpperCase()}`);
    render();
    try {
      const res = await api.launchExternal(toolId, customPath);
      if (res && res.launched) {
        toast(`Launched verified ${tool.name}${res.pid ? ` (PID ${res.pid})` : ''}`, 'success');
      } else {
        local.verifications[toolId] = {
          ok: false,
          verified: false,
          trustState: (res && res.trustState) || 'Invalid',
          signatureStatus: 'Unknown',
          publisher: (res && res.publisher) || '',
          sha256: (res && res.sha256) || '',
          reason: (res && res.reason) || 'Launch blocked by signature policy',
          candidateKey: getEffectiveCandidatePath(tool),
        };
        toast(`Launch blocked: ${(res && res.reason) || 'Signature verification failed'}`, 'error', 4500);
      }
    } catch (err) {
      toast(`Launch failed: ${err.message || err}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function handleAttachToHistory() {
    if (local.busyCount > 0) return;
    const api = getIntegrationsApi();
    if (!api || !local.lastResult) {
      toast('Run a diagnostic tool first before attaching to machine history', 'warning');
      return;
    }
    if (!local.selectedMachineId) {
      toast('Select an M6 asset record first', 'warning');
      return;
    }
    setBusy(1, 'ATTACHING TO MACHINE HISTORY');
    render();
    try {
      const info = await api.attachToMachineHistory(local.selectedMachineId, local.lastResult);
      local.lastAttachInfo = info;
      toast(`Attached report ${info.fileName || ''} to ${info.machineId || local.selectedMachineId}`, 'success', 3500);
    } catch (err) {
      toast(`Attach failed: ${err.message || err}`, 'error');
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
      if (t.id === 'adv-ev-level') local.eventParams.Level = t.value;
      else if (t.id === 'adv-ev-hours') local.eventParams.Hours = t.value;
      else if (t.id === 'adv-ev-provider') local.eventParams.Provider = t.value;
      else if (t.id === 'adv-ev-id') local.eventParams.EventId = t.value;
      else if (t.id === 'adv-ev-limit') local.eventParams.Limit = t.value;
      else if (t.id === 'adv-ram-top') local.ramTopCount = t.value;
      else if (t.id === 'adv-tcp-limit') local.tcpLimit = t.value;
      else if (t.dataset && t.dataset.advCustomPath) {
        const toolId = t.dataset.advCustomPath;
        local.customPaths[toolId] = t.value;
        // Reset verification immediately when user alters executable path
        delete local.verifications[toolId];
        const launchBtn = local.root.querySelector(`[data-adv-launch="${toolId}"]`);
        if (launchBtn) launchBtn.disabled = true;
      }
    });

    local.root.addEventListener('change', (ev) => {
      const t = ev.target;
      if (!t) return;
      if (t.id === 'adv-asset-select') {
        local.selectedMachineId = t.value;
        const btn = local.root.querySelector('[data-adv-action="attach-history"]');
        if (btn) btn.disabled = !local.lastResult || !local.selectedMachineId || local.busyCount > 0;
      } else if (t.id === 'adv-ev-log') {
        local.eventParams.LogName = t.value;
      } else if (t.id === 'adv-tcp-state') {
        local.tcpStateFilter = t.value;
      }
    });

    local.root.addEventListener('click', (ev) => {
      const openUrlEl = ev.target.closest('[data-adv-open-url]');
      if (openUrlEl) {
        const url = safeHttpsUrl(openUrlEl.dataset.advOpenUrl);
        const api = getApi();
        if (url && api && api.system && typeof api.system.openExternal === 'function') {
          api.system.openExternal(url);
        }
        return;
      }

      const openPathBtn = ev.target.closest('[data-adv-open-path]');
      if (openPathBtn) {
        const api = getApi();
        const p = openPathBtn.dataset.advOpenPath;
        if (p && api && api.system && typeof api.system.openPath === 'function') {
          api.system.openPath(p);
        }
        return;
      }

      const runBtn = ev.target.closest('[data-adv-run]');
      if (runBtn && !runBtn.disabled) {
        handleRunBuiltin(runBtn.dataset.advRun);
        return;
      }

      const verifyBtn = ev.target.closest('[data-adv-verify]');
      if (verifyBtn && !verifyBtn.disabled) {
        handleVerifyTool(verifyBtn.dataset.advVerify);
        return;
      }

      const launchBtn = ev.target.closest('[data-adv-launch]');
      if (launchBtn && !launchBtn.disabled) {
        handleLaunchExternal(launchBtn.dataset.advLaunch);
        return;
      }

      const actionBtn = ev.target.closest('[data-adv-action]');
      if (actionBtn && !actionBtn.disabled) {
        const act = actionBtn.dataset.advAction;
        if (act === 'refresh-all') {
          refreshTools();
          refreshAssets();
        } else if (act === 'refresh-assets') {
          refreshAssets();
        } else if (act === 'attach-history') {
          handleAttachToHistory();
        }
      }
    });
  }

  function mount(ctx) {
    local.ctx = ctx || local.ctx;
    local.root = document.getElementById('screen-advanced_diag');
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
      refreshTools();
      refreshAssets();
    } else {
      render();
    }
  }

  function onProgress(_data) {
    // Diagnostic runs return structured completion payloads directly.
  }

  window.ITToolkitScreens = window.ITToolkitScreens || {};
  window.ITToolkitScreens.advanced_diag = {
    mount,
    onShow,
    onProgress,
  };
})();
