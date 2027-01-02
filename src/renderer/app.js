const RESTORE_POINT_ACTION_IDS = new Set([
  'net_reset',
  'wu_reset',
  'wmi_repair',
  'chkdsk_schedule',
  'clean_old_profiles',
  'clean_winold',
]);

const AI_PROFILES = [
  { id: 'ml', name: 'Machine Learning', preset: 'ai_lab_standard', env: 'ml_basic', desc: 'scikit-learn, pandas, XGBoost, LightGBM, JupyterLab.' },
  { id: 'dl_gpu', name: 'Deep Learning (GPU)', preset: 'ai_lab_gpu', env: 'dl_cuda', desc: 'PyTorch CUDA runtime, torchvision, torchaudio + NVIDIA tools.' },
  { id: 'dl_cpu', name: 'Deep Learning (CPU)', preset: 'ai_lab_standard', env: 'dl_cpu', desc: 'PyTorch CPU and TensorFlow without requiring an NVIDIA GPU.' },
  { id: 'ds', name: 'Data Science', preset: 'data_science', env: 'ml_basic', desc: 'Python ML stack plus R, RStudio, Orange, and KNIME.' },
  { id: 'nlp', name: 'NLP and LLMs', preset: 'llm_workshop', env: 'nlp', desc: 'Transformers, datasets, spaCy, sentence-transformers + Ollama/LM Studio.' },
  { id: 'cv', name: 'Computer Vision', preset: 'ai_lab_standard', env: 'cv', desc: 'OpenCV, Pillow, albumentations, PyTorch & torchvision (CPU).' },
];

const SCREEN_ORDER = ['dashboard', 'install', 'apps', 'diagnose', 'repair', 'disk_cleanup', 'cleanup', 'ai_lab', 'reports', 'logs', 'internals', 'storage', 'settings', 'network', 'troubleshoot', 'updates', 'hardware', 'provisioning', 'assets', 'recovery', 'fleet', 'advanced_diag'];

const state = {
  settings: null,
  isAdmin: false,
  internetUp: false,
  wingetAvailable: false,
  pendingReboot: false,
  activeScreen: 'dashboard',
  catalog: { apps: [], presets: [], userPresets: [], errors: {} },
  installedStatus: {},
  selectedCategory: 'ALL',
  selectedAppIds: new Set(),
  installQueueState: {},
  installRunning: false,
  inventory: [],
  appsFilter: 'ALL',
  selectedInventoryName: null,
  diagTests: [],
  diagFilter: 'ALL',
  selectedDiagId: null,
  cleanupTasks: [],
  diskCleanupSelected: new Set(),
  diskCleanupPreview: {},
  diskCleanupParams: {},
  diskCleanupLastFreed: 0,
  repairParams: {},
  activeAiTab: 'gpu',
  aiTabReqId: 0,
  activeInternalsTab: 'processes',
  intTabReqId: 0,
  intProcesses: [],
  intProcSearch: '',
  intProcSort: 'ram',
  intSelectedPid: null,
  intSelectedProcInfo: null,
  intLockPath: '',
  intLockData: null,
  intAutoruns: [],
  intAutorunsSearch: '',
  intAutorunsCat: 'ALL',
  intServices: [],
  intSvcSearch: '',
  intSvcFilter: 'ALL',
  intPolicies: [],
  intPolicySummary: '',
  activeStorageTab: 'space',
  stgTabReqId: 0,
  stgSpacePath: 'C:\\',
  stgSpaceData: null,
  stgDisksData: null,
  stgBitlockerData: null,
  stgVssShadows: [],
  stgVssSelectedId: '',
  stgVssSubPath: '',
  stgVssEntries: [],
  stgVssParent: null,
  actions: [],
  undoIds: [],
  integrity: { ok: true, hasManifest: true, mismatches: [], missing: [], extra: [], checkedCount: 0 },
  logs: [],
  auditEntries: [],
  logView: 'session',
  logFilter: 'ALL',
  terminalExpanded: false,
  bootVisible: true,
  metricsTimer: null,
  metricsInFlight: false,
  busyCount: 0,
  activeModalClose: null,
  identity: null,
};

const $ = (id) => document.getElementById(id);

const modalCloseStack = [];

function syncActiveModalClose() {
  state.activeModalClose = modalCloseStack.length ? modalCloseStack[modalCloseStack.length - 1] : null;
}

function pushModalClose(fn) {
  modalCloseStack.push(fn);
  syncActiveModalClose();
}

function popModalClose(fn) {
  const idx = modalCloseStack.lastIndexOf(fn);
  if (idx !== -1) modalCloseStack.splice(idx, 1);
  syncActiveModalClose();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function asciiBar(pct) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct || 0)));
  const filled = Math.round((clamped / 100) * 20);
  return `[${'█'.repeat(filled)}${'░'.repeat(20 - filled)}] ${clamped}%`;
}

function barTone(pct) {
  if (pct >= 90) return 'error';
  if (pct >= 70) return 'warn';
  return 'ok';
}

function formatDateYmd(raw) {
  if (!raw) return '-';
  const s = String(raw).trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (s.includes('T')) return s.slice(0, 16).replace('T', ' ');
  return s;
}

function showToast(message, kind = 'info', durationMs = 2800) {
  const wrap = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  wrap.appendChild(el);
  setTimeout(() => { el.remove(); }, durationMs);
}

function setBusy(delta, label = 'WORKING...') {
  state.busyCount = Math.max(0, state.busyCount + delta);
  $('busy-indicator').classList.toggle('hidden', state.busyCount === 0);
  if (label && delta > 0) $('busy-text').textContent = label;
}

function confirmAction(title, desc, cmd, runLabel = 'RUN', isDanger = false) {
  if (!isDanger && state.settings && state.settings.confirmBeforeAction === false) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    $('confirm-title').textContent = String(title).toUpperCase();
    $('confirm-desc').textContent = desc;
    $('confirm-cmd').textContent = cmd || '(no command preview)';
    const runBtn = $('confirm-run');
    runBtn.textContent = `[ ${runLabel} ]`;
    runBtn.className = `retro-btn ${isDanger ? 'danger' : 'primary'}`;
    $('confirm-modal').classList.remove('hidden');
    let done = false;
    const close = (ok) => {
      if (done) return;
      done = true;
      $('confirm-modal').classList.add('hidden');
      $('confirm-cancel').onclick = null;
      $('confirm-run').onclick = null;
      popModalClose(closeHandler);
      resolve(ok);
    };
    const closeHandler = () => close(false);
    pushModalClose(closeHandler);
    $('confirm-cancel').onclick = () => close(false);
    $('confirm-run').onclick = () => close(true);
    runBtn.focus();
  });
}

function openFormModal({ title, html, okLabel = 'OK', cancelLabel = 'CANCEL', hideCancel = false, onConfirm = null, onRender = null }) {
  return new Promise((resolve) => {
    $('form-modal-title').textContent = String(title).toUpperCase();
    $('form-modal-body').innerHTML = html;
    $('form-modal-ok').className = 'retro-btn primary';
    $('form-modal-ok').textContent = `[ ${okLabel} ]`;
    $('form-modal-cancel').textContent = `[ ${cancelLabel} ]`;
    $('form-modal-cancel').classList.toggle('hidden', hideCancel);
    $('form-modal').classList.remove('hidden');

    let done = false;
    const close = (val) => {
      if (done) return;
      done = true;
      $('form-modal').classList.add('hidden');
      $('form-modal-ok').onclick = null;
      $('form-modal-cancel').onclick = null;
      popModalClose(closeHandler);
      resolve(val);
    };
    const closeHandler = () => close(null);
    pushModalClose(closeHandler);
    $('form-modal-cancel').onclick = () => close(null);
    $('form-modal-ok').onclick = () => {
      if (onConfirm) {
        const result = onConfirm($('form-modal-body'));
        if (result === false) return;
        close(result);
      } else {
        close(true);
      }
    };

    if (onRender) {
      try {
        onRender($('form-modal-body'));
      } catch (err) {
        console.error('openFormModal onRender failed:', err);
        showToast(`Modal error: ${(err && err.message) || String(err)}`, 'error', 4500);
      }
    }

    if (!done) {
      const firstInput = $('form-modal-body').querySelector('input, select');
      if (firstInput) firstInput.focus();
      else $('form-modal-ok').focus();
    }
  });
}

function switchScreen(name) {
  const alreadyActive = state.activeScreen === name;
  state.activeScreen = name;
  if (!alreadyActive) {
    const content = $('content');
    if (content) content.scrollTop = 0;
  }
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.screen === name));
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === `screen-${name}`));
  if (name === 'dashboard') scheduleMetricsPoll(true);
  if (name === 'install') refreshInstalledStatus().then(renderInstallScreen);
  if (name === 'reports') renderReports();
  if (name === 'disk_cleanup') renderDiskCleanup();
  if (name === 'cleanup') refreshCleanup();
  if (name === 'ai_lab') loadAiTab(state.activeAiTab);
  if (name === 'internals') loadInternalsTab(state.activeInternalsTab);
  if (name === 'storage') loadStorageTab(state.activeStorageTab);
  if (window.ITToolkitScreens && window.ITToolkitScreens[name] && typeof window.ITToolkitScreens[name].onShow === 'function') {
    window.ITToolkitScreens[name].onShow(screenCtx, { alreadyActive });
  }
  if (name === 'logs' && state.logView === 'audit') loadAuditLog();
}

function applySettings(s) {
  state.settings = s;
  document.body.classList.toggle('theme-light', s.theme === 'light');
  document.documentElement.style.setProperty('--font-scale', String(s.fontScale || 1));
  $('scanlines').classList.toggle('hidden', !s.scanlines);
  $('offline-badge').classList.toggle('hidden', !s.offlineMode);
  updateSidebarCollapse();

  $('set-theme').value = s.theme;
  $('set-fontScale').value = String(s.fontScale);
  $('set-scanlines').checked = !!s.scanlines;
  $('set-bootAnimation').checked = !!s.bootAnimation;
  $('set-sidebarCollapsed').checked = !!s.sidebarCollapsed;
  $('set-confirmBeforeAction').checked = !!s.confirmBeforeAction;
  $('set-autoElevateOnStart').checked = s.autoElevateOnStart !== false;
  $('set-offlineMode').checked = !!s.offlineMode;
  $('set-defaultInstallScope').value = s.defaultInstallScope;
  $('set-installTimeoutSec').value = s.installTimeoutSec;
  $('set-logRetentionDays').value = s.logRetentionDays;
  $('set-labStandardPreset').value = s.labStandardPreset || 'ai_lab_standard';
  $('set-driverSourcePath').value = s.driverSourcePath || '';
  $('set-labName').value = s.labName || '';
  $('set-roomNumber').value = s.roomNumber || '';
  $('set-technicianName').value = s.technicianName || '';
}

function updateSidebarCollapse() {
  const collapsed = Boolean((state.settings && state.settings.sidebarCollapsed) || window.innerWidth < 1200);
  $('sidebar').classList.toggle('collapsed', collapsed);
  $('btn-sidebar-toggle').textContent = collapsed ? '>>' : '<< COLLAPSE';
}

