const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { version: TOOLKIT_VERSION } = require('../../package.json');
const { listTrackedFiles, writeIntegrityManifest } = require('../../tools/generate_integrity');
const { normalizeActionMetadata, normalizeOperationResult } = require('../shared/schemas/action-result');
const { redactSensitiveText, redactSensitiveArgs, redactSensitiveObject } = require('./services/redaction');
const { TRUST_STATES, classifyInstallerTrust } = require('./services/installer-trust');
const {
  assertSafeRelativeScript,
  validateSettingsPartial,
  validateReportFileNames,
  isPathInside,
} = require('./ipc/security');

const DEFAULT_SETTINGS = {
  theme: 'dark',
  scanlines: false,
  bootAnimation: true,
  fontScale: 1.0,
  sidebarCollapsed: false,
  confirmBeforeAction: true,
  autoElevateOnStart: false,
  defaultInstallScope: 'auto',
  installTimeoutSec: 900,
  offlineMode: false,
  labStandardPreset: 'ai_lab_standard',
  driverSourcePath: '',
  labName: '',
  roomNumber: '',
  technicianName: '',
  logRetentionDays: 90,
};

const VALID_CATEGORIES = new Set([
  'Campus Software',
  'AI & Data Science',
  'Development',
  'Browsers',
  'Office & PDF',
  'Media',
  'Utilities',
  'System & Hardware',
  'Runtimes',
  'Drivers',
]);

const VALID_ACTION_CATEGORIES = new Set([
  'cleanup',
  'repair',
  'diagnose',
  'network',
  'security',
  'lab',
  'fleet',
  'internals',
  'storage',
  'hardware',
  'software',
  'provisioning',
  'recovery',
  'troubleshoot',
]);

const VALID_ACTION_RISKS = new Set(['safe', 'caution', 'destructive']);

const RESTORE_POINT_ACTIONS = new Set([
  'net_reset',
  'wu_reset',
  'wmi_repair',
  'chkdsk_schedule',
  'clean_old_profiles',
  'clean_winold',
]);

const DIAG_SCRIPTS = [
  'diag_hardware.ps1',
  'diag_storage.ps1',
  'diag_memory.ps1',
  'diag_drivers.ps1',
  'diag_windows.ps1',
  'diag_events.ps1',
  'diag_startup.ps1',
  'diag_security.ps1',
  'diag_network.ps1',
  'diag_peripherals.ps1',
  'diag_lab.ps1',
  'diag_domain.ps1',
];

const CORE_ALLOWED_SCRIPTS = new Set([
  'sys_status.ps1',
  'sys_identity.ps1',
  'sys_metrics.ps1',
  'sys_processes.ps1',
  'elevate_relaunch.ps1',
  'restore_point.ps1',
  'install_run.ps1',
  'uninstall_run.ps1',
  'inv_apps.ps1',
  'inv_health.ps1',
  'ai_gpu.ps1',
  'ai_python.ps1',
  'ai_env_list.ps1',
  'ai_env_create.ps1',
  'ai_env_test.ps1',
  'ai_env_delete.ps1',
  'ai_llm.ps1',
  'ai_virt.ps1',
  'storage_space_analyzer.ps1',
  'storage_disks_smart.ps1',
  'fix_run.ps1',
  'fleet_cred.ps1',
  ...DIAG_SCRIPTS,
]);

