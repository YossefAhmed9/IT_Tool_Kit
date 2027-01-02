(() => {
  'use strict';

  const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
  const SAFE_COMPUTER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,14}$/;
  const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
  const POWER_PLANS = ['Balanced', 'HighPerformance', 'PowerSaver', 'LabNoSleep'];

  const DEFAULT_AUTOPILOT_NOTES = 'Local/offline provisioning is fully independent of Windows Autopilot. Devices may optionally enroll in Autopilot/Intune separately for cloud MDM management.';
  const DEFAULT_OSDCLOUD_NOTES = 'Runs on an existing Windows installation independently of OSDCloud. OSDCloud may be used beforehand for bare-metal WinPE OS imaging.';

  const local = {
    ctx: null,
    root: null,
    mounted: false,
    loading: false,
    running: false,
    loadError: '',
    profiles: [],
    selectedProfileId: '',
    config: {
      computerName: '',
      timeZone: 'UTC',
      powerPlan: 'Balanced',
      applyLabPolicy: false,
      dryRun: true,
      enableDomainJoin: false,
      domain: '',
      credentialsProvided: false,
      baselineId: '',
      aiProfile: '',
      printersText: '',
    },
    preflightResult: null,
    planResult: null,
    runs: [],
    selectedRun: null,
    progress: {
      runId: '',
      stepId: '',
      status: '',
      percent: 0,
      text: '',
      events: [],
    },
  };

  function getApi() {
    return (typeof window !== 'undefined' && window.ittoolkit) ? window.ittoolkit : null;
  }

  function getProvApi() {
    const api = getApi();
    return (api && api.provisioning) ? api.provisioning : null;
  }

  function esc(val) {
    if (local.ctx && typeof local.ctx.escapeHtml === 'function') {
      return local.ctx.escapeHtml(val);
    }
    return String(val === null || val === undefined ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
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

  function asciiBar(pct) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    if (local.ctx && typeof local.ctx.asciiBar === 'function') {
      return local.ctx.asciiBar(clamped);
    }
    const filled = Math.round((clamped / 100) * 20);
    return `[${'█'.repeat(filled)}${'░'.repeat(20 - filled)}] ${clamped}%`;
  }

  function barTone(pct) {
    if (local.ctx && typeof local.ctx.barTone === 'function') {
      return local.ctx.barTone(pct);
    }
    const n = Number(pct) || 0;
    if (n >= 90) return 'error';
    if (n >= 70) return 'warn';
    return 'ok';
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

  function openFormModal(opts) {
    if (local.ctx && typeof local.ctx.openFormModal === 'function') {
      return local.ctx.openFormModal(opts);
    }
    return Promise.resolve(null);
  }

  function openPath(targetPath) {
    if (!targetPath) return;
    const api = getApi();
    if (api && api.system && typeof api.system.openPath === 'function') {
      api.system.openPath(targetPath);
    } else {
      toast('System file opener is unavailable.', 'warning');
    }
  }

  function statusTone(status) {
    const s = String(status || '').trim().toLowerCase();
    if (s === 'ok' || s === 'pass' || s === 'completed' || s === 'verified' || s === 'ready') return 'success';
    if (s === 'warn' || s === 'warning' || s === 'running' || s === 'paused' || s === 'paused_reboot' || s === 'pending' || s === 'unsupported') return 'warning';
    if (s === 'fail' || s === 'failed' || s === 'error' || s === 'blocked' || s === 'needs_admin') return 'error';
    if (s === 'skipped' || s === 'optional') return 'info';
    return '';
  }

  function statusBadge(status, labelOverride) {
    const text = labelOverride || String(status || 'unknown').toUpperCase();
    const tone = statusTone(status);
    return `<span class="badge${tone ? ` ${tone}` : ''}">${esc(text)}</span>`;
  }

  function getSelectedProfile() {
    if (!local.profiles.length) return null;
    return local.profiles.find((p) => p && p.id === local.selectedProfileId) || local.profiles[0] || null;
  }

  function applyProfileDefaults(profile) {
    if (!profile) return;
    local.selectedProfileId = profile.id;
    local.config.timeZone = profile.timeZone || 'UTC';
    local.config.powerPlan = POWER_PLANS.includes(profile.powerPlan) ? profile.powerPlan : 'Balanced';
    local.config.applyLabPolicy = Boolean(profile.applyLabPolicy);
    local.config.baselineId = profile.baselineId || '';
    local.config.aiProfile = profile.aiProfile || '';
    local.config.printersText = Array.isArray(profile.printers) ? profile.printers.join(', ') : '';
    // Domain join always resets to unchecked opt-in on profile switch
    local.config.enableDomainJoin = false;
    local.config.credentialsProvided = false;
    local.config.domain = '';
    local.preflightResult = null;
    local.planResult = null;
  }

  function buildOverridesFromConfig() {
    const printers = String(local.config.printersText || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const overrides = {
      timeZone: String(local.config.timeZone || 'UTC').trim() || 'UTC',
      powerPlan: POWER_PLANS.includes(local.config.powerPlan) ? local.config.powerPlan : 'Balanced',
      applyLabPolicy: Boolean(local.config.applyLabPolicy),
      enableDomainJoin: Boolean(local.config.enableDomainJoin),
      credentialsProvided: Boolean(local.config.enableDomainJoin && local.config.credentialsProvided),
      printers,
    };

    const pcName = String(local.config.computerName || '').trim();
    if (pcName) overrides.computerName = pcName;

    const baselineId = String(local.config.baselineId || '').trim();
    if (baselineId) overrides.baselineId = baselineId;

    const aiProfile = String(local.config.aiProfile || '').trim();
    if (aiProfile) {
      overrides.aiProfile = aiProfile;
      overrides.enableAiEnv = true;
    }

    if (printers.length > 0) {
      overrides.enablePrinters = true;
    }

    const domain = String(local.config.domain || '').trim();
    if (local.config.enableDomainJoin && domain) {
      overrides.domain = domain;
    }

    return overrides;
  }

  function getResumableRuns() {
    return (Array.isArray(local.runs) ? local.runs : [])
      .filter((r) => r && (r.status === 'paused' || r.status === 'paused_reboot'));
  }

  function renderResumeBanner() {
    const resumable = getResumableRuns();
    if (resumable.length === 0) return '';

    const itemsHtml = resumable.map((run) => {
      const statusLabel = run.status === 'paused_reboot' ? 'PAUSED — REBOOT REQUIRED' : 'PAUSED / INTERRUPTED';
      const pendingStep = run.pendingRebootStepId ? `Pending step: ${run.pendingRebootStepId}` : 'Ready to resume remaining steps.';
      return `
        <div class="prov-resume-item">
          <div class="prov-resume-info">
            <div class="mono"><b>${esc(statusLabel)}</b> &mdash; ${esc(run.profileName || run.profileId)} <span class="muted">(v${esc(run.profileVersion || '0.0.0')})</span></div>
            <div class="mono muted prov-resume-meta">Run ID: ${esc(run.runId)} &middot; ${esc(pendingStep)} &middot; Updated: ${esc(formatDate(run.updatedAt || run.startedAt))}</div>
          </div>
          <div class="inline-actions">
            <button type="button" class="retro-btn compact" data-prov-open-run="${esc(run.runId)}">[ VIEW ]</button>
            <button type="button" class="retro-btn primary compact" data-prov-resume-run="${esc(run.runId)}" ${local.running ? 'disabled' : ''}>[ RESUME RUN ]</button>
          </div>
        </div>`;
    }).join('');

    return `
      <div class="callout warning prov-resume-banner" role="alert">
        <div class="prov-resume-wrap">
          <div class="mono prov-resume-title"><b>INTERRUPTED PROVISIONING RUN(S) DETECTED (${esc(resumable.length)})</b></div>
          ${itemsHtml}
        </div>
      </div>`;
  }

  function renderProfileGrid() {
    if (local.loading && local.profiles.length === 0) {
      return '<div class="empty-inline mono">Loading provisioning profiles...</div>';
    }
    if (local.profiles.length === 0) {
      return '<div class="empty-inline mono">No provisioning profiles found. Check catalog/provisioning_profiles.json or create a custom profile.</div>';
    }

    const active = getSelectedProfile();
    const cards = local.profiles.map((p) => {
      const isSelected = Boolean(active && active.id === p.id);
      const stepCount = Array.isArray(p.steps) ? p.steps.length : 0;
      const originBadge = p.builtIn === false
        ? '<span class="badge info">CUSTOM</span>'
        : '<span class="badge">BUILT-IN</span>';
      return `
        <div class="retro-card prov-profile-card${isSelected ? ' is-selected' : ''}" data-prov-profile-card="${esc(p.id)}">
          <div class="retro-card-header">
            <h3>${esc(p.name || p.id)}</h3>
            <div class="inline-actions">
              ${originBadge}
              <span class="badge">v${esc(p.version || '1.0.0')}</span>
              ${isSelected ? '<span class="badge primary">SELECTED</span>' : ''}
            </div>
          </div>
          <div class="retro-card-body prov-profile-body">
            <p class="prov-profile-desc">${esc(p.description || 'No description provided.')}</p>
            <div class="kv-grid prov-profile-meta">
              <div><div class="kv-label">Baseline</div><div class="kv-value mono">${esc(p.baselineId || 'None')}</div></div>
              <div><div class="kv-label">Power Plan</div><div class="kv-value mono">${esc(p.powerPlan || 'Balanced')}</div></div>
              <div><div class="kv-label">Lab Policy</div><div class="kv-value mono">${p.applyLabPolicy ? 'Enabled' : 'Disabled'}</div></div>
              <div><div class="kv-label">Steps</div><div class="kv-value mono">${esc(stepCount)}</div></div>
            </div>
            <div class="inline-actions prov-profile-actions">
              <button type="button" class="retro-btn compact${isSelected ? ' primary' : ''}" data-prov-select="${esc(p.id)}" ${local.running ? 'disabled' : ''}>${isSelected ? '[ SELECTED ]' : '[ SELECT ]'}</button>
            </div>
          </div>
        </div>`;
    }).join('');

    return `<div class="prov-profile-grid">${cards}</div>`;
  }

  function renderPreflightResults() {
    const pf = local.preflightResult;
    if (!pf) {
      return '<div class="empty-inline mono prov-preflight-empty">Click [ RUN PREFLIGHT ] to verify OS, elevation, connectivity, driver packs, and baseline readiness.</div>';
    }

    const checks = Array.isArray(pf.checks) ? pf.checks : [];
    const warnings = Array.isArray(pf.warnings) ? pf.warnings : [];
    const overallBadge = pf.ok
      ? (warnings.length > 0 ? '<span class="badge warning">READY WITH WARNINGS</span>' : '<span class="badge success">READY</span>')
      : '<span class="badge error">BLOCKED</span>';

    const rows = checks.map((c) => `
      <tr>
        <td class="mono"><b>${esc(c.name || c.id)}</b></td>
        <td>${statusBadge(c.status)}</td>
        <td class="cell-wrap">${esc(c.summary || '-')}</td>
      </tr>`).join('');

    const warnHtml = warnings.length > 0
      ? `<div class="callout warning prov-preflight-warnings">
          <div>
            <div class="mono"><b>WARNINGS (${esc(warnings.length)})</b></div>
            <ul class="prov-warn-list">${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
          </div>
        </div>`
      : '';

    const packHtml = pf.matchedDriverPack
      ? `<div class="mono muted prov-driver-match">Matched Driver Pack: <b>${esc(pf.matchedDriverPack.name || pf.matchedDriverPack.id || 'pack')}</b></div>`
      : '';

    return `
      <div class="prov-preflight-results">
        <div class="prov-preflight-head">
          <span class="mono"><b>PREFLIGHT STATUS</b></span>
          ${overallBadge}
          ${packHtml}
        </div>
        ${warnHtml}
        <div class="table-wrap">
          <table class="retro-table prov-preflight-table">
            <thead><tr><th>Check</th><th>Status</th><th>Summary</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="3"><div class="empty-inline mono">No checks returned.</div></td></tr>'}</tbody>
          </table>
        </div>
      </div>`;
  }

  function renderConfigPanel() {
    const profile = getSelectedProfile();
    if (!profile) {
      return `
        <div class="retro-card prov-config-panel">
          <div class="retro-card-header"><h3>CONFIGURATION &amp; PREFLIGHT</h3></div>
          <div class="retro-card-body"><div class="empty-inline mono">Select a provisioning profile above to configure overrides and run preflight checks.</div></div>
        </div>`;
    }

    const planOpts = POWER_PLANS.map((plan) => (
      `<option value="${esc(plan)}"${local.config.powerPlan === plan ? ' selected' : ''}>${esc(plan)}</option>`
    )).join('');

    const domainChecked = local.config.enableDomainJoin === true;
    const credsChecked = local.config.credentialsProvided === true;

    return `
      <div class="retro-card prov-config-panel">
        <div class="retro-card-header">
          <h3>CONFIGURATION &amp; PREFLIGHT</h3>
          <span class="badge primary">${esc(profile.name || profile.id)} v${esc(profile.version || '1.0.0')}</span>
        </div>
        <div class="retro-card-body">
          <div class="prov-form-grid">
            <label class="prov-field">
              <span class="kv-label">Computer Name (optional, max 15 chars)</span>
              <input id="prov-computer-name" type="text" maxlength="15" value="${esc(local.config.computerName)}" placeholder="${esc(`${profile.namingPrefix || 'PC-'}01`)}" ${local.running ? 'disabled' : ''} />
            </label>
            <label class="prov-field">
              <span class="kv-label">Time Zone</span>
              <input id="prov-time-zone" type="text" maxlength="80" value="${esc(local.config.timeZone)}" placeholder="UTC" ${local.running ? 'disabled' : ''} />
            </label>
            <label class="prov-field">
              <span class="kv-label">Power Plan</span>
              <select id="prov-power-plan" ${local.running ? 'disabled' : ''}>${planOpts}</select>
            </label>
            <label class="prov-field">
              <span class="kv-label">Baseline ID (optional override)</span>
              <input id="prov-baseline-id" type="text" maxlength="64" value="${esc(local.config.baselineId)}" placeholder="e.g. general_lab" ${local.running ? 'disabled' : ''} />
            </label>
            <label class="prov-field">
              <span class="kv-label">AI Profile (optional override)</span>
              <input id="prov-ai-profile" type="text" maxlength="64" value="${esc(local.config.aiProfile)}" placeholder="e.g. ml_basic" ${local.running ? 'disabled' : ''} />
            </label>
            <label class="prov-field">
              <span class="kv-label">Printers (comma-separated, optional)</span>
              <input id="prov-printers" type="text" maxlength="240" value="${esc(local.config.printersText)}" placeholder="e.g. LabPrinter-1, Room204-BW" ${local.running ? 'disabled' : ''} />
            </label>
          </div>

          <div class="prov-checkbox-row">
            <label class="prov-check">
              <input id="prov-lab-policy" type="checkbox"${local.config.applyLabPolicy ? ' checked' : ''} ${local.running ? 'disabled' : ''} />
              <span>Apply Lab Policy</span>
            </label>
            <label class="prov-check">
              <input id="prov-dry-run" type="checkbox"${local.config.dryRun ? ' checked' : ''} ${local.running ? 'disabled' : ''} />
              <span>Dry-Run (simulate without system changes)</span>
            </label>
          </div>

          <div class="prov-domain-box">
            <label class="prov-check prov-domain-toggle">
              <input id="prov-enable-domain-join" type="checkbox"${domainChecked ? ' checked' : ''} ${local.running ? 'disabled' : ''} />
              <span><b>Domain Join (optional, opt-in only)</b></span>
            </label>
            <div class="callout warning prov-domain-warning">
              <div>
                <div class="mono"><b>AUTHORIZATION, CREDENTIALS &amp; ROLLBACK NOTICE</b></div>
                <div class="prov-domain-copy">
                  Domain join is strictly opt-in and unchecked by default. Joining Active Directory requires authorized domain credentials, which are <b>NEVER stored</b> in profiles, run logs, or reports (interactive authorization is required). Joining requires a restart and may affect local sign-in policies. Rollback: unjoin with <code>Remove-Computer</code> or Active Directory admin tools using authorized credentials (restart required).
                </div>
              </div>
            </div>
            <div id="prov-domain-fields" class="prov-domain-fields${domainChecked ? '' : ' hidden'}">
              <label class="prov-field">
                <span class="kv-label">Target Domain (optional)</span>
                <input id="prov-domain-name" type="text" maxlength="128" value="${esc(local.config.domain)}" placeholder="e.g. campus.example.edu" ${local.running ? 'disabled' : ''} />
              </label>
              <label class="prov-check">
                <input id="prov-domain-creds-confirm" type="checkbox"${credsChecked ? ' checked' : ''} ${local.running ? 'disabled' : ''} />
                <span>I confirm authorized domain credentials are available for interactive join.</span>
              </label>
            </div>
          </div>

          <div class="inline-actions prov-config-actions">
            <button type="button" id="btn-prov-preflight" class="retro-btn" ${local.running ? 'disabled' : ''}>[ RUN PREFLIGHT ]</button>
            <button type="button" id="btn-prov-preview" class="retro-btn primary" ${local.running ? 'disabled' : ''}>[ PREVIEW PLAN ]</button>
          </div>

          ${renderPreflightResults()}
        </div>
      </div>`;
  }

  function renderPlanPreview() {
    const plan = local.planResult;
    if (!plan) {
      return `
        <div class="retro-card prov-plan-panel">
          <div class="retro-card-header"><h3>PLAN PREVIEW</h3></div>
          <div class="retro-card-body"><div class="empty-inline mono">Click [ PREVIEW PLAN ] to compute the topologically sorted execution steps and dependencies.</div></div>
        </div>`;
    }

    const steps = Array.isArray(plan.steps) ? plan.steps : [];
    const summary = plan.summary || {
      totalSteps: steps.length,
      activeSteps: steps.filter((s) => !s.skipped).length,
      skippedSteps: steps.filter((s) => s.skipped).length,
      rebootPossibleSteps: steps.filter((s) => !s.skipped && s.rebootPossible).length,
    };

    const rowsHtml = steps.map((s, idx) => {
      const deps = Array.isArray(s.dependsOn) && s.dependsOn.length > 0
        ? s.dependsOn.map((d) => `<span class="badge">${esc(d)}</span>`).join(' ')
        : '<span class="muted mono">None</span>';

      const flags = [];
      if (s.idempotent) flags.push('<span class="badge success">IDEMPOTENT</span>');
      if (s.rebootPossible) flags.push('<span class="badge warning">REBOOT POSSIBLE</span>');
      if (s.optional) flags.push('<span class="badge info">OPTIONAL</span>');
      if (s.skipped) flags.push('<span class="badge">SKIPPED</span>');

      const actionText = s.skipped
        ? (s.skipReason || s.plannedSummary || 'Skipped optional step.')
        : (s.plannedSummary || s.description || '-');

      return `
        <tr class="prov-plan-row${s.skipped ? ' is-skipped' : ''}">
          <td class="cell-mono">${esc(idx + 1)}</td>
          <td>
            <div class="mono"><b>${esc(s.name || s.id)}</b></div>
            <div class="muted mono prov-step-sub">${esc(s.id)} &middot; ${esc(s.kind)}</div>
          </td>
          <td class="prov-deps-cell">${deps}</td>
          <td class="prov-flags-cell"><div class="inline-actions">${flags.join('') || '<span class="muted mono">-</span>'}</div></td>
          <td class="cell-wrap">${esc(actionText)}</td>
          <td class="cell-wrap muted prov-rollback-cell">${esc(s.rollbackNote || '-')}</td>
        </tr>`;
    }).join('');

    return `
      <div class="retro-card prov-plan-panel">
        <div class="retro-card-header">
          <h3>PLAN PREVIEW &mdash; ${esc(plan.profileName || plan.profileId)} v${esc(plan.profileVersion || '1.0.0')}</h3>
          <div class="inline-actions">
            <span class="badge">${esc(summary.totalSteps)} TOTAL</span>
            <span class="badge success">${esc(summary.activeSteps)} ACTIVE</span>
            <span class="badge info">${esc(summary.skippedSteps)} SKIPPED</span>
            ${summary.rebootPossibleSteps > 0 ? `<span class="badge warning">${esc(summary.rebootPossibleSteps)} REBOOT POSSIBLE</span>` : ''}
            ${local.config.dryRun ? '<span class="badge info">DRY-RUN</span>' : '<span class="badge primary">LIVE APPLY</span>'}
          </div>
        </div>
        <div class="retro-card-body">
          <div class="table-wrap">
            <table class="retro-table prov-plan-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Step / Kind</th>
                  <th>Dependencies</th>
                  <th>Flags</th>
                  <th>Planned Action / Status</th>
                  <th>Rollback Note</th>
                </tr>
              </thead>
              <tbody>${rowsHtml || '<tr><td colspan="6"><div class="empty-inline mono">No steps in plan.</div></td></tr>'}</tbody>
            </table>
          </div>
          <div class="inline-actions prov-plan-footer">
            <button type="button" id="btn-prov-start" class="retro-btn primary" ${local.running ? 'disabled' : ''}>[ START PROVISIONING ]</button>
            <span class="mono muted">${local.config.dryRun ? 'Dry-run mode will simulate steps without modifying Windows.' : 'Live apply mode will prompt for explicit confirmation before executing.'}</span>
          </div>
        </div>
      </div>`;
  }

  function renderProgressCard() {
    const p = local.progress;
    const eventsHtml = p.events.length > 0
      ? p.events.slice(-15).reverse().map((ev) => (
        `<div class="prov-progress-line mono"><span class="muted">[${esc(ev.time)}]</span> ${statusBadge(ev.status || 'info')} ${esc(ev.text)}</div>`
      )).join('')
      : '<div class="empty-inline mono">No provisioning activity in this session yet.</div>';

    const pct = Math.max(0, Math.min(100, Math.round(Number(p.percent) || 0)));
    const tone = barTone(pct);

    return `
      <div class="retro-card prov-progress-card">
        <div class="retro-card-header">
          <h3>LIVE PROGRESS</h3>
          <div class="inline-actions">
            <span id="prov-progress-run" class="mono muted">${esc(p.runId || 'IDLE')}</span>
            <span id="prov-progress-badge">${p.status ? statusBadge(p.status) : '<span class="badge">IDLE</span>'}</span>
          </div>
        </div>
        <div class="retro-card-body">
          <div id="prov-progress-bar" class="ascii-bar ${esc(tone)}">${esc(asciiBar(pct))}</div>
          <div id="prov-progress-text" class="mono prov-progress-text">${esc(p.text || 'Waiting for provisioning run...')}</div>
          <div id="prov-progress-log" class="prov-progress-log">${eventsHtml}</div>
        </div>
      </div>`;
  }

  function patchProgressInPlace() {
    if (!local.root) return;
    const p = local.progress;
    const pct = Math.max(0, Math.min(100, Math.round(Number(p.percent) || 0)));
    const runEl = local.root.querySelector('#prov-progress-run');
    const badgeEl = local.root.querySelector('#prov-progress-badge');
    const barEl = local.root.querySelector('#prov-progress-bar');
    const textEl = local.root.querySelector('#prov-progress-text');
    const logEl = local.root.querySelector('#prov-progress-log');

    if (runEl) runEl.textContent = p.runId || 'IDLE';
    if (badgeEl) badgeEl.innerHTML = p.status ? statusBadge(p.status) : '<span class="badge">IDLE</span>';
    if (barEl) {
      barEl.className = `ascii-bar ${barTone(pct)}`;
      barEl.textContent = asciiBar(pct);
    }
    if (textEl) textEl.textContent = p.text || 'Waiting for provisioning run...';
    if (logEl) {
      logEl.innerHTML = p.events.length > 0
        ? p.events.slice(-15).reverse().map((ev) => (
          `<div class="prov-progress-line mono"><span class="muted">[${esc(ev.time)}]</span> ${statusBadge(ev.status || 'info')} ${esc(ev.text)}</div>`
        )).join('')
        : '<div class="empty-inline mono">No provisioning activity in this session yet.</div>';
    }
  }

  function renderSelectedRunInspector() {
    const run = local.selectedRun;
    if (!run) return '';

    const steps = Array.isArray(run.steps) ? run.steps : [];
    const machine = run.machine || {};
    const canResume = run.status === 'paused' || run.status === 'paused_reboot' || run.status === 'failed';

    const rowsHtml = steps.map((s) => {
      const verifyText = s.verification && typeof s.verification === 'object'
        ? `${s.verified ? 'VERIFIED' : 'UNVERIFIED'}${s.verification.note ? `: ${s.verification.note}` : ''}`
        : (s.verified ? 'VERIFIED' : (s.status === 'skipped' ? 'SKIPPED' : 'UNVERIFIED'));
      const rebootText = s.restartRequired
        ? '<span class="badge warning">REBOOT REQUIRED</span>'
        : (s.rebootPossible ? '<span class="badge">POSSIBLE</span>' : '<span class="muted mono">No</span>');

      return `
        <tr>
          <td>
            <div class="mono"><b>${esc(s.name || s.id)}</b></div>
            <div class="muted mono prov-step-sub">${esc(s.id)} &middot; ${esc(s.kind)}</div>
          </td>
          <td>${statusBadge(s.status)}</td>
          <td class="cell-mono">${esc(s.attempts || 0)}</td>
          <td class="cell-wrap">${esc(verifyText)}</td>
          <td>${rebootText}</td>
          <td class="cell-wrap">
            <div>${esc(s.summary || s.error || '-')}</div>
            ${s.error && s.summary && s.error !== s.summary ? `<div class="prov-step-err mono">Error: ${esc(s.error)}</div>` : ''}
            <div class="muted prov-rollback-cell">Rollback: ${esc(s.rollbackNote || '-')}</div>
          </td>
        </tr>`;
    }).join('');

    return `
      <div class="retro-card prov-run-detail">
        <div class="retro-card-header">
          <h3>RUN DETAILS &mdash; ${esc(run.runId)}</h3>
          <div class="inline-actions">
            ${statusBadge(run.status)}
            ${run.dryRun ? '<span class="badge info">DRY-RUN</span>' : '<span class="badge primary">APPLY</span>'}
            ${canResume ? `<button type="button" class="retro-btn primary compact" data-prov-resume-run="${esc(run.runId)}" ${local.running ? 'disabled' : ''}>[ RESUME ]</button>` : ''}
            <button type="button" class="retro-btn compact" data-prov-export-run="${esc(run.runId)}">[ EXPORT REPORT ]</button>
            <button type="button" class="retro-btn compact" id="btn-prov-close-run">[ CLOSE ]</button>
          </div>
        </div>
        <div class="retro-card-body">
          <div class="kv-grid prov-run-meta">
            <div><div class="kv-label">Profile</div><div class="kv-value mono">${esc(run.profileName || run.profileId)} v${esc(run.profileVersion || '0.0.0')}</div></div>
            <div><div class="kv-label">Machine</div><div class="kv-value mono">${esc(machine.pcName || 'UNKNOWN')}</div></div>
            <div><div class="kv-label">Pending Reboot</div><div class="kv-value mono">${run.pendingReboot ? 'YES' : 'NO'}</div></div>
            <div><div class="kv-label">Started</div><div class="kv-value mono">${esc(formatDate(run.startedAt))}</div></div>
            <div><div class="kv-label">Updated / Completed</div><div class="kv-value mono">${esc(formatDate(run.completedAt || run.updatedAt))}</div></div>
            <div><div class="kv-label">Asset Linked</div><div class="kv-value mono">${run.assetLinked ? 'YES' : 'NO'}</div></div>
          </div>
          <div class="table-wrap prov-run-steps-wrap">
            <table class="retro-table">
              <thead><tr><th>Step</th><th>Status</th><th>Attempts</th><th>Verification</th><th>Reboot</th><th>Summary / Rollback</th></tr></thead>
              <tbody>${rowsHtml || '<tr><td colspan="6"><div class="empty-inline mono">No step records found.</div></td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>`;
  }

  function renderRunsTable() {
    const runs = Array.isArray(local.runs) ? local.runs : [];
    const rowsHtml = runs.map((run) => {
      const steps = Array.isArray(run.steps) ? run.steps : [];
      const done = Array.isArray(run.completedStepIds)
        ? run.completedStepIds.length
        : steps.filter((s) => s.status === 'completed').length;
      const failed = Array.isArray(run.failedStepIds)
        ? run.failedStepIds.length
        : steps.filter((s) => s.status === 'failed' || s.status === 'blocked').length;
      const skipped = Array.isArray(run.skippedStepIds)
        ? run.skippedStepIds.length
        : steps.filter((s) => s.status === 'skipped').length;
      const canResume = run.status === 'paused' || run.status === 'paused_reboot' || run.status === 'failed';
      const machineName = (run.machine && run.machine.pcName) ? run.machine.pcName : 'UNKNOWN';

      return `
        <tr>
          <td class="cell-mono">${esc(run.runId)}</td>
          <td><b>${esc(run.profileName || run.profileId)}</b> <span class="muted mono">v${esc(run.profileVersion || '0.0.0')}</span></td>
          <td>${statusBadge(run.status)}</td>
          <td>${run.dryRun ? '<span class="badge info">DRY-RUN</span>' : '<span class="badge primary">APPLY</span>'}</td>
          <td class="cell-mono">${esc(machineName)}</td>
          <td class="cell-mono">${esc(`${done}/${steps.length}`)}${failed ? ` <span class="badge error">${esc(failed)} FAIL</span>` : ''}${skipped ? ` <span class="badge">${esc(skipped)} SKIP</span>` : ''}</td>
          <td class="cell-mono">${esc(formatDate(run.updatedAt || run.startedAt))}</td>
          <td>
            <div class="inline-actions">
              <button type="button" class="retro-btn compact" data-prov-open-run="${esc(run.runId)}">[ OPEN ]</button>
              ${canResume ? `<button type="button" class="retro-btn compact primary" data-prov-resume-run="${esc(run.runId)}" ${local.running ? 'disabled' : ''}>[ RESUME ]</button>` : ''}
              <button type="button" class="retro-btn compact" data-prov-export-run="${esc(run.runId)}">[ EXPORT REPORT ]</button>
            </div>
          </td>
        </tr>`;
    }).join('');

    return `
      <div class="retro-card prov-runs-panel">
        <div class="retro-card-header">
          <h3>PROVISIONING RUNS HISTORY (${esc(runs.length)})</h3>
        </div>
        <div class="retro-card-body table-wrap">
          <table class="retro-table prov-runs-table">
            <thead>
              <tr>
                <th>Run ID</th>
                <th>Profile</th>
                <th>Status</th>
                <th>Mode</th>
                <th>Machine</th>
                <th>Steps</th>
                <th>Updated</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>${rowsHtml || '<tr><td colspan="8"><div class="empty-inline mono">No provisioning runs recorded yet.</div></td></tr>'}</tbody>
          </table>
        </div>
      </div>`;
  }

  function renderIntegrationsCard() {
    const profile = getSelectedProfile();
    const autopilotNotes = (profile && profile.autopilotNotes) ? profile.autopilotNotes : DEFAULT_AUTOPILOT_NOTES;
    const osdCloudNotes = (profile && profile.osdCloudNotes) ? profile.osdCloudNotes : DEFAULT_OSDCLOUD_NOTES;

    return `
      <div class="retro-card prov-integrations-card">
        <div class="retro-card-header">
          <h3>OPTIONAL INTEGRATIONS</h3>
          <span class="badge success">OFFLINE INDEPENDENT</span>
        </div>
        <div class="retro-card-body">
          <div class="prov-integrations-grid">
            <div class="prov-integration-item">
              <div class="mono"><b>Windows Autopilot / Intune</b></div>
              <p class="muted">${esc(autopilotNotes)}</p>
            </div>
            <div class="prov-integration-item">
              <div class="mono"><b>OSDCloud (Bare-Metal WinPE)</b></div>
              <p class="muted">${esc(osdCloudNotes)}</p>
            </div>
          </div>
        </div>
      </div>`;
  }

  function render() {
    if (!local.root) return;
    const apiAvailable = Boolean(getProvApi());
    const errorBanner = local.loadError
      ? `<div class="callout error prov-error-banner"><span class="mono">${esc(local.loadError)}</span></div>`
      : (!apiAvailable
        ? '<div class="callout warning prov-error-banner"><span class="mono">Provisioning IPC bridge (window.ittoolkit.provisioning) is not available yet.</span></div>'
        : '');

    local.root.innerHTML = `
      <div class="screen-header">
        <div>
          <h1>PROVISIONING</h1>
          <div class="screen-sub mono">LOCAL &amp; OFFLINE WORKSTATION PROVISIONING WIZARD</div>
        </div>
        <div class="spacer"></div>
        <button type="button" id="btn-prov-new-profile" class="retro-btn" ${(!apiAvailable || local.running) ? 'disabled' : ''}>[ + NEW CUSTOM PROFILE ]</button>
        <button type="button" id="btn-prov-refresh" class="retro-btn" ${local.running ? 'disabled' : ''}>[ REFRESH ]</button>
      </div>
      ${errorBanner}
      ${renderResumeBanner()}
      <div class="prov-section-title mono"><b>PROVISIONING PROFILES (${esc(local.profiles.length)})</b></div>
      ${renderProfileGrid()}
      ${renderConfigPanel()}
      ${renderPlanPreview()}
      ${renderProgressCard()}
      ${renderSelectedRunInspector()}
      ${renderRunsTable()}
      ${renderIntegrationsCard()}
    `;
  }

  function syncConfigInputValue(target) {
    if (!target || !target.id) return;
    switch (target.id) {
      case 'prov-computer-name':
        local.config.computerName = target.value;
        break;
      case 'prov-time-zone':
        local.config.timeZone = target.value;
        break;
      case 'prov-power-plan':
        local.config.powerPlan = target.value;
        break;
      case 'prov-baseline-id':
        local.config.baselineId = target.value;
        break;
      case 'prov-ai-profile':
        local.config.aiProfile = target.value;
        break;
      case 'prov-printers':
        local.config.printersText = target.value;
        break;
      case 'prov-lab-policy':
        local.config.applyLabPolicy = Boolean(target.checked);
        break;
      case 'prov-dry-run':
        local.config.dryRun = Boolean(target.checked);
        break;
      case 'prov-domain-name':
        local.config.domain = target.value;
        break;
      case 'prov-domain-creds-confirm':
        local.config.credentialsProvided = Boolean(target.checked);
        break;
      case 'prov-enable-domain-join': {
        local.config.enableDomainJoin = Boolean(target.checked);
        if (!local.config.enableDomainJoin) {
          local.config.credentialsProvided = false;
        }
        const fields = local.root && local.root.querySelector('#prov-domain-fields');
        if (fields) fields.classList.toggle('hidden', !local.config.enableDomainJoin);
        const credsEl = local.root && local.root.querySelector('#prov-domain-creds-confirm');
        if (credsEl && !local.config.enableDomainJoin) credsEl.checked = false;
        break;
      }
      default:
        break;
    }
  }

  async function loadData(preserveSelection = true) {
    const prov = getProvApi();
    if (!prov) {
      local.loadError = '';
      render();
      return;
    }
    local.loading = true;
    local.loadError = '';
    try {
      const [profilesRes, runsRes] = await Promise.all([
        prov.listProfiles(),
        prov.listRuns(),
      ]);
      local.profiles = Array.isArray(profilesRes) ? profilesRes : [];
      local.runs = Array.isArray(runsRes) ? runsRes : [];

      if (local.selectedRun) {
        const refreshed = local.runs.find((r) => r && r.runId === local.selectedRun.runId);
        if (refreshed) local.selectedRun = refreshed;
      }

      if (local.profiles.length > 0) {
        const currentExists = preserveSelection
          && local.selectedProfileId
          && local.profiles.some((p) => p && p.id === local.selectedProfileId);
        if (!currentExists) {
          applyProfileDefaults(local.profiles[0]);
        }
      }
    } catch (err) {
      local.loadError = `Failed loading provisioning data: ${err && err.message ? err.message : String(err)}`;
      toast(local.loadError, 'error');
    } finally {
      local.loading = false;
      render();
    }
  }

  async function runPreflight() {
    const prov = getProvApi();
    const profile = getSelectedProfile();
    if (!prov || !profile) {
      toast('Select a provisioning profile first.', 'warning');
      return;
    }
    const overrides = buildOverridesFromConfig();
    setBusy(1, 'RUNNING PREFLIGHT');
    try {
      const res = await prov.preflight(profile.id, overrides);
      local.preflightResult = res || null;
      toast(res && res.ok ? 'Preflight completed.' : 'Preflight found blocking issues.', res && res.ok ? 'success' : 'warning');
    } catch (err) {
      toast(`Preflight failed: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function buildPlanPreview() {
    const prov = getProvApi();
    const profile = getSelectedProfile();
    if (!prov || !profile) {
      toast('Select a provisioning profile first.', 'warning');
      return;
    }
    const pcName = String(local.config.computerName || '').trim();
    if (pcName && !SAFE_COMPUTER_NAME_RE.test(pcName)) {
      toast('Computer name must start with a letter/digit, contain only letters/digits/hyphens, max 15 chars.', 'error');
      return;
    }
    const overrides = buildOverridesFromConfig();
    setBusy(1, 'BUILDING PLAN');
    try {
      const plan = await prov.buildPlan(profile.id, overrides);
      local.planResult = plan || null;
      toast('Execution plan generated.', 'success');
    } catch (err) {
      toast(`Plan build failed: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(-1);
      render();
    }
  }

  async function startProvisioningWithConfirm() {
    const prov = getProvApi();
    const profile = getSelectedProfile();
    if (!prov || !profile || !local.planResult) {
      toast('Preview the provisioning plan before starting.', 'warning');
      return;
    }
    if (local.running) return;

    const overrides = buildOverridesFromConfig();
    const isDryRun = Boolean(local.config.dryRun);
    const activeCount = local.planResult.summary ? local.planResult.summary.activeSteps : 0;
    const skippedCount = local.planResult.summary ? local.planResult.summary.skippedSteps : 0;
    const domainActive = Boolean(overrides.enableDomainJoin && overrides.credentialsProvided);

    const confirmHtml = `
      <div class="prov-confirm-modal">
        <div class="kv-grid">
          <div><div class="kv-label">Profile</div><div class="kv-value mono">${esc(profile.name)} v${esc(profile.version || '1.0.0')}</div></div>
          <div><div class="kv-label">Mode</div><div class="kv-value mono">${isDryRun ? 'DRY-RUN (SIMULATE)' : 'LIVE APPLY'}</div></div>
          <div><div class="kv-label">Computer Name</div><div class="kv-value mono">${esc(overrides.computerName || '(unchanged)')}</div></div>
          <div><div class="kv-label">Power / TZ</div><div class="kv-value mono">${esc(overrides.powerPlan)} / ${esc(overrides.timeZone)}</div></div>
          <div><div class="kv-label">Steps</div><div class="kv-value mono">${esc(activeCount)} active, ${esc(skippedCount)} skipped</div></div>
          <div><div class="kv-label">Domain Join</div><div class="kv-value mono">${domainActive ? `OPT-IN (${esc(overrides.domain || 'interactive')})` : 'SKIPPED'}</div></div>
        </div>
        ${!isDryRun ? '<div class="callout warning prov-confirm-warn"><span class="mono">Live Apply will execute provisioning steps on this workstation. Ensure backups and authorization are in place.</span></div>' : ''}
        ${domainActive ? '<div class="callout warning prov-confirm-warn"><span class="mono">Domain Join is enabled. Credentials are never stored; a restart will be required.</span></div>' : ''}
        <label class="prov-check prov-confirm-check">
          <input id="prov-confirm-ack" type="checkbox" />
          <span>I have reviewed the plan and confirm starting this provisioning run.</span>
        </label>
        <div id="prov-confirm-error" class="mono prov-modal-err hidden"></div>
      </div>`;

    const confirmed = await openFormModal({
      title: isDryRun ? 'Confirm Dry-Run Provisioning' : 'Confirm Live Provisioning',
      html: confirmHtml,
      okLabel: isDryRun ? 'START DRY-RUN' : 'START PROVISIONING',
      onConfirm: (body) => {
        const ack = body.querySelector('#prov-confirm-ack');
        const errEl = body.querySelector('#prov-confirm-error');
        if (!ack || !ack.checked) {
          if (errEl) {
            errEl.textContent = 'Check the confirmation box to continue.';
            errEl.classList.remove('hidden');
          }
          return false;
        }
        return true;
      },
    });

    if (!confirmed) return;

    local.running = true;
    local.progress = {
      runId: 'STARTING...',
      stepId: '',
      status: 'running',
      percent: 2,
      text: `Starting ${profile.name} (${isDryRun ? 'dry-run' : 'apply'})...`,
      events: [{ time: new Date().toISOString().slice(11, 19), status: 'running', text: `Starting ${profile.id}` }],
    };
    render();
    setBusy(1, isDryRun ? 'PROVISIONING (DRY-RUN)' : 'PROVISIONING');

    try {
      const run = await prov.startOrResume({
        profileId: profile.id,
        overrides,
        dryRun: isDryRun,
      });
      if (run) {
        local.selectedRun = run;
        local.progress.runId = run.runId || local.progress.runId;
        local.progress.status = run.status || 'completed';
        local.progress.percent = run.status === 'completed' ? 100 : local.progress.percent;
        local.progress.text = `Run finished with status: ${String(run.status || 'unknown').toUpperCase()}`;
        toast(`Provisioning run ${run.status}: ${run.runId}`, run.status === 'completed' ? 'success' : 'warning');
      }
      await loadData(true);
    } catch (err) {
      toast(`Provisioning failed: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      local.running = false;
      setBusy(-1);
      render();
    }
  }

  async function resumeRun(runId) {
    const prov = getProvApi();
    if (!prov || !runId || local.running) return;
    const runMeta = local.runs.find((r) => r && r.runId === runId);

    const confirmed = await openFormModal({
      title: 'Resume Provisioning Run',
      html: `
        <div class="prov-confirm-modal">
          <div class="mono">Resume run <b>${esc(runId)}</b>${runMeta ? ` (${esc(runMeta.profileName || runMeta.profileId)})` : ''}?</div>
          <div class="muted" style="margin-top:8px;">Completed and skipped steps will not be re-run unless pending. Pending/failed steps will continue in dependency order.</div>
        </div>`,
      okLabel: 'RESUME RUN',
      onConfirm: () => true,
    });
    if (!confirmed) return;

    local.running = true;
    local.progress = {
      runId,
      stepId: '',
      status: 'running',
      percent: 5,
      text: `Resuming run ${runId}...`,
      events: [{ time: new Date().toISOString().slice(11, 19), status: 'running', text: `Resuming ${runId}` }],
    };
    render();
    setBusy(1, 'RESUMING PROVISIONING');

    try {
      const updated = await prov.startOrResume({ runId });
      if (updated) {
        local.selectedRun = updated;
        local.progress.status = updated.status || 'completed';
        local.progress.percent = updated.status === 'completed' ? 100 : local.progress.percent;
        local.progress.text = `Resumed run status: ${String(updated.status || 'unknown').toUpperCase()}`;
        toast(`Run ${updated.runId}: ${updated.status}`, updated.status === 'completed' ? 'success' : 'warning');
      }
      await loadData(true);
    } catch (err) {
      toast(`Resume failed: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      local.running = false;
      setBusy(-1);
      render();
    }
  }

  async function exportRunReport(runId) {
    const prov = getProvApi();
    if (!prov || !runId) return;
    setBusy(1, 'EXPORTING REPORT');
    try {
      const res = await prov.exportReport(runId);
      if (!res) {
        toast('Export returned no result.', 'warning');
        return;
      }
      const htmlPath = res.htmlPath || '';
      const jsonPath = res.jsonPath || '';
      await openFormModal({
        title: 'Provisioning Report Exported',
        okLabel: 'DONE',
        hideCancel: true,
        html: `
          <div class="prov-export-modal">
            <div class="mono" style="margin-bottom:8px;">Report exported for run <b>${esc(runId)}</b>:</div>
            <div class="prov-export-row">
              <div class="kv-label">HTML Report</div>
              <div class="kv-value mono">${esc(htmlPath || '-')}</div>
              <button type="button" id="btn-prov-open-html" class="retro-btn compact primary" ${htmlPath ? '' : 'disabled'}>[ OPEN HTML ]</button>
            </div>
            <div class="prov-export-row">
              <div class="kv-label">JSON Report</div>
              <div class="kv-value mono">${esc(jsonPath || '-')}</div>
              <button type="button" id="btn-prov-open-json" class="retro-btn compact" ${jsonPath ? '' : 'disabled'}>[ OPEN JSON ]</button>
            </div>
          </div>`,
        onRender: (body) => {
          const btnHtml = body.querySelector('#btn-prov-open-html');
          const btnJson = body.querySelector('#btn-prov-open-json');
          if (btnHtml && htmlPath) btnHtml.addEventListener('click', () => openPath(htmlPath));
          if (btnJson && jsonPath) btnJson.addEventListener('click', () => openPath(jsonPath));
        },
      });
    } catch (err) {
      toast(`Report export failed: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(-1);
    }
  }

  function buildCustomProfileSteps(opts) {
    const steps = [
      {
        id: 'system_config',
        name: 'System Configuration',
        kind: 'system_config',
        description: 'Apply computer name, time zone, and power plan without forcing reboot.',
        dependsOn: [],
        idempotent: true,
        rebootPossible: true,
        optional: false,
        verifyKind: 'system_config',
        actionId: 'prov_system_config',
        params: {},
      },
      {
        id: 'network_check',
        name: 'Network Verification',
        kind: 'network_check',
        description: 'Verify active adapters, gateway, DNS, and clock sync.',
        dependsOn: ['system_config'],
        idempotent: true,
        rebootPossible: false,
        optional: false,
        verifyKind: 'network_reachable',
        actionId: 'diag_network',
        params: {},
      },
    ];

    const finalDeps = ['network_check'];

    if (opts.includeDriverPack) {
      steps.push({
        id: 'driver_pack',
        name: 'Optional Driver Pack',
        kind: 'driver_pack',
        description: 'Match and apply an approved local driver pack if available.',
        dependsOn: ['system_config'],
        idempotent: true,
        rebootPossible: true,
        optional: true,
        verifyKind: 'drivers_healthy',
        actionId: null,
        params: { autoMatch: true },
      });
      finalDeps.push('driver_pack');
    }

    if (opts.includeBaseline) {
      steps.push({
        id: 'app_baseline',
        name: 'App Baseline',
        kind: 'app_baseline',
        description: 'Install or verify the selected software baseline.',
        dependsOn: ['network_check'],
        idempotent: true,
        rebootPossible: true,
        optional: !opts.baselineId,
        verifyKind: 'baseline_apps',
        actionId: null,
        params: opts.baselineId ? { baselineId: opts.baselineId } : {},
      });
      finalDeps.push('app_baseline');
    }

    if (opts.includeAiEnv) {
      steps.push({
        id: 'ai_env',
        name: 'AI Python Environment',
        kind: 'ai_env',
        description: 'Provision and smoke-test the configured AI/ML Python environment.',
        dependsOn: [opts.includeBaseline ? 'app_baseline' : 'network_check'],
        idempotent: true,
        rebootPossible: false,
        optional: !opts.aiProfile,
        verifyKind: 'ai_env_smoke',
        actionId: null,
        params: opts.aiProfile ? { aiProfile: opts.aiProfile } : {},
      });
      finalDeps.push('ai_env');
    }

    if (opts.includeLabPolicy) {
      steps.push({
        id: 'lab_policy',
        name: 'Lab Policy',
        kind: 'lab_policy',
        description: 'Apply campus lab hygiene and policy configuration.',
        dependsOn: ['system_config'],
        idempotent: true,
        rebootPossible: false,
        optional: !opts.applyLabPolicy,
        verifyKind: 'lab_policy_state',
        actionId: null,
        params: {},
      });
      finalDeps.push('lab_policy');
    }

    if (opts.includePrinters) {
      steps.push({
        id: 'printer_setup',
        name: 'Printer Configuration',
        kind: 'printer_setup',
        description: 'Install approved room printers when configured.',
        dependsOn: ['network_check'],
        idempotent: true,
        rebootPossible: false,
        optional: true,
        verifyKind: 'printer_installed',
        actionId: null,
        params: {},
      });
    }

    if (opts.includeDomainJoin) {
      steps.push({
        id: 'domain_join',
        name: 'Optional Domain Join',
        kind: 'domain_join',
        description: 'Opt-in Active Directory join (requires explicit confirmation and credentials).',
        dependsOn: ['network_check'],
        idempotent: true,
        rebootPossible: true,
        optional: true,
        verifyKind: 'domain_membership',
        actionId: null,
        params: { requireCredentials: true },
      });
    }

    steps.push({
      id: 'final_diagnostics',
      name: 'Final OS Diagnostics',
      kind: 'final_diagnostics',
      description: 'Run final Windows diagnostics after provisioning.',
      dependsOn: finalDeps,
      idempotent: true,
      rebootPossible: false,
      optional: false,
      verifyKind: 'diagnostics_summary',
      actionId: 'diag_windows',
      params: {},
    });

    steps.push({
      id: 'asset_register',
      name: 'Register Provisioning Report',
      kind: 'asset_register',
      description: 'Link the exported provisioning report to local asset inventory.',
      dependsOn: ['final_diagnostics'],
      idempotent: true,
      rebootPossible: false,
      optional: false,
      verifyKind: 'asset_linked',
      actionId: null,
      params: {},
    });

    return steps;
  }

  async function openNewCustomProfileModal() {
    const prov = getProvApi();
    if (!prov) {
      toast('Provisioning IPC bridge is unavailable.', 'warning');
      return;
    }

    const planOpts = POWER_PLANS.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
    const html = `
      <div class="prov-modal-form">
        <div class="prov-form-grid">
          <label class="prov-field"><span class="kv-label">Profile ID (letters/digits/_/-)</span><input id="cp-id" type="text" maxlength="64" placeholder="custom_classroom" /></label>
          <label class="prov-field"><span class="kv-label">Name</span><input id="cp-name" type="text" maxlength="80" placeholder="Custom Classroom PC" /></label>
          <label class="prov-field"><span class="kv-label">Version (semver)</span><input id="cp-version" type="text" maxlength="20" value="1.0.0" /></label>
          <label class="prov-field"><span class="kv-label">Naming Prefix</span><input id="cp-prefix" type="text" maxlength="10" value="PC-" /></label>
          <label class="prov-field"><span class="kv-label">Time Zone</span><input id="cp-tz" type="text" maxlength="80" value="UTC" /></label>
          <label class="prov-field"><span class="kv-label">Power Plan</span><select id="cp-power">${planOpts}</select></label>
          <label class="prov-field"><span class="kv-label">Baseline ID (optional)</span><input id="cp-baseline" type="text" maxlength="64" placeholder="general_lab" /></label>
          <label class="prov-field"><span class="kv-label">AI Profile (optional)</span><input id="cp-ai" type="text" maxlength="64" placeholder="ml_basic" /></label>
        </div>
        <label class="prov-field" style="margin-top:8px;">
          <span class="kv-label">Description</span>
          <input id="cp-desc" type="text" maxlength="240" placeholder="Custom provisioning template for this lab or team." />
        </label>
        <div class="prov-checkbox-row" style="margin-top:10px;">
          <label class="prov-check"><input id="cp-lab-policy" type="checkbox" /><span>Default Apply Lab Policy</span></label>
          <label class="prov-check"><input id="cp-step-driver" type="checkbox" checked /><span>Include Driver Pack</span></label>
          <label class="prov-check"><input id="cp-step-baseline" type="checkbox" checked /><span>Include App Baseline</span></label>
          <label class="prov-check"><input id="cp-step-ai" type="checkbox" /><span>Include AI Env</span></label>
          <label class="prov-check"><input id="cp-step-policy" type="checkbox" checked /><span>Include Lab Policy</span></label>
          <label class="prov-check"><input id="cp-step-printers" type="checkbox" checked /><span>Include Printers</span></label>
          <label class="prov-check"><input id="cp-step-domain" type="checkbox" checked /><span>Include Opt-In Domain Join</span></label>
        </div>
        <div id="cp-error" class="mono prov-modal-err hidden"></div>
      </div>`;

    const payload = await openFormModal({
      title: 'New Custom Provisioning Profile',
      html,
      okLabel: 'SAVE PROFILE',
      onConfirm: (body) => {
        const errEl = body.querySelector('#cp-error');
        const showErr = (msg) => {
          if (errEl) {
            errEl.textContent = msg;
            errEl.classList.remove('hidden');
          }
          return false;
        };

        const id = (body.querySelector('#cp-id')?.value || '').trim();
        const name = (body.querySelector('#cp-name')?.value || '').trim();
        const version = (body.querySelector('#cp-version')?.value || '1.0.0').trim();
        const namingPrefix = (body.querySelector('#cp-prefix')?.value || 'PC-').trim();
        const timeZone = (body.querySelector('#cp-tz')?.value || 'UTC').trim();
        const powerPlan = (body.querySelector('#cp-power')?.value || 'Balanced').trim();
        const baselineId = (body.querySelector('#cp-baseline')?.value || '').trim() || null;
        const aiProfile = (body.querySelector('#cp-ai')?.value || '').trim() || null;
        const description = (body.querySelector('#cp-desc')?.value || '').trim();
        const applyLabPolicy = Boolean(body.querySelector('#cp-lab-policy')?.checked);

        if (!SAFE_ID_RE.test(id)) return showErr('Profile ID must match ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$.');
        if (!name) return showErr('Profile Name is required.');
        if (!SEMVER_RE.test(version)) return showErr('Version must be valid semver (e.g. 1.0.0).');

        const steps = buildCustomProfileSteps({
          includeDriverPack: Boolean(body.querySelector('#cp-step-driver')?.checked),
          includeBaseline: Boolean(body.querySelector('#cp-step-baseline')?.checked),
          includeAiEnv: Boolean(body.querySelector('#cp-step-ai')?.checked),
          includeLabPolicy: Boolean(body.querySelector('#cp-step-policy')?.checked),
          includePrinters: Boolean(body.querySelector('#cp-step-printers')?.checked),
          includeDomainJoin: Boolean(body.querySelector('#cp-step-domain')?.checked),
          baselineId,
          aiProfile,
          applyLabPolicy,
        });

        return {
          id,
          name,
          version,
          description,
          namingPrefix,
          timeZone,
          powerPlan,
          baselineId,
          applyLabPolicy,
          aiProfile,
          printers: [],
          optionalDomainJoin: false,
          steps,
        };
      },
    });

    if (!payload) return;

    setBusy(1, 'SAVING PROFILE');
    try {
      const saved = await prov.saveCustomProfile(payload);
      toast(`Saved custom profile "${saved && saved.name ? saved.name : payload.name}".`, 'success');
      local.selectedProfileId = (saved && saved.id) || payload.id;
      await loadData(true);
      const match = local.profiles.find((p) => p && p.id === local.selectedProfileId);
      if (match) applyProfileDefaults(match);
      render();
    } catch (err) {
      toast(`Save failed: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(-1);
    }
  }

  function handleClick(ev) {
    const target = ev.target && ev.target.closest ? ev.target.closest('button') : null;
    if (!target || !local.root.contains(target)) return;

    if (target.id === 'btn-prov-refresh') {
      loadData(true);
      return;
    }
    if (target.id === 'btn-prov-new-profile') {
      openNewCustomProfileModal();
      return;
    }
    if (target.id === 'btn-prov-preflight') {
      runPreflight();
      return;
    }
    if (target.id === 'btn-prov-preview') {
      buildPlanPreview();
      return;
    }
    if (target.id === 'btn-prov-start') {
      startProvisioningWithConfirm();
      return;
    }
    if (target.id === 'btn-prov-close-run') {
      local.selectedRun = null;
      render();
      return;
    }

    if (target.dataset.provSelect) {
      const found = local.profiles.find((p) => p && p.id === target.dataset.provSelect);
      if (found) {
        applyProfileDefaults(found);
        render();
      }
      return;
    }

    if (target.dataset.provOpenRun) {
      const found = local.runs.find((r) => r && r.runId === target.dataset.provOpenRun);
      if (found) {
        local.selectedRun = found;
        render();
      }
      return;
    }

    if (target.dataset.provResumeRun) {
      resumeRun(target.dataset.provResumeRun);
      return;
    }

    if (target.dataset.provExportRun) {
      exportRunReport(target.dataset.provExportRun);
    }
  }

  function bindEvents() {
    if (!local.root) return;
    local.root.addEventListener('click', handleClick);
    local.root.addEventListener('input', (ev) => syncConfigInputValue(ev.target));
    local.root.addEventListener('change', (ev) => {
      syncConfigInputValue(ev.target);
      if (ev.target && ev.target.id === 'prov-dry-run' && local.planResult) {
        render();
      }
    });
  }

  function mount(ctx) {
    local.ctx = ctx || local.ctx;
    const container = document.getElementById('screen-provisioning');
    if (!container) return;
    if (local.mounted && local.root === container) {
      render();
      return;
    }
    local.root = container;
    local.mounted = true;
    bindEvents();
    render();
    loadData(true);
  }

  function onShow(ctx) {
    local.ctx = ctx || local.ctx;
    if (!local.mounted) {
      mount(local.ctx);
      return;
    }
    loadData(true);
  }

  function onProgress(data) {
    if (!data || data.source !== 'provisioning') return;
    const pct = Math.max(0, Math.min(100, Math.round(Number(data.percent) || 0)));
    const text = String(data.text || '');
    const status = String(data.status || 'running');
    const time = new Date().toISOString().slice(11, 19);

    local.progress.runId = data.runId ? String(data.runId) : local.progress.runId;
    local.progress.stepId = data.stepId ? String(data.stepId) : local.progress.stepId;
    local.progress.status = status;
    local.progress.percent = pct;
    local.progress.text = text;
    local.progress.events.push({ time, status, text: text || `${status} (${pct}%)` });
    if (local.progress.events.length > 40) {
      local.progress.events = local.progress.events.slice(-40);
    }
    patchProgressInPlace();
  }

  window.ITToolkitScreens = window.ITToolkitScreens || {};
  window.ITToolkitScreens.provisioning = {
    mount,
    onShow,
    onProgress,
  };
})();