function populatePresetSelects() {
  const allPresets = [...(state.catalog.presets || []), ...(state.catalog.userPresets || [])];
  const opts = '<option value="">-- Select Preset --</option>' +
    allPresets.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}${p.isUserPreset ? ' ★' : ''}</option>`).join('');
  $('install-preset-select').innerHTML = opts;
  $('dash-preset-select').innerHTML = '<option value="">-- Install Preset --</option>' +
    allPresets.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('');

  const builtIn = state.catalog.presets || [];
  const curPreset = (state.settings && state.settings.labStandardPreset) || 'ai_lab_standard';
  $('set-labStandardPreset').innerHTML = builtIn.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('');
  if (builtIn.some((p) => p.id === curPreset)) $('set-labStandardPreset').value = curPreset;
}

function formatBytesShort(bytes) {
  const n = Number(bytes || 0);
  if (n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function renderIntegrityUi() {
  const ig = state.integrity || { ok: false, hasManifest: false, mismatches: [], missing: [], extra: [], checkedCount: 0 };
  const banner = $('integrity-banner');
  const badge = $('integrity-status-badge');
  const summary = $('integrity-summary');
  const details = $('integrity-details');

  if (ig.ok) {
    banner.classList.add('hidden');
    badge.textContent = 'VERIFIED';
    badge.className = 'badge success';
    summary.textContent = `Verified ${ig.checkedCount} script & catalog files${ig.generatedAt ? ` (${formatDateYmd(ig.generatedAt)})` : ''}.`;
    details.classList.add('hidden');
    details.textContent = '';
  } else {
    const lines = [
      ...(ig.mismatches || []).map((f) => `MODIFIED: ${f}`),
      ...(ig.missing || []).map((f) => `MISSING: ${f}`),
      ...(ig.extra || []).map((f) => `UNTRACKED: ${f}`),
    ];
    banner.textContent = ig.hasManifest
      ? `INTEGRITY MISMATCH (${lines.length} issue(s)) — APPLY ACTIONS DISABLED (PREVIEW & DIAGNOSTICS AVAILABLE)`
      : 'INTEGRITY MANIFEST MISSING — APPLY ACTIONS DISABLED (PREVIEW & DIAGNOSTICS AVAILABLE)';
    banner.classList.remove('hidden');
    badge.textContent = ig.hasManifest ? 'MISMATCH' : 'MISSING';
    badge.className = 'badge error';
    summary.textContent = banner.textContent;
    details.classList.toggle('hidden', lines.length === 0);
    details.textContent = lines.join('\n');
  }
}

async function loadAuditLog() {
  try {
    state.auditEntries = await window.ittoolkit.logs.audit();
  } catch (_) {}
  renderAuditLog();
}

function renderAuditLog() {
  const q = ($('logs-search').value || '').trim().toLowerCase();
  const rows = (state.auditEntries || []).slice().reverse().filter((e) => {
    const lvlOk = state.logFilter === 'ALL'
      || (state.logFilter === 'ERROR' && (e.status === 'fail' || e.status === 'error'))
      || (state.logFilter === 'WARN' && (e.status === 'warn' || e.status === 'needs_admin'))
      || (state.logFilter === 'INFO' && e.status === 'ok');
    const txtOk = !q || JSON.stringify(e).toLowerCase().includes(q);
    return lvlOk && txtOk;
  });
  $('audit-count').textContent = `AUDIT JOURNAL (${rows.length})`;
  const tb = $('audit-tbody');
  if (!rows.length) {
    tb.innerHTML = '<tr><td colspan="7"><div class="empty-inline mono">No audit journal entries match the current filter.</div></td></tr>';
    return;
  }
  tb.innerHTML = rows.map((e) => {
    const bCls = e.status === 'ok' ? 'success' : (e.status === 'warn' || e.status === 'needs_admin') ? 'warning' : 'error';
    return `<tr>
      <td class="cell-mono">${escapeHtml(formatDateYmd(e.timestamp))}</td>
      <td class="cell-mono"><b>${escapeHtml(e.actionId)}</b></td>
      <td><span class="badge">${escapeHtml(e.mode)}</span></td>
      <td><span class="badge ${bCls}">${escapeHtml(String(e.status || '').toUpperCase())}</span></td>
      <td class="cell-mono">${escapeHtml(e.changedCount ?? 0)}</td>
      <td class="cell-mono">${escapeHtml(formatBytesShort(e.bytesFreed))}</td>
      <td class="cell-wrap">${escapeHtml(e.summary || '')}</td>
    </tr>`;
  }).join('');
}

/* --- LOGS & TERMINAL --- */
function renderLogs() {
  const q = ($('logs-search').value || '').trim().toLowerCase();
  const filtered = state.logs.filter((e) => {
    const lvlOk = state.logFilter === 'ALL' || e.level === state.logFilter;
    const txtOk = !q || String(e.line || '').toLowerCase().includes(q);
    return lvlOk && txtOk;
  });
  $('logs-count').textContent = `SESSION LOG (${filtered.length})`;
  const listEl = $('logs-list');
  if (!filtered.length) {
    listEl.innerHTML = '<div class="empty-inline mono">No log entries match the current filter.</div>';
  } else {
    listEl.innerHTML = filtered.map((e) => `<div class="log-line ${escapeHtml(e.level)}">${escapeHtml(e.line)}</div>`).join('');
    listEl.scrollTop = listEl.scrollHeight;
  }

  const termBody = $('terminal-body');
  const recent = state.logs.slice(-250);
  termBody.innerHTML = recent.map((e) => `<div class="log-line ${escapeHtml(e.level)}">${escapeHtml(e.line)}</div>`).join('');
  termBody.scrollTop = termBody.scrollHeight;
  $('terminal-count').textContent = `${state.logs.length} LINES`;
  if (state.logs.length > 0) $('terminal-last-line').textContent = state.logs[state.logs.length - 1].line;
  if (state.logView === 'audit') renderAuditLog();
}

function toggleTerminal() {
  state.terminalExpanded = !state.terminalExpanded;
  $('terminal-drawer').classList.toggle('expanded', state.terminalExpanded);
  document.body.classList.toggle('terminal-open', state.terminalExpanded);
  $('terminal-toggle-label').textContent = state.terminalExpanded ? 'v TERMINAL' : '> TERMINAL';
}

function hideBoot() {
  state.bootVisible = false;
  $('boot-screen').classList.add('hidden');
}

function addBootLine(text) {
  const div = document.createElement('div');
  div.className = 'boot-line';
  div.textContent = `> ${text}`;
  $('boot-lines').appendChild(div);
}

/* --- DASHBOARD --- */
function scheduleMetricsPoll(runNow = false) {
  if (state.metricsTimer) { clearTimeout(state.metricsTimer); state.metricsTimer = null; }
  const tick = async () => {
    if (state.activeScreen === 'dashboard' && !document.hidden && !state.metricsInFlight) {
      state.metricsInFlight = true;
      try { await refreshMetrics(); } finally { state.metricsInFlight = false; }
    }
    state.metricsTimer = setTimeout(tick, 3000);
  };
  if (runNow) tick();
  else state.metricsTimer = setTimeout(tick, 3000);
}

async function refreshMetrics() {
  const res = await window.ittoolkit.system.getMetrics();
  if (res.status !== 'ok' || !res.data) return;
  const d = res.data;

  const cpu = Number(d.cpuPct ?? 0);
  $('g-cpu-val').textContent = `${cpu}%`;
  $('g-cpu-bar').textContent = asciiBar(cpu);
  $('g-cpu-bar').className = `ascii-bar ${barTone(cpu)}`;
  $('g-cpu-led').className = `led ${cpu >= 90 ? 'error' : cpu >= 70 ? 'warning' : 'success'}`;

  const ram = Number(d.ramPct ?? 0);
  $('g-ram-val').textContent = `${ram}%`;
  $('g-ram-sub').textContent = `${d.ramUsedGb ?? '-'} / ${d.ramTotalGb ?? '-'} GB`;
  $('g-ram-bar').textContent = asciiBar(ram);
  $('g-ram-bar').className = `ascii-bar ${barTone(ram)}`;
  $('g-ram-led').className = `led ${ram >= 90 ? 'error' : ram >= 70 ? 'warning' : 'success'}`;

  const disk = Number(d.diskCUsedPct ?? 0);
  const cDrive = (d.drives || []).find((dr) => String(dr.device).toUpperCase() === 'C:');
  const diskTone = disk >= 95 ? 'error' : disk >= 85 ? 'warn' : 'ok';
  $('g-disk-val').textContent = `${disk}%`;
  $('g-disk-sub').textContent = cDrive ? `${cDrive.freeGb} GB free (${cDrive.freePct}%)` : `${d.diskCFreePct ?? '-'}% free`;
  $('g-disk-bar').textContent = asciiBar(disk);
  $('g-disk-bar').className = `ascii-bar ${diskTone}`;
  $('g-disk-led').className = `led ${diskTone === 'error' ? 'error' : diskTone === 'warn' ? 'warning' : 'success'}`;
  const diskTitle = (d.drives || []).map((dr) => `${dr.device} ${dr.freeGb}/${dr.sizeGb} GB free`).join(' | ');
  if (diskTitle) $('g-disk-sub').title = diskTitle;

  $('g-gpu-val').textContent = d.gpuName || 'Unknown GPU';
  $('g-gpu-sub').textContent = d.gpuVramGb ? `${d.gpuVramGb} GB VRAM` : 'Shared / Integrated';

  if (d.batteryPct !== null && d.batteryPct !== undefined) {
    $('dash-battery').textContent = `BAT ${d.batteryPct}%`;
    $('dash-battery').classList.remove('hidden');
  } else {
    $('dash-battery').classList.add('hidden');
  }
}

async function loadIdentity() {
  const body = $('identity-body');
  body.innerHTML = '<div class="mono muted">QUERYING SYSTEM...</div>';
  const res = await window.ittoolkit.system.getIdentity();
  if (res.status !== 'ok') {
    body.innerHTML = `<div class="mono" style="color: var(--error)">${escapeHtml((res.messages && res.messages[0]) || res.summary)}</div>`;
    return;
  }
  const d = res.data || {};
  state.identity = d;
  const pairs = [
    ['PC NAME', d.pcName],
    [d.partOfDomain ? 'DOMAIN' : 'WORKGROUP', d.domainOrWorkgroup],
    ['WINDOWS', `${d.osCaption || '-'} (Build ${d.osBuild || '-'})`],
    ['EDITION', d.osEdition],
    ['UPTIME', d.uptimeDays !== undefined ? `${d.uptimeDays} days` : '-'],
    ['MANUFACTURER', d.manufacturer],
    ['MODEL', d.model],
    ['SERIAL', d.serialNumber],
  ];
  body.innerHTML = `<div class="kv-grid">${pairs.map(([k, v]) => `<div><div class="kv-label">${escapeHtml(k)}</div><div class="kv-value mono">${escapeHtml(v || '-')}</div></div>`).join('')}</div>`;
}

function renderDashboardScan(scan) {
  if (!scan) return;
  const sc = Number(scan.healthScore ?? 0);
  const label = sc >= 85 ? 'GOOD' : sc >= 60 ? 'FAIR' : 'POOR';
  const cls = sc >= 85 ? 'ok' : sc >= 60 ? 'warn' : 'error';
  const badgeCls = sc >= 85 ? 'success' : sc >= 60 ? 'warning' : 'error';
  $('dash-score').textContent = String(sc);
  $('dash-score').className = `score-big ${cls}`;
  $('dash-score-label').textContent = `LAST SCAN: ${formatDateYmd(scan.scannedAt)}`;
  $('dash-score-badge').textContent = label;
  $('dash-score-badge').className = `badge ${badgeCls}`;

  const alerts = (scan.tests || [])
    .filter((t) => t.status === 'fail' || t.status === 'warn')
    .sort((a, b) => (a.status === 'fail' && b.status !== 'fail' ? -1 : b.status === 'fail' && a.status !== 'fail' ? 1 : 0))
    .slice(0, 8);
  $('dash-alerts-count').textContent = String(alerts.length);
  $('dash-alerts-count').className = `badge ${alerts.some((a) => a.status === 'fail') ? 'error' : alerts.length ? 'warning' : 'success'}`;

  const box = $('dash-alerts');
  if (!alerts.length) {
    box.innerHTML = '<div class="empty-inline mono" style="color: var(--success);">All diagnostic checks passed.</div>';
    return;
  }
  box.innerHTML = alerts.map((a) => `
    <div class="alert-item" data-jump-diag="${escapeHtml(a.id)}">
      <span class="badge ${a.status === 'fail' ? 'error' : 'warning'}">${escapeHtml(a.status.toUpperCase())}</span>
      <div class="alert-item-main">
        <div class="alert-item-title">${escapeHtml(a.category)} / ${escapeHtml(a.name)}</div>
        <div class="alert-item-sum mono">${escapeHtml(a.summary)}</div>
      </div>
      <span class="mono muted">&gt;</span>
    </div>`).join('');
  box.querySelectorAll('[data-jump-diag]').forEach((el) => {
    el.onclick = () => {
      state.selectedDiagId = el.dataset.jumpDiag;
      switchScreen('diagnose');
      renderDiagTests();
    };
  });
}

/* --- INSTALL SCREEN --- */
async function refreshInstalledStatus() {
  try {
    state.installedStatus = await window.ittoolkit.installer.getInstalledStatus();
  } catch (_) {}
}

function getAppMethodInfo(app) {
  if (!app.installers || app.installers.length === 0) return { label: 'MANUAL', badge: '', blocked: true, isManual: true };
  const first = app.installers[0];
  const m = String(first.method || '').toLowerCase();
  if ((m === 'winget' || m === 'url') && state.settings && state.settings.offlineMode) {
    return { label: 'OFFLINE MODE', badge: 'warning', blocked: true };
  }
  if ((m === 'winget' || m === 'url') && !state.internetUp) {
    return { label: 'NO INTERNET', badge: 'error', blocked: true };
  }
  if (m === 'winget' && !state.wingetAvailable) {
    return { label: 'NO WINGET', badge: 'error', blocked: true };
  }
  if (app.needsAdmin && !state.isAdmin) {
    return { label: `${m.toUpperCase()} · ADMIN`, badge: 'warning', blocked: false, needsElevate: true };
  }
  return { label: m.toUpperCase(), badge: m === 'offline' || m === 'portable' ? 'success' : 'primary', blocked: false };
}

function selectionNeedsAdmin(ids = []) {
  const byId = new Map((state.catalog.apps || []).map((a) => [a.id, a]));
  const visited = new Set();
  const check = (id) => {
    if (visited.has(id)) return false;
    visited.add(id);
    const app = byId.get(id);
    if (!app) return false;
    if (app.needsAdmin) return true;
    if (Array.isArray(app.installers) && app.installers.some((inst) => String(inst.scope || '').toLowerCase() === 'machine')) {
      return true;
    }
    if (Array.isArray(app.requires) && app.requires.some((reqId) => check(reqId))) {
      return true;
    }
    return false;
  };
  return ids.some((id) => check(id));
}

function getFilteredInstallApps() {
  const q = ($('install-search').value || '').trim().toLowerCase();
  return (state.catalog.apps || []).filter((a) =>
    (state.selectedCategory === 'ALL' || a.category === state.selectedCategory) &&
    (!q || a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q) || (a.description || '').toLowerCase().includes(q))
  );
}

function renderInstallScreen() {
  const apps = state.catalog.apps || [];
  const cats = ['ALL', ...new Set(apps.map((a) => a.category))];
  const catList = $('cat-list');
  catList.innerHTML = cats.map((c) => {
    const count = c === 'ALL' ? apps.length : apps.filter((a) => a.category === c).length;
    return `<button class="retro-btn compact cat-btn ${state.selectedCategory === c ? 'primary' : ''}" data-cat="${escapeHtml(c)}"><span>${escapeHtml(c)}</span><span>${count}</span></button>`;
  }).join('');
  catList.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.onclick = () => { state.selectedCategory = btn.dataset.cat; renderInstallScreen(); };
  });

  const filtered = getFilteredInstallApps();
  $('install-catalog-title').textContent = `CATALOG (${filtered.length})`;
  const listEl = $('install-apps-list');

  if (!filtered.length) {
    listEl.innerHTML = '<div class="empty-state"><h2>NO DATA</h2><p>No catalog apps match the selected category or search.</p></div>';
  } else {
    listEl.innerHTML = '';
    for (const a of filtered) {
      const mInfo = getAppMethodInfo(a);
      const instStatus = state.installedStatus[a.id] || 'NOT INSTALLED';
      const stClass = instStatus === 'INSTALLED' ? 'success' : instStatus === 'BROKEN' ? 'error' : '';
      const row = document.createElement('div');
      row.className = 'app-row';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.disabled = mInfo.blocked || state.installRunning;
      cb.checked = state.selectedAppIds.has(a.id);
      cb.onchange = () => {
        if (cb.checked) state.selectedAppIds.add(a.id);
        else state.selectedAppIds.delete(a.id);
        renderSelectedQueue();
      };
      row.appendChild(cb);

      const info = document.createElement('div');
      info.className = 'app-row-info';
      const reqTag = (a.requires && a.requires.length) ? `<span class="badge info" title="Requires ${escapeHtml(a.requires.join(', '))}">REQ: ${escapeHtml(a.requires.join(','))}</span>` : '';
      info.innerHTML = `<div class="app-row-name">${escapeHtml(a.name)} ${reqTag}</div><div class="app-row-desc">${escapeHtml(a.description || '')}</div>`;
      row.appendChild(info);

      const badges = document.createElement('div');
      badges.className = 'app-row-badges';
      if (mInfo.isManual && a.manualSteps) {
        const sb = document.createElement('button');
        sb.className = 'retro-btn compact';
        sb.textContent = '[ STEPS ]';
        sb.onclick = () => openFormModal({
          title: `${a.name} — Manual Setup`,
          html: `<div class="cmd-box mono">${escapeHtml(a.manualSteps)}</div>`,
          okLabel: 'CLOSE',
          hideCancel: true,
        });
        badges.appendChild(sb);
      }
      const bStatus = document.createElement('span');
      bStatus.className = `badge ${stClass}`;
      bStatus.textContent = instStatus;
      badges.appendChild(bStatus);

      const bMethod = document.createElement('span');
      bMethod.className = `badge ${mInfo.badge}`;
      bMethod.textContent = mInfo.label;
      badges.appendChild(bMethod);

      row.appendChild(badges);
      listEl.appendChild(row);
    }
  }
  renderSelectedQueue();
}

function renderSelectedQueue() {
  const el = $('install-selected-list');
  const ids = [...state.selectedAppIds];
  $('install-sel-count').textContent = `${ids.length} SELECTED`;
  const runBtn = $('btn-install-run');
  if (runBtn) {
    runBtn.textContent = (!state.isAdmin && selectionNeedsAdmin(ids))
      ? '[ ELEVATE & INSTALL SELECTED ]'
      : '[ INSTALL SELECTED ]';
  }
  if (!ids.length) {
    el.innerHTML = '<div class="empty-inline mono">Select apps or a preset to queue installs.</div>';
    return;
  }
  const byId = new Map((state.catalog.apps || []).map((a) => [a.id, a]));
  el.innerHTML = ids.map((id) => {
    const app = byId.get(id);
    const name = app ? app.name : id;
    const qs = state.installQueueState[id];
    const pct = qs ? qs.percent : 0;
    const status = qs ? qs.status : 'queued';
    const text = qs ? qs.text : 'Waiting...';
    const bCls = status === 'done' ? 'success' : status === 'failed' ? 'error' : status === 'warn' || status === 'cancelled' ? 'warning' : status === 'running' ? 'primary' : '';
    return `
      <div class="queue-item" id="q-${escapeHtml(id)}">
        <div class="queue-item-top">
          <b>${escapeHtml(name)}</b>
          <span class="badge ${bCls}">${escapeHtml(status.toUpperCase())}</span>
        </div>
        ${qs ? `<div class="ascii-bar ${status === 'done' ? 'ok' : status === 'failed' ? 'error' : ''}">${asciiBar(pct)}</div>` : ''}
        <div class="queue-item-msg">${escapeHtml(text)}</div>
      </div>`;
  }).join('');
}

/* --- APPS INVENTORY --- */
function updateAppsFilterCounts() {
  const all = state.inventory;
  const counts = {
    ALL: all.length,
    HEALTHY: all.filter((a) => a.health === 'HEALTHY').length,
    WARNING: all.filter((a) => a.health === 'WARNING').length,
    BROKEN: all.filter((a) => a.health === 'BROKEN').length,
    OUTDATED: all.filter((a) => a.outdated).length,
    UNKNOWN: all.filter((a) => !a.health || a.health === 'UNKNOWN').length,
  };
  document.querySelectorAll('[data-apps-filter]').forEach((b) => {
    const f = b.dataset.appsFilter;
    b.textContent = `${f} (${counts[f] ?? 0})`;
    b.classList.toggle('primary', state.appsFilter === f);
  });
}

function getFilteredInventory() {
  const q = ($('apps-search').value || '').trim().toLowerCase();
  return state.inventory.filter((a) => {
    const matchText = !q || String(a.name || '').toLowerCase().includes(q) || String(a.publisher || '').toLowerCase().includes(q);
    if (!matchText) return false;
    if (state.appsFilter === 'ALL') return true;
    if (state.appsFilter === 'OUTDATED') return Boolean(a.outdated);
    if (state.appsFilter === 'UNKNOWN') return !a.health || a.health === 'UNKNOWN';
    return a.health === state.appsFilter;
  });
}

function renderAppsTable() {
  updateAppsFilterCounts();
  const filtered = getFilteredInventory();
  $('apps-count').textContent = `INVENTORY (${filtered.length})`;
  const tb = $('apps-tbody');

  if (!state.inventory.length) {
    tb.innerHTML = '<tr><td colspan="7"><div class="empty-inline mono">Click [ SCAN INVENTORY ] to list installed software.</div></td></tr>';
    return;
  }
  if (!filtered.length) {
    tb.innerHTML = '<tr><td colspan="7"><div class="empty-inline mono">No installed apps match the current filter.</div></td></tr>';
    return;
  }
  tb.innerHTML = '';
  for (const a of filtered.slice(0, 300)) {
    const health = a.health || 'UNKNOWN';
    const ledCls = health === 'HEALTHY' ? 'success' : health === 'WARNING' ? 'warning' : health === 'BROKEN' ? 'error' : '';
    const tr = document.createElement('tr');
    tr.className = `clickable ${state.selectedInventoryName === a.name ? 'selected' : ''}`;
    tr.innerHTML = `
      <td><b>${escapeHtml(a.name)}</b>${a.catalogId ? ` <span class="badge info">CAT</span>` : ''}${a.outdated ? ` <span class="badge warning">OUTDATED</span>` : ''}</td>
      <td class="cell-mono">${escapeHtml(a.version || '-')}</td>
      <td>${escapeHtml(a.publisher || '-')}</td>
      <td class="cell-mono">${escapeHtml(formatDateYmd(a.installDate))}</td>
      <td><span class="badge">${escapeHtml(a.source)}</span></td>
      <td class="cell-mono"><span class="led ${ledCls}" style="margin-right:6px;"></span>${escapeHtml(health)}</td>
      <td><button class="retro-btn compact">[ CHECK ]</button></td>`;
    tr.onclick = () => {
      state.selectedInventoryName = a.name;
      renderAppsTable();
      renderAppDetail(a);
    };
    tr.querySelector('button').onclick = async (ev) => {
      ev.stopPropagation();
      ev.target.disabled = true;
      ev.target.textContent = '[ ... ]';
      await runSingleAppHealthCheck(a);
      state.selectedInventoryName = a.name;
      renderAppsTable();
      renderAppDetail(a);
    };
    tb.appendChild(tr);
  }
}

async function runSingleAppHealthCheck(appObj) {
  setBusy(1, `CHECKING ${appObj.name}`);
  try {
    const res = await window.ittoolkit.apps.checkHealth(appObj, state.internetUp);
    const d = res.data || {};
    appObj.health = d.health || 'UNKNOWN';
    appObj.checks = Array.isArray(d.checks) ? d.checks : [];
    appObj.fix = d.fix || 'none';
    appObj.outdated = appObj.checks.some((c) => c.type === 'outdated' && c.status === 'WARN');
    return res;
  } finally {
    setBusy(-1);
  }
}

function renderAppDetail(appObj) {
  const card = $('app-health-detail');
  if (!appObj) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  const health = appObj.health || 'UNKNOWN';
  const bCls = health === 'HEALTHY' ? 'success' : health === 'WARNING' ? 'warning' : health === 'BROKEN' ? 'error' : '';
  $('app-detail-title').textContent = `${appObj.name} — ${health}`;

  const checks = Array.isArray(appObj.checks) ? appObj.checks : [];
  const checksHtml = checks.length
    ? checks.map((c) => `
      <div class="check-item">
        <span class="badge ${c.status === 'PASS' ? 'success' : c.status === 'WARN' ? 'warning' : 'error'}">${escapeHtml(c.status)}</span>
        <div>
          <b class="mono">${escapeHtml(c.type)}</b>
          <div class="muted">${escapeHtml(c.message)}</div>
        </div>
      </div>`).join('')
    : '<div class="empty-inline mono">No health checks run for this app yet. Click [ CHECK HEALTH ].</div>';

  const folderPath = appObj.installLocation || (appObj.displayIcon ? String(appObj.displayIcon).split(',')[0].replace(/^"+|"+$/g, '').replace(/\\[^\\]+$/, '') : '');
  const canFix = Boolean(appObj.catalogId);
  const canUninstall = Boolean((appObj.wingetId && !appObj.wingetIdTruncated) || appObj.quietUninstall || appObj.uninstallString);

  const body = $('app-detail-body');
  body.innerHTML = `
    <div class="kv-grid" style="margin-bottom:12px;">
      <div><div class="kv-label">Status</div><div><span class="badge ${bCls}">${escapeHtml(health)}</span></div></div>
      <div><div class="kv-label">Version</div><div class="kv-value mono">${escapeHtml(appObj.version || '-')}</div></div>
      <div><div class="kv-label">Catalog ID</div><div class="kv-value mono">${escapeHtml(appObj.catalogId || '(not in catalog)')}</div></div>
      <div><div class="kv-label">Winget ID</div><div class="kv-value mono">${escapeHtml(appObj.wingetId || '-')}</div></div>
      <div><div class="kv-label">Install Path</div><div class="kv-value mono">${escapeHtml(folderPath || '-')}</div></div>
    </div>
    <div class="inline-actions" style="margin-bottom:12px;">
      <button id="act-app-check" class="retro-btn primary compact">[ CHECK HEALTH ]</button>
      <button id="act-app-fix" class="retro-btn compact" ${canFix ? '' : 'disabled'}>[ FIX ]</button>
      <button id="act-app-repair" class="retro-btn compact" ${(canFix || /msiexec/i.test(appObj.uninstallString || '')) ? '' : 'disabled'}>[ REPAIR ]</button>
      <button id="act-app-open" class="retro-btn compact" ${folderPath ? '' : 'disabled'}>[ OPEN FOLDER ]</button>
      <button id="act-app-uninstall" class="retro-btn danger compact" ${canUninstall ? '' : 'disabled'}>[ UNINSTALL ]</button>
    </div>
    <div id="app-checks-list">${checksHtml}</div>`;

  $('act-app-check').onclick = async () => {
    await runSingleAppHealthCheck(appObj);
    renderAppsTable();
    renderAppDetail(appObj);
  };
  $('act-app-fix').onclick = async () => {
    const ok = await confirmAction(`Fix ${appObj.name}`, `Run catalog fix rule (${appObj.fix || 'reinstall'}).`, `fixApp(${appObj.catalogId})`);
    if (!ok) return;
    setBusy(1, `FIXING ${appObj.name}`);
    let res;
    try {
      res = await window.ittoolkit.apps.fix(appObj, { isAdmin: state.isAdmin, internetUp: state.internetUp, wingetAvailable: state.wingetAvailable });
    } finally {
      setBusy(-1);
    }
    showToast(res.summary, res.status === 'ok' ? 'success' : 'error');
    if (res.status === 'ok') await runSingleAppHealthCheck(appObj);
    renderAppsTable();
    renderAppDetail(appObj);
  };
  $('act-app-repair').onclick = async () => {
    const ok = await confirmAction(`Repair ${appObj.name}`, 'Attempt MSI repair or reinstall from catalog.', `repairApp(${appObj.name})`);
    if (!ok) return;
    setBusy(1, `REPAIRING ${appObj.name}`);
    let res;
    try {
      res = await window.ittoolkit.apps.repair(appObj, { isAdmin: state.isAdmin, internetUp: state.internetUp, wingetAvailable: state.wingetAvailable });
    } finally {
      setBusy(-1);
    }
    showToast(res.summary, res.status === 'ok' ? 'success' : 'error');
  };
  $('act-app-open').onclick = () => {
    if (folderPath) window.ittoolkit.system.openPath(folderPath);
  };
  $('act-app-uninstall').onclick = async () => {
    const ok = await confirmAction(`Uninstall ${appObj.name}`, 'Remove this application from the PC.', appObj.wingetId || appObj.quietUninstall || appObj.uninstallString, 'UNINSTALL', true);
    if (!ok) return;
    setBusy(1, `UNINSTALLING ${appObj.name}`);
    let res;
    try {
      res = await window.ittoolkit.apps.uninstall(appObj);
    } finally {
      setBusy(-1);
    }
    showToast(res.summary, res.status === 'ok' ? 'success' : 'error');
    if (res.status === 'ok') {
      state.inventory = state.inventory.filter((x) => x.name !== appObj.name);
      state.selectedInventoryName = null;
      renderAppsTable();
      renderAppDetail(null);
    }
  };
}

/* --- DIAGNOSE --- */
function updateDiagFilterCounts() {
  const all = state.diagTests;
  const counts = {
    ALL: all.length,
    fail: all.filter((t) => t.status === 'fail').length,
    warn: all.filter((t) => t.status === 'warn').length,
    ok: all.filter((t) => t.status === 'ok').length,
    needs_admin: all.filter((t) => t.status === 'needs_admin' || t.status === 'unsupported').length,
  };
  const labels = { ALL: 'ALL', fail: 'FAIL', warn: 'WARN', ok: 'OK', needs_admin: 'ADMIN' };
  document.querySelectorAll('[data-diag-filter]').forEach((b) => {
    const f = b.dataset.diagFilter;
    b.textContent = `${labels[f]} (${counts[f] ?? 0})`;
    b.classList.toggle('primary', state.diagFilter === f);
  });
}

function getScriptForCategory(cat) {
  const map = {
    Hardware: 'diag_hardware.ps1',
    Storage: 'diag_storage.ps1',
    Memory: 'diag_memory.ps1',
    Drivers: 'diag_drivers.ps1',
    Windows: 'diag_windows.ps1',
    Events: 'diag_events.ps1',
    Startup: 'diag_startup.ps1',
    Security: 'diag_security.ps1',
    Network: 'diag_network.ps1',
    Peripherals: 'diag_peripherals.ps1',
    Lab: 'diag_lab.ps1',
    Domain: 'diag_domain.ps1',
  };
  return map[cat] || '';
}

function mergeDiagResults(incoming = []) {
  const byId = new Map(state.diagTests.map((t) => [t.id, t]));
  for (const t of incoming) byId.set(t.id, t);
  state.diagTests = [...byId.values()];
}

function renderDiagTests() {
  updateDiagFilterCounts();
  const filtered = state.diagTests.filter((t) => {
    if (state.diagFilter === 'ALL') return true;
    if (state.diagFilter === 'needs_admin') return t.status === 'needs_admin' || t.status === 'unsupported';
    return t.status === state.diagFilter;
  });

  $('diag-header').textContent = `TESTS (${filtered.length})`;
  const container = $('diag-groups');
  if (!state.diagTests.length) {
    container.innerHTML = '<div class="empty-state"><h2>NO DATA</h2><p>Click [ DOMAIN &amp; UAC CHECK ], [ GPU &amp; DRIVERS CHECK ], or [ RUN ALL ] to execute diagnostics.</p></div>';
    return;
  }
  if (!filtered.length) {
    container.innerHTML = '<div class="empty-inline mono">No tests match this filter.</div>';
    return;
  }

  const groups = new Map();
  for (const t of filtered) {
    const cat = t.category || 'Other';
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(t);
  }

  container.innerHTML = '';
  for (const [cat, items] of groups.entries()) {
    const hdr = document.createElement('div');
    hdr.className = 'diag-cat-title';
    hdr.textContent = `${cat} (${items.length})`;
    container.appendChild(hdr);

    for (const t of items) {
      const ledClass = t.status === 'ok' ? 'success' : t.status === 'warn' ? 'warning' : t.status === 'fail' ? 'error' : t.status === 'needs_admin' ? 'info' : '';
      const row = document.createElement('div');
      row.className = `diag-row ${state.selectedDiagId === t.id ? 'selected' : ''}`;
      row.innerHTML = `
        <span class="led ${ledClass}"></span>
        <span class="diag-row-name">${escapeHtml(t.name)}</span>
        <span class="diag-row-sum mono">${escapeHtml(t.summary)}</span>
        <button class="retro-btn compact">[ RUN ]</button>`;
      row.onclick = () => {
        state.selectedDiagId = t.id;
        renderDiagTests();
        renderDiagDetail(t);
      };
      row.querySelector('button').onclick = async (ev) => {
        ev.stopPropagation();
        const script = getScriptForCategory(t.category);
        if (!script) return;
        ev.target.disabled = true;
        ev.target.textContent = '[ ... ]';
        setBusy(1, `RUNNING ${t.id}`);
        let res;
        try {
          res = await window.ittoolkit.diagnose.runOne(script, t.id);
        } finally {
          setBusy(-1);
          ev.target.disabled = false;
          ev.target.textContent = '[ RUN ]';
        }
        if (res && res.data && Array.isArray(res.data.tests)) {
          mergeDiagResults(res.data.tests);
          state.selectedDiagId = t.id;
          renderDiagTests();
          renderDiagDetail(res.data.tests[0]);
        }
      };
      container.appendChild(row);
    }
  }

  if (state.selectedDiagId) {
    const sel = state.diagTests.find((t) => t.id === state.selectedDiagId);
    if (sel) renderDiagDetail(sel);
  }
}

function linkifyText(raw) {
  const escaped = escapeHtml(raw);
  return escaped.replace(/(https?:\/\/[^\s<>"'()]+)/g, (match) => {
    let url = match;
    let trail = '';
    while (url.length > 0 && /[.,;:]$/.test(url)) {
      trail = url.slice(-1) + trail;
      url = url.slice(0, -1);
    }
    return `<a href="#" class="ext-link" data-ext-url="${url}">${url}</a>${trail}`;
  });
}

document.addEventListener('click', (e) => {
  const a = e.target && e.target.closest ? e.target.closest('a.ext-link') : null;
  if (!a) return;
  e.preventDefault();
  const url = a.dataset.extUrl;
  if (url && window.ittoolkit && window.ittoolkit.system && window.ittoolkit.system.openExternal) {
    window.ittoolkit.system.openExternal(url);
  }
});

function renderDiagDetail(t) {
  const card = $('diag-detail');
  if (!t) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  $('diag-detail-title').textContent = `${t.category} / ${t.name} (${String(t.status || '').toUpperCase()})`;

  const dataEntries = Object.entries(t.data || {});
  const dataHtml = dataEntries.length
    ? `<table class="retro-table" style="margin-bottom:10px;"><thead><tr><th>Key</th><th>Value</th></tr></thead><tbody>${
      dataEntries.map(([k, v]) => `<tr><td class="cell-mono muted">${escapeHtml(k)}</td><td class="cell-mono cell-wrap">${escapeHtml(typeof v === 'object' ? JSON.stringify(v) : v)}</td></tr>`).join('')
    }</tbody></table>`
    : '<div class="muted mono" style="margin-bottom:10px;">No structured fields returned.</div>';

  const msgs = Array.isArray(t.messages) ? t.messages : [];
  const msgsHtml = msgs.length
    ? `<div class="kv-label" style="margin-top:6px;">Messages</div><div class="pre-box">${msgs.map((m) => `• ${linkifyText(m)}`).join('\n')}</div>`
    : '';

  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  const showDomainSolver = ['dom_dc_reach', 'dom_trust', 'dom_time_skew', 'dom_local_admins'].includes(t.id)
    && (t.status === 'fail' || t.status === 'warn');
  const showEnableLocal = t.id === 'dom_local_admins' && (
    (t.data && Array.isArray(t.data.disabled) && t.data.disabled.length > 0) ||
    (t.data && Array.isArray(t.data.enabled) && t.data.enabled.length === 0)
  );
  const localActionHtml = (showDomainSolver || showEnableLocal)
    ? `<div class="inline-actions" style="margin-top:10px;">
        ${showDomainSolver ? '<button id="btn-diag-domain-solver" class="retro-btn primary compact">[ OPEN DOMAIN SOLVER ]</button>' : ''}
        ${showEnableLocal ? '<button id="btn-diag-enable-local" class="retro-btn compact" ' + (integrityBlocked ? 'disabled' : '') + '>[ ENABLE EXISTING LOCAL ACCOUNT ]</button>' : ''}
      </div>`
    : '';

  $('diag-detail-body').innerHTML = dataHtml + msgsHtml + localActionHtml;
  const dsBtn = $('btn-diag-domain-solver');
  if (dsBtn) dsBtn.onclick = () => openUacRescueModal();
  const enBtn = $('btn-diag-enable-local');
  if (enBtn) enBtn.onclick = () => openEnableLocalAdminModal();
}

/* --- REPAIR (manifest-driven from catalog/actions.json) --- */
function renderRepairs() {
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  const repairActions = (state.actions || []).filter((a) => a.category === 'repair');
  $('repair-admin-hint').classList.toggle('hidden', state.isAdmin && !integrityBlocked);
  if (integrityBlocked) {
    $('repair-admin-hint').textContent = 'INTEGRITY CHECK FAILED — APPLY DISABLED';
    $('repair-admin-hint').className = 'badge error';
  } else if (!state.isAdmin) {
    $('repair-admin-hint').textContent = 'ADMIN ACTIONS LOCKED — ELEVATE TO UNLOCK';
    $('repair-admin-hint').className = 'badge warning';
  }

  const grid = $('repair-grid');
  grid.innerHTML = '';
  if (!repairActions.length) {
    grid.innerHTML = '<div class="empty-state"><h2>NO DATA</h2><p>No repair actions loaded from catalog/actions.json.</p></div>';
    return;
  }

  for (const r of repairActions) {
    const locked = (r.needsAdmin && !state.isAdmin) || integrityBlocked;
    const runLocked = (r.id === 'enable_local_admin') ? integrityBlocked : locked;
    const isRestorePoint = RESTORE_POINT_ACTION_IDS.has(r.id);
    const hasUndo = Boolean(r.supportsUndo && (state.undoIds || []).includes(r.id));
    const riskCls = r.risk === 'safe' ? 'success' : r.risk === 'destructive' ? 'error' : 'warning';
    const cmdText = r.commandPreview || `${r.script}${r.supportsPreview ? ' -Mode Apply' : ` -Action ${r.id}`}`;

    const visibleParams = (r.params || []).filter((p) => !p.modalOnly);
    const hasParams = visibleParams.length > 0;
    const paramsHtml = hasParams
      ? `<div class="cleanup-param-row">${visibleParams.map((p) => {
        const cur = getRepairParamValue(r, p);
        if (p.type === 'boolean') {
          return `<label><input type="checkbox" data-rep-param="${escapeHtml(r.id)}:${escapeHtml(p.name)}" ${cur === true || cur === 'true' ? 'checked' : ''} /> ${escapeHtml(p.label || p.name)}</label>`;
        }
        if (p.type === 'string') {
          return `<label>${escapeHtml(p.label || p.name)} <input type="text" data-rep-type="string" data-rep-param="${escapeHtml(r.id)}:${escapeHtml(p.name)}" value="${escapeHtml(cur)}" /></label>`;
        }
        return `<label>${escapeHtml(p.label || p.name)} <input type="number" data-rep-param="${escapeHtml(r.id)}:${escapeHtml(p.name)}" value="${escapeHtml(cur)}" /></label>`;
      }).join('')}</div>`
      : '';

    const card = document.createElement('div');
    card.className = 'retro-card repair-card';
    card.innerHTML = `
      <div class="retro-card-header">
        <h3>${escapeHtml(r.name)}</h3>
        <div class="inline-actions">
          <span class="badge ${riskCls}">${escapeHtml(String(r.risk || 'caution').toUpperCase())}</span>
          ${isRestorePoint ? '<span class="badge info" title="Creates restore point first">RP</span>' : ''}
          ${r.needsAdmin ? `<span class="badge ${r.needsAdmin && !state.isAdmin ? 'warning' : 'success'}">ADMIN</span>` : ''}
        </div>
      </div>
      <div class="retro-card-body">
        <p class="repair-desc">${escapeHtml(r.description)}</p>
        <div class="repair-cmd mono">${escapeHtml(cmdText)}</div>
        ${paramsHtml}
        <div class="inline-actions">
          ${r.supportsPreview ? '<button class="retro-btn compact" data-rep-mode="Preview">[ PREVIEW ]</button>' : ''}
          <button class="retro-btn primary compact" data-rep-mode="Apply" ${runLocked ? 'disabled' : ''}>[ RUN ]</button>
          ${(r.id === 'repair_domain_trust' || r.id === 'time_sync') && !state.isAdmin && !integrityBlocked ? '<button class="retro-btn compact" data-uac-rescue="1">[ FIX WITHOUT UAC ]</button>' : ''}
          ${hasUndo ? `<button class="retro-btn compact" data-rep-mode="Undo" ${locked ? 'disabled' : ''}>[ UNDO ]</button>` : ''}
          <span class="badge hidden" id="rep-badge-${escapeHtml(r.id)}"></span>
        </div>
        <div class="repair-out mono hidden" id="rep-out-${escapeHtml(r.id)}"></div>
      </div>`;

    card.querySelectorAll('[data-rep-param]').forEach((el) => {
      const [aid, pname] = el.dataset.repParam.split(':');
      el.onchange = () => {
        if (!state.repairParams[aid]) state.repairParams[aid] = {};
        if (el.type === 'checkbox') state.repairParams[aid][pname] = el.checked;
        else if (el.dataset.repType === 'string' || el.type === 'text') state.repairParams[aid][pname] = el.value;
        else state.repairParams[aid][pname] = Number(el.value);
      };
    });

    const handleAction = async (mode) => {
      const params = getActionParams(r, state.repairParams[r.id]);
      let runParams = params;
      let credPayload = null;
      if (mode === 'Apply' && r.id === 'domain_fix_toolkit') {
        await openUacRescueModal();
        return;
      }
      if (mode === 'Apply' && r.id === 'enable_local_admin') {
        const res = await openEnableLocalAdminModal();
        if (!res) return;
        const outEl = $(`rep-out-${r.id}`);
        const badgeEl = $(`rep-badge-${r.id}`);
        if (outEl && badgeEl) {
          outEl.classList.remove('hidden');
          badgeEl.classList.remove('hidden');
          badgeEl.className = `badge ${res.status === 'ok' ? 'success' : res.status === 'warn' ? 'warning' : 'error'}`;
          badgeEl.textContent = `APPLY: ${String(res.status || 'done').toUpperCase()}`;
          const lines = [res.summary];
          if (Array.isArray(res.changed) && res.changed.length > 0) {
            lines.push(...res.changed.map((c) => `• [${c.type}] ${c.target} -> ${c.after}`));
          }
          if (Array.isArray(res.messages) && res.messages.length > 0) lines.push(...res.messages);
          outEl.innerHTML = linkifyText(lines.filter(Boolean).join('\n'));
        }
        return;
      }
      if (mode === 'Apply' && r.requiresCredentials) {
        setBusy(1, `PREVIEW: ${r.id}`);
        let prevRes = null;
        try {
          prevRes = await window.ittoolkit.actions.run(r.id, 'Preview', params);
        } finally {
          setBusy(-1);
        }
        const pd = (prevRes && prevRes.data) || {};
        const partOfDomain = Boolean(pd.partOfDomain);
        const defaultDomain = partOfDomain
          ? (pd.domain || (state.identity && state.identity.partOfDomain ? state.identity.domainOrWorkgroup : ''))
          : (pd.savedDomain || params.TargetDomain || '');
        const localAdmins = Array.isArray(pd.enabledLocalAdmins) ? pd.enabledLocalAdmins : [];
        const fallbackOn = params.AllowFallbackUnjoin === true || params.AllowFallbackUnjoin === 'true';

        let modeSummary = partOfDomain
          ? `Domain-Joined: <b>${escapeHtml(defaultDomain || 'unknown')}</b> &rarr; 0-reboot in-place repair`
          : 'Workgroup &rarr; Join / Rejoin Domain (reboot required)';
        let fallbackCallout = '';
        if (fallbackOn) {
          if (partOfDomain && localAdmins.length === 0) {
            fallbackCallout = '<div class="callout error"><span class="mono">LOCKOUT GUARD: Fallback unjoin is enabled, but no enabled local admin was found — unjoin will be blocked.</span></div>';
          } else {
            const laText = localAdmins.length ? localAdmins.map((u) => `.\\${u}`).join(', ') : 'none detected';
            fallbackCallout = `<div class="callout warning"><span class="mono">Fallback unjoin enabled. Local break-glass admin(s): ${escapeHtml(laText)}</span></div>`;
          }
        }

        const credForm = await openFormModal({
          title: `${r.name} — Domain Credentials`,
          html: `
            <div class="cmd-box mono" style="margin-top:0;">${modeSummary}</div>
            ${fallbackCallout}
            <div class="form-field">
              <label for="fm-dom-target">Target Domain</label>
              <input id="fm-dom-target" type="text" value="${escapeHtml(defaultDomain)}" placeholder="campus.edu" ${partOfDomain ? 'readonly' : ''} />
            </div>
            <div class="form-field">
              <label for="fm-dom-user">Domain Admin Username</label>
              <input id="fm-dom-user" type="text" placeholder="DOMAIN\\admin or admin@domain.edu" autocomplete="off" />
            </div>
            <div class="form-field">
              <label for="fm-dom-pass">Password</label>
              <input id="fm-dom-pass" type="password" autocomplete="off" />
              <div class="kv-label">Passed via memory pipe only &mdash; never saved or logged.</div>
            </div>
            ${!partOfDomain ? `
            <div class="form-field">
              <label for="fm-dom-ou">OU Path (Optional)</label>
              <input id="fm-dom-ou" type="text" value="${escapeHtml(params.OUPath || '')}" placeholder="OU=Labs,DC=campus,DC=edu" />
            </div>` : ''}
            <div id="fm-dom-err" class="mono hidden" style="color: var(--error); margin-top:6px;"></div>`,
          okLabel: partOfDomain ? 'REPAIR NOW' : 'JOIN DOMAIN',
          onConfirm: (root) => {
            const errEl = root.querySelector('#fm-dom-err');
            const targetDomain = root.querySelector('#fm-dom-target').value.trim();
            const username = root.querySelector('#fm-dom-user').value.trim();
            const password = root.querySelector('#fm-dom-pass').value;
            const ouEl = root.querySelector('#fm-dom-ou');
            const ouPath = ouEl ? ouEl.value.trim() : '';
            if (!partOfDomain && !targetDomain) {
              errEl.textContent = 'Target Domain is required when the PC is in a Workgroup.';
              errEl.classList.remove('hidden');
              return false;
            }
            if (!username || !password) {
              errEl.textContent = 'Both Domain Admin Username and Password are required.';
              errEl.classList.remove('hidden');
              return false;
            }
            errEl.classList.add('hidden');
            return { targetDomain, ouPath, username, password };
          },
        });
        $('form-modal-body').innerHTML = '';
        if (!credForm) return;
        credPayload = { username: credForm.username, password: credForm.password };
        credForm.password = '';
        runParams = {
          ...params,
          TargetDomain: credForm.targetDomain,
          OUPath: credForm.ouPath,
          _credentials: credPayload,
        };
      } else if (mode === 'Apply') {
        const rpNote = isRestorePoint ? ' A system restore point will be created first.' : '';
        const ok = await confirmAction(r.name, `${r.description}${rpNote}`, cmdText);
        if (!ok) return;
      } else if (mode === 'Undo') {
        const ok = await confirmAction(`Undo ${r.name}`, 'Revert the last applied change using the saved undo snapshot.', `${r.script} -Mode Undo`, 'UNDO', true);
        if (!ok) return;
      }

      const outEl = $(`rep-out-${r.id}`);
      const badgeEl = $(`rep-badge-${r.id}`);
      outEl.classList.remove('hidden');
      badgeEl.classList.remove('hidden');
      badgeEl.className = 'badge primary';
      badgeEl.textContent = mode === 'Preview' ? 'PREVIEWING' : mode === 'Undo' ? 'UNDOING' : 'RUNNING';
      outEl.textContent = `${mode}: executing ${r.script}...`;

      setBusy(1, `${mode.toUpperCase()}: ${r.id}`);
      let res;
      try {
        res = await window.ittoolkit.actions.run(r.id, mode, runParams);
      } finally {
        if (credPayload) {
          credPayload.password = '';
          credPayload = null;
        }
        if (runParams && runParams._credentials) {
          runParams._credentials.password = '';
          delete runParams._credentials;
        }
        setBusy(-1);
      }

      badgeEl.className = `badge ${res.status === 'ok' ? 'success' : res.status === 'warn' ? 'warning' : 'error'}`;
      badgeEl.textContent = `${mode.toUpperCase()}: ${String(res.status || 'done').toUpperCase()}`;

      const lines = [res.summary];
      if (typeof res.bytesFreed === 'number' && res.bytesFreed > 0) {
        lines.push(`Estimated/freed size: ${formatBytesShort(res.bytesFreed)}`);
      }
      if (Array.isArray(res.changed) && res.changed.length > 0) {
        lines.push(...res.changed.map((c) => `• [${c.type}] ${c.target} -> ${c.after}`));
      }
      if (Array.isArray(res.messages) && res.messages.length > 0) {
        lines.push(...res.messages);
      }
      outEl.innerHTML = linkifyText(lines.filter(Boolean).join('\n'));

      showToast(`${r.name} (${mode}): ${res.summary}`, res.status === 'ok' ? 'success' : 'warning');
      if (res.data && res.data.restartRequired && mode === 'Apply') $('restart-banner').classList.remove('hidden');
      if (mode !== 'Preview') {
        state.undoIds = await window.ittoolkit.actions.getUndoIds();
        if (state.logView === 'audit') loadAuditLog();
      }
    };

    card.querySelectorAll('[data-rep-mode]').forEach((btn) => {
      btn.onclick = () => handleAction(btn.dataset.repMode);
    });
    const rescueBtn = card.querySelector('[data-uac-rescue]');
    if (rescueBtn) rescueBtn.onclick = () => openUacRescueModal();
    grid.appendChild(card);
  }
}

/* --- DISK CLEANUP (manifest-driven category: cleanup) --- */
function getRepairParamValue(action, pDef) {
  const bag = state.repairParams[action.id];
  if (bag && Object.prototype.hasOwnProperty.call(bag, pDef.name)) return bag[pDef.name];
  return pDef.default;
}

function getCleanupParamValue(action, pDef) {
  const bag = state.diskCleanupParams[action.id];
  if (bag && Object.prototype.hasOwnProperty.call(bag, pDef.name)) return bag[pDef.name];
  return pDef.default;
}

function getActionParams(action, bag = null) {
  const out = {};
  for (const pDef of action.params || []) {
    out[pDef.name] = (bag && Object.prototype.hasOwnProperty.call(bag, pDef.name)) ? bag[pDef.name] : pDef.default;
  }
  return out;
}

function updateDiskCleanupSummary() {
  const selIds = [...state.diskCleanupSelected];
  $('dc-sel-count').innerHTML = `<b>${selIds.length} item${selIds.length === 1 ? '' : 's'}</b>`;
  let estTotal = 0;
  for (const id of selIds) {
    const p = state.diskCleanupPreview[id];
    if (p && typeof p.bytesFreed === 'number') estTotal += p.bytesFreed;
  }
  $('dc-est-bytes').textContent = formatBytesShort(estTotal);
  $('dc-last-freed').textContent = formatBytesShort(state.diskCleanupLastFreed);
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  const hint = $('dc-hint');
  if (integrityBlocked) {
    hint.textContent = 'INTEGRITY CHECK FAILED — CLEAN DISABLED';
    hint.className = 'badge error';
    hint.classList.remove('hidden');
  } else if (!state.isAdmin) {
    hint.textContent = 'ADMIN TARGETS LOCKED — ELEVATE TO UNLOCK';
    hint.className = 'badge warning';
    hint.classList.remove('hidden');
  } else {
    hint.classList.add('hidden');
  }
  $('btn-dc-run').disabled = integrityBlocked || selIds.length === 0;
}

function renderDiskCleanup() {
  const cleanupActions = (state.actions || []).filter((a) => a.category === 'cleanup');
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  $('dc-header').textContent = `CLEANUP TARGETS (${cleanupActions.length})`;
  const tb = $('dc-tbody');
  if (!cleanupActions.length) {
    tb.innerHTML = '<tr><td colspan="6"><div class="empty-inline mono">No cleanup actions found in catalog/actions.json.</div></td></tr>';
    updateDiskCleanupSummary();
    return;
  }
  tb.innerHTML = '';
  for (const a of cleanupActions) {
    const locked = (a.needsAdmin && !state.isAdmin) || integrityBlocked;
    const isRp = RESTORE_POINT_ACTION_IDS.has(a.id);
    const riskCls = a.risk === 'safe' ? 'success' : a.risk === 'destructive' ? 'error' : 'warning';
    const prev = state.diskCleanupPreview[a.id];
    const sizeText = prev ? (prev.status === 'needs_admin' ? 'ADMIN' : formatBytesShort(prev.bytesFreed)) : '—';
    const stText = prev ? prev.summary : 'Not scanned';
    const stCls = prev ? (prev.status === 'ok' ? 'success' : prev.status === 'needs_admin' ? 'warning' : 'error') : '';

    const paramsHtml = (a.params || []).map((p) => {
      const cur = getCleanupParamValue(a, p);
      if (p.type === 'boolean') {
        return `<label><input type="checkbox" data-dc-param="${escapeHtml(a.id)}:${escapeHtml(p.name)}" ${cur === true || cur === 'true' ? 'checked' : ''} /> ${escapeHtml(p.label || p.name)}</label>`;
      }
      return `<label>${escapeHtml(p.label || p.name)} <input type="number" min="0" max="3650" data-dc-param="${escapeHtml(a.id)}:${escapeHtml(p.name)}" value="${escapeHtml(cur)}" /></label>`;
    }).join('');

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><input type="checkbox" class="dc-cb" data-dc-id="${escapeHtml(a.id)}" ${locked ? 'disabled' : ''} ${!locked && state.diskCleanupSelected.has(a.id) ? 'checked' : ''} aria-label="Select ${escapeHtml(a.name)}" /></td>
      <td>
        <div class="inline-actions">
          <b>${escapeHtml(a.name)}</b>
          <span class="badge ${riskCls}">${escapeHtml(String(a.risk || 'caution').toUpperCase())}</span>
          ${isRp ? '<span class="badge info" title="Creates restore point first">RP</span>' : ''}
          ${a.needsAdmin ? `<span class="badge ${!state.isAdmin ? 'warning' : 'success'}">ADMIN</span>` : ''}
        </div>
        <div class="kv-label">${escapeHtml(a.description)}</div>
      </td>
      <td><div class="cleanup-param-row">${paramsHtml || '<span class="muted">—</span>'}</div></td>
      <td class="cell-mono"><b>${escapeHtml(sizeText)}</b></td>
      <td>${prev ? `<span class="badge ${stCls}" style="margin-right:4px;">${escapeHtml(String(prev.status).toUpperCase())}</span>` : ''}<span class="cell-wrap mono">${escapeHtml(stText)}</span></td>
      <td><button class="retro-btn compact" data-dc-preview="${escapeHtml(a.id)}">[ PREVIEW ]</button></td>`;

    tr.querySelector('.dc-cb').onchange = (ev) => {
      if (ev.target.checked) state.diskCleanupSelected.add(a.id);
      else state.diskCleanupSelected.delete(a.id);
      updateDiskCleanupSummary();
    };
    tr.querySelectorAll('[data-dc-param]').forEach((el) => {
      const [aid, pname] = el.dataset.dcParam.split(':');
      el.onchange = () => {
        if (!state.diskCleanupParams[aid]) state.diskCleanupParams[aid] = {};
        state.diskCleanupParams[aid][pname] = el.type === 'checkbox' ? el.checked : Math.max(0, Number(el.value) || 0);
      };
    });
    tr.querySelector('[data-dc-preview]').onclick = async (ev) => {
      ev.target.disabled = true;
      ev.target.textContent = '[ ... ]';
      setBusy(1, `PREVIEW: ${a.id}`);
      let res;
      try {
        res = await window.ittoolkit.actions.run(a.id, 'Preview', getActionParams(a, state.diskCleanupParams[a.id]));
      } finally {
        setBusy(-1);
        ev.target.disabled = false;
        ev.target.textContent = '[ PREVIEW ]';
      }
      state.diskCleanupPreview[a.id] = {
        status: res.status,
        summary: res.summary,
        bytesFreed: Number(res.bytesFreed || 0),
        changed: res.changed || [],
      };
      renderDiskCleanup();
    };
    tb.appendChild(tr);
  }
  updateDiskCleanupSummary();
}

