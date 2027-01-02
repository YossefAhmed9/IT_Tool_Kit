'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { redactObject, redactSensitiveText } = require('./security-utils');

const ALLOWED_REMOTE_DIAG_ACTIONS = new Set([
  'diag_hardware',
  'diag_storage',
  'diag_memory',
  'diag_drivers',
  'diag_windows',
  'diag_events',
  'diag_startup',
  'diag_security',
  'diag_network',
  'diag_peripherals',
  'diag_domain',
  'net_adapters_ip',
  'net_reach',
  'asset_collect',
]);

const BLOCKED_BULK_RISK_LEVELS = new Set(['destructive']);
const VALID_FLEET_ROLES = ['viewer', 'operator', 'admin'];
const VALID_DEPLOY_MODES = new Set(['Check', 'Apply', 'Persist', 'Remove', 'Undo']);
const VALID_POLICY_RISKS = new Set(['safe', 'caution', 'destructive']);
const RISK_RANK = { safe: 0, caution: 1, destructive: 2 };

const SECRET_CONFIG_KEY_RE = /^(?:token|tokenorpassword|password|passwd|pwd|passphrase|apikey|api_key|accesstoken|access_token|authtoken|auth_token|bearertoken|bearer_token|clientsecret|client_secret|secret|auth|authorization|credential|credentials|bearer|xmeshauth|x-meshauth|privatekey|private_key|recoverykey|recovery_key|keycontent|key_content)$/i;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_SCHEDULE_RE = /^[A-Za-z0-9\s*/,\-:]{1,64}$/;
const SAFE_TIME_HHMM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

const MAX_USED_NONCES = 2000;
const MAX_JOBS_STORED = 500;
const MAX_HEALTH_HISTORY = 50;
const MAX_PREVIOUS_NAMES = 10;
const DEFAULT_HTTP_TIMEOUT_MS = 15000;

const DEFAULT_FLEET_CONFIG = Object.freeze({
  schemaVersion: 1,
  enabled: false,
  serverUrl: '',
  allowedGroups: [],
  role: 'viewer',
  maxConcurrency: 3,
  jobTtlSec: 900,
  staleAfterHours: 72,
  maintenanceWindows: [],
  automationPolicies: [],
});

const DEFAULT_FLEET_STATE = Object.freeze({
  schemaVersion: 1,
  devices: [],
  jobs: [],
  usedNonces: [],
});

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

function cloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function isPlainObject(val) {
  if (val === null || typeof val !== 'object') return false;
  if (Object.prototype.toString.call(val) !== '[object Object]') return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripSecretKeysDeep(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSensitiveText(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripSecretKeysDeep(item, depth + 1));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (SECRET_CONFIG_KEY_RE.test(key)) continue;
    out[key] = stripSecretKeysDeep(value[key], depth + 1);
  }
  return out;
}

function validateMeshServerUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    throw new Error('MeshCentral serverUrl must be a string');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('MeshCentral serverUrl is required');
  }
  if (/[\0\r\n\t]/.test(trimmed)) {
    throw new Error('MeshCentral serverUrl contains invalid control characters');
  }

  // Reject any embedded "@" in authority before path/query/hash even when username/password parse empty.
  const schemeSep = trimmed.indexOf('://');
  if (schemeSep === -1) {
    throw new Error('MeshCentral serverUrl must include http:// or https:// scheme');
  }
  const afterScheme = trimmed.slice(schemeSep + 3);
  const pathStart = afterScheme.search(/[/?#]/);
  const authority = pathStart === -1 ? afterScheme : afterScheme.slice(0, pathStart);
  if (authority.includes('@')) {
    throw new Error('Embedded credentials in MeshCentral serverUrl are not allowed');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    throw new Error('Invalid MeshCentral serverUrl');
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Embedded credentials in MeshCentral serverUrl are not allowed');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('MeshCentral serverUrl must use https:// (or http:// only for localhost / 127.0.0.1)');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) {
    throw new Error('MeshCentral serverUrl is missing hostname');
  }
  if (parsed.protocol === 'http:' && host !== 'localhost' && host !== '127.0.0.1') {
    throw new Error('Plain HTTP is permitted only for localhost or 127.0.0.1; use HTTPS for remote servers');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('MeshCentral serverUrl must not contain query strings or URL fragments');
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${normalizedPath}`;
}

function canonicalizeValue(val) {
  if (val === undefined) return null;
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  const sorted = {};
  for (const key of Object.keys(val).sort()) {
    sorted[key] = canonicalizeValue(val[key]);
  }
  return sorted;
}

function computeJobSignature(job) {
  if (!job || typeof job !== 'object') {
    throw new Error('Job object is required to compute signature');
  }
  const canonicalPayload = canonicalizeValue({
    jobId: String(job.jobId || ''),
    type: String(job.type || ''),
    actionId: String(job.actionId || ''),
    mode: String(job.mode || ''),
    params: isPlainObject(job.params) ? job.params : {},
    targetNodeIds: Array.isArray(job.targetNodeIds) ? job.targetNodeIds.map((id) => String(id)) : [],
    createdAt: String(job.createdAt || ''),
    expiresAt: String(job.expiresAt || ''),
    nonce: String(job.nonce || ''),
  });
  return crypto.createHash('sha256').update(JSON.stringify(canonicalPayload), 'utf8').digest('hex');
}

function sanitizeString(val, maxLen = 200) {
  if (val === null || val === undefined) return '';
  const cleaned = redactSensitiveText(String(val).replace(/\0/g, '').trim());
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned;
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

function computeMachineIdHint({ biosUuid, serialNumber, computerName } = {}) {
  const parts = [];
  const u = cleanSeedPart(biosUuid);
  const s = cleanSeedPart(serialNumber);
  const c = cleanSeedPart(computerName);
  if (u) parts.push(`uuid:${u}`);
  if (s) parts.push(`sn:${s}`);
  if (parts.length === 0) {
    if (!c) return '';
    parts.push(`pc:${c}`);
  }
  const digest = crypto.createHash('sha256').update(parts.join('|'), 'utf8').digest('hex').slice(0, 16);
  return `pc_${digest}`;
}

function maskSerial(serial) {
  const clean = cleanSeedPart(serial);
  if (!clean) return '';
  const raw = String(serial).trim();
  if (raw.length <= 4) return '****';
  return `****${raw.slice(-4)}`;
}

function hashSerialFingerprint(serial) {
  const clean = cleanSeedPart(serial);
  if (!clean) return '';
  return crypto.createHash('sha256').update(`sn:${clean}`, 'utf8').digest('hex').slice(0, 16);
}

function formatStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function scoreToGrade(score) {
  if (!Number.isFinite(score)) return 'UNKNOWN';
  if (score >= 85) return 'GOOD';
  if (score >= 60) return 'FAIR';
  return 'POOR';
}

function extractHealthScoreFromResult(res) {
  if (!res || typeof res !== 'object') return null;
  const data = isPlainObject(res.data) ? res.data : {};
  if (typeof data.healthScore === 'number' && Number.isFinite(data.healthScore)) {
    return Math.max(0, Math.min(100, Math.round(data.healthScore)));
  }
  if (data.healthV2 && typeof data.healthV2.score === 'number' && Number.isFinite(data.healthV2.score)) {
    return Math.max(0, Math.min(100, Math.round(data.healthV2.score)));
  }
  if (Array.isArray(data.tests) && data.tests.length > 0) {
    let score = 100;
    for (const t of data.tests) {
      if (t && t.status === 'warn') score -= 5;
      else if (t && t.status === 'fail') score -= 15;
    }
    return Math.max(0, Math.round(score));
  }
  return null;
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_) {}
    throw err;
  }
}

async function runWithConcurrency(items, maxConcurrency, worker) {
  const limit = Math.max(1, Math.min(20, Number(maxConcurrency) || 1));
  let nextIdx = 0;
  const workers = [];
  const count = Math.min(limit, items.length);
  for (let i = 0; i < count; i++) {
    workers.push((async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx++;
        await worker(items[idx], idx);
      }
    })());
  }
  await Promise.all(workers);
}

function buildLabComparisonHtml({ groupName, generatedAt, summary, devices }) {
  const rowsHtml = devices.map((d) => {
    const scoreText = Number.isFinite(d.lastHealthScore) ? `${d.lastHealthScore} (${d.grade})` : 'N/A';
    const scoreColor = d.grade === 'GOOD' ? '#0B7A43' : d.grade === 'FAIR' ? '#8A6100' : d.grade === 'POOR' ? '#B3261E' : '#5C574D';
    const dupText = Array.isArray(d.duplicateFlags) && d.duplicateFlags.length > 0 ? d.duplicateFlags.join(', ') : '-';
    return `<tr>
      <td>${escapeHtml(d.name)}</td>
      <td class="mono">${escapeHtml(d.nodeId)}</td>
      <td>${escapeHtml(d.online ? 'ONLINE' : (d.stale ? 'STALE' : 'OFFLINE'))}</td>
      <td style="color:${scoreColor};font-weight:700;">${escapeHtml(scoreText)}</td>
      <td>${escapeHtml(d.osVersion || 'Unknown')}</td>
      <td class="mono">${escapeHtml(d.machineId || '-')}</td>
      <td>${escapeHtml(dupText)}</td>
      <td>${escapeHtml(d.lastDiagAt || '-')}</td>
    </tr>`;
  }).join('\n');

  const avgText = Number.isFinite(summary.averageHealthScore) ? String(summary.averageHealthScore) : 'N/A';
  const minText = Number.isFinite(summary.minHealthScore) ? String(summary.minHealthScore) : 'N/A';
  const maxText = Number.isFinite(summary.maxHealthScore) ? String(summary.maxHealthScore) : 'N/A';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Fleet Lab Comparison - ${escapeHtml(groupName)}</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; }
    * { box-sizing: border-box; border-radius: 0; }
    body { font-family: Consolas, "Segoe UI", monospace; background: #F2EBDD; color: #1B1B1B; margin: 0; padding: 16px; font-size: 12px; }
    h1 { font-size: 18px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 6px; margin: 0 0 12px 0; }
    h2 { font-size: 13px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 4px; margin: 16px 0 8px 0; }
    .grid { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
    .stat { background: #FBF6EA; border: 2px solid #1B1B1B; padding: 8px 12px; min-width: 120px; }
    .stat .label { font-size: 10px; text-transform: uppercase; color: #5C574D; }
    .stat .val { font-size: 18px; font-weight: 700; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; background: #FBF6EA; border: 2px solid #1B1B1B; }
    th, td { border: 1px solid #1B1B1B; padding: 6px 8px; text-align: left; vertical-align: top; }
    th { background: #E3D9C3; text-transform: uppercase; font-size: 11px; }
    .mono { font-family: Consolas, monospace; font-size: 11px; }
    .meta { font-size: 11px; color: #5C574D; margin-bottom: 10px; }
  </style>
</head>
<body>
  <h1>Fleet Lab Comparison // ${escapeHtml(groupName)}</h1>
  <div class="meta">Generated: ${escapeHtml(generatedAt)} | Read-only fleet comparison snapshot (zero secrets)</div>
  <div class="grid">
    <div class="stat"><div class="label">Total Devices</div><div class="val">${escapeHtml(summary.totalDevices)}</div></div>
    <div class="stat"><div class="label">Online</div><div class="val">${escapeHtml(summary.onlineCount)}</div></div>
    <div class="stat"><div class="label">Offline</div><div class="val">${escapeHtml(summary.offlineCount)}</div></div>
    <div class="stat"><div class="label">Stale</div><div class="val">${escapeHtml(summary.staleCount)}</div></div>
    <div class="stat"><div class="label">Avg Score</div><div class="val">${escapeHtml(avgText)}</div></div>
    <div class="stat"><div class="label">Min / Max</div><div class="val">${escapeHtml(`${minText} / ${maxText}`)}</div></div>
  </div>
  <h2>Endpoints</h2>
  <table>
    <thead>
      <tr>
        <th>Name</th>
        <th>Node ID</th>
        <th>State</th>
        <th>Health Score</th>
        <th>OS</th>
        <th>Asset ID</th>
        <th>Duplicate Flags</th>
        <th>Last Diag</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml || '<tr><td colspan="8">No active devices in this group.</td></tr>'}
    </tbody>
  </table>
</body>
</html>`;
}

class MeshCentralTransport {
  constructor({ timeoutMs = DEFAULT_HTTP_TIMEOUT_MS } = {}) {
    this.timeoutMs = timeoutMs;
  }

  _buildAuthHeaders(credentials) {
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (!credentials || !credentials.tokenOrPassword) {
      return headers;
    }
    const username = String(credentials.username || '').trim();
    const secret = String(credentials.tokenOrPassword);
    if (!username || username.toLowerCase() === 'bearer') {
      headers.Authorization = `Bearer ${secret}`;
    } else {
      const userB64 = Buffer.from(username, 'utf8').toString('base64');
      const passB64 = Buffer.from(secret, 'utf8').toString('base64');
      headers['x-meshauth'] = `${userB64},${passB64}`;
    }
    return headers;
  }

  async _requestJson({ serverUrl, credentials, apiPath, method = 'GET', body = null, timeoutMs = null }) {
    if (typeof fetch !== 'function') {
      throw new Error('Global fetch API is unavailable in this runtime');
    }
    const baseUrl = validateMeshServerUrl(serverUrl);
    if (!apiPath || typeof apiPath !== 'string' || !apiPath.startsWith('/api/')) {
      throw new Error('Only documented /api/ MeshCentral JSON endpoints are permitted');
    }

    const controller = new AbortController();
    const effectiveTimeout = Math.max(1000, Number(timeoutMs) || this.timeoutMs);
    const timer = setTimeout(() => controller.abort(), effectiveTimeout);

    try {
      const opts = {
        method,
        headers: this._buildAuthHeaders(credentials),
        signal: controller.signal,
      };
      if (body !== null && method !== 'GET' && method !== 'HEAD') {
        opts.body = JSON.stringify(body);
      }

      const resp = await fetch(`${baseUrl}${apiPath}`, opts);
      const contentType = String(resp.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        throw new Error(`MeshCentral returned non-JSON response (HTTP ${resp.status}); HTML UI scraping is disabled`);
      }

      const json = await resp.json();
      if (!resp.ok) {
        const msg = (json && (json.error || json.message)) ? redactSensitiveText(String(json.error || json.message)) : `HTTP ${resp.status}`;
        throw new Error(`MeshCentral API error: ${msg}`);
      }
      return json;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error(`MeshCentral API request timed out after ${effectiveTimeout}ms`);
      }
      throw new Error(redactSensitiveText(err && err.message ? err.message : String(err)));
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection({ serverUrl, credentials, timeoutMs }) {
    const start = Date.now();
    const info = await this._requestJson({
      serverUrl,
      credentials,
      apiPath: '/api/meshes',
      method: 'GET',
      timeoutMs,
    });
    const groups = Array.isArray(info) ? info : (Array.isArray(info && info.meshes) ? info.meshes : []);
    return {
      ok: true,
      serverVersion: sanitizeString((info && info.version) || 'unknown', 64),
      groupCount: groups.length,
      latencyMs: Date.now() - start,
    };
  }

  async fetchInventory({ serverUrl, credentials, timeoutMs }) {
    const [meshRes, nodeRes] = await Promise.all([
      this._requestJson({ serverUrl, credentials, apiPath: '/api/meshes', method: 'GET', timeoutMs }),
      this._requestJson({ serverUrl, credentials, apiPath: '/api/nodes', method: 'GET', timeoutMs }),
    ]);
    const groups = Array.isArray(meshRes) ? meshRes : (Array.isArray(meshRes && meshRes.meshes) ? meshRes.meshes : []);
    const devices = Array.isArray(nodeRes) ? nodeRes : (Array.isArray(nodeRes && nodeRes.nodes) ? nodeRes.nodes : []);
    return { groups, devices };
  }

  async runAction({ serverUrl, credentials, nodeId, actionId, mode, params, timeoutMs }) {
    return this._requestJson({
      serverUrl,
      credentials,
      apiPath: '/api/jobs',
      method: 'POST',
      body: {
        nodeId,
        actionId,
        mode,
        params: isPlainObject(params) ? params : {},
      },
      timeoutMs,
    });
  }
}

class FleetEngine {
  constructor(engine, { transport = null, credRunner = null } = {}) {
    this.engine = engine;
    this._transport = transport || new MeshCentralTransport();
    this._credRunner = typeof credRunner === 'function' ? credRunner : null;
  }

  _getWritableRoot() {
    if (this.engine && this.engine.writableRoot) {
      return this.engine.writableRoot;
    }
    return path.join(os.tmpdir(), 'ITToolkit');
  }

  _getConfigPath() {
    return path.join(this._getWritableRoot(), 'config', 'fleet_config.json');
  }

  _getStatePath() {
    return path.join(this._getWritableRoot(), 'config', 'state', 'fleet_state.json');
  }

  _getCredPath() {
    return path.join(this._getWritableRoot(), 'config', 'state', 'fleet_cred.dpapi');
  }

  _getReportsDir() {
    return path.join(this._getWritableRoot(), 'reports');
  }

  _currentUser() {
    return process.env.USERNAME || (os.userInfo ? os.userInfo().username : 'UNKNOWN');
  }

  _appendAudit(entry) {
    if (this.engine && typeof this.engine.appendAuditEntry === 'function') {
      try {
        this.engine.appendAuditEntry(entry);
      } catch (_) {}
    }
  }

  _loadActionsMap() {
    const map = new Map();
    if (!this.engine || typeof this.engine.loadActions !== 'function') {
      return map;
    }
    const manifest = this.engine.loadActions();
    const list = Array.isArray(manifest) ? manifest : (manifest && Array.isArray(manifest.actions) ? manifest.actions : []);
    for (const action of list) {
      if (action && typeof action.id === 'string' && action.id) {
        map.set(action.id, action);
      }
    }
    return map;
  }

  _loadRawConfig() {
    const cfgPath = this._getConfigPath();
    if (!fs.existsSync(cfgPath)) {
      return cloneJson(DEFAULT_FLEET_CONFIG);
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      const clean = stripSecretKeysDeep(isPlainObject(parsed) ? parsed : {});
      return {
        schemaVersion: 1,
        enabled: Boolean(clean.enabled),
        serverUrl: typeof clean.serverUrl === 'string' ? clean.serverUrl : '',
        allowedGroups: Array.isArray(clean.allowedGroups)
          ? clean.allowedGroups.map((g) => sanitizeString(g, 120)).filter(Boolean)
          : [],
        role: VALID_FLEET_ROLES.includes(clean.role) ? clean.role : 'viewer',
        maxConcurrency: Number.isInteger(clean.maxConcurrency) ? Math.max(1, Math.min(20, clean.maxConcurrency)) : 3,
        jobTtlSec: Number.isInteger(clean.jobTtlSec) ? Math.max(60, Math.min(86400, clean.jobTtlSec)) : 900,
        staleAfterHours: Number.isInteger(clean.staleAfterHours) ? Math.max(1, Math.min(8760, clean.staleAfterHours)) : 72,
        maintenanceWindows: Array.isArray(clean.maintenanceWindows) ? clean.maintenanceWindows : [],
        automationPolicies: Array.isArray(clean.automationPolicies) ? clean.automationPolicies : [],
      };
    } catch (_) {
      return cloneJson(DEFAULT_FLEET_CONFIG);
    }
  }

  _saveRawConfig(config) {
    const safe = stripSecretKeysDeep(config);
    writeJsonAtomic(this._getConfigPath(), safe);
  }

  _loadState() {
    const statePath = this._getStatePath();
    if (!fs.existsSync(statePath)) {
      return cloneJson(DEFAULT_FLEET_STATE);
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (!isPlainObject(parsed)) return cloneJson(DEFAULT_FLEET_STATE);
      return {
        schemaVersion: 1,
        devices: Array.isArray(parsed.devices) ? parsed.devices : [],
        jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
        usedNonces: Array.isArray(parsed.usedNonces) ? parsed.usedNonces.map(String) : [],
      };
    } catch (_) {
      return cloneJson(DEFAULT_FLEET_STATE);
    }
  }

  _saveState(state) {
    if (state.usedNonces.length > MAX_USED_NONCES) {
      state.usedNonces = state.usedNonces.slice(-MAX_USED_NONCES);
    }
    if (state.jobs.length > MAX_JOBS_STORED) {
      state.jobs = state.jobs.slice(-MAX_JOBS_STORED);
    }
    writeJsonAtomic(this._getStatePath(), state);
  }

  async _runCredStore(operation, { stdin = undefined } = {}) {
    const storePath = this._getCredPath();
    if (this._credRunner) {
      return this._credRunner({ operation, storePath, stdin });
    }
    if (!this.engine || typeof this.engine.runScript !== 'function') {
      throw new Error('Script runner is unavailable for DPAPI credential storage');
    }
    const args = ['-Operation', operation, '-StorePath', storePath];
    const options = { silent: true };
    if (operation === 'Save') {
      args.push('-ReadSecretFromStdin');
      options.stdin = stdin;
    }
    return this.engine.runScript('cred_store.ps1', args, 30000, null, options);
  }

  async _getCredentialsStatus() {
    try {
      const res = await this._runCredStore('Status');
      if (res && res.status === 'ok' && res.data) {
        return {
          exists: Boolean(res.data.exists),
          bytes: Number(res.data.bytes || 0),
          updatedAt: res.data.updatedAt || null,
        };
      }
    } catch (_) {}
    return { exists: false, bytes: 0, updatedAt: null };
  }

  async _loadCredentials() {
    const res = await this._runCredStore('Load');
    if (!res || res.status !== 'ok' || !res.data || !res.data.exists || !res.data.secret) {
      return null;
    }
    let parsed;
    try {
      parsed = JSON.parse(String(res.data.secret));
    } catch (_) {
      return { username: 'bearer', tokenOrPassword: String(res.data.secret) };
    }
    if (typeof parsed === 'string' && parsed.trim()) {
      return { username: 'bearer', tokenOrPassword: parsed };
    }
    if (isPlainObject(parsed)) {
      const tokenOrPassword = typeof parsed.tokenOrPassword === 'string'
        ? parsed.tokenOrPassword
        : (typeof parsed.secret === 'string' ? parsed.secret : '');
      const username = typeof parsed.username === 'string' ? parsed.username.trim() : '';
      if (!tokenOrPassword || !tokenOrPassword.trim()) return null;
      return { username, tokenOrPassword };
    }
    return null;
  }

  _normalizeMaintenanceWindows(raw) {
    if (!Array.isArray(raw)) {
      throw new Error('maintenanceWindows must be an array');
    }
    if (raw.length > 50) {
      throw new Error('maintenanceWindows cannot exceed 50 entries');
    }
    return raw.map((win, idx) => {
      if (!isPlainObject(win)) {
        throw new Error(`maintenanceWindows[${idx}] must be an object`);
      }
      const id = sanitizeString(win.id || `mw_${idx + 1}`, 64);
      if (!SAFE_ID_RE.test(id)) {
        throw new Error(`Invalid maintenance window id: "${id}"`);
      }
      const startTime = win.startTime ? String(win.startTime).trim() : '02:00';
      const endTime = win.endTime ? String(win.endTime).trim() : '04:00';
      if (!SAFE_TIME_HHMM_RE.test(startTime) || !SAFE_TIME_HHMM_RE.test(endTime)) {
        throw new Error(`Maintenance window "${id}" must use HH:MM 24-hour times`);
      }
      return {
        id,
        name: sanitizeString(win.name || id, 100),
        groupName: sanitizeString(win.groupName || '*', 120),
        dayOfWeek: sanitizeString(win.dayOfWeek || '*', 32),
        startTime,
        endTime,
        enabled: win.enabled === undefined ? true : Boolean(win.enabled),
      };
    });
  }

  _normalizeAutomationPolicy(policy) {
    if (!isPlainObject(policy)) {
      throw new Error('Automation policy must be a plain object');
    }
    const clean = stripSecretKeysDeep(policy);
    const id = typeof clean.id === 'string' ? clean.id.trim() : '';
    if (!SAFE_ID_RE.test(id)) {
      throw new Error('Automation policy id must match /^[A-Za-z0-9_-]{1,64}$/');
    }
    const name = sanitizeString(clean.name, 100);
    if (!name) {
      throw new Error('Automation policy name is required');
    }
    const actionId = typeof clean.actionId === 'string' ? clean.actionId.trim() : '';
    if (!actionId) {
      throw new Error('Automation policy actionId is required');
    }

    const actionsMap = this._loadActionsMap();
    const manifestAction = actionsMap.get(actionId) || null;
    if (!manifestAction && !ALLOWED_REMOTE_DIAG_ACTIONS.has(actionId)) {
      throw new Error(`Automation policy actionId "${actionId}" is not in toolkit actions catalog or diagnostic allowlist`);
    }

    const schedule = typeof clean.schedule === 'string' ? clean.schedule.trim() : '';
    if (!SAFE_SCHEDULE_RE.test(schedule)) {
      throw new Error('Automation policy schedule is required and must not contain shell characters');
    }

    const requestedRisk = typeof clean.risk === 'string' ? clean.risk.trim().toLowerCase() : '';
    if (requestedRisk && !VALID_POLICY_RISKS.has(requestedRisk)) {
      throw new Error(`Invalid automation policy risk "${requestedRisk}"`);
    }
    const manifestRisk = (manifestAction && VALID_POLICY_RISKS.has(manifestAction.risk)) ? manifestAction.risk : 'safe';
    const effectiveRisk = (requestedRisk && RISK_RANK[requestedRisk] > RISK_RANK[manifestRisk])
      ? requestedRisk
      : manifestRisk;

    // Unconditionally enforce human approval for caution and destructive policies.
    const requiresHumanApproval = (effectiveRisk === 'caution' || effectiveRisk === 'destructive')
      ? true
      : Boolean(clean.requiresHumanApproval);

    const targetGroups = Array.isArray(clean.targetGroups)
      ? Array.from(new Set(clean.targetGroups.map((g) => sanitizeString(g, 120)).filter(Boolean)))
      : [];

    return {
      id,
      name,
      actionId,
      schedule,
      risk: effectiveRisk,
      requiresHumanApproval,
      targetGroups,
      enabled: clean.enabled === undefined ? true : Boolean(clean.enabled),
      updatedAt: new Date().toISOString(),
    };
  }

  _sanitizeJobParams(rawParams) {
    if (rawParams === undefined || rawParams === null) return {};
    if (!isPlainObject(rawParams)) {
      throw new Error('Deployment params must be a plain object');
    }
    const keys = Object.keys(rawParams);
    for (const k of keys) {
      if (SECRET_CONFIG_KEY_RE.test(k)) {
        throw new Error(`Secret parameter "${k}" is not permitted inside deployment job params`);
      }
    }
    return redactObject(cloneJson(rawParams));
  }

  _listLocalAssets() {
    if (!this.engine || !this.engine.assets) return [];
    if (typeof this.engine.assets.listAssets === 'function') {
      const list = this.engine.assets.listAssets();
      return Array.isArray(list) ? list : [];
    }
    if (Array.isArray(this.engine.assets)) {
      return this.engine.assets;
    }
    return [];
  }

  _matchAssetMachineId(device, localAssets, previousMachineId) {
    if (!Array.isArray(localAssets) || localAssets.length === 0) {
      return previousMachineId || null;
    }
    const byId = new Map();
    const byName = new Map();
    for (const asset of localAssets) {
      if (!asset || typeof asset !== 'object') continue;
      if (asset.machineId) byId.set(String(asset.machineId), asset);
      if (asset.computerName) {
        const key = String(asset.computerName).trim().toLowerCase();
        if (!byName.has(key)) byName.set(key, []);
        byName.get(key).push(asset);
      }
    }

    if (device.machineId && byId.has(String(device.machineId))) {
      return String(device.machineId);
    }
    if (device.machineIdHint && byId.has(device.machineIdHint)) {
      return device.machineIdHint;
    }
    if (previousMachineId && byId.has(previousMachineId)) {
      return previousMachineId;
    }
    const nameKey = String(device.name || '').trim().toLowerCase();
    if (nameKey && byName.has(nameKey) && byName.get(nameKey).length === 1) {
      return String(byName.get(nameKey)[0].machineId);
    }
    return null;
  }

  _isDeviceStale(device, staleAfterHours) {
    if (!device || device.tombstoned || device.online) return false;
    const ts = device.lastSeenAt ? Date.parse(device.lastSeenAt) : NaN;
    if (!Number.isFinite(ts)) return true;
    const ageHours = (Date.now() - ts) / 3600000;
    return ageHours >= staleAfterHours;
  }

  _assertGroupAllowed(groupName, allowedGroups) {
    if (!Array.isArray(allowedGroups) || allowedGroups.length === 0) return;
    const allowedSet = new Set(allowedGroups.map((g) => String(g).trim().toLowerCase()));
    const normalized = String(groupName || '').trim().toLowerCase();
    if (!normalized || !allowedSet.has(normalized)) {
      throw new Error(`Group "${groupName || 'Ungrouped'}" is not authorized in fleet allowedGroups`);
    }
  }

  // ── M8.1: Read-only Config, Credentials, Connection & Sync ────────────────

  async getConfig() {
    const config = this._loadRawConfig();
    const credStatus = await this._getCredentialsStatus();
    return {
      ...cloneJson(stripSecretKeysDeep(config)),
      credentialsStored: Boolean(credStatus.exists),
    };
  }

  async saveConfig(partial = {}) {
    if (!isPlainObject(partial)) {
      throw new Error('Fleet config update must be a plain object');
    }
    const current = this._loadRawConfig();
    const clean = stripSecretKeysDeep(partial);
    const next = cloneJson(current);

    if (clean.enabled !== undefined) {
      if (typeof clean.enabled !== 'boolean') {
        throw new Error('enabled must be a boolean');
      }
      next.enabled = clean.enabled;
    }

    if (clean.serverUrl !== undefined) {
      if (typeof clean.serverUrl !== 'string') {
        throw new Error('serverUrl must be a string');
      }
      const trimmed = clean.serverUrl.trim();
      next.serverUrl = trimmed ? validateMeshServerUrl(trimmed) : '';
    }

    if (clean.allowedGroups !== undefined) {
      if (!Array.isArray(clean.allowedGroups)) {
        throw new Error('allowedGroups must be an array');
      }
      if (clean.allowedGroups.length > 100) {
        throw new Error('allowedGroups cannot exceed 100 entries');
      }
      next.allowedGroups = Array.from(
        new Set(clean.allowedGroups.map((g) => sanitizeString(g, 120)).filter(Boolean))
      );
    }

    if (clean.role !== undefined) {
      const role = typeof clean.role === 'string' ? clean.role.trim().toLowerCase() : '';
      if (!VALID_FLEET_ROLES.includes(role)) {
        throw new Error(`Invalid fleet role "${clean.role}". Allowed: ${VALID_FLEET_ROLES.join(', ')}`);
      }
      next.role = role;
    }

    if (clean.maxConcurrency !== undefined) {
      if (!Number.isInteger(clean.maxConcurrency) || clean.maxConcurrency < 1 || clean.maxConcurrency > 20) {
        throw new Error('maxConcurrency must be an integer between 1 and 20');
      }
      next.maxConcurrency = clean.maxConcurrency;
    }

    if (clean.jobTtlSec !== undefined) {
      if (!Number.isInteger(clean.jobTtlSec) || clean.jobTtlSec < 60 || clean.jobTtlSec > 86400) {
        throw new Error('jobTtlSec must be an integer between 60 and 86400');
      }
      next.jobTtlSec = clean.jobTtlSec;
    }

    if (clean.staleAfterHours !== undefined) {
      if (!Number.isInteger(clean.staleAfterHours) || clean.staleAfterHours < 1 || clean.staleAfterHours > 8760) {
        throw new Error('staleAfterHours must be an integer between 1 and 8760');
      }
      next.staleAfterHours = clean.staleAfterHours;
    }

    if (clean.maintenanceWindows !== undefined) {
      next.maintenanceWindows = this._normalizeMaintenanceWindows(clean.maintenanceWindows);
    }

    if (clean.automationPolicies !== undefined) {
      if (!Array.isArray(clean.automationPolicies)) {
        throw new Error('automationPolicies must be an array');
      }
      next.automationPolicies = clean.automationPolicies.map((p) => this._normalizeAutomationPolicy(p));
    }

    if (next.enabled) {
      next.serverUrl = validateMeshServerUrl(next.serverUrl);
    }

    this._saveRawConfig(next);
    return this.getConfig();
  }

  async saveCredentials({ username, tokenOrPassword } = {}) {
    if (typeof username !== 'string' || !username.trim() || /[\0\r\n]/.test(username) || username.length > 256) {
      throw new Error('Valid username is required');
    }
    if (typeof tokenOrPassword !== 'string' || !tokenOrPassword.trim() || tokenOrPassword.includes('\0') || tokenOrPassword.length > 4096) {
      throw new Error('Valid tokenOrPassword is required');
    }
    let payload = JSON.stringify({
      username: username.trim(),
      tokenOrPassword,
    });
    try {
      const res = await this._runCredStore('Save', { stdin: payload });
      if (!res || res.status !== 'ok') {
        throw new Error('DPAPI credential store rejected save operation');
      }
      this._appendAudit({
        actionId: 'fleet_credentials_save',
        mode: 'Apply',
        status: 'ok',
        summary: 'Saved MeshCentral credentials to DPAPI CurrentUser store.',
        changed: [],
        bytesFreed: 0,
      });
      return {
        ok: true,
        exists: true,
        updatedAt: (res.data && res.data.updatedAt) || new Date().toISOString(),
      };
    } finally {
      payload = '';
    }
  }

  async clearCredentials() {
    const res = await this._runCredStore('Delete');
    if (!res || res.status !== 'ok') {
      throw new Error('Failed to clear MeshCentral DPAPI credentials');
    }
    this._appendAudit({
      actionId: 'fleet_credentials_clear',
      mode: 'Remove',
      status: 'ok',
      summary: 'Cleared MeshCentral DPAPI credentials.',
      changed: [],
      bytesFreed: 0,
    });
    return {
      ok: true,
      exists: false,
      deleted: true,
    };
  }

  async testConnection() {
    const config = this._loadRawConfig();
    if (!config.enabled) {
      return {
        ok: false,
        enabled: false,
        message: 'Fleet integration is disabled (standalone mode).',
      };
    }
    let serverUrl;
    try {
      serverUrl = validateMeshServerUrl(config.serverUrl);
    } catch (err) {
      return {
        ok: false,
        enabled: true,
        message: err.message,
      };
    }
    const credentials = await this._loadCredentials();
    if (!credentials) {
      return {
        ok: false,
        enabled: true,
        serverUrl,
        message: 'No MeshCentral credentials stored in Windows DPAPI store.',
      };
    }
    try {
      const result = await this._transport.testConnection({ serverUrl, credentials });
      return {
        ok: Boolean(result && result.ok !== false),
        enabled: true,
        serverUrl,
        serverVersion: sanitizeString((result && result.serverVersion) || 'unknown', 64),
        groupCount: Number((result && result.groupCount) || 0),
        latencyMs: Number((result && result.latencyMs) || 0),
      };
    } catch (err) {
      return {
        ok: false,
        enabled: true,
        serverUrl,
        message: redactSensitiveText(err && err.message ? err.message : String(err)),
      };
    }
  }

  async syncDevices() {
    const config = this._loadRawConfig();
    if (!config.enabled) {
      throw new Error('Fleet integration is disabled (standalone mode). Enable MeshCentral in fleet config before syncing.');
    }
    const serverUrl = validateMeshServerUrl(config.serverUrl);
    const credentials = await this._loadCredentials();
    if (!credentials) {
      throw new Error('MeshCentral credentials are not configured in DPAPI store.');
    }

    const inv = await this._transport.fetchInventory({
      serverUrl,
      credentials,
      allowedGroups: config.allowedGroups,
    });
    const rawGroups = Array.isArray(inv && inv.groups) ? inv.groups : [];
    const rawDevices = Array.isArray(inv && inv.devices) ? inv.devices : [];

    const allowedSet = new Set(config.allowedGroups.map((g) => g.trim().toLowerCase()));
    const hasGroupFilter = allowedSet.size > 0;

    const groupNameById = new Map();
    const authorizedGroups = [];
    for (const g of rawGroups) {
      if (!g || typeof g !== 'object') continue;
      const gId = sanitizeString(g._id || g.id || g.groupId || '', 128);
      const gName = sanitizeString(g.name || g.groupName || gId || 'Ungrouped', 120);
      if (gId) groupNameById.set(gId, gName);
      if (!hasGroupFilter || allowedSet.has(gName.toLowerCase()) || (gId && allowedSet.has(gId.toLowerCase()))) {
        authorizedGroups.push({ id: gId || gName, name: gName });
      }
    }

    const nowIso = new Date().toISOString();
    const state = this._loadState();
    const existingByNode = new Map();
    for (const d of state.devices) {
      if (d && d.nodeId) existingByNode.set(String(d.nodeId), d);
    }

    const localAssets = this._listLocalAssets();
    const seenNodeIds = new Set();
    const reconciled = [];
    let newCount = 0;
    let renamedCount = 0;
    let deletedCount = 0;

    for (const raw of rawDevices) {
      if (!raw || typeof raw !== 'object') continue;
      const nodeId = sanitizeString(raw.nodeId || raw._id || raw.id || '', 160);
      if (!nodeId || seenNodeIds.has(nodeId)) continue;

      const rawGroupId = sanitizeString(raw.meshid || raw.groupId || '', 128);
      const groupName = sanitizeString(
        raw.groupName || raw.group || raw.meshName || groupNameById.get(rawGroupId) || 'Ungrouped',
        120
      );

      if (hasGroupFilter) {
        const matchName = allowedSet.has(groupName.toLowerCase());
        const matchId = rawGroupId && allowedSet.has(rawGroupId.toLowerCase());
        if (!matchName && !matchId) continue;
      }

      seenNodeIds.add(nodeId);
      const name = sanitizeString(raw.name || raw.computerName || raw.hostname || raw.host || nodeId, 160);
      const rawSerial = typeof raw.serialNumber === 'string' ? raw.serialNumber : (typeof raw.serial === 'string' ? raw.serial : '');
      const serialMasked = maskSerial(rawSerial);
      const serialFingerprint = hashSerialFingerprint(rawSerial);
      const machineIdHint = computeMachineIdHint({
        biosUuid: raw.biosUuid || '',
        serialNumber: rawSerial,
        computerName: name,
      });
      const online = Boolean(raw.online !== undefined ? raw.online : (raw.conn ? true : false));
      const parsedLastSeen = raw.lastSeenAt ? Date.parse(raw.lastSeenAt) : NaN;
      const lastSeenAt = Number.isFinite(parsedLastSeen)
        ? new Date(parsedLastSeen).toISOString()
        : (online ? nowIso : (existingByNode.has(nodeId) ? existingByNode.get(nodeId).lastSeenAt : nowIso));

      const prev = existingByNode.get(nodeId);
      let syncState = 'synced';
      const previousNames = prev && Array.isArray(prev.previousNames) ? [...prev.previousNames] : [];
      let renamedFrom = prev ? (prev.renamedFrom || null) : null;
      let renamedAt = prev ? (prev.renamedAt || null) : null;

      if (!prev) {
        syncState = 'new';
        newCount++;
      } else if (prev.name && prev.name !== name) {
        syncState = 'renamed';
        if (!previousNames.includes(prev.name)) {
          previousNames.push(prev.name);
        }
        renamedFrom = prev.name;
        renamedAt = nowIso;
        renamedCount++;
      }

      const matchedMachineId = this._matchAssetMachineId(
        {
          machineId: typeof raw.machineId === 'string' ? raw.machineId : '',
          machineIdHint,
          name,
        },
        localAssets,
        prev ? prev.machineId : null
      );

      reconciled.push({
        nodeId,
        name,
        groupName,
        online,
        lastSeenAt,
        osVersion: sanitizeString(raw.osVersion || raw.os || (prev && prev.osVersion) || 'Unknown', 120),
        ipAddress: sanitizeString(raw.ipAddress || raw.ip || (prev && prev.ipAddress) || '', 64),
        serialMasked: serialMasked || (prev ? (prev.serialMasked || '') : ''),
        serialFingerprint: serialFingerprint || (prev ? (prev.serialFingerprint || '') : ''),
        machineId: matchedMachineId,
        syncState,
        tombstoned: false,
        deletedAt: null,
        firstSeenAt: (prev && prev.firstSeenAt) ? prev.firstSeenAt : nowIso,
        lastSyncedAt: nowIso,
        previousNames: previousNames.slice(-MAX_PREVIOUS_NAMES),
        renamedFrom,
        renamedAt,
        duplicateFlags: [],
        duplicateOf: [],
        isDuplicate: false,
        lastDiagAt: prev ? (prev.lastDiagAt || null) : null,
        lastHealthScore: prev && Number.isFinite(prev.lastHealthScore) ? prev.lastHealthScore : null,
        healthHistory: prev && Array.isArray(prev.healthHistory) ? prev.healthHistory.slice(-MAX_HEALTH_HISTORY) : [],
      });
    }

    // Tombstone previously known devices missing from the sync result.
    for (const prev of state.devices) {
      if (!prev || !prev.nodeId || seenNodeIds.has(String(prev.nodeId))) continue;
      if (!prev.tombstoned) {
        deletedCount++;
      }
      reconciled.push({
        ...prev,
        online: false,
        tombstoned: true,
        syncState: 'deleted',
        deletedAt: prev.deletedAt || nowIso,
        lastSyncedAt: nowIso,
        duplicateFlags: [],
        duplicateOf: [],
        isDuplicate: false,
      });
    }

    // Detect duplicate endpoints by serial fingerprint and computer name across active devices.
    const active = reconciled.filter((d) => !d.tombstoned);
    const bySerial = new Map();
    const byName = new Map();
    for (const d of active) {
      if (d.serialFingerprint) {
        if (!bySerial.has(d.serialFingerprint)) bySerial.set(d.serialFingerprint, []);
        bySerial.get(d.serialFingerprint).push(d);
      }
      const nameKey = d.name.trim().toLowerCase();
      if (nameKey) {
        if (!byName.has(nameKey)) byName.set(nameKey, []);
        byName.get(nameKey).push(d);
      }
    }

    let duplicateCount = 0;
    for (const d of active) {
      const flags = [];
      const dupIds = new Set();
      if (d.serialFingerprint) {
        const matches = bySerial.get(d.serialFingerprint) || [];
        if (matches.length > 1) {
          flags.push('duplicate_serial');
          for (const m of matches) {
            if (m.nodeId !== d.nodeId) dupIds.add(m.nodeId);
          }
        }
      }
      const nameMatches = byName.get(d.name.trim().toLowerCase()) || [];
      if (nameMatches.length > 1) {
        flags.push('duplicate_name');
        for (const m of nameMatches) {
          if (m.nodeId !== d.nodeId) dupIds.add(m.nodeId);
        }
      }
      d.duplicateFlags = flags;
      d.duplicateOf = Array.from(dupIds);
      d.isDuplicate = flags.length > 0;
      if (d.isDuplicate) duplicateCount++;
    }

    state.devices = reconciled;
    this._saveState(state);

    const onlineCount = active.filter((d) => d.online).length;
    const offlineCount = active.length - onlineCount;
    const summary = `Synced ${active.length} active device(s): ${newCount} new, ${renamedCount} renamed, ${deletedCount} deleted, ${duplicateCount} duplicate-flagged.`;

    this._appendAudit({
      actionId: 'fleet_sync',
      mode: 'Check',
      status: 'ok',
      summary,
      changed: [],
      bytesFreed: 0,
    });

    return {
      syncedAt: nowIso,
      counts: {
        total: reconciled.length,
        active: active.length,
        online: onlineCount,
        offline: offlineCount,
        new: newCount,
        renamed: renamedCount,
        deleted: deletedCount,
        duplicates: duplicateCount,
      },
      groups: authorizedGroups,
      devices: active.map((d) => ({ ...cloneJson(d), stale: this._isDeviceStale(d, config.staleAfterHours) })),
    };
  }

  listDevices({ includeDeleted = false } = {}) {
    const config = this._loadRawConfig();
    const state = this._loadState();
    const filtered = includeDeleted ? state.devices : state.devices.filter((d) => d && !d.tombstoned);
    return filtered.map((d) => ({
      ...cloneJson(d),
      stale: this._isDeviceStale(d, config.staleAfterHours),
    }));
  }

  // ── M8.2: Remote Diagnostics & Lab Comparison ─────────────────────────────

  async runRemoteDiagnostic({ actionId, targetNodeIds = [], groupName = '', expiresAt = '' } = {}) {
    const config = this._loadRawConfig();
    if (!config.enabled) {
      throw new Error('Fleet integration is disabled (standalone mode). Enable MeshCentral before running remote diagnostics.');
    }
    const cleanActionId = typeof actionId === 'string' ? actionId.trim() : '';
    if (!ALLOWED_REMOTE_DIAG_ACTIONS.has(cleanActionId)) {
      throw new Error(`Action "${cleanActionId || '(empty)'}" is not allowlisted for remote diagnostics`);
    }

    const state = this._loadState();
    const deviceByNode = new Map(state.devices.map((d) => [String(d.nodeId), d]));
    let resolvedTargets = Array.isArray(targetNodeIds)
      ? Array.from(new Set(targetNodeIds.map((id) => String(id || '').trim()).filter(Boolean)))
      : [];
    const cleanGroup = sanitizeString(groupName, 120);

    if (resolvedTargets.length === 0 && cleanGroup) {
      resolvedTargets = state.devices
        .filter((d) => d && !d.tombstoned && String(d.groupName || '').toLowerCase() === cleanGroup.toLowerCase())
        .map((d) => String(d.nodeId));
    }
    if (resolvedTargets.length === 0) {
      throw new Error('At least one targetNodeId or matching groupName is required');
    }

    for (const nodeId of resolvedTargets) {
      if (nodeId.includes('\0')) throw new Error('Invalid nodeId');
      const dev = deviceByNode.get(nodeId);
      if (dev && config.allowedGroups.length > 0) {
        this._assertGroupAllowed(dev.groupName, config.allowedGroups);
      }
    }

    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const maxExpiresMs = nowMs + (config.jobTtlSec * 1000);
    let expiresMs = maxExpiresMs;
    if (expiresAt) {
      const requestedMs = Date.parse(expiresAt);
      if (!Number.isFinite(requestedMs)) {
        throw new Error('Invalid expiresAt timestamp');
      }
      expiresMs = Math.min(requestedMs, maxExpiresMs);
    }

    const nonce = crypto.randomBytes(16).toString('hex');
    const job = {
      jobId: `fdiag_${crypto.randomUUID()}`,
      type: 'diagnostic',
      actionId: cleanActionId,
      mode: 'Check',
      params: {},
      groupName: cleanGroup,
      targetNodeIds: resolvedTargets,
      createdAt,
      expiresAt: new Date(expiresMs).toISOString(),
      nonce,
      status: 'running',
      resultsByNode: {},
      counts: { ok: 0, warn: 0, fail: 0, offlineSkipped: 0, expired: 0 },
      createdBy: this._currentUser(),
      completedAt: null,
    };
    job.signature = computeJobSignature(job);

    if (nowMs > expiresMs) {
      job.status = 'expired';
      job.completedAt = new Date().toISOString();
      for (const nodeId of resolvedTargets) {
        job.resultsByNode[nodeId] = {
          nodeId,
          status: 'expired',
          summary: 'Diagnostic job expired before execution.',
          completedAt: job.completedAt,
          healthScore: null,
        };
        job.counts.expired++;
      }
      state.usedNonces.push(job.nonce);
      state.jobs.push(job);
      this._saveState(state);
      this._appendAudit({
        actionId: `fleet_diag:${cleanActionId}`,
        mode: 'Check',
        status: 'warn',
        summary: `Remote diagnostic job ${job.jobId} expired before execution.`,
        changed: [],
        bytesFreed: 0,
      });
      return cloneJson(job);
    }

    const serverUrl = validateMeshServerUrl(config.serverUrl);
    const credentials = await this._loadCredentials();
    if (!credentials) {
      throw new Error('MeshCentral credentials are not configured in DPAPI store.');
    }

    state.usedNonces.push(job.nonce);

    let expiredDuringRun = false;
    await runWithConcurrency(resolvedTargets, config.maxConcurrency, async (nodeId) => {
      const dev = deviceByNode.get(nodeId);
      const devName = dev ? dev.name : nodeId;
      if (Date.now() > Date.parse(job.expiresAt)) {
        expiredDuringRun = true;
        job.resultsByNode[nodeId] = {
          nodeId,
          name: devName,
          status: 'expired',
          summary: 'Diagnostic job expired before reaching this endpoint.',
          completedAt: new Date().toISOString(),
          healthScore: null,
        };
        job.counts.expired++;
        return;
      }

      if (dev && (dev.tombstoned || !dev.online)) {
        job.resultsByNode[nodeId] = {
          nodeId,
          name: devName,
          status: 'offline_skipped',
          summary: dev.tombstoned ? 'Endpoint deleted/tombstoned; skipped.' : 'Endpoint offline; skipped without waiting.',
          completedAt: new Date().toISOString(),
          healthScore: null,
        };
        job.counts.offlineSkipped++;
        return;
      }

      try {
        const res = await this._transport.runAction({
          serverUrl,
          credentials,
          nodeId,
          actionId: cleanActionId,
          mode: 'Check',
          params: {},
        });
        const status = (res && typeof res.status === 'string') ? res.status : (res && res.ok === false ? 'fail' : 'ok');
        const healthScore = extractHealthScoreFromResult(res);
        const completedAt = new Date().toISOString();

        job.resultsByNode[nodeId] = {
          nodeId,
          name: devName,
          status,
          summary: sanitizeString((res && res.summary) || status, 400),
          data: redactObject((res && res.data) || {}),
          healthScore,
          completedAt,
        };

        if (status === 'ok') job.counts.ok++;
        else if (status === 'warn') job.counts.warn++;
        else job.counts.fail++;

        if (dev && healthScore !== null) {
          dev.lastDiagAt = completedAt;
          dev.lastHealthScore = healthScore;
          dev.healthHistory = Array.isArray(dev.healthHistory) ? dev.healthHistory : [];
          dev.healthHistory.push({
            evaluatedAt: completedAt,
            score: healthScore,
            actionId: cleanActionId,
          });
          dev.healthHistory = dev.healthHistory.slice(-MAX_HEALTH_HISTORY);
        }
      } catch (err) {
        job.resultsByNode[nodeId] = {
          nodeId,
          name: devName,
          status: 'error',
          summary: redactSensitiveText(err && err.message ? err.message : String(err)),
          data: {},
          healthScore: null,
          completedAt: new Date().toISOString(),
        };
        job.counts.fail++;
      }
    });

    job.completedAt = new Date().toISOString();
    if (expiredDuringRun) {
      job.status = 'expired';
    } else if (job.counts.fail > 0 && (job.counts.ok > 0 || job.counts.warn > 0 || job.counts.offlineSkipped > 0)) {
      job.status = 'partial_failed';
    } else if (job.counts.fail > 0) {
      job.status = 'failed';
    } else {
      job.status = 'completed';
    }

    state.jobs.push(job);
    this._saveState(state);

    const auditStatus = job.status === 'completed' ? 'ok' : (job.status === 'failed' ? 'fail' : 'warn');
    this._appendAudit({
      actionId: `fleet_diag:${cleanActionId}`,
      mode: 'Check',
      status: auditStatus,
      summary: `Remote diagnostic ${cleanActionId} (${job.status}): ok=${job.counts.ok}, warn=${job.counts.warn}, fail=${job.counts.fail}, offline_skipped=${job.counts.offlineSkipped}, expired=${job.counts.expired}.`,
      changed: [],
      bytesFreed: 0,
    });

    return cloneJson(job);
  }

  exportLabComparison(groupName) {
    const cleanGroup = sanitizeString(groupName, 120);
    if (!cleanGroup) {
      throw new Error('groupName is required for lab comparison export');
    }

    const config = this._loadRawConfig();
    const state = this._loadState();
    const groupDevices = state.devices
      .filter((d) => d && !d.tombstoned && String(d.groupName || '').toLowerCase() === cleanGroup.toLowerCase())
      .map((d) => {
        const score = Number.isFinite(d.lastHealthScore) ? d.lastHealthScore : null;
        return {
          nodeId: d.nodeId,
          name: d.name,
          groupName: d.groupName,
          online: Boolean(d.online),
          stale: this._isDeviceStale(d, config.staleAfterHours),
          duplicateFlags: Array.isArray(d.duplicateFlags) ? [...d.duplicateFlags] : [],
          machineId: d.machineId || null,
          osVersion: d.osVersion || 'Unknown',
          ipAddress: d.ipAddress || '',
          lastSeenAt: d.lastSeenAt || null,
          lastDiagAt: d.lastDiagAt || null,
          lastHealthScore: score,
          grade: scoreToGrade(score),
        };
      });

    const scores = groupDevices.map((d) => d.lastHealthScore).filter((s) => Number.isFinite(s));
    const avgScore = scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
    const minScore = scores.length > 0 ? Math.min(...scores) : null;
    const maxScore = scores.length > 0 ? Math.max(...scores) : null;
    const onlineCount = groupDevices.filter((d) => d.online).length;
    const staleCount = groupDevices.filter((d) => d.stale).length;

    const summary = {
      totalDevices: groupDevices.length,
      onlineCount,
      offlineCount: groupDevices.length - onlineCount,
      staleCount,
      scoredDevices: scores.length,
      averageHealthScore: avgScore,
      minHealthScore: minScore,
      maxHealthScore: maxScore,
      outliers: groupDevices.filter((d) => Number.isFinite(d.lastHealthScore) && d.lastHealthScore < 70).map((d) => d.nodeId),
    };

    const reportsDir = this._getReportsDir();
    fs.mkdirSync(reportsDir, { recursive: true });
    const safeGroup = cleanGroup.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'group';
    const stamp = formatStamp(new Date());
    const base = path.join(reportsDir, `fleet_lab_${safeGroup}_${stamp}`);
    const jsonPath = `${base}.json`;
    const htmlPath = `${base}.html`;
    const generatedAt = new Date().toISOString();

    const payload = {
      schemaVersion: 1,
      reportType: 'fleet_lab_comparison',
      groupName: cleanGroup,
      generatedAt,
      summary,
      devices: groupDevices,
    };

    fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.writeFileSync(htmlPath, buildLabComparisonHtml({ groupName: cleanGroup, generatedAt, summary, devices: groupDevices }), 'utf8');

    return { groupName: cleanGroup, jsonPath, htmlPath, summary, devices: groupDevices };
  }

  // ── M8.3: Remote Deployments, Approvals, Pilot-First & Replay Defense ─────

  createDeployment({
    actionId,
    mode = 'Apply',
    params = {},
    targetNodeIds = [],
    pilotNodeId = '',
    allowBulkDestructive = false,
  } = {}) {
    const cleanActionId = typeof actionId === 'string' ? actionId.trim() : '';
    const actionsMap = this._loadActionsMap();
    const action = actionsMap.get(cleanActionId);
    if (!action) {
      throw new Error(`Deployment action "${cleanActionId || '(empty)'}" is not registered in toolkit actions catalog`);
    }

    const cleanMode = typeof mode === 'string' ? mode.trim() : 'Apply';
    if (!VALID_DEPLOY_MODES.has(cleanMode)) {
      throw new Error(`Invalid deployment mode "${cleanMode}"`);
    }

    const cleanParams = this._sanitizeJobParams(params);
    if (!Array.isArray(targetNodeIds)) {
      throw new Error('targetNodeIds must be an array');
    }
    const targets = Array.from(new Set(targetNodeIds.map((id) => String(id || '').trim()).filter(Boolean)));
    if (targets.length === 0) {
      throw new Error('At least one targetNodeId is required for deployment');
    }
    for (const id of targets) {
      if (id.includes('\0')) throw new Error('Invalid targetNodeId');
    }

    if (BLOCKED_BULK_RISK_LEVELS.has(action.risk) && targets.length > 1 && allowBulkDestructive !== true) {
      throw new Error(`Bulk destructive action "${cleanActionId}" blocked for ${targets.length} endpoints; explicit allowBulkDestructive opt-in is required`);
    }

    const config = this._loadRawConfig();
    const state = this._loadState();
    const deviceByNode = new Map(state.devices.map((d) => [String(d.nodeId), d]));
    for (const id of targets) {
      const dev = deviceByNode.get(id);
      if (dev && config.allowedGroups.length > 0) {
        this._assertGroupAllowed(dev.groupName, config.allowedGroups);
      }
    }

    const pilotRequired = targets.length > 1;
    let resolvedPilot = typeof pilotNodeId === 'string' ? pilotNodeId.trim() : '';
    if (pilotRequired) {
      if (resolvedPilot && !targets.includes(resolvedPilot)) {
        throw new Error('pilotNodeId must be included in targetNodeIds');
      }
      if (!resolvedPilot) {
        resolvedPilot = targets[0];
      }
    } else {
      resolvedPilot = targets[0];
    }

    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + (config.jobTtlSec * 1000)).toISOString();
    const nonce = crypto.randomBytes(16).toString('hex');

    const job = {
      jobId: `fdep_${crypto.randomUUID()}`,
      type: 'deployment',
      actionId: cleanActionId,
      actionTitle: action.title || cleanActionId,
      risk: action.risk,
      mode: cleanMode,
      params: cleanParams,
      targetNodeIds: targets,
      pilotRequired,
      pilotNodeId: resolvedPilot,
      pilotCompleted: false,
      rolloutStarted: false,
      allowBulkDestructive: Boolean(allowBulkDestructive),
      createdAt,
      expiresAt,
      nonce,
      status: 'pending_approval',
      approvals: [],
      resultsByNode: {},
      createdBy: this._currentUser(),
      completedAt: null,
    };
    job.signature = computeJobSignature(job);

    state.jobs.push(job);
    this._saveState(state);

    this._appendAudit({
      actionId: `fleet_deploy_create:${cleanActionId}`,
      mode: 'Check',
      status: 'ok',
      summary: `Created deployment job ${job.jobId} (${action.risk}, ${targets.length} target(s), pilotRequired=${pilotRequired}).`,
      changed: [],
      bytesFreed: 0,
    });

    return cloneJson(job);
  }

  async approveAndRunDeployment(jobId, { approvedBy, approvalNote = '', role } = {}) {
    const config = this._loadRawConfig();
    if (!config.enabled) {
      throw new Error('Fleet integration is disabled (standalone mode). Enable MeshCentral before executing remote deployments.');
    }

    const effectiveRole = role !== undefined && role !== null && String(role).trim() !== ''
      ? String(role).trim().toLowerCase()
      : config.role;
    if (effectiveRole !== 'operator' && effectiveRole !== 'admin') {
      throw new Error(`Role "${effectiveRole}" is not authorized to approve deployments. Requires operator or admin.`);
    }

    const approver = typeof approvedBy === 'string' ? approvedBy.trim() : '';
    if (!approver || /[\0\r\n]/.test(approver)) {
      throw new Error('A human approver name (approvedBy) is required to run a deployment');
    }

    const state = this._loadState();
    const job = state.jobs.find((j) => j && j.jobId === jobId && j.type === 'deployment');
    if (!job) {
      throw new Error(`Deployment job not found: ${jobId}`);
    }

    if (job.status === 'cancelled') {
      throw new Error(`Deployment job ${jobId} is cancelled and cannot run`);
    }
    if (job.status === 'expired') {
      throw new Error(`Deployment job ${jobId} is expired and cannot run`);
    }

    if (Date.now() > Date.parse(job.expiresAt)) {
      job.status = 'expired';
      job.completedAt = new Date().toISOString();
      this._saveState(state);
      this._appendAudit({
        actionId: `fleet_deploy:${job.actionId}`,
        mode: job.mode,
        status: 'warn',
        summary: `Deployment job ${job.jobId} expired prior to approval execution.`,
        changed: [],
        bytesFreed: 0,
      });
      throw new Error(`Deployment job ${jobId} has expired`);
    }

    const expectedSig = computeJobSignature(job);
    if (!job.signature || job.signature !== expectedSig) {
      throw new Error(`Job signature mismatch for ${jobId}; execution blocked`);
    }

    const isRolloutPhase = Boolean(job.pilotRequired && job.pilotCompleted && job.status === 'pilot_passed');
    const isPilotPhase = Boolean(job.pilotRequired && !job.pilotCompleted && job.status === 'pending_approval');
    const isSinglePhase = Boolean(!job.pilotRequired && job.status === 'pending_approval');

    if (!isRolloutPhase && !isPilotPhase && !isSinglePhase) {
      throw new Error(`Deployment job ${jobId} is not awaiting approval (status: ${job.status})`);
    }

    const usedSet = new Set(state.usedNonces);
    const rolloutNonceKey = `${job.nonce}:rollout`;
    if (isRolloutPhase) {
      if (job.rolloutStarted || usedSet.has(rolloutNonceKey)) {
        throw new Error(`Replay detected: rollout nonce already consumed for job ${jobId}`);
      }
    } else if (usedSet.has(job.nonce)) {
      throw new Error(`Replay detected: nonce already consumed for job ${jobId}`);
    }

    const serverUrl = validateMeshServerUrl(config.serverUrl);
    const credentials = await this._loadCredentials();
    if (!credentials) {
      throw new Error('MeshCentral credentials are not configured in DPAPI store.');
    }

    const phase = isRolloutPhase ? 'rollout' : (isPilotPhase ? 'pilot' : 'apply');
    job.approvals = Array.isArray(job.approvals) ? job.approvals : [];
    job.approvals.push({
      phase,
      approvedBy: sanitizeString(approver, 120),
      approvalNote: sanitizeString(approvalNote, 400),
      role: effectiveRole,
      approvedAt: new Date().toISOString(),
    });

    // Consume nonce and persist before invoking remote transport to prevent replay races.
    if (isRolloutPhase) {
      job.rolloutStarted = true;
      state.usedNonces.push(rolloutNonceKey);
    } else {
      state.usedNonces.push(job.nonce);
    }
    job.status = 'running';
    this._saveState(state);

    const deviceByNode = new Map(state.devices.map((d) => [String(d.nodeId), d]));
    const phaseTargets = isPilotPhase
      ? [job.pilotNodeId]
      : (isRolloutPhase
        ? job.targetNodeIds.filter((id) => id !== job.pilotNodeId)
        : [...job.targetNodeIds]);

    let expiredDuringRun = false;

    const executeNode = async (nodeId) => {
      const dev = deviceByNode.get(nodeId);
      const devName = dev ? dev.name : nodeId;

      if (Date.now() > Date.parse(job.expiresAt)) {
        expiredDuringRun = true;
        job.resultsByNode[nodeId] = {
          nodeId,
          name: devName,
          phase,
          status: 'expired',
          summary: 'Job expired before execution on this endpoint.',
          verification: { verified: false, status: 'expired', summary: 'Not executed' },
          completedAt: new Date().toISOString(),
        };
        return;
      }

      if (dev && (dev.tombstoned || !dev.online)) {
        job.resultsByNode[nodeId] = {
          nodeId,
          name: devName,
          phase,
          status: 'offline_skipped',
          summary: dev.tombstoned ? 'Endpoint deleted/tombstoned; skipped.' : 'Endpoint offline; skipped.',
          verification: { verified: false, status: 'offline_skipped', summary: 'Endpoint unreachable' },
          completedAt: new Date().toISOString(),
        };
        return;
      }

      try {
        const res = await this._transport.runAction({
          serverUrl,
          credentials,
          nodeId,
          actionId: job.actionId,
          mode: job.mode,
          params: job.params,
        });
        const status = (res && typeof res.status === 'string') ? res.status : (res && res.ok === false ? 'fail' : 'ok');

        let verification;
        if (typeof this._transport.verifyAction === 'function') {
          const vRes = await this._transport.verifyAction({
            serverUrl,
            credentials,
            nodeId,
            actionId: job.actionId,
            mode: job.mode,
            params: job.params,
          });
          verification = {
            verified: Boolean(vRes && vRes.verified !== false && vRes.status !== 'fail' && vRes.status !== 'error'),
            status: (vRes && vRes.status) || (vRes && vRes.verified ? 'ok' : 'fail'),
            summary: sanitizeString((vRes && vRes.summary) || 'Post-execution remote verification completed', 300),
          };
        } else if (res && isPlainObject(res.verification)) {
          verification = {
            verified: Boolean(res.verification.verified),
            status: sanitizeString(res.verification.status || status, 64),
            summary: sanitizeString(res.verification.summary || '', 300),
          };
        } else {
          verification = {
            verified: status === 'ok',
            status,
            summary: status === 'ok' ? 'Remote action reported ok.' : 'Remote action did not verify ok.',
          };
        }

        job.resultsByNode[nodeId] = {
          nodeId,
          name: devName,
          phase,
          status,
          summary: sanitizeString((res && res.summary) || status, 400),
          data: redactObject((res && res.data) || {}),
          verification,
          completedAt: new Date().toISOString(),
        };
      } catch (err) {
        job.resultsByNode[nodeId] = {
          nodeId,
          name: devName,
          phase,
          status: 'error',
          summary: redactSensitiveText(err && err.message ? err.message : String(err)),
          data: {},
          verification: { verified: false, status: 'error', summary: 'Execution threw an error' },
          completedAt: new Date().toISOString(),
        };
      }
    };

    if (isPilotPhase) {
      await executeNode(job.pilotNodeId);
      const pilotRes = job.resultsByNode[job.pilotNodeId];
      const pilotOk = Boolean(pilotRes && pilotRes.status === 'ok' && pilotRes.verification && pilotRes.verification.verified);
      if (expiredDuringRun) {
        job.status = 'expired';
        job.completedAt = new Date().toISOString();
      } else if (pilotOk) {
        job.pilotCompleted = true;
        job.status = 'pilot_passed';
      } else {
        job.pilotCompleted = false;
        job.status = 'pilot_failed';
        job.completedAt = new Date().toISOString();
      }
    } else {
      await runWithConcurrency(phaseTargets, config.maxConcurrency, executeNode);
      const allResults = Object.values(job.resultsByNode);
      const failCount = allResults.filter((r) => r && (r.status === 'fail' || r.status === 'error' || (r.verification && r.verification.verified === false && r.status !== 'offline_skipped'))).length;
      const okCount = allResults.filter((r) => r && r.status === 'ok' && (!r.verification || r.verification.verified !== false)).length;
      job.completedAt = new Date().toISOString();
      if (expiredDuringRun) {
        job.status = 'expired';
      } else if (failCount > 0 && okCount > 0) {
        job.status = 'partial_failed';
      } else if (failCount > 0) {
        job.status = 'failed';
      } else {
        job.status = 'completed';
      }
    }

    this._saveState(state);

    const auditStatus = (job.status === 'completed' || job.status === 'pilot_passed')
      ? 'ok'
      : (job.status === 'failed' || job.status === 'pilot_failed' ? 'fail' : 'warn');
    this._appendAudit({
      actionId: `fleet_deploy:${job.actionId}`,
      mode: job.mode,
      status: auditStatus,
      summary: `Deployment ${job.jobId} phase=${phase} approvedBy=${approver} (${effectiveRole}) -> ${job.status}.`,
      changed: phaseTargets.map((nodeId) => ({
        type: 'remote_deployment',
        target: nodeId,
        before: job.actionId,
        after: (job.resultsByNode[nodeId] && job.resultsByNode[nodeId].status) || 'unknown',
      })),
      bytesFreed: 0,
    });

    return cloneJson(job);
  }

  cancelJob(jobId) {
    const state = this._loadState();
    const job = state.jobs.find((j) => j && j.jobId === jobId);
    if (!job) {
      throw new Error(`Job not found: ${jobId}`);
    }
    const cancellable = new Set(['pending_approval', 'pilot_passed', 'running']);
    if (!cancellable.has(job.status)) {
      throw new Error(`Job ${jobId} cannot be cancelled in status "${job.status}"`);
    }
    job.status = 'cancelled';
    job.cancelledAt = new Date().toISOString();
    this._saveState(state);

    this._appendAudit({
      actionId: `fleet_cancel:${job.actionId}`,
      mode: 'Check',
      status: 'warn',
      summary: `Cancelled fleet job ${job.jobId}.`,
      changed: [],
      bytesFreed: 0,
    });

    return cloneJson(job);
  }

  listJobs() {
    const state = this._loadState();
    return state.jobs
      .slice()
      .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0))
      .map((j) => cloneJson(j));
  }

  // ── M8.4: Dashboard & Automation Policies ─────────────────────────────────

  getDashboard() {
    const config = this._loadRawConfig();
    const state = this._loadState();
    const active = state.devices.filter((d) => d && !d.tombstoned);
    const tombstoned = state.devices.filter((d) => d && d.tombstoned);

    const enrichedActive = active.map((d) => ({
      ...d,
      stale: this._isDeviceStale(d, config.staleAfterHours),
    }));

    const onlineCount = enrichedActive.filter((d) => d.online).length;
    const offlineCount = enrichedActive.length - onlineCount;
    const staleDevices = enrichedActive.filter((d) => d.stale);

    const failedStatuses = new Set(['failed', 'partial_failed', 'pilot_failed']);
    const failedJobs = state.jobs.filter((j) => j && failedStatuses.has(j.status));
    const failedDeployments = failedJobs.filter((j) => j.type === 'deployment');

    const groupMap = new Map();
    for (const d of enrichedActive) {
      const gName = d.groupName || 'Ungrouped';
      if (!groupMap.has(gName)) {
        groupMap.set(gName, { name: gName, total: 0, online: 0, offline: 0, stale: 0, _scores: [] });
      }
      const bucket = groupMap.get(gName);
      bucket.total++;
      if (d.online) bucket.online++;
      else bucket.offline++;
      if (d.stale) bucket.stale++;
      if (Number.isFinite(d.lastHealthScore)) bucket._scores.push(d.lastHealthScore);
    }

    const groups = Array.from(groupMap.values()).map((g) => ({
      name: g.name,
      total: g.total,
      online: g.online,
      offline: g.offline,
      stale: g.stale,
      averageHealthScore: g._scores.length > 0
        ? Math.round(g._scores.reduce((a, b) => a + b, 0) / g._scores.length)
        : null,
    }));

    const trendBuckets = new Map();
    for (const d of enrichedActive) {
      const hist = Array.isArray(d.healthHistory) ? d.healthHistory : [];
      for (const h of hist) {
        if (!h || !h.evaluatedAt || !Number.isFinite(h.score)) continue;
        const day = String(h.evaluatedAt).slice(0, 10);
        if (!trendBuckets.has(day)) trendBuckets.set(day, []);
        trendBuckets.get(day).push(h.score);
      }
    }
    const healthTrends = Array.from(trendBuckets.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, scores]) => ({
        date,
        averageScore: Math.round(scores.reduce((a, b) => a + b, 0) / scores.length),
        sampleCount: scores.length,
      }));

    const complianceDrift = [];
    for (const d of enrichedActive) {
      const reasons = [];
      if (d.isDuplicate) reasons.push(...(d.duplicateFlags || ['duplicate']));
      if (d.stale) reasons.push('stale_offline');
      if (Number.isFinite(d.lastHealthScore) && d.lastHealthScore < 70) reasons.push('low_health_score');
      if (reasons.length > 0) {
        complianceDrift.push({
          nodeId: d.nodeId,
          name: d.name,
          groupName: d.groupName,
          reasons,
          lastHealthScore: Number.isFinite(d.lastHealthScore) ? d.lastHealthScore : null,
        });
      }
    }

    const pendingJobs = state.jobs
      .filter((j) => j && (j.status === 'pending_approval' || j.status === 'pilot_passed'))
      .map((j) => ({
        kind: 'job',
        jobId: j.jobId,
        actionId: j.actionId,
        risk: j.risk || 'safe',
        status: j.status,
        targetCount: Array.isArray(j.targetNodeIds) ? j.targetNodeIds.length : 0,
        expiresAt: j.expiresAt,
      }));

    const gatedPolicies = (config.automationPolicies || [])
      .filter((p) => p && p.enabled && p.requiresHumanApproval)
      .map((p) => ({
        kind: 'policy',
        policyId: p.id,
        name: p.name,
        actionId: p.actionId,
        risk: p.risk,
        schedule: p.schedule,
        requiresHumanApproval: true,
      }));

    return {
      enabled: Boolean(config.enabled),
      serverUrl: config.serverUrl || '',
      counts: {
        total: enrichedActive.length,
        online: onlineCount,
        offline: offlineCount,
        stale: staleDevices.length,
        tombstoned: tombstoned.length,
        failedJobs: failedJobs.length,
      },
      groups,
      alerts: {
        offlineStale: staleDevices.map((d) => ({
          nodeId: d.nodeId,
          name: d.name,
          groupName: d.groupName,
          lastSeenAt: d.lastSeenAt,
        })),
        failedDeployments: failedDeployments.map((j) => ({
          jobId: j.jobId,
          actionId: j.actionId,
          status: j.status,
          completedAt: j.completedAt || j.createdAt,
        })),
      },
      healthTrends,
      complianceDrift,
      maintenanceWindows: cloneJson(config.maintenanceWindows || []),
      pendingAutomationApprovals: [...pendingJobs, ...gatedPolicies],
    };
  }

  saveAutomationPolicy(policy) {
    const normalized = this._normalizeAutomationPolicy(policy);
    const config = this._loadRawConfig();
    const list = Array.isArray(config.automationPolicies) ? [...config.automationPolicies] : [];
    const idx = list.findIndex((p) => p && p.id === normalized.id);
    if (idx >= 0) {
      list[idx] = normalized;
    } else {
      list.push(normalized);
    }
    config.automationPolicies = list;
    this._saveRawConfig(config);

    this._appendAudit({
      actionId: 'fleet_automation_policy',
      mode: 'Apply',
      status: 'ok',
      summary: `Saved automation policy "${normalized.id}" (${normalized.actionId}, risk=${normalized.risk}, requiresHumanApproval=${normalized.requiresHumanApproval}).`,
      changed: [],
      bytesFreed: 0,
    });

    return cloneJson(normalized);
  }
}

module.exports = {
  FleetEngine,
  ALLOWED_REMOTE_DIAG_ACTIONS,
  BLOCKED_BULK_RISK_LEVELS,
  VALID_FLEET_ROLES,
  validateMeshServerUrl,
  computeJobSignature,
};
