'use strict';

(function () {
  const intgState = { tools: [], deps: null };
  const el = (id) => document.getElementById(id);
  const esc = (v) => (intgState.deps?.escapeHtml ? intgState.deps.escapeHtml(v) : String(v ?? ''));
  const toast = (m, k) => intgState.deps?.showToast?.(m, k);
  const setBusy = (d, l) => intgState.deps?.setBusy?.(d, l);

  async function renderInto(body) {
    if (!body) return;
    intgState.tools = await window.ittoolkit.integrations.list();
    body.innerHTML = `
      <div class="callout info" style="margin-bottom:10px;">
        <div><b>BUILT-IN VS EXTERNAL:</b> Built-in diagnostics run inside IT Toolkit. External utilities (e.g., Sysinternals / WinDbg) are NOT bundled due to licensing and require verification before launch.</div>
      </div>
      <table class="retro-table"><thead><tr><th>Tool</th><th>Type</th><th>Publisher / License</th><th>Verification</th><th>Action</th></tr></thead><tbody>${
        intgState.tools.map((t) => `
          <tr>
            <td><b>${esc(t.name)}</b><div class="kv-label mono">${esc(t.notes || '')}</div></td>
            <td><span class="badge ${t.kind === 'builtin' ? 'success' : 'warning'}">${esc(t.kind.toUpperCase())}</span></td>
            <td>${esc(t.publisher)}<div class="kv-label mono">${esc(t.license)}${t.redistributionAllowed ? '' : ' (not bundled)'}</div></td>
            <td class="cell-wrap mono">${esc(t.verificationMethod)}</td>
            <td>${t.kind === 'builtin'
              ? `<button class="retro-btn compact primary" data-intg-run="${esc(t.id)}">[ RUN ]</button>`
              : `<button class="retro-btn compact" data-intg-url="${esc(t.sourceUrl)}">[ OFFICIAL DOCS ]</button>`}</td>
          </tr>`).join('')
      }</tbody></table>`;

    body.querySelectorAll('[data-intg-run]').forEach((b) => {
      b.onclick = async () => {
        setBusy(1, `RUNNING ${b.dataset.intgRun}`);
        try {
          const r = await window.ittoolkit.integrations.runBuiltin(b.dataset.intgRun, {});
          toast(r.summary || 'Complete', r.status === 'ok' ? 'success' : 'warning');
        } finally { setBusy(-1); }
      };
    });
    body.querySelectorAll('[data-intg-url]').forEach((b) => {
      b.onclick = () => window.ittoolkit.system.openExternal(b.dataset.intgUrl);
    });
  }

  window.IntegrationsUI = {
    init: (deps) => { intgState.deps = deps; },
    renderInto,
  };
})();
