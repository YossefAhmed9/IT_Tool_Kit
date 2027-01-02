(() => {
  'use strict';

  const PKG_TABS = [
    { id: 'updates', label: 'Update Center' },
    { id: 'bios', label: 'CPU & GPU BIOS' },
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
    biosLoaded: false,
    biosData: null,
    biosWuData: null,
    cpuPkgPath: '',
    cpuPkgInspect: null,
    cpuPkgPreview: null,
    gpuSelectedIndex: 0,
    gpuPkgPath: '',
    gpuPkgInspect: null,
    gpuPkgPreview: null,
    gpuFlasherPath: '',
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
          <div class="screen-sub mono">UPDATE CENTER, CPU &amp; GPU BIOS/FIRMWARE, SOURCES, OFFLINE CACHE, BASELINES &amp; SCHEDULED CHECKS</div>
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

      <!-- 1B. CPU & GPU BIOS / FIRMWARE -->
      <div id="pkg-panel-bios" class="pkg-panel hidden">
        <div class="callout error pkg-safety-callout">
          <span class="mono"><strong>CRITICAL FIRMWARE SAFETY:</strong> Never power off, unplug AC, or interrupt a BIOS/VBIOS flash — interrupted flashing can permanently brick a motherboard or GPU. Always suspend BitLocker (1 reboot) and export your recovery key before CPU/System BIOS updates, back up discrete GPU VBIOS before flashing, and verify SHA-256 hashes &amp; publisher signatures.</span>
        </div>

        <div class="retro-card">
          <div class="retro-card-header">
            <h3>FIRMWARE &amp; BIOS PRE-FLIGHT</h3>
            <span id="pkg-bios-badge" class="badge">NOT SCANNED</span>
          </div>
          <div class="retro-card-body">
            <div class="pkg-toolbar inline-actions">
              <button type="button" id="pkg-btn-bios-scan" class="retro-btn primary">[ SCAN CPU &amp; GPU BIOS ]</button>
              <button type="button" id="pkg-btn-bios-wu" class="retro-btn">[ CHECK WINDOWS FIRMWARE UPDATES ]</button>
              <button type="button" id="pkg-btn-bios-wu-open" class="retro-btn">[ OPEN WINDOWS OPTIONAL UPDATES ]</button>
            </div>
            <div id="pkg-bios-banner" class="hidden"></div>
            <div id="pkg-bios-preflight" class="pkg-bios-preflight">
              <div class="empty-inline mono">Click [ SCAN CPU &amp; GPU BIOS ] to inspect CPU microcode, motherboard UEFI/BIOS, GPU VBIOS, power, and BitLocker readiness.</div>
            </div>
          </div>
        </div>

        <div id="pkg-bios-wu-card" class="retro-card hidden">
          <div class="retro-card-header">
            <h3>WINDOWS FIRMWARE &amp; DISPLAY UPDATES</h3>
            <span id="pkg-bios-wu-badge" class="badge info">READY</span>
          </div>
          <div class="retro-card-body">
            <div id="pkg-bios-wu-out"></div>
          </div>
        </div>

        <div class="pkg-bios-grid">
          <!-- LEFT: CPU / SYSTEM BIOS -->
          <div class="retro-card pkg-bios-card">
            <div class="retro-card-header">
              <h3>CPU / SYSTEM BIOS &amp; MICROCODE</h3>
              <span id="pkg-bios-cpu-badge" class="badge">UEFI/BIOS</span>
            </div>
            <div class="retro-card-body">
              <div id="pkg-bios-cpu-info">
                <div class="empty-inline mono">No CPU/System BIOS inspection loaded yet.</div>
              </div>

              <div class="pkg-bios-section-title mono">OFFICIAL OEM &amp; MICROCODE DOWNLOADS</div>
              <div id="pkg-bios-cpu-links" class="pkg-bios-links">
                <div class="empty-inline mono">Scan first to load vendor-matched support links.</div>
              </div>

              <div class="pkg-bios-section-title mono">LOCAL CPU / SYSTEM BIOS PACKAGE</div>
              <div class="pkg-bios-path-row">
                <input id="pkg-bios-cpu-path" type="text" placeholder="Path to OEM BIOS .exe, .msi, .cab, or raw .cap/.bin/.rom image..." aria-label="CPU BIOS package path" />
                <button type="button" id="pkg-btn-bios-cpu-browse" class="retro-btn compact">[ BROWSE... ]</button>
              </div>
              <div class="inline-actions" style="margin-top:8px;">
                <button type="button" id="pkg-btn-bios-cpu-verify" class="retro-btn compact">[ VERIFY / PREVIEW ]</button>
                <button type="button" id="pkg-btn-bios-cpu-launch" class="retro-btn danger compact" disabled>[ LAUNCH CPU BIOS UPDATER ]</button>
                <button type="button" id="pkg-btn-bios-uefi" class="retro-btn danger compact" disabled>[ REBOOT TO UEFI SETUP ]</button>
              </div>
              <div id="pkg-bios-cpu-verify" class="pkg-bios-verify-box hidden"></div>
            </div>
          </div>

          <!-- RIGHT: GPU BIOS (VBIOS) -->
          <div class="retro-card pkg-bios-card">
            <div class="retro-card-header">
              <h3>GPU BIOS (VBIOS) UPDATE</h3>
              <span id="pkg-bios-gpu-badge" class="badge">VBIOS</span>
            </div>
            <div class="retro-card-body">
              <div id="pkg-bios-gpu-list">
                <div class="empty-inline mono">No GPU VBIOS inspection loaded yet.</div>
              </div>

              <div class="pkg-bios-section-title mono">DETECTED FLASHERS &amp; SAVED VBIOS BACKUPS</div>
              <div id="pkg-bios-gpu-flashers" class="pkg-bios-subbox"></div>
              <div id="pkg-bios-gpu-backups" class="pkg-bios-subbox"></div>

              <div class="pkg-bios-section-title mono">OFFICIAL GPU FIRMWARE &amp; VBIOS LOOKUP</div>
              <div id="pkg-bios-gpu-links" class="pkg-bios-links">
                <div class="empty-inline mono">Scan first to load GPU vendor support links.</div>
              </div>

              <div class="pkg-bios-section-title mono">VBIOS BACKUP (DISCRETE GPUS)</div>
              <div class="pkg-bios-form-row">
                <div class="form-field">
                  <label for="pkg-bios-gpu-select">Target GPU</label>
                  <select id="pkg-bios-gpu-select"><option value="0">GPU #0 (scan first)</option></select>
                </div>
              </div>
              <div class="pkg-bios-path-row" style="margin-top:6px;">
                <input id="pkg-bios-gpu-flasher" type="text" placeholder="Optional nvflash64.exe / amdvbflash.exe path (auto-detected if on PATH/tools)..." aria-label="GPU flasher path" />
                <button type="button" id="pkg-btn-bios-flasher-browse" class="retro-btn compact">[ BROWSE FLASHER... ]</button>
              </div>
              <div class="inline-actions" style="margin-top:8px;">
                <button type="button" id="pkg-btn-bios-backup-preview" class="retro-btn compact">[ PREVIEW BACKUP ]</button>
                <button type="button" id="pkg-btn-bios-backup" class="retro-btn primary compact">[ BACKUP VBIOS ]</button>
              </div>

              <div class="pkg-bios-section-title mono">LOCAL GPU BIOS UPDATER OR ROM</div>
              <div class="pkg-bios-path-row">
                <input id="pkg-bios-gpu-path" type="text" placeholder="Path to vendor GPU firmware .exe or verified .rom/.bin..." aria-label="GPU BIOS updater or ROM path" />
                <button type="button" id="pkg-btn-bios-gpu-browse" class="retro-btn compact">[ BROWSE... ]</button>
              </div>
              <div class="inline-actions" style="margin-top:8px;">
                <button type="button" id="pkg-btn-bios-gpu-verify" class="retro-btn compact">[ VERIFY / PREVIEW ]</button>
                <button type="button" id="pkg-btn-bios-gpu-launch" class="retro-btn danger compact" disabled>[ LAUNCH GPU BIOS UPDATE ]</button>
              </div>
              <div id="pkg-bios-gpu-verify" class="pkg-bios-verify-box hidden"></div>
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
    if (tabId === 'bios' && !localState.biosLoaded) {
      refreshBiosInfo();
    } else if (tabId === 'sources' && !localState.sourcesLoaded) {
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

  /* --- 1B. CPU & GPU BIOS / FIRMWARE --- */
  function openHttpsUrl(rawUrl) {
    const url = String(rawUrl || '').trim();
    if (!/^https:\/\//i.test(url)) {
      toast('Blocked non-HTTPS external URL', 'warning');
      return;
    }
    const sysApi = (typeof window !== 'undefined' && window.ittoolkit && window.ittoolkit.system)
      ? window.ittoolkit.system
      : null;
    if (!sysApi || typeof sysApi.openExternal !== 'function') {
      toast('External browser bridge is unavailable', 'error');
      return;
    }
    Promise.resolve(sysApi.openExternal(url)).then((ok) => {
      if (!ok) toast('Failed to open link in browser', 'warning');
    }).catch(() => toast('Failed to open link in browser', 'warning'));
  }

  function getSelectedGpu() {
    const gpus = (localState.biosData && Array.isArray(localState.biosData.gpus)) ? localState.biosData.gpus : [];
    const idx = Number(localState.gpuSelectedIndex) || 0;
    return gpus.find((g) => Number(g.index) === idx) || gpus[0] || null;
  }

  function renderBiosVerifyBox(elId, inspectRes, previewRes, extraNotes = []) {
    const el = q(elId);
    if (!el) return;
    if (!inspectRes && !previewRes) {
      el.className = 'pkg-bios-verify-box hidden';
      el.innerHTML = '';
      return;
    }
    const info = (inspectRes && inspectRes.data) || (previewRes && previewRes.data && previewRes.data.package) || {};
    const trust = info.trustState || 'Unknown';
    const sha = String(info.sha256 || '');
    const warnings = [];
    if (inspectRes && Array.isArray(inspectRes.messages)) warnings.push(...inspectRes.messages);
    if (previewRes && Array.isArray(previewRes.messages)) warnings.push(...previewRes.messages);
    if (Array.isArray(extraNotes)) warnings.push(...extraNotes);
    const dedupWarnings = Array.from(new Set(warnings.filter(Boolean)));
    const cmd = (previewRes && previewRes.data && previewRes.data.command) ? previewRes.data.command : '';
    const tone = trust === 'Invalid' || (previewRes && previewRes.status === 'fail')
      ? 'error'
      : (dedupWarnings.length > 0 || (previewRes && previewRes.status === 'warn') ? 'warning' : 'info');

    el.className = `pkg-bios-verify-box callout ${tone}`;
    el.innerHTML = `
      <div class="inline-actions" style="justify-content:space-between; flex-wrap:wrap; gap:6px;">
        <span class="mono"><b>${esc(info.fileName || 'Package')}</b> (${esc(formatBytes(info.bytes || 0))} &middot; ${esc(info.packageKind || info.extension || '-')})</span>
        ${trustBadgeHtml(trust, info.signatureMsg || '')}
      </div>
      <div class="kv-grid" style="margin-top:6px;">
        <div><div class="kv-label">Signature Status</div><div class="kv-value mono">${esc(info.signatureStatus || '-')}</div></div>
        <div><div class="kv-label">Publisher</div><div class="kv-value mono cell-wrap">${esc(info.publisher || 'Not signed / Unknown')}</div></div>
      </div>
      ${sha ? `<div class="kv-label" style="margin-top:6px;">SHA-256</div><div class="mono pkg-bios-sha">${esc(sha)}</div>` : ''}
      ${cmd ? `<div class="kv-label" style="margin-top:6px;">Command Preview</div><pre class="pre-box mono">${esc(cmd)}</pre>` : ''}
      ${previewRes && previewRes.summary ? `<div class="mono" style="margin-top:6px;"><b>${esc(previewRes.summary)}</b></div>` : ''}
      ${dedupWarnings.length ? `<ul class="pkg-bios-warn-list mono">${dedupWarnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    `;
  }

  function renderBiosActionButtons() {
    const data = localState.biosData;
    const cpuBtn = q('pkg-btn-bios-cpu-launch');
    const uefiBtn = q('pkg-btn-bios-uefi');
    const gpuBtn = q('pkg-btn-bios-gpu-launch');

    if (cpuBtn) {
      const hasCpuInspect = Boolean(localState.cpuPkgInspect && localState.cpuPkgInspect.data);
      const kind = hasCpuInspect ? localState.cpuPkgInspect.data.packageKind : '';
      const trust = hasCpuInspect ? localState.cpuPkgInspect.data.trustState : '';
      const onBattery = Boolean(data && data.preflight && data.preflight.power && data.preflight.power.hasBattery && !data.preflight.power.onAcPower);
      cpuBtn.disabled = localState.busyOp || !hasCpuInspect || kind === 'raw_rom_image' || trust === 'Invalid' || onBattery;
    }

    if (uefiBtn) {
      const isUefi = Boolean(data && data.system && data.system.firmwareMode === 'UEFI');
      uefiBtn.disabled = localState.busyOp || !isUefi;
      uefiBtn.title = isUefi ? 'Schedule reboot directly into UEFI firmware settings' : 'Requires UEFI boot mode';
    }

    if (gpuBtn) {
      const hasGpuInspect = Boolean(localState.gpuPkgInspect && localState.gpuPkgInspect.data);
      const kind = hasGpuInspect ? localState.gpuPkgInspect.data.packageKind : '';
      const trust = hasGpuInspect ? localState.gpuPkgInspect.data.trustState : '';
      const selGpu = getSelectedGpu();
      const blockedIgpuRom = kind === 'raw_rom_image' && Boolean(selGpu && selGpu.isIntegrated);
      const failedPreview = Boolean(localState.gpuPkgPreview && (localState.gpuPkgPreview.status === 'fail' || localState.gpuPkgPreview.status === 'error'));
      gpuBtn.disabled = localState.busyOp || !hasGpuInspect || trust === 'Invalid' || blockedIgpuRom || failedPreview;
    }
  }

  function renderBiosScreen() {
    const d = localState.biosData;
    const topBadge = q('pkg-bios-badge');
    const pfBox = q('pkg-bios-preflight');
    const cpuBadge = q('pkg-bios-cpu-badge');
    const cpuInfo = q('pkg-bios-cpu-info');
    const cpuLinks = q('pkg-bios-cpu-links');
    const gpuBadge = q('pkg-bios-gpu-badge');
    const gpuList = q('pkg-bios-gpu-list');
    const gpuFlashers = q('pkg-bios-gpu-flashers');
    const gpuBackups = q('pkg-bios-gpu-backups');
    const gpuLinks = q('pkg-bios-gpu-links');
    const gpuSelect = q('pkg-bios-gpu-select');

    if (!d) {
      renderBiosActionButtons();
      return;
    }

    const cpu = d.cpu || {};
    const sys = d.system || {};
    const pf = d.preflight || {};
    const power = pf.power || {};
    const bl = pf.bitlocker || {};
    const gpus = Array.isArray(d.gpus) ? d.gpus : [];
    const esrt = Array.isArray(d.esrt) ? d.esrt : [];
    const oems = Array.isArray(d.oemUpdaters) ? d.oemUpdaters : [];
    const flashers = Array.isArray(d.flashers) ? d.flashers : [];
    const backups = Array.isArray(d.backups) ? d.backups : [];

    if (topBadge) {
      topBadge.className = 'badge success';
      topBadge.textContent = `${sys.firmwareMode || 'BIOS'} | ${gpus.length} GPU${gpus.length === 1 ? '' : 'S'}`;
    }

    if (pfBox) {
      const pwrTone = (power.hasBattery && !power.onAcPower) ? 'error' : 'success';
      const pwrLabel = power.hasBattery
        ? `${power.onAcPower ? 'AC CONNECTED' : 'ON BATTERY'}${power.chargePercent !== null && power.chargePercent !== undefined ? ` (${power.chargePercent}%)` : ''}`
        : 'DESKTOP / AC POWER';

      const blStatus = String(bl.status || 'unknown_needs_admin');
      const blMeta = blStatus === 'active'
        ? { label: 'ACTIVE (SUSPEND FIRST)', tone: 'error' }
        : blStatus === 'suspended'
          ? { label: 'SUSPENDED', tone: 'warning' }
          : blStatus === 'not_encrypted'
            ? { label: 'NOT ENCRYPTED', tone: 'success' }
            : { label: 'UNKNOWN (ELEVATE)', tone: 'warning' };

      const blActions = (pf.isAdmin && blStatus === 'active')
        ? `<div class="inline-actions" style="margin-top:8px;">
            <button type="button" id="pkg-btn-bios-bl-suspend" class="retro-btn compact warning">[ SUSPEND BITLOCKER (1 REBOOT) ]</button>
            <button type="button" id="pkg-btn-bios-bl-export" class="retro-btn compact">[ EXPORT RECOVERY KEY ]</button>
          </div>`
        : '';

      pfBox.innerHTML = `
        <div class="pkg-kpi-row">
          <div class="pkg-kpi"><div class="kv-label">Elevation</div><div><span class="badge ${pf.isAdmin ? 'success' : 'warning'}">${pf.isAdmin ? 'ADMIN' : 'USER (ELEVATE)'}</span></div></div>
          <div class="pkg-kpi"><div class="kv-label">Power</div><div><span class="badge ${pwrTone}">${esc(pwrLabel)}</span></div></div>
          <div class="pkg-kpi"><div class="kv-label">BitLocker (C:)</div><div><span class="badge ${blMeta.tone}">${esc(blMeta.label)}</span></div></div>
          <div class="pkg-kpi"><div class="kv-label">Pending Reboot</div><div><span class="badge ${pf.pendingReboot ? 'warning' : 'success'}">${pf.pendingReboot ? 'REBOOT PENDING' : 'CLEAR'}</span></div></div>
          <div class="pkg-kpi"><div class="kv-label">Boot / Secure Boot</div><div><span class="badge ${sys.firmwareMode === 'UEFI' ? 'info' : 'warning'}">${esc(sys.firmwareMode || 'Unknown')} / ${esc(sys.secureBoot || 'Unknown')}</span></div></div>
        </div>
        ${blActions}
      `;
    }

    if (cpuBadge) {
      const oldBios = Number(sys.biosAgeYears || 0) > 3;
      cpuBadge.className = `badge ${oldBios ? 'warning' : 'info'}`;
      cpuBadge.textContent = oldBios ? `BIOS ${sys.biosAgeYears}Y OLD` : (sys.smbiosVer || 'BIOS');
    }

    if (cpuInfo) {
      const esrtRows = esrt.map((e) => `
        <tr>
          <td class="cell-wrap">${esc(e.name || e.deviceId)}</td>
          <td class="cell-mono">${esc(e.driverVersion || '-')}</td>
          <td class="cell-mono">${esc(e.driverDate || '-')}</td>
          <td><span class="badge ${e.status === 'OK' ? 'success' : 'warning'}">${esc(e.status || '-')}</span></td>
        </tr>`).join('');
      const oemHtml = oems.length
        ? `<div class="kv-label" style="margin-top:8px;">Detected OEM Updaters</div><div class="pkg-bios-links">${oems.map((o) => `<span class="badge info" title="${esc(o.path)}">${esc(o.name)}</span>`).join('')}</div>`
        : '';
      const tpm = sys.tpm || {};
      cpuInfo.innerHTML = `
        <div class="kv-grid">
          <div><div class="kv-label">CPU</div><div class="kv-value mono cell-wrap">${esc(cpu.name || '-')}</div></div>
          <div><div class="kv-label">Microcode Rev</div><div class="kv-value mono">${esc(cpu.microcodeRevision || 'Unknown')}</div></div>
          <div><div class="kv-label">Cores / Threads</div><div class="kv-value mono">${esc(cpu.cores || '-')}C / ${esc(cpu.logicalProcessors || '-')}T (${esc(cpu.socket || '-')})</div></div>
          <div><div class="kv-label">System Model</div><div class="kv-value mono cell-wrap">${esc(`${sys.manufacturer || ''} ${sys.model || ''}`.trim() || '-')}</div></div>
          <div><div class="kv-label">Motherboard</div><div class="kv-value mono cell-wrap">${esc(`${sys.boardMfg || ''} ${sys.boardProduct || ''}`.trim() || '-')}</div></div>
          <div><div class="kv-label">Current BIOS</div><div class="kv-value mono">${esc(sys.smbiosVer || '-')} (${esc(sys.biosDate || '-')}, ${esc(sys.biosAgeYears || 0)}y)</div></div>
          <div><div class="kv-label">BIOS Vendor / Serial</div><div class="kv-value mono cell-wrap">${esc(sys.biosMfg || '-')} / ${esc(sys.serialNumber || '-')}</div></div>
          <div><div class="kv-label">TPM</div><div class="kv-value mono">${tpm.present ? esc(`${tpm.enabled ? 'Enabled' : 'Disabled'} (${tpm.version || 'present'})`) : 'Not detected / needs admin'}</div></div>
        </div>
        ${oemHtml}
        ${esrt.length ? `<div class="kv-label" style="margin-top:8px;">UEFI ESRT Firmware Resources (${esrt.length})</div><div class="table-wrap"><table class="retro-table"><thead><tr><th>Resource</th><th>Version</th><th>Date</th><th>Status</th></tr></thead><tbody>${esrtRows}</tbody></table></div>` : ''}
      `;
    }

    if (cpuLinks) {
      const links = Array.isArray(d.cpuBiosLinks) ? d.cpuBiosLinks : [];
      cpuLinks.innerHTML = links.length
        ? links.map((l) => `<button type="button" class="retro-btn compact" data-bios-open-url="${esc(l.url)}">[ ${esc(l.label)} ]</button>`).join('')
        : '<div class="empty-inline mono">No vendor links available.</div>';
    }

    if (gpuBadge) {
      const discreteCount = gpus.filter((g) => !g.isIntegrated).length;
      gpuBadge.className = `badge ${discreteCount > 0 ? 'info' : ''}`;
      gpuBadge.textContent = `${gpus.length} GPU${gpus.length === 1 ? '' : 'S'} (${discreteCount} DISCRETE)`;
    }

    if (gpuList) {
      gpuList.innerHTML = gpus.length
        ? gpus.map((g) => `
          <div class="pkg-bios-gpu-item">
            <div class="inline-actions" style="justify-content:space-between; flex-wrap:wrap; gap:6px;">
              <span class="mono"><b>GPU #${esc(g.index)}: ${esc(g.name || 'Display Adapter')}</b></span>
              <span class="badge ${g.isIntegrated ? 'warning' : 'info'}">${g.isIntegrated ? 'INTEGRATED GPU' : 'DISCRETE GPU'}</span>
            </div>
            <div class="kv-grid" style="margin-top:6px;">
              <div><div class="kv-label">Vendor / Partner</div><div class="kv-value mono">${esc(g.vendor || '-')} / ${esc(g.boardPartner || '-')}</div></div>
              <div><div class="kv-label">VBIOS Version</div><div class="kv-value mono">${esc(g.vbiosVersion || 'Unavailable')}</div></div>
              <div><div class="kv-label">PCI IDs</div><div class="kv-value mono">${esc(`VEN_${g.pciVendorId || '????'} DEV_${g.pciDeviceId || '????'}${g.pciSubsysId ? ` SUBSYS_${g.pciSubsysId}` : ''}`)}</div></div>
              <div><div class="kv-label">Driver / VRAM</div><div class="kv-value mono">${esc(g.driverVersion || '-')} (${esc(g.driverDate || '-')}) &middot; ${esc(g.vramMb || 0)} MB</div></div>
            </div>
            ${g.isIntegrated ? '<div class="mono muted" style="margin-top:6px; font-size:11px;">Integrated GPU firmware updates through the motherboard UEFI/BIOS — do not flash a standalone VBIOS ROM.</div>' : ''}
          </div>`).join('')
        : '<div class="empty-inline mono">No graphics adapters detected.</div>';
    }

    if (gpuFlashers) {
      gpuFlashers.innerHTML = flashers.length
        ? `<div class="kv-label">Detected Flashers</div><div class="pkg-bios-links">${flashers.map((f) => `<span class="badge success" title="${esc(f.path)}">${esc(f.name)} (${esc(f.vendor)})</span>`).join('')}</div>`
        : '<div class="mono muted">No local nvflash / amdvbflash detected on PATH or tools/. Browse manually or download below.</div>';
    }

    if (gpuBackups) {
      gpuBackups.innerHTML = backups.length
        ? `<div class="kv-label">Saved VBIOS Backups (${backups.length})</div><div class="mono" style="font-size:11px;">${backups.slice(0, 5).map((b) => `<div class="cell-wrap">${esc(b.name)} (${esc(formatBytes(b.bytes))}, ${esc(formatDate(b.modifiedAt))})</div>`).join('')}</div>`
        : '<div class="mono muted">No saved VBIOS backups in backups/bios/ yet.</div>';
    }

    if (gpuLinks) {
      const links = Array.isArray(d.gpuBiosLinks) ? d.gpuBiosLinks : [];
      gpuLinks.innerHTML = links.length
        ? links.map((l) => `<button type="button" class="retro-btn compact" data-bios-open-url="${esc(l.url)}">[ ${esc(l.label)} ]</button>`).join('')
        : '<div class="empty-inline mono">No GPU vendor links available.</div>';
    }

    if (gpuSelect) {
      const curIdx = Number(localState.gpuSelectedIndex) || 0;
      gpuSelect.innerHTML = gpus.length
        ? gpus.map((g) => `<option value="${esc(g.index)}"${Number(g.index) === curIdx ? ' selected' : ''}>GPU #${esc(g.index)}: ${esc(g.name)} (${g.isIntegrated ? 'iGPU' : esc(g.vendor)})</option>`).join('')
        : '<option value="0">No GPU detected</option>';
      if (gpus.length && !gpus.some((g) => Number(g.index) === curIdx)) {
        const firstDiscrete = gpus.find((g) => !g.isIntegrated) || gpus[0];
        localState.gpuSelectedIndex = Number(firstDiscrete.index) || 0;
        gpuSelect.value = String(localState.gpuSelectedIndex);
      }
    }

    const cpuPathEl = q('pkg-bios-cpu-path');
    if (cpuPathEl && cpuPathEl.value !== localState.cpuPkgPath) cpuPathEl.value = localState.cpuPkgPath;
    const gpuPathEl = q('pkg-bios-gpu-path');
    if (gpuPathEl && gpuPathEl.value !== localState.gpuPkgPath) gpuPathEl.value = localState.gpuPkgPath;
    const gpuFlasherEl = q('pkg-bios-gpu-flasher');
    if (gpuFlasherEl && gpuFlasherEl.value !== localState.gpuFlasherPath) gpuFlasherEl.value = localState.gpuFlasherPath;

    renderBiosVerifyBox('pkg-bios-cpu-verify', localState.cpuPkgInspect, localState.cpuPkgPreview);
    const backupsNow = backups.length;
    const gpuExtra = (localState.gpuPkgInspect && backupsNow === 0)
      ? ['No saved VBIOS backup exists yet. Back up your current VBIOS before flashing!']
      : [];
    renderBiosVerifyBox('pkg-bios-gpu-verify', localState.gpuPkgInspect, localState.gpuPkgPreview, gpuExtra);
    renderBiosActionButtons();
  }

  function renderBiosWuResults() {
    const card = q('pkg-bios-wu-card');
    const badge = q('pkg-bios-wu-badge');
    const out = q('pkg-bios-wu-out');
    if (!card || !out) return;
    const res = localState.biosWuData;
    if (!res) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    const data = (res.data && typeof res.data === 'object') ? res.data : {};
    const fw = Array.isArray(data.firmwareUpdates) ? data.firmwareUpdates : [];
    const disp = Array.isArray(data.displayDriverUpdates) ? data.displayDriverUpdates : [];
    if (badge) {
      const tone = res.status === 'ok' ? (fw.length ? 'info' : 'success') : 'warning';
      badge.className = `badge ${tone}`;
      badge.textContent = `${fw.length} FW / ${disp.length} GPU`;
    }
    const renderRows = (list) => list.map((u) => `
      <tr>
        <td class="cell-wrap">${esc(u.title || '-')}</td>
        <td class="cell-mono">${esc(u.driverClass || '-')}</td>
        <td class="cell-wrap">${esc(u.manufacturer || '-')}</td>
        <td class="cell-mono">${esc(formatDate(u.driverDate))}</td>
      </tr>`).join('');
    out.innerHTML = `
      <div class="mono muted" style="margin-bottom:8px;">${esc(res.summary || '')}</div>
      ${fw.length ? `<div class="kv-label">Firmware / BIOS Updates</div><div class="table-wrap"><table class="retro-table"><thead><tr><th>Title</th><th>Class</th><th>Manufacturer</th><th>Date</th></tr></thead><tbody>${renderRows(fw)}</tbody></table></div>` : '<div class="mono muted">No pending Windows Update firmware/BIOS packages found.</div>'}
      ${disp.length ? `<div class="kv-label" style="margin-top:10px;">Display Driver Updates</div><div class="table-wrap"><table class="retro-table"><thead><tr><th>Title</th><th>Class</th><th>Manufacturer</th><th>Date</th></tr></thead><tbody>${renderRows(disp)}</tbody></table></div>` : ''}
    `;
  }

  async function refreshBiosInfo() {
    if (localState.busyOp) return;
    const api = getApi();
    if (!api || typeof api.inspectBios !== 'function') {
      toast('BIOS inspection IPC bridge is unavailable', 'error');
      return;
    }
    localState.busyOp = true;
    setBusy(1, 'SCANNING BIOS/VBIOS');
    renderBiosActionButtons();
    try {
      const res = await api.inspectBios();
      if (!res || res.status !== 'ok' || !res.data) {
        showBanner('pkg-bios-banner', 'warning', `<span class="mono">${esc(errText(res, 'BIOS inspection failed.'))}</span>`);
      } else {
        localState.biosData = res.data;
        localState.biosLoaded = true;
        showBanner('pkg-bios-banner', 'info', `<span class="mono">${esc(res.summary || 'BIOS/VBIOS scan complete.')}</span>`);
        toast('CPU & GPU BIOS scan complete', 'success', 2200);
      }
      renderBiosScreen();
    } catch (err) {
      showBanner('pkg-bios-banner', 'error', `<span class="mono">BIOS scan failed: ${esc(errText(err))}</span>`);
      toast(`BIOS scan failed: ${errText(err)}`, 'error');
    } finally {
      localState.busyOp = false;
      setBusy(-1);
      renderBiosActionButtons();
    }
  }

  async function checkBiosWindowsUpdates() {
    if (localState.busyOp) return;
    const api = getApi();
    if (!api || typeof api.checkFirmwareUpdates !== 'function') {
      toast('checkFirmwareUpdates API is unavailable', 'error');
      return;
    }
    localState.busyOp = true;
    setBusy(1, 'CHECKING FIRMWARE UPDATES');
    renderBiosActionButtons();
    try {
      const res = await api.checkFirmwareUpdates({});
      localState.biosWuData = res;
      renderBiosWuResults();
      const tone = res && res.status === 'ok' ? 'info' : 'warning';
      showBanner('pkg-bios-banner', tone, `<span class="mono">${esc((res && res.summary) || 'Checked Windows Update.')}</span>`);
    } catch (err) {
      showBanner('pkg-bios-banner', 'error', `<span class="mono">Windows Update check failed: ${esc(errText(err))}</span>`);
      toast(`Windows Update check failed: ${errText(err)}`, 'error');
    } finally {
      localState.busyOp = false;
      setBusy(-1);
      renderBiosActionButtons();
    }
  }

  async function openWindowsOptionalUpdates() {
    const api = getApi();
    if (!api || typeof api.runBiosAction !== 'function') return;
    try {
      const res = await api.runBiosAction({ operation: 'OpenWindowsUpdate', mode: 'Apply' });
      if (res && res.status === 'ok') toast('Opened Windows Optional Updates', 'success', 2200);
      else toast(errText(res, 'Could not open Windows Optional Updates'), 'warning');
    } catch (err) {
      toast(`Failed to open Windows Update: ${errText(err)}`, 'error');
    }
  }

  async function handleBitlockerHelper(op) {
    const actionsApi = (typeof window !== 'undefined' && window.ittoolkit && window.ittoolkit.actions)
      ? window.ittoolkit.actions
      : null;
    if (!actionsApi || typeof actionsApi.run !== 'function') {
      toast('Actions IPC bridge is unavailable', 'error');
      return;
    }
    const isSuspend = op === 'Suspend';
    const ok = await confirmAction(
      isSuspend ? 'Suspend BitLocker on C: (1 Reboot)' : 'Export BitLocker Recovery Key (C:)',
      isSuspend
        ? 'Temporarily suspends BitLocker protection on C: for 1 reboot so a BIOS/UEFI update does not trigger recovery mode. Export your recovery key first.'
        : 'Writes the BitLocker recovery password protector for C: to a text file in reports/. Never logged to console or audit log.',
      isSuspend ? 'storage_bitlocker Apply Operation=Suspend MountPoint=C: RebootCount=1' : 'storage_bitlocker Apply Operation=ExportKey MountPoint=C:',
      isSuspend ? 'SUSPEND 1 REBOOT' : 'EXPORT KEY',
      isSuspend
    );
    if (!ok) return;
    localState.busyOp = true;
    setBusy(1, isSuspend ? 'SUSPENDING BITLOCKER' : 'EXPORTING BITLOCKER KEY');
    try {
      const params = isSuspend
        ? { Operation: 'Suspend', MountPoint: 'C:', RebootCount: 1 }
        : { Operation: 'ExportKey', MountPoint: 'C:' };
      const res = await actionsApi.run('storage_bitlocker', 'Apply', params);
      const tone = res && res.status === 'ok' ? 'info' : 'warning';
      showBanner('pkg-bios-banner', tone, `<span class="mono">${esc((res && res.summary) || 'BitLocker action completed.')}</span>`);
      toast((res && res.summary) || 'BitLocker updated', res && res.status === 'ok' ? 'success' : 'warning', 3600);
      if (isSuspend && res && res.status === 'ok') {
        localState.busyOp = false;
        setBusy(-1);
        await refreshBiosInfo();
        return;
      }
    } catch (err) {
      toast(`BitLocker error: ${errText(err)}`, 'error');
    } finally {
      if (localState.busyOp) {
        localState.busyOp = false;
        setBusy(-1);
      }
      renderBiosActionButtons();
    }
  }

  async function pickBiosFile(kind) {
    const api = getApi();
    if (!api || typeof api.pickBiosFile !== 'function') {
      toast('File picker bridge is unavailable', 'error');
      return;
    }
    try {
      const chosen = await api.pickBiosFile(kind);
      if (!chosen) return;
      if (kind === 'cpu') {
        localState.cpuPkgPath = chosen;
        localState.cpuPkgInspect = null;
        localState.cpuPkgPreview = null;
        const el = q('pkg-bios-cpu-path');
        if (el) el.value = chosen;
        renderBiosVerifyBox('pkg-bios-cpu-verify', null, null);
      } else if (kind === 'gpu') {
        localState.gpuPkgPath = chosen;
        localState.gpuPkgInspect = null;
        localState.gpuPkgPreview = null;
        const el = q('pkg-bios-gpu-path');
        if (el) el.value = chosen;
        renderBiosVerifyBox('pkg-bios-gpu-verify', null, null);
      } else if (kind === 'flasher') {
        localState.gpuFlasherPath = chosen;
        const el = q('pkg-bios-gpu-flasher');
        if (el) el.value = chosen;
      }
      renderBiosActionButtons();
    } catch (err) {
      toast(`File picker error: ${errText(err)}`, 'error');
    }
  }

  async function verifyBiosPackage(target) {
    if (localState.busyOp) return;
    const api = getApi();
    if (!api || typeof api.inspectBiosPackage !== 'function' || typeof api.runBiosAction !== 'function') {
      toast('BIOS verification API is unavailable', 'error');
      return;
    }
    const inputEl = q(target === 'cpu' ? 'pkg-bios-cpu-path' : 'pkg-bios-gpu-path');
    const pkgPath = String((inputEl && inputEl.value) || '').trim();
    if (!pkgPath) {
      toast(`Select a ${target.toUpperCase()} BIOS file first`, 'warning');
      return;
    }
    if (target === 'cpu') localState.cpuPkgPath = pkgPath;
    else localState.gpuPkgPath = pkgPath;
    const flasherEl = q('pkg-bios-gpu-flasher');
    const flasherPath = target === 'gpu' ? String((flasherEl && flasherEl.value) || '').trim() : '';
    if (target === 'gpu') localState.gpuFlasherPath = flasherPath;

    localState.busyOp = true;
    setBusy(1, `VERIFYING ${target.toUpperCase()} BIOS`);
    renderBiosActionButtons();
    try {
      const inspectRes = await api.inspectBiosPackage(pkgPath);
      const previewRes = await api.runBiosAction({
        operation: target === 'cpu' ? 'LaunchCpuBiosUpdater' : 'LaunchGpuBiosUpdater',
        mode: 'Preview',
        packagePath: pkgPath,
        flasherPath: target === 'gpu' ? flasherPath : '',
        gpuIndex: Number(localState.gpuSelectedIndex) || 0,
        confirmDangerous: false,
      });
      if (target === 'cpu') {
        localState.cpuPkgInspect = inspectRes;
        localState.cpuPkgPreview = previewRes;
        renderBiosVerifyBox('pkg-bios-cpu-verify', inspectRes, previewRes);
      } else {
        localState.gpuPkgInspect = inspectRes;
        localState.gpuPkgPreview = previewRes;
        const backupsCount = (localState.biosData && Array.isArray(localState.biosData.backups)) ? localState.biosData.backups.length : 0;
        const extra = backupsCount === 0 ? ['No saved VBIOS backup exists yet. Back up your current VBIOS before flashing!'] : [];
        renderBiosVerifyBox('pkg-bios-gpu-verify', inspectRes, previewRes, extra);
      }
      if (previewRes && (previewRes.status === 'fail' || previewRes.status === 'error')) {
        toast(previewRes.summary || 'Verification blocked this package', 'error', 4200);
      } else {
        toast('Package verified — review SHA-256 & warnings before launching', 'info', 2800);
      }
    } catch (err) {
      toast(`Verification failed: ${errText(err)}`, 'error');
    } finally {
      localState.busyOp = false;
      setBusy(-1);
      renderBiosActionButtons();
    }
  }

  async function openTypedBiosConfirm({ title, warningHtml, phrase, okLabel }) {
    return openFormModal({
      title,
      html: `
        <div class="callout error" style="margin-bottom:10px;">
          <span class="mono">${warningHtml}</span>
        </div>
        <label class="pkg-check-row mono">
          <input id="pkg-bios-confirm-chk" type="checkbox" />
          <span>I confirm power is stable, data is backed up, and I accept firmware update risk.</span>
        </label>
        <div class="form-field" style="margin-top:8px;">
          <label for="pkg-bios-confirm-txt">Type <span class="mono"><b>${esc(phrase)}</b></span> to confirm</label>
          <input id="pkg-bios-confirm-txt" type="text" placeholder="${esc(phrase)}" autocomplete="off" />
        </div>
        <div id="pkg-bios-confirm-err" class="callout error hidden" style="margin-top:8px;"></div>
      `,
      okLabel,
      onConfirm: (body) => {
        const chk = body.querySelector('#pkg-bios-confirm-chk');
        const txt = body.querySelector('#pkg-bios-confirm-txt');
        const err = body.querySelector('#pkg-bios-confirm-err');
        if (!chk || !chk.checked) {
          err.textContent = 'Check the confirmation box before continuing.';
          err.classList.remove('hidden');
          return false;
        }
        if (String((txt && txt.value) || '').trim() !== phrase) {
          err.textContent = `Type "${phrase}" exactly to proceed.`;
          err.classList.remove('hidden');
          return false;
        }
        return true;
      },
    });
  }

  async function launchCpuBiosUpdater() {
    if (localState.busyOp) return;
    const api = getApi();
    if (!api || typeof api.runBiosAction !== 'function') return;
    const pkgPath = String(localState.cpuPkgPath || (q('pkg-bios-cpu-path') && q('pkg-bios-cpu-path').value) || '').trim();
    if (!pkgPath || !localState.cpuPkgInspect) {
      toast('Verify a CPU BIOS package first', 'warning');
      return;
    }
    const blStatus = localState.biosData && localState.biosData.preflight && localState.biosData.preflight.bitlocker
      ? localState.biosData.preflight.bitlocker.status
      : '';
    const blWarn = blStatus === 'active' ? ' <b>WARNING: BitLocker is currently ACTIVE on C:!</b> Suspend it first to avoid recovery prompts.' : '';
    const confirmed = await openTypedBiosConfirm({
      title: 'Launch CPU / System BIOS Updater',
      warningHtml: `Launching <b>${esc(localState.cpuPkgInspect.data.fileName || pkgPath)}</b> starts the vendor firmware updater UI. Power loss during flashing can brick the motherboard.${blWarn}`,
      phrase: 'UPDATE CPU BIOS',
      okLabel: 'LAUNCH UPDATER',
    });
    if (!confirmed) return;

    localState.busyOp = true;
    setBusy(1, 'LAUNCHING CPU BIOS UPDATER');
    renderBiosActionButtons();
    try {
      const res = await api.runBiosAction({
        operation: 'LaunchCpuBiosUpdater',
        mode: 'Apply',
        packagePath: pkgPath,
        confirmDangerous: true,
      });
      const tone = res && res.status === 'ok' ? 'info' : (res && res.status === 'warn' ? 'warning' : 'error');
      showBanner('pkg-bios-banner', tone, `<span class="mono">${esc((res && res.summary) || 'BIOS launch result received.')}</span>`);
      toast((res && res.summary) || 'BIOS updater finished', res && res.status === 'ok' ? 'success' : 'warning', 4500);
    } catch (err) {
      showBanner('pkg-bios-banner', 'error', `<span class="mono">CPU BIOS launch failed: ${esc(errText(err))}</span>`);
      toast(`CPU BIOS launch failed: ${errText(err)}`, 'error');
    } finally {
      localState.busyOp = false;
      setBusy(-1);
      renderBiosActionButtons();
    }
  }

  async function rebootToUefiSetup() {
    if (localState.busyOp) return;
    const api = getApi();
    if (!api || typeof api.runBiosAction !== 'function') return;
    const confirmed = await openTypedBiosConfirm({
      title: 'Reboot to UEFI Firmware Setup',
      warningHtml: 'This schedules <b>shutdown.exe /r /fw /t 5</b> to restart this computer directly into UEFI BIOS Setup in 5 seconds. Save all open work first.',
      phrase: 'REBOOT TO UEFI',
      okLabel: 'REBOOT NOW',
    });
    if (!confirmed) return;

    localState.busyOp = true;
    setBusy(1, 'REBOOTING TO UEFI');
    renderBiosActionButtons();
    try {
      const res = await api.runBiosAction({
        operation: 'RebootToUefi',
        mode: 'Apply',
        confirmDangerous: true,
      });
      const tone = res && res.status === 'ok' ? 'warning' : 'error';
      showBanner('pkg-bios-banner', tone, `<span class="mono">${esc((res && res.summary) || 'UEFI reboot request sent.')}</span>`);
      toast((res && res.summary) || 'Reboot scheduled', res && res.status === 'ok' ? 'warning' : 'error', 4500);
    } catch (err) {
      toast(`Reboot to UEFI failed: ${errText(err)}`, 'error');
    } finally {
      localState.busyOp = false;
      setBusy(-1);
      renderBiosActionButtons();
    }
  }

  async function runGpuBackup(mode) {
    if (localState.busyOp) return;
    const api = getApi();
    if (!api || typeof api.runBiosAction !== 'function') return;
    const gpuIndex = Number(localState.gpuSelectedIndex) || 0;
    const flasherEl = q('pkg-bios-gpu-flasher');
    const flasherPath = String((flasherEl && flasherEl.value) || '').trim();
    localState.gpuFlasherPath = flasherPath;

    if (mode === 'Apply') {
      const ok = await confirmAction(
        'Backup GPU VBIOS',
        `Read and save the current VBIOS ROM from GPU #${gpuIndex} into backups/bios/ using NVFlash/AMDVBFlash.`,
        `BackupGpuVbios gpuIndex=${gpuIndex}${flasherPath ? ` flasher="${flasherPath}"` : ' (auto-detected)'}`,
        'BACKUP VBIOS',
        false
      );
      if (!ok) return;
    }

    localState.busyOp = true;
    setBusy(1, mode === 'Preview' ? 'PREVIEWING VBIOS BACKUP' : 'BACKING UP VBIOS');
    renderBiosActionButtons();
    try {
      const res = await api.runBiosAction({
        operation: 'BackupGpuVbios',
        mode,
        gpuIndex,
        flasherPath,
        confirmDangerous: false,
      });
      const tone = res && res.status === 'ok' ? 'info' : (res && res.status === 'warn' ? 'warning' : 'error');
      const cmdNote = (res && res.data && res.data.command) ? ` | ${res.data.command}` : '';
      showBanner('pkg-bios-banner', tone, `<span class="mono">${esc((res && res.summary) || 'Backup result received.')}${esc(cmdNote)}</span>`);
      toast((res && res.summary) || `Backup ${mode} done`, res && res.status === 'ok' ? 'success' : 'warning', 3800);
      if (mode === 'Apply' && res && res.status === 'ok' && res.data && Array.isArray(res.data.backups) && localState.biosData) {
        localState.biosData.backups = res.data.backups;
        renderBiosScreen();
      }
    } catch (err) {
      toast(`VBIOS backup failed: ${errText(err)}`, 'error');
    } finally {
      localState.busyOp = false;
      setBusy(-1);
      renderBiosActionButtons();
    }
  }

  async function launchGpuBiosUpdate() {
    if (localState.busyOp) return;
    const api = getApi();
    if (!api || typeof api.runBiosAction !== 'function') return;
    const pkgPath = String(localState.gpuPkgPath || (q('pkg-bios-gpu-path') && q('pkg-bios-gpu-path').value) || '').trim();
    const flasherPath = String(localState.gpuFlasherPath || (q('pkg-bios-gpu-flasher') && q('pkg-bios-gpu-flasher').value) || '').trim();
    const gpuIndex = Number(localState.gpuSelectedIndex) || 0;
    if (!pkgPath || !localState.gpuPkgInspect) {
      toast('Verify a GPU BIOS updater or ROM first', 'warning');
      return;
    }
    const backupsCount = (localState.biosData && Array.isArray(localState.biosData.backups)) ? localState.biosData.backups.length : 0;
    const backupWarn = backupsCount === 0 ? ' <b>WARNING: No saved VBIOS backup found yet!</b>' : '';
    const confirmed = await openTypedBiosConfirm({
      title: 'Launch GPU BIOS (VBIOS) Update',
      warningHtml: `Flashing GPU #${esc(gpuIndex)} with <b>${esc(localState.gpuPkgInspect.data.fileName || pkgPath)}</b> is irreversible without a working backup or dual-BIOS switch. No mismatch override flags (-6/-f) are passed.${backupWarn}`,
      phrase: 'UPDATE GPU BIOS',
      okLabel: 'LAUNCH UPDATE',
    });
    if (!confirmed) return;

    localState.busyOp = true;
    setBusy(1, 'LAUNCHING GPU BIOS UPDATE');
    renderBiosActionButtons();
    try {
      const res = await api.runBiosAction({
        operation: 'LaunchGpuBiosUpdater',
        mode: 'Apply',
        packagePath: pkgPath,
        flasherPath,
        gpuIndex,
        confirmDangerous: true,
      });
      const tone = res && res.status === 'ok' ? 'info' : (res && res.status === 'warn' ? 'warning' : 'error');
      showBanner('pkg-bios-banner', tone, `<span class="mono">${esc((res && res.summary) || 'GPU BIOS launch result received.')}</span>`);
      toast((res && res.summary) || 'GPU BIOS updater launched', res && res.status === 'ok' ? 'success' : 'warning', 4500);
    } catch (err) {
      showBanner('pkg-bios-banner', 'error', `<span class="mono">GPU BIOS launch failed: ${esc(errText(err))}</span>`);
      toast(`GPU BIOS launch failed: ${errText(err)}`, 'error');
    } finally {
      localState.busyOp = false;
      setBusy(-1);
      renderBiosActionButtons();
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

      const urlBtn = e.target.closest('[data-bios-open-url]');
      if (urlBtn) {
        openHttpsUrl(urlBtn.dataset.biosOpenUrl);
        return;
      }

      const btn = e.target.closest('button');
      if (!btn || !btn.id) return;
      switch (btn.id) {
        case 'pkg-btn-scan': scanUpdates(); break;
        case 'pkg-btn-bulk': runBulkUpdate(); break;
        case 'pkg-btn-select-all': toggleSelectAll(); break;
        case 'pkg-btn-bios-scan': refreshBiosInfo(); break;
        case 'pkg-btn-bios-wu': checkBiosWindowsUpdates(); break;
        case 'pkg-btn-bios-wu-open': openWindowsOptionalUpdates(); break;
        case 'pkg-btn-bios-bl-suspend': handleBitlockerHelper('Suspend'); break;
        case 'pkg-btn-bios-bl-export': handleBitlockerHelper('ExportKey'); break;
        case 'pkg-btn-bios-cpu-browse': pickBiosFile('cpu'); break;
        case 'pkg-btn-bios-cpu-verify': verifyBiosPackage('cpu'); break;
        case 'pkg-btn-bios-cpu-launch': launchCpuBiosUpdater(); break;
        case 'pkg-btn-bios-uefi': rebootToUefiSetup(); break;
        case 'pkg-btn-bios-flasher-browse': pickBiosFile('flasher'); break;
        case 'pkg-btn-bios-backup-preview': runGpuBackup('Preview'); break;
        case 'pkg-btn-bios-backup': runGpuBackup('Apply'); break;
        case 'pkg-btn-bios-gpu-browse': pickBiosFile('gpu'); break;
        case 'pkg-btn-bios-gpu-verify': verifyBiosPackage('gpu'); break;
        case 'pkg-btn-bios-gpu-launch': launchGpuBiosUpdate(); break;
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
      if (e.target && e.target.id === 'pkg-bios-gpu-select') {
        localState.gpuSelectedIndex = Number(e.target.value) || 0;
        localState.gpuPkgPreview = null;
        renderBiosActionButtons();
        return;
      }
      const selCb = e.target.closest('[data-pkg-select]');
      if (!selCb) return;
      const pkgId = selCb.dataset.pkgSelect;
      if (!pkgId) return;
      if (selCb.checked) localState.selectedIds.add(pkgId);
      else localState.selectedIds.delete(pkgId);
      renderUpdatesTable();
    });

    localState.root.addEventListener('input', (e) => {
      if (!e.target || !e.target.id) return;
      if (e.target.id === 'pkg-search-input') {
        localState.searchQuery = e.target.value || '';
        renderUpdatesTable();
      } else if (e.target.id === 'pkg-bios-cpu-path') {
        localState.cpuPkgPath = e.target.value || '';
        localState.cpuPkgInspect = null;
        localState.cpuPkgPreview = null;
        renderBiosActionButtons();
      } else if (e.target.id === 'pkg-bios-gpu-path') {
        localState.gpuPkgPath = e.target.value || '';
        localState.gpuPkgInspect = null;
        localState.gpuPkgPreview = null;
        renderBiosActionButtons();
      } else if (e.target.id === 'pkg-bios-gpu-flasher') {
        localState.gpuFlasherPath = e.target.value || '';
        localState.gpuPkgPreview = null;
        renderBiosActionButtons();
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
      if (localState.activeTab === 'bios' && !localState.biosLoaded) {
        refreshBiosInfo();
      } else if (localState.activeTab === 'sources' && !localState.sourcesLoaded) {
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
