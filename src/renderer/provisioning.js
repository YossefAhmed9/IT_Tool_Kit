'use strict';

(function () {
  const pvState = { profiles: [], selectedId: 'general_lab', plan: null, activeRun: null, deps: null };
  const el = (id) => document.getElementById(id);
  const esc = (v) => (pvState.deps?.escapeHtml ? pvState.deps.escapeHtml(v) : String(v ?? ''));
  const toast = (m, k) => pvState.deps?.showToast?.(m, k);
  const setBusy = (d, l) => pvState.deps?.setBusy?.(d, l);

  async function refresh() {
    const [profiles, activeRun] = await Promise.all([
      window.ittoolkit.provisioning.listProfiles(),
      window.ittoolkit.provisioning.status(),
    ]);
    pvState.profiles = Array.isArray(profiles) ? profiles : [];
    pvState.activeRun = activeRun || null;
    render();
  }

  function render() {
    const body = el('prov-body');
    if (!body) return;
    const opts = pvState.profiles.map((p) => `<option value="${esc(p.id)}" ${p.id === pvState.selectedId ? 'selected' : ''}>${esc(p.name)} (v${esc(p.profileVersion)})</option>`).join('');
    const prof = pvState.profiles.find((p) => p.id === pvState.selectedId);
    const run = pvState.activeRun;

    body.innerHTML = `
      <div class="net-form-row" style="margin-bottom:10px;">
        <label class="mono">Profile <select id="pv-prof">${opts}</select></label>
        <label class="mono">PC Name <input id="pv-name" type="text" placeholder="optional (e.g. LAB-PC-01)" /></label>
        <label class="mono">Power <select id="pv-power"><option value="Balanced">Balanced</option><option value="HighPerformance">HighPerformance</option><option value="PowerSaver">PowerSaver</option></select></label>
        <button id="btn-pv-plan" class="retro-btn compact">[ PREVIEW PLAN ]</button>
        <button id="btn-pv-start" class="retro-btn compact primary">[ START ]</button>
        ${run && (run.status === 'interrupted' || run.status === 'pending_reboot') ? '<button id="btn-pv-resume" class="retro-btn compact primary">[ RESUME ]</button>' : ''}
      </div>
      ${prof ? `<div class="callout info" style="margin-bottom:10px;"><div><b>${esc(prof.name)}:</b> ${esc(prof.description || '')}</div><span class="badge info">OFFLINE-READY</span></div>` : ''}
      ${run ? `<div class="callout ${run.status === 'completed' ? 'info' : 'warning'}" style="margin-bottom:10px;"><div><b>LAST RUN:</b> ${esc(run.profileName)} (v${esc(run.profileVersion)}) — Status: <b>${esc(run.status)}</b> (${(run.completedStepIds || []).length} completed, ${(run.failures || []).length} failed)</div></div>` : ''}
      ${pvState.plan ? `<table class="retro-table"><thead><tr><th>Step</th><th>Phase</th><th>Idempotent</th><th>Reboot</th><th>Verification</th></tr></thead><tbody>${
        pvState.plan.steps.map((s) => `<tr><td><b>${esc(s.name)}</b></td><td>${esc(s.phase)}</td><td>${s.idempotent ? 'Yes' : 'No'}</td><td>${s.rebootRequired ? 'Yes' : 'No'}</td><td>${esc(s.verification)}</td></tr>`).join('')
      }</tbody></table>` : '<div class="empty-inline mono">Select a profile and click [ PREVIEW PLAN ] to inspect all steps before provisioning.</div>'}`;

    el('pv-prof').onchange = () => { pvState.selectedId = el('pv-prof').value; pvState.plan = null; render(); };
    el('btn-pv-plan').onclick = async () => {
      pvState.plan = await window.ittoolkit.provisioning.plan(pvState.selectedId, {
        computerName: el('pv-name').value.trim(),
        powerPlan: el('pv-power').value,
      });
      render();
    };
    el('btn-pv-start').onclick = async () => {
      const ok = await pvState.deps.confirmAction('Start Provisioning?', `Run profile "${pvState.selectedId}" on this PC? Progress is saved after each step for safe resume.`, pvState.selectedId, 'START', true);
      if (!ok) return;
      setBusy(1, 'PROVISIONING');
      try {
        pvState.activeRun = await window.ittoolkit.provisioning.start(pvState.selectedId, {
          computerName: el('pv-name').value.trim(),
          powerPlan: el('pv-power').value,
        });
        toast(`Provisioning: ${pvState.activeRun.status}`, pvState.activeRun.status === 'completed' ? 'success' : 'warning');
        render();
      } catch (e) { toast(`Provisioning error: ${e.message || e}`, 'error'); } finally { setBusy(-1); }
    };
    if (el('btn-pv-resume')) {
      el('btn-pv-resume').onclick = async () => {
        setBusy(1, 'RESUMING PROVISIONING');
        try {
          pvState.activeRun = await window.ittoolkit.provisioning.resume(run.runId);
          toast(`Resumed: ${pvState.activeRun.status}`, 'info');
          render();
        } finally { setBusy(-1); }
      };
    }
  }

  window.ProvisioningUI = { init: (deps) => { pvState.deps = deps; }, onActivate: refresh };
})();
