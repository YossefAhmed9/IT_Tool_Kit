(() => {
  'use strict';

  const EXTERNAL_MODAL_ACTION_IDS = new Set([
    'repair_domain_trust',
    'domain_fix_toolkit',
  ]);

  const local = {
    ctx: null,
    root: null,
    mounted: false,
    keydownBound: false,
    view: 'workflows',
    workflows: [],
    workflowErrors: [],
    workflowsLoaded: false,
    workflowsLoading: false,
    workflowsLoadError: '',
    history: [],
    historyLoading: false,
    historyLoadError: '',
    session: null,
    activeRun: false,
    activeRunLabel: '',
    progress: { percent: 0, text: '' },
    previewCache: {},
    actionBusyId: null,
    actionErrors: {},
    undoResults: {},
    openStepDetails: new Set(),
  };

  function getApi() {
    return (typeof window !== 'undefined' && window.ittoolkit) ? window.ittoolkit : null;
  }

  function scrollContentTop() {
    const content = document.getElementById('content');
    if (content && typeof content.scrollTop === 'number') content.scrollTop = 0;
  }

  function esc(value) {
    if (local.ctx && typeof local.ctx.escapeHtml === 'function') {
      return local.ctx.escapeHtml(value);
    }
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function linkify(value) {
    if (local.ctx && typeof local.ctx.linkifyText === 'function') {
      return local.ctx.linkifyText(value);
    }
    return esc(value);
  }

  function formatDate(raw) {
    if (!raw) return '-';
    if (local.ctx && typeof local.ctx.formatDateYmd === 'function') {
      return local.ctx.formatDateYmd(raw);
    }
    const s = String(raw).trim();
    if (s.includes('T')) return s.slice(0, 16).replace('T', ' ');
    return s;
  }

  function formatBytes(bytes) {
    if (local.ctx && typeof local.ctx.formatBytesShort === 'function') {
      return local.ctx.formatBytesShort(bytes);
    }
    const n = Number(bytes || 0);
    if (n <= 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatDuration(ms) {
    const n = Number(ms || 0);
    if (!Number.isFinite(n) || n <= 0) return '0ms';
    if (n < 1000) return `${Math.round(n)}ms`;
    return `${(n / 1000).toFixed(1)}s`;
  }

  function makeAsciiBar(pct) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    if (local.ctx && typeof local.ctx.asciiBar === 'function') {
      return local.ctx.asciiBar(clamped);
    }
    const filled = Math.round((clamped / 100) * 20);
    return `[${'█'.repeat(filled)}${'░'.repeat(20 - filled)}] ${clamped}%`;
  }

  function toast(msg, kind = 'info', durationMs = 3000) {
    if (local.ctx && typeof local.ctx.showToast === 'function') {
      local.ctx.showToast(msg, kind, durationMs);
    }
  }

  function setBusy(delta, label) {
    if (local.ctx && typeof local.ctx.setBusy === 'function') {
      local.ctx.setBusy(delta, label);
    }
  }

  function getState() {
    return (local.ctx && local.ctx.state) ? local.ctx.state : {};
  }

  function isIntegrityBlocked() {
    const st = getState();
    return Boolean(st.integrity && !st.integrity.ok);
  }

  function isAdmin() {
    const st = getState();
    return Boolean(st.isAdmin);
  }

  function getUndoIds() {
    const st = getState();
    return Array.isArray(st.undoIds) ? st.undoIds : [];
  }

  function getActionMeta(actionId) {
    const st = getState();
    const list = Array.isArray(st.actions) ? st.actions : [];
    return list.find((a) => a && a.id === actionId) || null;
  }

  function isExternalModalAction(actionId) {
    if (EXTERNAL_MODAL_ACTION_IDS.has(actionId)) return true;
    const meta = getActionMeta(actionId);
    return Boolean(meta && meta.requiresCredentials);
  }

  function outcomeBadgeClass(outcome) {
    const norm = String(outcome || '').trim().toLowerCase();
    if (norm === 'pass' || norm === 'ok') return 'success';
    if (norm === 'warning' || norm === 'warn' || norm === 'needs_admin') return 'warning';
    if (norm === 'fail' || norm === 'error') return 'error';
    if (norm === 'unknown') return 'info';
    return '';
  }

  function outcomeLedClass(outcome) {
    const cls = outcomeBadgeClass(outcome);
    return cls || '';
  }

  function resolutionBadgeClass(status) {
    const norm = String(status || '').trim().toLowerCase();
    if (norm === 'no issue detected' || norm === 'resolved') return 'success';
    if (norm === 'partially resolved') return 'warning';
    return 'error';
  }

  function riskBadgeClass(risk) {
    const norm = String(risk || '').trim().toLowerCase();
    if (norm === 'safe') return 'success';
    if (norm === 'destructive') return 'error';
    return 'warning';
  }

  function severityBadgeClass(severity) {
    const norm = String(severity || '').trim().toLowerCase();
    if (norm === 'ok' || norm === 'pass') return 'success';
    if (norm === 'warn' || norm === 'warning') return 'warning';
    if (norm === 'fail' || norm === 'error' || norm === 'critical') return 'error';
    return 'info';
  }

  function confidenceBadgeClass(confidence) {
    const norm = String(confidence || '').trim().toLowerCase();
    if (norm === 'high') return 'primary';
    if (norm === 'medium') return 'info';
    return '';
  }

  function getMachineDisplay(machine) {
    const m = (machine && typeof machine === 'object') ? machine : {};
    const hostname = m.pcName || m.hostname || '-';
    const osText = [m.osCaption, m.osBuild ? `Build ${m.osBuild}` : ''].filter(Boolean).join(' ')
      || m.os
      || m.osRelease
      || '-';
    const user = m.user || '-';
    const domain = m.domainOrWorkgroup || '';
    return { hostname, osText, user, domain };
  }

  function getSortedWorkflows() {
    const featured = [];
    const standard = [];
    for (const wf of local.workflows) {
      if (wf && wf.featured) featured.push(wf);
      else standard.push(wf);
    }
    return [...featured, ...standard];
  }

  function getActionByIdFromSession(actionId) {
    if (!local.session || !Array.isArray(local.session.proposedActions)) return null;
    return local.session.proposedActions.find((a) => a && a.actionId === actionId) || null;
  }

  function formatParamsInline(params) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) return '';
    const entries = Object.entries(params);
    if (!entries.length) return '';
    return entries.map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(', ');
  }

  function buildResultLines(res) {
    if (!res || typeof res !== 'object') return [];
    const lines = [];
    if (res.summary) lines.push(String(res.summary));
    if (typeof res.bytesFreed === 'number' && res.bytesFreed > 0) {
      lines.push(`Estimated / freed size: ${formatBytes(res.bytesFreed)}`);
    }
    if (Array.isArray(res.changed) && res.changed.length > 0) {
      for (const c of res.changed) {
        if (!c || typeof c !== 'object') continue;
        const type = c.type || 'change';
        const target = c.target || '';
        const before = (c.before !== undefined && c.before !== null && c.before !== '') ? `${c.before} -> ` : '';
        const after = (c.after !== undefined && c.after !== null) ? String(c.after) : '';
        lines.push(`• [${type}] ${target}${before || after ? `: ${before}${after}` : ''}`);
      }
    }
    if (Array.isArray(res.messages) && res.messages.length > 0) {
      for (const msg of res.messages) {
        if (msg) lines.push(String(msg));
      }
    }
    return lines;
  }

  function getStepNameMap(session) {
    const map = new Map();
    const steps = (session && Array.isArray(session.steps)) ? session.steps : [];
    for (const s of steps) {
      if (s && s.id) map.set(s.id, s.name || s.id);
    }
    return map;
  }

  function renderProgressCard() {
    if (!local.activeRun) return '';
    const pct = Math.max(0, Math.min(100, Math.round(Number(local.progress.percent) || 0)));
    const label = local.activeRunLabel || 'DIAGNOSING';
    const text = local.progress.text || 'Running checks...';
    return `
      <div class="retro-card ts-progress-card" id="ts-progress-card">
        <div class="retro-card-header">
          <h3 id="ts-progress-title">${esc(label)}</h3>
          <span id="ts-progress-pct" class="badge primary">${pct}%</span>
        </div>
        <div class="retro-card-body">
          <div id="ts-progress-bar" class="ascii-bar">${esc(makeAsciiBar(pct))}</div>
          <div id="ts-progress-text" class="mono muted ts-progress-text">${esc(text)}</div>
        </div>
      </div>`;
  }

  function patchProgressInPlace() {
    if (!local.root) return;
    const card = local.root.querySelector('#ts-progress-card');
    if (!card) return;
    const pct = Math.max(0, Math.min(100, Math.round(Number(local.progress.percent) || 0)));
    const barEl = card.querySelector('#ts-progress-bar');
    const textEl = card.querySelector('#ts-progress-text');
    const pctEl = card.querySelector('#ts-progress-pct');
    if (barEl) barEl.textContent = makeAsciiBar(pct);
    if (textEl) textEl.textContent = local.progress.text || 'Running checks...';
    if (pctEl) pctEl.textContent = `${pct}%`;
  }

  function renderHeader() {
    const isWorkflows = local.view === 'workflows';
    const isSession = local.view === 'session';
    const isHistory = local.view === 'history';
    const workflowsBtnClass = isWorkflows ? 'retro-btn primary' : 'retro-btn';
    const sessionBtnClass = isSession ? 'retro-btn primary' : 'retro-btn';
    const historyBtnClass = isHistory ? 'retro-btn primary' : 'retro-btn';
    const activeSessionBtn = local.session
      ? `<button class="${sessionBtnClass}" data-ts-action="open-current-session" ${local.activeRun ? 'disabled' : ''}>[ ACTIVE SESSION ]</button>`
      : '';
    return `
      <div class="screen-header">
        <div>
          <h1>GUIDED TROUBLESHOOTING</h1>
          <div class="screen-sub mono">READ-ONLY DIAGNOSIS &rarr; EVIDENCE &amp; LIKELY CAUSES &rarr; APPROVED REMEDIATION &rarr; VERIFICATION &rarr; HISTORY</div>
        </div>
        <div class="spacer"></div>
        <button class="${workflowsBtnClass}" data-ts-action="back-workflows" ${local.activeRun ? 'disabled' : ''}>[ ← WORKFLOWS ]</button>
        ${activeSessionBtn}
        <button class="${historyBtnClass}" data-ts-action="toggle-history" ${local.activeRun ? 'disabled' : ''}>[ HISTORY ]</button>
        <button class="retro-btn" data-ts-action="refresh-workflows" ${local.workflowsLoading || local.activeRun ? 'disabled' : ''}>[ REFRESH WORKFLOWS ]</button>
      </div>`;
  }

  function renderWorkflowsView() {
    const errorsHtml = local.workflowErrors.length > 0
      ? `<div class="callout error ts-errors">
          <div>
            <div class="mono"><b>WORKFLOW MANIFEST VALIDATION ERRORS (${local.workflowErrors.length})</b></div>
            <ul class="ts-error-list mono">${local.workflowErrors.map((err) => `<li>${esc(err)}</li>`).join('')}</ul>
          </div>
        </div>`
      : '';

    const loadErrHtml = local.workflowsLoadError
      ? `<div class="callout error">
          <span class="mono">${esc(local.workflowsLoadError)}</span>
        </div>`
      : '';

    let bodyHtml = '';
    if (local.workflowsLoading && !local.workflows.length) {
      bodyHtml = '<div class="retro-card"><div class="retro-card-body"><div class="empty-inline mono">Loading troubleshooting workflows...</div></div></div>';
    } else if (!local.workflows.length) {
      bodyHtml = `<div class="retro-card"><div class="retro-card-body"><div class="empty-state"><h2>NO WORKFLOWS</h2><p>No valid troubleshooting workflows were loaded from catalog/workflows.json.</p></div></div></div>`;
    } else {
      const sorted = getSortedWorkflows();
      bodyHtml = `<div class="card-grid ts-workflow-grid">${sorted.map((wf) => {
        const prereqs = Array.isArray(wf.prerequisites) ? wf.prerequisites : [];
        const stepCount = Array.isArray(wf.steps) ? wf.steps.length : 0;
        const featuredCls = wf.featured ? ' ts-featured' : '';
        return `
          <div class="retro-card repair-card ts-workflow-card${featuredCls}">
            <div class="retro-card-header">
              <h3>${esc(wf.name)}</h3>
              <div class="inline-actions">
                ${wf.featured ? '<span class="badge primary ts-featured-badge">[ FEATURED ]</span>' : ''}
                <span class="badge info">${esc(wf.category || 'General')}</span>
              </div>
            </div>
            <div class="retro-card-body">
              <div class="ts-symptom"><b>Symptom:</b> ${esc(wf.symptom)}</div>
              ${wf.description ? `<p class="repair-desc muted">${esc(wf.description)}</p>` : ''}
              ${prereqs.length > 0 ? `<div class="ts-prereqs mono"><span class="kv-label">Prerequisites:</span> ${prereqs.map((p) => esc(p)).join(' ')}</div>` : ''}
              <div class="ts-workflow-meta inline-actions">
                <span class="badge">${stepCount} ${stepCount === 1 ? 'STEP' : 'STEPS'}</span>
                <span class="badge success">READ-ONLY</span>
              </div>
              <div class="inline-actions">
                <button class="retro-btn primary compact" data-ts-start="${esc(wf.id)}" ${local.activeRun ? 'disabled' : ''}>[ START DIAGNOSIS ]</button>
              </div>
            </div>
          </div>`;
      }).join('')}</div>`;
    }

    const activeShortcutHtml = local.session
      ? `<div class="callout info ts-session-shortcut">
          <span class="mono">Active session available: <b>${esc(local.session.workflowName || local.session.workflowId)}</b> (${esc(local.session.resolutionStatus || 'Unresolved')})</span>
          <button class="retro-btn compact" data-ts-action="open-current-session">[ RETURN TO SESSION ]</button>
        </div>`
      : '';

    return `
      <div class="callout info ts-readonly-note">
        <span class="mono">Diagnosis is read-only. No system changes are applied automatically.</span>
      </div>
      ${activeShortcutHtml}
      ${errorsHtml}
      ${loadErrHtml}
      ${bodyHtml}`;
  }

  function renderResolutionBanner(session) {
    const status = session.resolutionStatus || 'Unresolved';
    const resCls = resolutionBadgeClass(status);
    const machine = getMachineDisplay(session.machine);
    return `
      <div class="retro-card ts-resolution-banner">
        <div class="retro-card-header">
          <div class="inline-actions ts-res-head">
            <h3>${esc(session.workflowName || session.workflowId)}</h3>
            <span class="badge ${resCls} ts-res-badge">${esc(status)}</span>
          </div>
          <div class="inline-actions">
            <button class="retro-btn compact" data-ts-action="rerun" ${local.activeRun || !session.workflowId ? 'disabled' : ''}>[ RE-RUN DIAGNOSIS ]</button>
            <button class="retro-btn compact" data-ts-export="${esc(session.sessionId)}" ${local.activeRun ? 'disabled' : ''}>[ EXPORT REPORT ]</button>
            <button class="retro-btn compact" data-ts-action="back-workflows" ${local.activeRun ? 'disabled' : ''}>[ &larr; BACK TO WORKFLOWS ]</button>
          </div>
        </div>
        <div class="retro-card-body">
          <div class="ts-symptom" style="margin-bottom:10px;"><b>Symptom:</b> ${esc(session.symptom || '-')}</div>
          <div class="kv-grid">
            <div><div class="kv-label">Hostname / PC</div><div class="kv-value mono">${esc(machine.hostname)}</div></div>
            <div><div class="kv-label">Operating System</div><div class="kv-value mono">${esc(machine.osText)}</div></div>
            <div><div class="kv-label">User</div><div class="kv-value mono">${esc(machine.user)}</div></div>
            <div><div class="kv-label">Started</div><div class="kv-value mono">${esc(formatDate(session.startedAt))}</div></div>
            <div><div class="kv-label">Updated / Completed</div><div class="kv-value mono">${esc(formatDate(session.updatedAt || session.completedAt))}</div></div>
            <div><div class="kv-label">Session ID</div><div class="kv-value mono">${esc(session.sessionId || '-')}</div></div>
          </div>
        </div>
      </div>`;
  }

  function renderStepper(session) {
    const steps = Array.isArray(session.steps) ? session.steps : [];
    const initialSteps = Array.isArray(session.initialSteps) ? session.initialSteps : [];
    const initialById = new Map(initialSteps.map((s) => [s.id, s]));

    if (!steps.length) {
      return `
        <div class="retro-card">
          <div class="retro-card-header"><h3>DIAGNOSTIC STEPS (0)</h3></div>
          <div class="retro-card-body"><div class="empty-inline mono">No diagnostic steps recorded for this session.</div></div>
        </div>`;
    }

    const rowsHtml = steps.map((step, idx) => {
      const num = String(idx + 1).padStart(2, '0');
      const outcome = step.outcome || 'Unknown';
      const ocCls = outcomeBadgeClass(outcome);
      const ledCls = outcomeLedClass(outcome);
      const init = initialById.get(step.id);
      const changedOutcome = Boolean(init && init.outcome && init.outcome !== outcome);
      const evidence = Array.isArray(step.evidence) ? step.evidence : [];
      const hasDetails = evidence.length > 0 || Boolean(step.skippedReason);
      const isOpen = local.openStepDetails.has(step.id);

      const transitionHtml = changedOutcome
        ? `<span class="badge info ts-step-transition">${esc(init.outcome)} &rarr; ${esc(outcome)}</span>`
        : '';

      const detailsHtml = hasDetails
        ? `<details class="ts-step-details" data-ts-step-id="${esc(step.id)}" ${isOpen ? 'open' : ''}>
            <summary class="mono">${step.skippedReason ? 'View skip reason &amp; evidence' : `View evidence (${evidence.length})`}</summary>
            <div class="pre-box ts-step-evidence">
              ${step.skippedReason ? `<div class="ts-skip-reason"><b>Skipped:</b> ${esc(step.skippedReason)}</div>` : ''}
              ${evidence.length > 0 ? `<ul class="ts-evidence-list">${evidence.map((e) => `<li>${linkify(e)}</li>`).join('')}</ul>` : ''}
            </div>
          </details>`
        : '';

      return `
        <div class="ts-step ts-step-${esc(String(outcome).toLowerCase())}">
          <div class="ts-step-head">
            <span class="ts-step-num mono">${num}</span>
            <span class="led ${ledCls}"></span>
            <span class="ts-step-name"><b>${esc(step.name || step.id)}</b></span>
            <span class="badge ${ocCls}">${esc(outcome)}</span>
            ${transitionHtml}
            <div class="spacer"></div>
            <span class="mono muted ts-step-duration">${esc(formatDuration(step.durationMs))}</span>
          </div>
          ${step.why ? `<div class="ts-step-why"><span class="kv-label">WHY:</span> ${esc(step.why)}</div>` : ''}
          ${step.summary ? `<div class="ts-step-summary mono">${linkify(step.summary)}</div>` : ''}
          ${detailsHtml}
        </div>`;
    }).join('');

    return `
      <div class="retro-card">
        <div class="retro-card-header">
          <h3>DIAGNOSTIC STEPS (${steps.length})</h3>
          <span class="badge success">READ-ONLY</span>
        </div>
        <div class="retro-card-body ts-stepper">${rowsHtml}</div>
      </div>`;
  }

  function renderCauses(session) {
    const causes = Array.isArray(session.causes) ? session.causes : [];
    const bodyHtml = !causes.length
      ? '<div class="empty-inline mono" style="color: var(--success);">No fault causes matched the deterministic diagnostic rules.</div>'
      : `<div class="card-grid ts-causes-grid">${causes.map((c) => {
        const sevCls = severityBadgeClass(c.severity);
        const confCls = confidenceBadgeClass(c.confidence);
        const ev = Array.isArray(c.evidence) ? c.evidence : [];
        return `
          <div class="retro-card ts-cause-card">
            <div class="retro-card-header">
              <div class="inline-actions">
                <span class="badge ${sevCls}">${esc(String(c.severity || 'info').toUpperCase())}</span>
                <span class="badge ${confCls}">CONF: ${esc(String(c.confidence || 'Unknown').toUpperCase())}</span>
              </div>
            </div>
            <div class="retro-card-body">
              <div class="ts-cause-title"><b>${esc(c.likelyCause || 'Unspecified cause')}</b></div>
              ${ev.length > 0 ? `<ul class="ts-evidence-list mono">${ev.map((item) => `<li>${linkify(item)}</li>`).join('')}</ul>` : ''}
              ${c.recommendedNextStep ? `<div class="ts-next-step"><span class="kv-label">Recommended Next Step:</span> ${esc(c.recommendedNextStep)}</div>` : ''}
            </div>
          </div>`;
      }).join('')}</div>`;

    return `
      <div class="retro-card">
        <div class="retro-card-header">
          <h3>LIKELY CAUSES &amp; EVIDENCE (${causes.length})</h3>
        </div>
        <div class="retro-card-body">${bodyHtml}</div>
      </div>`;
  }

  function renderProposedActions(session) {
    const actions = Array.isArray(session.proposedActions) ? session.proposedActions : [];
    const integrityBlocked = isIntegrityBlocked();
    const adminOk = isAdmin();
    const undoIds = getUndoIds();
    const stepNames = getStepNameMap(session);
    const hasCopy = Boolean(local.ctx && typeof local.ctx.copyCmdToClipboard === 'function');

    const integrityCallout = integrityBlocked
      ? '<div class="callout error"><span class="mono">INTEGRITY CHECK FAILED &mdash; [ APPLY &amp; VERIFY ] and [ UNDO ] are disabled. Read-only Preview remains available.</span></div>'
      : '';

    let bodyHtml = '';
    if (!actions.length) {
      bodyHtml = '<div class="empty-inline mono">No automated repairs proposed for the current findings.</div>';
    } else {
      bodyHtml = `<div class="card-grid ts-repairs-grid">${actions.map((a) => {
        const aid = a.actionId;
        const risk = String(a.risk || 'caution').toLowerCase();
        const riskCls = riskBadgeClass(risk);
        const needsAdmin = Boolean(a.needsAdmin);
        const adminLocked = needsAdmin && !adminOk;
        const externalModal = isExternalModalAction(aid);
        const supportsUndo = Boolean(a.supportsUndo);
        const canUndo = supportsUndo && undoIds.includes(aid) && !externalModal;
        const busyThis = local.actionBusyId === aid;
        const applyDisabled = integrityBlocked || adminLocked || local.activeRun || Boolean(local.actionBusyId);
        const undoDisabled = integrityBlocked || adminLocked || local.activeRun || Boolean(local.actionBusyId);
        const previewState = local.previewCache[aid] || null;
        const errMsg = local.actionErrors[aid] || '';
        const undoRes = local.undoResults[aid] || null;
        const evidence = Array.isArray(a.evidence) ? a.evidence : [];
        const verifyIds = Array.isArray(a.verifyStepIds) ? a.verifyStepIds : [];
        const verifyLabels = verifyIds.map((id) => stepNames.get(id) || id);
        const paramsText = formatParamsInline(a.params);

        let previewHtml = '';
        if (previewState) {
          if (previewState.loading) {
            previewHtml = '<div class="pre-box ts-preview-box mono muted">Running read-only preview...</div>';
          } else if (previewState.error) {
            previewHtml = `<div class="pre-box ts-preview-box mono" style="color: var(--error);">Preview error: ${esc(previewState.error)}</div>`;
          } else if (previewState.result) {
            const pLines = buildResultLines(previewState.result);
            const pStatus = String(previewState.result.status || 'done').toUpperCase();
            const pCls = outcomeBadgeClass(previewState.result.status);
            previewHtml = `<div class="ts-preview-wrap">
              <div class="inline-actions" style="margin-top:4px;">
                <span class="badge ${pCls}">PREVIEW: ${esc(pStatus)}</span>
              </div>
              <div class="pre-box ts-preview-box">${pLines.length ? linkify(pLines.join('\n')) : '<span class="muted">No preview output returned.</span>'}</div>
            </div>`;
          }
        }

        const undoHtml = undoRes
          ? `<div class="pre-box ts-preview-box">
              <b>UNDO (${esc(String(undoRes.status || 'done').toUpperCase())}):</b> ${linkify(undoRes.summary || '')}
            </div>`
          : '';

        const errHtml = errMsg
          ? `<div class="callout error ts-inline-error"><span class="mono">${esc(errMsg)}</span></div>`
          : '';

        return `
          <div class="retro-card repair-card ts-repair-card">
            <div class="retro-card-header">
              <h3>${esc(a.name || aid)}</h3>
              <div class="inline-actions">
                <span class="badge ${riskCls}">${esc(risk.toUpperCase())}</span>
                ${needsAdmin ? `<span class="badge ${adminLocked ? 'warning' : 'success'}">ADMIN</span>` : ''}
                ${supportsUndo ? '<span class="badge info">UNDOABLE</span>' : ''}
              </div>
            </div>
            <div class="retro-card-body">
              ${a.rationale ? `<p class="repair-desc">${esc(a.rationale)}</p>` : (a.description ? `<p class="repair-desc">${esc(a.description)}</p>` : '')}
              ${a.commandPreview ? `<div class="repair-cmd mono">${esc(a.commandPreview)}</div>` : ''}
              ${paramsText ? `<div class="mono muted ts-params-line">Params: ${esc(paramsText)}</div>` : ''}
              ${evidence.length > 0 ? `<details class="ts-repair-evidence">
                <summary class="mono muted">Supporting evidence (${evidence.length})</summary>
                <ul class="ts-evidence-list mono">${evidence.map((item) => `<li>${linkify(item)}</li>`).join('')}</ul>
              </details>` : ''}
              ${verifyLabels.length > 0 ? `<div class="mono muted ts-verify-steps"><span class="kv-label">Verifies:</span> ${verifyLabels.map((lbl) => esc(lbl)).join(', ')}</div>` : ''}
              ${externalModal ? '<div class="callout info ts-inline-note"><span class="mono">Requires interactive credentials or Domain Problem Solver dialog. Open Repair to run safely.</span></div>' : ''}
              ${!externalModal && adminLocked ? '<div class="callout warning ts-inline-note"><span class="mono">Administrator privileges required &mdash; elevate to apply this repair.</span></div>' : ''}
              <div class="inline-actions">
                ${a.supportsPreview ? `<button class="retro-btn compact" data-ts-preview="${esc(aid)}" ${busyThis ? 'disabled' : ''}>[ PREVIEW ]</button>` : ''}
                ${externalModal
                  ? `<button class="retro-btn primary compact" data-ts-open-repair="${esc(aid)}">[ OPEN IN REPAIR ]</button>`
                  : `<button class="retro-btn primary compact" data-ts-apply="${esc(aid)}" ${applyDisabled ? 'disabled' : ''}>${busyThis ? '[ WORKING... ]' : '[ APPLY & VERIFY ]'}</button>`}
                ${canUndo ? `<button class="retro-btn compact" data-ts-undo="${esc(aid)}" ${undoDisabled ? 'disabled' : ''}>[ UNDO ]</button>` : ''}
                ${hasCopy && a.commandPreview ? `<button class="retro-btn compact" data-ts-copy="${esc(aid)}">[ COPY CMD ]</button>` : ''}
              </div>
              ${errHtml}
              ${previewHtml}
              ${undoHtml}
            </div>
          </div>`;
      }).join('')}</div>`;
    }

    return `
      <div class="retro-card">
        <div class="retro-card-header">
          <h3>RECOMMENDED REPAIRS (${actions.length})</h3>
          <span class="badge warning">EXPLICIT APPROVAL REQUIRED</span>
        </div>
        <div class="retro-card-body">
          ${integrityCallout}
          ${bodyHtml}
        </div>
      </div>`;
  }

  function renderLogSection(session) {
    const taken = Array.isArray(session.actionsTaken) ? session.actionsTaken : [];
    const verifications = Array.isArray(session.verifications) ? session.verifications : [];
    const stepNames = getStepNameMap(session);

    const takenHtml = taken.length
      ? `<div class="table-wrap">
          <table class="retro-table">
            <thead>
              <tr><th>Timestamp</th><th>Action</th><th>Status</th><th>Changed</th><th>Summary</th></tr>
            </thead>
            <tbody>
              ${taken.map((t) => {
                const stCls = outcomeBadgeClass(t.status);
                return `<tr>
                  <td class="cell-mono">${esc(formatDate(t.timestamp))}</td>
                  <td class="cell-mono"><b>${esc(t.actionId || '-')}</b></td>
                  <td><span class="badge ${stCls}">${esc(String(t.status || 'unknown').toUpperCase())}</span></td>
                  <td class="cell-mono">${esc(t.changedCount ?? 0)}</td>
                  <td class="cell-wrap">${linkify(t.summary || '')}</td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`
      : '<div class="empty-inline mono">No remediation actions have been applied in this session.</div>';

    const verifyHtml = verifications.length
      ? `<div class="table-wrap" style="margin-top:12px;">
          <table class="retro-table">
            <thead>
              <tr><th>Timestamp</th><th>After Action</th><th>Before &rarr; After</th><th>Resolution</th></tr>
            </thead>
            <tbody>
              ${verifications.map((v) => {
                const stepIds = Array.isArray(v.stepIds) ? v.stepIds : [];
                const beforeMap = (v.before && typeof v.before === 'object') ? v.before : {};
                const afterMap = (v.after && typeof v.after === 'object') ? v.after : {};
                const diffParts = stepIds.map((sid) => {
                  const b = beforeMap[sid] ? beforeMap[sid].outcome : '-';
                  const a = afterMap[sid] ? afterMap[sid].outcome : '-';
                  return `${stepNames.get(sid) || sid}: ${b} -> ${a}`;
                });
                const resCls = resolutionBadgeClass(v.resolutionStatus);
                return `<tr>
                  <td class="cell-mono">${esc(formatDate(v.timestamp))}</td>
                  <td class="cell-mono"><b>${esc(v.actionId || '-')}</b></td>
                  <td class="cell-mono cell-wrap">${esc(diffParts.join(' | ') || '-')}</td>
                  <td><span class="badge ${resCls}">${esc(v.resolutionStatus || '-')}</span></td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`
      : '<div class="empty-inline mono" style="margin-top:8px;">No post-action verification runs recorded yet.</div>';

    return `
      <div class="retro-card">
        <div class="retro-card-header">
          <h3>ACTIONS TAKEN &amp; VERIFICATION LOG (${taken.length} / ${verifications.length})</h3>
        </div>
        <div class="retro-card-body">
          <div class="kv-label" style="margin-bottom:6px;">Actions Taken</div>
          ${takenHtml}
          <div class="kv-label" style="margin-top:14px;margin-bottom:6px;">Verification Runs</div>
          ${verifyHtml}
        </div>
      </div>`;
  }

  function renderSessionView() {
    if (!local.session) {
      return '<div class="retro-card"><div class="retro-card-body"><div class="empty-state"><h2>NO SESSION</h2><p>Select a workflow or open a session from Maintenance History.</p><button class="retro-btn primary" data-ts-action="back-workflows">[ BACK TO WORKFLOWS ]</button></div></div></div>';
    }
    return `
      <div class="ts-session">
        ${renderResolutionBanner(local.session)}
        ${renderStepper(local.session)}
        ${renderCauses(local.session)}
        ${renderProposedActions(local.session)}
        ${renderLogSection(local.session)}
        <div class="ts-session-footer inline-actions">
          <button class="retro-btn primary" data-ts-action="back-workflows" ${local.activeRun ? 'disabled' : ''}>[ &larr; BACK TO WORKFLOWS ]</button>
          <button class="retro-btn" data-ts-action="rerun" ${local.activeRun || !local.session.workflowId ? 'disabled' : ''}>[ RE-RUN DIAGNOSIS ]</button>
          <button class="retro-btn" data-ts-export="${esc(local.session.sessionId)}" ${local.activeRun ? 'disabled' : ''}>[ EXPORT REPORT ]</button>
        </div>
      </div>`;
  }

  function renderHistoryView() {
    const errHtml = local.historyLoadError
      ? `<div class="callout error"><span class="mono">${esc(local.historyLoadError)}</span></div>`
      : '';

    let tableHtml = '';
    if (local.historyLoading && !local.history.length) {
      tableHtml = '<div class="empty-inline mono">Loading maintenance history...</div>';
    } else if (!local.history.length) {
      tableHtml = '<div class="empty-state"><h2>NO HISTORY YET</h2><p>Run a guided troubleshooting workflow to record diagnostic sessions and maintenance actions for this machine.</p></div>';
    } else {
      tableHtml = `<div class="table-wrap">
        <table class="retro-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>PC</th>
              <th>Workflow</th>
              <th>Symptom</th>
              <th>Resolution</th>
              <th>Actions</th>
              <th>Open / Export</th>
            </tr>
          </thead>
          <tbody>
            ${local.history.map((s) => {
              const machine = getMachineDisplay(s.machine);
              const takenCount = Array.isArray(s.actionsTaken) ? s.actionsTaken.length : 0;
              const status = s.resolutionStatus || 'Unresolved';
              const resCls = resolutionBadgeClass(status);
              return `<tr>
                <td class="cell-mono">${esc(formatDate(s.updatedAt || s.completedAt || s.startedAt))}</td>
                <td class="cell-mono">${esc(machine.hostname)}</td>
                <td><b>${esc(s.workflowName || s.workflowId || '-')}</b></td>
                <td class="cell-wrap">${esc(s.symptom || '-')}</td>
                <td><span class="badge ${resCls}">${esc(status)}</span></td>
                <td class="cell-mono">${takenCount}</td>
                <td>
                  <div class="inline-actions">
                    <button class="retro-btn compact primary" data-ts-open-history="${esc(s.sessionId)}">[ OPEN ]</button>
                    <button class="retro-btn compact" data-ts-export="${esc(s.sessionId)}">[ EXPORT ]</button>
                  </div>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`;
    }

    return `
      <div class="retro-card ts-history">
        <div class="retro-card-header">
          <h3>MAINTENANCE HISTORY (${local.history.length})</h3>
          <div class="inline-actions">
            <button class="retro-btn compact" data-ts-action="refresh-history" ${local.historyLoading ? 'disabled' : ''}>[ REFRESH ]</button>
            <button class="retro-btn compact" data-ts-action="back-workflows" ${local.activeRun ? 'disabled' : ''}>[ &larr; BACK TO WORKFLOWS ]</button>
          </div>
        </div>
        <div class="retro-card-body">
          ${errHtml}
          ${tableHtml}
        </div>
      </div>`;
  }

  function render() {
    if (!local.root) return;
    let mainHtml = '';
    if (local.view === 'session') mainHtml = renderSessionView();
    else if (local.view === 'history') mainHtml = renderHistoryView();
    else mainHtml = renderWorkflowsView();

    local.root.innerHTML = `${renderHeader()}${renderProgressCard()}${mainHtml}`;
  }

  async function loadWorkflows() {
    const api = getApi();
    if (!api || !api.troubleshoot || typeof api.troubleshoot.listWorkflows !== 'function') {
      local.workflows = [];
      local.workflowErrors = [];
      local.workflowsLoadError = 'Troubleshooting IPC bridge is unavailable.';
      local.workflowsLoaded = true;
      render();
      return;
    }

    local.workflowsLoading = true;
    local.workflowsLoadError = '';
    render();
    try {
      const res = await api.troubleshoot.listWorkflows();
      local.workflows = (res && Array.isArray(res.workflows)) ? res.workflows : [];
      local.workflowErrors = (res && Array.isArray(res.errors)) ? res.errors.map(String) : [];
      local.workflowsLoaded = true;
    } catch (e) {
      local.workflows = [];
      local.workflowErrors = [];
      local.workflowsLoadError = `Failed to load workflows: ${e.message || String(e)}`;
    } finally {
      local.workflowsLoading = false;
      render();
    }
  }

  async function loadHistory() {
    const api = getApi();
    if (!api || !api.troubleshoot || typeof api.troubleshoot.listHistory !== 'function') {
      local.history = [];
      local.historyLoadError = 'Troubleshooting history IPC bridge is unavailable.';
      render();
      return;
    }

    local.historyLoading = true;
    local.historyLoadError = '';
    render();
    try {
      const list = await api.troubleshoot.listHistory(25);
      local.history = Array.isArray(list) ? list : [];
    } catch (e) {
      local.history = [];
      local.historyLoadError = `Failed to load maintenance history: ${e.message || String(e)}`;
    } finally {
      local.historyLoading = false;
      render();
    }
  }

  function clearSessionCaches() {
    local.previewCache = {};
    local.actionErrors = {};
    local.undoResults = {};
    local.openStepDetails = new Set();
  }

  async function startWorkflow(workflowId) {
    if (local.activeRun || !workflowId) return;
    const api = getApi();
    if (!api || !api.troubleshoot || typeof api.troubleshoot.runWorkflow !== 'function') {
      toast('Troubleshooting runner IPC bridge is unavailable.', 'error');
      return;
    }

    const wf = local.workflows.find((w) => w && w.id === workflowId);
    const wfName = wf ? wf.name : workflowId;
    local.activeRun = true;
    local.activeRunLabel = `DIAGNOSING: ${wfName}`;
    local.progress = { percent: 0, text: `Starting ${wfName}...` };
    render();
    setBusy(1, `DIAGNOSING: ${wfName}`);

    try {
      const session = await api.troubleshoot.runWorkflow(workflowId, {});
      if (!session || !session.sessionId) {
        throw new Error('Workflow did not return a valid session object.');
      }
      local.session = session;
      clearSessionCaches();
      local.view = 'session';
      scrollContentTop();
      toast(`${wfName}: ${session.resolutionStatus || 'Diagnosis complete'}`, resolutionBadgeClass(session.resolutionStatus) === 'success' ? 'success' : 'warning');
    } catch (e) {
      toast(`Diagnosis failed: ${e.message || String(e)}`, 'error', 4500);
    } finally {
      local.activeRun = false;
      local.activeRunLabel = '';
      setBusy(-1);
      render();
    }
  }

  async function previewAction(actionId) {
    const action = getActionByIdFromSession(actionId);
    if (!action) return;
    const api = getApi();
    if (!api || !api.actions || typeof api.actions.run !== 'function') {
      toast('Actions IPC bridge is unavailable.', 'error');
      return;
    }

    local.previewCache[actionId] = { loading: true, result: null, error: '' };
    local.actionErrors[actionId] = '';
    render();

    const params = (action.params && typeof action.params === 'object' && !Array.isArray(action.params))
      ? { ...action.params }
      : {};

    setBusy(1, `PREVIEW: ${actionId}`);
    try {
      const res = await api.actions.run(actionId, 'Preview', params);
      local.previewCache[actionId] = { loading: false, result: res, error: '' };
    } catch (e) {
      local.previewCache[actionId] = { loading: false, result: null, error: e.message || String(e) };
      toast(`Preview failed: ${e.message || String(e)}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function requestApprovalModal(action, modeLabel, isUndo) {
    if (!local.ctx || typeof local.ctx.openFormModal !== 'function') {
      return false;
    }
    const risk = String(action.risk || 'caution').toLowerCase();
    const riskCls = riskBadgeClass(risk);
    const paramsText = formatParamsInline(action.params);
    const stepNames = getStepNameMap(local.session);
    const verifyLabels = (Array.isArray(action.verifyStepIds) ? action.verifyStepIds : [])
      .map((id) => stepNames.get(id) || id);

    const calloutCls = isUndo || risk === 'destructive' ? 'error' : (risk === 'caution' ? 'warning' : 'info');
    const noticeText = isUndo
      ? 'This will revert the last applied change using the saved undo snapshot.'
      : 'Explicit approval is required before making any system change. After applying, diagnostic verification step(s) will re-run automatically.';

    const html = `
      <div class="callout ${calloutCls}" style="margin-top:0;">
        <span class="mono">${esc(noticeText)}</span>
      </div>
      <div class="kv-grid" style="margin-bottom:10px;">
        <div><div class="kv-label">Action</div><div class="kv-value mono"><b>${esc(action.name || action.actionId)}</b> (${esc(action.actionId)})</div></div>
        <div><div class="kv-label">Risk</div><div><span class="badge ${riskCls}">${esc(risk.toUpperCase())}</span></div></div>
        <div><div class="kv-label">Admin Required</div><div><span class="badge ${action.needsAdmin ? 'warning' : 'success'}">${action.needsAdmin ? 'YES (ADMIN)' : 'NO (STANDARD USER)'}</span></div></div>
        ${!isUndo && verifyLabels.length > 0 ? `<div><div class="kv-label">Verify Steps</div><div class="kv-value mono">${esc(verifyLabels.join(', '))}</div></div>` : ''}
      </div>
      ${!isUndo && action.rationale ? `<div style="margin-bottom:8px;"><div class="kv-label">Rationale</div><div>${esc(action.rationale)}</div></div>` : ''}
      ${!isUndo && paramsText ? `<div style="margin-bottom:8px;"><div class="kv-label">Parameters</div><div class="cmd-box mono" style="margin:4px 0;">${esc(paramsText)}</div></div>` : ''}
      <div class="kv-label">Command Preview</div>
      <div class="cmd-box mono" style="margin:4px 0 0 0;">${esc(isUndo ? `${action.actionId} -Mode Undo` : (action.commandPreview || action.actionId))}</div>`;

    const confirmed = await local.ctx.openFormModal({
      title: `${isUndo ? 'CONFIRM UNDO' : 'APPROVE REPAIR'} — ${action.name || action.actionId}`,
      html,
      okLabel: modeLabel,
      cancelLabel: 'CANCEL',
      onConfirm: () => true,
    });
    return Boolean(confirmed);
  }

  async function applyAndVerifyAction(actionId) {
    if (local.activeRun || local.actionBusyId || !local.session) return;
    if (isIntegrityBlocked()) {
      toast('Integrity check failed — apply actions are disabled.', 'error');
      return;
    }
    if (isExternalModalAction(actionId)) {
      if (local.ctx && typeof local.ctx.switchScreen === 'function') {
        local.ctx.switchScreen('repair');
      }
      return;
    }
    const action = getActionByIdFromSession(actionId);
    if (!action) return;
    if (action.needsAdmin && !isAdmin()) {
      toast('Administrator privileges are required for this action.', 'warning');
      return;
    }
    const api = getApi();
    if (!api || !api.actions || !api.troubleshoot) {
      toast('Required IPC bridge is unavailable.', 'error');
      return;
    }

    const approved = await requestApprovalModal(action, 'APPLY & VERIFY', false);
    if (!approved) return;

    const params = (action.params && typeof action.params === 'object' && !Array.isArray(action.params))
      ? { ...action.params }
      : {};

    local.actionBusyId = actionId;
    local.activeRun = true;
    local.activeRunLabel = `APPLYING & VERIFYING: ${action.name || actionId}`;
    local.progress = { percent: 5, text: `Applying ${action.name || actionId}...` };
    local.actionErrors[actionId] = '';
    render();
    setBusy(1, `APPLYING: ${actionId}`);

    try {
      const applyRes = await api.actions.run(actionId, 'Apply', params);
      if (applyRes && applyRes.data && applyRes.data.restartRequired && local.ctx && typeof local.ctx.$ === 'function') {
        const rb = local.ctx.$('restart-banner');
        if (rb) rb.classList.remove('hidden');
      }

      local.progress = { percent: 35, text: `Verifying remediation after ${action.name || actionId}...` };
      patchProgressInPlace();

      const updatedSession = await api.troubleshoot.verifyRemediation(local.session.sessionId, actionId, applyRes);
      if (updatedSession && updatedSession.sessionId) {
        local.session = updatedSession;
      }
      local.previewCache = {};
      local.undoResults = {};
      if (local.ctx && typeof local.ctx.refreshUndoIds === 'function') {
        await local.ctx.refreshUndoIds();
      }
      const resStatus = local.session.resolutionStatus || 'Updated';
      const tone = resolutionBadgeClass(resStatus) === 'success' ? 'success' : 'warning';
      toast(`${action.name || actionId}: ${resStatus}`, tone, 4000);
    } catch (e) {
      const msg = e.message || String(e);
      local.actionErrors[actionId] = `Apply / Verify failed: ${msg}`;
      toast(`Failed: ${msg}`, 'error', 4500);
    } finally {
      local.actionBusyId = null;
      local.activeRun = false;
      local.activeRunLabel = '';
      setBusy(-1);
      render();
    }
  }

  async function undoAction(actionId) {
    if (local.activeRun || local.actionBusyId) return;
    if (isIntegrityBlocked()) {
      toast('Integrity check failed — undo actions are disabled.', 'error');
      return;
    }
    const action = getActionByIdFromSession(actionId);
    if (!action || !action.supportsUndo || !getUndoIds().includes(actionId)) return;
    if (action.needsAdmin && !isAdmin()) {
      toast('Administrator privileges are required to undo this action.', 'warning');
      return;
    }
    const api = getApi();
    if (!api || !api.actions || typeof api.actions.run !== 'function') {
      toast('Actions IPC bridge is unavailable.', 'error');
      return;
    }

    const approved = await requestApprovalModal(action, 'UNDO', true);
    if (!approved) return;

    local.actionBusyId = actionId;
    local.actionErrors[actionId] = '';
    render();
    setBusy(1, `UNDOING: ${actionId}`);
    try {
      const res = await api.actions.run(actionId, 'Undo', {});
      local.undoResults[actionId] = {
        status: (res && res.status) || 'done',
        summary: (res && res.summary) || 'Undo completed.',
      };
      if (local.ctx && typeof local.ctx.refreshUndoIds === 'function') {
        await local.ctx.refreshUndoIds();
      }
      toast(`Undo ${action.name || actionId}: ${(res && res.summary) || 'Done'}`, (res && res.status === 'ok') ? 'success' : 'warning');
    } catch (e) {
      const msg = e.message || String(e);
      local.actionErrors[actionId] = `Undo failed: ${msg}`;
      toast(`Undo failed: ${msg}`, 'error', 4500);
    } finally {
      local.actionBusyId = null;
      setBusy(-1);
      render();
    }
  }

  async function exportSession(sessionId) {
    if (!sessionId) return;
    const api = getApi();
    if (!api || !api.troubleshoot || typeof api.troubleshoot.exportSession !== 'function') {
      toast('Export IPC bridge is unavailable.', 'error');
      return;
    }

    setBusy(1, 'EXPORTING REPORT');
    let res;
    try {
      res = await api.troubleshoot.exportSession(sessionId);
    } catch (e) {
      toast(`Export failed: ${e.message || String(e)}`, 'error', 4500);
      return;
    } finally {
      setBusy(-1);
    }

    if (!res || res.ok === false) {
      toast('Export did not succeed.', 'error');
      return;
    }

    toast('Troubleshooting report exported.', 'success');

    if (local.ctx && typeof local.ctx.openFormModal === 'function') {
      const html = `
        <div class="callout info" style="margin-top:0;">
          <span class="mono">Report exported successfully.</span>
        </div>
        <div class="kv-label">HTML Report</div>
        <div class="cmd-box mono" style="margin:4px 0 10px 0;">${esc(res.htmlPath || '-')}</div>
        <div class="kv-label">JSON Session Data</div>
        <div class="cmd-box mono" style="margin:4px 0 12px 0;">${esc(res.jsonPath || '-')}</div>
        <div class="inline-actions">
          <button type="button" class="retro-btn primary compact" id="ts-exp-open-html" ${res.htmlPath ? '' : 'disabled'}>[ OPEN HTML ]</button>
          <button type="button" class="retro-btn compact" id="ts-exp-open-json" ${res.jsonPath ? '' : 'disabled'}>[ OPEN JSON ]</button>
        </div>`;

      await local.ctx.openFormModal({
        title: 'EXPORTED TROUBLESHOOT REPORT',
        html,
        okLabel: 'CLOSE',
        hideCancel: true,
        onRender: (modalBody) => {
          const openHtml = modalBody.querySelector('#ts-exp-open-html');
          const openJson = modalBody.querySelector('#ts-exp-open-json');
          if (openHtml && res.htmlPath && api.system && typeof api.system.openPath === 'function') {
            openHtml.onclick = () => { api.system.openPath(res.htmlPath); };
          }
          if (openJson && res.jsonPath && api.system && typeof api.system.openPath === 'function') {
            openJson.onclick = () => { api.system.openPath(res.jsonPath); };
          }
        },
      });
    }
  }

  function openHistorySession(sessionId) {
    const found = local.history.find((s) => s && s.sessionId === sessionId);
    if (!found) {
      toast('Selected session was not found in history.', 'warning');
      return;
    }
    local.session = found;
    clearSessionCaches();
    local.view = 'session';
    scrollContentTop();
    render();
  }

  function bindEvents() {
    if (!local.root) return;

    local.root.addEventListener('click', (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
      if (!btn || btn.disabled || !local.root.contains(btn)) return;

      if (btn.dataset.tsAction) {
        const act = btn.dataset.tsAction;
        if (act === 'refresh-workflows') {
          if (!local.activeRun) {
            local.view = 'workflows';
            scrollContentTop();
            loadWorkflows();
          }
        } else if (act === 'toggle-history') {
          if (local.view === 'history') {
            local.view = 'workflows';
            scrollContentTop();
            render();
          } else {
            local.view = 'history';
            scrollContentTop();
            loadHistory();
          }
        } else if (act === 'refresh-history') {
          loadHistory();
        } else if (act === 'back-workflows') {
          local.view = 'workflows';
          scrollContentTop();
          render();
        } else if (act === 'open-current-session') {
          if (local.session) {
            local.view = 'session';
            scrollContentTop();
            render();
          }
        } else if (act === 'rerun') {
          if (local.session && local.session.workflowId) {
            startWorkflow(local.session.workflowId);
          }
        }
        return;
      }

      if (btn.dataset.tsStart) {
        startWorkflow(btn.dataset.tsStart);
        return;
      }
      if (btn.dataset.tsPreview) {
        previewAction(btn.dataset.tsPreview);
        return;
      }
      if (btn.dataset.tsApply) {
        applyAndVerifyAction(btn.dataset.tsApply);
        return;
      }
      if (btn.dataset.tsUndo) {
        undoAction(btn.dataset.tsUndo);
        return;
      }
      if (btn.dataset.tsOpenRepair) {
        if (local.ctx && typeof local.ctx.switchScreen === 'function') {
          local.ctx.switchScreen('repair');
        }
        return;
      }
      if (btn.dataset.tsCopy) {
        const action = getActionByIdFromSession(btn.dataset.tsCopy);
        if (action && action.commandPreview && local.ctx && typeof local.ctx.copyCmdToClipboard === 'function') {
          local.ctx.copyCmdToClipboard(action.commandPreview, action.name || action.actionId);
        }
        return;
      }
      if (btn.dataset.tsExport) {
        exportSession(btn.dataset.tsExport);
        return;
      }
      if (btn.dataset.tsOpenHistory) {
        openHistorySession(btn.dataset.tsOpenHistory);
      }
    });

    local.root.addEventListener('toggle', (ev) => {
      const el = ev.target;
      if (!el || !el.dataset || !el.dataset.tsStepId) return;
      if (el.open) local.openStepDetails.add(el.dataset.tsStepId);
      else local.openStepDetails.delete(el.dataset.tsStepId);
    }, true);

    if (!local.keydownBound && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      local.keydownBound = true;
      document.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Escape') return;
        if (getState().activeScreen !== 'troubleshoot') return;
        if (local.activeRun || local.view === 'workflows') return;
        if (document.querySelector('.modal-backdrop:not(.hidden)')) return;
        ev.preventDefault();
        local.view = 'workflows';
        scrollContentTop();
        render();
      });
    }
  }

  function mount(ctx) {
    local.ctx = ctx || local.ctx;
    const container = document.getElementById('screen-troubleshoot');
    if (!container) return;
    if (local.mounted && local.root === container) {
      render();
      return;
    }
    local.root = container;
    local.mounted = true;
    bindEvents();
    render();
    loadWorkflows();
  }

  function onShow(ctx, opts) {
    local.ctx = ctx || local.ctx;
    if (!local.mounted) {
      mount(local.ctx);
      return;
    }
    if (opts && opts.alreadyActive && !local.activeRun && local.view !== 'workflows') {
      local.view = 'workflows';
      scrollContentTop();
      render();
      return;
    }
    if (!local.workflowsLoaded && !local.workflowsLoading) {
      loadWorkflows();
      return;
    }
    if (local.view === 'history') {
      loadHistory();
      return;
    }
    render();
  }

  function onProgress(data) {
    if (!data || data.source !== 'troubleshoot') return;
    const pct = Math.max(0, Math.min(100, Math.round(Number(data.percent) || 0)));
    local.progress = {
      percent: pct,
      text: String(data.text || ''),
    };
    patchProgressInPlace();
  }

  window.ITToolkitScreens = window.ITToolkitScreens || {};
  window.ITToolkitScreens.troubleshoot = {
    mount,
    onShow,
    onProgress,
  };
})();
