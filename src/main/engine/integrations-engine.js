'use strict';

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  redactObject,
  redactSensitiveText,
  classifyInstallerTrust,
  inspectAuthenticodeSignature,
} = require('./security-utils');

const VALID_KINDS = new Set(['builtin', 'external', 'hybrid']);
const PROHIBITED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_TOOL_ID_RE = /^[a-z][a-z0-9_]{1,63}$/;
const SAFE_ACTION_ID_RE = /^[a-z][a-z0-9_]{1,63}$/;
const SAFE_EXE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.exe$/i;
const SAFE_SHA256_RE = /^[a-fA-F0-9]{64}$/;
const ALLOWED_EVENT_LOGS = new Set(['System', 'Application', 'Setup']);
const ALLOWED_EVENT_LEVELS = new Set(['Critical', 'Error', 'Warning', 'Information']);
const ALLOWED_NET_STATES = new Set(['All', 'Listening', 'Established']);

const BUILTIN_SCRIPTS = Object.freeze({
  diag_crash_dumps: 'diag_crash_dumps.ps1',
  diag_driver_store: 'diag_driver_store.ps1',
  diag_events_advanced: 'diag_events_advanced.ps1',
  diag_ram_analysis: 'diag_ram_analysis.ps1',
  net_connections: 'net_connections.ps1',
  internals_autoruns: 'sys_autoruns.ps1',
  internals_process_control: 'sys_processes.ps1',
});

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function hasUnsafeKeyDeep(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasUnsafeKeyDeep(item, seen)) return true;
    }
    return false;
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (PROHIBITED_KEYS.has(key)) return true;
    if (hasUnsafeKeyDeep(value[key], seen)) return true;
  }
  return false;
}

