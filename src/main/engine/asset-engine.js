'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { redactObject, redactSensitiveText } = require('./security-utils');
const { loadHealthScoreV2Config, computeHealthScoreV2 } = require('./health-score-v2');

const MAX_HEALTH_HISTORY = 50;
const PLACEHOLDER_SEEDS = new Set([
  'unknown',
  'to be filled by o.e.m.',
  'to be filled by oem',
  'default string',
  'system serial number',
  'system product name',
  'system manufacturer',
  'chassis serial number',
  'base board serial number',
  'not specified',
  'not applicable',
  'none',
  'o.e.m.',
  'oem',
  'n/a',
  'invalid',
  '0',
  'empty',
  '00000000-0000-0000-0000-000000000000',
  'ffffffff-ffff-ffff-ffff-ffffffffffff',
]);

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanSeedPart(val) {
  if (val === null || val === undefined) return '';
  const trimmed = String(val).trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_SEEDS.has(lower)) return '';
  if (/^0+$/.test(lower) || /^f+$/.test(lower)) return '';
  return lower;
}

function computeMachineId({ biosUuid, serialNumber, computerName } = {}) {
  const parts = [];
  const u = cleanSeedPart(biosUuid);
  const s = cleanSeedPart(serialNumber);
  const c = cleanSeedPart(computerName);

  if (u) parts.push(`uuid:${u}`);
  if (s) parts.push(`sn:${s}`);
  if (parts.length === 0) {
    parts.push(`pc:${c || 'unknown'}`);
  }

  const seed = parts.join('|');
  const digest = crypto.createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 16);
  return `pc_${digest}`;
}

function maskSerial(serial) {
  if (serial === null || serial === undefined) return 'Unknown';
  const trimmed = String(serial).trim();
  if (!trimmed || PLACEHOLDER_SEEDS.has(trimmed.toLowerCase())) return 'Unknown';
  if (trimmed.length <= 4) return '****';
  return `****${trimmed.slice(-4)}`;
}

function safeString(val, fallback = '', maxLen = 500) {
  if (val === null || val === undefined) return fallback;
  const cleaned = redactSensitiveText(String(val).replace(/\0/g, '').trim());
  if (!cleaned) return fallback;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned;
}

function safeStringArray(val, maxItems = 50, maxLen = 300) {
  if (!Array.isArray(val)) return [];
  const out = [];
  for (const item of val) {
    if (out.length >= maxItems) break;
    const s = safeString(item, '', maxLen);
    if (s) out.push(s);
  }
  return out;
}

function stripRawIdentifiers(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(stripRawIdentifiers);
  const out = {};
  for (const key of Object.keys(obj)) {
    if (key.toLowerCase() === 'biosuuid') continue;
    out[key] = stripRawIdentifiers(obj[key]);
  }
  return out;
}

function cloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function normalizeTimestamp(val) {
  if (typeof val === 'string' && val.trim()) {
    const parsed = Date.parse(val.trim());
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date().toISOString();
}

function computeLatestMaintenanceTs(history) {
  let latestMs = -1;
  let latestIso = null;
  for (const entry of history) {
    if (!entry || !entry.timestamp) continue;
    const ms = Date.parse(entry.timestamp);
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      latestIso = new Date(ms).toISOString();
    }
  }
  return latestIso;
}

function formatStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function buildAssetReportHtml(asset) {
  const hv2 = asset.healthV2 || {};
  const score = Number.isFinite(hv2.score) ? hv2.score : 0;
  const grade = hv2.grade || 'UNKNOWN';
  const scoreColor = grade === 'GOOD'
    ? '#0B7A43'
    : grade === 'FAIR'
      ? '#8A6100'
      : grade === 'POOR'
        ? '#B3261E'
        : '#5C574D';

  const assignment = asset.assignment || {};
  const cpu = asset.cpu || {};
  const storage = Array.isArray(asset.storageSummary) ? asset.storageSummary : [];
  const gpus = Array.isArray(asset.gpus) ? asset.gpus : [];
  const nics = Array.isArray(asset.networkAdapters) ? asset.networkAdapters : [];
  const categories = hv2.categories && typeof hv2.categories === 'object' ? Object.values(hv2.categories) : [];
  const criticalFindings = Array.isArray(hv2.criticalFindings) ? hv2.criticalFindings : [];
  const deductions = Array.isArray(hv2.deductions) ? hv2.deductions : [];
  const unknownChecks = Array.isArray(hv2.unknownChecks) ? hv2.unknownChecks : [];
  const trend = hv2.trend || {};
  const maintenance = Array.isArray(asset.maintenanceHistory) ? asset.maintenanceHistory : [];
  const attachedReports = Array.isArray(asset.attachedReports) ? asset.attachedReports : [];

  const identityRows = [
    ['Computer Name', asset.computerName || 'Unknown'],
    ['Machine ID', asset.machineId || 'Unknown'],
    ['Manufacturer', asset.manufacturer || 'Unknown'],
    ['Model', asset.model || 'Unknown'],
    ['Serial (Masked)', asset.serialNumber || 'Unknown'],
    [asset.partOfDomain ? 'Domain' : 'Workgroup', asset.domainOrWorkgroup || 'Unknown'],
    ['OS Edition', asset.osEdition || 'Unknown'],
    ['OS Version / Build', `${asset.osVersion || 'Unknown'} (${asset.osBuild || 'Unknown'})`],
    ['Architecture', asset.osArchitecture || 'Unknown'],
    ['Activation State', asset.activationState || 'Unknown'],
    ['Room / Lab / Group', `${assignment.room || '-'} / ${assignment.lab || '-'} / ${assignment.group || '-'}`],
    ['Last Seen', asset.lastSeenAt || '-'],
    ['Last Maintenance', asset.lastMaintenanceAt || '-'],
    ['Installed Apps Count', asset.installedAppsCount !== undefined ? asset.installedAppsCount : 'Unknown'],
    ['Drivers / Problems', `${asset.driverCount !== undefined ? asset.driverCount : 'Unknown'} / ${asset.problemDriverCount !== undefined ? asset.problemDriverCount : 'Unknown'}`],
    ['Assignment Notes', assignment.notes || '-'],
  ];

  const trendSummary = trend.previousScore !== null && trend.previousScore !== undefined
    ? `${trend.direction || 'unchanged'} (prev ${trend.previousScore}, delta ${trend.delta >= 0 ? '+' : ''}${trend.delta})`
    : 'baseline (no prior score)';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Asset Report - ${escapeHtml(asset.computerName || asset.machineId)}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; border-radius: 0; }
    body { font-family: Inter, Segoe UI, sans-serif; background: #F2EBDD; color: #1B1B1B; margin: 0; padding: 14px; font-size: 11px; line-height: 1.35; }
    h1 { font-family: Consolas, monospace; font-size: 18px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 6px; margin: 0 0 10px 0; }
    h2 { font-family: Consolas, monospace; font-size: 13px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 3px; margin: 14px 0 6px 0; break-after: avoid; }
    .card { background: #FBF6EA; border: 2px solid #1B1B1B; padding: 10px 12px; margin-bottom: 10px; break-inside: avoid; }
    .crit-box { background: #FCE8E6; border: 2px solid #B3261E; padding: 8px 12px; margin-bottom: 10px; }
    .crit-title { font-family: Consolas, monospace; font-weight: 700; color: #B3261E; text-transform: uppercase; margin-bottom: 4px; }
    .score-row { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
    .score-num { font-family: Consolas, monospace; font-size: 32px; font-weight: 700; color: ${scoreColor}; }
    .badge { font-family: Consolas, monospace; font-size: 11px; font-weight: 700; border: 2px solid ${scoreColor}; color: ${scoreColor}; padding: 2px 8px; text-transform: uppercase; }
    .badge-warn { border-color: #8A6100; color: #8A6100; }
    table { width: 100%; border-collapse: collapse; margin-top: 4px; background: #FBF6EA; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th, td { border: 1px solid #1B1B1B; padding: 4px 6px; text-align: left; vertical-align: top; word-break: break-word; }
    th { background: #E8DFCB; font-family: Consolas, monospace; font-size: 10px; text-transform: uppercase; }
    .st-critical, .st-fail { color: #B3261E; font-weight: 700; }
    .st-warn, .st-unknown { color: #8A6100; font-weight: 700; }
    .st-ok { color: #0B7A43; font-weight: 700; }
    .footer-note { font-family: Consolas, monospace; font-size: 9px; color: #5C574D; margin-top: 12px; }
  </style>
</head>
<body>
  <h1>IT TOOLKIT ASSET REPORT &mdash; ${escapeHtml(asset.computerName || 'Unknown')}</h1>

  <div class="card score-row">
    <div class="score-num">${escapeHtml(grade === 'UNKNOWN' ? 'N/A' : `${score}/100`)}</div>
    <div class="badge">${escapeHtml(grade)}</div>
    ${hv2.incomplete ? '<div class="badge badge-warn">INCOMPLETE</div>' : ''}
    <div>
      <div><strong>Formula:</strong> v${escapeHtml(hv2.formulaVersion || '2.0.0')}</div>
      <div><strong>Completeness:</strong> ${escapeHtml(hv2.completenessPct !== undefined ? hv2.completenessPct : 0)}%</div>
      <div><strong>Trend:</strong> ${escapeHtml(trendSummary)}</div>
      <div><strong>Evaluated:</strong> ${escapeHtml(hv2.evaluatedAt || '-')}</div>
    </div>
  </div>

  ${criticalFindings.length > 0 ? `
  <div class="crit-box">
    <div class="crit-title">Critical Findings (${escapeHtml(criticalFindings.length)})</div>
    <table>
      <thead><tr><th>Category</th><th>Test</th><th>Status</th><th>Summary</th><th>Reason</th></tr></thead>
      <tbody>
        ${criticalFindings.map((cf) => `<tr><td>${escapeHtml(cf.category)}</td><td>${escapeHtml(cf.name || cf.testId)}</td><td class="st-critical">${escapeHtml(cf.status)}</td><td>${escapeHtml(cf.summary)}</td><td>${escapeHtml(cf.reason)}</td></tr>`).join('')}
      </tbody>
    </table>
  </div>` : ''}

  <h2>Identity &amp; Assignment</h2>
  <table>
    <thead><tr><th>Property</th><th>Value</th></tr></thead>
    <tbody>
      ${identityRows.map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`).join('')}
    </tbody>
  </table>

  <h2>Hardware Summary</h2>
  <div class="card">
    <div><strong>CPU:</strong> ${escapeHtml(cpu.name || 'Unknown')} (${escapeHtml(cpu.cores !== undefined ? cpu.cores : 'Unknown')} cores / ${escapeHtml(cpu.logicalProcessors !== undefined ? cpu.logicalProcessors : 'Unknown')} logical)</div>
    <div><strong>RAM:</strong> ${escapeHtml(asset.ramGb !== undefined ? asset.ramGb : 'Unknown')} GB</div>
  </div>

  <table>
    <thead><tr><th>Drive</th><th>Label</th><th>File System</th><th>Total GB</th><th>Free GB</th><th>Free %</th></tr></thead>
    <tbody>
      ${storage.length > 0
        ? storage.map((d) => `<tr><td>${escapeHtml(d.driveLetter)}</td><td>${escapeHtml(d.label || '-')}</td><td>${escapeHtml(d.fileSystem)}</td><td>${escapeHtml(d.totalGb)}</td><td>${escapeHtml(d.freeGb)}</td><td>${escapeHtml(d.freePct)}</td></tr>`).join('')
        : '<tr><td colspan="6">No storage data collected</td></tr>'}
    </tbody>
  </table>

  <table>
    <thead><tr><th>GPU</th><th>Driver Version</th><th>Adapter RAM (MB)</th></tr></thead>
    <tbody>
      ${gpus.length > 0
        ? gpus.map((g) => `<tr><td>${escapeHtml(g.name)}</td><td>${escapeHtml(g.driverVersion)}</td><td>${escapeHtml(g.adapterRamMb)}</td></tr>`).join('')
        : '<tr><td colspan="3">No GPU data collected</td></tr>'}
    </tbody>
  </table>

  <table>
    <thead><tr><th>Adapter</th><th>Status</th><th>MAC Address</th><th>Link Speed</th><th>IPv4</th></tr></thead>
    <tbody>
      ${nics.length > 0
        ? nics.map((n) => `<tr><td>${escapeHtml(n.name)}</td><td>${escapeHtml(n.status)}</td><td>${escapeHtml(n.macAddress)}</td><td>${escapeHtml(n.linkSpeed)}</td><td>${escapeHtml(n.ipv4)}</td></tr>`).join('')
        : '<tr><td colspan="5">No network adapter data collected</td></tr>'}
    </tbody>
  </table>

  <h2>Health Score V2 Breakdown</h2>
  <table>
    <thead><tr><th>Category</th><th>Weight</th><th>Score</th><th>Earned</th><th>Status</th><th>Eval / Pass / Warn / Fail / Crit / Unk</th></tr></thead>
    <tbody>
      ${categories.length > 0
        ? categories.map((c) => `<tr><td>${escapeHtml(c.label || c.key)}</td><td>${escapeHtml(c.weight)}</td><td>${escapeHtml(c.score === null ? 'UNKNOWN' : c.score)}</td><td>${escapeHtml(c.earnedWeight)}</td><td class="st-${escapeHtml(c.status)}">${escapeHtml(c.status)}</td><td>${escapeHtml(`${c.evaluatedCount}/${c.passedCount}/${c.warnCount}/${c.failCount}/${c.criticalCount}/${c.unknownCount}`)}</td></tr>`).join('')
        : '<tr><td colspan="6">No health evaluation available</td></tr>'}
    </tbody>
  </table>

  <h2>Deductions</h2>
  <table>
    <thead><tr><th>Category</th><th>Points</th><th>Test</th><th>Status</th><th>Evidence</th></tr></thead>
    <tbody>
      ${deductions.length > 0
        ? deductions.map((d) => `<tr><td>${escapeHtml(d.category)}</td><td>-${escapeHtml(d.points)}</td><td>${escapeHtml(d.name || d.testId)}</td><td class="st-${escapeHtml(d.status)}">${escapeHtml(d.status)}</td><td>${escapeHtml(d.evidence)}</td></tr>`).join('')
        : '<tr><td colspan="5">No deductions recorded</td></tr>'}
    </tbody>
  </table>

  ${unknownChecks.length > 0 ? `
  <h2>Unknown / Incomplete Checks</h2>
  <table>
    <thead><tr><th>Category</th><th>Test</th><th>Status</th><th>Summary</th></tr></thead>
    <tbody>
      ${unknownChecks.map((u) => `<tr><td>${escapeHtml(u.category)}</td><td>${escapeHtml(u.name || u.testId)}</td><td class="st-unknown">${escapeHtml(u.status)}</td><td>${escapeHtml(u.summary)}</td></tr>`).join('')}
    </tbody>
  </table>` : ''}

  <h2>Maintenance History</h2>
  <table>
    <thead><tr><th>Timestamp</th><th>Technician</th><th>Ticket</th><th>Symptom</th><th>Workflow</th><th>Actions</th><th>Findings / Notes</th></tr></thead>
    <tbody>
      ${maintenance.length > 0
        ? maintenance.map((m) => `<tr><td>${escapeHtml(m.timestamp)}</td><td>${escapeHtml(m.technician || '-')}</td><td>${escapeHtml(m.ticketRef || '-')}</td><td>${escapeHtml(m.symptom || '-')}</td><td>${escapeHtml(m.workflowId || '-')}</td><td>${escapeHtml((m.actionsPerformed || []).join('; ') || '-')}</td><td>${escapeHtml([m.findings, m.hardwareChanges, m.beforeAfter, m.notes].filter(Boolean).join(' | ') || '-')}</td></tr>`).join('')
        : '<tr><td colspan="7">No maintenance records logged</td></tr>'}
    </tbody>
  </table>

  <h2>Attached Reports</h2>
  <table>
    <thead><tr><th>Timestamp</th><th>Kind</th><th>Label</th><th>Path</th></tr></thead>
    <tbody>
      ${attachedReports.length > 0
        ? attachedReports.map((r) => `<tr><td>${escapeHtml(r.timestamp)}</td><td>${escapeHtml(r.kind)}</td><td>${escapeHtml(r.label)}</td><td>${escapeHtml(r.path)}</td></tr>`).join('')
        : '<tr><td colspan="4">No reports attached</td></tr>'}
    </tbody>
  </table>

  <div class="footer-note">Generated by IT Toolkit Asset Engine &mdash; ${escapeHtml(new Date().toISOString())} (raw BIOS UUID excluded for privacy)</div>
</body>
</html>`;
}

class AssetEngine {
  constructor(engine) {
    this.engine = engine || {};
  }

  _getWritableRoot() {
    return this.engine.writableRoot || process.cwd();
  }

  _getToolkitRoot() {
    return this.engine.toolkitRoot || process.cwd();
  }

  _getStorePath() {
    return path.join(this._getWritableRoot(), 'config', 'state', 'assets.json');
  }

  _getReportsDir() {
    return path.join(this._getWritableRoot(), 'reports');
  }

  _loadStore() {
    const filePath = this._getStorePath();
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.assets && typeof parsed.assets === 'object' && !Array.isArray(parsed.assets)) {
          return {
            schemaVersion: 1,
            assets: parsed.assets,
          };
        }
      }
    } catch (_) {}
    return { schemaVersion: 1, assets: {} };
  }

  _saveStore(store) {
    const filePath = this._getStorePath();
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const safeStore = {
      schemaVersion: 1,
      assets: stripRawIdentifiers(redactObject(store.assets || {})),
    };
    const json = JSON.stringify(safeStore, null, 2);
    const tmpPath = `${filePath}.tmp`;
    try {
      fs.writeFileSync(tmpPath, json, 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch (_) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      fs.writeFileSync(filePath, json, 'utf8');
    }
  }

  _buildHealthSnapshot(healthV2) {
    return {
      evaluatedAt: healthV2.evaluatedAt,
      score: healthV2.score,
      rawWeightedScore: healthV2.rawWeightedScore,
      grade: healthV2.grade,
      completenessPct: healthV2.completenessPct,
      incomplete: healthV2.incomplete,
      criticalCount: Array.isArray(healthV2.criticalFindings) ? healthV2.criticalFindings.length : 0,
      deductionCount: Array.isArray(healthV2.deductions) ? healthV2.deductions.length : 0,
      formulaVersion: healthV2.formulaVersion,
    };
  }

  _compactTests(tests) {
    if (!Array.isArray(tests)) return [];
    return tests
      .filter((t) => t && typeof t === 'object' && typeof t.id === 'string' && t.id.trim())
      .map((t) => ({
        id: safeString(t.id, '', 80),
        name: safeString(t.name || t.id, '', 120),
        category: safeString(t.category, '', 60),
        status: safeString(t.status, 'unknown', 40),
        summary: safeString(t.summary, '', 240),
      }));
  }

  _getInventoryStats() {
    const inv = this.engine.lastInventory;
    if (!Array.isArray(inv)) {
      return { appsChecked: false, brokenAppsCount: 0 };
    }
    const brokenAppsCount = inv.filter((a) => a && a.health === 'BROKEN').length;
    return { appsChecked: inv.length > 0, brokenAppsCount };
  }

  async _runCollectScript() {
    if (typeof this.engine.runAction === 'function') {
      try {
        const res = await this.engine.runAction('asset_collect', 'Apply', {});
        if (res && res.status === 'ok' && res.data && Object.keys(res.data).length > 0) {
          return res.data;
        }
        const isMissingAction = res && res.data && res.data.badArgs && String(res.summary || '').includes('Unknown action');
        if (!isMissingAction && res && res.data && res.data.computerName) {
          return res.data;
        }
      } catch (_) {}
    }

    if (typeof this.engine.runScript === 'function') {
      try {
        const res = await this.engine.runScript('asset_collect.ps1', [], 60000);
        if (res && res.data && typeof res.data === 'object' && Object.keys(res.data).length > 0) {
          return res.data;
        }
      } catch (_) {}
    }

    const fallbackId = (this.engine.lastIdentity && typeof this.engine.lastIdentity === 'object')
      ? this.engine.lastIdentity
      : {};
    return {
      computerName: fallbackId.pcName || process.env.COMPUTERNAME || os.hostname() || 'Unknown',
      manufacturer: fallbackId.manufacturer || 'Unknown',
      model: fallbackId.model || 'Unknown',
      serialNumber: fallbackId.serialNumber || 'Unknown',
      biosUuid: 'Unknown',
      osEdition: fallbackId.osEdition || 'Unknown',
      osCaption: fallbackId.osCaption || 'Unknown',
      osVersion: fallbackId.osVersion || 'Unknown',
      osBuild: fallbackId.osBuild || 'Unknown',
      osArchitecture: 'Unknown',
      domainOrWorkgroup: fallbackId.domainOrWorkgroup || 'Unknown',
      partOfDomain: Boolean(fallbackId.partOfDomain),
      cpu: { name: 'Unknown', cores: 'Unknown', logicalProcessors: 'Unknown' },
      ramGb: 'Unknown',
      storageSummary: [],
      gpus: [],
      networkAdapters: [],
      activationState: 'Unknown',
      installedAppsCount: 'Unknown',
      driverCount: 'Unknown',
      problemDriverCount: 'Unknown',
    };
  }

  async collectCurrentAsset(meta = {}) {
    const safeMeta = (meta && typeof meta === 'object') ? meta : {};
    const raw = await this._runCollectScript();
    const computerName = safeString(raw.computerName || process.env.COMPUTERNAME || os.hostname(), 'Unknown', 120);
    const machineId = computeMachineId({
      biosUuid: raw.biosUuid,
      serialNumber: raw.serialNumber,
      computerName,
    });

    const store = this._loadStore();
    const existing = Object.prototype.hasOwnProperty.call(store.assets, machineId)
      ? store.assets[machineId]
      : null;

    const settings = (this.engine.settings && typeof this.engine.settings === 'object') ? this.engine.settings : {};
    const prevAssign = (existing && existing.assignment && typeof existing.assignment === 'object')
      ? existing.assignment
      : {};
    const assignment = {
      room: safeMeta.room !== undefined
        ? safeString(safeMeta.room, '', 80)
        : (prevAssign.room !== undefined ? prevAssign.room : safeString(settings.roomNumber, '', 80)),
      lab: safeMeta.lab !== undefined
        ? safeString(safeMeta.lab, '', 80)
        : (prevAssign.lab !== undefined ? prevAssign.lab : safeString(settings.labName, '', 80)),
      group: safeMeta.group !== undefined
        ? safeString(safeMeta.group, '', 80)
        : (prevAssign.group || ''),
      notes: safeMeta.notes !== undefined
        ? safeString(safeMeta.notes, '', 1000)
        : (prevAssign.notes || ''),
    };

    const lastScan = typeof this.engine.loadLastScan === 'function' ? this.engine.loadLastScan() : null;
    const lastCleanup = typeof this.engine.loadLastCleanup === 'function' ? this.engine.loadLastCleanup() : null;
    const scanTests = (lastScan && Array.isArray(lastScan.tests)) ? lastScan.tests : [];
    const cleanupTasks = (lastCleanup && Array.isArray(lastCleanup.tasks)) ? lastCleanup.tasks : [];
    const invStats = this._getInventoryStats();

    const prevHistory = (existing && Array.isArray(existing.healthHistory)) ? existing.healthHistory : [];
    const prevSnapshot = prevHistory.length > 0 ? prevHistory[prevHistory.length - 1] : null;
    const previousScore = (prevSnapshot && typeof prevSnapshot.score === 'number' && Number.isFinite(prevSnapshot.score))
      ? prevSnapshot.score
      : (existing && existing.healthV2 && typeof existing.healthV2.score === 'number' ? existing.healthV2.score : null);
    const previousTests = (existing && Array.isArray(existing.lastScanTests)) ? existing.lastScanTests : [];

    const config = loadHealthScoreV2Config(this._getToolkitRoot());
    const healthV2 = computeHealthScoreV2({
      tests: scanTests,
      brokenAppsCount: invStats.brokenAppsCount,
      appsChecked: invStats.appsChecked,
      cleanupTasks,
      previousScore,
      previousTests,
      config,
    });

    const now = new Date().toISOString();
    const healthHistory = prevHistory.slice();
    healthHistory.push(this._buildHealthSnapshot(healthV2));
    const cappedHistory = healthHistory.slice(-MAX_HEALTH_HISTORY);

    const record = {
      machineId,
      computerName,
      manufacturer: safeString(raw.manufacturer, 'Unknown', 120),
      model: safeString(raw.model, 'Unknown', 120),
      serialNumber: maskSerial(raw.serialNumber),
      cpu: (raw.cpu && typeof raw.cpu === 'object')
        ? {
            name: safeString(raw.cpu.name, 'Unknown', 200),
            cores: raw.cpu.cores !== undefined && raw.cpu.cores !== null ? raw.cpu.cores : 'Unknown',
            logicalProcessors: raw.cpu.logicalProcessors !== undefined && raw.cpu.logicalProcessors !== null
              ? raw.cpu.logicalProcessors
              : 'Unknown',
          }
        : { name: 'Unknown', cores: 'Unknown', logicalProcessors: 'Unknown' },
      ramGb: (typeof raw.ramGb === 'number' && Number.isFinite(raw.ramGb)) ? raw.ramGb : 'Unknown',
      storageSummary: Array.isArray(raw.storageSummary) ? raw.storageSummary : [],
      gpus: Array.isArray(raw.gpus) ? raw.gpus : [],
      networkAdapters: Array.isArray(raw.networkAdapters) ? raw.networkAdapters : [],
      osEdition: safeString(raw.osEdition, 'Unknown', 120),
      osCaption: safeString(raw.osCaption, 'Unknown', 160),
      osVersion: safeString(raw.osVersion, 'Unknown', 64),
      osBuild: safeString(raw.osBuild, 'Unknown', 64),
      osArchitecture: safeString(raw.osArchitecture, 'Unknown', 64),
      activationState: ['Licensed', 'Unlicensed', 'Grace', 'Unknown'].includes(raw.activationState)
        ? raw.activationState
        : 'Unknown',
      installedAppsCount: (typeof raw.installedAppsCount === 'number' && Number.isFinite(raw.installedAppsCount))
        ? raw.installedAppsCount
        : (invStats.appsChecked ? this.engine.lastInventory.length : 'Unknown'),
      driverCount: (typeof raw.driverCount === 'number' && Number.isFinite(raw.driverCount))
        ? raw.driverCount
        : 'Unknown',
      problemDriverCount: (typeof raw.problemDriverCount === 'number' && Number.isFinite(raw.problemDriverCount))
        ? raw.problemDriverCount
        : 'Unknown',
      domainOrWorkgroup: safeString(raw.domainOrWorkgroup, 'Unknown', 120),
      partOfDomain: Boolean(raw.partOfDomain),
      assignment,
      healthV2,
      healthHistory: cappedHistory,
      lastScanTests: this._compactTests(scanTests),
      maintenanceHistory: (existing && Array.isArray(existing.maintenanceHistory)) ? existing.maintenanceHistory : [],
      attachedReports: (existing && Array.isArray(existing.attachedReports)) ? existing.attachedReports : [],
      firstSeenAt: (existing && existing.firstSeenAt) ? existing.firstSeenAt : now,
      lastSeenAt: now,
      lastMaintenanceAt: (existing && existing.lastMaintenanceAt) ? existing.lastMaintenanceAt : null,
      updatedAt: now,
    };

    const sanitized = stripRawIdentifiers(redactObject(record));
    store.assets[machineId] = sanitized;
    this._saveStore(store);
    return cloneJson(sanitized);
  }

  listAssets() {
    const store = this._loadStore();
    return Object.values(store.assets)
      .map((a) => cloneJson(stripRawIdentifiers(a)))
      .sort((a, b) => {
        const ta = Date.parse(a.lastSeenAt || '') || 0;
        const tb = Date.parse(b.lastSeenAt || '') || 0;
        if (tb !== ta) return tb - ta;
        return String(a.machineId || '').localeCompare(String(b.machineId || ''));
      });
  }

  getAsset(machineId) {
    if (typeof machineId !== 'string' || !machineId.trim()) return null;
    const store = this._loadStore();
    if (!Object.prototype.hasOwnProperty.call(store.assets, machineId)) return null;
    return cloneJson(stripRawIdentifiers(store.assets[machineId]));
  }

  updateAssignment(machineId, { room, lab, group, notes } = {}) {
    if (typeof machineId !== 'string' || !machineId.trim()) {
      throw new Error('Invalid machineId');
    }
    const store = this._loadStore();
    if (!Object.prototype.hasOwnProperty.call(store.assets, machineId)) {
      throw new Error(`Asset not found: ${machineId}`);
    }
    const asset = store.assets[machineId];
    const current = (asset.assignment && typeof asset.assignment === 'object') ? asset.assignment : {};
    asset.assignment = {
      room: room !== undefined ? safeString(room, '', 80) : (current.room || ''),
      lab: lab !== undefined ? safeString(lab, '', 80) : (current.lab || ''),
      group: group !== undefined ? safeString(group, '', 80) : (current.group || ''),
      notes: notes !== undefined ? safeString(notes, '', 1000) : (current.notes || ''),
    };
    asset.updatedAt = new Date().toISOString();
    this._saveStore(store);
    return cloneJson(stripRawIdentifiers(asset));
  }

  addMaintenanceRecord(machineId, record = {}) {
    if (typeof machineId !== 'string' || !machineId.trim()) {
      throw new Error('Invalid machineId');
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error('Maintenance record must be an object');
    }
    const store = this._loadStore();
    if (!Object.prototype.hasOwnProperty.call(store.assets, machineId)) {
      throw new Error(`Asset not found: ${machineId}`);
    }
    const asset = store.assets[machineId];
    if (!Array.isArray(asset.maintenanceHistory)) {
      asset.maintenanceHistory = [];
    }

    const rawId = safeString(record.id, '', 64).replace(/[^A-Za-z0-9_-]/g, '');
    const entry = {
      id: rawId || `mnt_${crypto.randomBytes(6).toString('hex')}`,
      timestamp: normalizeTimestamp(record.timestamp),
      technician: safeString(record.technician, '', 120),
      ticketRef: safeString(record.ticketRef, '', 120),
      symptom: safeString(record.symptom, '', 500),
      workflowId: safeString(record.workflowId, '', 120),
      findings: safeString(record.findings, '', 2000),
      actionsPerformed: safeStringArray(record.actionsPerformed, 50, 300),
      hardwareChanges: safeString(record.hardwareChanges, '', 1000),
      beforeAfter: safeString(record.beforeAfter, '', 1000),
      notes: safeString(record.notes, '', 2000),
      attachedReports: Array.isArray(record.attachedReports)
        ? record.attachedReports
            .filter((r) => r && typeof r === 'object' && safeString(r.path, '', 500))
            .map((r) => ({
              kind: safeString(r.kind, 'report', 40),
              path: safeString(r.path, '', 500),
              label: safeString(r.label, path.basename(String(r.path || '')), 160),
              timestamp: normalizeTimestamp(r.timestamp),
            }))
        : [],
      operationRefs: safeStringArray(record.operationRefs, 50, 120),
    };

    asset.maintenanceHistory.push(redactObject(entry));
    asset.lastMaintenanceAt = computeLatestMaintenanceTs(asset.maintenanceHistory);
    asset.updatedAt = new Date().toISOString();
    this._saveStore(store);
    return cloneJson(entry);
  }

  linkReportToAsset(machineId, reportRef = {}) {
    if (typeof machineId !== 'string' || !machineId.trim()) {
      throw new Error('Invalid machineId');
    }
    if (!reportRef || typeof reportRef !== 'object' || Array.isArray(reportRef)) {
      throw new Error('Report reference must be an object');
    }
    const cleanPath = safeString(reportRef.path, '', 500);
    if (!cleanPath) {
      throw new Error('Report reference requires a non-empty path');
    }

    const store = this._loadStore();
    if (!Object.prototype.hasOwnProperty.call(store.assets, machineId)) {
      throw new Error(`Asset not found: ${machineId}`);
    }
    const asset = store.assets[machineId];
    if (!Array.isArray(asset.attachedReports)) {
      asset.attachedReports = [];
    }

    const normalized = {
      kind: safeString(reportRef.kind, 'report', 40),
      path: cleanPath,
      label: safeString(reportRef.label, path.basename(cleanPath), 160),
      timestamp: normalizeTimestamp(reportRef.timestamp),
    };

    const existingIdx = asset.attachedReports.findIndex((r) => r && r.path === cleanPath);
    if (existingIdx >= 0) {
      asset.attachedReports[existingIdx] = normalized;
    } else {
      asset.attachedReports.push(normalized);
    }

    asset.updatedAt = new Date().toISOString();
    this._saveStore(store);
    return cloneJson(normalized);
  }

  evaluateHealthV2(machineId, opts = {}) {
    if (typeof machineId !== 'string' || !machineId.trim()) {
      throw new Error('Invalid machineId');
    }
    const store = this._loadStore();
    if (!Object.prototype.hasOwnProperty.call(store.assets, machineId)) {
      throw new Error(`Asset not found: ${machineId}`);
    }
    const asset = store.assets[machineId];
    const safeOpts = (opts && typeof opts === 'object') ? opts : {};

    const lastScan = typeof this.engine.loadLastScan === 'function' ? this.engine.loadLastScan() : null;
    const lastCleanup = typeof this.engine.loadLastCleanup === 'function' ? this.engine.loadLastCleanup() : null;
    const tests = Array.isArray(safeOpts.tests)
      ? safeOpts.tests
      : (lastScan && Array.isArray(lastScan.tests) ? lastScan.tests : []);
    const cleanupTasks = Array.isArray(safeOpts.cleanupTasks)
      ? safeOpts.cleanupTasks
      : (lastCleanup && Array.isArray(lastCleanup.tasks) ? lastCleanup.tasks : []);

    const invStats = this._getInventoryStats();
    const brokenAppsCount = (typeof safeOpts.brokenAppsCount === 'number' && Number.isFinite(safeOpts.brokenAppsCount))
      ? safeOpts.brokenAppsCount
      : invStats.brokenAppsCount;
    const appsChecked = typeof safeOpts.appsChecked === 'boolean'
      ? safeOpts.appsChecked
      : invStats.appsChecked;

    const prevHistory = Array.isArray(asset.healthHistory) ? asset.healthHistory : [];
    const prevSnapshot = prevHistory.length > 0 ? prevHistory[prevHistory.length - 1] : null;
    const previousScore = (typeof safeOpts.previousScore === 'number' && Number.isFinite(safeOpts.previousScore))
      ? safeOpts.previousScore
      : (prevSnapshot && typeof prevSnapshot.score === 'number' && Number.isFinite(prevSnapshot.score)
          ? prevSnapshot.score
          : (asset.healthV2 && typeof asset.healthV2.score === 'number' ? asset.healthV2.score : null));
    const previousTests = Array.isArray(safeOpts.previousTests)
      ? safeOpts.previousTests
      : (Array.isArray(asset.lastScanTests) ? asset.lastScanTests : []);

    const config = safeOpts.config || loadHealthScoreV2Config(this._getToolkitRoot());
    const healthV2 = computeHealthScoreV2({
      tests,
      brokenAppsCount,
      appsChecked,
      cleanupTasks,
      previousScore,
      previousTests,
      config,
    });

    asset.healthV2 = redactObject(healthV2);
    asset.lastScanTests = this._compactTests(tests);
    prevHistory.push(this._buildHealthSnapshot(healthV2));
    asset.healthHistory = prevHistory.slice(-MAX_HEALTH_HISTORY);
    asset.updatedAt = new Date().toISOString();
    this._saveStore(store);

    return cloneJson(healthV2);
  }

  exportAssetReport(machineId) {
    const asset = this.getAsset(machineId);
    if (!asset) {
      throw new Error(`Asset not found: ${machineId}`);
    }

    const reportsDir = this._getReportsDir();
    fs.mkdirSync(reportsDir, { recursive: true });

    const safePc = String(asset.computerName || asset.machineId)
      .replace(/[^A-Za-z0-9_-]/g, '_')
      .slice(0, 48) || 'PC';
    const stamp = formatStamp(new Date());
    const base = path.join(reportsDir, `asset_${safePc}_${stamp}`);
    const jsonPath = `${base}.json`;
    const htmlPath = `${base}.html`;

    const safeAsset = stripRawIdentifiers(redactObject(asset));
    const payload = {
      schemaVersion: 1,
      reportType: 'asset_inventory',
      exportedAt: new Date().toISOString(),
      asset: safeAsset,
    };

    fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.writeFileSync(htmlPath, buildAssetReportHtml(safeAsset), 'utf8');

    return { base, jsonPath, htmlPath, machineId: asset.machineId };
  }

  purgeRetention(retentionDays) {
    if (typeof retentionDays !== 'number' || !Number.isInteger(retentionDays) || retentionDays < 1) {
      throw new Error('retentionDays must be a positive integer >= 1');
    }

    const cutoffMs = Date.now() - (retentionDays * 86400 * 1000);
    const store = this._loadStore();
    let purgedCount = 0;

    for (const key of Object.keys(store.assets)) {
      const asset = store.assets[key];
      if (!asset || typeof asset !== 'object') continue;

      if (Array.isArray(asset.maintenanceHistory)) {
        const before = asset.maintenanceHistory.length;
        asset.maintenanceHistory = asset.maintenanceHistory.filter((entry) => {
          const ts = entry && entry.timestamp ? Date.parse(entry.timestamp) : NaN;
          if (Number.isFinite(ts) && ts < cutoffMs) return false;
          return true;
        });
        const removed = before - asset.maintenanceHistory.length;
        if (removed > 0) {
          purgedCount += removed;
          asset.lastMaintenanceAt = computeLatestMaintenanceTs(asset.maintenanceHistory);
        }
      }

      if (Array.isArray(asset.healthHistory)) {
        const before = asset.healthHistory.length;
        asset.healthHistory = asset.healthHistory.filter((snap) => {
          const ts = snap && snap.evaluatedAt ? Date.parse(snap.evaluatedAt) : NaN;
          if (Number.isFinite(ts) && ts < cutoffMs) return false;
          return true;
        });
        purgedCount += (before - asset.healthHistory.length);
      }
    }

    this._saveStore(store);
    return { ok: true, purgedCount, retentionDays };
  }
}

module.exports = {
  AssetEngine,
  computeMachineId,
};
