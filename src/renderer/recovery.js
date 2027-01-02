'use strict';

(function () {
  const recState = { prereqs: null, deps: null };
  const el = (id) => document.getElementById(id);
  const esc = (v) => (recState.deps?.escapeHtml ? recState.deps.escapeHtml(v) : String(v ?? ''));
  const toast = (m, k) => recState.deps?.showToast?.(m, k);

  async function refresh() {
    recState.prereqs = await window.ittoolkit.recovery.checkPrereqs();
    render();
  }

  function render() {
    const body = el('recovery-body');
    if (!body) return;
    const d = recState.prereqs?.data || {};
    const usbDisks = Array.isArray(d.usbDisks) ? d.usbDisks : [];
    body.innerHTML = `
      <div class="callout warning" style="margin-bottom:10px;">
        <div><b>SAFETY &amp; BITLOCKER POLICY:</b> Never formats a USB drive without exact device-name confirmation. Never bypasses BitLocker encryption — recovery credentials are required for protected volumes.</div>
      </div>
      <div class="kv-grid" style="margin-bottom:12px;">
        <div><div class="kv-label">ADK WinPE Ready</div><div class="kv-value mono">${d.adkReady ? 'YES' : 'NO (Install Windows ADK + WinPE Add-on)'}</div></div>
        <div><div class="kv-label">DISM Available</div><div class="kv-value mono">${d.hasDism ? 'YES' : 'NO'}</div></div>
        <div><div class="kv-label">Removable USB Targets</div><div class="kv-value mono">${usbDisks.length}</div></div>
      </div>
      ${usbDisks.length ? `<table class="retro-table" style="margin-bottom:12px;"><thead><tr><th>Disk #</th><th>Friendly Name</th><th>Size (GB)</th><th>Bus</th></tr></thead><tbody>${
        usbDisks.map((u) => `<tr><td class="cell-mono">${u.diskNumber}</td><td class="cell-mono">${esc(u.friendlyName)}</td><td class="cell-mono">${u.sizeGb}</td><td>${esc(u.busType)}</td></tr>`).join('')
      }</tbody></table>` : '<div class="empty-inline mono" style="margin-bottom:12px;">No non-system USB target disks detected.</div>'}
      <div class="net-form-row">
        <button id="btn-rec-check" class="retro-btn compact primary">[ CHECK PREREQUISITES ]</button>
        <label class="mono">Offline Windows Dir <input id="rec-windir" type="text" placeholder="e.g. D:\\Windows" /></label>
        <button id="btn-rec-inspect" class="retro-btn compact">[ OFFLINE INSPECT ]</button>
      </div>`;

    el('btn-rec-check').onclick = refresh;
    el('btn-rec-inspect').onclick = async () => {
      const r = await window.ittoolkit.recovery.offlineInspect({ offlineWindowsDir: el('rec-windir').value.trim() });
      toast(r.summary || 'Offline inspection complete', 'info');
    };
  }

  window.RecoveryUI = { init: (deps) => { recState.deps = deps; }, onActivate: refresh };
})();