async function scanAllDiskCleanup() {
  const cleanupActions = (state.actions || []).filter((a) => a.category === 'cleanup');
  if (!cleanupActions.length) return;
  const st = $('dc-scan-status');
  $('btn-dc-scan').disabled = true;
  setBusy(1, 'SCANNING CLEANUP TARGETS');
  try {
    for (let i = 0; i < cleanupActions.length; i++) {
      const a = cleanupActions[i];
      st.textContent = `Scanning ${i + 1}/${cleanupActions.length}: ${a.name}...`;
      const res = await window.ittoolkit.actions.run(a.id, 'Preview', getActionParams(a, state.diskCleanupParams[a.id]));
      state.diskCleanupPreview[a.id] = {
        status: res.status,
        summary: res.summary,
        bytesFreed: Number(res.bytesFreed || 0),
        changed: res.changed || [],
      };
      renderDiskCleanup();
    }
    st.textContent = `Scan complete (${cleanupActions.length} targets).`;
    showToast('Cleanup scan complete', 'success');
  } finally {
    setBusy(-1);
    $('btn-dc-scan').disabled = false;
  }
}

async function runSelectedDiskCleanup() {
  const cleanupActions = (state.actions || []).filter((a) => a.category === 'cleanup' && state.diskCleanupSelected.has(a.id));
  if (!cleanupActions.length) return;

  let estTotal = 0;
  const rowsHtml = cleanupActions.map((a) => {
    const p = state.diskCleanupPreview[a.id];
    const b = p && typeof p.bytesFreed === 'number' ? p.bytesFreed : 0;
    estTotal += b;
    return `<tr><td><b>${escapeHtml(a.name)}</b></td><td><span class="badge">${escapeHtml(a.risk.toUpperCase())}</span></td><td class="cell-mono">${escapeHtml(p ? formatBytesShort(b) : 'Unscanned')}</td></tr>`;
  }).join('');

  const ok = await openFormModal({
    title: 'Confirm Cleanup',
    html: `<p style="margin-top:0;">Clean <b>${cleanupActions.length}</b> selected target(s)? Estimated space to free: <b>${escapeHtml(formatBytesShort(estTotal))}</b>.</p>
      <table class="retro-table"><thead><tr><th>Target</th><th>Risk</th><th>Est. Size</th></tr></thead><tbody>${rowsHtml}</tbody></table>`,
    okLabel: 'CLEAN NOW',
  });
  if (!ok) return;

  // Double confirm for Windows.old destructive cleanup
  if (cleanupActions.some((a) => a.id === 'clean_winold')) {
    const ok2 = await confirmAction(
      'Permanent Windows.old Deletion',
      'Deleting C:\\Windows.old permanently removes the option to roll back to your previous version of Windows. A restore point will be attempted first. Continue?',
      'clean_winold.ps1 -Mode Apply',
      'DELETE WINDOWS.OLD',
      true
    );
    if (!ok2) return;
  }

  let totalFreed = 0;
  let okCount = 0;
  let failCount = 0;
  setBusy(1, 'RUNNING CLEANUP');
  try {
    for (const a of cleanupActions) {
      $('dc-scan-status').textContent = `Cleaning: ${a.name}...`;
      const res = await window.ittoolkit.actions.run(a.id, 'Apply', getActionParams(a, state.diskCleanupParams[a.id]));
      const freed = Number(res.bytesFreed || 0);
      totalFreed += freed;
      if (res.status === 'ok') okCount++;
      else failCount++;
      state.diskCleanupPreview[a.id] = {
        status: res.status,
        summary: res.summary,
        bytesFreed: freed,
        changed: res.changed || [],
      };
      renderDiskCleanup();
    }
    state.diskCleanupLastFreed = totalFreed;
    $('dc-scan-status').textContent = `Finished: ${okCount} ok, ${failCount} failed — Freed ${formatBytesShort(totalFreed)}.`;
    showToast(`Cleanup finished — freed ${formatBytesShort(totalFreed)}`, failCount > 0 ? 'warning' : 'success');
    if (state.logView === 'audit') loadAuditLog();
  } finally {
    setBusy(-1);
    updateDiskCleanupSummary();
  }
}

/* --- LAB POLICY (renamed from Lab Cleanup) --- */
async function refreshCleanup() {
  setBusy(1, 'CHECKING CLEANUP');
  try {
    const tasks = await window.ittoolkit.cleanup.checkAll(state.isAdmin);
    state.cleanupTasks = tasks;
    renderCleanup(tasks);
  } finally {
    setBusy(-1);
  }
}