function isNonEmptyString(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

function validateIntegrationsCatalog(raw) {
  const errors = [];
  const tools = [];

  if (!isPlainObject(raw)) {
    return { ok: false, schemaVersion: 1, tools: [], errors: ['Catalog root must be a plain object'] };
  }
  if (hasUnsafeKeyDeep(raw)) {
    return { ok: false, schemaVersion: 1, tools: [], errors: ['Catalog contains prohibited prototype key'] };
  }
  if (raw.schemaVersion !== 1) {
    return {
      ok: false,
      schemaVersion: 1,
      tools: [],
      errors: [`Unsupported schemaVersion: ${String(raw.schemaVersion)} (expected 1)`],
    };
  }
  if (!Array.isArray(raw.tools)) {
    return { ok: false, schemaVersion: 1, tools: [], errors: ['Missing or invalid "tools" array'] };
  }

  const seen = new Set();
  for (let i = 0; i < raw.tools.length; i++) {
    const entry = raw.tools[i];
    if (!isPlainObject(entry)) {
      errors.push(`tools[${i}] must be an object`);
      continue;
    }
    if (!isNonEmptyString(entry.id) || !SAFE_TOOL_ID_RE.test(entry.id)) {
      errors.push(`tools[${i}] has invalid id`);
      continue;
    }
    if (seen.has(entry.id)) {
      errors.push(`Duplicate tool id: ${entry.id}`);
      continue;
    }
    if (!isNonEmptyString(entry.name)) {
      errors.push(`tools[${i}] (${entry.id}) missing name`);
      continue;
    }
    if (!VALID_KINDS.has(entry.kind)) {
      errors.push(`tools[${i}] (${entry.id}) invalid kind: ${String(entry.kind)}`);
      continue;
    }
    if (!isNonEmptyString(entry.description)) {
      errors.push(`tools[${i}] (${entry.id}) missing description`);
      continue;
    }
    if (entry.builtinActionId !== null && (!isNonEmptyString(entry.builtinActionId) || !SAFE_ACTION_ID_RE.test(entry.builtinActionId))) {
      errors.push(`tools[${i}] (${entry.id}) invalid builtinActionId`);
      continue;
    }
    if ((entry.kind === 'builtin' || entry.kind === 'hybrid') && !entry.builtinActionId) {
      errors.push(`tools[${i}] (${entry.id}) kind "${entry.kind}" requires builtinActionId`);
      continue;
    }
    if (!Array.isArray(entry.exeNames)) {
      errors.push(`tools[${i}] (${entry.id}) exeNames must be an array`);
      continue;
    }
    let badExe = false;
    const cleanExeNames = [];
    for (const exe of entry.exeNames) {
      if (typeof exe !== 'string' || !SAFE_EXE_NAME_RE.test(exe.trim())) {
        errors.push(`tools[${i}] (${entry.id}) invalid exeName: ${String(exe)}`);
        badExe = true;
        break;
      }
      cleanExeNames.push(exe.trim());
    }
    if (badExe) continue;

    if (entry.kind === 'external' && cleanExeNames.length === 0) {
      errors.push(`tools[${i}] (${entry.id}) external tool requires at least one exeName`);
      continue;
    }
    if (entry.expectedPublisher !== null && !isNonEmptyString(entry.expectedPublisher)) {
      errors.push(`tools[${i}] (${entry.id}) invalid expectedPublisher`);
      continue;
    }
    if (entry.expectedSha256 !== null && (typeof entry.expectedSha256 !== 'string' || !SAFE_SHA256_RE.test(entry.expectedSha256.trim()))) {
      errors.push(`tools[${i}] (${entry.id}) invalid expectedSha256`);
      continue;
    }
    if (entry.sourceUrl !== null) {
      if (!isNonEmptyString(entry.sourceUrl) || !/^https:\/\//i.test(entry.sourceUrl.trim())) {
        errors.push(`tools[${i}] (${entry.id}) sourceUrl must be null or https:// URL`);
        continue;
      }
    }
    for (const field of ['license', 'redistributionPolicy', 'launchBehavior', 'verificationProcedure']) {
      if (!isNonEmptyString(entry[field])) {
        errors.push(`tools[${i}] (${entry.id}) missing ${field}`);
      }
    }
    if (
      !isNonEmptyString(entry.license) ||
      !isNonEmptyString(entry.redistributionPolicy) ||
      !isNonEmptyString(entry.launchBehavior) ||
      !isNonEmptyString(entry.verificationProcedure)
    ) {
      continue;
    }

    seen.add(entry.id);
    tools.push({
      id: entry.id,
      name: entry.name.trim(),
      kind: entry.kind,
      description: entry.description.trim(),
      builtinActionId: entry.builtinActionId,
      exeNames: cleanExeNames,
      expectedPublisher: entry.expectedPublisher ? entry.expectedPublisher.trim() : null,
      expectedSha256: entry.expectedSha256 ? entry.expectedSha256.trim().toLowerCase() : null,
      sourceUrl: entry.sourceUrl ? entry.sourceUrl.trim() : null,
      license: entry.license.trim(),
      redistributionPolicy: entry.redistributionPolicy.trim(),
      launchBehavior: entry.launchBehavior.trim(),
      verificationProcedure: entry.verificationProcedure.trim(),
    });
  }

  return {
    ok: errors.length === 0,
    schemaVersion: 1,
    tools,
    errors,
  };
}

function validateExecutablePath(candidatePath) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) {
    return { ok: false, path: '', reason: 'Executable path is empty' };
  }
  if (candidatePath.includes('\0')) {
    return { ok: false, path: '', reason: 'Executable path contains null byte' };
  }
  const trimmed = candidatePath.trim();
  if (/^(\\\\|\/\/)/.test(trimmed)) {
    return { ok: false, path: '', reason: 'UNC and device paths are not allowed' };
  }
  if (path.extname(trimmed).toLowerCase() !== '.exe') {
    return { ok: false, path: '', reason: 'Only .exe files are allowed' };
  }

  let resolved;
  try {
    resolved = path.resolve(trimmed);
  } catch (err) {
    return { ok: false, path: '', reason: `Invalid path: ${err.message}` };
  }

  if (/^(\\\\|\/\/)/.test(resolved) || path.extname(resolved).toLowerCase() !== '.exe') {
    return { ok: false, path: '', reason: 'Resolved executable path is not a local .exe' };
  }
  if (!fs.existsSync(resolved)) {
    return { ok: false, path: resolved, reason: 'Executable file not found' };
  }

  let canonical = resolved;
  try {
    canonical = fs.realpathSync(resolved);
  } catch (err) {
    return { ok: false, path: resolved, reason: `Cannot canonicalize executable path: ${err.message}` };
  }

  if (/^(\\\\|\/\/)/.test(canonical) || path.extname(canonical).toLowerCase() !== '.exe') {
    return { ok: false, path: canonical, reason: 'Canonical target must be a local .exe file' };
  }

  try {
    const st = fs.statSync(canonical);
    if (!st.isFile()) {
      return { ok: false, path: canonical, reason: 'Target path is not a regular file' };
    }
  } catch (err) {
    return { ok: false, path: canonical, reason: `Cannot stat executable path: ${err.message}` };
  }

  return { ok: true, path: canonical, reason: '' };
}

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', (err) => reject(err));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
  });
}

