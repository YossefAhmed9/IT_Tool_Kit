'use strict';

(function () {
  const astState = { tab: 'inventory', assets: [], healthV2: null, deps: null };
  const el = (id) => document.getElementById(id);
  const esc = (v) => (astState.deps?.escapeHtml ? astState.deps.escapeHtml(v) : String(v ?? ''));
  const toast = (m, k) => astState.deps?.showToast?.(m, k);

  async function refresh() {
    const [assets, healthV2] = await Promise.all([
      window.ittoolkit.assets.list(),
      window.ittoolkit.assets.healthV2(),
    ]);
    astState.assets = Array.isArray(assets) ? assets : [];
    astState.healthV2 = healthV2 || null;
    render();
  }

  function render() {
    const body = el('assets-body');
    if (!body) return;
    document.querySelectorAll('[data-ast-tab]').forEach((b) => b.classList.toggle('primary', b.dataset.astTab === astState.tab));

    if (astState.tab === 'health') {
      const h = astState.healthV2;
      if (!h) { body.innerHTML = '<div class="empty-inline mono">No Health Score V2 data yet.</div>'; return; }
      body.innerHTML = `
        <div class="callout ${h.incomplete ? 'warning' : 'info'}" style="margin-bottom:10px;">
          <div><b>HEALTH SCORE V2 (v${esc(h.formulaVersion)}):</b> ${h.score !== null ? `${h.score}/100` : 'N/A'} &mdash; Coverage: ${h.coveragePct}% ${h.incomplete ? '(INCOMPLETE — unknown checks are NOT counted as passes)' : ''}</div>
          <span class="badge ${h.criticalIssues.length ? 'error' : 'success'}">${h.criticalIssues.length} CRITICAL</span>
        </div>
        <table class="retro-table"><thead><tr><th>Category</th><th>Weight</th><th>Score</th><th>Status</th><th>Checks</th><th>Unknown</th></tr></thead><tbody>${
          Object.values(h.categories || {}).map((c) => `<tr><td><b>${esc(c.label)}</b></td><td class="cell-mono">${c.weight}</td><td class="cell-mono">${c.covered ? c.score : '-'}</td><td>${esc(c.status.toUpperCase())}</td><td class="cell-mono">${c.checkCount}</td><td class="cell-mono">${c.unknownCount}</td></tr>`).join('')
        }</tbody></table>
        ${h.deductions.length ? `<h3 style="margin-top:12px;">DEDUCTIONS &amp; EVIDENCE</h3><table class="retro-table"><thead><tr><th>Category</th><th>Points</th><th>Reason</th><th>Evidence</th></tr></thead><tbody>${
          h.deductions.map((d) => `<tr><td>${esc(d.category)}</td><td class="cell-mono">-${d.points}</td><td>${esc(d.reason)}</td><td class="cell-wrap mono">${esc(d.evidence)}</td></tr>`).join('')
        }</tbody></table>` : ''}`;
      return;
    }

    body.innerHTML = `
      <div class="net-form-row" style="margin-bottom:10px;">
        <button id="btn-ast-capture" class="retro-btn compact primary">[ CAPTURE LOCAL ASSET ]</button>
        <button id="btn-ast-export" class="retro-btn compact">[ EXPORT JSON ]</button>
      </div>
      ${astState.assets.length ? `<table class="retro-table"><thead><tr><th>PC Name</th><th>Machine ID</th><th>Lab / Room</th><th>OS</th><th>Health</th><th>Maintenance</th></tr></thead><tbody>${
        astState.assets.map((a) => `<tr><td><b>${esc(a.pcName)}</b></td><td class="cell-mono">${esc(a.machineId)}</td><td>${esc(`${a.lab || '-'} / ${a.room || '-'}`)}</td><td>${esc(a.osCaption || '-')}</td><td>${esc(a.healthState || 'Unknown')}</td><td class="cell-mono">${(a.maintenanceHistory || []).length} record(s)</td></tr>`).join('')
      }</tbody></table>` : '<div class="empty-inline mono">No machine assets recorded yet. Click [ CAPTURE LOCAL ASSET ].</div>'}`;

    el('btn-ast-capture').onclick = async () => {
      await window.ittoolkit.assets.captureLocal({});
      toast('Local asset captured', 'success');
      refresh();
    };
    el('btn-ast-export').onclick = async () => {
      const p = await window.ittoolkit.assets.export(null);
      toast('Asset inventory exported', 'success');
      window.ittoolkit.system.openPath(p);
    };
  }

  window.AssetsUI = {
    init: (deps) => {
      astState.deps = deps;
      document.querySelectorAll('[data-ast-tab]').forEach((b) => { b.onclick = () => { astState.tab = b.dataset.astTab; render(); }; });
    },
    onActivate: refresh,
  };
})();
