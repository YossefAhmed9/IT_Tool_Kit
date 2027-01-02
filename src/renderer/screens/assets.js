(() => {
  'use strict';

  const ASSET_TABS = [
    { id: 'inventory', label: 'INVENTORY' },
    { id: 'health_v2', label: 'HEALTH V2' },
    { id: 'maintenance', label: 'MAINTENANCE' },
  ];

  const local = {
    ctx: null,
    root: null,
    mounted: false,
    loading: false,
    busy: false,
    loadError: '',
    activeTab: 'inventory',
    assets: [],
    selectedMachineId: '',
    selectedAsset: null,
    searchQuery: '',
    retentionDays: 180,
    assignmentDraft: {
      machineId: '',
      room: '',
      lab: '',
      group: '',
      notes: '',
    },
  };

  function getApi() {
    return (typeof window !== 'undefined' && window.ittoolkit) ? window.ittoolkit : null;
  }

  function getAssetsApi() {
    const api = getApi();
    return (api && api.assets) ? api.assets : null;
  }

  function esc(val) {
    if (local.ctx && typeof local.ctx.escapeHtml === 'function') {
      return local.ctx.escapeHtml(val);
    }
    return String(val === null || val === undefined ? '' : val)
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
    if (s.includes('T')) return s.slice(0, 16).replace('T', ' ');
    return s;
  }

  function asciiBar(pct) {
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

  function openPath(targetPath) {
    if (!targetPath) return;
    const api = getApi();
    if (api && api.system && typeof api.system.openPath === 'function') {
      api.system.openPath(targetPath);
    } else {
      toast('System file opener is unavailable.', 'warning');
    }
  }

  function gradeTone(grade) {
    const g = String(grade || '').trim().toUpperCase();
    if (g === 'GOOD' || g === 'OK' || g === 'PASS') return 'success';
    if (g === 'FAIR' || g === 'WARN' || g === 'WARNING' || g === 'UNKNOWN' || g === 'NEEDS_ADMIN') return 'warning';
    if (g === 'POOR' || g === 'FAIL' || g === 'ERROR' || g === 'CRITICAL') return 'error';
    return '';
  }

  function scoreColorClass(grade) {
    const g = String(grade || '').trim().toUpperCase();
    if (g === 'GOOD') return 'ok';
    if (g === 'FAIR') return 'warn';
    if (g === 'POOR') return 'error';
    return '';
  }

  function completenessTone(pct, incomplete) {
    if (incomplete || pct < 100) {
      return pct < 50 ? 'error' : 'warn';
    }
    return 'ok';
  }

  function statusBadge(status, labelOverride) {
    const text = labelOverride || String(status || 'unknown').toUpperCase();
    const tone = gradeTone(status);
    return `<span class="badge${tone ? ` ${tone}` : ''}">${esc(text)}</span>`;
  }

  function healthSummaryBadge(asset) {
    const hv2 = (asset && asset.healthV2) ? asset.healthV2 : null;
    if (!hv2) return '<span class="badge">UNSCORED</span>';
    const grade = String(hv2.grade || 'UNKNOWN').toUpperCase();
    const scoreText = grade === 'UNKNOWN' ? 'N/A' : `${hv2.score}/100`;
    const critCount = Array.isArray(hv2.criticalFindings) ? hv2.criticalFindings.length : 0;
    const tone = gradeTone(grade);
    const parts = [`<span class="badge${tone ? ` ${tone}` : ''}">${esc(`${scoreText} ${grade}`)}</span>`];
    if (hv2.incomplete === true) {
      parts.push('<span class="badge warning">INCOMPLETE</span>');
    }
    if (critCount > 0) {
      parts.push(`<span class="badge error">${esc(`${critCount} CRIT`)}</span>`);
    }
    return `<span class="asset-health-cell">${parts.join(' ')}</span>`;
  }

  function syncAssignmentDraft(asset) {
    if (!asset) {
      local.assignmentDraft = { machineId: '', room: '', lab: '', group: '', notes: '' };
      return;
    }
    const a = (asset.assignment && typeof asset.assignment === 'object') ? asset.assignment : {};
    local.assignmentDraft = {
      machineId: asset.machineId || '',
      room: a.room || '',
      lab: a.lab || '',
      group: a.group || '',
      notes: a.notes || '',
    };
  }

  function getActiveAsset() {
    if (local.selectedAsset && local.selectedAsset.machineId === local.selectedMachineId) {
      return local.selectedAsset;
    }
    if (local.selectedMachineId) {
      return local.assets.find((a) => a && a.machineId === local.selectedMachineId) || null;
    }
    return local.assets[0] || null;
  }

  function getFilteredAssets() {
    const q = String(local.searchQuery || '').trim().toLowerCase();
    if (!q) return local.assets;
    return local.assets.filter((a) => {
      if (!a) return false;
      const asn = a.assignment || {};
      const hay = [
        a.machineId,
        a.computerName,
        a.manufacturer,
        a.model,
        a.serialNumber,
        asn.room,
        asn.lab,
        asn.group,
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }

  function renderTabs() {
    return `
      <div class="tabs asset-tabs" role="tablist" aria-label="Asset sections">
        ${ASSET_TABS.map((t) => (
          `<button type="button" role="tab" aria-selected="${local.activeTab === t.id ? 'true' : 'false'}" class="retro-btn${local.activeTab === t.id ? ' primary' : ''}" data-asset-tab="${esc(t.id)}">[ ${esc(t.label)} ]</button>`
        )).join('')}
      </div>`;
  }

  function renderAssetSelectorOptions(activeId) {
    if (!local.assets.length) {
      return '<option value="">-- No assets collected --</option>';
    }
    return local.assets.map((a) => {
      const label = `${a.computerName || 'Unknown'} (${a.machineId || 'unknown'})`;
      return `<option value="${esc(a.machineId)}"${a.machineId === activeId ? ' selected' : ''}>${esc(label)}</option>`;
    }).join('');
  }

  function renderAssetPickerBar(extraButtonsHtml) {
    const active = getActiveAsset();
    const activeId = active ? active.machineId : '';
    return `
      <div class="asset-toolbar">
        <label class="asset-selector-wrap">
          <span class="kv-label">Selected Asset</span>
          <select id="asset-selector" class="asset-selector" aria-label="Select asset" ${local.assets.length === 0 ? 'disabled' : ''}>
            ${renderAssetSelectorOptions(activeId)}
          </select>
        </label>
        <div class="spacer"></div>
        <div class="inline-actions">${extraButtonsHtml || ''}</div>
      </div>`;
  }

  function renderInventoryTab() {
    const apiAvailable = Boolean(getAssetsApi());
    const active = getActiveAsset();
    const filtered = getFilteredAssets();

    const rowsHtml = filtered.map((a) => {
      const isSelected = Boolean(active && active.machineId === a.machineId);
      const asn = a.assignment || {};
      const rlg = [asn.room || '-', asn.lab || '-', asn.group || '-'].join(' / ');
      const mfgModel = [a.manufacturer, a.model].filter((x) => x && x !== 'Unknown').join(' ') || 'Unknown';
      return `
        <tr class="asset-row${isSelected ? ' selected' : ''}" data-asset-row="${esc(a.machineId)}">
          <td class="cell-mono">${esc(a.machineId || '-')}</td>
          <td><b>${esc(a.computerName || 'Unknown')}</b></td>
          <td class="cell-wrap">${esc(mfgModel)}</td>
          <td class="cell-mono">${esc(a.serialNumber || 'Unknown')}</td>
          <td class="cell-wrap">${esc(rlg)}</td>
          <td>${healthSummaryBadge(a)}</td>
          <td class="cell-mono">${esc(formatDate(a.lastSeenAt))}</td>
          <td class="cell-mono">${esc(formatDate(a.lastMaintenanceAt))}</td>
          <td><button type="button" class="retro-btn compact${isSelected ? ' primary' : ''}" data-asset-select="${esc(a.machineId)}">${isSelected ? '[ ACTIVE ]' : '[ SELECT ]'}</button></td>
        </tr>`;
    }).join('');

    let detailHtml = '<div class="empty-inline mono">Click [ COLLECT / REFRESH THIS PC ] to capture and view asset hardware details.</div>';
    if (active) {
      const cpu = active.cpu || {};
      const storage = Array.isArray(active.storageSummary) ? active.storageSummary : [];
      const gpus = Array.isArray(active.gpus) ? active.gpus : [];
      const nics = Array.isArray(active.networkAdapters) ? active.networkAdapters : [];
      const draft = local.assignmentDraft.machineId === active.machineId
        ? local.assignmentDraft
        : {
          room: (active.assignment && active.assignment.room) || '',
          lab: (active.assignment && active.assignment.lab) || '',
          group: (active.assignment && active.assignment.group) || '',
          notes: (active.assignment && active.assignment.notes) || '',
        };

      const storageText = storage.length > 0
        ? storage.map((d) => `${d.driveLetter || '?'} ${d.label ? `(${d.label}) ` : ''}${d.freeGb !== undefined ? `${d.freeGb}` : '?'} / ${d.totalGb !== undefined ? `${d.totalGb}` : '?'} GB (${d.freePct !== undefined ? `${d.freePct}% free` : '?'}) ${d.fileSystem || ''}`).join(' | ')
        : 'None collected';

      const gpuText = gpus.length > 0
        ? gpus.map((g) => `${g.name || 'Unknown'} (drv ${g.driverVersion || 'Unknown'}${g.adapterRamMb !== undefined ? `, ${g.adapterRamMb} MB` : ''})`).join(' | ')
        : 'None collected';

      const nicText = nics.length > 0
        ? nics.map((n) => `${n.name || 'Unknown'} [${n.status || 'Unknown'}] ${n.ipv4 || '-'} ${n.linkSpeed || ''} ${n.macAddress || ''}`.trim()).join(' | ')
        : 'None collected';

      const osText = [
        active.osEdition || active.osCaption || 'Unknown',
        active.osVersion ? `v${active.osVersion}` : '',
        active.osBuild ? `(Build ${active.osBuild})` : '',
        active.osArchitecture || '',
      ].filter(Boolean).join(' ');

      const appsCount = active.installedAppsCount !== undefined ? active.installedAppsCount : 'Unknown';
      const drvCount = active.driverCount !== undefined ? active.driverCount : 'Unknown';
      const probDrvCount = active.problemDriverCount !== undefined ? active.problemDriverCount : 'Unknown';

      detailHtml = `
        <div class="asset-detail-card retro-card">
          <div class="retro-card-header">
            <h3>${esc(active.computerName || 'Unknown')} &mdash; HARDWARE &amp; ASSIGNMENT</h3>
            <div class="inline-actions">
              <span class="badge">${esc(active.machineId || '-')}</span>
              ${healthSummaryBadge(active)}
              <button type="button" id="btn-asset-export" class="retro-btn compact primary" ${(!apiAvailable || local.busy) ? 'disabled' : ''}>[ EXPORT ASSET REPORT ]</button>
            </div>
          </div>
          <div class="retro-card-body">
            <div class="mono muted asset-privacy-note">Privacy: machine ID is a local SHA-256 hash; serial numbers are masked; raw BIOS UUID is never stored or displayed.</div>

            <div class="kv-grid asset-hw-grid">
              <div><div class="kv-label">Computer Name</div><div class="kv-value mono">${esc(active.computerName || 'Unknown')}</div></div>
              <div><div class="kv-label">Manufacturer / Model</div><div class="kv-value">${esc(`${active.manufacturer || 'Unknown'} / ${active.model || 'Unknown'}`)}</div></div>
              <div><div class="kv-label">Masked Serial</div><div class="kv-value mono">${esc(active.serialNumber || 'Unknown')}</div></div>
              <div><div class="kv-label">${esc(active.partOfDomain ? 'Domain' : 'Workgroup')}</div><div class="kv-value mono">${esc(active.domainOrWorkgroup || 'Unknown')}</div></div>
              <div><div class="kv-label">CPU</div><div class="kv-value mono">${esc(`${cpu.name || 'Unknown'} (${cpu.cores !== undefined ? cpu.cores : '?'} cores / ${cpu.logicalProcessors !== undefined ? cpu.logicalProcessors : '?'} logical)`)}</div></div>
              <div><div class="kv-label">RAM</div><div class="kv-value mono">${esc(active.ramGb !== undefined && active.ramGb !== 'Unknown' ? `${active.ramGb} GB` : 'Unknown')}</div></div>
              <div><div class="kv-label">Operating System</div><div class="kv-value mono">${esc(osText)}</div></div>
              <div><div class="kv-label">Activation</div><div class="kv-value">${statusBadge(active.activationState === 'Licensed' ? 'ok' : (active.activationState === 'Unlicensed' ? 'fail' : 'warn'), active.activationState || 'Unknown')}</div></div>
              <div><div class="kv-label">Installed Apps</div><div class="kv-value mono">${esc(appsCount)}</div></div>
              <div><div class="kv-label">Drivers / Problems</div><div class="kv-value mono">${esc(`${drvCount} total / ${probDrvCount} problem`)}</div></div>
              <div class="asset-kv-wide"><div class="kv-label">Storage Summary</div><div class="kv-value mono">${esc(storageText)}</div></div>
              <div class="asset-kv-wide"><div class="kv-label">GPUs</div><div class="kv-value mono">${esc(gpuText)}</div></div>
              <div class="asset-kv-wide"><div class="kv-label">Network Adapters (NICs)</div><div class="kv-value mono">${esc(nicText)}</div></div>
            </div>

            <div class="asset-assignment-section">
              <h3 class="asset-subhead">ROOM / LAB / GROUP ASSIGNMENT</h3>
              <div class="asset-assignment-form">
                <label class="asset-field">
                  <span class="kv-label">Room</span>
                  <input id="asset-assign-room" type="text" maxlength="80" value="${esc(draft.room)}" placeholder="e.g. B204" />
                </label>
                <label class="asset-field">
                  <span class="kv-label">Lab</span>
                  <input id="asset-assign-lab" type="text" maxlength="80" value="${esc(draft.lab)}" placeholder="e.g. AI Lab A" />
                </label>
                <label class="asset-field">
                  <span class="kv-label">Group</span>
                  <input id="asset-assign-group" type="text" maxlength="80" value="${esc(draft.group)}" placeholder="e.g. CS-Department" />
                </label>
                <label class="asset-field asset-field-wide">
                  <span class="kv-label">Notes</span>
                  <input id="asset-assign-notes" type="text" maxlength="1000" value="${esc(draft.notes)}" placeholder="Optional physical location or owner notes..." />
                </label>
              </div>
              <div class="inline-actions asset-assign-actions">
                <button type="button" id="btn-asset-save-assignment" class="retro-btn primary compact" ${(!apiAvailable || local.busy) ? 'disabled' : ''}>[ SAVE ASSIGNMENT ]</button>
              </div>
            </div>
          </div>
        </div>`;
    }

    return `
      <div class="asset-panel" data-asset-panel="inventory">
        ${renderAssetPickerBar(`
          <input id="asset-search" type="text" value="${esc(local.searchQuery)}" placeholder="Filter ID, PC, model, room..." />
          <button type="button" id="btn-asset-collect" class="retro-btn primary compact" ${(!apiAvailable || local.busy) ? 'disabled' : ''}>[ COLLECT / REFRESH THIS PC ]</button>
        `)}

        <div class="retro-card asset-list-card">
          <div class="retro-card-header">
            <h3>ASSET INVENTORY (${esc(filtered.length)}${filtered.length !== local.assets.length ? ` / ${esc(local.assets.length)}` : ''})</h3>
          </div>
          <div class="retro-card-body table-wrap">
            <table class="retro-table asset-table">
              <thead>
                <tr>
                  <th>Machine ID</th>
                  <th>Computer Name</th>
                  <th>Manufacturer / Model</th>
                  <th>Serial (Masked)</th>
                  <th>Room / Lab / Group</th>
                  <th>Health V2</th>
                  <th>Last Seen</th>
                  <th>Last Maint.</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>${rowsHtml || '<tr><td colspan="9"><div class="empty-inline mono">No assets recorded yet. Click [ COLLECT / REFRESH THIS PC ] to register this computer.</div></td></tr>'}</tbody>
            </table>
          </div>
        </div>

        ${detailHtml}
      </div>`;
  }

  function formatTrendBadge(trend) {
    const t = (trend && typeof trend === 'object') ? trend : {};
    if (t.previousScore === null || t.previousScore === undefined || t.direction === 'baseline' || t.delta === null || t.delta === undefined) {
      return '<span class="badge info asset-trend-badge">BASELINE</span>';
    }
    const delta = Number(t.delta) || 0;
    if (delta > 0) {
      return `<span class="badge success asset-trend-badge">+${esc(delta)} vs prev (${esc(t.previousScore)})</span>`;
    }
    if (delta < 0) {
      return `<span class="badge error asset-trend-badge">${esc(delta)} vs prev (${esc(t.previousScore)})</span>`;
    }
    return `<span class="badge asset-trend-badge">0 UNCHANGED (prev ${esc(t.previousScore)})</span>`;
  }

  function renderHealthV2Tab() {
    const apiAvailable = Boolean(getAssetsApi());
    const active = getActiveAsset();

    if (!active) {
      return `
        <div class="asset-panel" data-asset-panel="health_v2">
          ${renderAssetPickerBar(`<button type="button" id="btn-asset-collect" class="retro-btn primary compact" ${(!apiAvailable || local.busy) ? 'disabled' : ''}>[ COLLECT / REFRESH THIS PC ]</button>`)}
          <div class="retro-card"><div class="retro-card-body"><div class="empty-inline mono">Select or collect an asset first to inspect Health Score V2.</div></div></div>
        </div>`;
    }

    const hv2 = (active.healthV2 && typeof active.healthV2 === 'object') ? active.healthV2 : null;
    const score = hv2 && Number.isFinite(hv2.score) ? hv2.score : 0;
    const grade = hv2 && hv2.grade ? String(hv2.grade).toUpperCase() : 'UNKNOWN';
    const formulaVersion = hv2 && hv2.formulaVersion ? String(hv2.formulaVersion) : '2.0.0';
    const completenessPct = hv2 && Number.isFinite(hv2.completenessPct)
      ? Math.max(0, Math.min(100, Math.round(hv2.completenessPct)))
      : 0;
    const isIncomplete = Boolean(hv2 && hv2.incomplete === true);
    const categories = hv2 && hv2.categories && typeof hv2.categories === 'object'
      ? Object.values(hv2.categories)
      : [];
    const deductions = hv2 && Array.isArray(hv2.deductions) ? hv2.deductions : [];
    const criticalFindings = hv2 && Array.isArray(hv2.criticalFindings) ? hv2.criticalFindings : [];
    const unknownChecks = hv2 && Array.isArray(hv2.unknownChecks) ? hv2.unknownChecks : [];
    const unknownCategories = hv2 && Array.isArray(hv2.unknownCategories) ? hv2.unknownCategories : [];
    const trend = hv2 && hv2.trend ? hv2.trend : {};
    const newlyFailed = Array.isArray(trend.newlyFailed) ? trend.newlyFailed : [];
    const resolved = Array.isArray(trend.resolved) ? trend.resolved : [];

    const criticalBoxHtml = criticalFindings.length > 0
      ? `
        <div class="callout error asset-critical-box" role="alert">
          <div class="asset-critical-wrap">
            <div class="mono asset-critical-title"><b>CRITICAL FINDINGS (${esc(criticalFindings.length)}) &mdash; IMMEDIATE ATTENTION REQUIRED</b></div>
            ${score >= 75 ? `<div class="mono asset-critical-note">Notice: Overall score is ${esc(score)}/100, but critical findings MUST be addressed regardless of score.</div>` : ''}
            <div class="table-wrap">
              <table class="retro-table asset-critical-table">
                <thead><tr><th>Category</th><th>Test</th><th>Status</th><th>Summary</th><th>Reason</th></tr></thead>
                <tbody>
                  ${criticalFindings.map((cf) => `
                    <tr>
                      <td class="cell-mono">${esc(cf.category || '-')}</td>
                      <td><b>${esc(cf.name || cf.testId || '-')}</b></td>
                      <td>${statusBadge(cf.status || 'critical')}</td>
                      <td class="cell-wrap">${esc(cf.summary || '-')}</td>
                      <td class="cell-wrap">${esc(cf.reason || '-')}</td>
                    </tr>`).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>`
      : '';

    const catRowsHtml = categories.map((c) => `
      <tr>
        <td><b>${esc(c.label || c.key)}</b> <span class="muted mono">${esc(c.key || '')}</span></td>
        <td class="cell-mono">${esc(c.weight !== undefined ? c.weight : 0)}</td>
        <td class="cell-mono">${c.score === null || c.score === undefined ? '<span class="badge warning">UNKNOWN</span>' : esc(`${c.score}/100`)}</td>
        <td class="cell-mono">${esc(c.earnedWeight !== undefined ? c.earnedWeight : 0)}</td>
        <td>${statusBadge(c.status || 'unknown')}</td>
        <td class="cell-mono">${esc(`${c.evaluatedCount || 0} / ${c.passedCount || 0} / ${c.warnCount || 0} / ${c.failCount || 0} / ${c.criticalCount || 0} / ${c.unknownCount || 0}`)}</td>
      </tr>`).join('');

    const dedRowsHtml = deductions.map((d) => `
      <tr>
        <td class="cell-mono">${esc(d.category || '-')}</td>
        <td class="cell-mono asset-ded-pts">-${esc(d.points !== undefined ? d.points : 0)}</td>
        <td><b>${esc(d.name || d.testId || '-')}</b><div class="muted mono asset-sub-id">${esc(d.testId || '')}</div></td>
        <td>${statusBadge(d.status || 'warn')}</td>
        <td class="cell-wrap">${esc(d.evidence || '-')}</td>
      </tr>`).join('');

    const unkRowsHtml = unknownChecks.map((u) => `
      <tr>
        <td class="cell-mono">${esc(u.category || '-')}</td>
        <td><b>${esc(u.name || u.testId || '-')}</b></td>
        <td>${statusBadge(u.status || 'unknown')}</td>
        <td class="cell-wrap">${esc(u.summary || 'Not evaluated / requires elevation or unsupported check.')}</td>
      </tr>`).join('');

    const trendChangesHtml = (newlyFailed.length > 0 || resolved.length > 0)
      ? `
        <div class="retro-card asset-trend-changes">
          <div class="retro-card-header"><h3>CHANGES SINCE PREVIOUS SCAN</h3></div>
          <div class="retro-card-body">
            ${newlyFailed.length > 0 ? `<div class="mono asset-change-head"><b>Newly Failed (${esc(newlyFailed.length)}):</b> ${newlyFailed.map((x) => `<span class="badge error">${esc(x.name || x.testId)}</span>`).join(' ')}</div>` : ''}
            ${resolved.length > 0 ? `<div class="mono asset-change-head"><b>Resolved (${esc(resolved.length)}):</b> ${resolved.map((x) => `<span class="badge success">${esc(x.name || x.testId)}</span>`).join(' ')}</div>` : ''}
          </div>
        </div>`
      : '';

    return `
      <div class="asset-panel" data-asset-panel="health_v2">
        ${renderAssetPickerBar(`
          <button type="button" id="btn-asset-reeval-health" class="retro-btn primary compact" ${(!apiAvailable || local.busy) ? 'disabled' : ''}>[ RE-EVALUATE HEALTH V2 ]</button>
        `)}

        <div class="retro-card asset-health-hero">
          <div class="retro-card-header">
            <h3>HEALTH SCORE V2 &mdash; ${esc(active.computerName || active.machineId)}</h3>
            <div class="inline-actions">
              <span class="badge info">Formula v${esc(formulaVersion)}</span>
              ${isIncomplete ? '<span class="badge warning">INCOMPLETE</span>' : '<span class="badge success">COMPLETE</span>'}
              ${formatTrendBadge(trend)}
            </div>
          </div>
          <div class="retro-card-body">
            <div class="score-row asset-score-row">
              <div class="score-big ${esc(scoreColorClass(grade))}">${esc(grade === 'UNKNOWN' ? 'N/A' : `${score}/100`)}</div>
              <div class="asset-score-badges">
                <div>${statusBadge(grade, grade)}</div>
                <div class="kv-label mono">Evaluated: ${esc(hv2 ? formatDate(hv2.evaluatedAt) : '-')}</div>
                <div class="kv-label mono">Earned Weight: ${esc(hv2 ? `${hv2.earnedWeight ?? 0} / ${hv2.evaluatedWeight ?? 0}` : '0 / 0')}</div>
              </div>
              <div class="spacer"></div>
              <div class="asset-completeness-bar">
                <div class="kv-label mono">COMPLETENESS: <b>${esc(completenessPct)}%</b> ${isIncomplete ? '<span class="badge warning">INCOMPLETE</span>' : ''}</div>
                <div class="ascii-bar ${esc(completenessTone(completenessPct, isIncomplete))}">${esc(asciiBar(completenessPct))}</div>
                ${isIncomplete ? '<div class="mono asset-incomplete-note"><b>Unknown checks are NOT counted as passes.</b> Re-run diagnostics elevated to complete missing categories.</div>' : '<div class="mono muted asset-incomplete-note">All scoring categories evaluated.</div>'}
              </div>
            </div>
          </div>
        </div>

        ${criticalBoxHtml}
        ${trendChangesHtml}

        <div class="retro-card asset-cat-card">
          <div class="retro-card-header">
            <h3>7-CATEGORY WEIGHTED BREAKDOWN (${esc(categories.length)})</h3>
          </div>
          <div class="retro-card-body table-wrap">
            <table class="retro-table asset-cat-table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Weight</th>
                  <th>Score</th>
                  <th>Earned</th>
                  <th>Status</th>
                  <th>Eval / Pass / Warn / Fail / Crit / Unk</th>
                </tr>
              </thead>
              <tbody>${catRowsHtml || '<tr><td colspan="6"><div class="empty-inline mono">No Health V2 breakdown available. Click [ RE-EVALUATE HEALTH V2 ].</div></td></tr>'}</tbody>
            </table>
          </div>
        </div>

        <div class="retro-card asset-deductions-card">
          <div class="retro-card-header">
            <h3>DEDUCTIONS &amp; EVIDENCE (${esc(deductions.length)})</h3>
          </div>
          <div class="retro-card-body table-wrap">
            <table class="retro-table asset-deductions-table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Points</th>
                  <th>Test</th>
                  <th>Status</th>
                  <th>Evidence</th>
                </tr>
              </thead>
              <tbody>${dedRowsHtml || '<tr><td colspan="5"><div class="empty-inline mono">No deductions recorded.</div></td></tr>'}</tbody>
            </table>
          </div>
        </div>

        <div class="retro-card asset-unknown-card">
          <div class="retro-card-header">
            <h3>UNKNOWN / INCOMPLETE CHECKS (${esc(unknownChecks.length)})</h3>
            ${unknownCategories.length > 0 ? `<span class="badge warning">${esc(unknownCategories.length)} UNKNOWN CAT(S)</span>` : ''}
          </div>
          <div class="retro-card-body">
            ${unknownCategories.length > 0 ? `<div class="mono asset-unknown-cats">Unevaluated categories (NOT counted as passes): ${unknownCategories.map((c) => `<span class="badge warning">${esc(c)}</span>`).join(' ')}</div>` : ''}
            <div class="table-wrap">
              <table class="retro-table">
                <thead><tr><th>Category</th><th>Test</th><th>Status</th><th>Summary</th></tr></thead>
                <tbody>${unkRowsHtml || '<tr><td colspan="4"><div class="empty-inline mono">No unknown or incomplete checks.</div></td></tr>'}</tbody>
              </table>
            </div>
          </div>
        </div>
      </div>`;
  }

  function renderMaintenanceTab() {
    const apiAvailable = Boolean(getAssetsApi());
    const active = getActiveAsset();

    if (!active) {
      return `
        <div class="asset-panel" data-asset-panel="maintenance">
          ${renderAssetPickerBar(`<button type="button" id="btn-asset-collect" class="retro-btn primary compact" ${(!apiAvailable || local.busy) ? 'disabled' : ''}>[ COLLECT / REFRESH THIS PC ]</button>`)}
          <div class="retro-card"><div class="retro-card-body"><div class="empty-inline mono">Select or collect an asset first to view or log maintenance history.</div></div></div>
        </div>`;
    }

    const rawHistory = Array.isArray(active.maintenanceHistory) ? active.maintenanceHistory : [];
    const sorted = rawHistory.slice().sort((a, b) => {
      const ta = Date.parse((a && a.timestamp) || '') || 0;
      const tb = Date.parse((b && b.timestamp) || '') || 0;
      return tb - ta;
    });

    const rowsHtml = sorted.map((m) => {
      const actions = Array.isArray(m.actionsPerformed) ? m.actionsPerformed : [];
      const wfParts = [];
      if (m.workflowId) wfParts.push(`Workflow: ${m.workflowId}`);
      if (actions.length > 0) wfParts.push(actions.join('; '));

      const detailParts = [];
      if (m.findings) detailParts.push(`Findings: ${m.findings}`);
      if (m.beforeAfter) detailParts.push(`Before/After: ${m.beforeAfter}`);
      if (m.notes) detailParts.push(`Notes: ${m.notes}`);

      const reports = Array.isArray(m.attachedReports) ? m.attachedReports : [];
      const reportsHtml = reports.length > 0
        ? reports.map((r) => (
          `<button type="button" class="retro-btn compact asset-report-link" data-asset-open-path="${esc(r.path || '')}" title="${esc(r.path || '')}">[ ${esc(r.label || r.kind || 'OPEN')} ]</button>`
        )).join(' ')
        : '<span class="muted mono">-</span>';

      return `
        <tr>
          <td class="cell-mono">${esc(formatDate(m.timestamp))}</td>
          <td>${esc(m.technician || '-')}</td>
          <td class="cell-mono">${esc(m.ticketRef || '-')}</td>
          <td class="cell-wrap">${esc(m.symptom || '-')}</td>
          <td class="cell-wrap">${esc(wfParts.join(' | ') || '-')}${detailParts.length > 0 ? `<div class="muted asset-maint-sub">${esc(detailParts.join(' | '))}</div>` : ''}</td>
          <td class="cell-wrap">${esc(m.hardwareChanges || '-')}</td>
          <td><div class="inline-actions">${reportsHtml}</div></td>
        </tr>`;
    }).join('');

    return `
      <div class="asset-panel" data-asset-panel="maintenance">
        ${renderAssetPickerBar(`
          <button type="button" id="btn-asset-add-maint" class="retro-btn primary compact" ${(!apiAvailable || local.busy) ? 'disabled' : ''}>[ + ADD MAINTENANCE RECORD ]</button>
        `)}

        <div class="retro-card asset-maint-card">
          <div class="retro-card-header">
            <h3>MAINTENANCE HISTORY &mdash; ${esc(active.computerName || active.machineId)} (${esc(sorted.length)})</h3>
            <span class="badge">NEWEST FIRST</span>
          </div>
          <div class="retro-card-body table-wrap">
            <table class="retro-table asset-maint-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Technician</th>
                  <th>Ticket</th>
                  <th>Symptom</th>
                  <th>Workflow / Actions</th>
                  <th>Hardware Changes</th>
                  <th>Attached Reports</th>
                </tr>
              </thead>
              <tbody>${rowsHtml || '<tr><td colspan="7"><div class="empty-inline mono">No maintenance records logged for this asset yet.</div></td></tr>'}</tbody>
            </table>
          </div>
        </div>

        <div class="retro-card asset-retention-card">
          <div class="retro-card-header">
            <h3>RETENTION PURGE</h3>
            <span class="badge warning">DESTRUCTIVE</span>
          </div>
          <div class="retro-card-body">
            <div class="asset-retention-row">
              <label class="asset-retention-label">
                <span class="mono">Remove maintenance &amp; health history older than (days):</span>
                <input id="asset-retention-days" type="number" min="1" max="3650" value="${esc(local.retentionDays)}" />
              </label>
              <button type="button" id="btn-asset-purge" class="retro-btn danger compact" ${(!apiAvailable || local.busy) ? 'disabled' : ''}>[ PURGE OLD HISTORY ]</button>
            </div>
            <div class="mono muted asset-retention-hint">Applies across all stored assets. Requires explicit confirmation before deleting older records.</div>
          </div>
        </div>
      </div>`;
  }

  function render() {
    if (!local.root) return;
    const apiAvailable = Boolean(getAssetsApi());
    const bannerHtml = local.loadError
      ? `<div class="callout error asset-error-banner"><span class="mono">${esc(local.loadError)}</span></div>`
      : (!apiAvailable
        ? '<div class="callout warning asset-error-banner"><span class="mono">Assets IPC bridge (window.ittoolkit.assets) is not available yet.</span></div>'
        : '');

    let tabBody = '';
    if (local.activeTab === 'health_v2') tabBody = renderHealthV2Tab();
    else if (local.activeTab === 'maintenance') tabBody = renderMaintenanceTab();
    else tabBody = renderInventoryTab();

    local.root.innerHTML = `
      <div class="screen-header">
        <div>
          <h1>ASSETS &amp; HEALTH V2</h1>
          <div class="screen-sub mono">LOCAL INVENTORY, TRANSPARENT SCORING &amp; MAINTENANCE LOG</div>
        </div>
        <div class="spacer"></div>
        <button type="button" id="btn-asset-refresh" class="retro-btn" ${local.busy ? 'disabled' : ''}>[ REFRESH ]</button>
      </div>
      ${bannerHtml}
      ${renderTabs()}
      ${tabBody}
    `;
  }

  async function selectAssetById(machineId, fetchFresh = true) {
    if (!machineId) {
      local.selectedMachineId = '';
      local.selectedAsset = null;
      syncAssignmentDraft(null);
      render();
      return;
    }

    local.selectedMachineId = machineId;
    const cached = local.assets.find((a) => a && a.machineId === machineId) || null;
    local.selectedAsset = cached;
    syncAssignmentDraft(cached);

    const api = getAssetsApi();
    if (fetchFresh && api && typeof api.getAsset === 'function') {
      try {
        const fresh = await api.getAsset(machineId);
        if (fresh && fresh.machineId === local.selectedMachineId) {
          local.selectedAsset = fresh;
          const idx = local.assets.findIndex((a) => a && a.machineId === fresh.machineId);
          if (idx >= 0) local.assets[idx] = fresh;
          syncAssignmentDraft(fresh);
        }
      } catch (err) {
        toast(`Failed to load asset details: ${err && err.message ? err.message : String(err)}`, 'warning');
      }
    }
    render();
  }

  async function loadAssets(preferredMachineId = '') {
    const api = getAssetsApi();
    if (!api) {
      local.loadError = '';
      render();
      return;
    }
    local.loading = true;
    local.loadError = '';
    try {
      const list = await api.listAssets();
      local.assets = Array.isArray(list) ? list : [];
      const targetId = preferredMachineId || local.selectedMachineId;
      const found = targetId ? local.assets.find((a) => a && a.machineId === targetId) : null;
      if (found) {
        await selectAssetById(found.machineId, true);
      } else if (local.assets.length > 0) {
        await selectAssetById(local.assets[0].machineId, true);
      } else {
        local.selectedMachineId = '';
        local.selectedAsset = null;
        syncAssignmentDraft(null);
        render();
      }
    } catch (err) {
      local.loadError = `Failed loading assets: ${err && err.message ? err.message : String(err)}`;
      toast(local.loadError, 'error');
      render();
    } finally {
      local.loading = false;
    }
  }

  async function collectCurrentPc() {
    const api = getAssetsApi();
    if (!api || local.busy) return;
    local.busy = true;
    render();
    setBusy(1, 'COLLECTING ASSET');
    try {
      const record = await api.collectCurrent({});
      if (record && record.machineId) {
        toast(`Collected asset ${record.computerName || record.machineId}.`, 'success');
        await loadAssets(record.machineId);
      } else {
        toast('Asset collection completed with no record returned.', 'warning');
        await loadAssets();
      }
    } catch (err) {
      toast(`Collection failed: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      local.busy = false;
      setBusy(-1);
      render();
    }
  }

  async function saveAssignment() {
    const api = getAssetsApi();
    const active = getActiveAsset();
    if (!api || !active || local.busy) return;

    const payload = {
      room: String(local.assignmentDraft.room || '').trim(),
      lab: String(local.assignmentDraft.lab || '').trim(),
      group: String(local.assignmentDraft.group || '').trim(),
      notes: String(local.assignmentDraft.notes || '').trim(),
    };

    local.busy = true;
    setBusy(1, 'SAVING ASSIGNMENT');
    try {
      const updated = await api.updateAssignment(active.machineId, payload);
      if (updated) {
        local.selectedAsset = updated;
        const idx = local.assets.findIndex((a) => a && a.machineId === updated.machineId);
        if (idx >= 0) local.assets[idx] = updated;
        syncAssignmentDraft(updated);
      }
      toast('Asset assignment saved.', 'success');
    } catch (err) {
      toast(`Save assignment failed: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      local.busy = false;
      setBusy(-1);
      render();
    }
  }

  async function exportReport() {
    const api = getAssetsApi();
    const active = getActiveAsset();
    if (!api || !active || local.busy) return;

    local.busy = true;
    setBusy(1, 'EXPORTING ASSET REPORT');
    try {
      const res = await api.exportAssetReport(active.machineId);
      if (!res) {
        toast('Asset report export returned no result.', 'warning');
        return;
      }
      const htmlPath = res.htmlPath || '';
      const jsonPath = res.jsonPath || '';
      await openFormModal({
        title: 'Asset Report Exported',
        okLabel: 'DONE',
        hideCancel: true,
        html: `
          <div class="asset-export-modal">
            <div class="mono" style="margin-bottom:8px;">Exported report for <b>${esc(active.computerName || active.machineId)}</b>:</div>
            <div class="asset-export-row">
              <div class="kv-label">HTML Report</div>
              <div class="kv-value mono">${esc(htmlPath || '-')}</div>
              <button type="button" id="btn-asset-open-html" class="retro-btn compact primary" ${htmlPath ? '' : 'disabled'}>[ OPEN HTML ]</button>
            </div>
            <div class="asset-export-row">
              <div class="kv-label">JSON Report</div>
              <div class="kv-value mono">${esc(jsonPath || '-')}</div>
              <button type="button" id="btn-asset-open-json" class="retro-btn compact" ${jsonPath ? '' : 'disabled'}>[ OPEN JSON ]</button>
            </div>
          </div>`,
        onRender: (body) => {
          const btnHtml = body.querySelector('#btn-asset-open-html');
          const btnJson = body.querySelector('#btn-asset-open-json');
          if (btnHtml && htmlPath) btnHtml.addEventListener('click', () => openPath(htmlPath));
          if (btnJson && jsonPath) btnJson.addEventListener('click', () => openPath(jsonPath));
        },
      });
    } catch (err) {
      toast(`Export failed: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      local.busy = false;
      setBusy(-1);
    }
  }

  async function reevaluateHealthV2() {
    const api = getAssetsApi();
    const active = getActiveAsset();
    if (!api || !active || local.busy) return;

    local.busy = true;
    setBusy(1, 'EVALUATING HEALTH V2');
    try {
      const hv2 = await api.evaluateHealthV2(active.machineId, {});
      if (hv2) {
        active.healthV2 = hv2;
        toast(`Health V2 evaluated: ${hv2.grade === 'UNKNOWN' ? 'UNKNOWN' : `${hv2.score}/100 ${hv2.grade}`}`, hv2.criticalFindings && hv2.criticalFindings.length ? 'error' : 'success');
      }
      await loadAssets(active.machineId);
    } catch (err) {
      toast(`Health V2 evaluation failed: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      local.busy = false;
      setBusy(-1);
      render();
    }
  }

  async function openAddMaintenanceModal() {
    const api = getAssetsApi();
    const active = getActiveAsset();
    if (!api || !active) {
      toast('Select an asset first.', 'warning');
      return;
    }

    const defaultTech = (local.ctx && local.ctx.state && local.ctx.state.settings && local.ctx.state.settings.technicianName) || '';
    const html = `
      <div class="asset-maint-modal">
        <div class="asset-assignment-form">
          <label class="asset-field"><span class="kv-label">Technician</span><input id="mnt-technician" type="text" maxlength="120" value="${esc(defaultTech)}" placeholder="e.g. IT Staff" /></label>
          <label class="asset-field"><span class="kv-label">Ticket Reference</span><input id="mnt-ticket" type="text" maxlength="120" placeholder="e.g. INC-2027-014" /></label>
          <label class="asset-field asset-field-wide"><span class="kv-label">Symptom</span><input id="mnt-symptom" type="text" maxlength="500" placeholder="Observed issue or service request..." /></label>
          <label class="asset-field asset-field-wide"><span class="kv-label">Findings</span><textarea id="mnt-findings" rows="2" maxlength="2000" placeholder="Root cause / diagnostic findings..."></textarea></label>
          <label class="asset-field asset-field-wide"><span class="kv-label">Actions Performed (one per line)</span><textarea id="mnt-actions" rows="3" maxlength="2000" placeholder="Replaced SATA cable&#10;Re-ran SMART health check"></textarea></label>
          <label class="asset-field asset-field-wide"><span class="kv-label">Hardware Changes</span><input id="mnt-hw" type="text" maxlength="1000" placeholder="e.g. RAM upgraded 16GB -> 32GB" /></label>
          <label class="asset-field asset-field-wide"><span class="kv-label">Before / After</span><input id="mnt-ba" type="text" maxlength="1000" placeholder="e.g. Health score 58 -> 90" /></label>
          <label class="asset-field asset-field-wide"><span class="kv-label">Notes (do not enter passwords or keys)</span><textarea id="mnt-notes" rows="2" maxlength="2000" placeholder="Follow-up notes..."></textarea></label>
        </div>
        <div id="mnt-error" class="mono asset-modal-err hidden"></div>
      </div>`;

    const payload = await openFormModal({
      title: `Add Maintenance Record — ${active.computerName || active.machineId}`,
      html,
      okLabel: 'SAVE RECORD',
      onConfirm: (body) => {
        const technician = (body.querySelector('#mnt-technician')?.value || '').trim();
        const ticketRef = (body.querySelector('#mnt-ticket')?.value || '').trim();
        const symptom = (body.querySelector('#mnt-symptom')?.value || '').trim();
        const findings = (body.querySelector('#mnt-findings')?.value || '').trim();
        const actionsRaw = body.querySelector('#mnt-actions')?.value || '';
        const actionsPerformed = actionsRaw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        const hardwareChanges = (body.querySelector('#mnt-hw')?.value || '').trim();
        const beforeAfter = (body.querySelector('#mnt-ba')?.value || '').trim();
        const notes = (body.querySelector('#mnt-notes')?.value || '').trim();

        if (!symptom && !findings && actionsPerformed.length === 0 && !hardwareChanges && !notes) {
          const errEl = body.querySelector('#mnt-error');
          if (errEl) {
            errEl.textContent = 'Enter at least a symptom, finding, action performed, hardware change, or note.';
            errEl.classList.remove('hidden');
          }
          return false;
        }

        return {
          technician,
          ticketRef,
          symptom,
          findings,
          actionsPerformed,
          hardwareChanges,
          beforeAfter,
          notes,
        };
      },
    });

    if (!payload) return;

    local.busy = true;
    setBusy(1, 'SAVING MAINTENANCE');
    try {
      await api.addMaintenanceRecord(active.machineId, payload);
      toast('Maintenance record added.', 'success');
      await loadAssets(active.machineId);
    } catch (err) {
      toast(`Failed to add maintenance record: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      local.busy = false;
      setBusy(-1);
      render();
    }
  }

  async function purgeRetentionHistory() {
    const api = getAssetsApi();
    if (!api || local.busy) return;
    const days = Number.parseInt(String(local.retentionDays), 10);
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      toast('Enter a valid retention period between 1 and 3650 days.', 'error');
      return;
    }

    const confirmed = await confirmAction(
      'Purge Old History',
      `Delete maintenance records and health history snapshots older than ${days} day(s) across all stored assets. This cannot be undone.`,
      `assets.purgeRetention(${days})`,
      'PURGE HISTORY',
      true
    );
    if (!confirmed) return;

    local.busy = true;
    setBusy(1, 'PURGING HISTORY');
    try {
      const res = await api.purgeRetention(days);
      const count = res && Number.isFinite(res.purgedCount) ? res.purgedCount : 0;
      toast(`Purged ${count} old record(s) older than ${days} day(s).`, 'success');
      await loadAssets(local.selectedMachineId);
    } catch (err) {
      toast(`Retention purge failed: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      local.busy = false;
      setBusy(-1);
      render();
    }
  }

  function handleClick(ev) {
    const target = ev.target && ev.target.closest ? ev.target.closest('button') : null;
    if (!target || !local.root.contains(target)) {
      const row = ev.target && ev.target.closest ? ev.target.closest('tr[data-asset-row]') : null;
      if (row && local.root.contains(row) && row.dataset && row.dataset.assetRow) {
        selectAssetById(row.dataset.assetRow, true);
      }
      return;
    }

    if (target.dataset.assetTab) {
      local.activeTab = target.dataset.assetTab;
      render();
      return;
    }
    if (target.id === 'btn-asset-refresh') {
      loadAssets(local.selectedMachineId);
      return;
    }
    if (target.id === 'btn-asset-collect') {
      collectCurrentPc();
      return;
    }
    if (target.id === 'btn-asset-save-assignment') {
      saveAssignment();
      return;
    }
    if (target.id === 'btn-asset-export') {
      exportReport();
      return;
    }
    if (target.id === 'btn-asset-reeval-health') {
      reevaluateHealthV2();
      return;
    }
    if (target.id === 'btn-asset-add-maint') {
      openAddMaintenanceModal();
      return;
    }
    if (target.id === 'btn-asset-purge') {
      purgeRetentionHistory();
      return;
    }
    if (target.dataset.assetSelect) {
      selectAssetById(target.dataset.assetSelect, true);
      return;
    }
    if (target.dataset.assetOpenPath) {
      openPath(target.dataset.assetOpenPath);
    }
  }

  function handleInputOrChange(ev) {
    const el = ev.target;
    if (!el || !el.id) return;

    if (el.id === 'asset-selector') {
      selectAssetById(el.value, true);
      return;
    }
    if (el.id === 'asset-search') {
      const pos = el.selectionStart;
      local.searchQuery = el.value;
      render();
      const next = local.root.querySelector('#asset-search');
      if (next) {
        next.focus();
        if (typeof pos === 'number') {
          try { next.setSelectionRange(pos, pos); } catch (_) {}
        }
      }
      return;
    }
    if (el.id === 'asset-assign-room') {
      local.assignmentDraft.room = el.value;
      return;
    }
    if (el.id === 'asset-assign-lab') {
      local.assignmentDraft.lab = el.value;
      return;
    }
    if (el.id === 'asset-assign-group') {
      local.assignmentDraft.group = el.value;
      return;
    }
    if (el.id === 'asset-assign-notes') {
      local.assignmentDraft.notes = el.value;
      return;
    }
    if (el.id === 'asset-retention-days') {
      local.retentionDays = el.value;
    }
  }

  function bindEvents() {
    if (!local.root) return;
    local.root.addEventListener('click', handleClick);
    local.root.addEventListener('change', handleInputOrChange);
    local.root.addEventListener('input', (ev) => {
      if (ev.target && ev.target.id !== 'asset-selector') {
        handleInputOrChange(ev);
      }
    });
  }

  function mount(ctx) {
    local.ctx = ctx || local.ctx;
    const container = document.getElementById('screen-assets');
    if (!container) return;
    if (local.mounted && local.root === container) {
      render();
      return;
    }
    local.root = container;
    local.mounted = true;
    bindEvents();
    render();
    loadAssets();
  }

  function onShow(ctx) {
    local.ctx = ctx || local.ctx;
    if (!local.mounted) {
      mount(local.ctx);
      return;
    }
    loadAssets(local.selectedMachineId);
  }

  function onProgress(_data) {
    // Asset operations are request/response; hook kept for uniform plugin contract.
  }

  window.ITToolkitScreens = window.ITToolkitScreens || {};
  window.ITToolkitScreens.assets = {
    mount,
    onShow,
    onProgress,
  };
})();