function renderCleanup(tasks) {
  state.cleanupTasks = tasks || [];
  $('cleanup-admin-banner').classList.toggle('hidden', state.isAdmin);
  const tb = $('cleanup-tbody');
  tb.innerHTML = '';
  let perm = 0;

  if (!state.cleanupTasks.length) {
    tb.innerHTML = '<tr><td colspan="6"><div class="empty-inline mono">No cleanup tasks defined in catalog/cleanup_tasks.json.</div></td></tr>';
  }

  for (const t of state.cleanupTasks) {
    const st = t.uiState || 'NOT APPLIED';
    if (st === 'APPLIED PERMANENTLY') perm++;
    const ledCls = st === 'APPLIED PERMANENTLY' ? 'success' : st === 'DRIFTED' || st === 'APPLIED (TEMPORARY)' ? 'warning' : st === 'CANNOT CHECK' || st === 'INPUT MISSING' ? 'error' : '';
    const bCls = st === 'APPLIED PERMANENTLY' ? 'success' : st === 'DRIFTED' || st === 'APPLIED (TEMPORARY)' ? 'warning' : st === 'CANNOT CHECK' || st === 'INPUT MISSING' ? 'error' : '';
    const mbLabel = t.managedBy === 'Other' ? 'OTHER (NOT TOOLKIT)' : (t.managedBy || 'None');
    const mbCls = t.managedBy === 'Other' ? 'warning' : t.managedBy === 'ITToolkit' ? 'info' : '';

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><b>${escapeHtml(t.name)}</b><div class="kv-label">${escapeHtml(t.description || '')}</div></td>
      <td><span class="led ${ledCls}" style="margin-right:6px;"></span><span class="badge ${bCls}">${escapeHtml(st)}</span>${t.assetMissing ? ' <span class="badge error">ASSET MISSING</span>' : (t.usingFallback ? ' <span class="badge info">WINDOWS DEFAULT</span>' : '')}</td>
      <td><span class="badge ${mbCls}">${escapeHtml(mbLabel)}</span></td>
      <td class="cell-mono">${escapeHtml(formatDateYmd(t.lastRun))}</td>
      <td class="cell-mono cell-wrap">${escapeHtml(t.lastResult || '-')}</td>
      <td><div class="inline-actions"></div></td>`;
    const actWrap = tr.lastElementChild.firstElementChild;

    const runWithConfirm = async (label, mode, isDanger = false) => {
      if (t.managedBy === 'Other') {
        const ok = await confirmAction(
          `Replace ${t.name}?`,
          'This task was deployed by another tool. Continuing replaces it.',
          `cleanup_${t.id}.ps1 -Mode ${mode}`,
          'CONTINUE',
          true
        );
        if (!ok) return;
      } else if (isDanger) {
        const ok = await confirmAction(`Remove ${t.name}?`, 'Remove persistence and revert this task where supported.', `cleanup_${t.id}.ps1 -Mode ${mode}`, 'REMOVE', true);
        if (!ok) return;
      }
      setBusy(1, `${t.name}: ${mode}`);
      let res;
      try {
        res = await window.ittoolkit.cleanup.runTask(t.id, mode);
      } finally {
        setBusy(-1);
      }
      showToast(`${t.name}: ${res.summary}`, res.status === 'ok' ? 'success' : 'error');
      await refreshCleanup();
    };

    const addBtn = (label, mode, cls = '', isDanger = false) => {
      const b = document.createElement('button');
      b.className = `retro-btn compact ${cls}`;
      b.textContent = `[ ${label} ]`;
      b.onclick = () => runWithConfirm(label, mode, isDanger);
      actWrap.appendChild(b);
    };

    if (!state.isAdmin) {
      const elBtn = document.createElement('button');
      elBtn.className = 'retro-btn compact primary';
      elBtn.textContent = '[ ELEVATE ]';
      elBtn.onclick = () => window.ittoolkit.system.elevate();
      actWrap.appendChild(elBtn);
    } else if (st === 'NOT APPLIED') {
      addBtn('APPLY NOW', 'Apply');
      addBtn('MAKE PERMANENT', 'Persist', 'primary');
    } else if (st === 'APPLIED (TEMPORARY)') {
      addBtn('MAKE PERMANENT', 'Persist', 'primary');
      addBtn('APPLY AGAIN', 'Apply');
    } else if (st === 'APPLIED PERMANENTLY') {
      addBtn('APPLY AGAIN', 'Apply');
      addBtn('REMOVE', 'Remove', 'danger', true);
    } else if (st === 'DRIFTED') {
      addBtn('RE-APPLY PERMANENT', 'Persist', 'primary');
      addBtn('REMOVE', 'Remove', 'danger', true);
    } else {
      addBtn('CHECK', 'Check');
    }
    tb.appendChild(tr);
  }

  const total = state.cleanupTasks.length || 8;
  $('cleanup-perm-badge').textContent = `${perm}/${total} PERMANENT`;
  $('cleanup-perm-badge').className = `badge ${perm === total && total > 0 ? 'success' : perm > 0 ? 'warning' : ''}`;
  $('dash-cleanup-count').textContent = `${perm}/${total}`;
  $('dash-cleanup-bar').textContent = asciiBar((perm / total) * 100);
  $('dash-cleanup-badge').textContent = perm === total && total > 0 ? 'COMPLIANT' : perm > 0 ? 'PARTIAL' : 'PENDING';
  $('dash-cleanup-badge').className = `badge ${perm === total && total > 0 ? 'success' : perm > 0 ? 'warning' : ''}`;
}

/* --- AI LAB --- */
async function loadAiTab(tab) {
  const reqId = ++state.aiTabReqId;
  state.activeAiTab = tab;
  document.querySelectorAll('[data-ai-tab]').forEach((b) => b.classList.toggle('primary', b.dataset.aiTab === tab));
  const titles = { gpu: 'GPU & CUDA COMPATIBILITY', python: 'PYTHON & CONDA INSTALLATIONS', envs: 'ENVIRONMENT TEMPLATES', llm: 'LOCAL LLM (OLLAMA / LM STUDIO)', virt: 'WSL & DOCKER', profiles: 'COURSE PROFILES' };
  $('ai-tab-title').textContent = titles[tab] || tab.toUpperCase();
  const body = $('ai-tab-body');

  if (tab === 'gpu') {
    body.innerHTML = '<div class="mono muted">Inspecting GPU &amp; CUDA driver...</div>';
    const res = await window.ittoolkit.ai.runTab('ai_gpu.ps1');
    if (reqId !== state.aiTabReqId) return;
    const d = res.data || {};
    if (res.status === 'unsupported') {
      body.innerHTML = `
        <div class="callout info">
          <div><b>NO NVIDIA GPU DETECTED</b><div class="mono" style="margin-top:4px;">${escapeHtml(res.summary)}</div></div>
          <span class="badge info">USE dl_cpu</span>
        </div>`;
      return;
    }
    const compatMsg = d.compatEmpty ? '<div class="callout warning"><span class="mono">COMPAT TABLE EMPTY — populate catalog/gpu_compat.json</span></div>' : '';
    body.innerHTML = `${compatMsg}
      <div class="kv-grid">
        <div><div class="kv-label">GPU</div><div class="kv-value mono">${escapeHtml(d.name || '-')}</div></div>
        <div><div class="kv-label">VRAM</div><div class="kv-value mono">${escapeHtml(d.vram || '-')}</div></div>
        <div><div class="kv-label">Driver Version</div><div class="kv-value mono">${escapeHtml(d.driverVersion || '-')}</div></div>
        <div><div class="kv-label">Max CUDA (Driver)</div><div class="kv-value mono">${escapeHtml(d.driverMaxCuda || '-')}</div></div>
        <div><div class="kv-label">CUDA Toolkit (nvcc)</div><div class="kv-value mono">${escapeHtml(d.cudaToolkit || 'Not installed')}</div></div>
        <div><div class="kv-label">cuDNN</div><div><span class="badge ${d.hasCudnn ? 'success' : 'warning'}">${d.hasCudnn ? 'FOUND' : 'MISSING'}</span></div></div>
        <div><div class="kv-label">Recommended PyTorch Tag</div><div><span class="badge ${d.recommendedTag ? 'primary' : 'warning'}">${escapeHtml(d.recommendedTag || 'NONE')}</span></div></div>
      </div>`;
  } else if (tab === 'python') {
    body.innerHTML = '<div class="mono muted">Scanning Python &amp; Conda installations...</div>';
    const res = await window.ittoolkit.ai.runTab('ai_python.ps1');
    if (reqId !== state.aiTabReqId) return;
    const items = (res.data && res.data.installs) || [];
    if (!items.length) {
      body.innerHTML = '<div class="empty-state"><h2>NO DATA</h2><p>No real Python or Conda installation detected (Windows Store alias stubs are excluded). Install Python 3.12 from the Install screen.</p></div>';
      return;
    }
    body.innerHTML = `<table class="retro-table"><thead><tr><th>Version</th><th>Source</th><th>Path</th></tr></thead><tbody>${
      items.map((it) => `<tr><td class="cell-mono">${escapeHtml(it.version || 'Unknown')}</td><td><span class="badge info">${escapeHtml(it.source)}</span></td><td class="cell-mono cell-wrap">${escapeHtml(it.path)}</td></tr>`).join('')
    }</tbody></table>`;
  } else if (tab === 'envs') {
    body.innerHTML = '<div class="mono muted">Checking AI environment folders...</div>';
    const listRes = await window.ittoolkit.ai.listEnvs();
    if (reqId !== state.aiTabReqId) return;
    const envRoot = (listRes.data && listRes.data.envRoot) || '';
    const envs = (listRes.data && listRes.data.envs) || [
      { id: 'ml_basic', exists: false }, { id: 'dl_cpu', exists: false }, { id: 'dl_cuda', exists: false }, { id: 'nlp', exists: false }, { id: 'cv', exists: false },
    ];
    body.innerHTML = `<div class="kv-label mono" style="margin-bottom:10px;">ENV ROOT: ${escapeHtml(envRoot)}</div>` +
      envs.map((ev) => `
        <div class="env-card">
          <div class="env-card-head">
            <div>
              <b class="mono">${escapeHtml(ev.id)}</b>
              <span class="badge ${ev.exists ? 'success' : ''}" style="margin-left:8px;">${ev.exists ? 'READY' : 'NOT CREATED'}</span>
              ${ev.path ? `<div class="kv-label mono" style="margin-top:4px;">${escapeHtml(ev.path)}</div>` : ''}
            </div>
            <div class="inline-actions">
              <button class="retro-btn compact primary" data-env-create="${escapeHtml(ev.id)}">[ CREATE ]</button>
              <button class="retro-btn compact" data-env-test="${escapeHtml(ev.id)}" ${ev.exists ? '' : 'disabled'}>[ TEST ]</button>
              <button class="retro-btn compact danger" data-env-del="${escapeHtml(ev.id)}" ${ev.exists ? '' : 'disabled'}>[ DELETE ]</button>
            </div>
          </div>
          <div id="env-res-${escapeHtml(ev.id)}" class="mono muted" style="margin-top:8px;"></div>
        </div>`).join('');

    body.querySelectorAll('[data-env-create]').forEach((b) => {
      b.onclick = async () => {
        const id = b.dataset.envCreate;
        const out = $(`env-res-${id}`);
        out.textContent = 'CREATING ENVIRONMENT... (this may take several minutes)';
        const args = ['-Template', id];
        if (state.settings.offlineMode || !state.internetUp) args.push('-Offline');
        setBusy(1, `CREATING ${id}`);
        let res;
        try {
          res = await window.ittoolkit.ai.runTab('ai_env_create.ps1', args);
        } finally {
          setBusy(-1);
        }
        showToast(res.summary, res.status === 'ok' ? 'success' : 'error');
        if (res.status === 'ok') loadAiTab('envs');
        else out.textContent = `[${res.status.toUpperCase()}] ${res.summary} ${(res.messages || []).join(' | ')}`;
      };
    });
    body.querySelectorAll('[data-env-test]').forEach((b) => {
      b.onclick = async () => {
        const id = b.dataset.envTest;
        const out = $(`env-res-${id}`);
        out.textContent = 'RUNNING SMOKE TEST...';
        setBusy(1, `TESTING ${id}`);
        let res;
        try {
          res = await window.ittoolkit.ai.runTab('ai_env_test.ps1', ['-Template', id]);
        } finally {
          setBusy(-1);
        }
        const pkgs = res.data && res.data.smoke && res.data.smoke.packages;
        if (pkgs) {
          out.innerHTML = `<div style="margin-bottom:6px;"><span class="badge ${res.status === 'ok' ? 'success' : 'error'}">${escapeHtml(res.summary)}</span></div>` +
            `<table class="retro-table"><thead><tr><th>Package</th><th>Version / Status</th></tr></thead><tbody>${
              Object.entries(pkgs).map(([k, v]) => `<tr><td class="cell-mono">${escapeHtml(k)}</td><td class="cell-mono">${escapeHtml(v)}</td></tr>`).join('')
            }</tbody></table>`;
        } else {
          out.textContent = `[${res.status.toUpperCase()}] ${res.summary} ${(res.messages || []).join(' | ')}`;
        }
      };
    });
    body.querySelectorAll('[data-env-del]').forEach((b) => {
      b.onclick = async () => {
        const id = b.dataset.envDel;
        const ok = await confirmAction(`Delete ${id}?`, `Delete virtual environment folder for "${id}" and remove its Jupyter kernel.`, `ai_env_delete.ps1 -Template ${id}`, 'DELETE', true);
        if (!ok) return;
        setBusy(1, `DELETING ${id}`);
        let res;
        try {
          res = await window.ittoolkit.ai.deleteEnv(id);
        } finally {
          setBusy(-1);
        }
        showToast(res.summary, res.status === 'ok' ? 'success' : 'error');
        loadAiTab('envs');
      };
    });
  } else if (tab === 'llm') {
    body.innerHTML = '<div class="mono muted">Checking Ollama &amp; LM Studio...</div>';
    const res = await window.ittoolkit.ai.runTab('ai_llm.ps1');
    if (reqId !== state.aiTabReqId) return;
    const d = res.data || {};
    const models = Array.isArray(d.models) ? d.models : [];
    const lowDisk = Number(d.freeSpaceGb ?? 0) < 20;
    body.innerHTML = `
      <div class="kv-grid" style="margin-bottom:12px;">
        <div><div class="kv-label">Ollama</div><div class="kv-value mono">${escapeHtml(d.ollamaVersion || 'Not installed')}</div></div>
        <div><div class="kv-label">Ollama API (localhost:11434)</div><div><span class="badge ${d.apiReachable ? 'success' : 'warning'}">${d.apiReachable ? 'REACHABLE' : 'OFFLINE'}</span></div></div>
        <div><div class="kv-label">LM Studio</div><div><span class="badge ${d.lmStudioFound ? 'success' : ''}">${d.lmStudioFound ? 'INSTALLED' : 'NOT FOUND'}</span></div></div>
        <div><div class="kv-label">Models Drive Free</div><div class="kv-value mono"><span class="badge ${lowDisk ? 'warning' : 'success'}">${escapeHtml(d.freeSpaceGb ?? '-')} GB</span></div></div>
      </div>
      <div class="kv-label">Installed Ollama Models (${models.length})</div>
      ${models.length
        ? `<table class="retro-table"><thead><tr><th>Model</th><th>Size (GB)</th></tr></thead><tbody>${models.map((m) => `<tr><td class="cell-mono">${escapeHtml(m.name)}</td><td class="cell-mono">${escapeHtml(m.sizeGb)}</td></tr>`).join('')}</tbody></table>`
        : '<div class="empty-inline mono">No Ollama models detected.</div>'}`;
  } else if (tab === 'virt') {
    body.innerHTML = '<div class="mono muted">Checking Virtualization, WSL &amp; Docker...</div>';
    const res = await window.ittoolkit.ai.runTab('ai_virt.ps1');
    if (reqId !== state.aiTabReqId) return;
    const d = res.data || {};
    body.innerHTML = `
      <div class="kv-grid" style="margin-bottom:12px;">
        <div><div class="kv-label">Firmware Virtualization</div><div><span class="badge ${d.virtualizationFirmwareEnabled ? 'success' : 'warning'}">${d.virtualizationFirmwareEnabled ? 'ENABLED' : 'DISABLED'}</span></div></div>
        <div><div class="kv-label">Docker Engine</div><div><span class="badge ${d.dockerServerVersion ? 'success' : 'warning'}">${escapeHtml(d.dockerServerVersion || 'STOPPED / MISSING')}</span></div></div>
      </div>
      <div class="kv-label">WSL Status</div>
      <div class="pre-box">${escapeHtml(d.wslStatus || 'WSL status unavailable.')}</div>
      <div class="kv-label" style="margin-top:10px;">WSL Distributions</div>
      <div class="pre-box">${escapeHtml(d.wslDistros || 'No distributions installed.')}</div>`;
  } else if (tab === 'profiles') {
    body.innerHTML = AI_PROFILES.map((p) => `
      <div class="profile-card">
        <div class="env-card-head">
          <div>
            <b>${escapeHtml(p.name)}</b>
            <div class="app-row-desc">${escapeHtml(p.desc)}</div>
          </div>
          <div class="inline-actions">
            <span class="badge">${escapeHtml(p.preset)}</span>
            <span class="badge primary">${escapeHtml(p.env)}</span>
            <button class="retro-btn primary compact" data-profile-setup="${escapeHtml(p.id)}">[ SET UP THIS PC ]</button>
          </div>
        </div>
        <div id="prof-log-${escapeHtml(p.id)}" class="mono" style="margin-top:8px;"></div>
      </div>`).join('');

    body.querySelectorAll('[data-profile-setup]').forEach((btn) => {
      btn.onclick = async () => {
        const prof = AI_PROFILES.find((x) => x.id === btn.dataset.profileSetup);
        if (!prof) return;
        const ok = await confirmAction(
          `Set Up ${prof.name}`,
          `This will install preset "${prof.preset}", create environment "${prof.env}", and run its smoke test.`,
          `installPreset(${prof.preset}) -> createEnv(${prof.env}) -> smokeTest(${prof.env})`
        );
        if (!ok) return;
        const out = $(`prof-log-${prof.id}`);
        const steps = [];
        const renderSteps = () => {
          out.innerHTML = steps.map((s) => `<div class="step-line"><span class="badge ${s.ok ? 'success' : s.running ? 'primary' : 'error'}">${s.running ? 'RUN' : s.ok ? 'PASS' : 'FAIL'}</span><span>${escapeHtml(s.text)}</span></div>`).join('');
        };
        setBusy(1, `SETUP: ${prof.name}`);
        try {
          const preset = (state.catalog.presets || []).find((pr) => pr.id === prof.preset);
          steps.push({ running: true, text: `Installing preset ${prof.preset}...` });
          renderSteps();
          if (preset && preset.apps && preset.apps.length) {
            const sum = await window.ittoolkit.installer.run(preset.apps, { isAdmin: state.isAdmin, internetUp: state.internetUp, wingetAvailable: state.wingetAvailable });
            steps[0] = { ok: sum.failed === 0, text: `Preset ${prof.preset}: ${sum.done} done, ${sum.failed} failed` };
          } else {
            steps[0] = { ok: false, text: `Preset ${prof.preset} not found` };
          }
          renderSteps();

          steps.push({ running: true, text: `Creating environment ${prof.env}...` });
          renderSteps();
          const envArgs = ['-Template', prof.env];
          if (state.settings.offlineMode || !state.internetUp) envArgs.push('-Offline');
          const cRes = await window.ittoolkit.ai.runTab('ai_env_create.ps1', envArgs);
          steps[1] = { ok: cRes.status === 'ok', text: `Create ${prof.env}: ${cRes.summary}` };
          renderSteps();

          steps.push({ running: true, text: `Running smoke test ${prof.env}...` });
          renderSteps();
          const tRes = await window.ittoolkit.ai.runTab('ai_env_test.ps1', ['-Template', prof.env]);
          steps[2] = { ok: tRes.status === 'ok', text: `Smoke test ${prof.env}: ${tRes.summary}` };
          renderSteps();
        } finally {
          setBusy(-1);
        }
      };
    });
  }
}

/* --- INTERNALS (MODULE A) --- */
function updateInternalsStatusBadge() {
  const badge = $('internals-status-badge');
  if (!badge) return;
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  if (integrityBlocked) {
    badge.textContent = 'INTEGRITY CHECK FAILED — APPLY DISABLED';
    badge.className = 'badge error';
    badge.classList.remove('hidden');
  } else if (!state.isAdmin) {
    badge.textContent = 'USER MODE — SOME ACTIONS NEED ADMIN';
    badge.className = 'badge warning';
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

async function loadInternalsTab(tab) {
  const reqId = ++state.intTabReqId;
  state.activeInternalsTab = tab;
  updateInternalsStatusBadge();
  document.querySelectorAll('[data-int-tab]').forEach((b) => b.classList.toggle('primary', b.dataset.intTab === tab));
  const titles = {
    processes: 'PROCESS EXPLORER',
    locks: 'LOCKED FILE UNLOCKER',
    autoruns: 'AUTORUNS MANAGER',
    services: 'SERVICE CONTROLLER',
    policies: 'WINDOWS POLICY & RESTRICTION UNLOCKER',
  };
  $('internals-tab-title').textContent = titles[tab] || tab.toUpperCase();
  const actionsEl = $('internals-tab-actions');
  const body = $('internals-tab-body');
  actionsEl.innerHTML = '';

  if (tab === 'processes') {
    actionsEl.innerHTML = '<button id="btn-int-proc-refresh" class="retro-btn compact">[ REFRESH ]</button>';
    $('btn-int-proc-refresh').onclick = () => loadInternalsTab('processes');
    body.innerHTML = '<div class="mono muted">Enumerating running processes...</div>';
    const res = await window.ittoolkit.internals.listProcesses();
    if (reqId !== state.intTabReqId) return;
    if (res.status !== 'ok' || !res.data || !Array.isArray(res.data.processes)) {
      body.innerHTML = `<div class="mono" style="color: var(--error)">${escapeHtml(res.summary || 'Failed to list processes')}</div>`;
      return;
    }
    state.intProcesses = res.data.processes;
    renderInternalsProcesses();
  } else if (tab === 'locks') {
    renderInternalsLocks();
  } else if (tab === 'autoruns') {
    actionsEl.innerHTML = '<button id="btn-int-ar-refresh" class="retro-btn compact">[ REFRESH ]</button>';
    $('btn-int-ar-refresh').onclick = () => loadInternalsTab('autoruns');
    body.innerHTML = '<div class="mono muted">Scanning startup &amp; persistence locations...</div>';
    const res = await window.ittoolkit.actions.run('internals_autoruns', 'Preview', { Operation: 'List' });
    if (reqId !== state.intTabReqId) return;
    if (res.status !== 'ok' || !res.data || !Array.isArray(res.data.items)) {
      body.innerHTML = `<div class="mono" style="color: var(--error)">${escapeHtml(res.summary || 'Failed to scan autoruns')}</div>`;
      return;
    }
    state.intAutoruns = res.data.items;
    renderInternalsAutoruns();
  } else if (tab === 'services') {
    actionsEl.innerHTML = '<button id="btn-int-svc-refresh" class="retro-btn compact">[ REFRESH ]</button>';
    $('btn-int-svc-refresh').onclick = () => loadInternalsTab('services');
    body.innerHTML = '<div class="mono muted">Querying Windows services...</div>';
    const res = await window.ittoolkit.actions.run('internals_services', 'Preview', { Operation: 'List' });
    if (reqId !== state.intTabReqId) return;
    if (res.status !== 'ok' || !res.data || !Array.isArray(res.data.services)) {
      body.innerHTML = `<div class="mono" style="color: var(--error)">${escapeHtml(res.summary || 'Failed to list services')}</div>`;
      return;
    }
    state.intServices = res.data.services;
    renderInternalsServices();
  } else if (tab === 'policies') {
    actionsEl.innerHTML = '<button id="btn-int-pol-scan" class="retro-btn compact">[ SCAN RESTRICTIONS ]</button>';
    $('btn-int-pol-scan').onclick = () => loadInternalsTab('policies');
    body.innerHTML = '<div class="mono muted">Scanning Windows policy &amp; IFEO rules...</div>';
    const res = await window.ittoolkit.actions.run('internals_policy_unlock', 'Preview', {});
    if (reqId !== state.intTabReqId) return;
    state.intPolicies = (res.data && Array.isArray(res.data.rules)) ? res.data.rules : [];
    state.intPolicySummary = res.summary || '';
    renderInternalsPolicies();
  }
}

function renderInternalsProcesses() {
  const body = $('internals-tab-body');
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  const q = (state.intProcSearch || '').trim().toLowerCase();
  const sortBy = state.intProcSort || 'ram';

  const rows = (state.intProcesses || []).filter((p) => {
    if (!q) return true;
    return String(p.name || '').toLowerCase().includes(q)
      || String(p.pid || '').includes(q)
      || String(p.commandLine || '').toLowerCase().includes(q);
  }).slice().sort((a, b) => {
    if (sortBy === 'cpu') return Number(b.cpuSec || 0) - Number(a.cpuSec || 0);
    if (sortBy === 'name') return String(a.name || '').localeCompare(String(b.name || ''));
    if (sortBy === 'pid') return Number(a.pid || 0) - Number(b.pid || 0);
    return Number(b.ramMb || 0) - Number(a.ramMb || 0);
  });

  const procTableHtml = rows.slice(0, 200).map((p) => {
    const statusBadge = p.isCritical
      ? '<span class="badge error">CRITICAL</span>'
      : p.isSuspended
        ? '<span class="badge warning">SUSPENDED</span>'
        : '<span class="badge success">RUNNING</span>';
    const lockMut = integrityBlocked || p.isCritical;
    const toggleOp = p.isSuspended ? 'Resume' : 'Suspend';
    const toggleLbl = p.isSuspended ? 'RESUME' : 'SUSPEND';
    return `<tr class="${state.intSelectedPid === p.pid ? 'selected' : ''}">
      <td class="cell-mono">${escapeHtml(p.pid)}</td>
      <td><b>${escapeHtml(p.name)}</b></td>
      <td class="cell-mono">${escapeHtml(p.ramMb)}</td>
      <td class="cell-mono">${escapeHtml(p.cpuSec)}</td>
      <td class="cell-mono">${escapeHtml(p.threads)}</td>
      <td>${statusBadge}</td>
      <td><div class="inline-actions">
        <button class="retro-btn compact" data-proc-inspect="${escapeHtml(p.pid)}">[ INSPECT ]</button>
        <button class="retro-btn compact" data-proc-op="${toggleOp}" data-proc-pid="${escapeHtml(p.pid)}" data-proc-name="${escapeHtml(p.name)}" ${(p.isSuspended ? integrityBlocked : lockMut) ? 'disabled' : ''}>[ ${toggleLbl} ]</button>
        <button class="retro-btn compact danger" data-proc-op="Kill" data-proc-pid="${escapeHtml(p.pid)}" data-proc-name="${escapeHtml(p.name)}" ${lockMut ? 'disabled' : ''}>[ KILL ]</button>
      </div></td>
    </tr>`;
  }).join('');

  let inspectorHtml = '';
  const info = state.intSelectedProcInfo;
  if (state.intSelectedPid && info) {
    const sigCls = info.signatureStatus === 'Valid' ? 'success' : info.signatureStatus === 'NotSigned' ? 'warning' : '';
    const folder = info.exePath ? String(info.exePath).replace(/\\[^\\]+$/, '') : '';
    const lockMut = integrityBlocked || info.isCritical;
    const tcpText = Array.isArray(info.tcpPorts) && info.tcpPorts.length ? info.tcpPorts.join('\n') : 'No active TCP sockets.';
    inspectorHtml = `<div class="internals-inspector" id="int-proc-inspector">
      <div class="internals-inspector-head">
        <h3>INSPECT: ${escapeHtml(info.name)} (PID ${escapeHtml(info.pid)})</h3>
        <button id="btn-int-insp-close" class="retro-btn compact">[ CLOSE ]</button>
      </div>
      <div class="kv-grid" style="margin-bottom:10px;">
        <div><div class="kv-label">Parent</div><div class="kv-value mono">${escapeHtml(info.parentName || '-')} (${escapeHtml(info.ppid)})</div></div>
        <div><div class="kv-label">Owner</div><div class="kv-value mono">${escapeHtml(info.owner || '-')}</div></div>
        <div><div class="kv-label">Company / Ver</div><div class="kv-value mono">${escapeHtml([info.company, info.fileVersion].filter(Boolean).join(' / ') || '-')}</div></div>
        <div><div class="kv-label">Signature</div><div><span class="badge ${sigCls}">${escapeHtml(info.signatureStatus || 'Unknown')}</span></div></div>
        <div><div class="kv-label">Started</div><div class="kv-value mono">${escapeHtml(info.startTime || '-')}</div></div>
        <div><div class="kv-label">Child PIDs</div><div class="kv-value mono">${escapeHtml((info.childPids || []).length ? info.childPids.join(', ') : 'None')}</div></div>
      </div>
      <div class="kv-label">Executable Path</div>
      <div class="cmd-box mono" style="margin-top:4px;">${escapeHtml(info.exePath || '(unavailable)')}</div>
      <div class="kv-label">Command Line</div>
      <div class="cmd-box mono" style="margin-top:4px;">${escapeHtml(info.commandLine || '(unavailable)')}</div>
      <div class="kv-label">TCP Connections</div>
      <div class="pre-box">${escapeHtml(tcpText)}</div>
      <div class="inline-actions" style="margin-top:10px;">
        <select id="int-proc-pri" ${integrityBlocked ? 'disabled' : ''}>
          ${['Idle', 'BelowNormal', 'Normal', 'AboveNormal', 'High'].map((pr) => `<option value="${pr}" ${info.priority === pr ? 'selected' : ''}>${pr}</option>`).join('')}
        </select>
        <button id="btn-int-set-pri" class="retro-btn compact" ${integrityBlocked ? 'disabled' : ''}>[ SET PRIORITY ]</button>
        <button id="btn-int-kill-tree" class="retro-btn compact danger" ${lockMut ? 'disabled' : ''}>[ KILL TREE ]</button>
        <button id="btn-int-open-exe" class="retro-btn compact" ${folder ? '' : 'disabled'}>[ OPEN FOLDER ]</button>
      </div>
    </div>`;
  }

  body.innerHTML = `
    <div class="internals-toolbar">
      <input id="int-proc-search" type="text" placeholder="Filter by name, PID, or command line..." value="${escapeHtml(state.intProcSearch)}" />
      <select id="int-proc-sort">
        <option value="ram" ${sortBy === 'ram' ? 'selected' : ''}>Sort: RAM MB</option>
        <option value="cpu" ${sortBy === 'cpu' ? 'selected' : ''}>Sort: CPU s</option>
        <option value="name" ${sortBy === 'name' ? 'selected' : ''}>Sort: Name</option>
        <option value="pid" ${sortBy === 'pid' ? 'selected' : ''}>Sort: PID</option>
      </select>
      <span class="badge">${rows.length} SHOWN</span>
    </div>
    <div class="table-wrap" style="max-height:420px; overflow-y:auto;">
      <table class="retro-table">
        <thead><tr><th>PID</th><th>Name</th><th>RAM MB</th><th>CPU s</th><th>Threads</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>${procTableHtml || '<tr><td colspan="7"><div class="empty-inline mono">No processes match the filter.</div></td></tr>'}</tbody>
      </table>
    </div>
    ${inspectorHtml}`;

  const searchEl = $('int-proc-search');
  searchEl.oninput = () => {
    state.intProcSearch = searchEl.value;
    const pos = searchEl.selectionStart;
    renderInternalsProcesses();
    const next = $('int-proc-search');
    if (next) { next.focus(); next.setSelectionRange(pos, pos); }
  };
  $('int-proc-sort').onchange = (e) => {
    state.intProcSort = e.target.value;
    renderInternalsProcesses();
  };

  body.querySelectorAll('[data-proc-inspect]').forEach((btn) => {
    btn.onclick = async () => {
      const pid = Number(btn.dataset.procInspect);
      setBusy(1, `INSPECT PID ${pid}`);
      try {
        const res = await window.ittoolkit.internals.inspectProcess(pid);
        if (res.status === 'ok' && res.data && res.data.process) {
          state.intSelectedPid = pid;
          state.intSelectedProcInfo = res.data.process;
          renderInternalsProcesses();
        } else {
          showToast(res.summary || 'Process inspect failed', 'error');
        }
      } finally {
        setBusy(-1);
      }
    };
  });

  const runProcOp = async (pid, name, op, priority = 'Normal') => {
    const isDanger = op === 'Kill' || op === 'KillTree';
    const ok = await confirmAction(
      `${op}: ${name} (PID ${pid})`,
      `Perform ${op} on process "${name}" (PID ${pid})${op === 'SetPriority' ? ` -> ${priority}` : ''}.`,
      `sys_process_control.ps1 -Mode Apply -TargetPid ${pid} -Operation ${op}${op === 'SetPriority' ? ` -Priority ${priority}` : ''}`,
      op.toUpperCase(),
      isDanger
    );
    if (!ok) return;
    setBusy(1, `${op.toUpperCase()} PID ${pid}`);
    try {
      const res = await window.ittoolkit.actions.run('internals_process_control', 'Apply', {
        TargetPid: pid,
        Operation: op,
        Priority: priority,
      });
      showToast(res.summary, res.status === 'ok' ? 'success' : 'error');
      if (isDanger && res.status === 'ok' && state.intSelectedPid === pid) {
        state.intSelectedPid = null;
        state.intSelectedProcInfo = null;
      }
      await loadInternalsTab('processes');
    } finally {
      setBusy(-1);
    }
  };

  body.querySelectorAll('[data-proc-op]').forEach((btn) => {
    btn.onclick = () => runProcOp(Number(btn.dataset.procPid), btn.dataset.procName, btn.dataset.procOp);
  });

  if (state.intSelectedPid && info) {
    $('btn-int-insp-close').onclick = () => {
      state.intSelectedPid = null;
      state.intSelectedProcInfo = null;
      renderInternalsProcesses();
    };
    $('btn-int-set-pri').onclick = () => runProcOp(info.pid, info.name, 'SetPriority', $('int-proc-pri').value);
    $('btn-int-kill-tree').onclick = () => runProcOp(info.pid, info.name, 'KillTree');
    $('btn-int-open-exe').onclick = () => {
      const folder = info.exePath ? String(info.exePath).replace(/\\[^\\]+$/, '') : '';
      if (folder) window.ittoolkit.system.openPath(folder);
    };
  }
}

function renderInternalsLocks() {
  const body = $('internals-tab-body');
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  const d = state.intLockData;
  const lockers = (d && Array.isArray(d.lockers)) ? d.lockers : [];
  const hasPath = Boolean((state.intLockPath || '').trim());

  const rowsHtml = lockers.length
    ? lockers.map((lk) => `<tr>
      <td class="cell-mono">${escapeHtml(lk.pid)}</td>
      <td><b>${escapeHtml(lk.name)}</b></td>
      <td class="cell-mono">${escapeHtml(lk.appType || '-')}</td>
      <td class="cell-mono int-cmd-cell">${escapeHtml(lk.exePath || lk.appName || '-')}</td>
      <td>${lk.isCritical ? '<span class="badge error">CRITICAL</span>' : lk.isShell ? '<span class="badge warning">SHELL</span>' : '<span class="badge">APP</span>'}</td>
    </tr>`).join('')
    : `<tr><td colspan="5"><div class="empty-inline mono">${d ? 'No processes are locking this target.' : 'Enter or browse a file/folder path and click [ CHECK LOCKS ].'}</div></td></tr>`;

  body.innerHTML = `
    <div class="internals-toolbar">
      <input id="int-lock-path" type="text" placeholder="C:\\path\\to\\locked-file-or-folder" value="${escapeHtml(state.intLockPath)}" />
      <button id="btn-int-pick-file" class="retro-btn compact">[ BROWSE FILE ]</button>
      <button id="btn-int-pick-dir" class="retro-btn compact">[ BROWSE FOLDER ]</button>
      <button id="btn-int-lock-check" class="retro-btn primary compact">[ CHECK LOCKS ]</button>
    </div>
    <div class="inline-actions" style="margin-bottom:12px;">
      <button id="btn-int-lock-kill" class="retro-btn compact" ${(integrityBlocked || !hasPath || lockers.length === 0) ? 'disabled' : ''}>[ KILL LOCKERS ]</button>
      <button id="btn-int-lock-del" class="retro-btn compact danger" ${(integrityBlocked || !hasPath) ? 'disabled' : ''}>[ KILL &amp; DELETE ]</button>
      ${d ? `<span class="badge ${lockers.length ? 'warning' : 'success'}">${lockers.length} LOCKER(S) / ${escapeHtml(d.filesChecked || 0)} FILE(S) CHECKED</span>` : ''}
    </div>
    <div class="table-wrap">
      <table class="retro-table">
        <thead><tr><th>PID</th><th>Process</th><th>Type</th><th>Executable</th><th>Flags</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
    ${d && d.lastMessage ? `<div class="internals-output mono">${escapeHtml(d.lastMessage)}</div>` : ''}`;

  const pathInput = $('int-lock-path');
  pathInput.oninput = () => { state.intLockPath = pathInput.value; };
  $('btn-int-pick-file').onclick = async () => {
    const picked = await window.ittoolkit.internals.pickPath('file');
    if (picked) { state.intLockPath = picked; renderInternalsLocks(); }
  };
  $('btn-int-pick-dir').onclick = async () => {
    const picked = await window.ittoolkit.internals.pickPath('folder');
    if (picked) { state.intLockPath = picked; renderInternalsLocks(); }
  };
  $('btn-int-lock-check').onclick = async () => {
    const p = $('int-lock-path').value.trim();
    state.intLockPath = p;
    if (!p) { showToast('Enter a file or folder path first', 'warning'); return; }
    setBusy(1, 'CHECKING FILE LOCKS');
    try {
      const res = await window.ittoolkit.actions.run('internals_file_locks', 'Preview', { TargetPath: p, Action: 'Inspect' });
      state.intLockData = { ...(res.data || {}), lastMessage: res.summary };
      renderInternalsLocks();
      showToast(res.summary, res.status === 'ok' ? 'info' : 'error');
    } finally {
      setBusy(-1);
    }
  };
  $('btn-int-lock-kill').onclick = async () => {
    const p = $('int-lock-path').value.trim();
    const ok = await confirmAction('Kill Locking Processes', `Terminate non-critical processes locking:\n${p}`, `sys_file_locks.ps1 -Mode Apply -Action KillLockers -TargetPath "${p}"`, 'KILL LOCKERS', true);
    if (!ok) return;
    setBusy(1, 'KILLING LOCKERS');
    try {
      const res = await window.ittoolkit.actions.run('internals_file_locks', 'Apply', { TargetPath: p, Action: 'KillLockers' });
      state.intLockData = { ...(res.data || {}), lastMessage: [res.summary, ...(res.messages || [])].join('\n') };
      renderInternalsLocks();
      showToast(res.summary, res.status === 'ok' ? 'success' : 'warning');
    } finally {
      setBusy(-1);
    }
  };
  $('btn-int-lock-del').onclick = async () => {
    const p = $('int-lock-path').value.trim();
    const ok = await confirmAction('Kill Lockers & Permanently Delete', `Kill non-critical lockers and PERMANENTLY DELETE:\n${p}`, `sys_file_locks.ps1 -Mode Apply -Action KillAndDelete -TargetPath "${p}"`, 'KILL & DELETE', true);
    if (!ok) return;
    setBusy(1, 'UNLOCKING & DELETING');
    try {
      const res = await window.ittoolkit.actions.run('internals_file_locks', 'Apply', { TargetPath: p, Action: 'KillAndDelete' });
      state.intLockData = { ...(res.data || {}), lastMessage: [res.summary, ...(res.messages || [])].join('\n') };
      renderInternalsLocks();
      showToast(res.summary, res.status === 'ok' ? 'success' : 'error');
    } finally {
      setBusy(-1);
    }
  };
}

function renderInternalsAutoruns() {
  const body = $('internals-tab-body');
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  const q = (state.intAutorunsSearch || '').trim().toLowerCase();
  const cat = state.intAutorunsCat || 'ALL';
  const cats = ['ALL', 'Logon Registry', 'Startup Folder', 'Scheduled Task', 'Winlogon'];

  const rows = (state.intAutoruns || []).filter((it) => {
    const catOk = cat === 'ALL' || it.category === cat;
    const txtOk = !q
      || String(it.name || '').toLowerCase().includes(q)
      || String(it.command || '').toLowerCase().includes(q)
      || String(it.location || '').toLowerCase().includes(q);
    return catOk && txtOk;
  });

  const rowsHtml = rows.map((it) => {
    const needsAdm = it.scope === 'Machine' && !state.isAdmin;
    const disabled = integrityBlocked || !it.canToggle || needsAdm;
    const op = it.enabled ? 'Disable' : 'Enable';
    const lbl = it.enabled ? 'DISABLE' : 'ENABLE';
    return `<tr>
      <td><span class="badge ${it.scope === 'Machine' ? 'info' : ''}">${escapeHtml(it.scope)}</span></td>
      <td class="cell-mono">${escapeHtml(it.category)}</td>
      <td><b>${escapeHtml(it.name)}</b></td>
      <td class="cell-mono int-cmd-cell">${escapeHtml(it.command || '-')}</td>
      <td><div class="inline-actions">
        <span class="badge ${it.enabled ? 'success' : ''}">${it.enabled ? 'ENABLED' : 'DISABLED'}</span>
        ${!it.exists ? '<span class="badge warning">MISSING FILE</span>' : ''}
        ${it.suspicious ? '<span class="badge error">SUSPICIOUS</span>' : ''}
      </div></td>
      <td>${it.canToggle
        ? `<button class="retro-btn compact" data-ar-id="${escapeHtml(it.id)}" data-ar-op="${op}" data-ar-name="${escapeHtml(it.name)}" ${disabled ? 'disabled' : ''}>[ ${lbl} ]</button>`
        : '<span class="badge">READ-ONLY</span>'}</td>
    </tr>`;
  }).join('');

  body.innerHTML = `
    <div class="internals-toolbar">
      <input id="int-ar-search" type="text" placeholder="Filter by name, command, or location..." value="${escapeHtml(state.intAutorunsSearch)}" />
      <select id="int-ar-cat">${cats.map((c) => `<option value="${escapeHtml(c)}" ${cat === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}</select>
      <span class="badge">${rows.length} SHOWN</span>
    </div>
    <div class="table-wrap" style="max-height:500px; overflow-y:auto;">
      <table class="retro-table">
        <thead><tr><th>Scope</th><th>Category</th><th>Name</th><th>Command</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>${rowsHtml || '<tr><td colspan="6"><div class="empty-inline mono">No autorun entries match the filter.</div></td></tr>'}</tbody>
      </table>
    </div>`;

  const searchEl = $('int-ar-search');
  searchEl.oninput = () => {
    state.intAutorunsSearch = searchEl.value;
    const pos = searchEl.selectionStart;
    renderInternalsAutoruns();
    const next = $('int-ar-search');
    if (next) { next.focus(); next.setSelectionRange(pos, pos); }
  };
  $('int-ar-cat').onchange = (e) => { state.intAutorunsCat = e.target.value; renderInternalsAutoruns(); };

  body.querySelectorAll('[data-ar-id]').forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.arId;
      const op = btn.dataset.arOp;
      const name = btn.dataset.arName;
      const ok = await confirmAction(`${op} Autorun`, `${op} startup entry "${name}".`, `sys_autoruns.ps1 -Mode Apply -Operation ${op} -ItemId "${id}"`, op.toUpperCase());
      if (!ok) return;
      setBusy(1, `${op.toUpperCase()}: ${name}`);
      try {
        const res = await window.ittoolkit.actions.run('internals_autoruns', 'Apply', { ItemId: id, Operation: op });
        showToast(res.summary, res.status === 'ok' ? 'success' : 'error');
        await loadInternalsTab('autoruns');
      } finally {
        setBusy(-1);
      }
    };
  });
}