function parseSubjectAttributes(subject) {
  const attrs = {};
  if (typeof subject !== 'string' || !subject.trim()) return attrs;
  const parts = subject.match(/(?:[^,"]|"(?:\\.|[^"\\])*")+/g) || [];
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim().toUpperCase();
    let val = part.slice(idx + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1).replace(/\\"/g, '"');
    }
    if (!Object.prototype.hasOwnProperty.call(attrs, key)) {
      attrs[key] = [];
    }
    attrs[key].push(val);
  }
  return attrs;
}

function doesPublisherMatch(actualSubject, expectedPublisher) {
  if (!expectedPublisher) return true;
  if (typeof actualSubject !== 'string' || !actualSubject.trim()) return false;
  const expLower = expectedPublisher.trim().toLowerCase();
  const attrs = parseSubjectAttributes(actualSubject);
  const hasDn = Object.keys(attrs).length > 0;
  if (hasDn) {
    const cns = Array.isArray(attrs.CN) ? attrs.CN : [];
    const orgs = Array.isArray(attrs.O) ? attrs.O : [];
    return cns.concat(orgs).some((v) => String(v).toLowerCase().includes(expLower));
  }
  return actualSubject.toLowerCase().includes(expLower);
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function formatStamp(date = new Date()) {
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '_',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
    '_',
    pad(date.getMilliseconds(), 3),
  ].join('');
}

function sanitizeBuiltinParams(actionId, rawParams = {}) {
  const src = isPlainObject(rawParams) ? rawParams : {};
  if (actionId === 'diag_events_advanced') {
    const logName = ALLOWED_EVENT_LOGS.has(src.LogName || src.logName)
      ? (src.LogName || src.logName)
      : 'System';
    const rawLevel = typeof (src.Level || src.level) === 'string'
      ? (src.Level || src.level)
      : 'Error,Warning';
    const levelTokens = rawLevel
      .split(',')
      .map((s) => s.trim())
      .filter((s) => ALLOWED_EVENT_LEVELS.has(s));
    const level = levelTokens.length > 0 ? Array.from(new Set(levelTokens)).join(',') : 'Error,Warning';
    const hours = clampInt(src.Hours !== undefined ? src.Hours : src.hours, 1, 720, 72);
    const limit = clampInt(src.Limit !== undefined ? src.Limit : src.limit, 1, 500, 100);
    const eventId = clampInt(src.EventId !== undefined ? src.EventId : src.eventId, 0, 999999, 0);
    const rawProvider = typeof (src.Provider !== undefined ? src.Provider : src.provider) === 'string'
      ? String(src.Provider !== undefined ? src.Provider : src.provider).replace(/\0/g, '').trim()
      : '';
    const provider = rawProvider.slice(0, 200);
    const actionParams = {
      LogName: logName,
      Level: level,
      Hours: hours,
      Provider: provider,
      EventId: eventId,
      Limit: limit,
    };
    const scriptArgs = [
      '-LogName', logName,
      '-Level', level,
      '-Hours', String(hours),
      '-Provider', provider,
      '-EventId', String(eventId),
      '-Limit', String(limit),
    ];
    return { actionParams, scriptArgs };
  }

  if (actionId === 'diag_ram_analysis') {
    const topCount = clampInt(src.TopCount !== undefined ? src.TopCount : src.topCount, 5, 100, 25);
    return {
      actionParams: { TopCount: topCount },
      scriptArgs: ['-TopCount', String(topCount)],
    };
  }

  if (actionId === 'net_connections') {
    const stateFilter = ALLOWED_NET_STATES.has(src.StateFilter || src.stateFilter)
      ? (src.StateFilter || src.stateFilter)
      : 'All';
    const limit = clampInt(src.Limit !== undefined ? src.Limit : src.limit, 10, 1000, 250);
    return {
      actionParams: { StateFilter: stateFilter, Limit: limit },
      scriptArgs: ['-StateFilter', stateFilter, '-Limit', String(limit)],
    };
  }

  if (actionId === 'internals_autoruns') {
    return {
      actionParams: { ItemId: '', Operation: 'List' },
      scriptArgs: ['-Mode', 'Preview', '-Operation', 'List'],
    };
  }

  return { actionParams: {}, scriptArgs: [] };
}

class IntegrationsEngine {
  constructor(engine = {}) {
    this.engine = engine || {};
  }

  _getToolkitRoot() {
    return this.engine.toolkitRoot || process.cwd();
  }

  _getExternalRoot() {
    return this.engine.externalRoot || this.engine.writableRoot || process.cwd();
  }

  _getWritableRoot() {
    return this.engine.writableRoot || process.cwd();
  }

  _getPsPath() {
    return this.engine.psPath || 'powershell.exe';
  }

  _getSearchDirs() {
    const ext = this._getExternalRoot();
    return [
      path.join(ext, 'portable', 'sysinternals'),
      path.join(ext, 'portable'),
    ];
  }

  _getCatalogPath() {
    return path.join(this._getToolkitRoot(), 'catalog', 'integrations.json');
  }

  loadCatalog() {
    const filePath = this._getCatalogPath();
    try {
      if (!fs.existsSync(filePath)) {
        return { ok: false, schemaVersion: 1, tools: [], errors: [`Catalog not found: ${filePath}`] };
      }
      const rawText = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(rawText);
      return validateIntegrationsCatalog(parsed);
    } catch (err) {
      return {
        ok: false,
        schemaVersion: 1,
        tools: [],
        errors: [redactSensitiveText(err && err.message ? err.message : 'Failed to load integrations catalog')],
      };
    }
  }

  _findTool(toolId) {
    if (typeof toolId !== 'string' || !SAFE_TOOL_ID_RE.test(toolId)) return null;
    const cat = this.loadCatalog();
    return cat.tools.find((t) => t.id === toolId) || null;
  }

  _findInstalledToolPath(tool) {
    if (!tool || !Array.isArray(tool.exeNames) || tool.exeNames.length === 0) return null;
    const dirs = this._getSearchDirs();
    for (const dir of dirs) {
      for (const exeName of tool.exeNames) {
        const candidate = path.join(dir, exeName);
        const check = validateExecutablePath(candidate);
        if (check.ok) {
          return check.path;
        }
      }
    }
    return null;
  }

  listTools() {
    const cat = this.loadCatalog();
    const tools = cat.tools.map((tool) => {
      const installedPath = this._findInstalledToolPath(tool);
      const present = Boolean(installedPath);
      const trustState = present
        ? 'Unverified'
        : (tool.kind === 'builtin' ? 'Builtin' : 'NotInstalled');
      return {
        ...tool,
        installedPath,
        present,
        trustState,
      };
    });
    return {
      ok: cat.ok,
      schemaVersion: cat.schemaVersion,
      searchDirs: this._getSearchDirs(),
      tools,
      errors: cat.errors,
    };
  }

  async verifyTool(toolId, customPath = '') {
    const tool = this._findTool(toolId);
    if (!tool) {
      return {
        ok: false,
        verified: false,
        trustState: 'Invalid',
        publisher: '',
        publisherMatched: false,
        sha256: '',
        path: '',
        signatureStatus: 'Unknown',
        reason: `Unknown integration tool id: ${String(toolId)}`,
      };
    }

    const candidate = isNonEmptyString(customPath) ? customPath : this._findInstalledToolPath(tool);
    if (!candidate) {
      return {
        ok: false,
        verified: false,
        trustState: 'Unknown',
        publisher: '',
        publisherMatched: false,
        sha256: '',
        path: '',
        signatureStatus: 'Unknown',
        reason: 'Executable not found in portable directories or custom path',
      };
    }

    const pathCheck = validateExecutablePath(candidate);
    if (!pathCheck.ok) {
      return {
        ok: false,
        verified: false,
        trustState: 'Invalid',
        publisher: '',
        publisherMatched: false,
        sha256: '',
        path: pathCheck.path,
        signatureStatus: 'Unknown',
        reason: pathCheck.reason,
      };
    }

    let sha256 = '';
    try {
      sha256 = await computeFileSha256(pathCheck.path);
    } catch (err) {
      return {
        ok: false,
        verified: false,
        trustState: 'Invalid',
        publisher: '',
        publisherMatched: false,
        sha256: '',
        path: pathCheck.path,
        signatureStatus: 'Unknown',
        reason: `Failed to compute SHA-256: ${redactSensitiveText(err.message)}`,
      };
    }

    const signatureInfo = await inspectAuthenticodeSignature(pathCheck.path, this._getPsPath());
    const trust = classifyInstallerTrust({
      expectedSha256: tool.expectedSha256,
      actualSha256: sha256,
      signatureInfo,
    });

    const publisher = trust.publisher || signatureInfo.publisher || '';
    const publisherMatched = doesPublisherMatch(publisher, tool.expectedPublisher);
    const sigValid = signatureInfo.status === 'Valid';

    let verified = false;
    let trustState = trust.trustState;
    let reason = trust.reason;

    if (trust.trustState === 'Invalid') {
      verified = false;
    } else if (!sigValid) {
      verified = false;
      trustState = signatureInfo.status === 'NotSigned' ? 'Unknown' : (trustState === 'Unknown' ? 'Unknown' : 'Invalid');
      reason = signatureInfo.statusMessage
        ? `Authenticode signature is ${signatureInfo.status}: ${redactSensitiveText(signatureInfo.statusMessage)}`
        : `Authenticode signature is ${signatureInfo.status || 'Unknown'}`;
    } else if (!publisherMatched) {
      verified = false;
      trustState = 'Invalid';
      reason = `Publisher mismatch: expected "${tool.expectedPublisher}"`;
    } else {
      verified = true;
      trustState = trust.trustState === 'Verified' ? 'Verified' : 'Signed';
      reason = tool.expectedPublisher
        ? `Valid Authenticode signature matched expected publisher (${tool.expectedPublisher})`
        : 'Valid Authenticode signature';
    }

    return {
      ok: verified,
      verified,
      trustState,
      publisher,
      publisherMatched,
      sha256,
      path: pathCheck.path,
      signatureStatus: signatureInfo.status,
      reason,
    };
  }

  async runBuiltin(toolId, params = {}) {
    const tool = this._findTool(toolId);
    if (!tool) {
      return {
        ok: false,
        id: String(toolId || ''),
        status: 'error',
        summary: `Unknown integration tool id: ${String(toolId)}`,
        data: { badArgs: true },
        messages: [],
      };
    }

    if (!tool.builtinActionId || !Object.prototype.hasOwnProperty.call(BUILTIN_SCRIPTS, tool.builtinActionId)) {
      return {
        ok: false,
        id: tool.id,
        status: 'unsupported',
        summary: `${tool.name} has no built-in diagnostic equivalent`,
        data: {},
        messages: ['Install the verified external binary to use this tool.'],
      };
    }

    const actionId = tool.builtinActionId;
    const scriptName = BUILTIN_SCRIPTS[actionId];
    const { actionParams, scriptArgs } = sanitizeBuiltinParams(actionId, params);

    // Special read-only safety rule: process_explorer lists processes without invoking process control mutations.
    if (tool.id === 'process_explorer') {
      if (typeof this.engine.runScript !== 'function') {
        return {
          ok: false,
          id: tool.id,
          status: 'error',
          summary: 'Script runner is unavailable',
          data: {},
          messages: [],
        };
      }
      const res = await this.engine.runScript('sys_processes.ps1', [], 60000);
      return redactObject({ ...res, toolId: tool.id, actionId, mode: 'ReadOnlyList' });
    }

    if (typeof this.engine.runAction === 'function') {
      const actionRes = await this.engine.runAction(actionId, 'Preview', actionParams);
      const isMissing = actionRes && actionRes.data && actionRes.data.badArgs && String(actionRes.summary || '').includes('Unknown action');
      if (!isMissing) {
        return redactObject({ ...actionRes, toolId: tool.id, actionId });
      }
    }

    if (typeof this.engine.runScript === 'function') {
      const scriptRes = await this.engine.runScript(scriptName, scriptArgs, 60000);
      return redactObject({ ...scriptRes, toolId: tool.id, actionId });
    }

    return {
      ok: false,
      id: tool.id,
      status: 'error',
      summary: 'No engine execution runner available for built-in diagnostic',
      data: {},
      messages: [],
    };
  }

  async launchExternal(toolId, customPath = '') {
    const ver = await this.verifyTool(toolId, customPath);
    if (!ver.verified) {
      return {
        ok: false,
        blocked: true,
        launched: false,
        toolId: String(toolId || ''),
        trustState: ver.trustState,
        publisher: ver.publisher,
        sha256: ver.sha256,
        path: ver.path,
        reason: ver.reason,
      };
    }

    const finalCheck = validateExecutablePath(ver.path);
    if (!finalCheck.ok) {
      return {
        ok: false,
        blocked: true,
        launched: false,
        toolId: String(toolId || ''),
        trustState: 'Invalid',
        publisher: ver.publisher,
        sha256: ver.sha256,
        path: ver.path,
        reason: finalCheck.reason,
      };
    }

    try {
      const child = spawn(finalCheck.path, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        shell: false,
      });
      child.on('error', () => {});
      child.unref();
      return {
        ok: true,
        blocked: false,
        launched: true,
        pid: typeof child.pid === 'number' ? child.pid : null,
        toolId: String(toolId || ''),
        path: finalCheck.path,
        trustState: ver.trustState,
        publisher: ver.publisher,
        sha256: ver.sha256,
        reason: ver.reason,
      };
    } catch (err) {
      return {
        ok: false,
        blocked: false,
        launched: false,
        toolId: String(toolId || ''),
        path: finalCheck.path,
        trustState: ver.trustState,
        publisher: ver.publisher,
        sha256: ver.sha256,
        reason: `Launch failed: ${redactSensitiveText(err && err.message ? err.message : 'Unknown error')}`,
      };
    }
  }

  attachToMachineHistory(machineId, toolResult) {
    if (!isPlainObject(toolResult)) {
      throw new Error('toolResult must be a plain object');
    }

    const rawTool = String(toolResult.toolId || toolResult.id || 'diagnostic');
    const safeTool = rawTool.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'diagnostic';
    const now = new Date();
    const ts = formatStamp(now);
    const reportsDir = path.resolve(this._getWritableRoot(), 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });

    const fileName = `adv_diag_${safeTool}_${ts}.json`;
    const reportPath = path.resolve(reportsDir, fileName);
    const rel = path.relative(reportsDir, reportPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Report path traversal blocked');
    }

    const payload = redactObject({
      schemaVersion: 1,
      attachedAt: now.toISOString(),
      machineId: typeof machineId === 'string' ? machineId.trim() : '',
      toolId: safeTool,
      result: toolResult,
    });

    const json = JSON.stringify(payload, null, 2);
    const tmpPath = `${reportPath}.tmp`;
    try {
      fs.writeFileSync(tmpPath, json, 'utf8');
      fs.renameSync(tmpPath, reportPath);
    } catch (_) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      fs.writeFileSync(reportPath, json, 'utf8');
    }

    let maintenanceAttached = false;
    let maintenanceRecord = null;
    let maintenanceError = '';

    if (
      typeof machineId === 'string' &&
      machineId.trim() &&
      this.engine &&
      this.engine.assets &&
      typeof this.engine.assets.addMaintenanceRecord === 'function'
    ) {
      const cleanMachineId = machineId.trim();
      const summary = redactSensitiveText(toolResult.summary || `Advanced diagnostic: ${safeTool}`);
      const statusTxt = String(toolResult.status || 'unknown');
      const reportRef = {
        kind: 'adv_diag',
        path: reportPath,
        label: fileName,
        timestamp: now.toISOString(),
      };
      try {
        maintenanceRecord = this.engine.assets.addMaintenanceRecord(cleanMachineId, {
          timestamp: now.toISOString(),
          symptom: `Advanced diagnostic (${safeTool})`,
          findings: `[${statusTxt}] ${summary}`,
          actionsPerformed: [`Ran ${safeTool}`],
          notes: `Attached redacted JSON diagnostic report: ${fileName}`,
          attachedReports: [reportRef],
        });
        maintenanceAttached = true;
      } catch (err) {
        maintenanceError = redactSensitiveText(err && err.message ? err.message : 'Failed to append maintenance record');
      }

      if (maintenanceAttached && typeof this.engine.assets.linkReportToAsset === 'function') {
        try {
          this.engine.assets.linkReportToAsset(cleanMachineId, reportRef);
        } catch (_) {}
      }
    }

    return {
      ok: true,
      reportPath,
      fileName,
      machineId: typeof machineId === 'string' ? machineId.trim() : '',
      maintenanceAttached,
      maintenanceRecord,
      maintenanceError,
    };
  }
}

module.exports = {
  IntegrationsEngine,
  validateIntegrationsCatalog,
};
