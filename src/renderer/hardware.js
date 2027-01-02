'use strict';

(function () {
  const hwState = { tab: 'drivers', drivers: [], printers: [], deps: null };
  const el = (id) => document.getElementById(id);
  const esc = (v) => (hwState.deps?.escapeHtml ? hwState.deps.escapeHtml(v) : String(v ?? ''));
  const toast = (m, k) => hwState.deps?.showToast?.(m, k);
  const setBusy = (d, l) => hwState.deps?.setBusy?.(d, l);

  function loadTab(tab) {
    hwState.tab = tab;
    document.querySelectorAll('[data-hw-tab]').forEach((b) => b.classList.toggle('primary', b.dataset.hwTab === tab));
    if (tab === 'drivers') renderDrivers();
    else renderPrinters();
  }

  async function renderDrivers() {
    el('hw-tab-title').textContent = 'DRIVER MANAGER';
    const body = el('hw-tab-body');
    body.innerHTML = '<div class="net-form-row" style="margin-bottom:10px;"><button id="btn-hw-drv-scan" class="retro-btn compact primary">[ SCAN DRIVERS ]</button><button id="btn-hw-drv-export" class="retro-btn compact">[ EXPORT DRIVER PACK ]</button></div><div id="hw-drv-table"><div class="empty-inline mono">Click [ SCAN DRIVERS ] to inventory installed drivers.</div></div>';

    const paint = () => {
      const wrap = el('hw-drv-table');
      if (!wrap) return;
      if (!hwState.drivers.length) return;
      wrap.innerHTML = `<table class="retro-table"><thead><tr><th>Device</th><th>Class</th><th>Provider</th><th>Version</th><th>INF</th><th>Trust</th><th>Status</th></tr></thead><tbody>${
        hwState.drivers.slice(0, 200).map((d) => `<tr><td>${esc(d.device)}${d.bootCritical ? ' <span class="badge warning">CRITICAL</span>' : ''}</td><td>${esc(d.deviceClass)}</td><td>${esc(d.provider)}</td><td class="cell-mono">${esc(d.version)}</td><td class="cell-mono">${esc(d.infName)}</td><td><span class="badge ${d.isSigned ? 'success' : 'warning'}">${esc(d.trustState || 'Unknown')}</span></td><td>${esc(d.status)}</td></tr>`).join('')
      }</tbody></table>`;
    };
    paint();

    el('btn-hw-drv-scan').onclick = async () => {
      setBusy(1, 'INVENTORYING DRIVERS');
      try {
        const res = await window.ittoolkit.hardware.drivers('Inventory', 'Preview', {});
        hwState.drivers = res?.data?.rows || [];
        toast(res.summary || 'Driver scan complete', 'info');
        paint();
      } finally { setBusy(-1); }
    };
    el('btn-hw-drv-export').onclick = async () => {
      const dir = await window.ittoolkit.internals.pickPath('folder');
      if (!dir) return;
      setBusy(1, 'EXPORTING DRIVER PACK');
      try {
        const res = await window.ittoolkit.hardware.drivers('ExportPack', 'Apply', { ExportDir: dir });
        toast(res.summary || 'Driver export complete', res.status === 'ok' ? 'success' : 'warning');
      } finally { setBusy(-1); }
    };
  }

  async function renderPrinters() {
    el('hw-tab-title').textContent = 'PRINTER MANAGER';
    const body = el('hw-tab-body');
    body.innerHTML = `
      <div class="net-form-row" style="margin-bottom:10px;">
        <button id="btn-hw-prt-scan" class="retro-btn compact primary">[ SCAN PRINTERS ]</button>
        <button id="btn-hw-prt-spooler" class="retro-btn compact danger">[ RESTART SPOOLER ]</button>
        <button id="btn-hw-prt-export" class="retro-btn compact">[ EXPORT REPORT ]</button>
      </div>
      <div class="net-form-row" style="margin-bottom:10px;">
        <label class="mono">Test Host <input id="hw-prt-host" type="text" placeholder="printer IP or hostname" /></label>
        <button id="btn-hw-prt-test" class="retro-btn compact">[ TEST CONNECTIVITY ]</button>
      </div>
      <div id="hw-prt-table"><div class="empty-inline mono">Click [ SCAN PRINTERS ] to inspect local and network printers.</div></div>`;

    const paint = () => {
      const wrap = el('hw-prt-table');
      if (!wrap || !hwState.printers.length) return;
      wrap.innerHTML = `<table class="retro-table"><thead><tr><th>Printer</th><th>Driver</th><th>Port</th><th>Status</th><th>Jobs</th><th>Actions</th></tr></thead><tbody>${
        hwState.printers.map((p) => `<tr><td><b>${esc(p.name)}</b>${p.isDefault ? ' <span class="badge success">DEFAULT</span>' : ''}</td><td>${esc(p.driverName)}</td><td class="cell-mono">${esc(p.portName)}</td><td>${esc(p.status)}</td><td class="cell-mono">${esc(p.jobCount)}</td><td class="inline-actions"><button class="retro-btn compact" data-prt-def="${esc(p.name)}">[ DEFAULT ]</button><button class="retro-btn compact" data-prt-page="${esc(p.name)}">[ TEST PAGE ]</button><button class="retro-btn compact danger" data-prt-clr="${esc(p.name)}">[ CLEAR QUEUE ]</button></td></tr>`).join('')
      }</tbody></table>`;
      wrap.querySelectorAll('[data-prt-def]').forEach((b) => {
        b.onclick = async () => {
          const r = await window.ittoolkit.hardware.printers('SetDefault', 'Apply', { PrinterName: b.dataset.prtDef });
          toast(r.summary || 'Default updated', r.status === 'ok' ? 'success' : 'error');
        };
      });
      wrap.querySelectorAll('[data-prt-page]').forEach((b) => {
        b.onclick = async () => {
          const r = await window.ittoolkit.hardware.printers('TestPage', 'Apply', { PrinterName: b.dataset.prtPage });
          toast(r.summary || 'Test page sent', r.status === 'ok' ? 'success' : 'error');
        };
      });
      wrap.querySelectorAll('[data-prt-clr]').forEach((b) => {
        b.onclick = async () => {
          const ok = await hwState.deps.confirmAction('Clear Entire Queue?', `All pending jobs on "${b.dataset.prtClr}" will be cancelled.`, 'ClearQueue', 'CLEAR ALL JOBS', true);
          if (!ok) return;
          const r = await window.ittoolkit.hardware.printers('ClearQueue', 'Apply', { PrinterName: b.dataset.prtClr, ConfirmQueueClear: true });
          toast(r.summary || 'Queue cleared', r.status === 'ok' ? 'success' : 'warning');
        };
      });
    };
    paint();

    el('btn-hw-prt-scan').onclick = async () => {
      setBusy(1, 'SCANNING PRINTERS');
      try {
        const res = await window.ittoolkit.hardware.printers('Inventory', 'Preview', {});
        hwState.printers = res?.data?.rows || [];
        toast(res.summary || 'Printer scan complete', 'info');
        paint();
      } finally { setBusy(-1); }
    };
    el('btn-hw-prt-spooler').onclick = async () => {
      const ok = await hwState.deps.confirmAction('Restart Print Spooler?', 'Active print jobs will be interrupted and queued files cleared.', 'reset_spooler', 'RESTART', true);
      if (!ok) return;
      const r = await window.ittoolkit.actions.run('reset_spooler', 'Apply', {});
      toast(r.summary || 'Spooler reset', r.status === 'ok' ? 'success' : 'error');
    };
    el('btn-hw-prt-test').onclick = async () => {
      const host = el('hw-prt-host').value.trim();
      const r = await window.ittoolkit.hardware.printers('TestConnectivity', 'Preview', { HostName: host });
      toast(r.summary || 'Test complete', r.status === 'ok' ? 'success' : 'warning');
    };
    el('btn-hw-prt-export').onclick = async () => {
      const p = await window.ittoolkit.hardware.exportPrinterReport({ rows: hwState.printers }, {});
      toast('Printer report exported', 'success');
      window.ittoolkit.system.openPath(p);
    };
  }

  window.HardwareUI = {
    init: (deps) => {
      hwState.deps = deps;
      document.querySelectorAll('[data-hw-tab]').forEach((b) => { b.onclick = () => loadTab(b.dataset.hwTab); });
    },
    onActivate: () => loadTab(hwState.tab),
  };
})();