function renderInternalsServices() {
  const body = $('internals-tab-body');
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  const q = (state.intSvcSearch || '').trim().toLowerCase();
  const flt = state.intSvcFilter || 'ALL';

  const rows = (state.intServices || []).filter((s) => {
    const fltOk = flt === 'ALL'
      || (flt === 'RUNNING' && s.state === 'Running')
      || (flt === 'STOPPED AUTO' && s.isStoppedAuto)
      || (flt === 'DISABLED' && s.startMode === 'Disabled');
    const txtOk = !q
      || String(s.name || '').toLowerCase().includes(q)
      || String(s.displayName || '').toLowerCase().includes(q);
    return fltOk && txtOk;
  });

  const rowsHtml = rows.slice(0, 250).map((s) => {
    const lockMut = integrityBlocked || !state.isAdmin;
    const stopBlocked = lockMut || s.isCritical;
    const stCls = s.state === 'Running' ? 'success' : s.isStoppedAuto ? 'error' : '';
    return `<tr>
      <td class="cell-mono"><b>${escapeHtml(s.name)}</b></td>
      <td>${escapeHtml(s.displayName)}${s.isCritical ? ' <span class="badge error">CRITICAL</span>' : ''}</td>
      <td><span class="badge ${stCls}">${escapeHtml(s.state)}</span></td>
      <td class="cell-mono">${escapeHtml(s.startMode)}</td>
      <td class="cell-mono">${escapeHtml(s.account || '-')}</td>
      <td><div class="inline-actions">
        <button class="retro-btn compact" data-svc-op="Start" data-svc-name="${escapeHtml(s.name)}" ${(lockMut || s.state === 'Running') ? 'disabled' : ''}>[ START ]</button>
        <button class="retro-btn compact danger" data-svc-op="Stop" data-svc-name="${escapeHtml(s.name)}" ${(stopBlocked || s.state !== 'Running') ? 'disabled' : ''}>[ STOP ]</button>
        <button class="retro-btn compact" data-svc-op="Restart" data-svc-name="${escapeHtml(s.name)}" ${stopBlocked ? 'disabled' : ''}>[ RESTART ]</button>
        <select class="svc-start-select" data-svc-start="${escapeHtml(s.name)}" ${lockMut ? 'disabled' : ''}>
          <option value="SetAuto" ${s.startMode === 'Auto' ? 'selected' : ''}>Auto</option>
          <option value="SetManual" ${s.startMode === 'Manual' ? 'selected' : ''}>Manual</option>
          <option value="SetDisabled" ${s.startMode === 'Disabled' ? 'selected' : ''} ${s.isCritical ? 'disabled' : ''}>Disabled</option>
        </select>
      </div></td>
    </tr>`;
  }).join('');

  body.innerHTML = `
    ${!state.isAdmin ? '<div class="callout warning"><span class="mono">Administrator privileges are required to control Windows services.</span><button id="btn-int-svc-elevate" class="retro-btn primary compact">[ ELEVATE ]</button></div>' : ''}
    <div class="internals-toolbar">
      <input id="int-svc-search" type="text" placeholder="Filter by service name or display name..." value="${escapeHtml(state.intSvcSearch)}" />
      <select id="int-svc-filter">
        <option value="ALL" ${flt === 'ALL' ? 'selected' : ''}>ALL</option>
        <option value="RUNNING" ${flt === 'RUNNING' ? 'selected' : ''}>RUNNING</option>
        <option value="STOPPED AUTO" ${flt === 'STOPPED AUTO' ? 'selected' : ''}>STOPPED AUTO</option>
        <option value="DISABLED" ${flt === 'DISABLED' ? 'selected' : ''}>DISABLED</option>
      </select>
      <span class="badge">${rows.length} SHOWN</span>
    </div>
    <div class="table-wrap" style="max-height:500px; overflow-y:auto;">
      <table class="retro-table">
        <thead><tr><th>Name</th><th>Display Name</th><th>State</th><th>Start Mode</th><th>Account</th><th>Actions</th></tr></thead>
        <tbody>${rowsHtml || '<tr><td colspan="6"><div class="empty-inline mono">No services match the filter.</div></td></tr>'}</tbody>
      </table>
    </div>`;

  const elBtn = $('btn-int-svc-elevate');
  if (elBtn) elBtn.onclick = () => window.ittoolkit.system.elevate();

  const searchEl = $('int-svc-search');
  searchEl.oninput = () => {
    state.intSvcSearch = searchEl.value;
    const pos = searchEl.selectionStart;
    renderInternalsServices();
    const next = $('int-svc-search');
    if (next) { next.focus(); next.setSelectionRange(pos, pos); }
  };
  $('int-svc-filter').onchange = (e) => { state.intSvcFilter = e.target.value; renderInternalsServices(); };

  const runSvcOp = async (svcName, op) => {
    const isDanger = op === 'Stop' || op === 'SetDisabled';
    const ok = await confirmAction(`${op} Service`, `Execute ${op} on Windows service "${svcName}".`, `sys_services.ps1 -Mode Apply -ServiceName ${svcName} -Operation ${op}`, op.toUpperCase(), isDanger);
    if (!ok) {
      renderInternalsServices();
      return;
    }
    setBusy(1, `${op.toUpperCase()}: ${svcName}`);
    try {
      const res = await window.ittoolkit.actions.run('internals_services', 'Apply', { ServiceName: svcName, Operation: op });
      showToast(res.summary, res.status === 'ok' ? 'success' : 'error');
      await loadInternalsTab('services');
    } finally {
      setBusy(-1);
    }
  };

  body.querySelectorAll('[data-svc-op]').forEach((btn) => {
    btn.onclick = () => runSvcOp(btn.dataset.svcName, btn.dataset.svcOp);
  });
  body.querySelectorAll('[data-svc-start]').forEach((sel) => {
    sel.onchange = () => runSvcOp(sel.dataset.svcStart, sel.value);
  });
}

function renderInternalsPolicies() {
  const body = $('internals-tab-body');
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  const rules = state.intPolicies || [];
  const restricted = rules.filter((r) => r.restricted);
  const canUndo = (state.undoIds || []).includes('internals_policy_unlock');

  const rowsHtml = rules.map((r) => {
    const needsAdm = r.needsAdmin && !state.isAdmin;
    const tagCls = r.statusTag === 'CLEAN' ? 'success' : r.statusTag === 'HIJACKED' ? 'error' : 'warning';
    return `<tr>
      <td><span class="badge ${r.scope === 'HKLM' ? 'info' : ''}">${escapeHtml(r.scope)}</span></td>
      <td><b>${escapeHtml(r.label)}</b></td>
      <td class="cell-mono int-cmd-cell">${escapeHtml(`${r.path}\\${r.name}`)}${r.restricted ? ` = <b>${escapeHtml(r.value)}</b>` : ''}</td>
      <td><span class="badge ${tagCls}">${escapeHtml(r.statusTag)}</span></td>
      <td>${r.restricted
        ? `<button class="retro-btn compact primary" data-pol-unlock="${escapeHtml(r.id)}" ${(integrityBlocked || needsAdm) ? 'disabled' : ''}>[ UNLOCK ]</button>`
        : '<span class="muted mono">&mdash;</span>'}</td>
    </tr>`;
  }).join('');

  body.innerHTML = `
    <div class="internals-toolbar">
      <button id="btn-int-pol-unlock-all" class="retro-btn primary compact" ${(integrityBlocked || restricted.length === 0) ? 'disabled' : ''}>[ UNLOCK ALL DETECTED (${restricted.length}) ]</button>
      <button id="btn-int-pol-undo" class="retro-btn compact" ${(integrityBlocked || !canUndo) ? 'disabled' : ''}>[ UNDO LAST UNLOCK ]</button>
      <span class="badge ${restricted.length ? 'warning' : 'success'}">${restricted.length}/${rules.length} RESTRICTED</span>
    </div>
    <div class="mono muted" style="margin-bottom:10px;">${escapeHtml(state.intPolicySummary || '')}</div>
    <div class="table-wrap" style="max-height:500px; overflow-y:auto;">
      <table class="retro-table">
        <thead><tr><th>Scope</th><th>Rule</th><th>Registry Target</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>${rowsHtml || '<tr><td colspan="5"><div class="empty-inline mono">No policy rules returned.</div></td></tr>'}</tbody>
      </table>
    </div>`;

  const applyUnlock = async (targetIds = '') => {
    const label = targetIds ? `Unlock ${targetIds}` : `Unlock All (${restricted.length})`;
    const ok = await confirmAction(label, 'Remove detected Windows restriction policy key(s). Original values are saved to undo_store.json for reversal.', `internals_policy_unlock.ps1 -Mode Apply${targetIds ? ` -TargetIds ${targetIds}` : ''}`, 'UNLOCK');
    if (!ok) return;
    setBusy(1, 'UNLOCKING POLICIES');
    try {
      const res = await window.ittoolkit.actions.run('internals_policy_unlock', 'Apply', targetIds ? { TargetIds: targetIds } : {});
      state.undoIds = await window.ittoolkit.actions.getUndoIds();
      renderRepairs();
      showToast(res.summary, res.status === 'ok' ? 'success' : res.status === 'warn' ? 'warning' : 'error');
      await loadInternalsTab('policies');
    } finally {
      setBusy(-1);
    }
  };

  $('btn-int-pol-unlock-all').onclick = () => applyUnlock('');
  $('btn-int-pol-undo').onclick = async () => {
    const ok = await confirmAction('Undo Policy Unlock', 'Restore the exact registry values removed during the last unlock.', 'internals_policy_unlock.ps1 -Mode Undo', 'UNDO', true);
    if (!ok) return;
    setBusy(1, 'RESTORING POLICIES');
    try {
      const res = await window.ittoolkit.actions.run('internals_policy_unlock', 'Undo', {});
      state.undoIds = await window.ittoolkit.actions.getUndoIds();
      renderRepairs();
      showToast(res.summary, res.status === 'ok' ? 'success' : 'error');
      await loadInternalsTab('policies');
    } finally {
      setBusy(-1);
    }
  };
  body.querySelectorAll('[data-pol-unlock]').forEach((btn) => {
    btn.onclick = () => applyUnlock(btn.dataset.polUnlock);
  });
}

