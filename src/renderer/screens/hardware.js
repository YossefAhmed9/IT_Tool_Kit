(() => {
  'use strict';

  const HW_TABS = [
    { id: 'drivers', label: 'Drivers' },
    { id: 'printers', label: 'Printers' },
  ];

  const DRIVER_FILTERS = ['All', 'Problems', 'ThirdParty', 'Unsigned'];
  const INF_OEM_RE = /^oem\d+\.inf$/i;
  const BOOT_CRITICAL_CLASS_RE = /^(SCSIAdapter|HDC|DiskDrive|Net|System|Processor|ACPI|Volume|USB|Computer|Display|Keyboard|Mouse)$/i;
  const SAFE_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.\-:_]{0,253}$/;
  const SAFE_PACK_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_\-]{0,63}$/;

  const localState = {
    mounted: false,
    ctx: null,
    root: null,
    activeTab: 'drivers',
    driverFilter: 'All',
    driverSearch: '',
    drivers: [],
    driverStats: {
      totalCount: 0,
      problemCount: 0,
      thirdPartyCount: 0,
      unsignedCount: 0,
      bootCriticalCount: 0,
    },
    driversLoaded: false,
    driverPacks: [],
    packsLoaded: false,
    lastComparison: null,
    printers: [],
    printersLoaded: false,
    spoolerRunning: false,
    spoolerStatus: 'Unknown',
    lastPrinterTest: null,
    selectedJobsPrinter: '',
    printJobs: [],
    jobsSpoolerRunning: true,
    lastPrinterReport: null,
    busyCount: 0,
    progress: { active: false, percent: 0, text: '' },
  };

  function getCtx() {
    return localState.ctx || {};
  }

  function getApi() {
    return (typeof window !== 'undefined' && window.ittoolkit && window.ittoolkit.hardware)
      ? window.ittoolkit.hardware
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

  function isBusy() {
    return localState.busyCount > 0;
  }

  function enterBusy(label) {
    localState.busyCount += 1;
    setBusy(1, label);
  }

  function leaveBusy() {
    localState.busyCount = Math.max(0, localState.busyCount - 1);
    setBusy(-1);
  }

  function clearProgressIfIdle() {
    if (!isBusy()) {
      localState.progress.active = false;
      renderProgress();
    }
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
    if (Array.isArray(err.messages) && err.messages.length > 0) return err.messages.join(' | ');
    if (Array.isArray(err.warnings) && err.warnings.length > 0) return err.warnings.join(' | ');
    return err.error || err.summary || err.message || fallback || 'Operation failed.';
  }

  function statusTone(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (s === 'ok' || s === 'normal' || s === 'running' || s === 'pass' || s === 'present') return 'success';
    if (s === 'warn' || s === 'warning' || s === 'printing' || s === 'warmup' || s === 'needs_admin') return 'warning';
    if (s === 'fail' || s === 'error' || s === 'offline' || s === 'stopped' || s === 'invalid' || s === 'missing') return 'error';
    return 'info';
  }

  function isDriverRemovable(drv) {
    const inf = String((drv && drv.infName) || '').trim();
    const cls = String((drv && drv.deviceClass) || '').trim();
    const bootCrit = Boolean(drv && drv.bootCritical) || BOOT_CRITICAL_CLASS_RE.test(cls);
    const isOem = INF_OEM_RE.test(inf);
    if (bootCrit) {
      return { allowed: false, reason: 'Disabled: boot-critical driver cannot be removed.' };
    }
    if (!isOem) {
      return { allowed: false, reason: 'Disabled: only third-party oem*.inf packages can be removed.' };
    }
    return { allowed: true, reason: `Preview and remove ${inf.toLowerCase()}` };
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

  function renderHtml() {
    const tabsHtml = HW_TABS.map((t) => {
      const cls = t.id === localState.activeTab ? 'retro-btn primary' : 'retro-btn';
      return `<button type="button" class="${cls}" data-hw-tab="${esc(t.id)}">[ ${esc(t.label)} ]</button>`;
    }).join('');

    const filterOpts = DRIVER_FILTERS.map((f) => (
      `<option value="${esc(f)}"${f === localState.driverFilter ? ' selected' : ''}>${esc(f)}</option>`
    )).join('');

    return `
      <div class="screen-header">
        <div>
          <h1>HARDWARE</h1>
          <div class="screen-sub mono">DRIVERS, DRIVER PACK BACKUPS, PRINTERS, DIAGNOSTICS &amp; PRINT QUEUES</div>
        </div>
        <div class="spacer"></div>
        <span id="hw-status-badge" class="badge hidden"></span>
      </div>

      <div class="tabs" role="tablist" aria-label="Hardware management tabs">
        ${tabsHtml}
      </div>

      <div id="hw-progress" class="hw-progress hidden"></div>

      <!-- 1. DRIVERS -->
      <div id="hw-panel-drivers" class="hw-panel">
        <div class="retro-card">
          <div class="retro-card-header">
            <h3>DRIVER INVENTORY</h3>
            <span id="hw-drv-count" class="badge">0 DRIVERS</span>
          </div>
          <div class="retro-card-body">
            <div class="hw-toolbar inline-actions">
              <select id="hw-drv-filter" aria-label="Driver filter">${filterOpts}</select>
              <button type="button" id="hw-btn-drv-refresh" class="retro-btn primary">[ REFRESH DRIVERS ]</button>
              <button type="button" id="hw-btn-drv-export" class="retro-btn">[ EXPORT DRIVER PACK ]</button>
              <input id="hw-drv-search" class="hw-inline-filter" type="text" placeholder="Filter by device, class, provider, or INF..." aria-label="Search drivers" />
            </div>
            <div id="hw-drv-banner" class="hidden"></div>
            <div id="hw-drv-kpis" class="hw-kpi-row"></div>
            <div id="hw-drv-out">
              <div class="empty-state">
                <h2>NO DRIVER DATA</h2>
                <p>Click [ REFRESH DRIVERS ] to inspect signed drivers, problem codes, and boot-critical devices.</p>
              </div>
            </div>
          </div>
        </div>

        <div class="retro-card">
          <div class="retro-card-header">
            <h3>LOCAL DRIVER PACKS</h3>
            <button type="button" id="hw-btn-packs-refresh" class="retro-btn compact">[ REFRESH PACKS ]</button>
          </div>
          <div class="retro-card-body">
            <div id="hw-packs-out">
              <div class="empty-inline mono">Loading local driver packs...</div>
            </div>
            <div id="hw-pack-output" class="hidden"></div>
          </div>
        </div>
      </div>

      <!-- 2. PRINTERS -->
      <div id="hw-panel-printers" class="hw-panel hidden">
        <div class="retro-card">
          <div class="retro-card-header">
            <h3>PRINTERS &amp; SPOOLER</h3>
            <span id="hw-spooler-badge" class="badge">SPOOLER: UNKNOWN</span>
          </div>
          <div class="retro-card-body">
            <div class="hw-toolbar inline-actions">
              <button type="button" id="hw-btn-prn-refresh" class="retro-btn primary">[ REFRESH PRINTERS ]</button>
              <button type="button" id="hw-btn-prn-add" class="retro-btn">[ ADD NETWORK PRINTER ]</button>
              <button type="button" id="hw-btn-prn-spooler" class="retro-btn danger">[ RESTART SPOOLER ]</button>
              <button type="button" id="hw-btn-prn-report" class="retro-btn">[ EXPORT REPORT ]</button>
            </div>
            <div id="hw-prn-banner" class="hidden"></div>
            <div id="hw-prn-out">
              <div class="empty-state">
                <h2>NO PRINTER DATA</h2>
                <p>Click [ REFRESH PRINTERS ] to list installed printers, spooler status, and queued jobs.</p>
              </div>
            </div>
          </div>
        </div>

        <div id="hw-prn-test-card" class="retro-card hidden">
          <div class="retro-card-header">
            <h3>PRINTER CONNECTIVITY CHECKS</h3>
            <button type="button" id="hw-btn-test-close" class="retro-btn compact">[ CLOSE ]</button>
          </div>
          <div class="retro-card-body">
            <div id="hw-prn-test-out"></div>
          </div>
        </div>

        <div id="hw-jobs-card" class="retro-card hw-jobs-panel hidden">
          <div class="retro-card-header">
            <h3 id="hw-jobs-title">PRINT JOBS INSPECTOR</h3>
            <div class="inline-actions">
              <button type="button" id="hw-btn-jobs-refresh" class="retro-btn compact">[ REFRESH JOBS ]</button>
              <button type="button" id="hw-btn-jobs-clear-all" class="retro-btn danger compact">[ CLEAR ENTIRE QUEUE ]</button>
              <button type="button" id="hw-btn-jobs-close" class="retro-btn compact">[ CLOSE ]</button>
            </div>
          </div>
          <div class="retro-card-body">
            <div id="hw-jobs-banner" class="hidden"></div>
            <div id="hw-jobs-out"></div>
          </div>
        </div>
      </div>
    `;
  }

  function renderProgress() {
    const el = q('hw-progress');
    if (!el) return;
    if (!localState.progress.active) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    const pct = Math.max(0, Math.min(100, Math.round(Number(localState.progress.percent) || 0)));
    el.classList.remove('hidden');
    el.innerHTML = `<span class="ascii-bar">${esc(asciiBar(pct))}</span> `
      + `<span class="mono muted">${esc(localState.progress.text || 'Working...')}</span>`;
  }

  function switchTab(tabId) {
    if (!HW_TABS.some((t) => t.id === tabId)) return;
    localState.activeTab = tabId;
    if (localState.root) {
      localState.root.querySelectorAll('[data-hw-tab]').forEach((btn) => {
        btn.classList.toggle('primary', btn.dataset.hwTab === tabId);
      });
    }
    HW_TABS.forEach((t) => {
      const panel = q(`hw-panel-${t.id}`);
      if (panel) panel.classList.toggle('hidden', t.id !== tabId);
    });
    if (tabId === 'drivers' && !localState.packsLoaded) {
      refreshDriverPacks();
    } else if (tabId === 'printers' && !localState.printersLoaded) {
      refreshPrinters();
    }
  }

  /* --- 1. DRIVERS --- */
  function renderDrivers() {
    const kpiBox = q('hw-drv-kpis');
    const countBadge = q('hw-drv-count');
    const out = q('hw-drv-out');
    if (!out) return;

    const s = localState.driverStats;
    if (kpiBox) {
      if (!localState.driversLoaded) {
        kpiBox.innerHTML = '';
      } else {
        kpiBox.innerHTML = `
          <div class="hw-kpi"><div class="kv-label">Total</div><div class="kv-value mono">${esc(s.totalCount)}</div></div>
          <div class="hw-kpi"><div class="kv-label">Problems</div><div class="kv-value mono">${esc(s.problemCount)}</div></div>
          <div class="hw-kpi"><div class="kv-label">Third-Party</div><div class="kv-value mono">${esc(s.thirdPartyCount)}</div></div>
          <div class="hw-kpi"><div class="kv-label">Unsigned</div><div class="kv-value mono">${esc(s.unsignedCount)}</div></div>
          <div class="hw-kpi"><div class="kv-label">Boot-Critical</div><div class="kv-value mono">${esc(s.bootCriticalCount)}</div></div>
        `;
      }
    }

    const term = String(localState.driverSearch || '').trim().toLowerCase();
    const filtered = !term
      ? localState.drivers
      : localState.drivers.filter((d) => (
        `${d.deviceName || ''} ${d.deviceClass || ''} ${d.provider || ''} ${d.infName || ''} ${d.version || ''}`
          .toLowerCase()
          .includes(term)
      ));

    if (countBadge) {
      countBadge.textContent = `${filtered.length} DRIVER${filtered.length === 1 ? '' : 'S'}`;
    }

    if (!localState.driversLoaded) {
      out.innerHTML = `
        <div class="empty-state">
          <h2>NO DRIVER DATA</h2>
          <p>Click [ REFRESH DRIVERS ] to inspect signed drivers, problem codes, and boot-critical devices.</p>
        </div>`;
      return;
    }

    if (!filtered.length) {
      out.innerHTML = '<div class="empty-inline mono">No drivers match the selected filter.</div>';
      return;
    }

    const rowsHtml = filtered.map((d) => {
      const rem = isDriverRemovable(d);
      const isSigned = Boolean(d.isSigned);
      const isBootCrit = Boolean(d.bootCritical) || BOOT_CRITICAL_CLASS_RE.test(String(d.deviceClass || '').trim());
      const inf = String(d.infName || '').trim();
      const probCode = Number(d.problemCode || 0);
      const probTag = probCode !== 0
        ? ` <span class="badge error">ERR ${esc(probCode)}</span>`
        : '';

      return `<tr>
        <td class="cell-wrap"><b>${esc(d.deviceName || '-')}</b>${probTag}</td>
        <td class="cell-mono">${esc(d.deviceClass || '-')}</td>
        <td class="cell-wrap">${esc(d.provider || '-')}</td>
        <td class="cell-mono">${esc(d.version || '-')}</td>
        <td class="cell-mono">${esc(d.driverDate || '-')}</td>
        <td class="cell-mono">${esc(inf || '-')}</td>
        <td><span class="badge ${isSigned ? 'success' : 'warning'}" title="${esc(d.signer || '')}">${isSigned ? 'SIGNED' : 'UNSIGNED'}</span></td>
        <td>${isBootCrit ? '<span class="badge error">BOOT-CRITICAL</span>' : '<span class="badge">NON-CRITICAL</span>'}</td>
        <td>
          <button type="button" class="retro-btn danger compact"
            data-hw-drv-remove="${esc(inf)}"
            title="${esc(rem.reason)}"
            ${rem.allowed && !isBusy() ? '' : 'disabled'}>[ REMOVE ]</button>
        </td>
      </tr>`;
    }).join('');

    out.innerHTML = `<div class="table-wrap"><table class="retro-table hw-drivers-table">
      <thead>
        <tr>
          <th>Device</th>
          <th>Class</th>
          <th>Provider</th>
          <th>Version</th>
          <th>Date</th>
          <th>INF</th>
          <th>Signature</th>
          <th>Criticality</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table></div>`;
  }

  async function refreshDrivers(opts) {
    const internal = Boolean(opts && opts.internal);
    if (!internal && isBusy()) return;
    const api = getApi();
    if (!api || typeof api.listDrivers !== 'function') {
      toast('Hardware listDrivers API is unavailable', 'error');
      return;
    }
    const filter = DRIVER_FILTERS.includes(localState.driverFilter) ? localState.driverFilter : 'All';
    enterBusy('SCANNING DRIVERS');
    renderDrivers();
    try {
      const res = await api.listDrivers(filter);
      const d = (res && res.data && typeof res.data === 'object') ? res.data : {};
      localState.drivers = Array.isArray(d.drivers) ? d.drivers : [];
      localState.driverStats = {
        totalCount: Number(d.totalCount ?? localState.drivers.length),
        problemCount: Number(d.problemCount ?? 0),
        thirdPartyCount: Number(d.thirdPartyCount ?? 0),
        unsignedCount: Number(d.unsignedCount ?? 0),
        bootCriticalCount: Number(d.bootCriticalCount ?? 0),
      };
      localState.driversLoaded = true;

      const warns = Array.isArray(res && res.warnings) ? res.warnings : [];
      const tone = (res && res.status === 'fail') ? 'error' : (warns.length > 0 || (res && res.status === 'warn') ? 'warning' : 'info');
      showBanner('hw-drv-banner', tone, `<span class="mono">${esc((res && res.summary) || 'Driver scan complete.')}${warns.length ? ` | ${esc(warns.join(' | '))}` : ''}</span>`);
      renderDrivers();
    } catch (err) {
      showBanner('hw-drv-banner', 'error', `<span class="mono">Driver scan failed: ${esc(errText(err))}</span>`);
      toast(`Driver scan failed: ${errText(err)}`, 'error');
    } finally {
      leaveBusy();
      if (!internal) clearProgressIfIdle();
      renderDrivers();
    }
  }

  async function openExportDriversModal() {
    if (isBusy()) return;
    const api = getApi();
    if (!api || typeof api.exportDrivers !== 'function') {
      toast('Hardware exportDrivers API is unavailable', 'error');
      return;
    }
    const form = await openFormModal({
      title: 'Export Driver Pack',
      html: `
        <div class="callout info" style="margin-bottom:10px;">
          <span class="mono">Exports third-party OEM drivers using <span class="mono">pnputil /export-driver</span> and writes a SHA-256 <span class="mono">driver_pack_manifest.json</span>. Requires Administrator privileges.</span>
        </div>
        <div class="form-field">
          <label for="hw-export-packname">Pack Name (Optional)</label>
          <input id="hw-export-packname" type="text" placeholder="e.g. Lab_PC_2027" />
        </div>
        <div id="hw-export-err" class="callout error hidden" style="margin-top:8px;"></div>
      `,
      okLabel: 'EXPORT',
      onConfirm: (body) => {
        const nameEl = body.querySelector('#hw-export-packname');
        const errBox = body.querySelector('#hw-export-err');
        const val = String((nameEl && nameEl.value) || '').trim();
        if (val && !SAFE_PACK_NAME_RE.test(val)) {
          errBox.textContent = 'Pack name must use only letters, digits, underscores, or hyphens (max 64 chars).';
          errBox.classList.remove('hidden');
          return false;
        }
        return { packName: val };
      },
    });
    if (!form) return;
    if (isBusy()) return;

    enterBusy('EXPORTING DRIVERS');
    renderDrivers();
    renderDriverPacks();
    try {
      const payload = { mode: 'Apply' };
      if (form.packName) payload.packName = form.packName;
      const res = await api.exportDrivers(payload);
      const st = String((res && res.status) || 'error').toLowerCase();
      const tone = st === 'ok' ? 'info' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error');
      showBanner('hw-drv-banner', tone, `<span class="mono">${esc((res && res.summary) || `Driver export: ${st}`)}</span>`);
      toast((res && res.summary) || `Driver export: ${st}`, st === 'ok' ? 'success' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error'));
      await refreshDriverPacks();
    } catch (err) {
      showBanner('hw-drv-banner', 'error', `<span class="mono">Driver export failed: ${esc(errText(err))}</span>`);
      toast(`Driver export failed: ${errText(err)}`, 'error');
    } finally {
      leaveBusy();
      clearProgressIfIdle();
      renderDrivers();
      renderDriverPacks();
    }
  }

  function renderDriverPacks() {
    const out = q('hw-packs-out');
    if (!out) return;
    const packs = localState.driverPacks;
    if (!Array.isArray(packs) || !packs.length) {
      out.innerHTML = '<div class="empty-inline mono">No local driver packs found in toolkit drivers directory.</div>';
      return;
    }

    const rowsHtml = packs.map((p) => {
      const intState = String(p.integrityState || (p.hasManifest ? 'Present' : 'Unknown'));
      const intTone = statusTone(intState);
      const packPath = String(p.path || p.name || '');

      return `<tr>
        <td class="cell-mono"><b>${esc(p.name || '-')}</b></td>
        <td class="cell-wrap">${esc([p.manufacturer, p.model].filter(Boolean).join(' ') || '-')}</td>
        <td class="cell-mono">${esc(formatDate(p.exportedAt))}</td>
        <td class="cell-mono">${esc(p.driverCount || 0)} / ${esc(p.infCount || 0)}</td>
        <td class="cell-mono">${esc(formatBytes(p.totalBytes || 0))}</td>
        <td><span class="badge ${intTone}">${esc(intState.toUpperCase())}</span></td>
        <td>
          <div class="hw-row-actions inline-actions">
            <button type="button" class="retro-btn compact" data-hw-pack-action="compare" data-hw-pack-path="${esc(packPath)}"${isBusy() ? ' disabled' : ''}>[ COMPARE ]</button>
            <button type="button" class="retro-btn compact" data-hw-pack-action="preview" data-hw-pack-path="${esc(packPath)}"${isBusy() ? ' disabled' : ''}>[ PREVIEW IMPORT ]</button>
            <button type="button" class="retro-btn primary compact" data-hw-pack-action="import" data-hw-pack-path="${esc(packPath)}"${isBusy() ? ' disabled' : ''}>[ IMPORT PACK ]</button>
          </div>
        </td>
      </tr>`;
    }).join('');

    out.innerHTML = `<div class="table-wrap"><table class="retro-table hw-packs-table">
      <thead>
        <tr>
          <th>Pack Name</th>
          <th>Manufacturer / Model</th>
          <th>Exported</th>
          <th>Drivers / INFs</th>
          <th>Size</th>
          <th>Manifest</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table></div>`;
  }

  async function refreshDriverPacks() {
    const api = getApi();
    if (!api || typeof api.listDriverPacks !== 'function') return;
    try {
      const packs = await api.listDriverPacks();
      localState.driverPacks = Array.isArray(packs) ? packs : [];
      localState.packsLoaded = true;
      renderDriverPacks();
    } catch (err) {
      toast(`Failed to list driver packs: ${errText(err)}`, 'error');
    }
  }

  function renderComparison(cmp) {
    const out = q('hw-pack-output');
    if (!out) return;
    if (!cmp || typeof cmp !== 'object') {
      out.className = 'hidden';
      out.innerHTML = '';
      return;
    }

    const counts = cmp.counts || {};
    const section = (title, tone, items, colsFn) => {
      const arr = Array.isArray(items) ? items : [];
      const body = arr.length
        ? `<div class="table-wrap"><table class="retro-table">
            <thead><tr><th>Device</th><th>INF</th><th>Local Version</th><th>Backup Version</th></tr></thead>
            <tbody>${arr.map(colsFn).join('')}</tbody>
          </table></div>`
        : '<div class="empty-inline mono">None</div>';
      return `<div class="retro-card hw-diff-card">
        <div class="retro-card-header"><h3>${esc(title)}</h3><span class="badge ${tone}">${esc(arr.length)}</span></div>
        <div class="retro-card-body">${body}</div>
      </div>`;
    };

    const rowPair = (x) => `<tr>
      <td class="cell-wrap"><b>${esc(x.deviceName || x.hardwareId || '-')}</b></td>
      <td class="cell-mono">${esc(x.infName || '-')}</td>
      <td class="cell-mono">${esc(x.localVersion || '-')}</td>
      <td class="cell-mono">${esc(x.backupVersion || '-')}</td>
    </tr>`;

    out.className = 'hw-diff-wrap';
    out.innerHTML = `
      <div class="callout info" style="margin-top:12px;">
        <span class="mono"><b>PACK DIFF:</b> ${esc([cmp.manufacturer, cmp.model].filter(Boolean).join(' ') || cmp.packDir || '')} | matched=${esc(counts.matched || 0)} | newerLocal=${esc(counts.newerLocal || 0)} | olderLocal=${esc(counts.olderLocal || 0)} | onlyInBackup=${esc(counts.onlyInBackup || 0)}</span>
      </div>
      <div class="hw-diff-grid">
        ${section('Matched', 'success', cmp.matched, rowPair)}
        ${section('Newer Local', 'info', cmp.newerLocal, rowPair)}
        ${section('Older Local (Upgrade Available)', 'warning', cmp.olderLocal, rowPair)}
        ${section('Only In Backup', 'primary', cmp.onlyInBackup, (x) => `<tr>
          <td class="cell-wrap"><b>${esc(x.deviceName || x.hardwareId || '-')}</b></td>
          <td class="cell-mono">${esc(x.infName || '-')}</td>
          <td class="cell-mono">-</td>
          <td class="cell-mono">${esc(x.backupVersion || '-')}</td>
        </tr>`)}
      </div>
    `;
  }

  async function handlePackAction(action, packPath) {
    if (isBusy()) return;
    const api = getApi();
    if (!api || !packPath) return;
    const out = q('hw-pack-output');

    if (action === 'compare') {
      if (typeof api.compareDriverPack !== 'function') {
        toast('compareDriverPack API unavailable', 'error');
        return;
      }
      enterBusy('COMPARING DRIVER PACK');
      renderDriverPacks();
      try {
        const cmp = await api.compareDriverPack(packPath);
        localState.lastComparison = cmp;
        renderComparison(cmp);
        toast('Driver pack comparison complete', 'success', 2000);
      } catch (err) {
        if (out) {
          out.className = 'callout error';
          out.innerHTML = `<span class="mono">Compare failed: ${esc(errText(err))}</span>`;
        }
        toast(`Compare failed: ${errText(err)}`, 'error');
      } finally {
        leaveBusy();
        clearProgressIfIdle();
        renderDriverPacks();
      }
      return;
    }

    if (typeof api.importDriverPack !== 'function') {
      toast('importDriverPack API unavailable', 'error');
      return;
    }

    const mode = action === 'preview' ? 'Preview' : 'Apply';
    if (mode === 'Apply') {
      const ok = await confirmAction(
        'Import Driver Pack',
        'Importing this driver pack adds INF packages to the Windows Driver Store and installs matching devices. A system reboot may be required.',
        `pnputil.exe /add-driver "${packPath}\\*.inf" /subdirs /install`,
        'IMPORT PACK',
        true
      );
      if (!ok) return;
      if (isBusy()) return;
    }

    enterBusy(mode === 'Preview' ? 'PREVIEWING IMPORT' : 'IMPORTING DRIVERS');
    renderDriverPacks();
    try {
      const res = await api.importDriverPack(packPath, mode);
      const st = String((res && res.status) || 'error').toLowerCase();
      const tone = st === 'ok' ? 'info' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error');
      const lines = [
        ...(Array.isArray(res && res.warnings) ? res.warnings : []),
        ...(Array.isArray(res && res.messages) ? res.messages : []),
      ].filter(Boolean);

      if (out) {
        out.className = `callout ${tone}`;
        out.innerHTML = `<div class="mono"><b>${esc((res && res.summary) || `Import ${mode}: ${st}`)}</b></div>`
          + (lines.length ? `<pre class="pre-box mono" style="margin-top:8px;">${esc(lines.join('\n'))}</pre>` : '');
      }
      toast((res && res.summary) || `Import ${mode}: ${st}`, st === 'ok' ? 'success' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error'));
      if (mode === 'Apply') {
        await refreshDrivers({ internal: true });
      }
    } catch (err) {
      if (out) {
        out.className = 'callout error';
        out.innerHTML = `<span class="mono">Import failed: ${esc(errText(err))}</span>`;
      }
      toast(`Import failed: ${errText(err)}`, 'error');
    } finally {
      leaveBusy();
      clearProgressIfIdle();
      renderDriverPacks();
    }
  }

  async function removeDriverFlow(rawInf) {
    if (isBusy()) return;
    const api = getApi();
    if (!api || typeof api.removeDriver !== 'function') {
      toast('removeDriver API unavailable', 'error');
      return;
    }
    const cleanInf = String(rawInf || '').trim().toLowerCase();
    if (!INF_OEM_RE.test(cleanInf)) {
      toast('Only third-party oem*.inf packages may be removed.', 'error');
      return;
    }

    enterBusy(`PREVIEWING ${cleanInf}`);
    renderDrivers();
    let preview;
    try {
      preview = await api.removeDriver(cleanInf, 'Preview', false);
    } catch (err) {
      toast(`Remove preview failed: ${errText(err)}`, 'error');
      return;
    } finally {
      leaveBusy();
      clearProgressIfIdle();
      renderDrivers();
    }

    const pData = (preview && preview.data && typeof preview.data === 'object') ? preview.data : {};
    const matchedDevices = Array.isArray(pData.matchedDevices) ? pData.matchedDevices : [];
    const matchedHtml = matchedDevices.length
      ? `<ul class="mono" style="margin:6px 0 0 18px;">${matchedDevices.map((m) => (
        `<li>${esc(m.deviceName || '-')} (${esc(m.deviceClass || '-')}, ${esc(m.version || '-')}, active=${esc(Boolean(m.active))})</li>`
      )).join('')}</ul>`
      : '<div class="mono muted" style="margin-top:6px;">No currently bound devices matched (staged/unused in Driver Store).</div>';

    if (pData.blocked) {
      await openFormModal({
        title: `Removal Blocked — ${cleanInf}`,
        html: `
          <div class="callout error">
            <span class="mono"><b>BLOCKED:</b> ${esc(pData.reason || (preview && preview.summary) || 'This driver cannot be removed.')}</span>
          </div>
          <div style="margin-top:8px;"><div class="kv-label">Matched Devices</div>${matchedHtml}</div>
        `,
        okLabel: 'CLOSE',
        hideCancel: true,
      });
      renderDrivers();
      return;
    }

    const confirmRes = await openFormModal({
      title: `Confirm Driver Removal — ${cleanInf}`,
      html: `
        <div class="callout warning" style="margin-bottom:8px;">
          <span class="mono"><b>PREVIEW:</b> ${esc((preview && preview.summary) || `Delete ${cleanInf} from Driver Store`)}</span>
        </div>
        <div style="margin-bottom:10px;">
          <div class="kv-label">Matched Devices (${esc(matchedDevices.length)})</div>
          ${matchedHtml}
        </div>
        <div class="form-field">
          <label for="hw-rem-confirm">Type exact INF name <b>${esc(cleanInf)}</b> to confirm removal</label>
          <input id="hw-rem-confirm" type="text" placeholder="${esc(cleanInf)}" autocomplete="off" />
        </div>
        <div id="hw-rem-err" class="callout error hidden" style="margin-top:8px;"></div>
      `,
      okLabel: 'DELETE DRIVER',
      onConfirm: (body) => {
        const inputEl = body.querySelector('#hw-rem-confirm');
        const errBox = body.querySelector('#hw-rem-err');
        const typed = String((inputEl && inputEl.value) || '').trim().toLowerCase();
        if (typed !== cleanInf) {
          errBox.textContent = `Confirmation mismatch. Type exactly "${cleanInf}" to proceed.`;
          errBox.classList.remove('hidden');
          return false;
        }
        return { confirmed: true };
      },
    });

    if (!confirmRes || !confirmRes.confirmed) {
      renderDrivers();
      return;
    }
    if (isBusy()) return;

    enterBusy(`REMOVING ${cleanInf}`);
    renderDrivers();
    try {
      const res = await api.removeDriver(cleanInf, 'Apply', true);
      const st = String((res && res.status) || 'error').toLowerCase();
      const tone = st === 'ok' ? 'info' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error');
      showBanner('hw-drv-banner', tone, `<span class="mono">${esc((res && res.summary) || `Remove ${cleanInf}: ${st}`)}</span>`);
      toast((res && res.summary) || `Remove ${cleanInf}: ${st}`, st === 'ok' ? 'success' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error'));
      await refreshDrivers({ internal: true });
    } catch (err) {
      showBanner('hw-drv-banner', 'error', `<span class="mono">Remove failed: ${esc(errText(err))}</span>`);
      toast(`Remove failed: ${errText(err)}`, 'error');
    } finally {
      leaveBusy();
      clearProgressIfIdle();
      renderDrivers();
    }
  }

  /* --- 2. PRINTERS --- */
  function renderPrinters() {
    const spoolBadge = q('hw-spooler-badge');
    const out = q('hw-prn-out');
    if (spoolBadge) {
      const tone = localState.spoolerRunning ? 'success' : (localState.printersLoaded ? 'error' : '');
      spoolBadge.className = `badge${tone ? ` ${tone}` : ''}`;
      spoolBadge.textContent = `SPOOLER: ${String(localState.spoolerStatus || 'UNKNOWN').toUpperCase()}`;
    }
    if (!out) return;

    if (!localState.printersLoaded) {
      out.innerHTML = `
        <div class="empty-state">
          <h2>NO PRINTER DATA</h2>
          <p>Click [ REFRESH PRINTERS ] to list installed printers, spooler status, and queued jobs.</p>
        </div>`;
      return;
    }

    const printers = localState.printers;
    if (!printers.length) {
      out.innerHTML = '<div class="empty-inline mono">No printers detected on this system.</div>';
      return;
    }

    const rowsHtml = printers.map((p) => {
      const name = String(p.name || '');
      const isDef = Boolean(p.isDefault);
      const st = String(p.status || 'Unknown');
      const tone = statusTone(st);

      return `<tr>
        <td class="cell-wrap"><b>${esc(name)}</b></td>
        <td class="cell-wrap">${esc(p.driverName || '-')}</td>
        <td class="cell-mono">${esc(p.portName || '-')}</td>
        <td class="cell-mono">${esc(p.hostAddress || '-')}</td>
        <td class="cell-mono">${esc(p.jobCount ?? 0)}</td>
        <td>${isDef ? '<span class="badge primary">DEFAULT</span>' : '<span class="badge">-</span>'}</td>
        <td><span class="badge ${tone}">${esc(st.toUpperCase())}</span></td>
        <td>
          <div class="hw-row-actions inline-actions">
            <button type="button" class="retro-btn compact" data-hw-prn-action="test" data-hw-prn-name="${esc(name)}"${isBusy() ? ' disabled' : ''}>[ TEST ]</button>
            <button type="button" class="retro-btn compact" data-hw-prn-action="jobs" data-hw-prn-name="${esc(name)}"${isBusy() ? ' disabled' : ''}>[ JOBS ]</button>
            <button type="button" class="retro-btn compact" data-hw-prn-action="default" data-hw-prn-name="${esc(name)}"${isDef || isBusy() ? ' disabled' : ''} title="${isDef ? 'Already default printer' : 'Set as default printer'}">[ SET DEFAULT ]</button>
            <button type="button" class="retro-btn compact" data-hw-prn-action="testpage" data-hw-prn-name="${esc(name)}"${isBusy() ? ' disabled' : ''}>[ TEST PAGE ]</button>
            <button type="button" class="retro-btn danger compact" data-hw-prn-action="remove" data-hw-prn-name="${esc(name)}"${isBusy() ? ' disabled' : ''}>[ REMOVE ]</button>
          </div>
        </td>
      </tr>`;
    }).join('');

    out.innerHTML = `<div class="table-wrap"><table class="retro-table hw-printers-table">
      <thead>
        <tr>
          <th>Name</th>
          <th>Driver</th>
          <th>Port</th>
          <th>Host/IP</th>
          <th>Jobs</th>
          <th>Default</th>
          <th>Status</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table></div>`;
  }

  async function refreshPrinters(opts) {
    const internal = Boolean(opts && opts.internal);
    if (!internal && isBusy()) return;
    const api = getApi();
    if (!api || typeof api.listPrinters !== 'function') {
      toast('Hardware listPrinters API is unavailable', 'error');
      return;
    }
    enterBusy('LOADING PRINTERS');
    renderPrinters();
    try {
      const res = await api.listPrinters();
      const d = (res && res.data && typeof res.data === 'object') ? res.data : {};
      localState.printers = Array.isArray(d.printers) ? d.printers : [];
      localState.spoolerRunning = Boolean(d.spoolerRunning);
      localState.spoolerStatus = String(d.spoolerStatus || (localState.spoolerRunning ? 'Running' : 'Unknown'));
      localState.printersLoaded = true;

      const warns = Array.isArray(res && res.warnings) ? res.warnings : [];
      const tone = localState.spoolerRunning ? 'info' : 'warning';
      showBanner('hw-prn-banner', tone, `<span class="mono">${esc((res && res.summary) || `${localState.printers.length} printer(s)`)}${warns.length ? ` | ${esc(warns.join(' | '))}` : ''}</span>`);
      renderPrinters();
    } catch (err) {
      showBanner('hw-prn-banner', 'error', `<span class="mono">Failed to list printers: ${esc(errText(err))}</span>`);
      toast(`Failed to list printers: ${errText(err)}`, 'error');
    } finally {
      leaveBusy();
      if (!internal) clearProgressIfIdle();
      renderPrinters();
    }
  }

  function findPrinterByName(name) {
    return localState.printers.find((p) => p.name === name) || null;
  }

  async function testPrinterAction(printerName) {
    if (isBusy()) return;
    const api = getApi();
    if (!api || typeof api.testPrinter !== 'function') {
      toast('testPrinter API unavailable', 'error');
      return;
    }
    const prn = findPrinterByName(printerName);
    const host = (prn && prn.hostAddress) || '';
    const card = q('hw-prn-test-card');
    const out = q('hw-prn-test-out');

    enterBusy(`TESTING ${printerName}`);
    renderPrinters();
    try {
      const res = await api.testPrinter(host, 9100, printerName);
      localState.lastPrinterTest = res;
      const d = (res && res.data && typeof res.data === 'object') ? res.data : {};
      const checks = Array.isArray(d.checks) ? d.checks : [];

      if (card) card.classList.remove('hidden');
      if (out) {
        const netCheck = checks.find((c) => c.id === 'network_reachability');
        const spoolCheck = checks.find((c) => c.id === 'spooler_service');
        const queueCheck = checks.find((c) => c.id === 'queue_driver_state');

        const renderCheckCard = (label, chk) => {
          const st = chk ? String(chk.status || 'unknown').toLowerCase() : 'unknown';
          const tone = statusTone(st);
          const summary = chk ? chk.summary : 'Check did not return data.';
          return `<div class="retro-card hw-check-card">
            <div class="retro-card-header">
              <h3>${esc(label)}</h3>
              <span class="hw-status-cell">
                <span class="led ${tone}"></span>
                <span class="badge ${tone}">${esc(st.toUpperCase())}</span>
              </span>
            </div>
            <div class="retro-card-body"><div class="mono cell-wrap">${esc(summary)}</div></div>
          </div>`;
        };

        const extras = checks.filter((c) => (
          c.id !== 'network_reachability' && c.id !== 'spooler_service' && c.id !== 'queue_driver_state'
        ));

        out.innerHTML = `
          <div class="mono muted" style="margin-bottom:8px;">Printer: <b>${esc(printerName)}</b> | Overall: ${esc((res && res.summary) || '-')}</div>
          <div class="hw-checks-grid">
            ${renderCheckCard('Network Reachability', netCheck)}
            ${renderCheckCard('Spooler Service', spoolCheck)}
            ${renderCheckCard('Queue / Driver', queueCheck)}
            ${extras.map((c) => renderCheckCard(c.name || c.id || 'Check', c)).join('')}
          </div>
        `;
      }
      toast((res && res.summary) || `Printer test completed for ${printerName}`, (res && res.status) === 'ok' ? 'success' : 'warning');
    } catch (err) {
      toast(`Printer test failed: ${errText(err)}`, 'error');
    } finally {
      leaveBusy();
      clearProgressIfIdle();
      renderPrinters();
    }
  }

  function renderJobsPanel() {
    const card = q('hw-jobs-card');
    const title = q('hw-jobs-title');
    const out = q('hw-jobs-out');
    const clearAllBtn = q('hw-btn-jobs-clear-all');
    if (!card || !out) return;

    const printerName = localState.selectedJobsPrinter;
    if (!printerName) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    if (title) title.textContent = `PRINT JOBS — ${printerName}`;

    const jobs = localState.printJobs;
    if (clearAllBtn) clearAllBtn.disabled = isBusy() || !localState.jobsSpoolerRunning || jobs.length === 0;

    if (!localState.jobsSpoolerRunning) {
      out.innerHTML = '<div class="callout warning"><span class="mono">Print Spooler is not running; cannot inspect print jobs.</span></div>';
      return;
    }
    if (!jobs.length) {
      out.innerHTML = '<div class="empty-inline mono">No queued print jobs for this printer.</div>';
      return;
    }

    const rowsHtml = jobs.map((j) => `<tr>
      <td class="cell-mono">${esc(j.id)}</td>
      <td class="cell-wrap">${esc(j.documentName || '-')}</td>
      <td class="cell-mono">${esc(j.userName || '-')}</td>
      <td><span class="badge">${esc(j.jobStatus || 'Queued')}</span></td>
      <td class="cell-mono">${esc(j.pagesPrinted ?? 0)} / ${esc(j.totalPages ?? 0)}</td>
      <td class="cell-mono">${esc(formatBytes(j.size || 0))}</td>
      <td class="cell-mono">${esc(formatDate(j.submittedTime))}</td>
      <td>
        <button type="button" class="retro-btn danger compact"
          data-hw-job-clear="${esc(j.id)}"
          ${isBusy() ? ' disabled' : ''}>[ CLEAR JOB ]</button>
      </td>
    </tr>`).join('');

    out.innerHTML = `<div class="table-wrap"><table class="retro-table hw-jobs-table">
      <thead>
        <tr>
          <th>ID</th>
          <th>Document</th>
          <th>User</th>
          <th>Status</th>
          <th>Pages</th>
          <th>Size</th>
          <th>Submitted</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table></div>`;
  }

  async function openJobsInspector(printerName, opts) {
    const internal = Boolean(opts && opts.internal);
    if (!internal && isBusy()) return;
    const api = getApi();
    if (!api || typeof api.listPrintJobs !== 'function') {
      toast('listPrintJobs API unavailable', 'error');
      return;
    }
    localState.selectedJobsPrinter = printerName;
    enterBusy(`LOADING JOBS: ${printerName}`);
    renderPrinters();
    renderJobsPanel();
    try {
      const res = await api.listPrintJobs(printerName);
      const d = (res && res.data && typeof res.data === 'object') ? res.data : {};
      localState.jobsSpoolerRunning = d.spoolerRunning !== false;
      localState.printJobs = Array.isArray(d.jobs) ? d.jobs : [];
      showBanner('hw-jobs-banner', localState.jobsSpoolerRunning ? 'info' : 'warning', `<span class="mono">${esc((res && res.summary) || `${localState.printJobs.length} job(s)`)}</span>`);
      renderJobsPanel();
    } catch (err) {
      showBanner('hw-jobs-banner', 'error', `<span class="mono">Failed to list jobs: ${esc(errText(err))}</span>`);
      toast(`Failed to list jobs: ${errText(err)}`, 'error');
      renderJobsPanel();
    } finally {
      leaveBusy();
      if (!internal) clearProgressIfIdle();
      renderPrinters();
      renderJobsPanel();
    }
  }

  async function clearSingleJob(jobIdRaw) {
    if (isBusy()) return;
    const api = getApi();
    const printerName = localState.selectedJobsPrinter;
    const jobId = Number(jobIdRaw);
    if (!api || typeof api.managePrinter !== 'function' || !printerName || !Number.isInteger(jobId) || jobId <= 0) {
      return;
    }
    const ok = await confirmAction(
      `Clear Print Job #${jobId}`,
      `Remove print job #${jobId} from "${printerName}"?`,
      `managePrinter({ operation: "ClearJob", mode: "Apply", printerName: "${printerName}", jobId: ${jobId} })`,
      'CLEAR JOB',
      true
    );
    if (!ok) return;
    if (isBusy()) return;

    enterBusy(`CLEARING JOB #${jobId}`);
    renderPrinters();
    renderJobsPanel();
    try {
      const res = await api.managePrinter({
        operation: 'ClearJob',
        mode: 'Apply',
        printerName,
        jobId,
      });
      const st = String((res && res.status) || 'error').toLowerCase();
      toast((res && res.summary) || `ClearJob #${jobId}: ${st}`, st === 'ok' ? 'success' : 'warning');
      await openJobsInspector(printerName, { internal: true });
      await refreshPrinters({ internal: true });
    } catch (err) {
      toast(`Failed to clear job #${jobId}: ${errText(err)}`, 'error');
    } finally {
      leaveBusy();
      clearProgressIfIdle();
      renderPrinters();
      renderJobsPanel();
    }
  }

  async function clearEntireQueue() {
    if (isBusy()) return;
    const api = getApi();
    const printerName = localState.selectedJobsPrinter;
    if (!api || typeof api.managePrinter !== 'function' || !printerName) return;

    const jobCount = localState.printJobs.length;
    const confirmRes = await openFormModal({
      title: `Clear Entire Queue — ${printerName}`,
      html: `
        <div class="callout error" style="margin-bottom:10px;">
          <span class="mono"><b>DESTRUCTIVE ACTION:</b> This permanently deletes all <b>${esc(jobCount)}</b> queued print job(s) on <b>${esc(printerName)}</b>. Users will need to resubmit their documents.</span>
        </div>
        <div class="form-field">
          <label for="hw-clearq-confirm">Type exact printer name <b>${esc(printerName)}</b> to confirm</label>
          <input id="hw-clearq-confirm" type="text" placeholder="${esc(printerName)}" autocomplete="off" />
        </div>
        <div id="hw-clearq-err" class="callout error hidden" style="margin-top:8px;"></div>
      `,
      okLabel: 'CLEAR QUEUE',
      onConfirm: (body) => {
        const inputEl = body.querySelector('#hw-clearq-confirm');
        const errBox = body.querySelector('#hw-clearq-err');
        const typed = String((inputEl && inputEl.value) || '').trim();
        if (typed !== printerName) {
          errBox.textContent = `Confirmation mismatch. Type exactly "${printerName}" to clear the queue.`;
          errBox.classList.remove('hidden');
          return false;
        }
        return { confirmed: true };
      },
    });
    if (!confirmRes || !confirmRes.confirmed) return;
    if (isBusy()) return;

    enterBusy('CLEARING PRINT QUEUE');
    renderPrinters();
    renderJobsPanel();
    try {
      const res = await api.managePrinter({
        operation: 'ClearQueue',
        mode: 'Apply',
        printerName,
        confirmClearQueue: true,
      });
      const st = String((res && res.status) || 'error').toLowerCase();
      toast((res && res.summary) || `ClearQueue: ${st}`, st === 'ok' ? 'success' : 'warning');
      await openJobsInspector(printerName, { internal: true });
      await refreshPrinters({ internal: true });
    } catch (err) {
      toast(`ClearQueue failed: ${errText(err)}`, 'error');
    } finally {
      leaveBusy();
      clearProgressIfIdle();
      renderPrinters();
      renderJobsPanel();
    }
  }

  async function openAddPrinterModal() {
    if (isBusy()) return;
    const api = getApi();
    if (!api || typeof api.managePrinter !== 'function') {
      toast('managePrinter API unavailable', 'error');
      return;
    }

    const form = await openFormModal({
      title: 'Add Network Printer',
      html: `
        <div class="callout info" style="margin-bottom:10px;">
          <span class="mono">Creates a standard TCP/IP port and printer queue. Requires Administrator privileges and an already-installed driver name.</span>
        </div>
        <div class="form-field">
          <label for="hw-addprn-name">Printer Name (Required)</label>
          <input id="hw-addprn-name" type="text" placeholder="e.g. Lab 204 LaserJet" />
        </div>
        <div class="form-field" style="margin-top:8px;">
          <label for="hw-addprn-host">Host / IP Address (Required)</label>
          <input id="hw-addprn-host" type="text" placeholder="e.g. 192.168.10.50" />
        </div>
        <div class="form-field" style="margin-top:8px;">
          <label for="hw-addprn-port">TCP Port (1-65535)</label>
          <input id="hw-addprn-port" type="number" min="1" max="65535" value="9100" />
        </div>
        <div class="form-field" style="margin-top:8px;">
          <label for="hw-addprn-driver">Installed Driver Name (Required)</label>
          <input id="hw-addprn-driver" type="text" placeholder="e.g. Microsoft IPP Class Driver" />
        </div>
        <div id="hw-addprn-err" class="callout error hidden" style="margin-top:8px;"></div>
      `,
      okLabel: 'ADD PRINTER',
      onConfirm: (body) => {
        const errBox = body.querySelector('#hw-addprn-err');
        const name = String((body.querySelector('#hw-addprn-name') || {}).value || '').trim();
        const host = String((body.querySelector('#hw-addprn-host') || {}).value || '').trim();
        const portRaw = String((body.querySelector('#hw-addprn-port') || {}).value || '9100').trim();
        const driver = String((body.querySelector('#hw-addprn-driver') || {}).value || '').trim();
        const port = Number(portRaw);

        if (!name || name.length > 220) {
          errBox.textContent = 'Enter a valid Printer Name.';
          errBox.classList.remove('hidden');
          return false;
        }
        if (!host || !SAFE_HOST_RE.test(host)) {
          errBox.textContent = 'Enter a valid hostname or IP address.';
          errBox.classList.remove('hidden');
          return false;
        }
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          errBox.textContent = 'Port must be an integer between 1 and 65535.';
          errBox.classList.remove('hidden');
          return false;
        }
        if (!driver || driver.length > 220) {
          errBox.textContent = 'Enter the exact installed Windows printer driver name.';
          errBox.classList.remove('hidden');
          return false;
        }
        return { printerName: name, hostAddress: host, portNumber: port, driverName: driver };
      },
    });
    if (!form) return;
    if (isBusy()) return;

    enterBusy('ADDING PRINTER');
    renderPrinters();
    try {
      const res = await api.managePrinter({
        operation: 'AddNetworkPrinter',
        mode: 'Apply',
        printerName: form.printerName,
        hostAddress: form.hostAddress,
        portNumber: form.portNumber,
        driverName: form.driverName,
      });
      const st = String((res && res.status) || 'error').toLowerCase();
      const tone = st === 'ok' ? 'info' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error');
      showBanner('hw-prn-banner', tone, `<span class="mono">${esc((res && res.summary) || `AddNetworkPrinter: ${st}`)}</span>`);
      toast((res && res.summary) || `AddNetworkPrinter: ${st}`, st === 'ok' ? 'success' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error'));
      if (st === 'ok') await refreshPrinters({ internal: true });
    } catch (err) {
      showBanner('hw-prn-banner', 'error', `<span class="mono">Add printer failed: ${esc(errText(err))}</span>`);
      toast(`Add printer failed: ${errText(err)}`, 'error');
    } finally {
      leaveBusy();
      clearProgressIfIdle();
      renderPrinters();
    }
  }

  async function restartSpoolerFlow() {
    if (isBusy()) return;
    const api = getApi();
    if (!api || typeof api.managePrinter !== 'function') {
      toast('managePrinter API unavailable', 'error');
      return;
    }
    const activeJobs = localState.printers.reduce((sum, p) => sum + (Number(p.jobCount) || 0), 0);
    const ok = await confirmAction(
      'Restart Print Spooler Service',
      `WARNING: Restarting the Print Spooler service will temporarily interrupt printing and may disrupt active print jobs (${activeJobs} queued across listed printers).`,
      'Restart-Service -Name Spooler -Force',
      'RESTART SPOOLER',
      true
    );
    if (!ok) return;
    if (isBusy()) return;

    enterBusy('RESTARTING SPOOLER');
    renderPrinters();
    try {
      const res = await api.managePrinter({
        operation: 'RestartSpooler',
        mode: 'Apply',
        confirmSpoolerRestart: true,
      });
      const st = String((res && res.status) || 'error').toLowerCase();
      const tone = st === 'ok' ? 'info' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error');
      showBanner('hw-prn-banner', tone, `<span class="mono">${esc((res && res.summary) || `RestartSpooler: ${st}`)}</span>`);
      toast((res && res.summary) || `RestartSpooler: ${st}`, st === 'ok' ? 'success' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error'));
      await refreshPrinters({ internal: true });
    } catch (err) {
      showBanner('hw-prn-banner', 'error', `<span class="mono">Spooler restart failed: ${esc(errText(err))}</span>`);
      toast(`Spooler restart failed: ${errText(err)}`, 'error');
    } finally {
      leaveBusy();
      clearProgressIfIdle();
      renderPrinters();
    }
  }

  async function exportPrinterReportFlow() {
    if (isBusy()) return;
    const api = getApi();
    if (!api || typeof api.exportPrinterReport !== 'function') {
      toast('exportPrinterReport API unavailable', 'error');
      return;
    }
    enterBusy('EXPORTING PRINTER REPORT');
    renderPrinters();
    try {
      const res = await api.exportPrinterReport();
      localState.lastPrinterReport = res;
      showBanner(
        'hw-prn-banner',
        'info',
        `<span class="mono"><b>REPORT EXPORTED:</b> ${esc((res && res.summary) || '')}<br/>JSON: ${esc((res && res.jsonPath) || '-')}<br/>HTML: ${esc((res && res.htmlPath) || '-')}</span>`
      );
      toast('Printer inventory report exported (JSON + HTML)', 'success', 3200);
    } catch (err) {
      showBanner('hw-prn-banner', 'error', `<span class="mono">Report export failed: ${esc(errText(err))}</span>`);
      toast(`Report export failed: ${errText(err)}`, 'error');
    } finally {
      leaveBusy();
      clearProgressIfIdle();
      renderPrinters();
    }
  }

  async function runSimplePrinterAction(action, printerName) {
    if (isBusy()) return;
    const api = getApi();
    if (!api || typeof api.managePrinter !== 'function' || !printerName) return;

    if (action === 'testpage') {
      const ok = await confirmAction(
        'Print Test Page',
        `Send a Windows test page to "${printerName}"?`,
        `managePrinter({ operation: "PrintTestPage", mode: "Apply", printerName: "${printerName}" })`,
        'PRINT TEST PAGE',
        false
      );
      if (!ok) return;
      if (isBusy()) return;
    } else if (action === 'remove') {
      const ok = await confirmAction(
        `Remove Printer — ${printerName}`,
        `WARNING: Removing "${printerName}" deletes its queue configuration from this PC.`,
        `Remove-Printer -Name "${printerName}"`,
        'REMOVE PRINTER',
        true
      );
      if (!ok) return;
      if (isBusy()) return;
    }

    const opMap = {
      default: 'SetDefault',
      testpage: 'PrintTestPage',
      remove: 'RemovePrinter',
    };
    const operation = opMap[action];
    if (!operation) return;

    enterBusy(`${operation.toUpperCase()} ${printerName}`);
    renderPrinters();
    try {
      const res = await api.managePrinter({
        operation,
        mode: 'Apply',
        printerName,
      });
      const st = String((res && res.status) || 'error').toLowerCase();
      const tone = st === 'ok' ? 'info' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error');
      showBanner('hw-prn-banner', tone, `<span class="mono">${esc((res && res.summary) || `${operation}: ${st}`)}</span>`);
      toast((res && res.summary) || `${operation}: ${st}`, st === 'ok' ? 'success' : (st === 'warn' || st === 'needs_admin' ? 'warning' : 'error'));
      if (action === 'remove' && st === 'ok' && localState.selectedJobsPrinter === printerName) {
        localState.selectedJobsPrinter = null;
        localState.printJobs = [];
        renderJobsPanel();
      }
      if (action === 'default' || action === 'remove') {
        await refreshPrinters({ internal: true });
      }
    } catch (err) {
      toast(`${operation} failed: ${errText(err)}`, 'error');
    } finally {
      leaveBusy();
      clearProgressIfIdle();
      renderPrinters();
      renderJobsPanel();
    }
  }

  function bindEvents() {
    if (!localState.root) return;

    localState.root.addEventListener('click', (e) => {
      const tabBtn = e.target.closest('[data-hw-tab]');
      if (tabBtn) {
        switchTab(tabBtn.dataset.hwTab);
        return;
      }

      const remBtn = e.target.closest('[data-hw-drv-remove]');
      if (remBtn && !remBtn.disabled) {
        removeDriverFlow(remBtn.dataset.hwDrvRemove);
        return;
      }

      const packBtn = e.target.closest('[data-hw-pack-action]');
      if (packBtn && !packBtn.disabled) {
        handlePackAction(packBtn.dataset.hwPackAction, packBtn.dataset.hwPackPath);
        return;
      }

      const prnBtn = e.target.closest('[data-hw-prn-action]');
      if (prnBtn && !prnBtn.disabled) {
        const action = prnBtn.dataset.hwPrnAction;
        const name = prnBtn.dataset.hwPrnName || '';
        if (action === 'test') testPrinterAction(name);
        else if (action === 'jobs') openJobsInspector(name);
        else runSimplePrinterAction(action, name);
        return;
      }

      const clearJobBtn = e.target.closest('[data-hw-job-clear]');
      if (clearJobBtn && !clearJobBtn.disabled) {
        clearSingleJob(clearJobBtn.dataset.hwJobClear);
        return;
      }

      const btn = e.target.closest('button');
      if (!btn || !btn.id) return;
      switch (btn.id) {
        case 'hw-btn-drv-refresh': refreshDrivers(); break;
        case 'hw-btn-drv-export': openExportDriversModal(); break;
        case 'hw-btn-packs-refresh': refreshDriverPacks(); break;
        case 'hw-btn-prn-refresh': refreshPrinters(); break;
        case 'hw-btn-prn-add': openAddPrinterModal(); break;
        case 'hw-btn-prn-spooler': restartSpoolerFlow(); break;
        case 'hw-btn-prn-report': exportPrinterReportFlow(); break;
        case 'hw-btn-test-close': {
          const card = q('hw-prn-test-card');
          if (card) card.classList.add('hidden');
          break;
        }
        case 'hw-btn-jobs-refresh':
          if (localState.selectedJobsPrinter) openJobsInspector(localState.selectedJobsPrinter);
          break;
        case 'hw-btn-jobs-clear-all': clearEntireQueue(); break;
        case 'hw-btn-jobs-close':
          localState.selectedJobsPrinter = '';
          renderJobsPanel();
          break;
        default: break;
      }
    });

    localState.root.addEventListener('change', (e) => {
      if (e.target && e.target.id === 'hw-drv-filter') {
        const val = String(e.target.value || 'All');
        localState.driverFilter = DRIVER_FILTERS.includes(val) ? val : 'All';
        if (!isBusy()) refreshDrivers();
        else renderDrivers();
      }
    });

    localState.root.addEventListener('input', (e) => {
      if (e.target && e.target.id === 'hw-drv-search') {
        localState.driverSearch = e.target.value || '';
        renderDrivers();
      }
    });
  }

  function ensureMounted(ctx) {
    if (ctx) localState.ctx = ctx;
    if (localState.mounted && localState.root) return true;
    const container = document.getElementById('screen-hardware');
    if (!container) return false;
    localState.root = container;
    container.innerHTML = renderHtml();
    bindEvents();
    localState.mounted = true;
    switchTab(localState.activeTab);
    return true;
  }

  function onProgress(data) {
    if (!data || (data.source !== 'hardware' && data.source !== 'drv_manage' && data.source !== 'drv_inventory' && data.source !== 'prn_manage')) {
      return;
    }
    const pct = Math.max(0, Math.min(100, Math.round(Number(data.percent) || 0)));
    localState.progress = {
      active: pct < 100,
      percent: pct,
      text: String(data.text || ''),
    };
    renderProgress();
  }

  window.ITToolkitScreens = window.ITToolkitScreens || {};
  window.ITToolkitScreens.hardware = {
    mount(ctx) {
      ensureMounted(ctx);
    },
    onShow(ctx) {
      if (!ensureMounted(ctx)) return;
      if (localState.activeTab === 'drivers' && !localState.packsLoaded) {
        refreshDriverPacks();
      } else if (localState.activeTab === 'printers' && !localState.printersLoaded) {
        refreshPrinters();
      }
    },
    onProgress,
  };
})();
