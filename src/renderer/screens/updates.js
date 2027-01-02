(() => {
  'use strict';

  const PKG_TABS = [
    { id: 'updates', label: 'Update Center' },
    { id: 'sources', label: 'Sources & Cache' },
    { id: 'baselines', label: 'Baselines' },
    { id: 'schedule', label: 'Schedule' },
  ];

  const SAFE_VERSION_RE = /^[A-Za-z0-9.\-_+]{1,64}$/;
  const SAFE_PKG_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.\-_+]{1,120}$/;

  const DEFAULT_THIRD_PARTY_WARNING =
    'Third-party package managers (Chocolatey / Scoop) execute community-maintained install scripts from external repositories outside WinGet. ' +
    'Review package manifests and publisher trust before enabling or installing.';

  const localState = {
    mounted: false,
    ctx: null,
    root: null,
    activeTab: 'updates',
    policy: {
      excludedIds: [],
      pinnedVersions: {},
      enabledOptionalSources: [],
      cacheEnabled: true,
      maxCacheMb: 2048,
    },
    packages: [],
    selectedIds: new Set(),
    searchQuery: '',
    lastScanMeta: null,
    lastScanWarnings: [],
    lastBulkResult: null,
    sources: [],
    sourcesLoaded: false,
    cacheSummary: null,
    baselines: [],
    baselinesLoaded: false,
    scheduleStatus: null,
    scheduleLoaded: false,
    schedulePreview: null,
    busyOp: false,
    progress: { active: false, percent: 0, text: '', current: 0, total: 0 },
  };

  function getCtx() {
    return localState.ctx || {};
  }

  function getApi() {
    return (typeof window !== 'undefined' && window.ittoolkit && window.ittoolkit.packages)
      ? window.ittoolkit.packages
      : null;
  }

  function esc(val) {
    const fn = getCtx().escapeHtml;
    if (typeof fn === 'function') return fn(val);
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function asciiBar(pct) {
    const fn = getCtx().asciiBar;
    if (typeof fn === 'function') return fn(pct);
    const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    const filled = Math.round((clamped / 100) * 20);
    return `[${'█'.repeat(filled)}${'░'.repeat(20 - filled)}] ${clamped}%`;
  }

  function formatBytes(bytes) {
    const fn = getCtx().formatBytesShort;
    if (typeof fn === 'function') return fn(bytes);
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatDate(raw) {
    if (!raw) return '-';
    const fn = getCtx().formatDateYmd;
    if (typeof fn === 'function') return fn(raw);
    const s = String(raw).trim();
    if (s.includes('T')) return s.slice(0, 16).replace('T', ' ');
    return s;
  }

  function toast(msg, kind = 'info', durationMs = 3000) {
    const fn = getCtx().showToast;
    if (typeof fn === 'function') fn(msg, kind, durationMs);
  }

  function setBusy(delta, label) {
    const fn = getCtx().setBusy;
    if (typeof fn === 'function') fn(delta, label);
  }

  function confirmAction(title, desc, cmd, runLabel = 'RUN', isDanger = false) {
    const fn = getCtx().confirmAction;
    if (typeof fn === 'function') return fn(title, desc, cmd, runLabel, isDanger);
    return Promise.resolve(false);
  }

  function openFormModal(opts) {
    const fn = getCtx().openFormModal;
    if (typeof fn === 'function') return fn(opts);
    return Promise.resolve(null);
  }

  function q(id) {
    return document.getElementById(id);
  }

  function errText(err, fallback) {
    if (!err) return fallback || 'Operation failed.';
    if (typeof err === 'string') return err;
    if (Array.isArray(err.errors) && err.errors.length > 0) return err.errors.join(' | ');
    if (Array.isArray(err.messages) && err.messages.length > 0) return err.messages.join(' | ');
    return err.error || err.summary || err.message || fallback || 'Operation failed.';
  }

  function normalizeTrustState(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (s === 'verified') return { label: 'Verified', tone: 'success', cls: 'pkg-trust-verified' };
    if (s === 'signed') return { label: 'Signed', tone: 'info', cls: 'pkg-trust-signed' };
    if (s === 'invalid') return { label: 'Invalid', tone: 'error', cls: 'pkg-trust-invalid' };
    return { label: 'Unknown', tone: 'warning', cls: 'pkg-trust-unknown' };
  }

  function trustBadgeHtml(rawTrust, reason) {
    const info = normalizeTrustState(rawTrust);
    const titleAttr = reason ? ` title="${esc(reason)}"` : '';
    return `<span class="pkg-status-cell"${titleAttr}>`
      + `<span class="led ${info.tone}"></span>`
      + `<span class="badge ${info.tone} ${info.cls}">${esc(info.label)}</span>`
      + `</span>`;
  }

  function confidenceBadgeHtml(rawConf) {
    const c = String(rawConf || 'None').trim();
    const low = c.toLowerCase();
    const tone = low === 'high' ? 'success' : low === 'medium' ? 'info' : low === 'low' ? 'warning' : '';
    return `<span class="badge${tone ? ` ${tone}` : ''}">${esc(c || 'None')}</span>`;
  }

  function isExcluded(pkgId) {
    const list = Array.isArray(localState.policy && localState.policy.excludedIds)
      ? localState.policy.excludedIds
      : [];
    return list.includes(pkgId);
  }

  function getPinnedVersion(pkgId) {
    const pins = (localState.policy && localState.policy.pinnedVersions && typeof localState.policy.pinnedVersions === 'object')
      ? localState.policy.pinnedVersions
      : {};
    return Object.prototype.hasOwnProperty.call(pins, pkgId) ? pins[pkgId] : null;
  }

  function getPackageStatus(pkg) {
    const excluded = Boolean(pkg.excluded) || isExcluded(pkg.id);
    const pinnedVer = pkg.pinnedVersion || getPinnedVersion(pkg.id);
    if (excluded) return { key: 'excluded', label: 'Excluded', tone: 'warning' };
    if (pinnedVer) return { key: 'pinned', label: `Pinned (${pinnedVer})`, tone: 'info' };
    if (pkg.hasUpdate === false && !pkg.availableVersion) return { key: 'current', label: 'Installed', tone: '' };
    return { key: 'ready', label: 'Ready', tone: 'success' };
  }

  function getFilteredPackages() {
    const term = String(localState.searchQuery || '').trim().toLowerCase();
    if (!term) return localState.packages;
    return localState.packages.filter((p) => {
      const hay = `${p.name || ''} ${p.id || ''} ${p.source || ''} ${p.publisher || ''}`.toLowerCase();
      return hay.includes(term);
    });
  }

  function renderHtml() {
    const tabsHtml = PKG_TABS.map((t) => {
      const cls = t.id === localState.activeTab ? 'retro-btn primary' : 'retro-btn';
      return `<button type="button" class="${cls}" data-pkg-tab="${esc(t.id)}">[ ${esc(t.label)} ]</button>`;
    }).join('');

    return `
      <div class="screen-header">
        <div>
          <h1>UPDATES &amp; PACKAGES</h1>
          <div class="screen-sub mono">UPDATE CENTER, SOURCES, OFFLINE CACHE, BASELINES &amp; SCHEDULED CHECKS</div>
        </div>
        <div class="spacer"></div>
        <span id="pkg-status-badge" class="badge hidden"></span>
      </div>

      <div class="tabs" role="tablist" aria-label="Package manager tabs">
        ${tabsHtml}
      </div>

      <!-- 1. UPDATE CENTER -->
      <div id="pkg-panel-updates" class="pkg-panel">
        <div class="callout warning pkg-safety-callout">
          <span class="mono"><strong>THIRD-PARTY PACKAGE SAFETY:</strong> Packages and optional managers outside verified local catalog manifests come from external repositories. Always verify publisher identity, confidence, and trust state badge (<span class="badge success pkg-trust-verified">VERIFIED</span> / <span class="badge info pkg-trust-signed">SIGNED</span> / <span class="badge warning pkg-trust-unknown">UNKNOWN</span> / <span class="badge error pkg-trust-invalid">INVALID</span>) before installing or upgrading.</span>
        </div>

        <div class="retro-card">
          <div class="retro-card-header">
            <h3>UPDATE CENTER</h3>
            <span id="pkg-updates-count" class="badge">0 PACKAGES</span>
          </div>
          <div class="retro-card-body">
            <div class="pkg-toolbar inline-actions">
              <button type="button" id="pkg-btn-scan" class="retro-btn primary">[ SCAN UPDATES ]</button>
              <button type="button" id="pkg-btn-bulk" class="retro-btn">[ UPDATE SELECTED ]</button>
              <button type="button" id="pkg-btn-select-all" class="retro-btn">[ SELECT ALL ]</button>
              <input id="pkg-search-input" class="pkg-inline-filter" type="text" placeholder="Filter by package, ID, source, or publisher..." aria-label="Filter packages" />
            </div>

            <div id="pkg-bulk-progress" class="pkg-progress hidden"></div>
            <div id="pkg-updates-banner" class="hidden"></div>
            <div id="pkg-updates-kpis" class="pkg-kpi-row"></div>
            <div id="pkg-updates-out">
              <div class="empty-state">
                <h2>NO SCAN DATA</h2>
                <p>Click [ SCAN UPDATES ] to check available package upgrades and evaluate policy/trust states.</p>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 2. SOURCES & CACHE -->
      <div id="pkg-panel-sources" class="pkg-panel hidden">
        <div class="callout warning pkg-safety-callout">
          <span class="mono"><strong>OPTIONAL THIRD-PARTY SOURCES:</strong> ${esc(DEFAULT_THIRD_PARTY_WARNING)}</span>
        </div>

        <div class="retro-card">
          <div class="retro-card-header">
            <h3>PACKAGE SOURCES</h3>
            <button type="button" id="pkg-btn-sources-refresh" class="retro-btn primary compact">[ REFRESH SOURCES ]</button>
          </div>
          <div class="retro-card-body">
            <div id="pkg-sources-out">
              <div class="empty-inline mono">Loading package sources...</div>
            </div>
          </div>
        </div>

        <div class="retro-card">
          <div class="retro-card-header">
            <h3>LOCAL OFFLINE DOWNLOAD CACHE</h3>
            <div class="inline-actions">
              <span id="pkg-cache-badge" class="badge">UNKNOWN</span>
              <button type="button" id="pkg-btn-cache-refresh" class="retro-btn compact">[ REFRESH CACHE ]</button>
            </div>
          </div>
          <div class="retro-card-body">
            <div id="pkg-cache-meta" class="kv-grid"></div>
            <div id="pkg-cache-out">
              <div class="empty-inline mono">No cached installer artifacts loaded yet.</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 3. BASELINES -->
      <div id="pkg-panel-baselines" class="pkg-panel hidden">
        <div class="retro-card">
          <div class="retro-card-header">
            <h3>WORKSTATION BASELINES &amp; LIST TRANSFER</h3>
            <div class="inline-actions">
              <button type="button" id="pkg-btn-baselines-refresh" class="retro-btn compact">[ REFRESH ]</button>
              <button type="button" id="pkg-btn-export-list" class="retro-btn primary compact">[ EXPORT PACKAGE LIST ]</button>
              <button type="button" id="pkg-btn-import-list" class="retro-btn compact">[ IMPORT PACKAGE LIST ]</button>
            </div>
          </div>
          <div class="retro-card-body">
            <div id="pkg-baselines-banner" class="hidden"></div>
            <div id="pkg-baselines-out">
              <div class="empty-inline mono">Loading workstation baselines...</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 4. SCHEDULE -->
      <div id="pkg-panel-schedule" class="pkg-panel hidden">
        <div class="retro-card pkg-schedule-card">
          <div class="retro-card-header">
            <h3>SCHEDULED UPDATE CHECK STATUS</h3>
            <button type="button" id="pkg-btn-sched-refresh" class="retro-btn compact">[ REFRESH STATUS ]</button>
          </div>
          <div class="retro-card-body">
            <div id="pkg-sched-status-out">
              <div class="empty-inline mono">Loading scheduled update check status...</div>
            </div>
          </div>
        </div>

        <div class="retro-card pkg-schedule-card">
          <div class="retro-card-header">
            <h3>CONFIGURE OPT-IN SCHEDULE</h3>
            <span class="badge info">OPT-IN</span>
          </div>
          <div class="retro-card-body">
            <div class="pkg-form-grid">
              <div class="form-field">
                <label for="pkg-sched-cadence">Check Cadence</label>
                <select id="pkg-sched-cadence">
                  <option value="Daily">Daily (09:00)</option>
                  <option value="Weekly" selected>Weekly (Sunday 09:00)</option>
                </select>
              </div>
            </div>

            <div class="callout warning pkg-autoinstall-warning">
              <span class="mono"><strong>AUTO-INSTALL WARNING:</strong> Leaving Auto-Install unchecked runs a safe <strong>check-only</strong> scan. Enabling unattended Auto-Install executes <span class="mono">winget upgrade --all</span> and bypasses IT Toolkit exclusion and version-pin policies. Only enable if explicitly approved for this workstation.</span>
            </div>

            <label class="pkg-check-row mono">
              <input type="checkbox" id="pkg-sched-autoinstall" />
              <span>Enable Auto-Install (opt-in unattended upgrades — NOT recommended)</span>
            </label>

            <div class="inline-actions pkg-form-actions">
              <button type="button" id="pkg-btn-sched-preview" class="retro-btn">[ PREVIEW ]</button>
              <button type="button" id="pkg-btn-sched-save" class="retro-btn primary">[ SAVE SCHEDULE ]</button>
              <button type="button" id="pkg-btn-sched-disable" class="retro-btn danger">[ DISABLE SCHEDULE ]</button>
            </div>

            <div id="pkg-sched-output" class="hidden"></div>
          </div>
        </div>
      </div>
    `;
  }

  function setStatusBadge(text, tone) {
    const badge = q('pkg-status-badge');
    if (!badge) return;
    if (!text) {
      badge.classList.add('hidden');
      badge.textContent = '';
      return;
    }
    badge.className = `badge${tone ? ` ${tone}` : ''}`;
    badge.textContent = text;
    badge.classList.remove('hidden');
  }

  function renderProgressBanner() {
    const el = q('pkg-bulk-progress');
    if (!el) return;
    if (!localState.progress.active) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    const pct = Math.max(0, Math.min(100, Math.round(Number(localState.progress.percent) || 0)));
    const countLabel = localState.progress.total > 0
      ? `(${localState.progress.current}/${localState.progress.total}) `
      : '';
    el.classList.remove('hidden');
    el.innerHTML = `<span class="ascii-bar">${esc(asciiBar(pct))}</span> `
      + `<span class="mono muted">${esc(countLabel + (localState.progress.text || 'Processing packages...'))}</span>`;
  }

  function showBanner(elId, tone, htmlContent) {
    const el = q(elId);
    if (!el) return;
    if (!htmlContent) {
      el.className = 'hidden';
      el.innerHTML = '';
      return;
    }
    el.className = `callout ${tone || 'info'}`;
    el.innerHTML = htmlContent;
  }

  function switchTab(tabId) {
    if (!PKG_TABS.some((t) => t.id === tabId)) return;
    localState.activeTab = tabId;
    if (localState.root) {
      localState.root.querySelectorAll('[data-pkg-tab]').forEach((btn) => {
        btn.classList.toggle('primary', btn.dataset.pkgTab === tabId);
      });
    }
    PKG_TABS.forEach((t) => {
      const panel = q(`pkg-panel-${t.id}`);
      if (panel) panel.classList.toggle('hidden', t.id !== tabId);
    });
    if (tabId === 'sources' && !localState.sourcesLoaded) {
      refreshSourcesAndCache();
    } else if (tabId === 'baselines' && !localState.baselinesLoaded) {
      refreshBaselines();
    } else if (tabId === 'schedule' && !localState.scheduleLoaded) {
      refreshSchedule();
    }
  }

  async function refreshPolicy() {
    const api = getApi();
    if (!api || typeof api.getPolicy !== 'function') return localState.policy;
    try {
      const pol = await api.getPolicy();
      if (pol && typeof pol === 'object') {
        localState.policy = {
          excludedIds: Array.isArray(pol.excludedIds) ? pol.excludedIds : [],
          pinnedVersions: (pol.pinnedVersions && typeof pol.pinnedVersions === 'object') ? pol.pinnedVersions : {},
          enabledOptionalSources: Array.isArray(pol.enabledOptionalSources) ? pol.enabledOptionalSources : [],
          cacheEnabled: typeof pol.cacheEnabled === 'boolean' ? pol.cacheEnabled : true,
          maxCacheMb: Number(pol.maxCacheMb) || 2048,
        };
      }
    } catch (_) {}
    return localState.policy;
  }

  function renderUpdatesTable() {
    const countBadge = q('pkg-updates-count');
    const kpiBox = q('pkg-updates-kpis');
    const out = q('pkg-updates-out');
    const bulkBtn = q('pkg-btn-bulk');
    const selAllBtn = q('pkg-btn-select-all');
    if (!out) return;

    const all = localState.packages;
    const filtered = getFilteredPackages();
    const excludedCount = all.filter((p) => getPackageStatus(p).key === 'excluded').length;
    const pinnedCount = all.filter((p) => getPackageStatus(p).key === 'pinned').length;
    const invalidCount = all.filter((p) => normalizeTrustState(p.trustState).label === 'Invalid').length;
    const selectedCount = all.filter((p) => localState.selectedIds.has(p.id)).length;

    if (countBadge) {
      countBadge.textContent = `${filtered.length} PACKAGE${filtered.length === 1 ? '' : 'S'}`;
    }
    if (bulkBtn) {
      bulkBtn.disabled = localState.busyOp || selectedCount === 0;
      bulkBtn.textContent = selectedCount > 0 ? `[ UPDATE SELECTED (${selectedCount}) ]` : '[ UPDATE SELECTED ]';
    }
    if (selAllBtn) {
      const selectableFiltered = filtered.filter((p) => getPackageStatus(p).key === 'ready');
      const allSelected = selectableFiltered.length > 0 && selectableFiltered.every((p) => localState.selectedIds.has(p.id));
      selAllBtn.textContent = allSelected ? '[ DESELECT ALL ]' : '[ SELECT ALL ]';
      selAllBtn.disabled = localState.busyOp || selectableFiltered.length === 0;
    }

    if (kpiBox) {
      if (!localState.lastScanMeta && all.length === 0) {
        kpiBox.innerHTML = '';
      } else {
        kpiBox.innerHTML = `
          <div class="pkg-kpi"><div class="kv-label">Updates</div><div class="kv-value mono">${esc(all.length)}</div></div>
          <div class="pkg-kpi"><div class="kv-label">Selected</div><div class="kv-value mono">${esc(selectedCount)}</div></div>
          <div class="pkg-kpi"><div class="kv-label">Excluded</div><div class="kv-value mono">${esc(excludedCount)}</div></div>
          <div class="pkg-kpi"><div class="kv-label">Pinned</div><div class="kv-value mono">${esc(pinnedCount)}</div></div>
          <div class="pkg-kpi"><div class="kv-label">Invalid Trust</div><div class="kv-value mono">${esc(invalidCount)}</div></div>
        `;
      }
    }

    if (!localState.lastScanMeta && all.length === 0) {
      out.innerHTML = `
        <div class="empty-state">
          <h2>NO SCAN DATA</h2>
          <p>Click [ SCAN UPDATES ] to check available package upgrades and evaluate policy/trust states.</p>
        </div>`;
      return;
    }

    if (!filtered.length) {
      out.innerHTML = `<div class="empty-inline mono">${all.length === 0 ? 'No package updates available.' : 'No packages match your filter.'}</div>`;
      return;
    }

    const rowsHtml = filtered.map((pkg) => {
      const id = String(pkg.id || '');
      const st = getPackageStatus(pkg);
      const checked = localState.selectedIds.has(id);
      const trustInfo = normalizeTrustState(pkg.trustState);
      const exclLabel = st.key === 'excluded' ? '[ UNEXCLUDE ]' : '[ EXCLUDE ]';
      const pinBtnCls = st.key === 'pinned' ? 'retro-btn compact primary' : 'retro-btn compact';
      const warnTitle = pkg.warning ? ` title="${esc(pkg.warning)}"` : '';
      const rowCls = trustInfo.label === 'Invalid' ? ' class="pkg-row-invalid"' : '';

      return `<tr${rowCls}${warnTitle}>
        <td><input type="checkbox" data-pkg-select="${esc(id)}" aria-label="Select ${esc(pkg.name || id)}"${checked ? ' checked' : ''}${localState.busyOp ? ' disabled' : ''} /></td>
        <td class="cell-wrap"><b>${esc(pkg.name || id)}</b>${pkg.warning ? `<div class="pkg-row-warn mono">${esc(pkg.warning)}</div>` : ''}</td>
        <td class="cell-mono">${esc(id)}</td>
        <td class="cell-mono">${esc(pkg.installedVersion || '-')}</td>
        <td class="cell-mono">${esc(pkg.availableVersion || '-')}</td>
        <td><span class="badge">${esc(pkg.source || 'winget')}</span></td>
        <td class="cell-wrap">${esc(pkg.publisher || 'Unknown')}</td>
        <td>${confidenceBadgeHtml(pkg.matchConfidence)}</td>
        <td>${trustBadgeHtml(pkg.trustState, pkg.trustReason || '')}</td>
        <td><span class="badge${st.tone ? ` ${st.tone}` : ''}">${esc(st.label)}</span></td>
        <td>
          <div class="pkg-row-actions inline-actions">
            <button type="button" class="retro-btn primary compact" data-pkg-action="install" data-pkg-id="${esc(id)}"${localState.busyOp ? ' disabled' : ''}>[ INSTALL/UPDATE ]</button>
            <button type="button" class="${pinBtnCls}" data-pkg-action="pin" data-pkg-id="${esc(id)}" title="${st.key === 'pinned' ? esc(`Pinned to ${getPinnedVersion(id) || pkg.pinnedVersion}`) : 'Pin package version'}"${localState.busyOp ? ' disabled' : ''}>[ PIN ]</button>
            <button type="button" class="retro-btn compact" data-pkg-action="exclude" data-pkg-id="${esc(id)}"${localState.busyOp ? ' disabled' : ''}>${exclLabel}</button>
            <button type="button" class="retro-btn danger compact" data-pkg-action="rollback" data-pkg-id="${esc(id)}"${localState.busyOp ? ' disabled' : ''}>[ ROLLBACK ]</button>
          </div>
        </td>
      </tr>`;
    }).join('');

    out.innerHTML = `<div class="table-wrap"><table class="retro-table pkg-table">
      <thead>
        <tr>
          <th>Sel</th>
          <th>Package</th>
          <th>ID</th>
          <th>Installed Version</th>
          <th>Available Version</th>
          <th>Source</th>
          <th>Publisher</th>
          <th>Confidence</th>
          <th>Trust State</th>
          <th>Status</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table></div>`;
  }

  async function scanUpdates() {
    if (localState.busyOp) return;
    const api = getApi();
    if (!api || typeof api.scanUpdates !== 'function') {
      toast('Packages IPC bridge is unavailable', 'error');
      return;
    }
    localState.busyOp = true;
    const scanBtn = q('pkg-btn-scan');
    if (scanBtn) scanBtn.disabled = true;
    setStatusBadge('SCANNING...', 'primary');
    setBusy(1, 'SCANNING UPDATES');
    renderUpdatesTable();

    try {
      await refreshPolicy();
      const res = await api.scanUpdates({});
      if (!res || typeof res !== 'object') {
        throw new Error('Empty response from package scan.');
      }
      const list = Array.isArray(res.updates) && res.updates.length > 0
        ? res.updates
        : (Array.isArray(res.packages) ? res.packages : []);
      localState.packages = list;
      localState.selectedIds = new Set(
        Array.from(localState.selectedIds).filter((id) => list.some((p) => p.id === id))
      );
      localState.lastScanMeta = {
        offline: Boolean(res.offline),
        scannedAt: res.scannedAt || new Date().toISOString(),
        sourceStatus: res.sourceStatus || 'ok',
        installedCount: Number(res.installedCount || 0),
        catalogCount: Number(res.catalogCount || 0),
      };
      localState.lastScanWarnings = Array.isArray(res.warnings) ? res.warnings : [];

      if (res.offline) {
        showBanner('pkg-updates-banner', 'warning', `<span class="mono">OFFLINE MODE: ${esc(localState.lastScanWarnings.join(' | ') || 'Remote WinGet scan skipped.')}</span>`);
      } else if (res.sourceStatus === 'error' || res.sourceStatus === 'unsupported') {
        showBanner('pkg-updates-banner', 'warning', `<span class="mono">${esc(localState.lastScanWarnings.join(' | ') || 'Update source unavailable.')}</span>`);
      } else if (localState.lastScanWarnings.length > 0) {
        showBanner('pkg-updates-banner', 'warning', `<span class="mono">${esc(localState.lastScanWarnings.join(' | '))}</span>`);
      } else {
        showBanner('pkg-updates-banner', 'info', `<span class="mono">Last scanned: ${esc(formatDate(localState.lastScanMeta.scannedAt))} | ${esc(list.length)} update(s) found | Installed inventory: ${esc(localState.lastScanMeta.installedCount)}</span>`);
      }
      toast(`Update scan complete (${list.length} package(s))`, 'success', 2400);
    } catch (err) {
      showBanner('pkg-updates-banner', 'error', `<span class="mono">Scan failed: ${esc(errText(err))}</span>`);
      toast(`Update scan failed: ${errText(err)}`, 'error');
    } finally {
      localState.busyOp = false;
      localState.progress.active = false;
      renderProgressBanner();
      if (scanBtn) scanBtn.disabled = false;
      setStatusBadge('', '');
      setBusy(-1);
      renderUpdatesTable();
    }
  }

  function toggleSelectAll() {
    const filtered = getFilteredPackages();
    const selectable = filtered.filter((p) => getPackageStatus(p).key === 'ready');
    const allSelected = selectable.length > 0 && selectable.every((p) => localState.selectedIds.has(p.id));
    if (allSelected) {
      for (const p of selectable) localState.selectedIds.delete(p.id);
    } else {
      for (const p of selectable) localState.selectedIds.add(p.id);
    }
    renderUpdatesTable();
  }

  async function runBulkUpdate() {
    if (localState.busyOp) return;
    const api = getApi();
    if (!api || typeof api.bulkUpdate !== 'function') {
      toast('Packages bulkUpdate API is unavailable', 'error');
      return;
    }
    const items = localState.packages
      .filter((p) => localState.selectedIds.has(p.id))
      .map((p) => ({
        packageId: p.id,
        operation: p.availableVersion ? 'Upgrade' : 'Install',
        version: p.availableVersion || '',
        source: p.source || 'winget',
      }));
    if (!items.length) {
      toast('Select at least one package to update', 'warning');
      return;
    }

    const ok = await confirmAction(
      'Bulk Package Update',
      `Upgrade/install ${items.length} selected package(s)? Excluded or pinned packages will be skipped by policy.`,
      items.map((it) => `${it.operation} ${it.packageId}${it.version ? ` -> ${it.version}` : ''} [${it.source}]`).join('\n'),
      'UPDATE SELECTED',
      false
    );
    if (!ok) return;
    if (localState.busyOp) return;

    localState.busyOp = true;
    localState.progress = { active: true, percent: 0, text: `Starting bulk update (${items.length})...`, current: 0, total: items.length };
    renderProgressBanner();
    setStatusBadge('UPDATING...', 'primary');
    setBusy(1, 'BULK UPDATE');
    renderUpdatesTable();

    try {
      const res = await api.bulkUpdate(items, { mode: 'Apply', silent: true });
      localState.lastBulkResult = res;
      const done = Number(res && res.done || 0);
      const failed = Number(res && res.failed || 0);
      const skipped = Number(res && res.skipped || 0);
      const restartList = Array.isArray(res && res.restartPackages) ? res.restartPackages : [];
      const restartNote = (res && res.restartRequired)
        ? ` | REBOOT REQUIRED (${esc(restartList.join(', '))})`
        : '';
      const tone = failed > 0 ? 'warning' : 'info';
      showBanner('pkg-updates-banner', tone, `<span class="mono">Bulk update finished: ${esc(done)} done, ${esc(failed)} failed, ${esc(skipped)} skipped${restartNote}</span>`);
      toast(`Bulk update: ${done} done, ${failed} failed, ${skipped} skipped`, failed > 0 ? 'warning' : 'success', 3800);
    } catch (err) {
      showBanner('pkg-updates-banner', 'error', `<span class="mono">Bulk update failed: ${esc(errText(err))}</span>`);
      toast(`Bulk update failed: ${errText(err)}`, 'error');
    } finally {
      localState.busyOp = false;
      localState.progress.active = false;
      renderProgressBanner();
      setStatusBadge('', '');
      setBusy(-1);
      renderUpdatesTable();
    }
  }

  function findPackageById(pkgId) {
    return localState.packages.find((p) => p.id === pkgId) || null;
  }

  async function runSingleInstallOrUpdate(pkgId) {
    if (localState.busyOp) return;
    const api = getApi();
    if (!api || typeof api.applyOperation !== 'function') {
      toast('Packages applyOperation API is unavailable', 'error');
      return;
    }
    const pkg = findPackageById(pkgId);
    if (!pkg) return;

    const operation = pkg.availableVersion ? 'Upgrade' : 'Install';
    const st = getPackageStatus(pkg);
    const trust = normalizeTrustState(pkg.trustState);
    let force = false;
    const isDanger = trust.label === 'Invalid' || st.key === 'excluded' || st.key === 'pinned';

    let desc = `${operation} "${pkg.name || pkg.id}" (${pkg.id})${pkg.availableVersion ? ` to version ${pkg.availableVersion}` : ''} from ${pkg.source || 'winget'}.`;
    if (trust.label === 'Invalid') {
      desc += ' WARNING: Local trust check reported INVALID signature/hash!';
    }
    if (st.key === 'excluded') {
      desc += ' This package is EXCLUDED by policy. Proceeding will override the exclusion (force=true).';
      force = true;
    } else if (st.key === 'pinned') {
      desc += ` This package is PINNED to ${getPinnedVersion(pkg.id) || pkg.pinnedVersion}. Proceeding will override the pin (force=true).`;
      force = true;
    }

    const ok = await confirmAction(
      `${operation.toUpperCase()} PACKAGE`,
      desc,
      `applyOperation(${operation}, ${pkg.id}, ${pkg.availableVersion || 'latest'}, source=${pkg.source || 'winget'}${force ? ', force=true' : ''})`,
      operation.toUpperCase(),
      isDanger
    );
    if (!ok) return;
    if (localState.busyOp) return;

    localState.busyOp = true;
    setBusy(1, `${operation.toUpperCase()} ${pkg.id}`);
    renderUpdatesTable();
    try {
      const res = await api.applyOperation({
        packageId: pkg.id,
        operation,
        version: pkg.availableVersion || '',
        source: pkg.source || 'winget',
        mode: 'Apply',
        silent: true,
        force,
      });
      const status = String((res && res.status) || 'error').toLowerCase();
      const tone = (status === 'ok') ? 'info' : (status === 'warn' || status === 'skipped' ? 'warning' : 'error');
      const restartNote = (res && res.restartRequired) ? ' | REBOOT REQUIRED' : '';
      showBanner('pkg-updates-banner', tone, `<span class="mono">${esc((res && res.summary) || `${operation} finished (${status})`)}${restartNote}</span>`);
      toast((res && res.summary) || `${operation} ${pkg.id}: ${status}`, status === 'ok' ? 'success' : (status === 'warn' || status === 'skipped' ? 'warning' : 'error'));
    } catch (err) {
      showBanner('pkg-updates-banner', 'error', `<span class="mono">${esc(errText(err))}</span>`);
      toast(`${operation} failed: ${errText(err)}`, 'error');
    } finally {
      localState.busyOp = false;
      localState.progress.active = false;
      renderProgressBanner();
      setBusy(-1);
      renderUpdatesTable();
    }
  }

  async function toggleExcludePackage(pkgId) {
    const api = getApi();
    if (!api || typeof api.savePolicy !== 'function') {
      toast('Packages savePolicy API is unavailable', 'error');
      return;
    }
    if (!SAFE_PKG_ID_RE.test(pkgId)) {
      toast(`Invalid package ID: ${pkgId}`, 'error');
      return;
    }
    const current = Array.isArray(localState.policy.excludedIds) ? [...localState.policy.excludedIds] : [];
    const exists = current.includes(pkgId);
    const nextIds = exists ? current.filter((id) => id !== pkgId) : [...current, pkgId];
    try {
      const saved = await api.savePolicy({ excludedIds: nextIds });
      if (saved && typeof saved === 'object') localState.policy = saved;
      else localState.policy.excludedIds = nextIds;

      localState.packages = localState.packages.map((p) => (
        p.id === pkgId ? { ...p, excluded: !exists } : p
      ));
      if (!exists) localState.selectedIds.delete(pkgId);
      toast(exists ? `Removed ${pkgId} from exclusions` : `Excluded ${pkgId} from upgrades`, 'success', 2200);
      renderUpdatesTable();
    } catch (err) {
      toast(`Policy update failed: ${errText(err)}`, 'error');
    }
  }

  async function openPinModal(pkgId) {
    const api = getApi();
    if (!api || typeof api.savePolicy !== 'function') {
      toast('Packages savePolicy API is unavailable', 'error');
      return;
    }
    const pkg = findPackageById(pkgId);
    const curPin = getPinnedVersion(pkgId) || (pkg && pkg.pinnedVersion) || '';
    const suggested = curPin || (pkg && pkg.installedVersion) || '';

    const result = await openFormModal({
      title: `Pin Version — ${pkgId}`,
      html: `
        <div class="callout info" style="margin-bottom:10px;">
          <span class="mono">Pinning locks upgrades for <b>${esc((pkg && pkg.name) || pkgId)}</b> to the specified version. Leave blank or check Unpin to clear the pin.</span>
        </div>
        <div class="form-field">
          <label for="pkg-pin-version">Target Pinned Version</label>
          <input id="pkg-pin-version" type="text" value="${esc(suggested)}" placeholder="e.g. 1.2.3" />
        </div>
        <label class="pkg-check-row mono" style="margin-top:8px;">
          <input id="pkg-pin-clear" type="checkbox"${curPin ? '' : ' disabled'} />
          <span>Remove existing version pin${curPin ? ` (${esc(curPin)})` : ''}</span>
        </label>
        <div id="pkg-pin-err" class="callout error hidden" style="margin-top:8px;"></div>
      `,
      okLabel: 'SAVE PIN',
      onConfirm: (body) => {
        const errBox = body.querySelector('#pkg-pin-err');
        const clearEl = body.querySelector('#pkg-pin-clear');
        const verEl = body.querySelector('#pkg-pin-version');
        if (clearEl && clearEl.checked) {
          return { action: 'unpin' };
        }
        const ver = String((verEl && verEl.value) || '').trim();
        if (!ver) {
          if (!curPin) {
            errBox.textContent = 'Enter a version string to pin.';
            errBox.classList.remove('hidden');
            return false;
          }
          return { action: 'unpin' };
        }
        if (!SAFE_VERSION_RE.test(ver)) {
          errBox.textContent = 'Invalid version format. Use only letters, digits, dots, hyphens, underscores, or +.';
          errBox.classList.remove('hidden');
          return false;
        }
        return { action: 'pin', version: ver };
      },
    });

    if (!result) return;
    const pinVal = result.action === 'unpin' ? null : result.version;
    try {
      const saved = await api.savePolicy({ pinnedVersions: { [pkgId]: pinVal } });
      if (saved && typeof saved === 'object') {
        localState.policy = saved;
      } else {
        const nextPins = { ...(localState.policy.pinnedVersions || {}) };
        if (pinVal === null) delete nextPins[pkgId];
        else nextPins[pkgId] = pinVal;
        localState.policy.pinnedVersions = nextPins;
      }
      localState.packages = localState.packages.map((p) => (
        p.id === pkgId ? { ...p, pinnedVersion: pinVal } : p
      ));
      toast(pinVal ? `Pinned ${pkgId} to ${pinVal}` : `Unpinned ${pkgId}`, 'success', 2200);
      renderUpdatesTable();
    } catch (err) {
      toast(`Failed to save version pin: ${errText(err)}`, 'error');
    }
  }

  async function openRollbackModal(pkgId) {
    if (localState.busyOp) return;
    const api = getApi();
    if (!api || typeof api.applyOperation !== 'function') {
      toast('Packages applyOperation API is unavailable', 'error');
      return;
    }
    const pkg = findPackageById(pkgId);
    const installed = (pkg && pkg.installedVersion) || 'Unknown';
    const source = (pkg && pkg.source) || 'winget';

    const form = await openFormModal({
      title: `Rollback Package — ${pkgId}`,
      html: `
        <div class="callout error" style="margin-bottom:10px;">
          <span class="mono"><strong>VENDOR-SUPPORT WARNING:</strong> Rolling back <b>${esc((pkg && pkg.name) || pkgId)}</b> (currently <span class="mono">${esc(installed)}</span>) to an older version may remove security fixes, fail if newer configuration/database schemas were migrated, and older installers may no longer be hosted or supported by the vendor.</span>
        </div>
        <div class="form-field">
          <label for="pkg-rb-version">Explicit Target Version (Required)</label>
          <input id="pkg-rb-version" type="text" placeholder="Enter exact older version (e.g. 1.0.0)" />
        </div>
        <label class="pkg-check-row mono" style="margin-top:8px;">
          <input id="pkg-rb-ack" type="checkbox" />
          <span>I understand vendor support and security risks of downgrading</span>
        </label>
        <div id="pkg-rb-err" class="callout error hidden" style="margin-top:8px;"></div>
      `,
      okLabel: 'ROLLBACK',
      onConfirm: (body) => {
        const verEl = body.querySelector('#pkg-rb-version');
        const ackEl = body.querySelector('#pkg-rb-ack');
        const errBox = body.querySelector('#pkg-rb-err');
        const version = String((verEl && verEl.value) || '').trim();
        if (!version) {
          errBox.textContent = 'An explicit target version is required for rollback.';
          errBox.classList.remove('hidden');
          return false;
        }
        if (!SAFE_VERSION_RE.test(version)) {
          errBox.textContent = 'Invalid version format. Use letters, digits, dots, hyphens, underscores, or + (max 64 chars).';
          errBox.classList.remove('hidden');
          return false;
        }
        if (!ackEl || !ackEl.checked) {
          errBox.textContent = 'Confirm the vendor-support warning checkbox before rolling back.';
          errBox.classList.remove('hidden');
          return false;
        }
        return { version };
      },
    });

    if (!form || !form.version) return;
    if (localState.busyOp) return;

    localState.busyOp = true;
    setBusy(1, `ROLLBACK ${pkgId}`);
    renderUpdatesTable();
    try {
      const res = await api.applyOperation({
        packageId: pkgId,
        operation: 'Rollback',
        version: form.version,
        source,
        mode: 'Apply',
        silent: true,
      });
      const status = String((res && res.status) || 'error').toLowerCase();
      const tone = status === 'ok' ? 'info' : (status === 'warn' ? 'warning' : 'error');
      showBanner('pkg-updates-banner', tone, `<span class="mono">${esc((res && res.summary) || `Rollback ${status}`)}</span>`);
      toast((res && res.summary) || `Rollback ${pkgId}: ${status}`, status === 'ok' ? 'success' : (status === 'warn' ? 'warning' : 'error'));
    } catch (err) {
      showBanner('pkg-updates-banner', 'error', `<span class="mono">Rollback failed: ${esc(errText(err))}</span>`);
      toast(`Rollback failed: ${errText(err)}`, 'error');
    } finally {
      localState.busyOp = false;
      localState.progress.active = false;
      renderProgressBanner();
      setBusy(-1);
      renderUpdatesTable();
    }
  }

  /* --- 2. SOURCES & CACHE --- */
  function renderSources() {
    const out = q('pkg-sources-out');
    if (!out) return;
    const sources = localState.sources;
    if (!Array.isArray(sources) || !sources.length) {
      out.innerHTML = '<div class="empty-inline mono">No package sources detected.</div>';
      return;
    }

    const enabledOpt = new Set(
      Array.isArray(localState.policy.enabledOptionalSources) ? localState.policy.enabledOptionalSources : []
    );

    const cardsHtml = sources.map((src) => {
      const id = String(src.id || '').toLowerCase();
      const isOptional = id === 'choco' || id === 'scoop';
      const isThirdParty = Boolean(src.thirdParty) || isOptional;
      const available = Boolean(src.available);
      const enabled = isOptional ? enabledOpt.has(id) : Boolean(src.enabled);
      const warnText = src.warning || (isThirdParty ? DEFAULT_THIRD_PARTY_WARNING : '');

      const toggleHtml = isOptional
        ? `<div class="inline-actions" style="margin-top:10px;">
            <button type="button" class="retro-btn ${enabled ? 'danger' : 'primary'} compact" data-pkg-toggle-source="${esc(id)}">
              ${enabled ? '[ DISABLE SOURCE ]' : '[ ENABLE (OPT-IN) ]'}
            </button>
          </div>`
        : '';

      const warnHtml = isThirdParty
        ? `<div class="callout warning" style="margin-top:10px;"><span class="mono">${esc(warnText)}</span></div>`
        : '';

      return `<div class="retro-card pkg-source-card">
        <div class="retro-card-header">
          <h3>${esc(src.name || id.toUpperCase())}</h3>
          <span class="pkg-status-cell">
            <span class="led ${available ? 'success' : 'error'}"></span>
            <span class="badge ${available ? 'success' : 'error'}">${available ? 'AVAILABLE' : 'UNAVAILABLE'}</span>
          </span>
        </div>
        <div class="retro-card-body">
          <div class="kv-grid">
            <div><div class="kv-label">Source ID</div><div class="kv-value mono">${esc(id)}</div></div>
            <div><div class="kv-label">Policy State</div><div><span class="badge ${enabled ? 'success' : 'warning'}">${enabled ? 'ENABLED' : 'DISABLED'}</span></div></div>
            <div><div class="kv-label">Version</div><div class="kv-value mono">${esc(src.version || '-')}</div></div>
            <div><div class="kv-label">Type</div><div><span class="badge ${isThirdParty ? 'warning' : 'info'}">${isThirdParty ? 'THIRD-PARTY' : 'BUILT-IN'}</span></div></div>
          </div>
          <div class="kv-label" style="margin-top:8px;">Path</div>
          <div class="mono cell-wrap muted">${esc(src.path || '-')}</div>
          ${warnHtml}
          ${toggleHtml}
        </div>
      </div>`;
    }).join('');

    out.innerHTML = `<div class="pkg-sources-grid">${cardsHtml}</div>`;
  }

  function renderCache() {
    const badge = q('pkg-cache-badge');
    const meta = q('pkg-cache-meta');
    const out = q('pkg-cache-out');
    if (!out) return;

    const c = localState.cacheSummary;
    if (!c || typeof c !== 'object') {
      if (badge) {
        badge.className = 'badge';
        badge.textContent = 'UNKNOWN';
      }
      if (meta) meta.innerHTML = '';
      out.innerHTML = '<div class="empty-inline mono">Cache summary unavailable.</div>';
      return;
    }

    const entries = Array.isArray(c.entries) ? c.entries : [];
    const totalBytes = Number(c.totalBytes || 0);
    if (badge) {
      badge.className = `badge ${c.enabled ? 'success' : 'warning'}`;
      badge.textContent = c.enabled ? 'CACHE ENABLED' : 'CACHE DISABLED';
    }
    if (meta) {
      meta.innerHTML = `
        <div><div class="kv-label">Cache Directory</div><div class="kv-value mono cell-wrap">${esc(c.cacheDir || '-')}</div></div>
        <div><div class="kv-label">Total Bytes</div><div class="kv-value mono">${esc(formatBytes(totalBytes))} (${esc(totalBytes)} B)</div></div>
        <div><div class="kv-label">Max Limit</div><div class="kv-value mono">${esc(c.maxCacheMb || 2048)} MB</div></div>
        <div><div class="kv-label">Artifacts</div><div class="kv-value mono">${esc(entries.length)}</div></div>
      `;
    }

    if (!entries.length) {
      out.innerHTML = '<div class="empty-inline mono" style="margin-top:10px;">Local offline download cache is empty.</div>';
      return;
    }

    const rowsHtml = entries.map((e) => {
      const sha = String(e.actualSha256 || e.sha256 || '');
      const shaShort = sha ? `${sha.slice(0, 12)}...` : '-';
      let verifyBadge;
      if (!e.exists) {
        verifyBadge = '<span class="badge error">MISSING</span>';
      } else if (e.hashValid) {
        verifyBadge = '<span class="badge success">SHA-256 OK</span>';
      } else {
        verifyBadge = '<span class="badge error">MISMATCH</span>';
      }
      const bytes = e.actualBytes !== undefined ? e.actualBytes : e.bytes;

      return `<tr>
        <td class="cell-mono"><b>${esc(e.packageId || '-')}</b></td>
        <td class="cell-mono">${esc(e.version || '-')}</td>
        <td><span class="badge">${esc(e.source || 'winget')}</span></td>
        <td class="cell-wrap mono">${esc(e.fileName || e.relativePath || '-')}</td>
        <td class="cell-mono">${esc(formatBytes(bytes))}</td>
        <td class="cell-mono" title="${esc(sha)}">${esc(shaShort)}</td>
        <td>${verifyBadge}</td>
        <td>${trustBadgeHtml(e.trustState, e.trustReason || '')}</td>
        <td class="cell-mono">${esc(formatDate(e.downloadedAt))}</td>
      </tr>`;
    }).join('');

    out.innerHTML = `<div class="table-wrap" style="margin-top:12px;"><table class="retro-table pkg-cache-table">
      <thead>
        <tr>
          <th>Package ID</th>
          <th>Version</th>
          <th>Source</th>
          <th>File</th>
          <th>Size</th>
          <th>SHA-256</th>
          <th>SHA-256 Check</th>
          <th>Trust State</th>
          <th>Downloaded</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table></div>`;
  }

  async function refreshSourcesAndCache() {
    const api = getApi();
    if (!api) {
      toast('Packages IPC bridge is unavailable', 'error');
      return;
    }
    setBusy(1, 'LOADING SOURCES');
    try {
      await refreshPolicy();
      const [sourcesRes, cacheRes] = await Promise.all([
        typeof api.listSources === 'function' ? api.listSources() : Promise.resolve([]),
        typeof api.getCache === 'function' ? api.getCache() : Promise.resolve(null),
      ]);
      localState.sources = Array.isArray(sourcesRes)
        ? sourcesRes
        : (sourcesRes && Array.isArray(sourcesRes.sources) ? sourcesRes.sources : []);
      localState.cacheSummary = cacheRes;
      localState.sourcesLoaded = true;
      renderSources();
      renderCache();
    } catch (err) {
      toast(`Failed to load sources/cache: ${errText(err)}`, 'error');
    } finally {
      setBusy(-1);
    }
  }

  async function toggleOptionalSource(sourceId) {
    const api = getApi();
    if (!api || typeof api.savePolicy !== 'function') {
      toast('Packages savePolicy API is unavailable', 'error');
      return;
    }
    if (sourceId !== 'choco' && sourceId !== 'scoop') return;
    const current = Array.isArray(localState.policy.enabledOptionalSources)
      ? [...localState.policy.enabledOptionalSources]
      : [];
    const isEnabled = current.includes(sourceId);

    if (!isEnabled) {
      const ok = await confirmAction(
        `Enable Third-Party Source (${sourceId.toUpperCase()})`,
        DEFAULT_THIRD_PARTY_WARNING,
        `savePolicy({ enabledOptionalSources: [..., "${sourceId}"] })`,
        'ENABLE OPT-IN',
        true
      );
      if (!ok) return;
    }

    const next = isEnabled ? current.filter((s) => s !== sourceId) : [...current, sourceId];
    try {
      const saved = await api.savePolicy({ enabledOptionalSources: next });
      if (saved && typeof saved === 'object') localState.policy = saved;
      else localState.policy.enabledOptionalSources = next;
      toast(isEnabled ? `Disabled optional source ${sourceId}` : `Enabled optional source ${sourceId} (opt-in)`, 'success', 2400);
      renderSources();
    } catch (err) {
      toast(`Failed to update source policy: ${errText(err)}`, 'error');
    }
  }

  /* --- 3. BASELINES --- */
  function renderBaselines() {
    const out = q('pkg-baselines-out');
    if (!out) return;
    const list = localState.baselines;
    if (!Array.isArray(list) || !list.length) {
      out.innerHTML = '<div class="empty-inline mono">No workstation baselines found.</div>';
      return;
    }

    const cardsHtml = list.map((b) => {
      const apps = Array.isArray(b.apps) ? b.apps : [];
      const reqCount = apps.filter((a) => a && a.required).length;
      const optCount = apps.length - reqCount;
      const appsRows = apps.map((a) => `
        <tr>
          <td class="cell-mono">${esc(a.appId || '-')}</td>
          <td class="cell-mono">${esc(a.wingetId || '(manual/local)')}</td>
          <td><span class="badge ${a.required ? 'primary' : ''}">${a.required ? 'REQUIRED' : 'OPTIONAL'}</span></td>
          <td class="cell-mono">${esc(a.pinnedVersion || '-')}</td>
        </tr>`).join('');

      return `<div class="retro-card pkg-baseline-card">
        <div class="retro-card-header">
          <h3>${esc(b.name || b.id)}</h3>
          <div class="inline-actions">
            <span class="badge mono">${esc(b.id)}</span>
            <span class="badge info">v${esc(b.version || '1.0.0')}</span>
          </div>
        </div>
        <div class="retro-card-body">
          <p class="muted" style="margin-top:0;">${esc(b.description || '')}</p>
          <div class="inline-actions" style="margin-bottom:8px;">
            <span class="badge primary">${esc(reqCount)} REQUIRED</span>
            <span class="badge">${esc(optCount)} OPTIONAL</span>
            <span class="badge">${esc(apps.length)} TOTAL</span>
          </div>
          <div class="table-wrap">
            <table class="retro-table">
              <thead><tr><th>App ID</th><th>WinGet ID</th><th>Requirement</th><th>Pinned</th></tr></thead>
              <tbody>${appsRows || '<tr><td colspan="4" class="muted mono">No baseline apps listed.</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>`;
    }).join('');

    out.innerHTML = `<div class="pkg-baselines-grid">${cardsHtml}</div>`;
  }

  async function refreshBaselines() {
    const api = getApi();
    if (!api || typeof api.listBaselines !== 'function') {
      toast('Packages listBaselines API is unavailable', 'error');
      return;
    }
    setBusy(1, 'LOADING BASELINES');
    try {
      const res = await api.listBaselines();
      localState.baselines = Array.isArray(res)
        ? res
        : (res && Array.isArray(res.baselines) ? res.baselines : []);
      localState.baselinesLoaded = true;
      renderBaselines();
    } catch (err) {
      showBanner('pkg-baselines-banner', 'error', `<span class="mono">Failed to load baselines: ${esc(errText(err))}</span>`);
      toast(`Failed to load baselines: ${errText(err)}`, 'error');
    } finally {
      setBusy(-1);
    }
  }

  async function exportPackageList() {
    const api = getApi();
    if (!api || typeof api.exportList !== 'function') {
      toast('Packages exportList API is unavailable', 'error');
      return;
    }
    try {
      const opts = localState.packages.length > 0 ? { packages: localState.packages } : {};
      const exported = await api.exportList(opts);
      const jsonText = JSON.stringify(exported, null, 2);
      const count = (exported && Array.isArray(exported.packages)) ? exported.packages.length : 0;

      await openFormModal({
        title: `Exported Package List (${count} package(s))`,
        html: `
          <div class="callout info" style="margin-bottom:8px;">
            <span class="mono">Schema v${esc((exported && exported.schemaVersion) || 1)} &middot; Exported ${esc(formatDate(exported && exported.exportedAt))}</span>
          </div>
          <pre class="pre-box mono pkg-export-box">${esc(jsonText)}</pre>
          <div class="inline-actions" style="margin-top:8px;">
            <button type="button" id="pkg-exp-copy" class="retro-btn compact">[ COPY JSON ]</button>
            <button type="button" id="pkg-exp-download" class="retro-btn primary compact">[ DOWNLOAD .JSON ]</button>
          </div>
        `,
        okLabel: 'CLOSE',
        hideCancel: true,
        onRender: (body) => {
          const copyBtn = body.querySelector('#pkg-exp-copy');
          if (copyBtn) {
            copyBtn.addEventListener('click', () => {
              const copyFn = getCtx().copyCmdToClipboard;
              if (typeof copyFn === 'function') {
                copyFn(jsonText, 'package list JSON');
              } else if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                navigator.clipboard.writeText(jsonText).then(
                  () => toast('Copied package list JSON', 'success', 1800),
                  () => toast('Clipboard write failed', 'warning')
                );
              } else {
                toast('Clipboard unavailable', 'warning');
              }
            });
          }
          const dlBtn = body.querySelector('#pkg-exp-download');
          if (dlBtn) {
            dlBtn.addEventListener('click', () => {
              try {
                const stamp = new Date().toISOString().slice(0, 10);
                const blob = new Blob([jsonText], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `package_list_${stamp}.json`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                toast('Downloaded package list JSON', 'success', 2000);
              } catch (err) {
                toast(`Download failed: ${errText(err)}`, 'error');
              }
            });
          }
        },
      });
    } catch (err) {
      toast(`Export failed: ${errText(err)}`, 'error');
    }
  }

  async function openImportPackageListModal() {
    const api = getApi();
    if (!api || typeof api.importList !== 'function') {
      toast('Packages importList API is unavailable', 'error');
      return;
    }

    const modalRes = await openFormModal({
      title: 'Import Package List JSON',
      html: `
        <div class="callout info" style="margin-bottom:8px;">
          <span class="mono">Paste a schemaVersion 1 package list JSON export (or load a .json file). Imported exclusions, pins, and optional source policies are validated strictly before saving.</span>
        </div>
        <div class="form-field">
          <label for="pkg-imp-file">Load JSON File (Optional)</label>
          <input id="pkg-imp-file" type="file" accept=".json,application/json" />
        </div>
        <div class="form-field" style="margin-top:8px;">
          <label for="pkg-imp-text">Package List JSON</label>
          <textarea id="pkg-imp-text" class="mono pkg-import-textarea" rows="10" placeholder='{"schemaVersion": 1, "policy": {}, "packages": []}'></textarea>
        </div>
        <div id="pkg-imp-err" class="callout error hidden" style="margin-top:8px;"></div>
      `,
      okLabel: 'IMPORT',
      onRender: (body) => {
        const fileEl = body.querySelector('#pkg-imp-file');
        const txtEl = body.querySelector('#pkg-imp-text');
        const errBox = body.querySelector('#pkg-imp-err');
        if (fileEl && txtEl) {
          fileEl.addEventListener('change', () => {
            const file = fileEl.files && fileEl.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
              txtEl.value = String(reader.result || '');
              errBox.classList.add('hidden');
            };
            reader.onerror = () => {
              errBox.textContent = 'Failed to read selected file.';
              errBox.classList.remove('hidden');
            };
            reader.readAsText(file);
          });
        }
      },
      onConfirm: (body) => {
        const txtEl = body.querySelector('#pkg-imp-text');
        const errBox = body.querySelector('#pkg-imp-err');
        const raw = String((txtEl && txtEl.value) || '').trim();
        if (!raw) {
          errBox.textContent = 'Paste package list JSON or select a .json file.';
          errBox.classList.remove('hidden');
          return false;
        }
        try {
          JSON.parse(raw);
        } catch (err) {
          errBox.textContent = `Invalid JSON: ${err.message}`;
          errBox.classList.remove('hidden');
          return false;
        }
        return raw;
      },
    });

    if (!modalRes) return;
    try {
      const res = await api.importList(modalRes);
      if (!res || res.ok === false) {
        const msg = errText(res, 'Import validation failed.');
        showBanner('pkg-baselines-banner', 'error', `<span class="mono">Import rejected: ${esc(msg)}</span>`);
        toast(`Import failed: ${msg}`, 'error', 4000);
        return;
      }
      if (res.policy && typeof res.policy === 'object') {
        localState.policy = res.policy;
      } else {
        await refreshPolicy();
      }
      showBanner('pkg-baselines-banner', 'info', `<span class="mono">Imported ${esc(res.importedPackages || 0)} package record(s) and updated policy.</span>`);
      toast(`Imported ${res.importedPackages || 0} package(s)`, 'success', 2800);
      renderUpdatesTable();
    } catch (err) {
      showBanner('pkg-baselines-banner', 'error', `<span class="mono">Import error: ${esc(errText(err))}</span>`);
      toast(`Import error: ${errText(err)}`, 'error');
    }
  }

  /* --- 4. SCHEDULE --- */
  function renderScheduleStatus() {
    const out = q('pkg-sched-status-out');
    if (!out) return;
    const res = localState.scheduleStatus;
    if (!res) {
      out.innerHTML = '<div class="empty-inline mono">Schedule status not loaded yet.</div>';
      return;
    }
    const d = (res.data && typeof res.data === 'object') ? res.data : {};
    const enabled = Boolean(d.enabled);
    const exists = Boolean(d.exists);
    const restricted = Boolean(d.restricted);

    const warnHtml = restricted
      ? `<div class="callout warning" style="margin-bottom:10px;"><span class="mono">${esc(res.summary || 'Task Scheduler access is restricted or unavailable.')}</span></div>`
      : (d.autoInstall
        ? '<div class="callout warning" style="margin-bottom:10px;"><span class="mono">Auto-Install is currently ACTIVE on this scheduled task (bypasses exclusion/pin policies).</span></div>'
        : '');

    out.innerHTML = `
      ${warnHtml}
      <div class="kv-grid">
        <div><div class="kv-label">Task Name</div><div class="kv-value mono">${esc(d.taskName || 'ITToolkit_UpdateCheck')}</div></div>
        <div><div class="kv-label">Status</div><div class="pkg-status-cell"><span class="led ${enabled ? 'success' : ''}"></span><span class="badge ${enabled ? 'success' : ''}">${enabled ? 'ENABLED' : 'DISABLED'}</span></div></div>
        <div><div class="kv-label">Task State</div><div class="kv-value mono">${esc(d.state || (exists ? 'Ready' : 'absent'))}</div></div>
        <div><div class="kv-label">Cadence</div><div class="kv-value mono">${esc(d.schedule || '-')}</div></div>
        <div><div class="kv-label">Mode</div><div><span class="badge ${d.autoInstall ? 'warning' : 'info'}">${d.autoInstall ? 'AUTO-INSTALL' : 'CHECK-ONLY'}</span></div></div>
        <div><div class="kv-label">Last Run</div><div class="kv-value mono">${esc(formatDate(d.lastRunTime))}</div></div>
        <div><div class="kv-label">Next Run</div><div class="kv-value mono">${esc(formatDate(d.nextRunTime))}</div></div>
      </div>
      ${d.actionExecute ? `<div class="kv-label" style="margin-top:10px;">Configured Command</div><pre class="pre-box mono">${esc(`${d.actionExecute} ${d.actionArguments || ''}`.trim())}</pre>` : ''}
      <div class="mono muted" style="margin-top:6px;">${esc(res.summary || '')}</div>
    `;

    const cadenceEl = q('pkg-sched-cadence');
    if (cadenceEl && (d.schedule === 'Daily' || d.schedule === 'Weekly')) {
      cadenceEl.value = d.schedule;
    }
    const autoEl = q('pkg-sched-autoinstall');
    if (autoEl) {
      autoEl.checked = false;
    }
  }

  async function refreshSchedule() {
    const api = getApi();
    if (!api || typeof api.getSchedule !== 'function') {
      toast('Packages getSchedule API is unavailable', 'error');
      return;
    }
    setBusy(1, 'LOADING SCHEDULE');
    try {
      const res = await api.getSchedule();
      localState.scheduleStatus = res;
      localState.scheduleLoaded = true;
      renderScheduleStatus();
    } catch (err) {
      const out = q('pkg-sched-status-out');
      if (out) out.innerHTML = `<div class="callout error"><span class="mono">Failed to load schedule: ${esc(errText(err))}</span></div>`;
      toast(`Failed to load schedule: ${errText(err)}`, 'error');
    } finally {
      setBusy(-1);
    }
  }

  async function runScheduleAction(mode, operation) {
    const api = getApi();
    if (!api || typeof api.setSchedule !== 'function') {
      toast('Packages setSchedule API is unavailable', 'error');
      return;
    }
    const cadenceEl = q('pkg-sched-cadence');
    const autoEl = q('pkg-sched-autoinstall');
    const out = q('pkg-sched-output');
    const schedule = (cadenceEl && cadenceEl.value === 'Daily') ? 'Daily' : 'Weekly';
    const autoInstall = Boolean(autoEl && autoEl.checked);

    if (mode === 'Apply' && operation === 'Enable' && autoInstall) {
      const ok = await confirmAction(
        'Enable Unattended Auto-Install?',
        'Auto-Install executes "winget upgrade --all" unattended and bypasses IT Toolkit exclusion and version-pin policies. Check-only mode is safer.',
        `setSchedule({ mode: "Apply", operation: "Enable", schedule: "${schedule}", autoInstall: true })`,
        'ENABLE AUTO-INSTALL',
        true
      );
      if (!ok) return;
    } else if (mode === 'Apply' && operation === 'Disable') {
      const ok = await confirmAction(
        'Disable Scheduled Update Check',
        'Remove the IT Toolkit scheduled update check task from Windows Task Scheduler?',
        'setSchedule({ mode: "Apply", operation: "Disable" })',
        'DISABLE',
        false
      );
      if (!ok) return;
    }

    setBusy(1, `${mode.toUpperCase()} SCHEDULE`);
    try {
      const res = await api.setSchedule({
        mode,
        operation,
        schedule,
        autoInstall: operation === 'Enable' ? autoInstall : false,
      });
      const st = String((res && res.status) || 'error').toLowerCase();
      const tone = st === 'ok' ? 'info' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error');
      const msgs = Array.isArray(res && res.messages) ? res.messages : [];
      const warns = Array.isArray(res && res.warnings) ? res.warnings : [];
      const lines = [...warns, ...msgs].filter(Boolean);

      if (out) {
        out.className = `callout ${tone}`;
        out.innerHTML = `<div class="mono"><b>${esc((res && res.summary) || `Schedule ${mode}: ${st}`)}</b></div>`
          + (lines.length ? `<pre class="pre-box mono" style="margin-top:8px;">${esc(lines.join('\n'))}</pre>` : '');
      }
      toast((res && res.summary) || `Schedule ${mode}: ${st}`, st === 'ok' ? 'success' : (st === 'warn' ? 'warning' : 'error'));

      if (mode === 'Apply') {
        await refreshSchedule();
      }
    } catch (err) {
      if (out) {
        out.className = 'callout error';
        out.innerHTML = `<span class="mono">Schedule request failed: ${esc(errText(err))}</span>`;
      }
      toast(`Schedule error: ${errText(err)}`, 'error');
    } finally {
      setBusy(-1);
    }
  }

  function bindEvents() {
    if (!localState.root) return;

    localState.root.addEventListener('click', (e) => {
      const tabBtn = e.target.closest('[data-pkg-tab]');
      if (tabBtn) {
        switchTab(tabBtn.dataset.pkgTab);
        return;
      }

      const actBtn = e.target.closest('[data-pkg-action]');
      if (actBtn) {
        const action = actBtn.dataset.pkgAction;
        const pkgId = actBtn.dataset.pkgId || '';
        if (!pkgId) return;
        if (action === 'install') runSingleInstallOrUpdate(pkgId);
        else if (action === 'pin') openPinModal(pkgId);
        else if (action === 'exclude') toggleExcludePackage(pkgId);
        else if (action === 'rollback') openRollbackModal(pkgId);
        return;
      }

      const srcBtn = e.target.closest('[data-pkg-toggle-source]');
      if (srcBtn) {
        toggleOptionalSource(srcBtn.dataset.pkgToggleSource);
        return;
      }

      const btn = e.target.closest('button');
      if (!btn || !btn.id) return;
      switch (btn.id) {
        case 'pkg-btn-scan': scanUpdates(); break;
        case 'pkg-btn-bulk': runBulkUpdate(); break;
        case 'pkg-btn-select-all': toggleSelectAll(); break;
        case 'pkg-btn-sources-refresh': refreshSourcesAndCache(); break;
        case 'pkg-btn-cache-refresh': refreshSourcesAndCache(); break;
        case 'pkg-btn-baselines-refresh': refreshBaselines(); break;
        case 'pkg-btn-export-list': exportPackageList(); break;
        case 'pkg-btn-import-list': openImportPackageListModal(); break;
        case 'pkg-btn-sched-refresh': refreshSchedule(); break;
        case 'pkg-btn-sched-preview': runScheduleAction('Preview', 'Enable'); break;
        case 'pkg-btn-sched-save': runScheduleAction('Apply', 'Enable'); break;
        case 'pkg-btn-sched-disable': runScheduleAction('Apply', 'Disable'); break;
        default: break;
      }
    });

    localState.root.addEventListener('change', (e) => {
      const selCb = e.target.closest('[data-pkg-select]');
      if (!selCb) return;
      const pkgId = selCb.dataset.pkgSelect;
      if (!pkgId) return;
      if (selCb.checked) localState.selectedIds.add(pkgId);
      else localState.selectedIds.delete(pkgId);
      renderUpdatesTable();
    });

    localState.root.addEventListener('input', (e) => {
      if (e.target && e.target.id === 'pkg-search-input') {
        localState.searchQuery = e.target.value || '';
        renderUpdatesTable();
      }
    });
  }

  function ensureMounted(ctx) {
    if (ctx) localState.ctx = ctx;
    if (localState.mounted && localState.root) return true;
    const container = document.getElementById('screen-updates');
    if (!container) return false;
    localState.root = container;
    container.innerHTML = renderHtml();
    bindEvents();
    localState.mounted = true;
    switchTab(localState.activeTab);
    return true;
  }

  function onProgress(data) {
    if (!data || data.source !== 'packages') return;
    const pct = Math.max(0, Math.min(100, Math.round(Number(data.percent) || 0)));
    localState.progress = {
      active: pct < 100,
      percent: pct,
      text: String(data.text || ''),
      current: Number(data.current || 0),
      total: Number(data.total || 0),
    };
    renderProgressBanner();
  }

  window.ITToolkitScreens = window.ITToolkitScreens || {};
  window.ITToolkitScreens.updates = {
    mount(ctx) {
      ensureMounted(ctx);
    },
    onShow(ctx) {
      if (!ensureMounted(ctx)) return;
      if (localState.activeTab === 'sources' && !localState.sourcesLoaded) {
        refreshSourcesAndCache();
      } else if (localState.activeTab === 'baselines' && !localState.baselinesLoaded) {
        refreshBaselines();
      } else if (localState.activeTab === 'schedule' && !localState.scheduleLoaded) {
        refreshSchedule();
      }
    },
    onProgress,
  };
})();