/* --- STORAGE (MODULE C) --- */
function updateStorageStatusBadge() {
  const badge = $('storage-status-badge');
  if (!badge) return;
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  if (integrityBlocked) {
    badge.textContent = 'INTEGRITY CHECK FAILED — APPLY DISABLED';
    badge.className = 'badge error';
    badge.classList.remove('hidden');
  } else if (!state.isAdmin) {
    badge.textContent = 'USER MODE — ELEVATE FOR SMART / BITLOCKER / VSS';
    badge.className = 'badge warning';
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

async function jumpToFileUnlocker(targetPath) {
  if (!targetPath) return;
  state.intLockPath = targetPath;
  state.intLockData = null;
  switchScreen('internals');
  await loadInternalsTab('locks');
  const chkBtn = $('btn-int-lock-check');
  if (chkBtn) chkBtn.click();
}

async function loadStorageTab(tab) {
  const reqId = ++state.stgTabReqId;
  state.activeStorageTab = tab;
  updateStorageStatusBadge();
  document.querySelectorAll('[data-stg-tab]').forEach((b) => b.classList.toggle('primary', b.dataset.stgTab === tab));
  const titles = {
    space: 'SPACE ANALYZER',
    disks: 'DISKS, PARTITIONS & SMART',
    bitlocker: 'BITLOCKER MANAGER',
    vss: 'VOLUME SHADOW COPY RECOVERY',
  };
  $('storage-tab-title').textContent = titles[tab] || tab.toUpperCase();
  const actionsEl = $('storage-tab-actions');
  const body = $('storage-tab-body');
  actionsEl.innerHTML = '';

  if (tab === 'space') {
    renderStorageSpace();
  } else if (tab === 'disks') {
    actionsEl.innerHTML = '<button id="btn-stg-diskmgmt" class="retro-btn compact">[ OPEN DISKMGMT ]</button><button id="btn-stg-disks-refresh" class="retro-btn compact">[ REFRESH ]</button>';
    $('btn-stg-diskmgmt').onclick = () => window.ittoolkit.storage.openDiskMgmt();
    $('btn-stg-disks-refresh').onclick = () => loadStorageTab('disks');
    body.innerHTML = '<div class="mono muted">Querying disks, partitions &amp; SMART counters...</div>';
    const res = await window.ittoolkit.storage.getDisksSmart();
    if (reqId !== state.stgTabReqId) return;
    if (!res || !res.data || !Array.isArray(res.data.disks)) {
      body.innerHTML = `<div class="mono" style="color: var(--error)">${escapeHtml((res && res.summary) || 'Failed to inspect disks')}</div>`;
      return;
    }
    state.stgDisksData = res.data;
    renderStorageDisks(res);
  } else if (tab === 'bitlocker') {
    actionsEl.innerHTML = '<button id="btn-stg-bl-refresh" class="retro-btn compact">[ REFRESH ]</button>';
    $('btn-stg-bl-refresh').onclick = () => loadStorageTab('bitlocker');
    if (!state.isAdmin) {
      renderStorageBitlocker(null);
      return;
    }
    body.innerHTML = '<div class="mono muted">Querying BitLocker volumes...</div>';
    const res = await window.ittoolkit.actions.run('storage_bitlocker', 'Preview', { Operation: 'Status' });
    if (reqId !== state.stgTabReqId) return;
    state.stgBitlockerData = res;
    renderStorageBitlocker(res);
  } else if (tab === 'vss') {
    actionsEl.innerHTML = '<button id="btn-stg-vss-create" class="retro-btn compact primary">[ CREATE SNAPSHOT (C:) ]</button><button id="btn-stg-vss-refresh" class="retro-btn compact">[ REFRESH ]</button>';
    $('btn-stg-vss-refresh').onclick = () => loadStorageTab('vss');
    const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
    const createBtn = $('btn-stg-vss-create');
    createBtn.disabled = !state.isAdmin || integrityBlocked;
    createBtn.onclick = async () => {
      const ok = await confirmAction('Create Shadow Copy', 'Create a new Volume Shadow Copy snapshot on C:\\.', 'storage_vss.ps1 -Mode Apply -Operation Create', 'CREATE');
      if (!ok) return;
      setBusy(1, 'CREATING SNAPSHOT');
      try {
        const cRes = await window.ittoolkit.actions.run('storage_vss', 'Apply', { Operation: 'Create' });
        showToast(cRes.summary, cRes.status === 'ok' ? 'success' : 'error');
        await loadStorageTab('vss');
      } finally {
        setBusy(-1);
      }
    };
    if (!state.isAdmin) {
      renderStorageVss();
      return;
    }
    body.innerHTML = '<div class="mono muted">Querying Volume Shadow Copies...</div>';
    const res = await window.ittoolkit.actions.run('storage_vss', 'Preview', { Operation: 'List' });
    if (reqId !== state.stgTabReqId) return;
    state.stgVssShadows = (res.data && Array.isArray(res.data.shadows)) ? res.data.shadows : [];
    renderStorageVss();
  }
}

function renderStorageSpace() {
  const body = $('storage-tab-body');
  const d = state.stgSpaceData;
  const runScan = async (targetPath) => {
    const p = (targetPath || '').trim() || 'C:\\';
    state.stgSpacePath = p;
    setBusy(1, `SCANNING ${p}`);
    try {
      const res = await window.ittoolkit.storage.analyzeSpace(p, { topFolders: 25, topFiles: 50, maxSeconds: 25 });
      if (res.status === 'ok' && res.data) {
        state.stgSpaceData = res.data;
        state.stgSpacePath = res.data.rootPath || p;
        renderStorageSpace();
        showToast(res.summary, res.data.timedOut ? 'warning' : 'success');
      } else {
        showToast(res.summary || 'Space scan failed', 'error');
      }
    } finally {
      setBusy(-1);
    }
  };

  let resultsHtml = '<div class="empty-inline mono">Choose a drive or folder and click [ SCAN ] to analyze disk usage.</div>';
  if (d) {
    const catsHtml = (d.categories || []).map((c) =>
      `<span class="badge ${c.bytes > 0 ? 'info' : ''}">${escapeHtml(c.name)}: ${escapeHtml(formatBytesShort(c.bytes))} (${escapeHtml(c.pct)}%)</span>`
    ).join('');
    const folderRows = (d.folders || []).map((f) => {
      const isRootBucket = f.name === '<Root Files>';
      const nameCell = isRootBucket
        ? `<span class="mono muted">${escapeHtml(f.name)}</span>`
        : `<button class="stg-folder-link" data-stg-drill="${escapeHtml(f.fullPath)}">${escapeHtml(f.name)}</button>`;
      return `<tr>
        <td>${nameCell}</td>
        <td class="cell-mono">${escapeHtml(formatBytesShort(f.bytes))}</td>
        <td class="cell-mono">${escapeHtml(asciiBar(f.pct))}</td>
        <td class="cell-mono">${escapeHtml(f.fileCount)}</td>
        <td><div class="inline-actions">
          <button class="retro-btn compact" data-stg-open="${escapeHtml(f.fullPath)}">[ OPEN ]</button>
          ${!isRootBucket ? `<button class="retro-btn compact" data-stg-unlock="${escapeHtml(f.fullPath)}">[ UNLOCKER ]</button>` : ''}
        </div></td>
      </tr>`;
    }).join('');
    const fileRows = (d.topFiles || []).map((fi) => `<tr>
      <td class="cell-mono"><b>${escapeHtml(fi.name)}</b></td>
      <td class="cell-mono int-cmd-cell">${escapeHtml(fi.directory)}</td>
      <td class="cell-mono">${escapeHtml(formatBytesShort(fi.bytes))}</td>
      <td><div class="inline-actions">
        <button class="retro-btn compact" data-stg-open="${escapeHtml(fi.directory)}">[ OPEN ]</button>
        <button class="retro-btn compact" data-stg-unlock="${escapeHtml(fi.fullPath)}">[ UNLOCKER ]</button>
      </div></td>
    </tr>`).join('');

    resultsHtml = `
      ${d.timedOut ? '<div class="callout warning"><span class="mono">Partial scan — time limit reached. Drill into a subfolder for full results.</span></div>' : ''}
      <div class="kv-grid" style="margin-bottom:10px;">
        <div><div class="kv-label">Total Scanned</div><div class="kv-value mono"><b>${escapeHtml(formatBytesShort(d.totalBytes))}</b></div></div>
        <div><div class="kv-label">Files</div><div class="kv-value mono">${escapeHtml(d.totalFiles)}</div></div>
        <div><div class="kv-label">Folders</div><div class="kv-value mono">${escapeHtml(d.totalDirs)}</div></div>
        <div><div class="kv-label">Skipped</div><div class="kv-value mono">${escapeHtml(d.skippedDirs)}</div></div>
        <div><div class="kv-label">Elapsed</div><div class="kv-value mono">${escapeHtml(d.elapsedMs)} ms</div></div>
      </div>
      <div class="stg-cat-bar">${catsHtml}</div>
      <h3 style="margin:10px 0 6px 0;">TOP FOLDERS (${(d.folders || []).length})</h3>
      <div class="table-wrap" style="max-height:300px; overflow-y:auto; margin-bottom:14px;">
        <table class="retro-table">
          <thead><tr><th>Folder</th><th>Size</th><th>% of Scanned</th><th>Files</th><th>Actions</th></tr></thead>
          <tbody>${folderRows || '<tr><td colspan="5"><div class="empty-inline mono">No subfolders found.</div></td></tr>'}</tbody>
        </table>
      </div>
      <h3 style="margin:10px 0 6px 0;">TOP LARGEST FILES (${(d.topFiles || []).length})</h3>
      <div class="table-wrap" style="max-height:320px; overflow-y:auto;">
        <table class="retro-table">
          <thead><tr><th>File</th><th>Folder</th><th>Size</th><th>Actions</th></tr></thead>
          <tbody>${fileRows || '<tr><td colspan="4"><div class="empty-inline mono">No files found.</div></td></tr>'}</tbody>
        </table>
      </div>`;
  }

  body.innerHTML = `
    <div class="internals-toolbar">
      <input id="stg-space-path" type="text" value="${escapeHtml(state.stgSpacePath)}" placeholder="C:\\" />
      <button id="btn-stg-space-browse" class="retro-btn compact">[ BROWSE ]</button>
      <button id="btn-stg-space-up" class="retro-btn compact" ${d && d.parentPath ? '' : 'disabled'}>[ UP ]</button>
      <button id="btn-stg-space-scan" class="retro-btn primary compact">[ SCAN ]</button>
    </div>
    ${resultsHtml}`;

  const input = $('stg-space-path');
  input.oninput = () => { state.stgSpacePath = input.value; };
  $('btn-stg-space-browse').onclick = async () => {
    const picked = await window.ittoolkit.internals.pickPath('folder');
    if (picked) { state.stgSpacePath = picked; renderStorageSpace(); }
  };
  $('btn-stg-space-up').onclick = () => {
    if (d && d.parentPath) runScan(d.parentPath);
  };
  $('btn-stg-space-scan').onclick = () => runScan(input.value);
  body.querySelectorAll('[data-stg-drill]').forEach((b) => { b.onclick = () => runScan(b.dataset.stgDrill); });
  body.querySelectorAll('[data-stg-open]').forEach((b) => { b.onclick = () => window.ittoolkit.system.openPath(b.dataset.stgOpen); });
  body.querySelectorAll('[data-stg-unlock]').forEach((b) => { b.onclick = () => jumpToFileUnlocker(b.dataset.stgUnlock); });
}

function renderStorageDisks(res) {
  const body = $('storage-tab-body');
  const d = state.stgDisksData || { isAdmin: false, disks: [], volumes: [] };
  const elevateCallout = !d.isAdmin
    ? '<div class="callout warning"><span class="mono">Elevate to unlock SMART temperature, SSD wear %, power-on hours, and error counters.</span><button id="btn-stg-disks-elevate" class="retro-btn primary compact">[ ELEVATE ]</button></div>'
    : '';
  const cardsHtml = (d.disks || []).map((dk) => {
    const hCls = dk.healthStatus === 'Healthy' ? 'success' : dk.healthStatus === 'Warning' ? 'warning' : 'error';
    const sm = dk.smart || {};
    const smartHtml = dk.smartAvailable
      ? `<div class="kv-grid" style="margin-bottom:10px;">
          <div><div class="kv-label">Temperature</div><div class="kv-value mono">${sm.temperature !== null && sm.temperature !== undefined ? `${escapeHtml(sm.temperature)} C` : '-'}</div></div>
          <div><div class="kv-label">SSD Wear</div><div class="kv-value mono">${sm.wear !== null && sm.wear !== undefined ? `${escapeHtml(sm.wear)}%` : '-'}</div></div>
          <div><div class="kv-label">Power-On Hours</div><div class="kv-value mono">${sm.powerOnHours !== null && sm.powerOnHours !== undefined ? escapeHtml(sm.powerOnHours) : '-'}</div></div>
          <div><div class="kv-label">Read/Write Errors</div><div class="kv-value mono">${escapeHtml(sm.readErrorsTotal ?? '-')} / ${escapeHtml(sm.writeErrorsTotal ?? '-')}</div></div>
          <div><div class="kv-label">Uncorrected Reads</div><div class="kv-value mono">${escapeHtml(sm.readErrorsUncorrected ?? '-')}</div></div>
          <div><div class="kv-label">Predict Failure</div><div class="kv-value mono">${sm.predictFailure === true ? '<span class="badge error">YES</span>' : sm.predictFailure === false ? '<span class="badge success">NO</span>' : '-'}</div></div>
        </div>`
      : '';
    const warnHtml = (dk.warnings || []).length
      ? `<div class="callout warning" style="margin-bottom:10px;"><div class="mono">${dk.warnings.map((w) => escapeHtml(w)).join('<br>')}</div></div>`
      : '';
    const partRows = (dk.partitions || []).map((p) => {
      const badges = [];
      if (p.isBoot) badges.push('<span class="badge info">BOOT</span>');
      if (p.isSystem) badges.push('<span class="badge info">SYSTEM</span>');
      if (p.type === 'Recovery') badges.push('<span class="badge">RECOVERY</span>');
      if (p.isRaw) badges.push('<span class="badge error">RAW</span>');
      return `<tr>
        <td class="cell-mono">#${escapeHtml(p.partitionNumber)}</td>
        <td class="cell-mono"><b>${escapeHtml(p.driveLetter || '-')}</b></td>
        <td>${escapeHtml(p.label || '-')}</td>
        <td class="cell-mono">${escapeHtml(p.fileSystem || '-')}</td>
        <td class="cell-mono">${escapeHtml(p.type)}</td>
        <td class="cell-mono">${escapeHtml(p.sizeGb)} GB</td>
        <td class="cell-mono">${p.freeGb !== null && p.freeGb !== undefined ? `${escapeHtml(p.freeGb)} GB (${escapeHtml(p.freePct)}%)` : '-'}</td>
        <td><div class="stg-part-badges">${badges.join('') || '<span class="muted mono">&mdash;</span>'}</div></td>
      </tr>`;
    }).join('');
    return `<div class="stg-disk-card">
      <div class="stg-disk-head">
        <div>
          <b>DISK ${escapeHtml(dk.number)}: ${escapeHtml(dk.model)}</b>
          <div class="kv-label mono">${escapeHtml(dk.mediaType)} &middot; ${escapeHtml(dk.busType)} &middot; ${escapeHtml(dk.partitionStyle)} &middot; ${escapeHtml(dk.sizeGb)} GB &middot; Unallocated: ${escapeHtml(dk.unallocatedGb)} GB</div>
        </div>
        <span class="badge ${hCls}">${escapeHtml(dk.healthStatus)}</span>
      </div>
      ${warnHtml}
      ${smartHtml}
      <div class="table-wrap">
        <table class="retro-table">
          <thead><tr><th>Part</th><th>Drive</th><th>Label</th><th>FS</th><th>Type</th><th>Size</th><th>Free</th><th>Flags</th></tr></thead>
          <tbody>${partRows || '<tr><td colspan="8"><div class="empty-inline mono">No partitions.</div></td></tr>'}</tbody>
        </table>
      </div>
    </div>`;
  }).join('');

  body.innerHTML = elevateCallout + (cardsHtml || `<div class="empty-inline mono">${escapeHtml((res && res.summary) || 'No disks found.')}</div>`);
  const elBtn = $('btn-stg-disks-elevate');
  if (elBtn) elBtn.onclick = () => window.ittoolkit.system.elevate();
}

function renderStorageBitlocker(res) {
  const body = $('storage-tab-body');
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  if (!state.isAdmin) {
    body.innerHTML = '<div class="callout warning"><span class="mono">Administrator privileges are required to view or manage BitLocker protection.</span><button id="btn-stg-bl-elevate" class="retro-btn primary compact">[ ELEVATE ]</button></div>';
    $('btn-stg-bl-elevate').onclick = () => window.ittoolkit.system.elevate();
    return;
  }
  const vols = (res && res.data && Array.isArray(res.data.volumes)) ? res.data.volumes : [];
  if (!vols.length) {
    body.innerHTML = `<div class="empty-inline mono">${escapeHtml((res && res.summary) || 'No BitLocker volumes reported.')}</div>`;
    return;
  }
  const rows = vols.map((v) => {
    const protCls = String(v.protectionStatus).toLowerCase() === 'on' ? 'success' : 'warning';
    const mp = v.mountPoint;
    return `<tr>
      <td class="cell-mono"><b>${escapeHtml(mp)}</b></td>
      <td><span class="badge ${protCls}">${escapeHtml(v.protectionStatus)}</span></td>
      <td class="cell-mono">${escapeHtml(v.volumeStatus)}</td>
      <td class="cell-mono">${escapeHtml(v.encryptionPct)}%</td>
      <td class="cell-mono">${escapeHtml(v.encryptionMethod)}</td>
      <td class="cell-mono">${escapeHtml((v.keyProtectorTypes || []).join(', ') || '-')}</td>
      <td><div class="inline-actions">
        <button class="retro-btn compact" data-bl-op="Suspend" data-bl-mp="${escapeHtml(mp)}" ${integrityBlocked ? 'disabled' : ''}>[ SUSPEND (1 REBOOT) ]</button>
        <button class="retro-btn compact" data-bl-op="Resume" data-bl-mp="${escapeHtml(mp)}" ${integrityBlocked ? 'disabled' : ''}>[ RESUME ]</button>
        <button class="retro-btn compact primary" data-bl-op="ExportKey" data-bl-mp="${escapeHtml(mp)}" ${integrityBlocked ? 'disabled' : ''}>[ EXPORT KEY ]</button>
      </div></td>
    </tr>`;
  }).join('');

  body.innerHTML = `<div class="table-wrap"><table class="retro-table">
    <thead><tr><th>Drive</th><th>Protection</th><th>Status</th><th>Encrypted</th><th>Method</th><th>Protectors</th><th>Actions</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;

  body.querySelectorAll('[data-bl-op]').forEach((btn) => {
    btn.onclick = async () => {
      const mp = btn.dataset.blMp;
      const op = btn.dataset.blOp;
      const desc = op === 'Suspend'
        ? `Temporarily suspend BitLocker protection on ${mp} for 1 reboot (for BIOS or driver updates).`
        : op === 'Resume'
          ? `Resume BitLocker protection on ${mp}.`
          : `Export the BitLocker recovery password for ${mp} to a text file under reports/. (Never printed in logs.)`;
      const ok = await confirmAction(`BitLocker ${op} (${mp})`, desc, `storage_bitlocker.ps1 -Mode Apply -Operation ${op} -MountPoint ${mp}`, op.toUpperCase(), op === 'Suspend');
      if (!ok) return;
      setBusy(1, `BITLOCKER ${op.toUpperCase()}`);
      try {
        const opRes = await window.ittoolkit.actions.run('storage_bitlocker', 'Apply', { Operation: op, MountPoint: mp, RebootCount: 1 });
        showToast(opRes.summary, opRes.status === 'ok' ? 'success' : opRes.status === 'warn' ? 'warning' : 'error', 4500);
        if (op === 'ExportKey' && opRes.status === 'ok' && opRes.data && opRes.data.exportPath) {
          window.ittoolkit.system.openFolder('reports');
        }
        await loadStorageTab('bitlocker');
      } finally {
        setBusy(-1);
      }
    };
  });
}

function renderStorageVss() {
  const body = $('storage-tab-body');
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
  if (!state.isAdmin) {
    body.innerHTML = '<div class="callout warning"><span class="mono">Administrator privileges are required to list, browse, or restore from Volume Shadow Copies.</span><button id="btn-stg-vss-elevate" class="retro-btn primary compact">[ ELEVATE ]</button></div>';
    $('btn-stg-vss-elevate').onclick = () => window.ittoolkit.system.elevate();
    return;
  }

  const browseShadow = async (shadowId, subPath) => {
    setBusy(1, 'BROWSING SNAPSHOT');
    try {
      const res = await window.ittoolkit.actions.run('storage_vss', 'Preview', {
        Operation: 'Browse',
        ShadowId: shadowId,
        SubPath: subPath || '',
      });
      if (res.status === 'ok' && res.data) {
        state.stgVssSelectedId = shadowId;
        state.stgVssSubPath = res.data.subPath || '';
        state.stgVssParent = res.data.parentSubPath;
        state.stgVssEntries = Array.isArray(res.data.entries) ? res.data.entries : [];
        renderStorageVss();
      } else {
        showToast(res.summary || 'Failed to browse snapshot', 'error');
      }
    } finally {
      setBusy(-1);
    }
  };

  const shadowsRows = (state.stgVssShadows || []).map((sc) => `<tr class="${state.stgVssSelectedId === sc.id ? 'selected' : ''}">
    <td class="cell-mono"><b>${escapeHtml(sc.driveLetter || '-')}</b></td>
    <td class="cell-mono">${escapeHtml(sc.installDate || '-')}</td>
    <td class="cell-mono int-cmd-cell">${escapeHtml(sc.id)}</td>
    <td><button class="retro-btn compact primary" data-vss-browse="${escapeHtml(sc.id)}">[ BROWSE ]</button></td>
  </tr>`).join('');

  let browserHtml = '';
  if (state.stgVssSelectedId) {
    const entryRows = (state.stgVssEntries || []).map((en) => `<tr>
      <td>${en.isDir
        ? `<button class="stg-folder-link" data-vss-dir="${escapeHtml(en.relativePath)}">[DIR] ${escapeHtml(en.name)}</button>`
        : `<span class="cell-mono">${escapeHtml(en.name)}</span>`}</td>
      <td class="cell-mono">${en.isDir ? '-' : escapeHtml(formatBytesShort(en.bytes))}</td>
      <td class="cell-mono">${escapeHtml(en.lastWriteTime || '-')}</td>
      <td><button class="retro-btn compact" data-vss-restore="${escapeHtml(en.relativePath)}" ${integrityBlocked ? 'disabled' : ''}>[ RESTORE TO... ]</button></td>
    </tr>`).join('');
    browserHtml = `<div class="internals-inspector">
      <div class="internals-inspector-head">
        <div class="mono"><b>SNAPSHOT:</b> ${escapeHtml(state.stgVssSelectedId)} &nbsp;|&nbsp; <b>PATH:</b> \\${escapeHtml(state.stgVssSubPath)}</div>
        <button id="btn-vss-up" class="retro-btn compact" ${state.stgVssParent !== null && state.stgVssParent !== undefined ? '' : 'disabled'}>[ UP ]</button>
      </div>
      <div class="table-wrap" style="max-height:360px; overflow-y:auto;">
        <table class="retro-table">
          <thead><tr><th>Name</th><th>Size</th><th>Modified</th><th>Action</th></tr></thead>
          <tbody>${entryRows || '<tr><td colspan="4"><div class="empty-inline mono">Empty directory in snapshot.</div></td></tr>'}</tbody>
        </table>
      </div>
    </div>`;
  }

  body.innerHTML = `
    <div class="table-wrap">
      <table class="retro-table">
        <thead><tr><th>Drive</th><th>Created</th><th>Shadow ID</th><th>Action</th></tr></thead>
        <tbody>${shadowsRows || '<tr><td colspan="4"><div class="empty-inline mono">No Volume Shadow Copies found. Click [ CREATE SNAPSHOT (C:) ] to create one.</div></td></tr>'}</tbody>
      </table>
    </div>
    ${browserHtml}`;

  body.querySelectorAll('[data-vss-browse]').forEach((b) => { b.onclick = () => browseShadow(b.dataset.vssBrowse, ''); });
  const upBtn = $('btn-vss-up');
  if (upBtn) upBtn.onclick = () => browseShadow(state.stgVssSelectedId, state.stgVssParent || '');
  body.querySelectorAll('[data-vss-dir]').forEach((b) => { b.onclick = () => browseShadow(state.stgVssSelectedId, b.dataset.vssDir); });
  body.querySelectorAll('[data-vss-restore]').forEach((b) => {
    b.onclick = async () => {
      const relPath = b.dataset.vssRestore;
      const dest = await window.ittoolkit.internals.pickPath('folder');
      if (!dest) return;
      const ok = await confirmAction('Restore From Shadow Copy', `Copy "${relPath}" from snapshot into:\n${dest}`, `storage_vss.ps1 -Mode Apply -Operation Restore -SubPath "${relPath}" -RestoreDest "${dest}"`, 'RESTORE');
      if (!ok) return;
      setBusy(1, 'RESTORING FILE');
      try {
        const rRes = await window.ittoolkit.actions.run('storage_vss', 'Apply', {
          Operation: 'Restore',
          ShadowId: state.stgVssSelectedId,
          SubPath: relPath,
          RestoreDest: dest,
        });
        showToast(rRes.summary, rRes.status === 'ok' ? 'success' : 'error', 5000);
        if (rRes.status === 'ok') window.ittoolkit.system.openPath(dest);
      } finally {
        setBusy(-1);
      }
    };
  });
}

/* --- REPORTS --- */
async function renderReports() {
  const list = await window.ittoolkit.reports.list();
  $('reports-header').textContent = `GENERATED REPORTS (${list.length})`;
  const tb = $('reports-tbody');
  if (!list.length) {
    tb.innerHTML = '<tr><td colspan="6"><div class="empty-inline mono">No reports yet. Click [ NEW REPORT ] to generate PDF/HTML/JSON.</div></td></tr>';
    return;
  }
  tb.innerHTML = '';
  for (const r of list) {
    const sc = Number(r.healthScore);
    const bCls = !Number.isNaN(sc) ? (sc >= 85 ? 'success' : sc >= 60 ? 'warning' : 'error') : '';
    const labRoom = [r.lab, r.room].filter(Boolean).join(' / ') || '-';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><input type="checkbox" class="rep-cb" value="${escapeHtml(r.file)}" aria-label="Select ${escapeHtml(r.file)}" /></td>
      <td class="cell-mono">${escapeHtml(r.file)}</td>
      <td class="cell-mono">${escapeHtml(formatDateYmd(r.scanDate))}</td>
      <td>${escapeHtml(labRoom)}</td>
      <td><span class="badge ${bCls}">${escapeHtml(r.healthScore)}</span></td>
      <td><div class="inline-actions"><button class="retro-btn compact" data-open="pdf">[ PDF ]</button><button class="retro-btn compact" data-open="html">[ HTML ]</button></div></td>`;
    tr.querySelector('[data-open="pdf"]').onclick = () => window.ittoolkit.system.openPath(r.path.replace(/\.json$/, '.pdf'));
    tr.querySelector('[data-open="html"]').onclick = () => window.ittoolkit.system.openPath(r.path.replace(/\.json$/, '.html'));
    tb.appendChild(tr);
  }
}

function buildJarvisCommands({ accountName = 'Administrator', isAdminMember = true, dcHost = 'DC-HOST', domain = 'DOMAIN.LOCAL' } = {}) {
  const clean = (v) => String(v || '').replace(/["\r\n']/g, '').trim();
  const acct = clean(accountName) || 'Administrator';
  const dc = clean(dcHost) || 'DC-HOST';
  const dom = clean(domain) || 'DOMAIN.LOCAL';
  const addAdminPart = isAdminMember ? '' : ` & net localgroup Administrators "${acct}" /add`;
  const dnsResetPs = `$pub=@('8.8.8.8','8.8.4.4','1.1.1.1','1.0.0.1','9.9.9.9');Get-NetAdapter|Where-Object Status -eq 'Up'|ForEach-Object{$idx=$_.ifIndex;$d=(Get-DnsClientServerAddress -InterfaceIndex $idx -AddressFamily IPv4 -EA 0).ServerAddresses;if($d|Where-Object{$pub -contains $_}){Set-DnsClientServerAddress -InterfaceIndex $idx -ResetServerAddresses -EA 0}}`;
  const svcAndNtpPs = `${dnsResetPs};foreach($s in 'Dnscache','LanmanWorkstation','Netlogon','W32Time'){Set-Service $s -StartupType Automatic -EA 0;Start-Service $s -EA 0};$u=New-Object Net.Sockets.UdpClient;$u.Client.ReceiveTimeout=2500;try{$u.Connect('${dc}',123);$b=New-Object byte[] 48;$b[0]=0x1B;$null=$u.Send($b,48);$r=$u.Receive([ref](New-Object Net.IPEndPoint([Net.IPAddress]::Any,0)));$i=[BitConverter]::ToUInt32([byte[]]@($r[43],$r[42],$r[41],$r[40]),0);Set-Date ((New-Object DateTime(1900,1,1,0,0,0,'Utc')).AddSeconds($i).ToLocalTime())}catch{}finally{$u.Close()}`;
  return {
    allInOneDomainFix: `powershell -NoProfile -ExecutionPolicy Bypass -Command "${svcAndNtpPs}" & reg add "HKLM\\SYSTEM\\CurrentControlSet\\Services\\W32Time\\Config" /v MaxPosPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f & reg add "HKLM\\SYSTEM\\CurrentControlSet\\Services\\W32Time\\Config" /v MaxNegPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f & w32tm /config /syncfromflags:domhier /update & w32tm /resync /rediscover /force & ipconfig /flushdns & ipconfig /registerdns & klist -li 0x3e7 purge & nltest /sc_reset:${dom}\\${dc} & gpupdate /force`,
    resetPublicDns: `powershell -NoProfile -ExecutionPolicy Bypass -Command "${dnsResetPs}" & ipconfig /flushdns & ipconfig /registerdns`,
    enableOnly: `net user "${acct}" /active:yes${addAdminPart}`,
    enableWithPwd: `net user "${acct}" "YourNewPass123!" /active:yes & net localgroup Administrators "${acct}" /add & powershell -NoProfile -Command "$u=[ADSI]'WinNT://./${acct},user';$u.UserFlags=($u.UserFlags.Value -bor 0x10000);$u.SetInfo()"`,
    fixClock: `sc config w32time start= auto & reg add "HKLM\\SYSTEM\\CurrentControlSet\\Services\\W32Time\\Config" /v MaxPosPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f & reg add "HKLM\\SYSTEM\\CurrentControlSet\\Services\\W32Time\\Config" /v MaxNegPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f & net stop w32time & net start w32time & w32tm /config /syncfromflags:domhier /update & w32tm /resync /rediscover /force & w32tm /stripchart /computer:${dc} /dataonly /samples:1`,
    forceStepClock: `powershell -NoProfile -Command "$u=New-Object Net.Sockets.UdpClient;$u.Client.ReceiveTimeout=2500;$u.Connect('${dc}',123);$b=New-Object byte[] 48;$b[0]=0x1B;$null=$u.Send($b,48);$r=$u.Receive([ref](New-Object Net.IPEndPoint([Net.IPAddress]::Any,0)));$u.Close();$i=[BitConverter]::ToUInt32([byte[]]@($r[43],$r[42],$r[41],$r[40]),0);Set-Date ((New-Object DateTime(1900,1,1,0,0,0,'Utc')).AddSeconds($i).ToLocalTime())" & w32tm /resync /force`,
    verifyTrust: `nltest /sc_reset:${dom}\\${dc} & nltest /sc_verify:${dom} & gpupdate /force & net localgroup Administrators`,
  };
}

async function copyCmdToClipboard(cmdText, label) {
  try {
    await navigator.clipboard.writeText(cmdText);
    showToast(`Copied ${label} to clipboard`, 'success');
  } catch (_) {
    showToast(`Copy failed — select command text manually`, 'warning', 4000);
  }
}

async function openEnableLocalAdminModal() {
  setBusy(1, 'SCANNING LOCAL ACCOUNTS');
  let prevRes = null;
  try {
    prevRes = await window.ittoolkit.actions.run('enable_local_admin', 'Preview', {});
  } finally {
    setBusy(-1);
  }

  const pd = (prevRes && prevRes.data) || {};
  const candidates = Array.isArray(pd.candidates) ? pd.candidates : [];
  const enabledAdmins = Array.isArray(pd.enabledAdmins) ? pd.enabledAdmins : [];

  const elevateNoticeHtml = !state.isAdmin
    ? `<div class="callout warning" style="margin-bottom:10px;">
        <div>
          <div class="mono"><b>IT Toolkit is running as USER (asInvoker)</b> &mdash; even on an admin login, Windows requires elevation before modifying local accounts.</div>
          <div class="inline-actions" style="margin-top:8px;">
            <button id="btn-la-elevate" class="retro-btn primary compact">[ ELEVATE NOW (UAC) ]</button>
            <button id="btn-la-rescue" class="retro-btn compact">[ CAN'T ELEVATE? RESCUE ]</button>
          </div>
        </div>
      </div>`
    : '';

  if (candidates.length === 0) {
    const enabledText = enabledAdmins.length
      ? `Already enabled local admin(s): ${enabledAdmins.map((u) => `.\\${u}`).join(', ')}`
      : 'No disabled or locked existing local accounts exist on this PC (new account creation is disabled).';
    const resAction = await openFormModal({
      title: 'Enable Existing Local Admin',
      html: `${elevateNoticeHtml}<div class="callout info"><div class="mono">${escapeHtml(enabledText)}</div></div>`,
      okLabel: 'CLOSE',
      hideCancel: true,
      onRender: (root) => {
        const elBtn = root.querySelector('#btn-la-elevate');
        if (elBtn) {
          elBtn.onclick = async () => {
            const ok = await window.ittoolkit.system.elevate();
            if (!ok) showToast('Elevation cancelled or failed — use [ CAN\'T ELEVATE? RESCUE ]', 'warning', 4500);
          };
        }
        const rBtn = root.querySelector('#btn-la-rescue');
        if (rBtn) {
          rBtn.onclick = () => {
            if (state.activeModalClose) state.activeModalClose();
            openUacRescueModal();
          };
        }
      },
    });
    void resAction;
    return null;
  }

  const optionsHtml = candidates.map((c) => {
    const roleLabel = c.isBuiltInAdmin ? 'LOCAL ADMIN / Built-in' : c.isAdminMember ? 'LOCAL ADMIN' : 'LOCAL USER';
    const stateLabel = (c.disabled && c.lockout) ? 'DISABLED & LOCKED' : c.disabled ? 'DISABLED' : 'LOCKED';
    return `<option value="${escapeHtml(c.name)}" data-is-admin="${c.isAdminMember ? '1' : '0'}" data-is-builtin="${c.isBuiltInAdmin ? '1' : '0'}">.\\${escapeHtml(c.name)} — [${roleLabel}] [${stateLabel}]</option>`;
  }).join('');

  const unElevatedView = !state.isAdmin;
  const form = await openFormModal({
    title: 'Enable Existing Local Admin',
    okLabel: unElevatedView ? 'ELEVATE NOW' : 'ENABLE ACCOUNT',
    cancelLabel: 'CLOSE',
    html: `
      ${elevateNoticeHtml}
      <div class="callout info" style="margin-bottom:10px;">
        <span class="mono">Only existing local accounts already on this PC are listed. No new user account will be created.</span>
      </div>
      <div class="form-field">
        <label for="fm-la-account">Existing Local Account${unElevatedView ? ' (Preview)' : ''}</label>
        <select id="fm-la-account">${optionsHtml}</select>
      </div>
      <div id="fm-la-gpo-warn" class="callout warning hidden" style="margin-bottom:10px;">
        <span class="mono">Note: Domain GPO may re-disable built-in Administrator on reboot/gpupdate; prefer another existing local account if listed, or manage via AD GPO / Windows LAPS.</span>
      </div>
      ${unElevatedView ? '' : `
      <div id="fm-la-add-wrap" class="form-field hidden">
        <label><input id="fm-la-add-admin" type="checkbox" /> Add to local Administrators group (for break-glass UAC)</label>
      </div>
      <div class="form-field">
        <label for="fm-la-pass">New Password (Optional)</label>
        <input id="fm-la-pass" type="password" autocomplete="off" placeholder="Leave blank to keep current password" />
      </div>
      <div class="form-field">
        <label for="fm-la-pass2">Confirm New Password</label>
        <input id="fm-la-pass2" type="password" autocomplete="off" placeholder="Repeat only if setting a new password" />
        <div class="kv-label">Passed via memory pipe only &mdash; never saved or logged.</div>
      </div>
      <div id="fm-la-err" class="mono hidden" style="color: var(--error); margin-top:6px;"></div>`}
      <div class="env-card" style="margin-top:10px;">
        <b>JARVIS / SYSTEM CMD (No UAC Needed)</b>
        <div id="fm-la-jarvis-preview" class="cmd-box mono" style="margin:6px 0 8px 0; font-size:11.5px;"></div>
        <div class="inline-actions">
          <button type="button" id="btn-la-copy-enable" class="retro-btn compact">[ COPY ENABLE CMD ]</button>
          <button type="button" id="btn-la-copy-pwd" class="retro-btn compact">[ COPY ENABLE + PASSWORD CMD ]</button>
        </div>
      </div>`,
    onRender: (root) => {
      const sel = root.querySelector('#fm-la-account');
      const gpoWarn = root.querySelector('#fm-la-gpo-warn');
      const wrap = root.querySelector('#fm-la-add-wrap');
      const cb = root.querySelector('#fm-la-add-admin');
      const jarvisBox = root.querySelector('#fm-la-jarvis-preview');
      const getSelectedJarvis = () => {
        const opt = sel.options[sel.selectedIndex];
        const acct = sel.value || 'Administrator';
        const isAdm = opt && opt.dataset.isAdmin === '1';
        const domTest = state.diagTests.find((t) => t.id === 'dom_membership');
        const dcTest = state.diagTests.find((t) => t.id === 'dom_dc_reach');
        return buildJarvisCommands({
          accountName: acct,
          isAdminMember: Boolean(isAdm),
          dcHost: (dcTest && dcTest.data && dcTest.data.dcHost) || 'bua-dc1.bua.local',
          domain: (domTest && domTest.data && domTest.data.domain) || (state.identity && state.identity.partOfDomain ? state.identity.domainOrWorkgroup : 'BUA.local'),
        });
      };
      const syncSelectionState = () => {
        const opt = sel.options[sel.selectedIndex];
        const isAdm = opt && opt.dataset.isAdmin === '1';
        const isBuiltIn = opt && opt.dataset.isBuiltin === '1';
        if (gpoWarn) gpoWarn.classList.toggle('hidden', !isBuiltIn);
        if (wrap && cb) {
          wrap.classList.toggle('hidden', Boolean(isAdm));
          cb.checked = !isAdm;
        }
        if (jarvisBox) jarvisBox.textContent = getSelectedJarvis().enableOnly;
      };
      sel.onchange = syncSelectionState;
      syncSelectionState();

      const cEn = root.querySelector('#btn-la-copy-enable');
      if (cEn) cEn.onclick = () => copyCmdToClipboard(getSelectedJarvis().enableOnly, 'Enable CMD');
      const cPw = root.querySelector('#btn-la-copy-pwd');
      if (cPw) cPw.onclick = () => copyCmdToClipboard(getSelectedJarvis().enableWithPwd, 'Enable + Password CMD');

      const elBtn = root.querySelector('#btn-la-elevate');
      if (elBtn) {
        elBtn.onclick = async () => {
          const ok = await window.ittoolkit.system.elevate();
          if (!ok) showToast('Elevation cancelled or failed — use [ CAN\'T ELEVATE? RESCUE ]', 'warning', 4500);
        };
      }
      const rBtn = root.querySelector('#btn-la-rescue');
      if (rBtn) {
        rBtn.onclick = () => {
          if (state.activeModalClose) state.activeModalClose();
          openUacRescueModal();
        };
      }
    },
    onConfirm: (root) => {
      if (unElevatedView) return { elevateOnly: true };
      const sel = root.querySelector('#fm-la-account');
      const accountName = sel.value;
      const opt = sel.options[sel.selectedIndex];
      const isAdm = opt && opt.dataset.isAdmin === '1';
      const addToAdmins = !isAdm && root.querySelector('#fm-la-add-admin').checked;
      const password = root.querySelector('#fm-la-pass').value;
      const password2 = root.querySelector('#fm-la-pass2').value;
      const errEl = root.querySelector('#fm-la-err');
      if (password && password !== password2) {
        errEl.textContent = 'Passwords do not match.';
        errEl.classList.remove('hidden');
        return false;
      }
      errEl.classList.add('hidden');
      return { accountName, addToAdmins, password };
    },
  });
  $('form-modal-body').innerHTML = '';
  if (!form) return null;
  if (form.elevateOnly) {
    const ok = await window.ittoolkit.system.elevate();
    if (!ok) showToast('Elevation cancelled or failed — click [ CAN\'T ELEVATE? ] for rescue steps', 'warning', 4500);
    return null;
  }

  let credPayload = null;
  const runParams = {
    AccountName: form.accountName,
    AddToAdmins: Boolean(form.addToAdmins),
  };
  if (form.password) {
    credPayload = { username: form.accountName, password: form.password };
    form.password = '';
    runParams._credentials = credPayload;
  }

  setBusy(1, `ENABLING .\\${form.accountName}`);
  let res = null;
  try {
    res = await window.ittoolkit.actions.run('enable_local_admin', 'Apply', runParams);
  } finally {
    if (credPayload) {
      credPayload.password = '';
      credPayload = null;
    }
    if (runParams._credentials) {
      runParams._credentials.password = '';
      delete runParams._credentials;
    }
    setBusy(-1);
  }

  state.undoIds = await window.ittoolkit.actions.getUndoIds();
  renderRepairs();
  showToast(res.summary, res.status === 'ok' ? 'success' : 'error', 4500);

  if (res.status === 'ok' && state.diagTests.some((t) => t.id === 'dom_local_admins')) {
    const diagRes = await window.ittoolkit.diagnose.runOne('diag_domain.ps1', 'dom_local_admins');
    if (diagRes && diagRes.data && Array.isArray(diagRes.data.tests)) {
      mergeDiagResults(diagRes.data.tests);
      renderDiagTests();
    }
  }
  return res;
}

async function openUacRescueModal() {
  setBusy(1, 'ANALYZING DOMAIN');
  let tests = [];
  try {
    const res = await window.ittoolkit.diagnose.runOne('diag_domain.ps1', '');
    if (res && res.data && Array.isArray(res.data.tests)) {
      tests = res.data.tests;
      mergeDiagResults(tests);
      renderDiagTests();
    }
  } finally {
    setBusy(-1);
  }

  const byId = new Map(tests.map((t) => [t.id, t]));
  const mem = byId.get('dom_membership');
  const dc = byId.get('dom_dc_reach');
  const trust = byId.get('dom_trust');
  const skew = byId.get('dom_time_skew');
  const la = byId.get('dom_local_admins');

  const memData = (mem && mem.data) || {};
  const dcData = (dc && dc.data) || {};
  const trustData = (trust && trust.data) || {};
  const skewData = (skew && skew.data) || {};
  const laData = (la && la.data) || {};

  const netbios = memData.netbios || 'DOMAIN';
  const targetDomain = memData.domain || (state.identity && state.identity.partOfDomain ? state.identity.domainOrWorkgroup : '');
  const targetDc = dcData.dcHost || skewData.dcHost || '';
  const targetPc = memData.pcName || (state.identity && state.identity.pcName) || '';
  const cachedLogons = memData.cachedLogonsCount;
  const localAdmins = Array.isArray(laData.enabled) ? laData.enabled : [];
  const disabledLocalAdmins = Array.isArray(laData.disabled) ? laData.disabled : [];
  const svcs = trustData.services || {};
  const netlogonStatus = (svcs.Netlogon && svcs.Netlogon.status) || 'Unknown';
  const w32Status = (svcs.W32Time && svcs.W32Time.status) || 'Unknown';
  const winrmStatus = (svcs.WinRM && svcs.WinRM.status) || 'Unknown';
  const hasSkewFail = skew && skew.status === 'fail';
  const hasSkewWarn = skew && skew.status === 'warn';
  const hasTrustFail = trust && trust.status === 'fail';
  const hasDcFail = dc && dc.status === 'fail';
  const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);

  let causeCls = 'info';
  let causeText = 'Choose any repair method below — Methods 1–4 require zero local UAC elevation.';
  if (hasSkewFail) {
    causeCls = 'error';
    causeText = `ROOT CAUSE: Kerberos clock skew — ${escapeHtml(skew.summary)}`;
  } else if (hasTrustFail) {
    causeCls = 'error';
    causeText = `ROOT CAUSE: AD trust failure — ${escapeHtml(trust.summary)}`;
  } else if (hasDcFail) {
    causeCls = 'error';
    causeText = `ROOT CAUSE: Domain Controller unreachable — ${escapeHtml(dc.summary)}`;
  } else if (hasSkewWarn || (trust && trust.status === 'warn') || (dc && dc.status === 'warn')) {
    causeCls = 'warning';
    const parts = [];
    if (hasSkewWarn) parts.push(skew.summary);
    if (trust && trust.status === 'warn') parts.push(trust.summary);
    if (dc && dc.status === 'warn') parts.push(dc.summary);
    causeText = `WARNING: ${escapeHtml(parts.join(' | '))}`;
  }

  const clockCompareHtml = (skewData.localTime && skewData.dcTime)
    ? `<div class="kv-grid" style="margin:8px 0 0 0;">
        <div><div class="kv-label">PC Clock</div><div class="kv-value mono"><b>${escapeHtml(skewData.localTime)}</b></div></div>
        <div><div class="kv-label">DC Clock (${escapeHtml(skewData.dcHost || 'DC')})</div><div class="kv-value mono"><b>${escapeHtml(skewData.dcTime)}</b></div></div>
      </div>`
    : '';

  const svcSummaryHtml = memData.partOfDomain
    ? `<div class="mono muted" style="margin-top:6px;">Services: Netlogon=<b>${escapeHtml(netlogonStatus)}</b> &middot; W32Time=<b>${escapeHtml(w32Status)}</b> &middot; WinRM=<b>${escapeHtml(winrmStatus)}</b> &middot; CachedLogonsCount=<b>${escapeHtml(cachedLogons !== null && cachedLogons !== undefined ? cachedLogons : '?')}</b></div>`
    : '';

  const cachedAdviceHtml = cachedLogons === 0
    ? '<div class="mono" style="color: var(--error); margin-top:4px;">CachedLogonsCount=<b>0</b> — offline cached domain logon is <b>BLOCKED by GPO</b> on this PC.</div>'
    : `<div class="mono" style="margin-top:4px;">CachedLogonsCount=<b>${escapeHtml(cachedLogons !== null && cachedLogons !== undefined ? cachedLogons : '10')}</b> — unplug Ethernet &rarr; sign in as <b>${escapeHtml(netbios)}\\DomainAdmin</b> &rarr; plug Ethernet back in.</div>`;

  const localBtnsHtml = localAdmins.length
    ? localAdmins.map((u) => `<button type="button" class="retro-btn compact" data-copy-sam=".\\${escapeHtml(u)}">[ COPY .\\${escapeHtml(u)} ]</button>`).join(' ')
    : disabledLocalAdmins.length
      ? `<span class="badge warning">Disabled: ${escapeHtml(disabledLocalAdmins.map((u) => `.\\${u}`).join(', '))}</span>`
      : '<span class="muted mono">None enabled</span>';

  const targetAcct = disabledLocalAdmins[0] || localAdmins[0] || 'Administrator';
  const jarvis = buildJarvisCommands({
    accountName: targetAcct,
    isAdminMember: true,
    dcHost: targetDc || 'DC-HOST',
    domain: targetDomain || 'DOMAIN.LOCAL',
  });

  await openFormModal({
    title: 'Domain Problem Solver — Multi-Method (No UAC Required)',
    okLabel: 'CLOSE',
    hideCancel: true,
    html: `
      <div class="callout ${causeCls}">
        <div>
          <div class="mono"><b>${causeText}</b></div>
          ${clockCompareHtml}
          ${svcSummaryHtml}
        </div>
      </div>

      <div class="env-card">
        <b>Method 1 &mdash; Instant User-Mode Fix (0 UAC)</b>
        <div class="mono muted" style="margin-top:4px;">Flushes DNS, purges stale user Kerberos tickets, refreshes user GPO, and re-checks DC/clock/services.</div>
        <div class="inline-actions" style="margin-top:8px;">
          <button type="button" id="btn-dom-m1-run" class="retro-btn primary compact" ${integrityBlocked ? 'disabled' : ''}>[ RUN FLUSH DNS + KERBEROS PURGE + USER GPO ]</button>
        </div>
        <div id="dom-m1-out" class="repair-out mono hidden" style="margin-top:8px;"></div>
      </div>

      <div class="env-card">
        <b>Method 2 &mdash; Active Directory Direct Check &amp; Re-Enable via LDAP (0 Local UAC)</b>
        <div class="mono muted" style="margin-top:4px;">Connects straight to the Domain Controller over LDAP: re-enables/unlocks <b>${escapeHtml(targetPc || 'PC')}$</b> in AD and checks whether an admin account is locked/disabled/expired.</div>
        <div class="two-col" style="margin-top:8px; gap:8px;">
          <div class="form-field" style="margin:0;"><label for="dm-ldap-domain">Domain</label><input id="dm-ldap-domain" type="text" value="${escapeHtml(targetDomain)}" placeholder="campus.edu" /></div>
          <div class="form-field" style="margin:0;"><label for="dm-ldap-check">Check Account (Optional)</label><input id="dm-ldap-check" type="text" placeholder="Same as admin user" autocomplete="off" /></div>
          <div class="form-field" style="margin:0;"><label for="dm-ldap-user">Domain Admin User</label><input id="dm-ldap-user" type="text" placeholder="${escapeHtml(netbios)}\\admin" autocomplete="off" /></div>
          <div class="form-field" style="margin:0;"><label for="dm-ldap-pass">Password (memory pipe only)</label><input id="dm-ldap-pass" type="password" autocomplete="off" /></div>
        </div>
        <div class="inline-actions" style="margin-top:8px;">
          <button type="button" id="btn-dom-m2-run" class="retro-btn primary compact" ${integrityBlocked ? 'disabled' : ''}>[ CHECK &amp; FIX PC IN AD (LDAP) ]</button>
        </div>
        <div id="dom-m2-out" class="repair-out mono hidden" style="margin-top:8px;"></div>
      </div>

      <div class="env-card">
        <b>Method 3 &mdash; Remote Fix via WinRM (0 Local UAC)</b>
        <div class="mono muted" style="margin-top:4px;">Repairs DNS, AD services, W32Time/clock, SYSTEM Kerberos tickets, and secure channel remotely over WinRM (5985/5986).</div>
        <div class="two-col" style="margin-top:8px; gap:8px;">
          <div class="form-field" style="margin:0;"><label for="dm-winrm-host">Target PC (Hostname / IP)</label><input id="dm-winrm-host" type="text" value="${escapeHtml(targetPc)}" placeholder="LAB-PC-01" /></div>
          <div class="form-field" style="margin:0;"><label for="dm-winrm-domain">Domain (Optional)</label><input id="dm-winrm-domain" type="text" value="${escapeHtml(targetDomain)}" placeholder="campus.edu" /></div>
          <div class="form-field" style="margin:0;"><label for="dm-winrm-user">Admin User</label><input id="dm-winrm-user" type="text" placeholder="${escapeHtml(netbios)}\\admin" autocomplete="off" /></div>
          <div class="form-field" style="margin:0;"><label for="dm-winrm-pass">Password (memory pipe only)</label><input id="dm-winrm-pass" type="password" autocomplete="off" /></div>
        </div>
        <div class="inline-actions" style="margin-top:8px;">
          <button type="button" id="btn-dom-m3-run" class="retro-btn primary compact" ${integrityBlocked ? 'disabled' : ''}>[ RUN REMOTE WINRM FIX ]</button>
        </div>
        <div id="dom-m3-out" class="repair-out mono hidden" style="margin-top:8px;"></div>
      </div>

      <div class="env-card">
        <b>Method 4 &mdash; RMM / JARVIS SYSTEM One-Liner &amp; Export Offline Fix Bundle (0 UAC)</b>
        <div class="mono muted" style="margin-top:4px;">No passwords saved. Auto-filled for <b>${escapeHtml(targetDc || 'DC-HOST')}</b> / <b>${escapeHtml(targetDomain || 'DOMAIN.LOCAL')}</b>.</div>
        <div class="inline-actions" style="margin-top:8px;">
          <button type="button" id="btn-jarvis-all" class="retro-btn primary compact">[ COPY ALL-IN-ONE SYSTEM DOMAIN FIX ]</button>
          <button type="button" id="btn-dom-m4-export" class="retro-btn compact" ${integrityBlocked ? 'disabled' : ''}>[ EXPORT OFFLINE FIX BUNDLE (.ps1 + .cmd) ]</button>
        </div>
        <div class="inline-actions" style="margin-top:6px;">
          <button type="button" id="btn-jarvis-clock" class="retro-btn compact">[ COPY CLOCK + W32TIME ]</button>
          <button type="button" id="btn-jarvis-step" class="retro-btn compact">[ COPY DC NTP STEP ]</button>
          <button type="button" id="btn-jarvis-dns" class="retro-btn compact">[ COPY RESET DNS ]</button>
          <button type="button" id="btn-jarvis-verify" class="retro-btn compact">[ COPY VERIFY/RESET TRUST ]</button>
        </div>
        <div id="dom-m4-out" class="repair-out mono hidden" style="margin-top:8px;"></div>
      </div>

      <div class="env-card">
        <b>Method 5 &mdash; Physical / Offline Alternatives</b>
        <div class="mono" style="margin-top:4px;"><b>Cached Domain Admin Logon:</b></div>
        ${cachedAdviceHtml}
        <div class="mono" style="margin-top:8px;"><b>Zero-Password BIOS/UEFI Clock Fix${hasSkewFail ? ' (Recommended for high clock skew)' : ''}:</b> Hold <b>Shift + Restart</b> &rarr; Troubleshoot &rarr; Advanced options &rarr; <b>UEFI Firmware Settings</b> &rarr; set clock to <b>${escapeHtml(skewData.dcTime || 'actual local time')}</b> &rarr; Save &amp; Reboot.</div>
        <div class="inline-actions" style="margin-top:8px;">
          <span class="kv-label" style="margin:0;">Existing Local Admin(s):</span>
          ${localBtnsHtml}
        </div>
      </div>`,
    onRender: (root) => {
      const renderBox = (sel, res) => {
        const el = root.querySelector(sel);
        if (!el) return;
        el.classList.remove('hidden');
        const lines = [res.summary];
        if (Array.isArray(res.changed) && res.changed.length > 0) {
          lines.push(...res.changed.map((c) => `• [${c.type}] ${c.target} -> ${c.after}`));
        }
        if (Array.isArray(res.messages) && res.messages.length > 0) {
          lines.push(...res.messages);
        }
        el.innerHTML = linkifyText(lines.filter(Boolean).join('\n'));
      };

      const m1Btn = root.querySelector('#btn-dom-m1-run');
      if (m1Btn) {
        m1Btn.onclick = async () => {
          m1Btn.disabled = true;
          try {
            const r = await window.ittoolkit.actions.run('domain_fix_toolkit', 'Apply', { Method: 'UserQuickFix', TargetDomain: targetDomain });
            renderBox('#dom-m1-out', r);
            showToast(r.summary, r.status === 'ok' ? 'success' : 'warning', 4500);
          } finally {
            m1Btn.disabled = integrityBlocked;
          }
        };
      }

      const m2Btn = root.querySelector('#btn-dom-m2-run');
      if (m2Btn) {
        m2Btn.onclick = async () => {
          const domVal = root.querySelector('#dm-ldap-domain').value.trim();
          const chkVal = root.querySelector('#dm-ldap-check').value.trim();
          const usrVal = root.querySelector('#dm-ldap-user').value.trim();
          const pwdEl = root.querySelector('#dm-ldap-pass');
          const pwdVal = pwdEl.value;
          pwdEl.value = '';
          if (!domVal || !usrVal || !pwdVal) {
            renderBox('#dom-m2-out', { summary: 'Domain, Domain Admin User, and Password are required.', changed: [], messages: [] });
            return;
          }
          let creds = { username: usrVal, password: pwdVal };
          m2Btn.disabled = true;
          try {
            const r = await window.ittoolkit.actions.run('domain_fix_toolkit', 'Apply', {
              Method: 'AdLdapCheckRepair',
              TargetDomain: domVal,
              CheckAccount: chkVal,
              _credentials: creds,
            });
            renderBox('#dom-m2-out', r);
            showToast(r.summary, r.status === 'ok' ? 'success' : r.status === 'warn' ? 'warning' : 'error', 5000);
          } finally {
            creds.password = '';
            creds = null;
            m2Btn.disabled = integrityBlocked;
          }
        };
      }

      const m3Btn = root.querySelector('#btn-dom-m3-run');
      if (m3Btn) {
        m3Btn.onclick = async () => {
          const hostVal = root.querySelector('#dm-winrm-host').value.trim();
          const domVal = root.querySelector('#dm-winrm-domain').value.trim();
          const usrVal = root.querySelector('#dm-winrm-user').value.trim();
          const pwdEl = root.querySelector('#dm-winrm-pass');
          const pwdVal = pwdEl.value;
          pwdEl.value = '';
          if (!hostVal || !usrVal || !pwdVal) {
            renderBox('#dom-m3-out', { summary: 'Target PC, Admin User, and Password are required.', changed: [], messages: [] });
            return;
          }
          let creds = { username: usrVal, password: pwdVal };
          m3Btn.disabled = true;
          try {
            const r = await window.ittoolkit.actions.run('domain_fix_toolkit', 'Apply', {
              Method: 'RemoteWinRM',
              TargetComputer: hostVal,
              TargetDomain: domVal,
              _credentials: creds,
            });
            renderBox('#dom-m3-out', r);
            showToast(r.summary, r.status === 'ok' ? 'success' : r.status === 'warn' ? 'warning' : 'error', 5000);
          } finally {
            creds.password = '';
            creds = null;
            m3Btn.disabled = integrityBlocked;
          }
        };
      }

      const m4Btn = root.querySelector('#btn-dom-m4-export');
      if (m4Btn) {
        m4Btn.onclick = async () => {
          m4Btn.disabled = true;
          try {
            const r = await window.ittoolkit.actions.run('domain_fix_toolkit', 'Apply', {
              Method: 'ExportBundle',
              TargetDomain: targetDomain,
            });
            renderBox('#dom-m4-out', r);
            showToast(r.summary, r.status === 'ok' ? 'success' : 'error', 5000);
            if (r.status === 'ok' && r.data && r.data.bundleDir) {
              window.ittoolkit.system.openPath(r.data.bundleDir);
            }
          } finally {
            m4Btn.disabled = integrityBlocked;
          }
        };
      }

      const bindCopy = (id, text, label) => {
        const b = root.querySelector(id);
        if (b) b.onclick = () => copyCmdToClipboard(text, label);
      };
      bindCopy('#btn-jarvis-all', jarvis.allInOneDomainFix, 'All-in-One SYSTEM Domain Fix CMD');
      bindCopy('#btn-jarvis-clock', jarvis.fixClock, 'Clock + W32Time Harden CMD');
      bindCopy('#btn-jarvis-step', jarvis.forceStepClock, 'DC NTP Step CMD');
      bindCopy('#btn-jarvis-dns', jarvis.resetPublicDns, 'Reset Public DNS CMD');
      bindCopy('#btn-jarvis-verify', jarvis.verifyTrust, 'Verify/Reset Trust CMD');

      root.querySelectorAll('[data-copy-sam]').forEach((btn) => {
        btn.onclick = async () => {
          const val = btn.dataset.copySam;
          try {
            await navigator.clipboard.writeText(val);
            showToast(`Copied ${val} to clipboard`, 'success');
          } catch (_) {
            showToast(`Type ${val} at the UAC prompt`, 'info', 4000);
          }
        };
      });
    },
  });
  $('form-modal-body').innerHTML = '';
}

/* --- EVENTS --- */
function bindEvents() {
  $('btn-min').onclick = () => window.ittoolkit.window.minimize();
  $('btn-max').onclick = () => window.ittoolkit.window.maximize();
  $('btn-close').onclick = () => window.ittoolkit.window.close();
  const handleElevate = async () => {
    const ok = await window.ittoolkit.system.elevate();
    if (!ok) {
      showToast('Elevation cancelled or failed — click [ CAN\'T ELEVATE? ] for rescue steps', 'warning', 5500);
    }
  };
  $('btn-elevate').onclick = handleElevate;
  $('btn-uac-rescue').onclick = () => openUacRescueModal();
  $('btn-cleanup-elevate').onclick = handleElevate;
  $('btn-refresh-id').onclick = () => { loadIdentity(); refreshMetrics(); showToast('System data refreshed', 'info', 1800); };
  $('btn-sidebar-toggle').onclick = async () => {
    const next = await window.ittoolkit.settings.update({ sidebarCollapsed: !(state.settings && state.settings.sidebarCollapsed) });
    applySettings(next);
  };
  $('terminal-header').onclick = toggleTerminal;
  $('terminal-header').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleTerminal(); } };

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.onclick = () => switchScreen(btn.dataset.screen);
  });

  // Dashboard quick actions
  $('qa-install-preset').onclick = () => {
    const id = $('dash-preset-select').value;
    if (!id) { showToast('Select a preset first', 'warning'); return; }
    const all = [...(state.catalog.presets || []), ...(state.catalog.userPresets || [])];
    const p = all.find((x) => x.id === id);
    if (p) {
      state.selectedAppIds = new Set(p.apps);
      switchScreen('install');
      $('install-preset-select').value = id;
    }
  };
  const goScan = () => { switchScreen('diagnose'); $('btn-diag-all').click(); };
  const goCleanup = () => { switchScreen('cleanup'); };
  $('qa-scan').onclick = goScan;
  $('btn-dash-scan').onclick = goScan;
  $('qa-cleanup').onclick = goCleanup;
  $('btn-dash-cleanup').onclick = goCleanup;
  $('qa-report').onclick = () => { switchScreen('reports'); $('btn-report-new').click(); };

  // Install
  $('install-search').oninput = renderInstallScreen;
  $('install-preset-select').onchange = (e) => {
    const id = e.target.value;
    const all = [...(state.catalog.presets || []), ...(state.catalog.userPresets || [])];
    const p = all.find((x) => x.id === id);
    if (p) {
      state.selectedAppIds = new Set(p.apps);
      state.installQueueState = {};
      renderInstallScreen();
    }
  };
  $('btn-install-sel-visible').onclick = () => {
    for (const a of getFilteredInstallApps()) {
      if (!getAppMethodInfo(a).blocked) state.selectedAppIds.add(a.id);
    }
    renderInstallScreen();
  };
  $('btn-install-clear').onclick = () => {
    state.selectedAppIds.clear();
    state.installQueueState = {};
    $('install-summary').classList.add('hidden');
    renderInstallScreen();
  };
  $('btn-save-preset').onclick = async () => {
    const ids = [...state.selectedAppIds];
    if (!ids.length) { showToast('Select at least one app first', 'warning'); return; }
    const name = await openFormModal({
      title: 'Save As Preset',
      html: `<div class="form-field"><label for="fm-preset-name">Preset Name (${ids.length} apps)</label><input id="fm-preset-name" type="text" placeholder="e.g. Lab Room 204" /></div>`,
      okLabel: 'SAVE',
      onConfirm: (root) => {
        const val = root.querySelector('#fm-preset-name').value.trim();
        if (!val) return false;
        return val;
      },
    });
    if (!name) return;
    const saved = await window.ittoolkit.catalog.saveUserPreset(name, ids);
    state.catalog.userPresets.push(saved);
    populatePresetSelects();
    showToast(`Saved preset "${name}"`, 'success');
  };
  $('btn-install-run').onclick = async () => {
    const ids = [...state.selectedAppIds];
    if (!ids.length) { showToast('Select at least one app to install', 'warning'); return; }
    if (!state.isAdmin && selectionNeedsAdmin(ids)) {
      await window.ittoolkit.installer.savePending(ids, true);
      const ok = await window.ittoolkit.system.elevate();
      if (ok) return;
      await window.ittoolkit.installer.savePending([], false);
      showToast('Elevation cancelled or failed — click [ CAN\'T ELEVATE? ] for JARVIS/rescue steps', 'warning', 5500);
      return;
    }
    state.installRunning = true;
    state.installQueueState = {};
    ids.forEach((id) => { state.installQueueState[id] = { percent: 0, status: 'queued', text: 'Waiting...' }; });
    $('btn-install-run').disabled = true;
    $('btn-install-cancel').classList.remove('hidden');
    $('install-summary').classList.add('hidden');
    renderInstallScreen();
    setBusy(1, 'INSTALLING APPS');
    try {
      const sum = await window.ittoolkit.installer.run(ids, { isAdmin: state.isAdmin, internetUp: state.internetUp, wingetAvailable: state.wingetAvailable });
      $('install-summary').classList.remove('hidden');
      $('install-summary').textContent = `Done: ${sum.done} | Failed: ${sum.failed} | Cancelled: ${sum.cancelled}${sum.warnings ? ` | Warnings: ${sum.warnings}` : ''}`;
      if (sum.restartRequired) $('restart-banner').classList.remove('hidden');
      showToast(`Install finished (${sum.done} done, ${sum.failed} failed)`, sum.failed > 0 ? 'warning' : 'success');
      await refreshInstalledStatus();
    } finally {
      state.installRunning = false;
      setBusy(-1);
      $('btn-install-run').disabled = false;
      $('btn-install-cancel').classList.add('hidden');
      renderInstallScreen();
    }
  };
  $('btn-install-cancel').onclick = () => {
    window.ittoolkit.installer.cancel();
    showToast('Cancelling install queue...', 'warning');
  };

  // Apps
  $('btn-apps-scan').onclick = async () => {
    $('apps-tbody').innerHTML = '<tr><td colspan="7"><div class="empty-inline mono">SCANNING INSTALLED SOFTWARE...</div></td></tr>';
    setBusy(1, 'SCANNING INVENTORY');
    try {
      const res = await window.ittoolkit.apps.scan();
      state.inventory = (res.data && res.data.apps) || [];
      renderAppsTable();
      showToast(`Found ${state.inventory.length} installed apps`, 'success');
    } finally {
      setBusy(-1);
    }
  };
  $('btn-apps-check-all').onclick = async () => {
    if (!state.inventory.length) { showToast('Scan inventory first', 'warning'); return; }
    const targets = state.inventory.filter((a) => a.catalogId);
    const list = targets.length ? targets : getFilteredInventory().slice(0, 25);
    if (!list.length) return;
    const prog = $('apps-health-progress');
    prog.classList.remove('hidden');
    for (let i = 0; i < list.length; i++) {
      prog.textContent = `Checking ${i + 1}/${list.length}: ${list[i].name}`;
      await runSingleAppHealthCheck(list[i]);
      renderAppsTable();
    }
    prog.classList.add('hidden');
    showToast(`Health checked ${list.length} app(s)`, 'success');
  };
  $('apps-search').oninput = renderAppsTable;
  document.querySelectorAll('[data-apps-filter]').forEach((b) => {
    b.onclick = () => { state.appsFilter = b.dataset.appsFilter; renderAppsTable(); };
  });
  $('btn-app-detail-close').onclick = () => { state.selectedInventoryName = null; renderAppsTable(); renderAppDetail(null); };
  $('btn-apps-export').onclick = async () => {
    if (!state.inventory.length) { showToast('No inventory to export', 'warning'); return; }
    const p = await window.ittoolkit.apps.exportCsv(state.inventory);
    showToast('Inventory CSV exported', 'success');
    window.ittoolkit.system.openPath(p);
  };

  // Diagnose
  $('btn-diag-all').onclick = async () => {
    $('diag-groups').innerHTML = '<div class="empty-inline mono">RUNNING ALL DIAGNOSTIC TESTS...</div>';
    setBusy(1, 'RUNNING DIAGNOSTICS');
    try {
      const scan = await window.ittoolkit.diagnose.runAll();
      state.diagTests = scan.tests || [];
      renderDiagTests();
      renderDashboardScan(scan);
      showToast(`Scan complete — Score ${scan.healthScore}/100`, scan.healthScore >= 85 ? 'success' : scan.healthScore >= 60 ? 'warning' : 'error');
    } finally {
      setBusy(-1);
    }
  };
  $('btn-diag-domain').onclick = async () => {
    setBusy(1, 'DOMAIN & UAC CHECK');
    try {
      const res = await window.ittoolkit.diagnose.runOne('diag_domain.ps1', '');
      if (res.data && Array.isArray(res.data.tests) && res.data.tests.length > 0) {
        mergeDiagResults(res.data.tests);
        const priority = res.data.tests.find((t) => t.status === 'fail')
          || res.data.tests.find((t) => t.status === 'warn')
          || res.data.tests.find((t) => t.id === 'dom_local_admins')
          || res.data.tests[0];
        state.selectedDiagId = priority.id;
        renderDiagTests();
        const hasFail = res.data.tests.some((t) => t.status === 'fail');
        const hasWarn = res.data.tests.some((t) => t.status === 'warn');
        showToast(
          `Domain check complete (${res.data.tests.length} tests)`,
          hasFail ? 'error' : hasWarn ? 'warning' : 'success'
        );
      } else {
        showToast(res.summary || 'Domain check failed', 'error');
      }
    } finally {
      setBusy(-1);
    }
  };
  $('btn-diag-gpu').onclick = async () => {
    setBusy(1, 'GPU & DRIVERS CHECK');
    try {
      const res = await window.ittoolkit.diagnose.runOne('diag_drivers.ps1', '');
      if (res.data && Array.isArray(res.data.tests) && res.data.tests.length > 0) {
        mergeDiagResults(res.data.tests);
        const priority = res.data.tests.find((t) => t.status === 'fail')
          || res.data.tests.find((t) => t.status === 'warn')
          || res.data.tests.find((t) => t.id === 'drv_gpu_vendors')
          || res.data.tests[0];
        state.selectedDiagId = priority.id;
        renderDiagTests();
        const hasFail = res.data.tests.some((t) => t.status === 'fail');
        const hasWarn = res.data.tests.some((t) => t.status === 'warn');
        showToast(
          `GPU & drivers check complete (${res.data.tests.length} tests)`,
          hasFail ? 'error' : hasWarn ? 'warning' : 'success'
        );
      } else {
        showToast(res.summary || 'GPU & drivers check failed', 'error');
      }
    } finally {
      setBusy(-1);
    }
  };
  $('btn-diag-speed').onclick = async () => {
    setBusy(1, 'DISK SPEED TEST');
    try {
      const res = await window.ittoolkit.diagnose.runOne('diag_storage.ps1', 'st_speed');
      if (res.data && Array.isArray(res.data.tests)) {
        mergeDiagResults(res.data.tests);
        state.selectedDiagId = 'st_speed';
        renderDiagTests();
        showToast(res.data.tests[0].summary, 'info');
      }
    } finally {
      setBusy(-1);
    }
  };
  document.querySelectorAll('[data-diag-filter]').forEach((b) => {
    b.onclick = () => { state.diagFilter = b.dataset.diagFilter; renderDiagTests(); };
  });
  $('btn-diag-detail-close').onclick = () => { state.selectedDiagId = null; renderDiagDetail(null); renderDiagTests(); };

  // Disk Cleanup
  $('btn-dc-scan').onclick = scanAllDiskCleanup;
  $('btn-dc-select-safe').onclick = () => {
    const integrityBlocked = Boolean(state.integrity && !state.integrity.ok);
    if (integrityBlocked) return;
    for (const a of (state.actions || []).filter((x) => x.category === 'cleanup')) {
      if (a.risk === 'safe' && (!a.needsAdmin || state.isAdmin)) {
        state.diskCleanupSelected.add(a.id);
      }
    }
    renderDiskCleanup();
  };
  $('btn-dc-clear').onclick = () => {
    state.diskCleanupSelected.clear();
    renderDiskCleanup();
  };
  $('btn-dc-run').onclick = runSelectedDiskCleanup;

  // Cleanup (Lab Policy)
  $('btn-cleanup-check').onclick = refreshCleanup;
  $('btn-cleanup-apply-all').onclick = async () => {
    if (!state.isAdmin) { showToast('Admin required — click ELEVATE', 'warning'); return; }
    const previewRows = (state.cleanupTasks || []).map((t) =>
      `<tr><td>${escapeHtml(t.name)}</td><td><span class="badge">${escapeHtml(t.uiState || 'UNCHECKED')}</span></td></tr>`
    ).join('');
    const ok = await openFormModal({
      title: 'Apply Lab Standard',
      html: `<p style="margin-top:0;">This runs <b>Persist</b> on all ${state.cleanupTasks.length || 8} tasks in order:</p>
        <table class="retro-table"><thead><tr><th>Task</th><th>Current State</th></tr></thead><tbody>${previewRows}</tbody></table>`,
      okLabel: 'APPLY ALL',
    });
    if (!ok) return;
    setBusy(1, 'APPLYING LAB STANDARD');
    try {
      await window.ittoolkit.cleanup.runAll('Persist');
    } finally {
      setBusy(-1);
    }
    await refreshCleanup();
    showToast('Lab standard applied', 'success');
  };
  $('btn-cleanup-remove-all').onclick = async () => {
    if (!state.isAdmin) { showToast('Admin required — click ELEVATE', 'warning'); return; }
    const ok = await confirmAction('Remove All Lab Cleanup', 'Unregister all persistence and revert policies/settings where supported.', 'cleanup_*.ps1 -Mode Remove', 'REMOVE ALL', true);
    if (!ok) return;
    setBusy(1, 'REMOVING LAB CLEANUP');
    try {
      await window.ittoolkit.cleanup.runAll('Remove');
    } finally {
      setBusy(-1);
    }
    await refreshCleanup();
    showToast('Lab cleanup removed', 'info');
  };

  // AI Lab
  document.querySelectorAll('[data-ai-tab]').forEach((b) => {
    b.onclick = () => loadAiTab(b.dataset.aiTab);
  });
  $('btn-ai-refresh').onclick = () => loadAiTab(state.activeAiTab);

  // Internals
  document.querySelectorAll('[data-int-tab]').forEach((b) => {
    b.onclick = () => loadInternalsTab(b.dataset.intTab);
  });

  // Storage
  document.querySelectorAll('[data-stg-tab]').forEach((b) => {
    b.onclick = () => loadStorageTab(b.dataset.stgTab);
  });

  // Reports
  $('btn-reports-open-dir').onclick = () => window.ittoolkit.system.openFolder('reports');
  $('btn-report-new').onclick = async () => {
    const meta = await openFormModal({
      title: 'New Report',
      html: `
        <div class="form-field"><label for="fm-lab">Lab Name</label><input id="fm-lab" type="text" value="${escapeHtml(state.settings?.labName || '')}" /></div>
        <div class="form-field"><label for="fm-room">Room Number</label><input id="fm-room" type="text" value="${escapeHtml(state.settings?.roomNumber || '')}" /></div>
        <div class="form-field"><label for="fm-tech">Technician Name</label><input id="fm-tech" type="text" value="${escapeHtml(state.settings?.technicianName || '')}" /></div>`,
      okLabel: 'GENERATE',
      onConfirm: (root) => ({
        lab: root.querySelector('#fm-lab').value.trim(),
        room: root.querySelector('#fm-room').value.trim(),
        technician: root.querySelector('#fm-tech').value.trim(),
      }),
    });
    if (!meta) return;
    setBusy(1, 'GENERATING REPORT');
    try {
      await window.ittoolkit.reports.generate(meta);
      await renderReports();
      showToast('Report created (JSON, HTML, PDF)', 'success');
    } finally {
      setBusy(-1);
    }
  };
  $('btn-report-merge').onclick = async () => {
    const files = [...document.querySelectorAll('.rep-cb:checked')].map((c) => c.value);
    if (!files.length) { showToast('Select at least one report to merge', 'warning'); return; }
    const csv = await window.ittoolkit.reports.mergeCsv(files);
    showToast(`Merged ${files.length} report(s) to CSV`, 'success');
    window.ittoolkit.system.openPath(csv);
  };

  // Logs
  document.querySelectorAll('[data-log-view]').forEach((btn) => {
    btn.onclick = () => {
      state.logView = btn.dataset.logView;
      document.querySelectorAll('[data-log-view]').forEach((b) => b.classList.toggle('primary', b.dataset.logView === state.logView));
      $('session-log-card').classList.toggle('hidden', state.logView !== 'session');
      $('audit-log-card').classList.toggle('hidden', state.logView !== 'audit');
      if (state.logView === 'audit') loadAuditLog();
      else renderLogs();
    };
  });
  document.querySelectorAll('[data-log-filter]').forEach((btn) => {
    btn.onclick = () => {
      state.logFilter = btn.dataset.logFilter;
      document.querySelectorAll('[data-log-filter]').forEach((b) => b.classList.remove('primary'));
      btn.classList.add('primary');
      if (state.logView === 'audit') renderAuditLog();
      else renderLogs();
    };
  });
  $('logs-search').oninput = () => {
    if (state.logView === 'audit') renderAuditLog();
    else renderLogs();
  };
  $('btn-logs-export').onclick = async () => {
    const outPath = await window.ittoolkit.logs.export();
    showToast('Session log exported', 'success');
    window.ittoolkit.system.openPath(outPath);
  };
  $('btn-logs-open-dir').onclick = () => window.ittoolkit.system.openFolder('logs');

  $('btn-integrity-regen').onclick = async () => {
    const ok = await confirmAction(
      'Regenerate Integrity Manifest',
      'Only do this if you deliberately edited scripts/ or catalog/ files. This rewrites integrity.json with current file hashes.',
      'node tools/generate_integrity.js',
      'REGENERATE',
      true
    );
    if (!ok) return;
    state.integrity = await window.ittoolkit.integrity.regenerate();
    renderIntegrityUi();
    renderRepairs();
    renderDiskCleanup();
    updateInternalsStatusBadge();
    updateStorageStatusBadge();
    showToast('Integrity manifest regenerated', 'warning');
  };

  // Settings
  const saveQuick = async (partial) => {
    const next = await window.ittoolkit.settings.update(partial);
    applySettings(next);
    const pill = $('settings-saved');
    pill.classList.remove('hidden');
    setTimeout(() => { pill.classList.add('hidden'); }, 1500);
    showToast('Settings saved', 'success', 1500);
  };
  $('set-theme').onchange = (e) => saveQuick({ theme: e.target.value });
  $('set-fontScale').onchange = (e) => saveQuick({ fontScale: Number(e.target.value) });
  $('set-scanlines').onchange = (e) => saveQuick({ scanlines: e.target.checked });
  $('set-bootAnimation').onchange = (e) => saveQuick({ bootAnimation: e.target.checked });
  $('set-sidebarCollapsed').onchange = (e) => saveQuick({ sidebarCollapsed: e.target.checked });
  $('set-confirmBeforeAction').onchange = (e) => saveQuick({ confirmBeforeAction: e.target.checked });
  $('set-autoElevateOnStart').onchange = (e) => saveQuick({ autoElevateOnStart: e.target.checked });
  $('set-offlineMode').onchange = (e) => { saveQuick({ offlineMode: e.target.checked }); renderInstallScreen(); };
  $('set-defaultInstallScope').onchange = (e) => saveQuick({ defaultInstallScope: e.target.value });
  $('set-labStandardPreset').onchange = (e) => saveQuick({ labStandardPreset: e.target.value });
  $('set-driverSourcePath').onchange = (e) => saveQuick({ driverSourcePath: e.target.value.trim() });
  $('btn-save-settings').onclick = () => saveQuick({
    installTimeoutSec: Number($('set-installTimeoutSec').value) || 900,
    logRetentionDays: Number($('set-logRetentionDays').value) || 90,
    labStandardPreset: $('set-labStandardPreset').value,
    driverSourcePath: $('set-driverSourcePath').value.trim(),
    labName: $('set-labName').value.trim(),
    roomNumber: $('set-roomNumber').value.trim(),
    technicianName: $('set-technicianName').value.trim(),
  });
  $('btn-settings-open-dir').onclick = () => window.ittoolkit.system.openFolder('config');

  window.addEventListener('resize', updateSidebarCollapse);
  window.addEventListener('keydown', (e) => {
    if (state.bootVisible) { hideBoot(); return; }
    if (e.key === 'Escape' && state.activeModalClose) {
      e.preventDefault();
      state.activeModalClose();
      return;
    }
    if (e.key === '`' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
      e.preventDefault();
      toggleTerminal();
      return;
    }
    if (e.ctrlKey && !e.shiftKey && !e.altKey) {
      if (modalCloseStack.length > 0) return;
      if (e.key >= '1' && e.key <= '9') {
        e.preventDefault();
        switchScreen(SCREEN_ORDER[Number(e.key) - 1]);
      } else if (e.key === '0') {
        e.preventDefault();
        switchScreen(SCREEN_ORDER[9]);
      }
    }
  });
  $('boot-screen').onclick = hideBoot;
}

