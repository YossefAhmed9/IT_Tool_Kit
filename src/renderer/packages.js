'use strict';

(function () {
  const pkgState = {
    tab: 'catalog',
    updates: [],
    selected: new Set(),
    policy: null,
    warnings: [],
    deps: null,
  };

  const el = (id) => document.getElementById(id);
  const esc = (v) => (pkgState.deps?.escapeHtml ? pkgState.deps.escapeHtml(v) : String(v ?? ''));
  const toast = (m, k) => pkgState.deps?.showToast?.(m, k);
  const setBusy = (d, l) => pkgState.deps?.setBusy?.(d, l);

  function trustBadge(state) {
    const s = String(state || 'Unknown');
    const cls = s === 'Verified' ? 'success' : s === 'Signed' ? 'info' : s === 'Invalid' ? 'error' : 'warning';
    return `<span class="badge ${cls}">${esc(s.toUpperCase())}</span>`;
  }

  function switchTab(tab) {
    pkgState.tab = tab;
    document.querySelectorAll('[data-pkg-tab]').forEach((b) => b.classList.toggle('primary', b.dataset.pkgTab === tab));
    const catalogPane = el('install-catalog-pane');
    const updatePane = el('install-updates-pane');
    const baselinesPane = el('install-baselines-pane');
    if (catalogPane) catalogPane.classList.toggle('hidden', tab !== 'catalog');
    if (updatePane) updatePane.classList.toggle('hidden', tab !== 'updates');
    if (baselinesPane) baselinesPane.classList.toggle('hidden', tab !== 'baselines');
    if (tab === 'updates') renderUpdatesPane();
    if (tab === 'baselines') renderBaselinesPane();
  }

  async function renderUpdatesPane() {
    const box = el('install-updates-pane');
    if (!box) return;
    if (!pkgState.policy) {
      pkgState.policy = await window.ittoolkit.packages.getPolicy();
    }
    const warnHtml = pkgState.warnings.length
      ? `<div class="callout warning" style="margin-bottom:10px;"><div>${pkgState.warnings.map(esc).join(' | ')}</div></div>`
      : '';
    const thirdPartyNotice = '<div class="callout info" style="margin-bottom:10px;"><div><b>SAFETY NOTE:</b> WinGet exposes third-party packages; source metadata is not a guarantee of safety. Review trust badges, exclusions, and pinned versions before updating.</div></div>';

    box.innerHTML = `
      ${thirdPartyNotice}
      ${warnHtml}
      <div class="net-form-row" style="margin-bottom:10px;">
        <button id="btn-pkg-check" class="retro-btn compact primary">[ CHECK UPDATES ]</button>
        <button id="btn-pkg-bulk" class="retro-btn compact" ${pkgState.selected.size ? '' : 'disabled'}>[ UPDATE SELECTED (${pkgState.selected.size}) ]</button>
        <button id="btn-pkg-export" class="retro-btn compact">[ EXPORT LIST ]</button>
        <button id="btn-pkg-import" class="retro-btn compact">[ IMPORT LIST ]</button>
      </div>
      ${pkgState.updates.length
        ? `<table class="retro-table"><thead><tr><th>Sel</th><th>Package</th><th>Installed</th><th>Available</th><th>Source</th><th>Trust</th><th>Policy</th></tr></thead><tbody>${
            pkgState.updates.map((u) => `
              <tr>
                <td><input type="checkbox" data-pkg-sel="${esc(u.id)}" ${pkgState.selected.has(u.id) ? 'checked' : ''} ${u.excluded ? 'disabled' : ''} /></td>
                <td><b>${esc(u.name)}</b><div class="kv-label mono">${esc(u.id)}</div></td>
                <td class="cell-mono">${esc(u.installedVersion)}</td>
                <td class="cell-mono">${esc(u.availableVersion)}</td>
                <td class="cell-mono">${esc(u.source)}</td>
                <td>${trustBadge(u.trustState)}</td>
                <td class="inline-actions">
                  <button class="retro-btn compact" data-pkg-excl="${esc(u.id)}">${u.excluded ? '[ UNEXCLUDE ]' : '[ EXCLUDE ]'}</button>
                </td>
              </tr>`).join('')
          }</tbody></table>`
        : '<div class="empty-inline mono">Click [ CHECK UPDATES ] to scan for available package updates.</div>'}`;

    el('btn-pkg-check').onclick = async () => {
      setBusy(1, 'CHECKING UPDATES');
      try {
        const res = await window.ittoolkit.packages.checkUpdates({ online: !pkgState.deps?.isOffline?.() });
        pkgState.updates = res.updates || [];
        pkgState.warnings = res.warnings || [];
        pkgState.policy = res.policy || pkgState.policy;
        toast(`Found ${pkgState.updates.length} update(s)`, 'info');
        renderUpdatesPane();
      } finally {
        setBusy(-1);
      }
    };
    el('btn-pkg-bulk').onclick = async () => {
      const items = pkgState.updates.filter((u) => pkgState.selected.has(u.id));
      setBusy(1, `UPDATING ${items.length} PACKAGE(S)`);
      try {
        const res = await window.ittoolkit.packages.bulkUpdate(items, { online: !pkgState.deps?.isOffline?.(), silent: true });
        toast(`Updated ${res.succeeded}, failed ${res.failed}, skipped ${res.skipped}${res.restartRequired ? ' (restart required)' : ''}`, res.failed ? 'warning' : 'success');
        pkgState.selected.clear();
        renderUpdatesPane();
      } finally {
        setBusy(-1);
      }
    };
    el('btn-pkg-export').onclick = async () => {
      const json = await window.ittoolkit.packages.exportList();
      pkgState.deps?.openFormModal?.({
        title: 'Export Package List JSON',
        okLabel: 'CLOSE',
        hideCancel: true,
        html: `<textarea readonly rows="12" class="mono" style="width:100%;">${esc(json)}</textarea>`,
      });
    };
    el('btn-pkg-import').onclick = async () => {
      const raw = await pkgState.deps?.openFormModal?.({
        title: 'Import Package List JSON',
        okLabel: 'IMPORT',
        html: '<textarea id="pkg-imp" rows="10" class="mono" style="width:100%;"></textarea>',
        onConfirm: (r) => r.querySelector('#pkg-imp').value.trim(),
      });
      if (!raw) return;
      try {
        await window.ittoolkit.packages.importList(raw);
        toast('Package list imported', 'success');
        renderUpdatesPane();
      } catch (e) {
        toast(`Import failed: ${e.message || e}`, 'error');
      }
    };
    box.querySelectorAll('[data-pkg-sel]').forEach((cb) => {
      cb.onchange = () => {
        if (cb.checked) pkgState.selected.add(cb.dataset.pkgSel);
        else pkgState.selected.delete(cb.dataset.pkgSel);
        renderUpdatesPane();
      };
    });
    box.querySelectorAll('[data-pkg-excl]').forEach((b) => {
      b.onclick = async () => {
        const id = b.dataset.pkgExcl;
        const curr = pkgState.updates.find((u) => u.id === id);
        pkgState.policy = await window.ittoolkit.packages.setExclusion(id, !(curr && curr.excluded));
        if (curr) curr.excluded = !curr.excluded;
        pkgState.selected.delete(id);
        renderUpdatesPane();
      };
    });
  }

  async function renderBaselinesPane() {
    const box = el('install-baselines-pane');
    if (!box) return;
    const [adapters, baselines, cache, policy] = await Promise.all([
      window.ittoolkit.packages.listAdapters(),
      window.ittoolkit.packages.getBaselines(),
      window.ittoolkit.packages.getCacheInfo(),
      window.ittoolkit.packages.getPolicy(),
    ]);

    box.innerHTML = `
      <div class="two-col">
        <div class="retro-card">
          <div class="retro-card-header"><h3>PACKAGE ADAPTERS</h3></div>
          <div class="retro-card-body">
            ${adapters.map((a) => `
              <div style="margin-bottom:8px;">
                <b>${esc(a.name)}</b> <span class="badge ${a.enabled ? 'success' : 'info'}">${a.enabled ? 'ENABLED' : 'OPTIONAL'}</span>
                <div class="kv-label mono">${esc(a.description)}</div>
              </div>`).join('')}
          </div>
        </div>
        <div class="retro-card">
          <div class="retro-card-header"><h3>CACHE &amp; SCHEDULE</h3></div>
          <div class="retro-card-body">
            <div class="mono">Cache: ${esc(cache.files)} file(s), ${Math.round((cache.totalBytes || 0) / 1024)} KB</div>
            <button id="btn-pkg-clear-cache" class="retro-btn compact danger" style="margin:8px 0;">[ CLEAR CACHE ]</button>
            <div style="margin-top:8px;">
              <label class="mono"><input id="pkg-sched-check" type="checkbox" ${policy.schedule?.checkEnabled ? 'checked' : ''} /> Scheduled update checks</label><br/>
              <label class="mono"><input id="pkg-sched-install" type="checkbox" ${policy.schedule?.autoInstallOptIn ? 'checked' : ''} /> Opt-in automatic installation</label>
              <div style="margin-top:8px;"><button id="btn-pkg-save-sched" class="retro-btn compact primary">[ SAVE SCHEDULE ]</button></div>
            </div>
          </div>
        </div>
      </div>
      <div class="retro-card" style="margin-top:12px;">
        <div class="retro-card-header"><h3>APPLICATION BASELINES (${baselines.length})</h3></div>
        <div class="retro-card-body">
          <table class="retro-table"><thead><tr><th>Baseline</th><th>Apps</th><th>Description</th></tr></thead><tbody>${
            baselines.map((b) => `<tr><td><b>${esc(b.name)}</b></td><td class="cell-mono">${(b.apps || []).length}</td><td>${esc(b.description || '')}</td></tr>`).join('')
          }</tbody></table>
        </div>
      </div>`;

    el('btn-pkg-clear-cache').onclick = async () => {
      const r = await window.ittoolkit.packages.clearCache();
      toast(`Cleared ${r.removed} cached file(s)`, 'info');
      renderBaselinesPane();
    };
    el('btn-pkg-save-sched').onclick = async () => {
      await window.ittoolkit.packages.setSchedule({
        checkEnabled: el('pkg-sched-check').checked,
        intervalHours: policy.schedule?.intervalHours || 24,
        autoInstallOptIn: el('pkg-sched-install').checked,
      });
      toast('Update schedule saved', 'success');
    };
  }

  window.PackagesUI = {
    init: (deps) => {
      pkgState.deps = deps;
      document.querySelectorAll('[data-pkg-tab]').forEach((b) => {
        b.onclick = () => switchTab(b.dataset.pkgTab);
      });
    },
    switchTab,
  };
})();
