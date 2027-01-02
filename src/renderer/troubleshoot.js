'use strict';

(function () {
  const tsState = {
    workflows: [],
    activeWorkflowId: 'no_internet',
    activeSession: null,
    deps: null,
  };

  const el = (id) => document.getElementById(id);
  const esc = (v) => (tsState.deps?.escapeHtml ? tsState.deps.escapeHtml(v) : String(v ?? ''));
  const toast = (m, k) => tsState.deps?.showToast?.(m, k);
  const setBusy = (d, l) => tsState.deps?.setBusy?.(d, l);

  function outcomeBadge(outcome) {
    const o = String(outcome || 'Unknown');
    const cls = o === 'Pass' ? 'success' : o === 'Warning' ? 'warning' : o === 'Fail' ? 'error' : 'info';
    return `<span class="badge ${cls}">${esc(o.toUpperCase())}</span>`;
  }

  function resolutionBadge(status) {
    const s = String(status || 'unresolved');
    const cls = s === 'resolved' ? 'success' : s === 'partially_resolved' ? 'warning' : 'error';
    return `<span class="badge ${cls}">${esc(s.replace('_', ' ').toUpperCase())}</span>`;
  }

  async function refresh() {
    try {
      const res = await window.ittoolkit.troubleshoot.list();
      tsState.workflows = (res && Array.isArray(res.workflows)) ? res.workflows : [];
    } catch (_) {
      tsState.workflows = [];
    }
    render();
  }

  function render() {
    const listEl = el('ts-workflow-list');
    const bodyEl = el('ts-detail-body');
    const titleEl = el('ts-detail-title');
    if (!listEl || !bodyEl) return;

    listEl.innerHTML = tsState.workflows.map((wf) => `
      <button class="cat-item ${wf.id === tsState.activeWorkflowId ? 'active' : ''}" data-ts-wf="${esc(wf.id)}">
        <span>${esc(wf.name)}</span>
        <span class="badge info">${esc(wf.category)}</span>
      </button>`).join('');

    listEl.querySelectorAll('[data-ts-wf]').forEach((b) => {
      b.onclick = () => {
        tsState.activeWorkflowId = b.dataset.tsWf;
        tsState.activeSession = null;
        render();
      };
    });

    const wf = tsState.workflows.find((w) => w.id === tsState.activeWorkflowId);
    if (!wf) {
      bodyEl.innerHTML = '<div class="empty-inline mono">Select a troubleshooting workflow.</div>';
      return;
    }

    titleEl.textContent = wf.name.toUpperCase();
    const sess = tsState.activeSession && tsState.activeSession.workflowId === wf.id ? tsState.activeSession : null;

    const stepsHtml = (sess ? sess.steps : wf.steps.map((s) => ({ ...s, outcome: 'Pending', summary: s.why }))).map((s, idx) => `
      <tr>
        <td class="cell-mono">${idx + 1}</td>
        <td><b>${esc(s.name)}</b><div class="kv-label mono">${esc(s.why || '')}</div></td>
        <td>${sess ? outcomeBadge(s.outcome) : '<span class="badge">PENDING</span>'}</td>
        <td class="cell-wrap mono">${esc(s.summary || '')}</td>
      </tr>`).join('');

    const actionsHtml = sess && sess.proposedActions && sess.proposedActions.length
      ? sess.proposedActions.map((pa) => `
        <div class="env-card" style="margin-top:8px;">
          <div class="env-card-head">
            <div>
              <b>${esc(pa.title)}</b>
              <span class="badge ${pa.risk === 'safe' ? 'success' : 'warning'}" style="margin-left:6px;">${esc(pa.risk.toUpperCase())}</span>
              ${pa.needsAdmin ? '<span class="badge info" style="margin-left:4px;">ADMIN</span>' : ''}
              <div class="app-row-desc">${esc(pa.rationale)}</div>
            </div>
            <div class="inline-actions">
              ${pa.supportsPreview ? `<button class="retro-btn compact" data-ts-preview="${esc(pa.actionId)}">[ PREVIEW ]</button>` : ''}
              <button class="retro-btn compact primary" data-ts-apply="${esc(pa.actionId)}">[ APPROVE &amp; APPLY ]</button>
              ${pa.supportsUndo ? `<button class="retro-btn compact" data-ts-undo="${esc(pa.actionId)}">[ UNDO ]</button>` : ''}
            </div>
          </div>
        </div>`).join('')
      : (sess ? '<div class="empty-inline mono" style="margin-top:8px;">No remediation actions required for the detected findings.</div>' : '');

    bodyEl.innerHTML = `
      <div class="callout info">
        <div><b>SYMPTOM:</b> ${esc(wf.symptom)}</div>
        <div class="inline-actions">
          <button id="btn-ts-run" class="retro-btn compact primary">[ RUN DIAGNOSIS ]</button>
          ${sess ? '<button id="btn-ts-verify" class="retro-btn compact">[ RE-VERIFY ]</button>' : ''}
          ${sess ? '<button id="btn-ts-export" class="retro-btn compact">[ EXPORT REPORT ]</button>' : ''}
        </div>
      </div>
      ${sess ? `
        <div class="kv-grid" style="margin:10px 0;">
          <div><div class="kv-label">Status</div><div>${resolutionBadge(sess.resolutionStatus)}</div></div>
          <div><div class="kv-label">Confidence</div><div class="kv-value mono">${esc(sess.confidence)}</div></div>
          <div><div class="kv-label">Likely Cause</div><div class="kv-value mono">${esc(sess.likelyCause)}</div></div>
        </div>` : ''}
      <table class="retro-table" style="margin-top:10px;">
        <thead><tr><th>#</th><th>Check &amp; Reason</th><th>Outcome</th><th>Summary</th></tr></thead>
        <tbody>${stepsHtml}</tbody>
      </table>
      ${sess ? `<h3 style="margin-top:14px;">PROPOSED REMEDIATIONS (MANUAL APPROVAL REQUIRED)</h3>${actionsHtml}` : ''}`;

    el('btn-ts-run').onclick = async () => {
      setBusy(1, `DIAGNOSING: ${wf.name}`);
      try {
        tsState.activeSession = await window.ittoolkit.troubleshoot.diagnose(wf.id, {});
        toast(`Diagnosis finished: ${tsState.activeSession.resolutionStatus}`, 'info');
        render();
      } catch (e) {
        toast(`Diagnosis failed: ${e.message || e}`, 'error');
      } finally {
        setBusy(-1);
      }
    };

    if (el('btn-ts-verify')) {
      el('btn-ts-verify').onclick = async () => {
        setBusy(1, 'RE-VERIFYING CHECKS');
        try {
          tsState.activeSession = await window.ittoolkit.troubleshoot.verify(sess.sessionId);
          toast(`Verification: ${tsState.activeSession.resolutionStatus}`, 'info');
          render();
        } finally {
          setBusy(-1);
        }
      };
    }

    if (el('btn-ts-export')) {
      el('btn-ts-export').onclick = async () => {
        try {
          const outPath = await window.ittoolkit.troubleshoot.exportSession(sess.sessionId);
          toast('Troubleshooting report exported', 'success');
          window.ittoolkit.system.openPath(outPath);
        } catch (e) {
          toast(`Export failed: ${e.message || e}`, 'error');
        }
      };
    }

    bodyEl.querySelectorAll('[data-ts-preview]').forEach((b) => {
      b.onclick = async () => {
        setBusy(1, `PREVIEW: ${b.dataset.tsPreview}`);
        try {
          const prev = await window.ittoolkit.troubleshoot.previewAction(sess.sessionId, b.dataset.tsPreview, {});
          toast(`Preview: ${prev.summary || prev.status}`, 'info');
        } finally {
          setBusy(-1);
        }
      };
    });

    bodyEl.querySelectorAll('[data-ts-apply]').forEach((b) => {
      b.onclick = async () => {
        const actionId = b.dataset.tsApply;
        const ok = await tsState.deps.confirmAction(
          `Apply ${actionId}?`,
          'You are approving a state-changing remediation action. Failed diagnostic checks will be re-run automatically afterward.',
          `runAction("${actionId}", "Apply")`,
          'APPROVE & RUN',
          true
        );
        if (!ok) return;
        setBusy(1, `APPLYING: ${actionId}`);
        try {
          const out = await window.ittoolkit.troubleshoot.applyAction(sess.sessionId, actionId, {}, true);
          if (out && out.session) tsState.activeSession = out.session;
          toast(`Applied ${actionId}: ${out?.session?.resolutionStatus || out?.summary || 'done'}`, 'info');
          render();
        } finally {
          setBusy(-1);
        }
      };
    });

    bodyEl.querySelectorAll('[data-ts-undo]').forEach((b) => {
      b.onclick = async () => {
        setBusy(1, `UNDO: ${b.dataset.tsUndo}`);
        try {
          const out = await window.ittoolkit.troubleshoot.undoAction(sess.sessionId, b.dataset.tsUndo);
          if (out && out.session) tsState.activeSession = out.session;
          toast(`Undid ${b.dataset.tsUndo}`, 'info');
          render();
        } finally {
          setBusy(-1);
        }
      };
    });
  }

  window.TroubleshootUI = {
    init: (deps) => { tsState.deps = deps; },
    onActivate: refresh,
  };
})();