const screenCtx = {
  state,
  $,
  escapeHtml,
  asciiBar,
  barTone,
  formatDateYmd,
  formatBytesShort,
  linkifyText,
  showToast,
  setBusy,
  confirmAction,
  openFormModal,
  switchScreen,
  copyCmdToClipboard,
  refreshUndoIds: async () => {
    state.undoIds = await window.ittoolkit.actions.getUndoIds();
  },
};

async function init() {
  bindEvents();
  ['network', 'troubleshoot', 'updates', 'hardware', 'provisioning', 'assets', 'recovery', 'fleet', 'advanced_diag'].forEach((id) => {
    window.ITToolkitScreens?.[id]?.mount?.(screenCtx);
  });
  const [info, settings, initialLogs, logPath] = await Promise.all([
    window.ittoolkit.system.getInfo(),
    window.ittoolkit.settings.get(),
    window.ittoolkit.logs.list(),
    window.ittoolkit.logs.getPath(),
  ]);
  $('title-version').textContent = `v${info.version}`;
  applySettings(settings);
  state.logs = initialLogs || [];
  $('log-file-path').textContent = logPath || '';
  renderLogs();

  window.ittoolkit.logs.onEntry((entry) => { state.logs.push(entry); renderLogs(); });
  window.ittoolkit.logs.onAudit((entry) => {
    state.auditEntries.push(entry);
    if (state.logView === 'audit') renderAuditLog();
  });
  window.ittoolkit.installer.onUpdate((u) => {
    state.installQueueState[u.appId] = { percent: u.percent, status: u.status, text: u.text };
    renderSelectedQueue();
    if (u && typeof u === 'object' && state.activeScreen === 'updates') {
      window.ITToolkitScreens?.updates?.onProgress?.({ ...u, source: 'packages' });
    }
  });
  window.ittoolkit.scripts.onProgress((data) => {
    window.ITToolkitScreens?.[state.activeScreen]?.onProgress?.(data);
    if (!data || typeof data !== 'object') return;
    const src = String(data.source || '');
    const offscreenTargets = [];
    if (src === 'network_bundle') offscreenTargets.push('network');
    else if (src === 'troubleshoot') offscreenTargets.push('troubleshoot');
    else if (src === 'packages') offscreenTargets.push('updates');
    else if (src === 'provisioning') offscreenTargets.push('provisioning');
    else if (src === 'hardware' || src === 'drv_manage' || src === 'drv_inventory' || src === 'prn_manage') offscreenTargets.push('hardware');
    else if (src.toLowerCase().includes('winpe')) offscreenTargets.push('recovery');
    else if (src === 'fleet') offscreenTargets.push('fleet');
    else if (src === 'fleet_ctrl') offscreenTargets.push('fleet');
    for (const target of offscreenTargets) {
      if (state.activeScreen !== target) {
        window.ITToolkitScreens?.[target]?.onProgress?.(data);
      }
    }
  });

  if (info.isReadOnlyUsb) $('readonly-badge').classList.remove('hidden');
  if (!settings.bootAnimation) hideBoot();

  addBootLine(`IT TOOLKIT v${info.version}`);
  const statusRes = await window.ittoolkit.system.getStatus();
  const d = statusRes.data || {};
  state.isAdmin = !!d.isAdmin;
  state.internetUp = !!d.internetUp;
  state.wingetAvailable = !!d.wingetAvailable;
  state.pendingReboot = !!d.pendingReboot;
  addBootLine(`CHECKING ELEVATION... ${state.isAdmin ? 'ADMIN' : 'USER'}`);
  if (!state.isAdmin && settings.autoElevateOnStart !== false && !info.noAutoElevate) {
    addBootLine('REQUESTING ADMINISTRATOR ELEVATION...');
    const elevated = await window.ittoolkit.system.elevate();
    if (elevated) return;
    showToast('Running in USER mode — click [ FIX DOMAIN ] to diagnose & repair domain issues without elevation', 'warning', 5500);
  }

  $('pc-user').textContent = `${d.pcName || 'PC'} \\ ${d.userName || 'USER'}`;
  $('admin-badge').textContent = state.isAdmin ? 'ADMIN' : 'USER';
  $('admin-badge').className = `badge ${state.isAdmin ? 'success' : 'primary'}`;
  $('btn-elevate').classList.toggle('hidden', state.isAdmin);
  $('led-net').className = `led ${state.internetUp ? 'success' : 'error'}`;
  $('lbl-net').textContent = state.internetUp ? 'INTERNET' : 'NO INTERNET';
  $('led-winget').className = `led ${state.wingetAvailable ? 'success' : ''}`;
  $('reboot-badge').classList.toggle('hidden', !state.pendingReboot);
  $('policy-banner').classList.toggle('hidden', !d.scriptsBlocked);

  state.catalog = await window.ittoolkit.catalog.load();
  const [actionsManifest, integrityStatus, undoIds, auditEntries] = await Promise.all([
    window.ittoolkit.actions.list(),
    window.ittoolkit.integrity.status(),
    window.ittoolkit.actions.getUndoIds(),
    window.ittoolkit.logs.audit(),
  ]);
  state.actions = (actionsManifest && actionsManifest.actions) || [];
  state.integrity = integrityStatus || state.integrity;
  state.undoIds = undoIds || [];
  state.auditEntries = auditEntries || [];
  renderIntegrityUi();
  populatePresetSelects();
  addBootLine(`LOADING CATALOG... ${(state.catalog.apps || []).length} APPS`);
  addBootLine('READY');

  const errorEntries = Object.entries(state.catalog.errors || {});
  if (errorEntries.length > 0) {
    $('catalog-banner').textContent = `CATALOG ERROR: ${errorEntries.map(([k, v]) => `${k}: ${v}`).join(' | ')}`;
    $('catalog-banner').classList.remove('hidden');
  }

  state.inventory = await window.ittoolkit.apps.getLast();
  await refreshInstalledStatus();
  renderInstallScreen();
  renderAppsTable();
  renderRepairs();
  renderDiskCleanup();

  const lastScan = await window.ittoolkit.diagnose.getLast();
  if (lastScan) {
    state.diagTests = lastScan.tests || [];
    renderDashboardScan(lastScan);
    renderDiagTests();
  }
  const lastCleanup = await window.ittoolkit.cleanup.getLast();
  if (lastCleanup && lastCleanup.tasks) renderCleanup(lastCleanup.tasks);

  if (state.bootVisible) setTimeout(hideBoot, 500);
  loadIdentity();
  scheduleMetricsPoll(true);

  if (state.isAdmin) {
    const pending = await window.ittoolkit.installer.consumePending();
    if (pending && Array.isArray(pending.appIds) && pending.appIds.length > 0) {
      state.selectedAppIds = new Set(pending.appIds);
      switchScreen('install');
      renderInstallScreen();
      if (pending.autoStart) {
        $('btn-install-run').click();
      }
    }
  }
}

init();