function computeHealthScore(tests = [], brokenAppsCount = 0) {
  let score = 100;
  for (const t of tests) {
    if (t.status === 'warn') score -= 5;
    else if (t.status === 'fail') score -= 15;
  }
  const appPenalty = Math.min(15, Math.max(0, brokenAppsCount) * 3);
  score -= appPenalty;
  return Math.max(0, Math.round(score));
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function globToRegExp(glob) {
  const escaped = String(glob).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

function expandEnvVars(str) {
  return String(str || '').replace(/%([^%]+)%/g, (_m, name) => process.env[name] || `%${name}%`);
}

function extractExeBasename(rawPath) {
  if (!rawPath) return '';
  const cleaned = String(rawPath).split(',')[0].trim().replace(/^"+|"+$/g, '');
  if (!cleaned) return '';
  return path.win32.basename(cleaned).toLowerCase();
}

function matchCatalogApp(invApp, catalogApps = []) {
  if (!invApp || !Array.isArray(catalogApps) || catalogApps.length === 0) return null;
  const invWinget = String(invApp.wingetId || '').trim().toLowerCase();
  const invName = String(invApp.name || '').trim();
  const invIconBase = extractExeBasename(invApp.displayIcon);
  const invLoc = String(invApp.installLocation || '').toLowerCase().replace(/^"+|"+$/g, '');

  for (const cat of catalogApps) {
    const det = cat.detect || {};
    if (invWinget && det.wingetId && String(det.wingetId).trim().toLowerCase() === invWinget) {
      return cat;
    }
  }
  for (const cat of catalogApps) {
    const det = cat.detect || {};
    if (invName && det.registryDisplayName) {
      try {
        if (globToRegExp(det.registryDisplayName).test(invName)) return cat;
      } catch (_) {}
    }
  }
  for (const cat of catalogApps) {
    const det = cat.detect || {};
    if (Array.isArray(det.exePaths) && det.exePaths.length > 0) {
      for (const ep of det.exePaths) {
        const epBase = path.win32.basename(expandEnvVars(ep)).toLowerCase();
        if (invIconBase && epBase && invIconBase === epBase) return cat;
        const epDir = path.win32.dirname(expandEnvVars(ep)).toLowerCase();
        if (invLoc && epDir && (invLoc === epDir || invLoc === `${epDir}\\`)) return cat;
      }
    }
  }
  return null;
}

function computeCleanupUiState({ status, data = {}, scriptMissing = false } = {}) {
  if (scriptMissing) return 'INPUT MISSING';
  if (status === 'needs_admin') return 'CANNOT CHECK';
  const appliedNow = Boolean(data.appliedNow);
  const p = data.persistence || {};
  const registered = Boolean(p.registered);
  const intact = Boolean(p.intact);
  if (appliedNow && registered && intact) return 'APPLIED PERMANENTLY';
  if (appliedNow && !registered) return 'APPLIED (TEMPORARY)';
  if (registered) return 'DRIFTED';
  return 'NOT APPLIED';
}

function normalizeMessages(val) {
  if (Array.isArray(val)) return val.map((x) => String(x));
  if (val === null || val === undefined || val === '') return [];
  return [String(val)];
}

function normalizeScriptResult(parsed, ctx = {}) {
  return normalizeOperationResult(parsed, ctx);
}

function validateActionsManifest(raw, scriptsRoot) {
  const errors = [];
  const actions = [];
  if (!raw || raw.schemaVersion !== 1 || !Array.isArray(raw.actions)) {
    return { schemaVersion: 1, actions: [], errors: ['Invalid schemaVersion or missing "actions" array'] };
  }
  const seen = new Set();
  for (let i = 0; i < raw.actions.length; i++) {
    const a = raw.actions[i];
    if (!a || typeof a.id !== 'string' || !a.id) {
      errors.push(`actions[${i}] missing id`);
      continue;
    }
    if (seen.has(a.id)) {
      errors.push(`Duplicate action id: ${a.id}`);
      continue;
    }
    if (!VALID_ACTION_CATEGORIES.has(a.category)) {
      errors.push(`Invalid category "${a.category}" on ${a.id}`);
      continue;
    }
    if (!VALID_ACTION_RISKS.has(a.risk)) {
      errors.push(`Invalid risk "${a.risk}" on ${a.id}`);
      continue;
    }
    if (!a.script || typeof a.script !== 'string') {
      errors.push(`Missing script on ${a.id}`);
      continue;
    }
    if (scriptsRoot) {
      let fullScript;
      try {
        fullScript = assertSafeRelativeScript(a.script, scriptsRoot);
      } catch (e) {
        errors.push(`Unsafe script "${a.script}" on ${a.id}: ${e.message}`);
        continue;
      }
      if (!fs.existsSync(fullScript)) {
        errors.push(`Script not found "${a.script}" on ${a.id}`);
        continue;
      }
    }
    if (a.params !== undefined && !Array.isArray(a.params)) {
      errors.push(`Invalid params array on ${a.id}`);
      continue;
    }
    seen.add(a.id);
    actions.push(normalizeActionMetadata(a));
  }
  return { schemaVersion: 1, actions, errors };
}

function buildReportHtml(report, pcName = 'PC') {
  const score = Number(report.healthScore ?? 0);
  const scoreLabel = score >= 85 ? 'GOOD' : score >= 60 ? 'FAIR' : 'POOR';
  const scoreColor = score >= 85 ? '#0B7A43' : score >= 60 ? '#8A6100' : '#B3261E';
  const id = report.identity || {};
  const tests = Array.isArray(report.tests) ? report.tests : [];
  const apps = Array.isArray(report.apps) ? report.apps : [];
  const cleanup = Array.isArray(report.cleanup) ? report.cleanup : [];
  const actionsTaken = Array.isArray(report.actionsTaken) ? report.actionsTaken : [];

  const issueTests = tests.filter((t) => t.status === 'fail' || t.status === 'warn');
  const problemApps = apps.filter((a) => a.health === 'BROKEN' || a.health === 'WARNING');

  const identityRows = [
    ['PC Name', id.pcName || pcName],
    [id.partOfDomain ? 'Domain' : 'Workgroup', id.domainOrWorkgroup || '-'],
    ['Windows', `${id.osCaption || '-'} (Build ${id.osBuild || '-'})`],
    ['Edition', id.osEdition || '-'],
    ['Uptime', id.uptimeDays !== undefined ? `${id.uptimeDays} days` : '-'],
    ['Manufacturer', id.manufacturer || '-'],
    ['Model', id.model || '-'],
    ['Serial Number', id.serialNumber || '-'],
  ];

  const appRows = apps.slice(0, 400);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>IT Toolkit Report - ${escapeHtml(pcName)}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; }
    body { font-family: Inter, Segoe UI, sans-serif; background: #F2EBDD; color: #1B1B1B; margin: 0; padding: 14px; font-size: 11px; line-height: 1.35; }
    h1 { font-family: Consolas, monospace; font-size: 18px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 6px; margin: 0 0 10px 0; }
    h2 { font-family: Consolas, monospace; font-size: 13px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 3px; margin: 14px 0 6px 0; break-after: avoid; }
    .meta-card, .score-card, .card { background: #FBF6EA; border: 2px solid #1B1B1B; padding: 10px 12px; margin-bottom: 10px; break-inside: avoid; }
    .meta-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    .kv-label { font-family: Consolas, monospace; font-size: 9px; color: #5C574D; text-transform: uppercase; }
    .kv-val { font-family: Consolas, monospace; font-size: 11px; font-weight: 700; word-break: break-word; }
    .score-card { display: flex; align-items: center; gap: 16px; }
    .score-num { font-family: Consolas, monospace; font-size: 32px; font-weight: 700; color: ${scoreColor}; }
    .score-tag { font-family: Consolas, monospace; font-size: 11px; font-weight: 700; border: 2px solid ${scoreColor}; color: ${scoreColor}; padding: 2px 8px; text-transform: uppercase; }
    table { width: 100%; border-collapse: collapse; margin-top: 4px; background: #FBF6EA; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th, td { border: 1px solid #1B1B1B; padding: 4px 6px; text-align: left; vertical-align: top; word-break: break-word; }
    th { background: #E8DFCB; font-family: Consolas, monospace; font-size: 10px; text-transform: uppercase; }
    .st-fail, .st-BROKEN { color: #B3261E; font-weight: 700; }
    .st-warn, .st-WARNING, .st-DRIFTED { color: #8A6100; font-weight: 700; }
    .st-ok, .st-HEALTHY { color: #0B7A43; font-weight: 700; }
    .footer-note { font-family: Consolas, monospace; font-size: 9px; color: #5C574D; margin-top: 10px; }
  </style>
</head>
<body>
  <h1>IT TOOLKIT REPORT &mdash; ${escapeHtml(pcName)}</h1>
  <div class="meta-card">
    <div class="meta-grid">
      <div><div class="kv-label">Scan Date</div><div class="kv-val">${escapeHtml(report.scanDate || '-')}</div></div>
      <div><div class="kv-label">Lab</div><div class="kv-val">${escapeHtml(report.lab || '-')}</div></div>
      <div><div class="kv-label">Room</div><div class="kv-val">${escapeHtml(report.room || '-')}</div></div>
      <div><div class="kv-label">Technician</div><div class="kv-val">${escapeHtml(report.technician || '-')}</div></div>
    </div>
  </div>

  <h2>Health Score</h2>
  <div class="score-card">
    <div class="score-num">${escapeHtml(score)}/100</div>
    <div>
      <span class="score-tag">${scoreLabel}</span>
      <div style="margin-top:4px;">Tests run: <b>${tests.length}</b> &middot; Fails: <b>${tests.filter((t) => t.status === 'fail').length}</b> &middot; Warns: <b>${tests.filter((t) => t.status === 'warn').length}</b> &middot; Broken apps: <b>${apps.filter((a) => a.health === 'BROKEN').length}</b></div>
    </div>
  </div>

  <h2>System Identity</h2>
  <table>
    <thead><tr><th>Field</th><th>Value</th></tr></thead>
    <tbody>
      ${identityRows.map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`).join('')}
    </tbody>
  </table>

  <h2>Failed &amp; Warned Diagnostics (${issueTests.length})</h2>
  <table>
    <thead><tr><th>ID</th><th>Category</th><th>Test</th><th>Status</th><th>Summary</th></tr></thead>
    <tbody>
      ${issueTests.length
        ? issueTests.map((t) => `<tr><td>${escapeHtml(t.id)}</td><td>${escapeHtml(t.category)}</td><td>${escapeHtml(t.name)}</td><td class="st-${escapeHtml(t.status)}">${escapeHtml(String(t.status || '').toUpperCase())}</td><td>${escapeHtml(t.summary)}</td></tr>`).join('')
        : '<tr><td colspan="5">No failed or warned diagnostic tests.</td></tr>'}
    </tbody>
  </table>

  <h2>Broken &amp; Warning Apps (${problemApps.length})</h2>
  <table>
    <thead><tr><th>Name</th><th>Version</th><th>Source</th><th>Health</th></tr></thead>
    <tbody>
      ${problemApps.length
        ? problemApps.map((a) => `<tr><td>${escapeHtml(a.name)}</td><td>${escapeHtml(a.version || '-')}</td><td>${escapeHtml(a.source || '-')}</td><td class="st-${escapeHtml(a.health)}">${escapeHtml(a.health)}</td></tr>`).join('')
        : '<tr><td colspan="4">No broken or warning apps detected.</td></tr>'}
    </tbody>
  </table>

  <h2>Lab Cleanup States (${cleanup.length})</h2>
  <table>
    <thead><tr><th>Task</th><th>State</th><th>Managed By</th><th>Last Result</th></tr></thead>
    <tbody>
      ${cleanup.length
        ? cleanup.map((c) => `<tr><td>${escapeHtml(c.name)}</td><td class="st-${escapeHtml(c.uiState)}">${escapeHtml(c.uiState)}</td><td>${escapeHtml(c.managedBy || '-')}</td><td>${escapeHtml(c.lastResult || '-')}</td></tr>`).join('')
        : '<tr><td colspan="4">Lab cleanup has not been checked yet.</td></tr>'}
    </tbody>
  </table>

  <h2>Installed Apps (${apps.length})</h2>
  <table>
    <thead><tr><th>Name</th><th>Version</th><th>Publisher</th><th>Source</th><th>Health</th></tr></thead>
    <tbody>
      ${appRows.length
        ? appRows.map((a) => `<tr><td>${escapeHtml(a.name)}</td><td>${escapeHtml(a.version || '-')}</td><td>${escapeHtml(a.publisher || '-')}</td><td>${escapeHtml(a.source || '-')}</td><td class="st-${escapeHtml(a.health || '')}">${escapeHtml(a.health || 'UNKNOWN')}</td></tr>`).join('')
        : '<tr><td colspan="5">No inventory scan recorded yet.</td></tr>'}
    </tbody>
  </table>
  ${apps.length > appRows.length ? `<div class="footer-note">Showing first ${appRows.length} of ${apps.length} installed apps in HTML/PDF. Full list is stored in JSON.</div>` : ''}

  <h2>Actions Taken (${actionsTaken.length})</h2>
  <div class="card">
    ${actionsTaken.length
      ? actionsTaken.map((a) => `<div>&bull; ${escapeHtml(a)}</div>`).join('')
      : 'None recorded in this session.'}
  </div>
  <div class="footer-note">Generated by IT Toolkit v${escapeHtml(report.toolkitVersion || TOOLKIT_VERSION)}</div>
</body>
</html>`;
}

class ToolkitEngine extends EventEmitter {
  constructor({ isPackaged, execPath, resourcesPath }) {
    super();
    this.isPackaged = isPackaged;
    this.execPath = execPath;
    this.externalRoot = process.env.PORTABLE_EXECUTABLE_DIR || (isPackaged ? path.dirname(execPath) : process.cwd());
    this.toolkitRoot = this._resolveToolkitRoot(isPackaged, execPath, resourcesPath);
    const { writableRoot, isReadOnlyUsb } = this._resolveWritableRoot(this.externalRoot);
    this.writableRoot = writableRoot;
    this.isReadOnlyUsb = isReadOnlyUsb;

    this.logEntries = [];
    this.logFilePath = this._initLogFile();
    this.auditFilePath = path.join(this.writableRoot, 'logs', 'audit.jsonl');
    this.settings = this._loadSettings();
    this._purgeOldLogs(this.settings.logRetentionDays);

    this.activeInstallProcess = null;
    this.activeProcesses = new Map();
    this.installCancelled = false;
    this.actionsTaken = [];
    this.lastIdentity = {};
    this.lastMetrics = {};
    this.lastInventory = this.loadLastInventory();
    this.integrityStatus = this.verifyIntegrity();
    this._networkEngine = null;

    this.log('INFO', 'App', `Starting IT Toolkit v${TOOLKIT_VERSION}`);
    this.log('INFO', 'App', `Toolkit root: ${this.toolkitRoot}`);
    if (this.isReadOnlyUsb) {
      this.log('WARN', 'App', `READ-ONLY USB detected; writing to ${this.writableRoot}`);
    }
    if (!this.integrityStatus.ok) {
      this.log('WARN', 'Integrity', `Integrity check FAILED (mismatches=${this.integrityStatus.mismatches.length}, missing=${this.integrityStatus.missing.length}, extra=${this.integrityStatus.extra.length})`);
    } else {
      this.log('INFO', 'Integrity', `Verified ${this.integrityStatus.checkedCount} tracked script/catalog files`);
    }
  }

  _resolveToolkitRoot(isPackaged, execPath, resourcesPath) {
    if (isPackaged) {
      const exeDir = path.dirname(execPath);
      if (fs.existsSync(path.join(exeDir, 'scripts'))) return exeDir;
      if (resourcesPath && fs.existsSync(path.join(resourcesPath, 'scripts'))) return resourcesPath;
      return exeDir;
    }
    return process.cwd();
  }

  _resolveWritableRoot(root) {
    const tempFallback = path.join(process.env.TEMP || os.tmpdir(), 'ITToolkit');
    let isReadOnlyUsb = false;
    try {
      const probeDir = path.join(root, 'logs');
      fs.mkdirSync(probeDir, { recursive: true });
      const probe = path.join(probeDir, '.write_probe');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
    } catch (_) {
      isReadOnlyUsb = true;
    }
    const writableRoot = isReadOnlyUsb ? tempFallback : root;
    for (const dir of [
      path.join(writableRoot, 'config', 'state'),
      path.join(writableRoot, 'logs'),
      path.join(writableRoot, 'reports'),
    ]) {
      try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
    }
    return { writableRoot, isReadOnlyUsb };
  }

  _initLogFile() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const pcName = (process.env.COMPUTERNAME || os.hostname() || 'UNKNOWN').replace(/[^A-Za-z0-9_-]/g, '_');
    const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const timeStr = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const filePath = path.join(this.writableRoot, 'logs', `${dateStr}_${pcName}_${timeStr}.log`);
    try { fs.appendFileSync(filePath, ''); } catch (_) {}
    return filePath;
  }

  log(level, source, message) {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const ts = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const safeMsg = redactSensitiveText(message);
    const entry = { timestamp: ts, level, source, message: safeMsg, line: `${ts} [${level}] [${source}] ${safeMsg}` };
    this.logEntries.push(entry);
    try { fs.appendFileSync(this.logFilePath, `${entry.line}\n`); } catch (_) {}
    this.emit('log', entry);
    return entry;
  }

  exportSessionLog() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const outPath = path.join(this.writableRoot, 'reports', `session_log_${stamp}.log`);
    fs.writeFileSync(outPath, this.logEntries.map((e) => redactSensitiveText(e.line)).join('\n') + '\n', 'utf8');
    this.log('INFO', 'Logs', `Exported session log to ${outPath}`);
    return outPath;
  }

  appendAuditEntry({ actionId, mode = 'Apply', status = 'ok', summary = '', changed = [], bytesFreed = 0 }) {
    const safeChanged = Array.isArray(changed) ? redactSensitiveObject(changed) : [];
    const entry = {
      timestamp: new Date().toISOString(),
      pcName: (process.env.COMPUTERNAME || os.hostname() || 'UNKNOWN'),
      user: process.env.USERNAME || (os.userInfo ? os.userInfo().username : 'UNKNOWN'),
      actionId,
      mode,
      status,
      summary: redactSensitiveText(summary),
      changedCount: safeChanged.length,
      bytesFreed: Number(bytesFreed || 0),
    };
    try {
      fs.mkdirSync(path.dirname(this.auditFilePath), { recursive: true });
      fs.appendFileSync(this.auditFilePath, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch (_) {}
    this.emit('audit', entry);
    return entry;
  }

  readAuditJournal(limit = 500) {
    try {
      if (!fs.existsSync(this.auditFilePath)) return [];
      const lines = fs.readFileSync(this.auditFilePath, 'utf8').split(/\r?\n/);
      const items = [];
      for (const ln of lines) {
        if (!ln.trim()) continue;
        try { items.push(JSON.parse(ln)); } catch (_) {}
      }
      return limit > 0 ? items.slice(-limit) : items;
    } catch (_) {
      return [];
    }
  }

  get undoStorePath() {
    return path.join(this.writableRoot, 'config', 'state', 'undo_store.json');
  }

  get lastDomainPath() {
    return path.join(this.writableRoot, 'config', 'state', 'last_domain.json');
  }

  get pendingInstallPath() {
    return path.join(this.writableRoot, 'config', 'state', 'pending_install.json');
  }

  savePendingInstall(appIds = [], autoStart = true) {
    try {
      const list = Array.isArray(appIds) ? appIds.filter(Boolean).map((id) => String(id)) : [];
      if (list.length === 0) {
        if (fs.existsSync(this.pendingInstallPath)) fs.unlinkSync(this.pendingInstallPath);
        return true;
      }
      fs.mkdirSync(path.dirname(this.pendingInstallPath), { recursive: true });
      fs.writeFileSync(this.pendingInstallPath, `${JSON.stringify({
        appIds: list,
        autoStart: Boolean(autoStart),
        savedAt: new Date().toISOString(),
      }, null, 2)}\n`, 'utf8');
      return true;
    } catch (_) {
      return false;
    }
  }

  consumePendingInstall(maxAgeMs = 10 * 60 * 1000) {
    try {
      if (!fs.existsSync(this.pendingInstallPath)) return null;
      const raw = JSON.parse(fs.readFileSync(this.pendingInstallPath, 'utf8'));
      try { fs.unlinkSync(this.pendingInstallPath); } catch (_) {}
      if (!raw || !Array.isArray(raw.appIds) || raw.appIds.length === 0) return null;
      const savedMs = Date.parse(raw.savedAt || '');
      if (Number.isNaN(savedMs) || (Date.now() - savedMs) > maxAgeMs) return null;
      return {
        appIds: raw.appIds.filter(Boolean).map((id) => String(id)),
        autoStart: Boolean(raw.autoStart),
      };
    } catch (_) {
      try {
        if (fs.existsSync(this.pendingInstallPath)) fs.unlinkSync(this.pendingInstallPath);
      } catch (__) {}
      return null;
    }
  }

  loadLastDomainState() {
    try {
      if (fs.existsSync(this.lastDomainPath)) {
        const raw = JSON.parse(fs.readFileSync(this.lastDomainPath, 'utf8'));
        if (raw && typeof raw === 'object' && raw.domain) return raw;
      }
    } catch (_) {}
    return null;
  }

  _saveLastDomainState(obj) {
    try {
      if (obj === null || obj === undefined) {
        if (fs.existsSync(this.lastDomainPath)) fs.unlinkSync(this.lastDomainPath);
      } else {
        fs.mkdirSync(path.dirname(this.lastDomainPath), { recursive: true });
        fs.writeFileSync(this.lastDomainPath, `${JSON.stringify({
          domain: String(obj.domain),
          pcName: String(obj.pcName || process.env.COMPUTERNAME || os.hostname()),
          savedAt: obj.savedAt || new Date().toISOString(),
        }, null, 2)}\n`, 'utf8');
      }
    } catch (_) {}
  }

  loadUndoStore() {
    try {
      if (fs.existsSync(this.undoStorePath)) {
        const raw = JSON.parse(fs.readFileSync(this.undoStorePath, 'utf8'));
        return raw && typeof raw === 'object' ? raw : {};
      }
    } catch (_) {}
    return {};
  }

  getUndoIds() {
    return Object.keys(this.loadUndoStore());
  }

  _saveUndoEntry(actionId, undoObj) {
    const store = this.loadUndoStore();
    if (undoObj === null || undoObj === undefined) {
      delete store[actionId];
    } else {
      store[actionId] = { savedAt: new Date().toISOString(), undo: undoObj };
    }
    try {
      fs.mkdirSync(path.dirname(this.undoStorePath), { recursive: true });
      fs.writeFileSync(this.undoStorePath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    } catch (_) {}
  }

  verifyIntegrity() {
    const manifestPath = path.join(this.toolkitRoot, 'integrity.json');
    if (!fs.existsSync(manifestPath)) {
      this.integrityStatus = {
        ok: false,
        hasManifest: false,
        generatedAt: null,
        mismatches: [],
        missing: ['integrity.json'],
        extra: [],
        checkedCount: 0,
      };
      return this.integrityStatus;
    }

    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const expectedFiles = (raw && raw.files && typeof raw.files === 'object') ? raw.files : {};
      const mismatches = [];
      const missing = [];
      const extra = [];

      for (const [rel, expectedHash] of Object.entries(expectedFiles)) {
        const full = path.join(this.toolkitRoot, ...rel.split('/'));
        if (!fs.existsSync(full)) {
          missing.push(rel);
          continue;
        }
        try {
          const actual = this.sha256File(full);
          if (actual !== String(expectedHash).toLowerCase()) {
            mismatches.push(rel);
          }
        } catch (_) {
          mismatches.push(rel);
        }
      }

      const tracked = listTrackedFiles(this.toolkitRoot);
      for (const it of tracked) {
        if (!Object.prototype.hasOwnProperty.call(expectedFiles, it.rel)) {
          extra.push(it.rel);
        }
      }

      const ok = mismatches.length === 0 && missing.length === 0 && extra.length === 0;
      this.integrityStatus = {
        ok,
        hasManifest: true,
        generatedAt: raw.generatedAt || null,
        mismatches,
        missing,
        extra,
        checkedCount: Object.keys(expectedFiles).length,
      };
      return this.integrityStatus;
    } catch (e) {
      this.integrityStatus = {
        ok: false,
        hasManifest: true,
        generatedAt: null,
        mismatches: [`integrity.json (${e.message})`],
        missing: [],
        extra: [],
        checkedCount: 0,
      };
      return this.integrityStatus;
    }
  }

  isApplyBlocked() {
    return !this.integrityStatus || !this.integrityStatus.ok;
  }

  _integrityBlockedResult(id, mode = 'Apply') {
    const details = [
      ...(this.integrityStatus?.mismatches || []).map((f) => `Modified: ${f}`),
      ...(this.integrityStatus?.missing || []).map((f) => `Missing: ${f}`),
      ...(this.integrityStatus?.extra || []).map((f) => `Untracked: ${f}`),
    ];
    const res = {
      id,
      status: 'fail',
      summary: 'INTEGRITY CHECK FAILED: Apply actions disabled',
      data: { integrityBlocked: true },
      messages: details.length ? details : ['integrity.json mismatch'],
    };
    this.appendAuditEntry({ actionId: id, mode, status: 'fail', summary: res.summary, changed: [], bytesFreed: 0 });
    return res;
  }

  regenerateIntegrity() {
    writeIntegrityManifest(this.toolkitRoot);
    const status = this.verifyIntegrity();
    this.log('WARN', 'Integrity', `Integrity manifest regenerated by user override (${status.checkedCount} files)`);
    this.appendAuditEntry({
      actionId: 'integrity_regenerate',
      mode: 'Apply',
      status: status.ok ? 'ok' : 'fail',
      summary: `Regenerated integrity.json (${status.checkedCount} files)`,
      changed: [],
      bytesFreed: 0,
    });
    return status;
  }

  _purgeOldLogs(retentionDays) {
    try {
      const logsDir = path.join(this.writableRoot, 'logs');
      const cutoff = Date.now() - retentionDays * 86400 * 1000;
      for (const name of fs.readdirSync(logsDir)) {
        if (!name.endsWith('.log')) continue;
        const full = path.join(logsDir, name);
        if (full === this.logFilePath) continue;
        if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
      }
    } catch (_) {}
  }

  get settingsFile() {
    return path.join(this.writableRoot, 'config', 'settings.json');
  }

  _loadSettings() {
    try {
      if (!fs.existsSync(this.settingsFile)) {
        fs.mkdirSync(path.dirname(this.settingsFile), { recursive: true });
        fs.writeFileSync(this.settingsFile, `${JSON.stringify(DEFAULT_SETTINGS, null, 2)}\n`);
        return { ...DEFAULT_SETTINGS };
      }
      return { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')) };
    } catch (_) {
      return { ...DEFAULT_SETTINGS };
    }
  }

  saveSettings(partial) {
    const safePartial = validateSettingsPartial(partial || {}, DEFAULT_SETTINGS);
    this.settings = { ...this.settings, ...safePartial };
    try {
      fs.mkdirSync(path.dirname(this.settingsFile), { recursive: true });
      fs.writeFileSync(this.settingsFile, `${JSON.stringify(this.settings, null, 2)}\n`);
      this.log('INFO', 'Settings', `Saved settings to ${this.settingsFile}`);
    } catch (e) {
      this.log('ERROR', 'Settings', `Failed to save settings: ${e.message}`);
    }
    this.emit('settings', this.settings);
    return this.settings;
  }

  loadCatalog() {
    const errors = {};
    const apps = [];
    const presets = [];
    const userPresets = [];

    const appsPath = path.join(this.toolkitRoot, 'catalog', 'apps.json');
    try {
      if (!fs.existsSync(appsPath)) throw new Error(`File not found: ${appsPath}`);
      const raw = JSON.parse(fs.readFileSync(appsPath, 'utf8'));
      if (!raw || !Array.isArray(raw.apps)) throw new Error('Missing "apps" array');
      const seen = new Set();
      for (let i = 0; i < raw.apps.length; i++) {
        const a = raw.apps[i];
        if (!a || typeof a.id !== 'string' || !a.id) throw new Error(`apps[${i}] missing id`);
        if (seen.has(a.id)) throw new Error(`Duplicate app id: ${a.id}`);
        if (!VALID_CATEGORIES.has(a.category)) throw new Error(`Invalid category "${a.category}" on ${a.id}`);
        seen.add(a.id);
        apps.push(a);
      }
    } catch (e) {
      errors['apps.json'] = e.message;
      this.log('ERROR', 'CatalogLoader', `apps.json invalid: ${e.message}`);
    }

    const appIds = new Set(apps.map((a) => a.id));
    const presetsPath = path.join(this.toolkitRoot, 'catalog', 'presets.json');
    try {
      if (!fs.existsSync(presetsPath)) throw new Error(`File not found: ${presetsPath}`);
      const raw = JSON.parse(fs.readFileSync(presetsPath, 'utf8'));
      if (!raw || !Array.isArray(raw.presets)) throw new Error('Missing "presets" array');
      const seen = new Set();
      for (let i = 0; i < raw.presets.length; i++) {
        const pr = raw.presets[i];
        if (!pr || typeof pr.id !== 'string' || !pr.id) throw new Error(`presets[${i}] missing id`);
        if (seen.has(pr.id)) throw new Error(`Duplicate preset id: ${pr.id}`);
        if (!errors['apps.json'] && Array.isArray(pr.apps)) {
          for (const id of pr.apps) {
            if (!appIds.has(id)) throw new Error(`Preset "${pr.id}" references unknown app "${id}"`);
          }
        }
        seen.add(pr.id);
        presets.push(pr);
      }
    } catch (e) {
      errors['presets.json'] = e.message;
      this.log('ERROR', 'CatalogLoader', `presets.json invalid: ${e.message}`);
    }

    const userPresetsPath = path.join(this.writableRoot, 'config', 'user_presets.json');
    try {
      if (fs.existsSync(userPresetsPath)) {
        const raw = JSON.parse(fs.readFileSync(userPresetsPath, 'utf8'));
        if (raw && Array.isArray(raw.presets)) userPresets.push(...raw.presets);
      }
    } catch (e) {
      this.log('WARN', 'CatalogLoader', `user_presets.json invalid: ${e.message}`);
    }

    const actionsRes = this.loadActions();
    if (actionsRes.errors && actionsRes.errors.length > 0) {
      errors['actions.json'] = actionsRes.errors.join('; ');
    }

    this.log('INFO', 'CatalogLoader', `Loaded ${apps.length} apps, ${presets.length} presets, ${userPresets.length} user presets`);
    this._autoDiscoverLocalPrograms(apps);
    return { apps, presets, userPresets, errors };
  }

  loadActions() {
    const actionsPath = path.join(this.toolkitRoot, 'catalog', 'actions.json');
    try {
      if (!fs.existsSync(actionsPath)) {
        return { schemaVersion: 1, actions: [], errors: [`File not found: ${actionsPath}`] };
      }
      const raw = JSON.parse(fs.readFileSync(actionsPath, 'utf8'));
      const validated = validateActionsManifest(raw, path.join(this.toolkitRoot, 'scripts'));
      if (validated.errors.length > 0) {
        this.log('ERROR', 'ActionsLoader', `actions.json errors: ${validated.errors.join('; ')}`);
      }
      return validated;
    } catch (e) {
      this.log('ERROR', 'ActionsLoader', `actions.json invalid: ${e.message}`);
      return { schemaVersion: 1, actions: [], errors: [e.message] };
    }
  }

  async runAction(actionId, mode = 'Apply', params = {}, options = {}) {
    const manifest = this.loadActions();
    const action = manifest.actions.find((a) => a.id === actionId);
    if (!action) {
      return normalizeOperationResult({
        id: actionId,
        status: 'error',
        summary: `Unknown action: ${actionId}`,
        data: { badArgs: true },
        messages: ['Action not found in catalog/actions.json'],
      }, { mode });
    }

    if (!['Preview', 'Apply', 'Undo'].includes(mode)) {
      return normalizeOperationResult({
        id: actionId,
        status: 'error',
        summary: `Invalid mode: ${mode}`,
        data: { badArgs: true },
        messages: ['Expected Preview, Apply, or Undo'],
      }, { mode });
    }

    if (mode === 'Preview' && !action.supportsPreview && action.risk !== 'safe') {
      return normalizeOperationResult({
        id: actionId,
        status: 'error',
        summary: `Action "${actionId}" does not support Preview mode`,
        data: { badArgs: true },
        messages: [],
      }, { mode });
    }
    if (mode === 'Undo' && !action.supportsUndo) {
      return normalizeOperationResult({
        id: actionId,
        status: 'error',
        summary: `Action "${actionId}" does not support Undo mode`,
        data: { badArgs: true },
        messages: [],
      }, { mode });
    }

    // Block mutating Apply/Undo when integrity check fails; keep Preview and safe diagnostics open
    if ((mode === 'Apply' || mode === 'Undo') && action.risk !== 'safe' && this.isApplyBlocked()) {
      return normalizeOperationResult(this._integrityBlockedResult(actionId, mode), { mode });
    }

    const args = [];
    let timeoutMs = Number.isInteger(action.timeoutMs) && action.timeoutMs > 0 ? action.timeoutMs : 120000;
    if (action.script === 'fix_run.ps1') {
      if (RESTORE_POINT_ACTIONS.has(action.id)) {
        const rp = await this.runScript('restore_point.ps1');
        if (rp.status === 'fail' || rp.status === 'needs_admin') {
          this.appendAuditEntry({ actionId, mode, status: rp.status, summary: rp.summary, changed: [], bytesFreed: 0 });
          return rp;
        }
      }
      args.push('-Action', action.id);
      timeoutMs = Math.max(timeoutMs, 600000);
    } else if (action.supportsPreview) {
      if (mode === 'Apply' && RESTORE_POINT_ACTIONS.has(action.id)) {
        const rp = await this.runScript('restore_point.ps1');
        if (rp.status === 'fail' || rp.status === 'needs_admin') {
          this.appendAuditEntry({ actionId, mode, status: rp.status, summary: rp.summary, changed: [], bytesFreed: 0 });
          return rp;
        }
      }
      args.push('-Mode', mode);
      if (mode === 'Undo') {
        const store = this.loadUndoStore();
        const saved = store[action.id];
        if (!saved || !saved.undo) {
          return normalizeOperationResult({
            id: actionId,
            status: 'fail',
            summary: `No undo snapshot saved for "${actionId}"`,
            data: {},
            messages: [],
          }, { mode });
        }
        args.push('-UndoJson', JSON.stringify(saved.undo));
      }
      timeoutMs = Math.max(timeoutMs, 600000);
    } else if (action.script === 'diag_lab.ps1') {
      args.push('-PresetId', (params && params.PresetId) || this.settings.labStandardPreset || 'ai_lab_standard');
    }

    if (action.id === 'repair_gpu_drivers') {
      if (!(params && params.DriversRoot)) {
        args.push('-DriversRoot', this.externalRoot);
      }
      if (!(params && params.DriverSource) && this.settings.driverSourcePath) {
        args.push('-DriverSource', this.settings.driverSourcePath);
      }
    } else if (action.id === 'diag_drivers') {
      if (!(params && params.DriversRoot)) {
        args.push('-DriversRoot', this.externalRoot);
      }
      if (!(params && params.DriverSource) && this.settings.driverSourcePath) {
        args.push('-DriverSource', this.settings.driverSourcePath);
      }
    } else if (action.id === 'storage_bitlocker') {
      if (!(params && params.ExportDir)) {
        args.push('-ExportDir', path.join(this.writableRoot, 'reports'));
      }
    } else if (action.id === 'domain_fix_toolkit') {
      if (!(params && params.OutputDir)) {
        args.push('-OutputDir', path.join(this.writableRoot, 'reports'));
      }
    }

    // Pass any declared action parameters supplied by caller (or non-empty defaults)
    for (const pDef of action.params || []) {
      const hasCallerVal = params && Object.prototype.hasOwnProperty.call(params, pDef.name);
      const val = hasCallerVal ? params[pDef.name] : pDef.default;
      if (val !== '' && val !== undefined && val !== null) {
        const already = args.includes(`-${pDef.name}`);
        if (!already) args.push(`-${pDef.name}`, String(val));
      }
    }

    const credentials = (params && params._credentials && typeof params._credentials === 'object') ? params._credentials : null;
    const scriptOptions = {};
    if (options && options.runId) scriptOptions.runId = options.runId;
    if (options && options.silent) scriptOptions.silent = Boolean(options.silent);
    if (mode === 'Apply' && credentials && credentials.username && credentials.password) {
      args.push('-ReadCredentialsFromStdin');
      scriptOptions.stdin = JSON.stringify({
        username: String(credentials.username),
        password: String(credentials.password),
      }) + '\n';
    }

    const rawRes = await this.runScript(action.script, args, timeoutMs, null, scriptOptions);
    if (action.id === 'repair_domain_trust') {
      if (mode === 'Preview') {
        const saved = this.loadLastDomainState();
        if (saved && saved.domain && rawRes.data && typeof rawRes.data === 'object') {
          rawRes.data.savedDomain = saved.domain;
        }
      } else if (mode === 'Apply') {
        if (rawRes.data && rawRes.data.unjoinedFrom) {
          this._saveLastDomainState({
            domain: rawRes.data.unjoinedFrom,
            pcName: process.env.COMPUTERNAME || os.hostname(),
            savedAt: new Date().toISOString(),
          });
        } else if (rawRes.status === 'ok' && rawRes.data && rawRes.data.joinedDomain) {
          this._saveLastDomainState(null);
        }
      }
    }
    let rollbackRef = null;
    if (mode === 'Apply' && (rawRes.status === 'ok' || rawRes.status === 'warn')) {
      if (action.category === 'repair') this.actionsTaken.push(`Repair: ${action.id}`);
      if (rawRes.undo !== undefined && rawRes.undo !== null) {
        this._saveUndoEntry(action.id, rawRes.undo);
        rollbackRef = action.id;
      }
    } else if (mode === 'Undo' && rawRes.status === 'ok') {
      this._saveUndoEntry(action.id, null);
    }

    const res = normalizeOperationResult(rawRes, {
      mode,
      verified: Boolean(rawRes.verification?.verified),
      rollbackRef,
      outputRef: options && options.outputRef ? options.outputRef : null,
    });

    this.appendAuditEntry({
      actionId: action.id,
      mode,
      status: res.status,
      summary: res.summary,
      changed: res.changed || [],
      bytesFreed: res.bytesFreed || 0,
    });
    return res;
  }

  _autoDiscoverLocalPrograms(apps) {
    const byId = new Map(apps.map((a) => [a.id, a]));
    const searchRoots = [this.externalRoot];
    if (path.basename(this.externalRoot).toLowerCase() === 'dist') {
      searchRoots.push(path.dirname(this.externalRoot));
    }
    if (!searchRoots.includes(this.toolkitRoot)) searchRoots.push(this.toolkitRoot);

    const registerFile = (method, filePath, folderId) => {
      const ext = path.extname(filePath).toLowerCase();
      const base = path.basename(filePath, ext);
      const id = (folderId || base).toLowerCase().replace(/[^a-z0-9]+/g, '_');
      const spec = {
        method,
        file: filePath,
        args: '',
        scope: 'user',
        shortcut: method === 'portable',
        isLocalDiscovered: true,
        isMsi: ext === '.msi',
      };

      if (byId.has(id)) {
        const existing = byId.get(id);
        const alreadyListed = (existing.installers || []).some((x) => {
          if (!x.file) return false;
          return path.resolve(x.file).toLowerCase() === path.resolve(filePath).toLowerCase();
        });
        if (!alreadyListed) {
          existing.installers = [...(existing.installers || []), spec];
        }
      } else {
        const entry = {
          id,
          name: folderId ? `${folderId} (${base})` : base,
          category: 'Campus Software',
          description: `Local ${method}: ${path.basename(filePath)}`,
          publisher: 'Campus',
          needsAdmin: false,
          requires: [],
          installers: [spec],
          manualSteps: null,
          detect: { registryDisplayName: null, exePaths: [], wingetId: null },
          uninstall: { method: 'registry', command: null },
          verified: false,
          trustState: TRUST_STATES.UNKNOWN,
          isLocalDiscovered: true,
        };
        apps.unshift(entry);
        byId.set(id, entry);
      }
    };

    const scanDir = (dir, method, exts) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isFile() && exts.includes(path.extname(entry.name).toLowerCase())) {
          registerFile(method, full, null);
        } else if (entry.isDirectory()) {
          for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
            const subFull = path.join(full, sub.name);
            if (sub.isFile() && exts.includes(path.extname(sub.name).toLowerCase())) {
              registerFile(method, subFull, entry.name);
              break;
            }
          }
        }
      }
    };

    for (const root of searchRoots) {
      scanDir(path.join(root, 'installers'), 'offline', ['.exe', '.msi']);
      scanDir(path.join(root, 'portable'), 'portable', ['.zip']);
    }
  }

  saveUserPreset(name, appIds) {
    const file = path.join(this.writableRoot, 'config', 'user_presets.json');
    let list = [];
    try {
      if (fs.existsSync(file)) {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (raw && Array.isArray(raw.presets)) list = raw.presets;
      }
    } catch (_) {}
    const id = `user_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now()}`;
    const preset = { id, name, description: 'Saved user preset', apps: appIds, envTemplates: [], isUserPreset: true };
    list.push(preset);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ presets: list }, null, 2)}\n`);
    this.log('INFO', 'Catalog', `Saved user preset "${name}" (${appIds.length} apps)`);
    return preset;
  }

  sha256File(filePath) {
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(filePath));
    return hash.digest('hex').toLowerCase();
  }

  get powerShellPath() {
    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    return path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  }

  _getAllowedScripts() {
    const allowed = new Set(CORE_ALLOWED_SCRIPTS);
    try {
      const actionsPath = path.join(this.toolkitRoot, 'catalog', 'actions.json');
      if (fs.existsSync(actionsPath)) {
        const raw = JSON.parse(fs.readFileSync(actionsPath, 'utf8'));
        for (const a of (raw && Array.isArray(raw.actions) ? raw.actions : [])) {
          if (a && typeof a.script === 'string' && a.script.trim()) {
            allowed.add(a.script.replace(/\\/g, '/').trim());
          }
        }
      }
    } catch (_) {}
    try {
      const tasksPath = path.join(this.toolkitRoot, 'catalog', 'cleanup_tasks.json');
      if (fs.existsSync(tasksPath)) {
        const tasks = JSON.parse(fs.readFileSync(tasksPath, 'utf8'));
        for (const t of (Array.isArray(tasks) ? tasks : [])) {
          if (t && typeof t.script === 'string' && t.script.trim()) {
            const norm = t.script.replace(/\\/g, '/').trim();
            allowed.add(norm.startsWith('scripts/') ? norm.slice('scripts/'.length) : norm);
          }
        }
      }
    } catch (_) {}
    return allowed;
  }

  killProcessTree(child) {
    if (!child || !child.pid) return;
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true });
      } else {
        try { child.kill('SIGTERM'); } catch (_) {}
        setTimeout(() => {
          try { child.kill('SIGKILL'); } catch (_) {}
        }, 1500).unref?.();
      }
    } catch (_) {}
  }

  cancelOperation(runId) {
    const entry = this.activeProcesses.get(runId);
    if (!entry) return false;
    entry.cancelled = true;
    this.killProcessTree(entry.child);
    this.log('WARN', 'ScriptRunner', `Cancelled active operation: ${runId}`);
    return true;
  }

  cancelAllOperations() {
    let count = 0;
    for (const [runId, entry] of this.activeProcesses.entries()) {
      entry.cancelled = true;
      this.killProcessTree(entry.child);
      count++;
    }
    this.installCancelled = true;
    if (this.activeInstallProcess) {
      this.killProcessTree(this.activeInstallProcess);
      this.activeInstallProcess = null;
    }
    return count;
  }

  get network() {
    if (!this._networkEngine) {
      const { NetworkEngine } = require('./engine/network-engine');
      this._networkEngine = new NetworkEngine(this);
    }
    return this._networkEngine;
  }

  get troubleshoot() {
    if (!this._troubleshootEngine) {
      const { TroubleshootEngine } = require('./engine/troubleshoot-engine');
      this._troubleshootEngine = new TroubleshootEngine(this);
    }
    return this._troubleshootEngine;
  }

  get packages() {
    if (!this._packageEngine) {
      const { PackageEngine } = require('./engine/package-engine');
      this._packageEngine = new PackageEngine(this);
    }
    return this._packageEngine;
  }

  get hardware() {
    if (!this._hardwareEngine) {
      const { HardwareEngine } = require('./engine/hardware-engine');
      this._hardwareEngine = new HardwareEngine(this);
    }
    return this._hardwareEngine;
  }

  get provisioning() {
    if (!this._provisioningEngine) {
      const { ProvisioningEngine } = require('./engine/provisioning-engine');
      this._provisioningEngine = new ProvisioningEngine(this);
    }
    return this._provisioningEngine;
  }

  get assets() {
    if (!this._assetEngine) {
      const { AssetEngine } = require('./engine/asset-engine');
      this._assetEngine = new AssetEngine(this);
    }
    return this._assetEngine;
  }

  get recovery() {
    if (!this._recoveryEngine) {
      const { RecoveryEngine } = require('./engine/recovery-engine');
      this._recoveryEngine = new RecoveryEngine(this);
    }
    return this._recoveryEngine;
  }

  get fleet() {
    if (!this._fleetEngine) {
      const { FleetEngine } = require('./engine/fleet-engine');
      this._fleetEngine = new FleetEngine(this);
    }
    return this._fleetEngine;
  }

  get integrations() {
    if (!this._integrationsEngine) {
      const { IntegrationsEngine } = require('./engine/integrations-engine');
      this._integrationsEngine = new IntegrationsEngine(this);
    }
    return this._integrationsEngine;
  }

  runScript(relativeScriptPath, args = [], timeoutMs = 120000, onChild = null, options = {}) {
    const silent = Boolean(options && options.silent);
    const runId = (options && options.runId) ? String(options.runId) : null;
    return new Promise((resolve) => {
      const scriptsRoot = path.join(this.toolkitRoot, 'scripts');
      const normalizedRel = String(relativeScriptPath || '').replace(/\\/g, '/').trim();
      const id = path.basename(normalizedRel, '.ps1') || 'unknown';
      const start = Date.now();

      let fullPath;
      try {
        fullPath = assertSafeRelativeScript(normalizedRel, scriptsRoot);
      } catch (e) {
        this.log('ERROR', 'ScriptRunner', `Rejected unsafe script path "${normalizedRel}": ${e.message}`);
        return resolve(normalizeScriptResult({
          id,
          status: 'error',
          summary: `Blocked unsafe script path: ${normalizedRel}`,
          data: { badArgs: true },
          messages: [e.message],
          durationMs: 0,
        }));
      }

      if (!this._getAllowedScripts().has(normalizedRel)) {
        this.log('ERROR', 'ScriptRunner', `Rejected unlisted script: ${normalizedRel}`);
        return resolve(normalizeScriptResult({
          id,
          status: 'error',
          summary: `Script not in allowlist: ${normalizedRel}`,
          data: { badArgs: true },
          messages: ['Script must be registered in catalog/actions.json or core allowlist.'],
          durationMs: 0,
        }));
      }

      if (!fs.existsSync(fullPath)) {
        this.log('ERROR', 'ScriptRunner', `Missing script: ${normalizedRel}`);
        return resolve(normalizeScriptResult({
          id,
          status: 'error',
          summary: `Script not found: ${normalizedRel}`,
          data: {},
          messages: [`Missing file: ${fullPath}`],
          durationMs: 0,
        }));
      }

      const psArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fullPath, ...args];
      const child = spawn(this.powerShellPath, psArgs, { windowsHide: true });
      const procEntry = { child, cancelled: false, script: normalizedRel };
      const trackingKey = runId || `auto:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
      this.activeProcesses.set(trackingKey, procEntry);
      if (onChild) onChild(child);
      if (options && typeof options.stdin === 'string' && child.stdin) {
        child.stdin.on('error', () => {});
        child.stdin.write(options.stdin, 'utf8');
        child.stdin.end();
      }

      let stdoutBuf = '';
      const stderrLines = [];
      let resultLine = null;
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        this.killProcessTree(child);
      }, timeoutMs);

      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() || '';
        for (const line of lines) {
          if (line.startsWith('PROGRESS:')) {
            const payload = line.slice('PROGRESS:'.length);
            const sep = payload.indexOf('|');
            if (sep > 0) {
              this.emit('progress', { id, percent: Number.parseInt(payload.slice(0, sep), 10) || 0, text: redactSensitiveText(payload.slice(sep + 1)) });
            }
          } else if (line.startsWith('RESULT:')) {
            resultLine = line.slice('RESULT:'.length);
          }
        }
      });

      child.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8').trim();
        if (text) stderrLines.push(...text.split(/\r?\n/));
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        this.activeProcesses.delete(trackingKey);
        const durationMs = Date.now() - start;
        this.log('ERROR', 'ScriptRunner', `${normalizedRel} spawn error: ${err.message}`);
        return resolve(normalizeScriptResult({
          id,
          status: 'error',
          summary: 'Failed to launch PowerShell script',
          data: {},
          messages: [redactSensitiveText(err.message)],
          durationMs,
        }));
      });

      child.on('close', () => {
        clearTimeout(timer);
        this.activeProcesses.delete(trackingKey);
        if (stdoutBuf.startsWith('RESULT:')) resultLine = stdoutBuf.slice('RESULT:'.length);
        const durationMs = Date.now() - start;

        if (procEntry.cancelled) {
          this.log('WARN', 'ScriptRunner', `${normalizedRel} CANCELLED (${durationMs}ms)`);
          return resolve(normalizeScriptResult({
            id,
            status: 'cancelled',
            summary: 'Operation cancelled by user',
            data: { cancelled: true },
            messages: ['CANCELLED'],
            durationMs,
          }));
        }
        if (timedOut) {
          this.log('ERROR', 'ScriptRunner', `${normalizedRel} TIMEOUT (${durationMs}ms)`);
          return resolve(normalizeScriptResult({
            id,
            status: 'error',
            summary: 'Script timed out',
            data: { timedOut: true },
            messages: ['TIMEOUT', ...stderrLines.map((l) => redactSensitiveText(l))],
            durationMs,
          }));
        }
        if (!resultLine) {
          this.log('ERROR', 'ScriptRunner', `${normalizedRel} returned no RESULT (${durationMs}ms)`);
          return resolve(normalizeScriptResult({
            id,
            status: 'error',
            summary: 'Script returned no RESULT line',
            data: {},
            messages: stderrLines.length ? stderrLines.map((l) => redactSensitiveText(l)) : ['No output from script'],
            durationMs,
          }));
        }
        try {
          const parsed = normalizeScriptResult(JSON.parse(resultLine));
          parsed.durationMs = durationMs;
          if (!silent || parsed.status === 'error' || parsed.status === 'fail') {
            this.log(parsed.status === 'error' ? 'ERROR' : 'INFO', 'ScriptRunner', `${normalizedRel} ${redactSensitiveArgs(args).join(' ')} -> ${parsed.status} (${durationMs}ms)`);
          }
          return resolve(parsed);
        } catch (e) {
          this.log('ERROR', 'ScriptRunner', `${normalizedRel} invalid RESULT JSON: ${e.message}`);
          return resolve(normalizeScriptResult({
            id,
            status: 'error',
            summary: 'Invalid RESULT JSON',
            data: {},
            messages: [redactSensitiveText(e.message), redactSensitiveText(resultLine), ...stderrLines.map((l) => redactSensitiveText(l))],
            durationMs,
          }));
        }
      });
    });
  }

  async elevate() {
    const args = this.isPackaged
      ? [
          '-ExePath', process.env.PORTABLE_EXECUTABLE_FILE || this.execPath,
          '-ArgumentList', '--no-auto-elevate',
          '-WorkingDirectory', this.externalRoot,
        ]
      : [
          '-ExePath', this.execPath,
          '-ArgumentList', '. --no-auto-elevate',
          '-WorkingDirectory', this.externalRoot,
        ];
    const res = await this.runScript('elevate_relaunch.ps1', args);
    if (res.status === 'ok') {
      this.log('INFO', 'Elevation', 'Relaunching as administrator');
      return true;
    }
    this.log('WARN', 'Elevation', 'ELEVATION DECLINED');
    return false;
  }

  async _downloadUrlInstaller(url, appId) {
    if (!String(url).toLowerCase().startsWith('https://')) {
      throw new Error('Only https:// installer URLs are permitted');
    }
    const tempDir = path.join(process.env.TEMP || os.tmpdir(), 'ITToolkit');
    fs.mkdirSync(tempDir, { recursive: true });
    const rawName = path.basename(new URL(url).pathname) || `${appId}_setup.exe`;
    const safeName = `${appId}_${rawName.replace(/[^A-Za-z0-9._-]/g, '_')}`;
    const outPath = path.join(tempDir, safeName);

    const resp = await fetch(url, { headers: { 'User-Agent': 'ITToolkit/1.2' } });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} downloading ${url}`);
    const arrayBuf = await resp.arrayBuffer();
    fs.writeFileSync(outPath, Buffer.from(arrayBuf));
    return outPath;
  }

  _resolveEffectiveScope(instScope, isAdmin) {
    const pref = this.settings.defaultInstallScope || 'auto';
    if (pref === 'user') return 'user';
    if (pref === 'machine') return isAdmin ? 'machine' : 'user';
    if (instScope === 'machine' || instScope === 'user') return instScope;
    return isAdmin ? 'machine' : 'user';
  }

  _isCatalogAppDetected(app) {
    const det = (app && app.detect) || {};
    if (Array.isArray(det.exePaths)) {
      for (const ep of det.exePaths) {
        const exp = expandEnvVars(ep);
        if (exp && fs.existsSync(exp)) return true;
      }
    }
    if (Array.isArray(this.lastInventory) && this.lastInventory.length > 0) {
      if (this.lastInventory.some((inv) => matchCatalogApp(inv, [app]) !== null)) {
        return true;
      }
    }
    return false;
  }

  detectInstalledCatalogApps(catalogApps = null) {
    const apps = catalogApps || this.loadCatalog().apps;
    const result = {};
    for (const a of apps) {
      const matchedInv = this.lastInventory.find((inv) => inv.catalogId === a.id || matchCatalogApp(inv, [a]) !== null);
      const exeFound = Array.isArray(a.detect?.exePaths) && a.detect.exePaths.some((ep) => {
        const exp = expandEnvVars(ep);
        return exp && fs.existsSync(exp);
      });
      if (matchedInv && matchedInv.health === 'BROKEN') {
        result[a.id] = 'BROKEN';
      } else if (matchedInv || exeFound) {
        result[a.id] = 'INSTALLED';
      } else {
        result[a.id] = 'NOT INSTALLED';
      }
    }
    return result;
  }

  async installApps(appIds, { isAdmin, internetUp, wingetAvailable }) {
    if (this.isApplyBlocked()) {
      const blocked = this._integrityBlockedResult('install_apps', 'Apply');
      return {
        done: 0,
        failed: appIds.length,
        cancelled: 0,
        warnings: 0,
        restartRequired: false,
        integrityBlocked: true,
        items: appIds.map((id) => ({ id, name: id, status: 'failed', message: blocked.summary })),
      };
    }

    const catalog = this.loadCatalog();
    const byId = new Map(catalog.apps.map((a) => [a.id, a]));
    const ordered = [];
    const seen = new Set();

    const addWithDeps = (id) => {
      if (seen.has(id) || !byId.has(id)) return;
      const app = byId.get(id);
      for (const req of app.requires || []) addWithDeps(req);
      seen.add(id);
      ordered.push(app);
    };
    for (const id of appIds) addWithDeps(id);
    ordered.sort((a, b) => (a.category === 'Runtimes' ? -1 : b.category === 'Runtimes' ? 1 : 0));

    // Check system drive free space (< 2 GB blocks installs per spec)
    const sysDrive = (process.env.SystemDrive || 'C:').toUpperCase();
    const driveInfo = (this.lastMetrics.drives || []).find((d) => String(d.device).toUpperCase() === sysDrive);
    if (driveInfo && typeof driveInfo.freeGb === 'number' && driveInfo.freeGb < 2) {
      this.log('ERROR', 'Installer', `LOW DISK SPACE: ${driveInfo.freeGb} GB free on ${sysDrive}`);
      return {
        done: 0,
        failed: ordered.length,
        cancelled: 0,
        restartRequired: false,
        items: ordered.map((a) => ({ id: a.id, name: a.name, status: 'failed', message: 'LOW DISK SPACE' })),
      };
    }

    this.installCancelled = false;
    const summary = { done: 0, failed: 0, cancelled: 0, warnings: 0, restartRequired: false, items: [] };
    const timeoutMs = (this.settings.installTimeoutSec || 900) * 1000;

    for (const app of ordered) {
      if (this.installCancelled) {
        summary.cancelled++;
        summary.items.push({ id: app.id, name: app.name, status: 'cancelled', message: 'Cancelled' });
        this.emit('install:update', { appId: app.id, percent: 0, status: 'cancelled', text: 'Cancelled' });
        continue;
      }

      this.emit('install:update', { appId: app.id, percent: 10, status: 'running', text: `Preparing ${app.name}` });
      let installed = false;
      let cancelledByInstaller = false;
      let lastMsg = 'No available install method';
      let lastTrustState = classifyInstallerTrust({ isLocalDiscovered: Boolean(app.isLocalDiscovered) });

      for (const inst of app.installers || []) {
        const effScope = this._resolveEffectiveScope(inst.scope, isAdmin);
        if (inst.scope === 'machine' && !isAdmin) {
          lastMsg = 'ADMIN-LOCKED';
          continue;
        }
        if ((inst.method === 'winget' || inst.method === 'url') && (this.settings.offlineMode || !internetUp)) {
          lastMsg = this.settings.offlineMode ? 'OFFLINE MODE' : 'NO INTERNET';
          continue;
        }
        if (inst.method === 'winget' && !wingetAvailable) {
          lastMsg = 'WINGET MISSING';
          continue;
        }

        const args = ['-Method', inst.method, '-Scope', effScope, '-AppId', app.id];
        if (inst.method === 'winget') {
          args.push('-WingetId', inst.wingetId);
          lastTrustState = TRUST_STATES.UNKNOWN;
        } else if (inst.method === 'offline' || inst.method === 'portable') {
          const fullFile = path.isAbsolute(inst.file || '')
            ? inst.file
            : path.join(this.externalRoot, inst.file || '');
          if (!fs.existsSync(fullFile)) {
            lastMsg = 'FILE MISSING';
            continue;
          }
          if (inst.sha256) {
            const matched = this.sha256File(fullFile) === inst.sha256.toLowerCase();
            lastTrustState = classifyInstallerTrust({
              hasManifestSha256: true,
              sha256Matched: matched,
              isLocalDiscovered: Boolean(inst.isLocalDiscovered),
            });
            if (!matched) {
              lastMsg = 'HASH MISMATCH';
              this.log('ERROR', 'Installer', `${app.id}: HASH MISMATCH for ${fullFile}`);
              continue;
            }
          } else {
            lastTrustState = classifyInstallerTrust({
              hasManifestSha256: false,
              isLocalDiscovered: Boolean(inst.isLocalDiscovered),
            });
          }
          args.push('-File', fullFile);
          if (inst.args) args.push('-Args', inst.args);
          if (inst.extractTo) args.push('-Dest', inst.extractTo);
          if (inst.shortcut) args.push('-Shortcut');
        } else if (inst.method === 'url') {
          try {
            this.emit('install:update', { appId: app.id, percent: 25, status: 'running', text: `Downloading ${app.name}...` });
            const downloadedFile = await this._downloadUrlInstaller(inst.url, app.id);
            if (inst.sha256) {
              const matched = this.sha256File(downloadedFile) === inst.sha256.toLowerCase();
              lastTrustState = classifyInstallerTrust({
                hasManifestSha256: true,
                sha256Matched: matched,
              });
              if (!matched) {
                lastMsg = 'HASH MISMATCH';
                this.log('ERROR', 'Installer', `${app.id}: HASH MISMATCH for ${downloadedFile}`);
                try { fs.unlinkSync(downloadedFile); } catch (_) {}
                continue;
              }
            } else {
              lastTrustState = classifyInstallerTrust({ hasManifestSha256: false });
            }
            args.push('-File', downloadedFile);
            if (inst.args) args.push('-Args', inst.args);
            if (inst.extractTo) args.push('-Dest', inst.extractTo);
            if (inst.shortcut) args.push('-Shortcut');
          } catch (e) {
            lastMsg = e.message;
            this.log('ERROR', 'Installer', `${app.id}: URL download failed: ${e.message}`);
            continue;
          }
        }

        this.log('INFO', 'Installer', `Installing ${app.id} via ${inst.method} (scope=${effScope}, trust=${lastTrustState})`);
        const res = await this.runScript('install_run.ps1', args, timeoutMs, (child) => {
          this.activeInstallProcess = child;
        });
        this.activeInstallProcess = null;

        if (res.status === 'ok') {
          installed = true;
          if (res.data && res.data.restartRequired) summary.restartRequired = true;
          lastMsg = res.summary;
          break;
        }
        if (res.data && res.data.cancelled) {
          cancelledByInstaller = true;
          lastMsg = res.summary;
          break;
        }
        lastMsg = (res.messages && res.messages[0]) || res.summary;
      }

      if (this.installCancelled || cancelledByInstaller) {
        summary.cancelled++;
        summary.items.push({ id: app.id, name: app.name, status: 'cancelled', message: lastMsg || 'Cancelled', trustState: lastTrustState });
        this.emit('install:update', { appId: app.id, percent: 0, status: 'cancelled', text: lastMsg || 'Cancelled' });
      } else if (installed) {
        const hasDetectRules = Boolean(
          (app.detect && Array.isArray(app.detect.exePaths) && app.detect.exePaths.length > 0) ||
          (app.detect && app.detect.registryDisplayName)
        );
        const detected = !hasDetectRules || this._isCatalogAppDetected(app);
        this.actionsTaken.push(`Installed ${app.name}`);
        this.appendAuditEntry({
          actionId: `install:${app.id}`,
          mode: 'Apply',
          status: detected ? 'ok' : 'warn',
          summary: detected ? lastMsg : 'INSTALLED BUT NOT DETECTED',
          changed: [{ type: 'app', target: app.id, before: 'not installed', after: 'installed', trustState: lastTrustState }],
          bytesFreed: 0,
        });
        if (detected) {
          summary.done++;
          summary.items.push({ id: app.id, name: app.name, status: 'done', message: lastMsg, trustState: lastTrustState });
          this.emit('install:update', { appId: app.id, percent: 100, status: 'done', text: lastMsg });
        } else {
          summary.done++;
          summary.warnings++;
          const warnMsg = 'INSTALLED BUT NOT DETECTED';
          summary.items.push({ id: app.id, name: app.name, status: 'warn', message: warnMsg, trustState: lastTrustState });
          this.emit('install:update', { appId: app.id, percent: 100, status: 'warn', text: warnMsg });
        }
      } else {
        summary.failed++;
        this.appendAuditEntry({
          actionId: `install:${app.id}`,
          mode: 'Apply',
          status: 'fail',
          summary: lastMsg,
          changed: [],
          bytesFreed: 0,
        });
        summary.items.push({ id: app.id, name: app.name, status: 'failed', message: lastMsg, trustState: lastTrustState });
        this.emit('install:update', { appId: app.id, percent: 0, status: 'failed', text: lastMsg });
      }
    }

    return summary;
  }

  cancelInstall() {
    this.installCancelled = true;
    if (this.activeInstallProcess) {
      this.killProcessTree(this.activeInstallProcess);
      this.activeInstallProcess = null;
      this.log('WARN', 'Installer', 'Install queue cancelled by user');
    }
  }

  loadLastInventory() {
    try {
      const f = path.join(this.writableRoot, 'config', 'state', 'last_inventory.json');
      if (fs.existsSync(f)) {
        const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
        return Array.isArray(raw.apps) ? raw.apps : [];
      }
    } catch (_) {}
    return [];
  }

  _persistInventory() {
    try {
      const f = path.join(this.writableRoot, 'config', 'state', 'last_inventory.json');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, JSON.stringify({ scannedAt: new Date().toISOString(), apps: this.lastInventory }, null, 2));
    } catch (_) {}
  }

  async scanInventory() {
    const res = await this.runScript('inv_apps.ps1');
    if (res.status === 'ok' && res.data && Array.isArray(res.data.apps)) {
      const catalog = this.loadCatalog();
      const prevByName = new Map(this.lastInventory.map((a) => [String(a.name || '').toLowerCase(), a]));
      this.lastInventory = res.data.apps.map((app) => {
        const matched = matchCatalogApp(app, catalog.apps);
        const prev = prevByName.get(String(app.name || '').toLowerCase());
        return {
          ...app,
          catalogId: matched ? matched.id : null,
          wingetId: app.wingetId || (matched && matched.detect ? matched.detect.wingetId || '' : ''),
          health: (prev && prev.health) || app.health || 'UNKNOWN',
          checks: (prev && prev.checks) || [],
          outdated: Boolean(prev && prev.outdated),
          fix: (prev && prev.fix) || 'none',
        };
      });
      res.data.apps = this.lastInventory;
      this._persistInventory();
    }
    return res;
  }

  async checkAppHealth(app, online) {
    const rulesPath = path.join(this.toolkitRoot, 'catalog', 'health_rules.json');
    const catalogPath = path.join(this.toolkitRoot, 'catalog', 'apps.json');
    let catalogId = app.catalogId || '';
    if (!catalogId) {
      const cat = this.loadCatalog();
      const matched = matchCatalogApp(app, cat.apps);
      if (matched) catalogId = matched.id;
    }
    const effectiveId = catalogId || app.id || app.name;
    const args = ['-AppId', effectiveId, '-RulesPath', rulesPath, '-CatalogPath', catalogPath];
    if (app.wingetId) args.push('-WingetId', app.wingetId);
    if (app.installLocation) args.push('-InstallLocation', app.installLocation);
    if (app.displayIcon) args.push('-DisplayIcon', app.displayIcon);
    if (app.version) args.push('-InstalledVersion', app.version);
    if (online && !this.settings.offlineMode) args.push('-Online');

    const res = await this.runScript('inv_health.ps1', args);
    const data = res.data || {};
    const health = data.health || 'UNKNOWN';
    const checks = Array.isArray(data.checks) ? data.checks : [];
    const outdated = checks.some((c) => c.type === 'outdated' && c.status === 'WARN');
    const fix = data.fix || 'none';

    const idx = this.lastInventory.findIndex((a) => String(a.name || '').toLowerCase() === String(app.name || '').toLowerCase());
    if (idx >= 0) {
      this.lastInventory[idx] = {
        ...this.lastInventory[idx],
        catalogId: catalogId || this.lastInventory[idx].catalogId || null,
        health,
        checks,
        outdated,
        fix,
      };
      this._persistInventory();
    }
    return res;
  }

  async fixApp(app, env) {
    const catalogId = app.catalogId || (matchCatalogApp(app, this.loadCatalog().apps)?.id);
    const fixRule = String(app.fix || 'reinstall');
    if (fixRule.startsWith('installDependency:')) {
      const depId = fixRule.split(':')[1];
      if (depId) {
        const sum = await this.installApps([depId], env);
        return {
          id: 'apps_fix',
          status: sum.failed > 0 ? 'fail' : 'ok',
          summary: sum.failed > 0 ? `Dependency ${depId} failed` : `Installed dependency ${depId}`,
          data: sum,
          messages: sum.items.map((i) => `${i.name}: ${i.message}`),
        };
      }
    }
    if (fixRule === 'repair') return this.repairApp(app, env);
    if (catalogId) {
      const sum = await this.installApps([catalogId], env);
      return {
        id: 'apps_fix',
        status: sum.failed > 0 ? 'fail' : 'ok',
        summary: sum.failed > 0 ? `Reinstall failed: ${sum.items[0]?.message || ''}` : `Reinstalled ${app.name}`,
        data: sum,
        messages: sum.items.map((i) => `${i.name}: ${i.message}`),
      };
    }
    return { id: 'apps_fix', status: 'fail', summary: 'App is not in the catalog; reinstall manually', data: {}, messages: [] };
  }

  async repairApp(app, env) {
    if (this.isApplyBlocked()) return this._integrityBlockedResult(`repair:${app.name}`, 'Apply');
    const uninst = String(app.uninstallString || '');
    const msiMatch = uninst.match(/\{[0-9A-Fa-f-]{36}\}/);
    if (msiMatch && /msiexec/i.test(uninst)) {
      const res = await this.runScript('uninstall_run.ps1', ['-Method', 'command', '-Command', `msiexec.exe /fa ${msiMatch[0]} /qn /norestart`]);
      this.appendAuditEntry({ actionId: `repair:${app.catalogId || app.name}`, mode: 'Apply', status: res.status, summary: res.summary, changed: [], bytesFreed: 0 });
      if (res.status === 'ok') this.actionsTaken.push(`Repaired ${app.name}`);
      return res;
    }
    return this.fixApp({ ...app, fix: 'reinstall' }, env);
  }

  async uninstallApp(app) {
    if (this.isApplyBlocked()) return this._integrityBlockedResult(`uninstall:${app.name}`, 'Apply');
    const args = [];
    if (app.wingetId && !app.wingetIdTruncated) {
      args.push('-Method', 'winget', '-WingetId', app.wingetId);
    } else if (app.quietUninstall) {
      args.push('-Method', 'command', '-Command', app.quietUninstall);
    } else if (app.uninstallString) {
      args.push('-Method', 'command', '-Command', app.uninstallString);
    } else {
      return { id: 'uninstall_run', status: 'fail', summary: 'No uninstall command available', data: {}, messages: [] };
    }
    const res = await this.runScript('uninstall_run.ps1', args, 300000);
    this.appendAuditEntry({
      actionId: `uninstall:${app.catalogId || app.name}`,
      mode: 'Apply',
      status: res.status,
      summary: res.summary,
      changed: res.status === 'ok' ? [{ type: 'app', target: app.name, before: 'installed', after: 'removed' }] : [],
      bytesFreed: 0,
    });
    if (res.status === 'ok') {
      this.actionsTaken.push(`Uninstalled ${app.name}`);
      this.lastInventory = this.lastInventory.filter((a) => String(a.name || '').toLowerCase() !== String(app.name || '').toLowerCase());
      this._persistInventory();
    }
    return res;
  }

  exportInventoryCsv(apps) {
    const outPath = path.join(this.writableRoot, 'reports', `inventory_${new Date().toISOString().slice(0, 10)}.csv`);
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = ['Name,Version,Publisher,InstalledOn,Source,Health'];
    for (const a of apps) {
      rows.push([a.name, a.version, a.publisher, a.installDate, a.source, a.health || 'UNKNOWN'].map(esc).join(','));
    }
    fs.writeFileSync(outPath, rows.join('\n'), 'utf8');
    this.log('INFO', 'Apps', `Exported inventory CSV to ${outPath}`);
    return outPath;
  }

  async runDiagnosticsAll() {
    const allTests = [];
    const queue = [...DIAG_SCRIPTS];
    const runNext = async () => {
      while (queue.length > 0) {
        const script = queue.shift();
        let extraArgs = [];
        if (script === 'diag_lab.ps1') {
          extraArgs = ['-PresetId', this.settings.labStandardPreset || 'ai_lab_standard'];
        } else if (script === 'diag_drivers.ps1') {
          extraArgs = ['-DriversRoot', this.externalRoot];
          if (this.settings.driverSourcePath) {
            extraArgs.push('-DriverSource', this.settings.driverSourcePath);
          }
        }
        const res = await this.runScript(script, extraArgs);
        if (res.data && Array.isArray(res.data.tests)) {
          allTests.push(...res.data.tests);
        }
      }
    };
    await Promise.all([runNext(), runNext(), runNext()]);
    const brokenCount = this.lastInventory.filter((a) => a.health === 'BROKEN').length;
    const score = computeHealthScore(allTests, brokenCount);
    const payload = { scannedAt: new Date().toISOString(), healthScore: score, tests: allTests };
    fs.writeFileSync(path.join(this.writableRoot, 'config', 'state', 'last_scan.json'), JSON.stringify(payload, null, 2));
    return payload;
  }

  loadLastScan() {
    try {
      const f = path.join(this.writableRoot, 'config', 'state', 'last_scan.json');
      if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (_) {}
    return null;
  }

  async runRepair(actionId) {
    return this.runAction(actionId, 'Apply', {});
  }

  loadCleanupTasks() {
    const f = path.join(this.toolkitRoot, 'catalog', 'cleanup_tasks.json');
    if (!fs.existsSync(f)) return [];
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  }

  async checkCleanupAll(isAdmin) {
    const tasks = this.loadCleanupTasks();
    const results = [];
    for (const t of tasks) {
      const fullScript = path.join(this.toolkitRoot, t.script);
      if (!fs.existsSync(fullScript)) {
        results.push({ ...t, uiState: computeCleanupUiState({ scriptMissing: true }), managedBy: 'None', lastRun: '-', lastResult: 'Owner script not supplied' });
        continue;
      }
      if (!isAdmin) {
        results.push({ ...t, uiState: computeCleanupUiState({ status: 'needs_admin' }), managedBy: 'None', lastRun: '-', lastResult: 'Needs Admin' });
        continue;
      }
      const rel = path.relative(path.join(this.toolkitRoot, 'scripts'), fullScript);
      const res = await this.runScript(rel, ['-Mode', 'Check']);
      const d = res.data || {};
      const uiState = computeCleanupUiState({ status: res.status, data: d });
      const assetMissing = d.assetExists === false && !d.appliedNow;
      results.push({
        ...t,
        uiState,
        assetMissing,
        usingFallback: Boolean(d.usingFallback),
        managedBy: d.managedBy || 'None',
        lastRun: d.lastRun || '-',
        lastResult: d.lastResult || res.summary,
      });
    }
    fs.writeFileSync(path.join(this.writableRoot, 'config', 'state', 'last_cleanup.json'), JSON.stringify({ checkedAt: new Date().toISOString(), tasks: results }, null, 2));
    return results;
  }

  loadLastCleanup() {
    try {
      const f = path.join(this.writableRoot, 'config', 'state', 'last_cleanup.json');
      if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (_) {}
    return null;
  }

  async runCleanupTask(taskId, mode) {
    if (mode !== 'Check' && this.isApplyBlocked()) {
      return this._integrityBlockedResult(`cleanup_${taskId}`, mode);
    }
    const tasks = this.loadCleanupTasks();
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return { id: taskId, status: 'error', summary: `Unknown task: ${taskId}`, data: {}, messages: [] };
    const fullScript = path.join(this.toolkitRoot, task.script);
    if (!fs.existsSync(fullScript)) {
      return { id: taskId, status: 'fail', summary: 'INPUT MISSING', data: {}, messages: [`Missing ${fullScript}`] };
    }
    const rel = path.relative(path.join(this.toolkitRoot, 'scripts'), fullScript);
    const res = await this.runScript(rel, ['-Mode', mode]);
    if (mode !== 'Check') {
      this.appendAuditEntry({
        actionId: `cleanup_${taskId}`,
        mode,
        status: res.status,
        summary: res.summary,
        changed: res.changed || [],
        bytesFreed: res.bytesFreed || 0,
      });
    }
    if (res.status === 'ok') this.actionsTaken.push(`Cleanup ${task.name}: ${mode}`);
    return res;
  }

  async runCleanupAll(mode) {
    const tasks = this.loadCleanupTasks().sort((a, b) => (a.order || 0) - (b.order || 0));
    const results = [];
    for (const t of tasks) {
      results.push(await this.runCleanupTask(t.id, mode));
    }
    return results;
  }

  listReports() {
    const dir = path.join(this.writableRoot, 'reports');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        try {
          const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          return { file: f, path: path.join(dir, f), scanDate: data.scanDate || '', healthScore: data.healthScore ?? '-', lab: data.lab || '', room: data.room || '' };
        } catch (_) {
          return { file: f, path: path.join(dir, f), scanDate: '', healthScore: '-', lab: '', room: '' };
        }
      })
      .sort((a, b) => b.file.localeCompare(a.file));
  }

  async generateReport({ lab, room, technician, renderPdfFn }) {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const pcName = (process.env.COMPUTERNAME || os.hostname() || 'PC').replace(/[^A-Za-z0-9_-]/g, '_');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
    const base = path.join(this.writableRoot, 'reports', `${pcName}_${stamp}`);

    const lastScan = this.loadLastScan() || { healthScore: 100, tests: [] };
    const lastCleanup = this.loadLastCleanup() || { tasks: [] };

    const report = {
      toolkitVersion: TOOLKIT_VERSION,
      scanDate: now.toISOString(),
      lab: lab !== undefined ? lab : this.settings.labName,
      room: room !== undefined ? room : this.settings.roomNumber,
      technician: technician !== undefined ? technician : this.settings.technicianName,
      identity: this.lastIdentity,
      metrics: this.lastMetrics,
      healthScore: lastScan.healthScore,
      tests: lastScan.tests || [],
      apps: this.lastInventory || [],
      cleanup: lastCleanup.tasks || [],
      actionsTaken: this.actionsTaken,
    };

    fs.writeFileSync(`${base}.json`, JSON.stringify(report, null, 2), 'utf8');
    const html = buildReportHtml(report, pcName);
    fs.writeFileSync(`${base}.html`, html, 'utf8');
    if (renderPdfFn) {
      await renderPdfFn(`${base}.html`, `${base}.pdf`);
    }
    this.log('INFO', 'Reports', `Generated report ${path.basename(base)}.{json,html,pdf}`);
    return { base, json: `${base}.json`, html: `${base}.html`, pdf: `${base}.pdf` };
  }

  mergeReportsCsv(fileNames) {
    validateReportFileNames(fileNames);
    const dir = path.resolve(this.writableRoot, 'reports');
    const outPath = path.join(dir, `lab_summary_${new Date().toISOString().slice(0, 10)}.csv`);
    const rows = ['pc_name,scan_date,lab,room,os_build,health_score,disk_c_free_pct,ram_gb,failed_tests,warned_tests,broken_apps,cleanup_permanent,cleanup_total'];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

    for (const f of fileNames) {
      const fullPath = path.resolve(dir, path.basename(f));
      if (!isPathInside(fullPath, dir, process.platform === 'win32')) continue;
      try {
        const r = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        const tests = r.tests || [];
        const failed = tests.filter((t) => t.status === 'fail').length;
        const warned = tests.filter((t) => t.status === 'warn').length;
        const broken = (r.apps || []).filter((a) => a.health === 'BROKEN').length;
        const cl = r.cleanup || [];
        const perm = cl.filter((c) => c.uiState === 'APPLIED PERMANENTLY').length;
        rows.push([
          (r.identity && r.identity.pcName) || '',
          r.scanDate || '',
          r.lab || '',
          r.room || '',
          (r.identity && r.identity.osBuild) || '',
          r.healthScore ?? '',
          (r.metrics && r.metrics.diskCFreePct) ?? '',
          (r.metrics && r.metrics.ramTotalGb) ?? '',
          failed,
          warned,
          broken,
          perm,
          cl.length,
        ].map(esc).join(','));
      } catch (_) {}
    }
    fs.writeFileSync(outPath, rows.join('\n'), 'utf8');
    this.log('INFO', 'Reports', `Merged ${fileNames.length} reports to ${outPath}`);
    return outPath;
  }
}

module.exports = {
  ToolkitEngine,
  TOOLKIT_VERSION,
  DEFAULT_SETTINGS,
  VALID_ACTION_CATEGORIES,
  VALID_ACTION_RISKS,
  validateActionsManifest,
  computeHealthScore,
  computeCleanupUiState,
  matchCatalogApp,
  escapeHtml,
  buildReportHtml,
};
