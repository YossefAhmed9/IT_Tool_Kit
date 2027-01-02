'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { classifyInstallerTrust, inspectAuthenticodeSignature } = require('./security-utils');

const THIRD_PARTY_SAFETY_WARNING =
  'Third-party package managers (Chocolatey / Scoop) execute community-maintained install scripts from external repositories outside WinGet. ' +
  'Review package manifests and publisher trust before enabling or installing.';

const SAFE_PKG_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.\-_+]{1,120}$/;
const SAFE_VERSION_RE = /^[A-Za-z0-9.\-_+]{1,64}$/;
const SAFE_TASK_NAME_RE = /^[A-Za-z0-9_-]{3,64}$/;
const PROHIBITED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const OPTIONAL_SOURCE_IDS = new Set(['choco', 'scoop']);
const ALLOWED_SOURCES = new Set(['winget', 'msstore', 'choco', 'scoop', 'local']);
const ALLOWED_OPERATIONS = new Set(['Install', 'Upgrade', 'Uninstall', 'Rollback']);
const ALLOWED_MODES = new Set(['Preview', 'Apply', 'Undo']);
const ALLOWED_SCHEDULE_OPS = new Set(['Status', 'Enable', 'Disable']);
const ALLOWED_SCHEDULES = new Set(['Daily', 'Weekly']);
const ALLOWED_BIOS_OPERATIONS = new Set([
  'Inspect',
  'CheckWindowsUpdates',
  'InspectPackage',
  'LaunchCpuBiosUpdater',
  'RebootToUefi',
  'BackupGpuVbios',
  'LaunchGpuBiosUpdater',
  'OpenWindowsUpdate',
]);
const DANGEROUS_BIOS_OPERATIONS = new Set([
  'LaunchCpuBiosUpdater',
  'RebootToUefi',
  'LaunchGpuBiosUpdater',
]);
const ALLOWED_BIOS_MODES = new Set(['Preview', 'Apply']);
const SAFE_GPU_FLASHER_RE = /^(nvflash64?|amdvbflash|atiflash)\.exe$/i;
const BIOS_CTRL_CHAR_RE = /[\x00-\x1F\x7F]/;
const BIOS_TRAVERSAL_RE = /(^|[\\/])\.\.([\\/]|$)/;
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_IMPORT_PACKAGES = 5000;

function isSafeBiosFilePath(raw) {
  if (typeof raw !== 'string') return false;
  if (BIOS_CTRL_CHAR_RE.test(raw)) return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return false;
  if (/^(\\\\|\/\/)/.test(trimmed)) return false;
  if (BIOS_TRAVERSAL_RE.test(trimmed)) return false;
  return true;
}

const DEFAULT_POLICY = Object.freeze({
  excludedIds: [],
  pinnedVersions: {},
  enabledOptionalSources: [],
  cacheEnabled: true,
  maxCacheMb: 2048,
});

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isSafePackageId(id) {
  return typeof id === 'string' && !PROHIBITED_KEYS.has(id) && SAFE_PKG_ID_RE.test(id);
}

function isSafeVersion(ver) {
  return typeof ver === 'string' && !PROHIBITED_KEYS.has(ver) && SAFE_VERSION_RE.test(ver);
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

function clonePolicy(policy) {
  const src = isPlainObject(policy) ? policy : DEFAULT_POLICY;
  const pinnedVersions = {};
  if (isPlainObject(src.pinnedVersions)) {
    for (const [k, v] of Object.entries(src.pinnedVersions)) {
      if (isSafePackageId(k) && isSafeVersion(v)) {
        pinnedVersions[k] = v;
      }
    }
  }
  return {
    excludedIds: Array.isArray(src.excludedIds)
      ? Array.from(new Set(src.excludedIds.filter((id) => isSafePackageId(id))))
      : [],
    pinnedVersions,
    enabledOptionalSources: Array.isArray(src.enabledOptionalSources)
      ? Array.from(new Set(src.enabledOptionalSources.filter((s) => OPTIONAL_SOURCE_IDS.has(s))))
      : [],
    cacheEnabled: typeof src.cacheEnabled === 'boolean' ? src.cacheEnabled : true,
    maxCacheMb: (typeof src.maxCacheMb === 'number' && Number.isFinite(src.maxCacheMb) && src.maxCacheMb >= 64 && src.maxCacheMb <= 102400)
      ? Math.round(src.maxCacheMb)
      : 2048,
  };
}

function validatePolicyInput(raw, { strict = false } = {}) {
  const errors = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['policy must be a plain object'] };
  }
  if (hasUnsafeKeyDeep(raw)) {
    return { ok: false, errors: ['policy contains prohibited prototype key'] };
  }

  const out = {};
  const allowedKeys = new Set(['excludedIds', 'pinnedVersions', 'enabledOptionalSources', 'cacheEnabled', 'maxCacheMb']);
  if (strict) {
    for (const key of Object.keys(raw)) {
      if (!allowedKeys.has(key)) {
        errors.push(`Unknown policy field: ${key}`);
      }
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'excludedIds')) {
    if (!Array.isArray(raw.excludedIds)) {
      errors.push('excludedIds must be an array');
    } else {
      const ids = [];
      for (const id of raw.excludedIds) {
        if (!isSafePackageId(id)) {
          errors.push(`Invalid package ID in excludedIds: ${String(id)}`);
        } else if (!ids.includes(id)) {
          ids.push(id);
        }
      }
      out.excludedIds = ids;
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'pinnedVersions')) {
    if (!isPlainObject(raw.pinnedVersions)) {
      errors.push('pinnedVersions must be an object');
    } else {
      const pins = {};
      for (const key of Object.keys(raw.pinnedVersions)) {
        if (!isSafePackageId(key)) {
          errors.push(`Invalid package ID in pinnedVersions: ${key}`);
          continue;
        }
        const ver = raw.pinnedVersions[key];
        if (ver === null && !strict) {
          pins[key] = null;
        } else if (!isSafeVersion(ver)) {
          errors.push(`Invalid pinned version for ${key}: ${String(ver)}`);
        } else {
          pins[key] = ver;
        }
      }
      out.pinnedVersions = pins;
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'enabledOptionalSources')) {
    if (!Array.isArray(raw.enabledOptionalSources)) {
      errors.push('enabledOptionalSources must be an array');
    } else {
      const sources = [];
      for (const s of raw.enabledOptionalSources) {
        const norm = typeof s === 'string' ? s.trim().toLowerCase() : '';
        if (!OPTIONAL_SOURCE_IDS.has(norm)) {
          errors.push(`Invalid optional source: ${String(s)} (allowed: choco, scoop)`);
        } else if (!sources.includes(norm)) {
          sources.push(norm);
        }
      }
      out.enabledOptionalSources = sources;
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'cacheEnabled')) {
    if (typeof raw.cacheEnabled !== 'boolean') {
      errors.push('cacheEnabled must be a boolean');
    } else {
      out.cacheEnabled = raw.cacheEnabled;
    }
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'maxCacheMb')) {
    if (typeof raw.maxCacheMb !== 'number' || !Number.isFinite(raw.maxCacheMb) || raw.maxCacheMb < 64 || raw.maxCacheMb > 102400) {
      errors.push('maxCacheMb must be a number between 64 and 102400');
    } else {
      out.maxCacheMb = Math.round(raw.maxCacheMb);
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: out };
}

function validatePackageListImport(jsonText) {
  if (typeof jsonText !== 'string' || !jsonText.trim()) {
    return { ok: false, errors: ['Import payload must be a non-empty JSON string'] };
  }
  if (Buffer.byteLength(jsonText, 'utf8') > MAX_IMPORT_BYTES) {
    return { ok: false, errors: ['Import payload exceeds maximum allowed size (2 MB)'] };
  }

  let parsed;
  let unsafeKeyFound = '';
  try {
    parsed = JSON.parse(jsonText, (key, value) => {
      if (PROHIBITED_KEYS.has(key)) {
        unsafeKeyFound = key;
        throw new Error(`Prohibited key "${key}" detected in import payload`);
      }
      return value;
    });
  } catch (err) {
    const msg = unsafeKeyFound
      ? `Prohibited key "${unsafeKeyFound}" detected in import payload`
      : `Invalid JSON: ${err.message}`;
    return { ok: false, errors: [msg] };
  }

  const errors = [];
  if (!isPlainObject(parsed)) {
    return { ok: false, errors: ['Import root must be a JSON object'] };
  }
  if (parsed.schemaVersion !== 1) {
    errors.push(`Unsupported schemaVersion: ${String(parsed.schemaVersion)} (expected 1)`);
  }

  let validatedPolicy = {};
  if (Object.prototype.hasOwnProperty.call(parsed, 'policy')) {
    const polRes = validatePolicyInput(parsed.policy, { strict: true });
    if (!polRes.ok) {
      errors.push(...polRes.errors);
    } else {
      validatedPolicy = polRes.value;
    }
  }

  const packages = [];
  if (!Array.isArray(parsed.packages)) {
    errors.push('packages must be an array');
  } else if (parsed.packages.length > MAX_IMPORT_PACKAGES) {
    errors.push(`packages exceeds maximum count (${MAX_IMPORT_PACKAGES})`);
  } else {
    for (let i = 0; i < parsed.packages.length; i++) {
      const item = parsed.packages[i];
      if (!isPlainObject(item)) {
        errors.push(`packages[${i}] must be an object`);
        continue;
      }
      const id = item.id !== undefined ? item.id : item.packageId;
      if (!isSafePackageId(id)) {
        errors.push(`packages[${i}].id is invalid: ${String(id)}`);
        continue;
      }
      const source = item.source === undefined || item.source === null || item.source === ''
        ? 'winget'
        : String(item.source).trim().toLowerCase();
      if (!ALLOWED_SOURCES.has(source)) {
        errors.push(`packages[${i}].source is invalid: ${String(item.source)}`);
        continue;
      }
      let pinnedVersion = null;
      if (item.pinnedVersion !== undefined && item.pinnedVersion !== null && item.pinnedVersion !== '') {
        if (!isSafeVersion(item.pinnedVersion)) {
          errors.push(`packages[${i}].pinnedVersion is invalid: ${String(item.pinnedVersion)}`);
          continue;
        }
        pinnedVersion = item.pinnedVersion;
      }
      let version = '';
      if (item.version !== undefined && item.version !== null && item.version !== '') {
        if (!isSafeVersion(item.version)) {
          errors.push(`packages[${i}].version is invalid: ${String(item.version)}`);
          continue;
        }
        version = item.version;
      }
      if (item.excluded !== undefined && typeof item.excluded !== 'boolean') {
        errors.push(`packages[${i}].excluded must be a boolean`);
        continue;
      }

      packages.push({
        id,
        name: typeof item.name === 'string' ? item.name.slice(0, 200) : id,
        version,
        source,
        excluded: Boolean(item.excluded),
        pinnedVersion,
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    errors: [],
    data: {
      schemaVersion: 1,
      exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null,
      policy: validatedPolicy,
      packages,
    },
  };
}

function safeReadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const text = `${JSON.stringify(data, null, 2)}\n`;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, text, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (_) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (__) {}
    fs.writeFileSync(filePath, text, 'utf8');
  }
}

function computeFileSha256Async(filePath) {
  return new Promise((resolve) => {
    try {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', () => resolve(''));
    } catch (_) {
      resolve('');
    }
  });
}

function normalizeName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\b(x64|x86|64-bit|32-bit|lts|community|edition|for windows)\b/g, ' ')
    .replace(/\bv?\d+(?:\.\d+)+\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function bigramDice(a, b) {
  const s1 = normalizeName(a).replace(/\s+/g, '');
  const s2 = normalizeName(b).replace(/\s+/g, '');
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return 0;
  const counts = new Map();
  for (let i = 0; i < s1.length - 1; i++) {
    const bg = s1.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) || 0) + 1);
  }
  let hits = 0;
  for (let i = 0; i < s2.length - 1; i++) {
    const bg = s2.slice(i, i + 2);
    const n = counts.get(bg) || 0;
    if (n > 0) {
      hits++;
      counts.set(bg, n - 1);
    }
  }
  return (2 * hits) / ((s1.length - 1) + (s2.length - 1));
}

function isStrictlyInside(candidate, root) {
  const rel = path.relative(path.resolve(root).toLowerCase(), path.resolve(candidate).toLowerCase());
  return Boolean(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !rel.startsWith('../') && !path.isAbsolute(rel);
}

class PackageSourceAdapter {
  constructor({ id, name, kind, thirdParty = false, warning = '' }) {
    this.id = id;
    this.name = name;
    this.kind = kind;
    this.thirdParty = Boolean(thirdParty);
    this.warning = String(warning || '');
  }

  async isAvailable() {
    return { available: false, version: '', path: '' };
  }

  async listPackages() {
    return [];
  }

  async listUpdates() {
    return [];
  }

  async applyOperation(_req) {
    return {
      status: 'unsupported',
      summary: `Operation is not implemented for adapter "${this.id}".`,
      data: { source: this.id },
      messages: [],
      warning: this.warning,
    };
  }

  getDescriptor(probe = {}, { enabled = true } = {}) {
    return {
      id: this.id,
      name: this.name,
      kind: this.kind,
      thirdParty: this.thirdParty,
      warning: this.warning,
      available: Boolean(probe.available),
      version: typeof probe.version === 'string' ? probe.version : '',
      path: typeof probe.path === 'string' ? probe.path : '',
      enabled: Boolean(enabled),
    };
  }
}

class LocalCatalogAdapter extends PackageSourceAdapter {
  constructor(engine, { cacheIndexPath } = {}) {
    super({
      id: 'local',
      name: 'Local Catalog & Package Cache',
      kind: 'local',
      thirdParty: false,
      warning: '',
    });
    this.engine = engine;
    this.cacheIndexPath = cacheIndexPath || path.join(engine.writableRoot, 'cache', 'packages', 'index.json');
  }

  _loadCatalogApps() {
    if (typeof this.engine.loadCatalog === 'function') {
      try {
        const cat = this.engine.loadCatalog();
        if (cat && Array.isArray(cat.apps)) return cat.apps;
      } catch (_) {}
    }
    const appsPath = path.join(this.engine.toolkitRoot || process.cwd(), 'catalog', 'apps.json');
    const raw = safeReadJson(appsPath, { apps: [] });
    return Array.isArray(raw && raw.apps) ? raw.apps : [];
  }

  _findLocalFiles() {
    const found = new Map();
    const roots = [this.engine.externalRoot, this.engine.toolkitRoot].filter(Boolean);
    const seenRoots = new Set();

    const scanDir = (dir, method, exts) => {
      if (!fs.existsSync(dir)) return;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (_) {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isFile() && exts.includes(path.extname(entry.name).toLowerCase())) {
          const key = path.basename(entry.name, path.extname(entry.name)).toLowerCase();
          if (!found.has(key)) found.set(key, { file: full, method });
        } else if (entry.isDirectory()) {
          let subEntries = [];
          try {
            subEntries = fs.readdirSync(full, { withFileTypes: true });
          } catch (_) {
            continue;
          }
          for (const sub of subEntries) {
            const subFull = path.join(full, sub.name);
            if (sub.isFile() && exts.includes(path.extname(sub.name).toLowerCase())) {
              const key = entry.name.toLowerCase();
              if (!found.has(key)) found.set(key, { file: subFull, method });
              break;
            }
          }
        }
      }
    };

    for (const r of roots) {
      const norm = path.resolve(r).toLowerCase();
      if (seenRoots.has(norm)) continue;
      seenRoots.add(norm);
      scanDir(path.join(r, 'installers'), 'offline', ['.exe', '.msi']);
      scanDir(path.join(r, 'portable'), 'portable', ['.zip']);
    }
    return found;
  }

  _loadCacheById() {
    const idx = safeReadJson(this.cacheIndexPath, { entries: [] });
    const map = new Map();
    if (idx && Array.isArray(idx.entries)) {
      for (const entry of idx.entries) {
        if (entry && isSafePackageId(entry.packageId)) {
          map.set(entry.packageId.toLowerCase(), entry);
        }
      }
    }
    return map;
  }

  async isAvailable() {
    const appsPath = path.join(this.engine.toolkitRoot || process.cwd(), 'catalog', 'apps.json');
    return {
      available: fs.existsSync(appsPath) || typeof this.engine.loadCatalog === 'function',
      version: '1.0',
      path: appsPath,
    };
  }

  async listPackages(opts = {}) {
    const apps = this._loadCatalogApps();
    const localFiles = this._findLocalFiles();
    const cacheById = this._loadCacheById();
    const cacheDir = path.dirname(this.cacheIndexPath);
    const out = [];

    for (const app of apps) {
      if (!app || !app.id) continue;
      const detect = isPlainObject(app.detect) ? app.detect : {};
      const wingetInstaller = Array.isArray(app.installers)
        ? app.installers.find((x) => x && x.method === 'winget' && x.wingetId)
        : null;
      const wingetId = detect.wingetId || (wingetInstaller && wingetInstaller.wingetId) || null;
      const offlineInstaller = Array.isArray(app.installers)
        ? app.installers.find((x) => x && (x.method === 'offline' || x.method === 'portable') && x.file)
        : null;

      let filePath = offlineInstaller ? offlineInstaller.file : '';
      let expectedSha256 = (offlineInstaller && typeof offlineInstaller.sha256 === 'string') ? offlineInstaller.sha256 : '';
      if (!filePath) {
        const discovered = localFiles.get(String(app.id).toLowerCase());
        if (discovered) filePath = discovered.file;
      }

      if (!filePath && wingetId) {
        const cached = cacheById.get(String(wingetId).toLowerCase());
        if (cached && cached.relativePath) {
          const candidate = path.resolve(cacheDir, cached.relativePath);
          if (isStrictlyInside(candidate, cacheDir) && fs.existsSync(candidate)) {
            filePath = candidate;
            if (typeof cached.sha256 === 'string') expectedSha256 = cached.sha256;
          }
        }
      }

      let actualSha256 = '';
      let trust = { trustState: 'Unknown', publisher: app.publisher || '', reason: 'No local installer file' };
      if (filePath && fs.existsSync(filePath)) {
        actualSha256 = await computeFileSha256Async(filePath);
        let signatureInfo = null;
        if (opts.inspectSignatures) {
          signatureInfo = await inspectAuthenticodeSignature(filePath);
        }
        trust = classifyInstallerTrust({ expectedSha256, actualSha256, signatureInfo });
      }

      out.push({
        id: wingetId || app.id,
        catalogId: app.id,
        wingetId,
        name: app.name || app.id,
        category: app.category || '',
        publisher: trust.publisher || app.publisher || 'Unknown',
        source: 'local',
        localFile: filePath || null,
        sha256: actualSha256 || null,
        trustState: trust.trustState,
        trustReason: trust.reason,
      });
    }

    return out;
  }

  async listUpdates() {
    return [];
  }

  async applyOperation(_req) {
    return {
      status: 'unsupported',
      summary: 'Local catalog entries are deployed via the Software Library installer.',
      data: { source: this.id },
      messages: [],
    };
  }
}

class WinGetAdapter extends PackageSourceAdapter {
  constructor(engine, { runner } = {}) {
    super({
      id: 'winget',
      name: 'Windows Package Manager (WinGet)',
      kind: 'winget',
      thirdParty: false,
      warning: '',
    });
    this.engine = engine;
    this.runner = typeof runner === 'function' ? runner : null;
  }

  async _invoke(mode, params) {
    if (this.runner) {
      return this.runner('pkg_winget', mode, params);
    }
    if (typeof this.engine.runAction !== 'function') {
      return {
        status: 'unsupported',
        summary: 'ToolkitEngine.runAction is unavailable.',
        data: {},
        messages: [],
      };
    }
    return this.engine.runAction('pkg_winget', mode, params);
  }

  async isAvailable() {
    try {
      const res = await this._invoke('Apply', { Operation: 'DetectSources' });
      const sources = (res && res.data && Array.isArray(res.data.sources)) ? res.data.sources : [];
      const wg = sources.find((s) => s && s.id === 'winget');
      if (wg) {
        return {
          available: Boolean(wg.available),
          version: typeof wg.version === 'string' ? wg.version : '',
          path: typeof wg.path === 'string' ? wg.path : '',
        };
      }
    } catch (_) {}
    return { available: false, version: '', path: '' };
  }

  async listPackagesRaw() {
    return this._invoke('Apply', { Operation: 'ListInstalled' });
  }

  async listPackages() {
    const res = await this.listPackagesRaw();
    return (res && res.data && Array.isArray(res.data.packages)) ? res.data.packages : [];
  }

  async listUpdatesRaw() {
    return this._invoke('Apply', { Operation: 'ListUpdates' });
  }

  async listUpdates() {
    const res = await this.listUpdatesRaw();
    return (res && res.data && Array.isArray(res.data.packages)) ? res.data.packages : [];
  }

  async applyOperation(req) {
    const params = {
      Operation: req.operation,
      PackageId: req.packageId,
      Version: req.version || '',
      Source: req.source || 'winget',
      Silent: req.silent !== false,
      DownloadOnly: Boolean(req.downloadOnly),
    };
    if (req.downloadOnly && req.cacheDir) {
      params.CacheDir = req.cacheDir;
    }
    return this._invoke(req.mode || 'Apply', params);
  }
}

class OptionalThirdPartyAdapter extends PackageSourceAdapter {
  constructor(engine, { id, name, runner } = {}) {
    super({
      id,
      name,
      kind: id,
      thirdParty: true,
      warning: THIRD_PARTY_SAFETY_WARNING,
    });
    this.engine = engine;
    this.runner = typeof runner === 'function' ? runner : null;
  }

  async isAvailable(detectedSources = null) {
    let sources = detectedSources;
    if (!Array.isArray(sources)) {
      try {
        const res = this.runner
          ? await this.runner('pkg_winget', 'Apply', { Operation: 'DetectSources' })
          : await this.engine.runAction('pkg_winget', 'Apply', { Operation: 'DetectSources' });
        sources = (res && res.data && Array.isArray(res.data.sources)) ? res.data.sources : [];
      } catch (_) {
        sources = [];
      }
    }
    const found = sources.find((s) => s && s.id === this.id);
    return found
      ? { available: Boolean(found.available), version: found.version || '', path: found.path || '' }
      : { available: false, version: '', path: '' };
  }

  async listPackages() {
    return [];
  }

  async listUpdates() {
    return [];
  }

  async applyOperation(req = {}) {
    const enabled = Boolean(req.enabledByPolicy);
    if (!enabled) {
      return {
        status: 'unsupported',
        summary: `${this.name} is disabled by policy. Opt in via enabledOptionalSources after reviewing third-party safety warnings.`,
        data: { source: this.id, thirdParty: true, enabledByPolicy: false },
        messages: [THIRD_PARTY_SAFETY_WARNING],
        warning: THIRD_PARTY_SAFETY_WARNING,
      };
    }
    return {
      status: 'unsupported',
      summary: `${this.name} is detect-only in this release; execute packages manually after reviewing community scripts.`,
      data: { source: this.id, thirdParty: true, enabledByPolicy: true },
      messages: [THIRD_PARTY_SAFETY_WARNING],
      warning: THIRD_PARTY_SAFETY_WARNING,
    };
  }
}

class ChocolateyAdapter extends OptionalThirdPartyAdapter {
  constructor(engine, { runner } = {}) {
    super(engine, { id: 'choco', name: 'Chocolatey', runner });
  }
}

class ScoopAdapter extends OptionalThirdPartyAdapter {
  constructor(engine, { runner } = {}) {
    super(engine, { id: 'scoop', name: 'Scoop', runner });
  }
}

class PackageEngine {
  constructor(engine, { wingetRunner } = {}) {
    this.engine = engine;
    this.wingetRunner = typeof wingetRunner === 'function' ? wingetRunner : null;
    this.policyPath = path.join(engine.writableRoot, 'config', 'package_policy.json');
    this.cacheDir = path.join(engine.writableRoot, 'cache', 'packages');
    this.cacheIndexPath = path.join(this.cacheDir, 'index.json');
    this.baselinesPath = path.join(engine.toolkitRoot || process.cwd(), 'catalog', 'baselines.json');

    this.localAdapter = new LocalCatalogAdapter(engine, { cacheIndexPath: this.cacheIndexPath });
    this.wingetAdapter = new WinGetAdapter(engine, { runner: this.wingetRunner });
    this.chocoAdapter = new ChocolateyAdapter(engine, { runner: this.wingetRunner });
    this.scoopAdapter = new ScoopAdapter(engine, { runner: this.wingetRunner });
    this.adapters = [
      this.localAdapter,
      this.wingetAdapter,
      this.chocoAdapter,
      this.scoopAdapter,
    ];
  }

  _log(level, tag, message) {
    if (this.engine && typeof this.engine.log === 'function') {
      try {
        this.engine.log(level, tag, message);
      } catch (_) {}
    }
  }

  _emit(eventName, payload) {
    if (this.engine && typeof this.engine.emit === 'function') {
      try {
        this.engine.emit(eventName, payload);
      } catch (_) {}
    }
  }

  _audit(entry) {
    if (this.engine && typeof this.engine.appendAuditEntry === 'function') {
      try {
        this.engine.appendAuditEntry(entry);
      } catch (_) {}
    }
  }

  async _invokeScriptAction(actionId, mode, params) {
    if (this.wingetRunner) {
      return this.wingetRunner(actionId, mode, params);
    }
    if (this.engine && typeof this.engine.runAction === 'function') {
      return this.engine.runAction(actionId, mode, params);
    }
    return {
      status: 'unsupported',
      summary: `Action runner unavailable for ${actionId}.`,
      data: {},
      messages: [],
    };
  }

  getPolicy() {
    const raw = safeReadJson(this.policyPath, null);
    if (!isPlainObject(raw) || hasUnsafeKeyDeep(raw)) {
      return clonePolicy(DEFAULT_POLICY);
    }
    return clonePolicy(raw);
  }

  savePolicy(partial) {
    const validation = validatePolicyInput(partial, { strict: false });
    if (!validation.ok) {
      const err = new Error(`Invalid package policy: ${validation.errors.join('; ')}`);
      err.validationErrors = validation.errors;
      throw err;
    }

    const current = this.getPolicy();
    const next = clonePolicy(current);
    const patch = validation.value;

    if (Object.prototype.hasOwnProperty.call(patch, 'excludedIds')) {
      next.excludedIds = patch.excludedIds;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'pinnedVersions')) {
      const mergedPins = { ...next.pinnedVersions };
      for (const [pkgId, ver] of Object.entries(patch.pinnedVersions)) {
        if (ver === null) delete mergedPins[pkgId];
        else mergedPins[pkgId] = ver;
      }
      next.pinnedVersions = mergedPins;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'enabledOptionalSources')) {
      next.enabledOptionalSources = patch.enabledOptionalSources;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'cacheEnabled')) {
      next.cacheEnabled = patch.cacheEnabled;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'maxCacheMb')) {
      next.maxCacheMb = patch.maxCacheMb;
    }

    const clean = clonePolicy(next);
    atomicWriteJson(this.policyPath, clean);
    this._log('INFO', 'Packages', `Updated package policy (${clean.excludedIds.length} excluded, ${Object.keys(clean.pinnedVersions).length} pinned)`);
    return clean;
  }

  async listSources() {
    const policy = this.getPolicy();
    let detected = [];
    try {
      const res = await this._invokeScriptAction('pkg_winget', 'Apply', { Operation: 'DetectSources' });
      if (res && res.data && Array.isArray(res.data.sources)) {
        detected = res.data.sources;
      }
    } catch (_) {
      detected = [];
    }

    const localProbe = await this.localAdapter.isAvailable();
    const wgFound = detected.find((s) => s && s.id === 'winget') || { available: false, version: '', path: '' };
    const chocoFound = detected.find((s) => s && s.id === 'choco') || { available: false, version: '', path: '' };
    const scoopFound = detected.find((s) => s && s.id === 'scoop') || { available: false, version: '', path: '' };

    return [
      this.localAdapter.getDescriptor(localProbe, { enabled: true }),
      this.wingetAdapter.getDescriptor(wgFound, { enabled: Boolean(wgFound.available) }),
      this.chocoAdapter.getDescriptor(chocoFound, { enabled: policy.enabledOptionalSources.includes('choco') }),
      this.scoopAdapter.getDescriptor(scoopFound, { enabled: policy.enabledOptionalSources.includes('scoop') }),
    ];
  }

  listBaselines() {
    const raw = safeReadJson(this.baselinesPath, null);
    if (!isPlainObject(raw) || !Array.isArray(raw.baselines)) {
      return { schemaVersion: 1, baselines: [] };
    }
    return {
      schemaVersion: raw.schemaVersion || 1,
      baselines: raw.baselines,
    };
  }

  _matchCatalogPackage(pkg, localPackages) {
    const pkgIdLower = String(pkg.id || '').trim().toLowerCase();
    const pkgNameNorm = normalizeName(pkg.name || '');

    if (pkgIdLower) {
      for (const lp of localPackages) {
        if (lp.wingetId && String(lp.wingetId).trim().toLowerCase() === pkgIdLower) {
          return { entry: lp, matchConfidence: 'High' };
        }
      }
    }

    if (pkgNameNorm) {
      for (const lp of localPackages) {
        if (normalizeName(lp.name) === pkgNameNorm) {
          return { entry: lp, matchConfidence: 'Medium' };
        }
      }
    }

    if (pkg.name) {
      let bestScore = 0;
      let bestEntry = null;
      for (const lp of localPackages) {
        const score = bigramDice(pkg.name, lp.name);
        if (score > bestScore) {
          bestScore = score;
          bestEntry = lp;
        }
      }
      if (bestEntry && bestScore >= 0.72) {
        return { entry: bestEntry, matchConfidence: 'Low' };
      }
    }

    return { entry: null, matchConfidence: 'None' };
  }

  _findInventoryEntry(pkg, inventory) {
    const idLower = String(pkg.id || '').trim().toLowerCase();
    const nameNorm = normalizeName(pkg.name || '');
    if (idLower) {
      const byId = inventory.find((it) => it && String(it.wingetId || '').trim().toLowerCase() === idLower);
      if (byId) return byId;
    }
    if (nameNorm) {
      const byName = inventory.find((it) => it && normalizeName(it.name) === nameNorm);
      if (byName) return byName;
    }
    return null;
  }

  async scanUpdates(opts = {}) {
    const offlineMode = opts.offlineMode !== undefined
      ? Boolean(opts.offlineMode)
      : Boolean(this.engine && this.engine.settings && this.engine.settings.offlineMode);
    const policy = this.getPolicy();
    const excludedSet = new Set(policy.excludedIds);
    const inventory = Array.isArray(opts.inventory)
      ? opts.inventory
      : (this.engine && Array.isArray(this.engine.lastInventory) ? this.engine.lastInventory : []);

    const localPackages = await this.localAdapter.listPackages({ inspectSignatures: Boolean(opts.inspectSignatures) });
    const warnings = [];
    let rawUpdates = [];
    let sourceStatus = offlineMode ? 'offline' : 'ok';

    if (offlineMode) {
      warnings.push('Offline mode is enabled; remote WinGet update check was skipped.');
    } else {
      try {
        const res = await this.wingetAdapter.listUpdatesRaw();
        if (!res || res.status === 'unsupported') {
          sourceStatus = 'unsupported';
          warnings.push((res && res.summary) || 'WinGet update source is unavailable.');
        } else if (res.status === 'fail' || res.status === 'error') {
          sourceStatus = 'error';
          warnings.push((res && res.summary) || 'WinGet update check failed.');
        } else {
          rawUpdates = (res.data && Array.isArray(res.data.packages)) ? res.data.packages : [];
        }
      } catch (err) {
        sourceStatus = 'error';
        warnings.push(`WinGet update check error: ${err.message}`);
      }
    }

    const seenIds = new Set();
    const merged = [];

    for (const upd of rawUpdates) {
      if (!upd || !upd.id) continue;
      const pkgId = String(upd.id).trim();
      seenIds.add(pkgId.toLowerCase());

      const invMatch = this._findInventoryEntry(upd, inventory);
      const { entry: catMatch, matchConfidence } = this._matchCatalogPackage(upd, localPackages);
      const excluded = excludedSet.has(pkgId);
      const pinnedVersion = Object.prototype.hasOwnProperty.call(policy.pinnedVersions, pkgId)
        ? policy.pinnedVersions[pkgId]
        : null;

      let warning = '';
      if (excluded) {
        warning = 'Excluded by package policy.';
      } else if (pinnedVersion && upd.availableVersion && upd.availableVersion !== pinnedVersion) {
        warning = `Pinned to version ${pinnedVersion} (available: ${upd.availableVersion}).`;
      } else if (catMatch && catMatch.trustState === 'Invalid') {
        warning = `Local cached installer failed trust check: ${catMatch.trustReason || 'Invalid'}`;
      }

      merged.push({
        id: pkgId,
        name: upd.name || (invMatch && invMatch.name) || (catMatch && catMatch.name) || pkgId,
        catalogId: catMatch ? catMatch.catalogId : null,
        installedVersion: upd.installedVersion || (invMatch && invMatch.version) || '',
        availableVersion: upd.availableVersion || '',
        source: upd.source || 'winget',
        publisher: (invMatch && invMatch.publisher) || (upd.publisher && upd.publisher !== 'Unknown' ? upd.publisher : '') || (catMatch && catMatch.publisher) || 'Unknown',
        architecture: upd.architecture || 'Unknown',
        matchConfidence,
        trustState: catMatch ? catMatch.trustState : 'Unknown',
        excluded,
        pinnedVersion,
        hasUpdate: Boolean(upd.availableVersion),
        warning,
      });
    }

    if (opts.includeInstalled) {
      for (const inv of inventory) {
        if (!inv) continue;
        const pkgId = String(inv.wingetId || inv.catalogId || inv.name || '').trim();
        if (!pkgId || seenIds.has(pkgId.toLowerCase())) continue;
        seenIds.add(pkgId.toLowerCase());
        const { entry: catMatch, matchConfidence } = this._matchCatalogPackage({ id: inv.wingetId || '', name: inv.name || '' }, localPackages);
        const excluded = excludedSet.has(pkgId);
        const pinnedVersion = Object.prototype.hasOwnProperty.call(policy.pinnedVersions, pkgId)
          ? policy.pinnedVersions[pkgId]
          : null;
        merged.push({
          id: pkgId,
          name: inv.name || pkgId,
          catalogId: catMatch ? catMatch.catalogId : (inv.catalogId || null),
          installedVersion: inv.version || '',
          availableVersion: '',
          source: inv.source || 'REGISTRY',
          publisher: inv.publisher || (catMatch && catMatch.publisher) || 'Unknown',
          architecture: 'Unknown',
          matchConfidence,
          trustState: catMatch ? catMatch.trustState : 'Unknown',
          excluded,
          pinnedVersion,
          hasUpdate: false,
          warning: excluded ? 'Excluded by package policy.' : '',
        });
      }
    }

    return {
      offline: offlineMode,
      scannedAt: new Date().toISOString(),
      sourceStatus,
      warnings,
      packages: merged,
      updates: merged.filter((p) => p.hasUpdate),
      installedCount: inventory.length,
      catalogCount: localPackages.length,
    };
  }

  _readCacheIndex() {
    const raw = safeReadJson(this.cacheIndexPath, null);
    if (!isPlainObject(raw) || !Array.isArray(raw.entries)) {
      return { schemaVersion: 1, entries: [] };
    }
    return { schemaVersion: 1, entries: raw.entries.filter((e) => isPlainObject(e)) };
  }

  async _recordCacheArtifacts(packageId, version, source, downloadedFiles) {
    if (!Array.isArray(downloadedFiles) || downloadedFiles.length === 0) return;
    const index = this._readCacheIndex();
    const byRel = new Map();
    for (const e of index.entries) {
      if (typeof e.relativePath === 'string' && e.relativePath) {
        byRel.set(e.relativePath.toLowerCase(), e);
      }
    }

    for (const f of downloadedFiles) {
      if (!f || typeof f.path !== 'string' || !f.path) continue;
      const full = path.resolve(f.path);
      if (!isStrictlyInside(full, this.cacheDir) || !fs.existsSync(full)) continue;
      let stat;
      try {
        stat = fs.statSync(full);
      } catch (_) {
        continue;
      }
      if (!stat.isFile()) continue;
      const rel = path.relative(this.cacheDir, full);
      const sha256 = await computeFileSha256Async(full);
      byRel.set(rel.toLowerCase(), {
        packageId,
        version: version || '',
        source: source || 'winget',
        fileName: path.basename(full),
        relativePath: rel,
        bytes: stat.size,
        sha256,
        downloadedAt: new Date().toISOString(),
      });
    }

    atomicWriteJson(this.cacheIndexPath, {
      schemaVersion: 1,
      entries: Array.from(byRel.values()),
    });
  }

  async applyOperation(req = {}) {
    const packageId = typeof req.packageId === 'string' ? req.packageId.trim() : '';
    const operation = typeof req.operation === 'string' ? req.operation.trim() : '';
    const version = req.version === undefined || req.version === null ? '' : String(req.version).trim();
    const source = req.source === undefined || req.source === null || req.source === ''
      ? 'winget'
      : String(req.source).trim().toLowerCase();
    const mode = req.mode === undefined || req.mode === null || req.mode === '' ? 'Apply' : String(req.mode).trim();
    const silent = req.silent !== false;
    const downloadOnly = Boolean(req.downloadOnly);
    const force = Boolean(req.force);

    if (!isSafePackageId(packageId)) {
      return { status: 'error', summary: `Invalid packageId: "${packageId}"`, data: { badArgs: true, packageId }, messages: [] };
    }
    if (!ALLOWED_OPERATIONS.has(operation)) {
      return { status: 'error', summary: `Invalid operation: "${operation}"`, data: { badArgs: true, operation }, messages: [] };
    }
    if (!ALLOWED_MODES.has(mode)) {
      return { status: 'error', summary: `Invalid mode: "${mode}"`, data: { badArgs: true, mode }, messages: [] };
    }
    if (!ALLOWED_SOURCES.has(source)) {
      return { status: 'error', summary: `Invalid source: "${source}"`, data: { badArgs: true, source }, messages: [] };
    }
    if (version && !isSafeVersion(version)) {
      return { status: 'error', summary: `Invalid version: "${version}"`, data: { badArgs: true, version }, messages: [] };
    }

    const policy = this.getPolicy();

    if (source === 'choco' || source === 'scoop') {
      const adapter = source === 'choco' ? this.chocoAdapter : this.scoopAdapter;
      return adapter.applyOperation({
        packageId,
        operation,
        version,
        mode,
        silent,
        downloadOnly,
        enabledByPolicy: policy.enabledOptionalSources.includes(source),
      });
    }

    if (source === 'local') {
      return this.localAdapter.applyOperation({ packageId, operation, version, mode });
    }

    if (operation === 'Rollback' && !version) {
      return {
        status: 'error',
        summary: `Rollback for ${packageId} requires an explicit target version.`,
        data: { badArgs: true, packageId, operation },
        messages: ['Provide an explicit version for Rollback.'],
      };
    }

    const warnings = [];
    const excluded = policy.excludedIds.includes(packageId);
    const pinnedVersion = Object.prototype.hasOwnProperty.call(policy.pinnedVersions, packageId)
      ? policy.pinnedVersions[packageId]
      : null;

    let policyBlockReason = '';
    if (operation === 'Upgrade') {
      if (excluded) {
        policyBlockReason = `${packageId} is excluded from upgrades by package policy.`;
      } else if (pinnedVersion && (!version || version !== pinnedVersion)) {
        policyBlockReason = `${packageId} is pinned to version ${pinnedVersion} by package policy.`;
      }
    }

    if (policyBlockReason) {
      if (!force) {
        const blockedStatus = mode === 'Preview' ? 'warn' : 'skipped';
        return {
          status: blockedStatus,
          blockedByPolicy: true,
          summary: `${policyBlockReason} Use force=true to override.`,
          warning: policyBlockReason,
          warnings: [policyBlockReason],
          data: {
            packageId,
            operation,
            version,
            source,
            excluded,
            pinnedVersion,
            blockedByPolicy: true,
            restartRequired: false,
            durationMs: 0,
          },
          messages: [policyBlockReason],
        };
      }
      warnings.push(`Policy override (force=true): ${policyBlockReason}`);
    }

    if (downloadOnly && !policy.cacheEnabled && !force) {
      return {
        status: 'skipped',
        summary: 'Package cache is disabled in policy (cacheEnabled=false).',
        data: { packageId, operation, downloadOnly: true, cacheEnabled: false, durationMs: 0 },
        messages: [],
      };
    }

    const startMs = Date.now();
    const rawRes = await this.wingetAdapter.applyOperation({
      mode,
      operation,
      packageId,
      version,
      source,
      silent,
      downloadOnly,
      cacheDir: this.cacheDir,
    });
    const res = isPlainObject(rawRes) ? { ...rawRes } : { status: 'error', summary: 'Empty response from WinGet adapter', data: {} };
    const data = isPlainObject(res.data) ? res.data : {};
    const durationMs = typeof data.durationMs === 'number' ? data.durationMs : (Date.now() - startMs);
    const exitCode = typeof data.exitCode === 'number' ? data.exitCode : null;
    const restartRequired = Boolean(data.restartRequired);
    const verified = Boolean(data.verified);
    const postVersion = typeof data.postVersion === 'string' ? data.postVersion : '';

    if (downloadOnly && mode === 'Apply' && (res.status === 'ok' || res.status === 'warn')) {
      await this._recordCacheArtifacts(packageId, version, source, data.downloadedFiles || []);
    }

    const combinedWarnings = [
      ...warnings,
      ...(Array.isArray(res.warnings) ? res.warnings : []),
    ];

    this._log(
      res.status === 'fail' || res.status === 'error' ? 'ERROR' : (res.status === 'warn' ? 'WARN' : 'INFO'),
      'Packages',
      `${mode} ${operation} ${packageId}${version ? ` (${version})` : ''} -> ${res.status} (exit=${exitCode}, duration=${durationMs}ms, restartRequired=${restartRequired}, postVersion=${postVersion || 'n/a'})`
    );

    if (mode === 'Apply') {
      this._audit({
        actionId: `pkg_${operation.toLowerCase()}`,
        mode,
        status: res.status || 'error',
        summary: res.summary || '',
        changed: Array.isArray(res.changed) ? res.changed : [],
        bytesFreed: 0,
      });
    }

    return {
      ...res,
      durationMs,
      exitCode,
      restartRequired,
      verified,
      postVersion,
      warning: combinedWarnings.join(' '),
      warnings: combinedWarnings,
      data: {
        ...data,
        durationMs,
        exitCode,
        restartRequired,
        verified,
        postVersion,
      },
    };
  }

  async bulkUpdate(items, opts = {}) {
    if (!Array.isArray(items)) {
      throw new Error('bulkUpdate expects an array of items');
    }
    const total = items.length;
    const outcomes = [];
    const restartPackages = [];
    let done = 0;
    let failed = 0;
    let skipped = 0;
    let restartRequired = false;

    for (let i = 0; i < total; i++) {
      const item = isPlainObject(items[i]) ? items[i] : {};
      const packageId = typeof item.packageId === 'string'
        ? item.packageId.trim()
        : (typeof item.id === 'string' ? item.id.trim() : '');
      const pctStart = total > 0 ? Math.round((i / total) * 100) : 100;

      this._emit('progress', {
        source: 'packages',
        current: i + 1,
        total,
        percent: pctStart,
        text: `Processing ${packageId || `item ${i + 1}`} (${i + 1}/${total})`,
      });
      this._emit('install:update', {
        appId: packageId,
        packageId,
        percent: pctStart,
        status: 'running',
        text: `Updating ${packageId} (${i + 1}/${total})`,
      });

      const res = await this.applyOperation({
        packageId,
        operation: item.operation || opts.operation || 'Upgrade',
        version: item.version || '',
        source: item.source || 'winget',
        mode: opts.mode || 'Apply',
        silent: opts.silent !== false,
        downloadOnly: Boolean(opts.downloadOnly),
        force: Boolean(opts.force || item.force),
      });

      const pctDone = total > 0 ? Math.round(((i + 1) / total) * 100) : 100;
      if (res.status === 'skipped') {
        skipped++;
        this._emit('install:update', {
          appId: packageId,
          packageId,
          percent: pctDone,
          status: 'skipped',
          text: res.summary || 'Skipped',
        });
      } else if (res.status === 'ok' || res.status === 'warn') {
        done++;
        if (res.restartRequired) {
          restartRequired = true;
          restartPackages.push(packageId);
        }
        this._emit('install:update', {
          appId: packageId,
          packageId,
          percent: pctDone,
          status: res.status === 'warn' ? 'warn' : 'done',
          text: res.summary || 'Completed',
        });
      } else {
        failed++;
        this._emit('install:update', {
          appId: packageId,
          packageId,
          percent: pctDone,
          status: 'failed',
          text: res.summary || 'Failed',
        });
      }

      outcomes.push({
        packageId,
        status: res.status,
        summary: res.summary || '',
        exitCode: res.exitCode !== undefined ? res.exitCode : null,
        durationMs: res.durationMs || 0,
        restartRequired: Boolean(res.restartRequired),
        verified: Boolean(res.verified),
        postVersion: res.postVersion || '',
        warning: res.warning || '',
        blockedByPolicy: Boolean(res.blockedByPolicy),
      });
    }

    this._emit('progress', {
      source: 'packages',
      current: total,
      total,
      percent: 100,
      text: `Bulk update finished: ${done} done, ${failed} failed, ${skipped} skipped`,
    });

    return {
      done,
      failed,
      skipped,
      restartRequired,
      restartPackages,
      items: outcomes,
    };
  }

  exportPackageList(opts = {}) {
    const policy = this.getPolicy();
    const excludedSet = new Set(policy.excludedIds);
    let sourceList = [];

    if (Array.isArray(opts.packages)) {
      sourceList = opts.packages;
    } else if (this.engine && Array.isArray(this.engine.lastInventory)) {
      sourceList = this.engine.lastInventory;
    }

    const packages = [];
    for (const raw of sourceList) {
      if (!isPlainObject(raw)) continue;
      const candidateId = raw.id || raw.wingetId || raw.packageId || '';
      if (!isSafePackageId(candidateId)) continue;
      const rawSource = raw.source ? String(raw.source).trim().toLowerCase() : 'winget';
      const source = ALLOWED_SOURCES.has(rawSource) ? rawSource : 'winget';
      const rawVersion = raw.version || raw.installedVersion || '';
      const version = isSafeVersion(rawVersion) ? rawVersion : '';
      const pinned = Object.prototype.hasOwnProperty.call(policy.pinnedVersions, candidateId)
        ? policy.pinnedVersions[candidateId]
        : (isSafeVersion(raw.pinnedVersion) ? raw.pinnedVersion : null);

      packages.push({
        id: candidateId,
        name: typeof raw.name === 'string' ? raw.name : candidateId,
        version,
        source,
        excluded: excludedSet.has(candidateId) || Boolean(raw.excluded),
        pinnedVersion: pinned,
      });
    }

    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      policy,
      packages,
    };
  }

  importPackageList(jsonText) {
    const validated = validatePackageListImport(jsonText);
    if (!validated.ok) {
      return {
        ok: false,
        errors: validated.errors,
        error: validated.errors.join('; '),
      };
    }

    const current = this.getPolicy();
    const excludedSet = new Set(current.excludedIds);
    const mergedPins = { ...current.pinnedVersions };
    const optionalSet = new Set(current.enabledOptionalSources);

    const impPolicy = validated.data.policy || {};
    for (const id of impPolicy.excludedIds || []) excludedSet.add(id);
    for (const [id, ver] of Object.entries(impPolicy.pinnedVersions || {})) {
      if (isSafePackageId(id) && isSafeVersion(ver)) mergedPins[id] = ver;
    }
    for (const src of impPolicy.enabledOptionalSources || []) {
      if (OPTIONAL_SOURCE_IDS.has(src)) optionalSet.add(src);
    }

    for (const pkg of validated.data.packages) {
      if (pkg.excluded) excludedSet.add(pkg.id);
      if (pkg.pinnedVersion) mergedPins[pkg.id] = pkg.pinnedVersion;
    }

    const patch = {
      excludedIds: Array.from(excludedSet),
      pinnedVersions: mergedPins,
      enabledOptionalSources: Array.from(optionalSet),
    };
    if (typeof impPolicy.cacheEnabled === 'boolean') patch.cacheEnabled = impPolicy.cacheEnabled;
    if (typeof impPolicy.maxCacheMb === 'number') patch.maxCacheMb = impPolicy.maxCacheMb;

    const saved = this.savePolicy(patch);
    return {
      ok: true,
      policy: saved,
      importedPackages: validated.data.packages.length,
      errors: [],
    };
  }

  async getCacheSummary() {
    const policy = this.getPolicy();
    const index = this._readCacheIndex();
    const entries = [];
    let totalBytes = 0;

    for (const entry of index.entries) {
      const rel = typeof entry.relativePath === 'string' ? entry.relativePath : '';
      if (!rel) continue;
      const fullPath = path.resolve(this.cacheDir, rel);
      if (!isStrictlyInside(fullPath, this.cacheDir)) {
        entries.push({
          ...entry,
          exists: false,
          actualBytes: 0,
          actualSha256: '',
          hashValid: false,
          trustState: 'Invalid',
          trustReason: 'Path traversal blocked',
        });
        continue;
      }

      if (!fs.existsSync(fullPath)) {
        entries.push({
          ...entry,
          exists: false,
          actualBytes: 0,
          actualSha256: '',
          hashValid: false,
          trustState: 'Unknown',
          trustReason: 'Cached file missing from disk',
        });
        continue;
      }

      let size = 0;
      try {
        size = fs.statSync(fullPath).size;
      } catch (_) {}
      totalBytes += size;
      const actualSha256 = await computeFileSha256Async(fullPath);
      const expectedSha256 = typeof entry.sha256 === 'string' ? entry.sha256 : '';
      const trust = classifyInstallerTrust({ expectedSha256, actualSha256 });
      const hashValid = expectedSha256
        ? actualSha256.toLowerCase() === expectedSha256.toLowerCase()
        : Boolean(actualSha256);

      entries.push({
        ...entry,
        path: fullPath,
        exists: true,
        actualBytes: size,
        actualSha256,
        hashValid,
        trustState: trust.trustState,
        trustReason: trust.reason,
      });
    }

    return {
      cacheDir: this.cacheDir,
      enabled: policy.cacheEnabled,
      maxCacheMb: policy.maxCacheMb,
      entries,
      totalBytes,
    };
  }

  async getSchedule(taskName = 'ITToolkit_UpdateCheck') {
    if (!SAFE_TASK_NAME_RE.test(String(taskName || ''))) {
      return { status: 'error', summary: 'Invalid taskName format.', data: { badArgs: true }, messages: [] };
    }
    return this._invokeScriptAction('pkg_schedule', 'Apply', {
      Operation: 'Status',
      TaskName: taskName,
    });
  }

  async setSchedule(cfg = {}) {
    const mode = cfg.mode === undefined || cfg.mode === null || cfg.mode === '' ? 'Apply' : String(cfg.mode).trim();
    const operation = cfg.operation === undefined || cfg.operation === null || cfg.operation === ''
      ? (cfg.enabled === false ? 'Disable' : 'Enable')
      : String(cfg.operation).trim();
    const schedule = cfg.schedule === undefined || cfg.schedule === null || cfg.schedule === '' ? 'Weekly' : String(cfg.schedule).trim();
    const autoInstall = cfg.autoInstall === true;
    const taskName = cfg.taskName === undefined || cfg.taskName === null || cfg.taskName === '' ? 'ITToolkit_UpdateCheck' : String(cfg.taskName).trim();

    if (!ALLOWED_MODES.has(mode)) {
      return { status: 'error', summary: `Invalid mode: "${mode}"`, data: { badArgs: true }, messages: [] };
    }
    if (!ALLOWED_SCHEDULE_OPS.has(operation)) {
      return { status: 'error', summary: `Invalid schedule operation: "${operation}"`, data: { badArgs: true }, messages: [] };
    }
    if (!ALLOWED_SCHEDULES.has(schedule)) {
      return { status: 'error', summary: `Invalid schedule cadence: "${schedule}"`, data: { badArgs: true }, messages: [] };
    }
    if (!SAFE_TASK_NAME_RE.test(taskName)) {
      return { status: 'error', summary: `Invalid taskName: "${taskName}"`, data: { badArgs: true }, messages: [] };
    }

    return this._invokeScriptAction('pkg_schedule', mode, {
      Operation: operation,
      Schedule: schedule,
      AutoInstall: autoInstall,
      TaskName: taskName,
    });
  }

  get biosBackupDir() {
    return path.join(this.engine.writableRoot, 'backups', 'bios');
  }

  listGpuVbiosBackups() {
    const dir = this.biosBackupDir;
    if (!fs.existsSync(dir)) return [];
    const items = [];
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (ext !== '.rom' && ext !== '.bin') continue;
        const full = path.join(dir, entry.name);
        try {
          const stat = fs.statSync(full);
          items.push({
            name: entry.name,
            path: full,
            bytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
            mtimeMs: stat.mtimeMs,
          });
        } catch (_) {}
      }
    } catch (_) {
      return [];
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return items.map(({ mtimeMs, ...rest }) => rest);
  }

  async inspectBiosFirmware() {
    const raw = await this._invokeScriptAction('pkg_bios_firmware', 'Preview', {
      Operation: 'Inspect',
    });
    const res = isPlainObject(raw) ? { ...raw } : { status: 'error', summary: 'Empty response from BIOS inspection.', data: {}, messages: [] };
    res.data = isPlainObject(res.data) ? { ...res.data } : {};
    res.data.backups = this.listGpuVbiosBackups();
    return res;
  }

  async checkWindowsFirmwareUpdates(opts = {}) {
    const safeOpts = isPlainObject(opts) ? opts : {};
    const offlineMode = safeOpts.offlineMode !== undefined
      ? Boolean(safeOpts.offlineMode)
      : Boolean(this.engine && this.engine.settings && this.engine.settings.offlineMode);
    if (offlineMode) {
      const msg = 'Offline mode is enabled; Windows firmware update check was skipped.';
      return {
        status: 'warn',
        offline: true,
        summary: msg,
        data: { firmwareUpdates: [], displayDriverUpdates: [] },
        warnings: [msg],
        messages: [msg],
      };
    }
    return this._invokeScriptAction('pkg_bios_firmware', 'Preview', {
      Operation: 'CheckWindowsUpdates',
    });
  }

  async inspectBiosPackage(packagePath) {
    if (!isSafeBiosFilePath(packagePath)) {
      return {
        status: 'error',
        summary: 'Invalid BIOS/firmware package path.',
        data: { badArgs: true },
        messages: ['Select a local file path without UNC prefixes or traversal segments.'],
      };
    }
    return this._invokeScriptAction('pkg_bios_firmware', 'Preview', {
      Operation: 'InspectPackage',
      PackagePath: packagePath.trim(),
    });
  }

  async runBiosAction(req = {}) {
    if (!isPlainObject(req)) {
      return { status: 'error', summary: 'Invalid BIOS action request.', data: { badArgs: true }, messages: [] };
    }
    const operation = typeof req.operation === 'string' ? req.operation.trim() : '';
    const mode = (req.mode === undefined || req.mode === null || req.mode === '') ? 'Preview' : String(req.mode).trim();
    const gpuIndex = (req.gpuIndex === undefined || req.gpuIndex === null) ? 0 : req.gpuIndex;
    const confirmDangerous = req.confirmDangerous === true;

    if (!ALLOWED_BIOS_OPERATIONS.has(operation)) {
      return { status: 'error', summary: `Unsupported BIOS operation: "${operation}"`, data: { badArgs: true, operation }, messages: [] };
    }
    if (!ALLOWED_BIOS_MODES.has(mode)) {
      return { status: 'error', summary: `Invalid BIOS mode: "${mode}" (expected Preview or Apply)`, data: { badArgs: true, mode }, messages: [] };
    }
    if (typeof gpuIndex !== 'number' || !Number.isInteger(gpuIndex) || gpuIndex < 0 || gpuIndex > 15) {
      return { status: 'error', summary: `Invalid gpuIndex: ${String(gpuIndex)} (expected integer 0..15)`, data: { badArgs: true, gpuIndex }, messages: [] };
    }

    let packagePath = '';
    if (req.packagePath !== undefined && req.packagePath !== null && req.packagePath !== '') {
      if (!isSafeBiosFilePath(req.packagePath)) {
        return { status: 'error', summary: 'Invalid packagePath.', data: { badArgs: true }, messages: [] };
      }
      packagePath = req.packagePath.trim();
    }
    if ((operation === 'LaunchCpuBiosUpdater' || operation === 'LaunchGpuBiosUpdater') && !packagePath) {
      return { status: 'error', summary: `packagePath is required for ${operation}.`, data: { badArgs: true, operation }, messages: [] };
    }

    let flasherPath = '';
    if (req.flasherPath !== undefined && req.flasherPath !== null && req.flasherPath !== '') {
      if (!isSafeBiosFilePath(req.flasherPath)) {
        return { status: 'error', summary: 'Invalid flasherPath.', data: { badArgs: true }, messages: [] };
      }
      flasherPath = req.flasherPath.trim();
      const baseName = path.win32.basename(flasherPath);
      if (!SAFE_GPU_FLASHER_RE.test(baseName)) {
        return {
          status: 'error',
          summary: `Disallowed GPU flasher executable "${baseName}". Allowed: nvflash.exe, nvflash64.exe, amdvbflash.exe, atiflash.exe.`,
          data: { badArgs: true, flasher: baseName },
          messages: [],
        };
      }
    }

    if (mode === 'Apply' && DANGEROUS_BIOS_OPERATIONS.has(operation) && !confirmDangerous) {
      return {
        status: 'error',
        summary: 'Explicit dangerous confirmation (confirmDangerous=true) is required.',
        data: { badArgs: true, operation },
        messages: [],
      };
    }

    const params = {
      Operation: operation,
      GpuIndex: gpuIndex,
      ConfirmDangerous: confirmDangerous,
    };
    if (packagePath) params.PackagePath = packagePath;
    if (flasherPath) params.FlasherPath = flasherPath;
    if (operation === 'BackupGpuVbios') params.BackupDir = this.biosBackupDir;

    const raw = await this._invokeScriptAction('pkg_bios_firmware', mode, params);
    const res = isPlainObject(raw) ? { ...raw } : { status: 'error', summary: 'Empty response from BIOS operation.', data: {}, messages: [] };
    res.data = isPlainObject(res.data) ? { ...res.data } : {};
    if (operation === 'BackupGpuVbios' && res.status === 'ok') {
      res.data.backups = this.listGpuVbiosBackups();
    }

    this._log(
      res.status === 'fail' || res.status === 'error' ? 'ERROR' : (res.status === 'warn' ? 'WARN' : 'INFO'),
      'Packages/BIOS',
      `${mode} ${operation} (gpu=${gpuIndex}) -> ${res.status}: ${res.summary || ''}`
    );
    if (mode === 'Apply') {
      this._audit({
        actionId: 'pkg_bios_firmware',
        mode,
        status: res.status || 'error',
        summary: `${operation}: ${res.summary || ''}`,
        changed: Array.isArray(res.changed) ? res.changed : [],
        bytesFreed: 0,
      });
    }
    return res;
  }
}

module.exports = {
  PackageEngine,
  PackageSourceAdapter,
  LocalCatalogAdapter,
  WinGetAdapter,
  ChocolateyAdapter,
  ScoopAdapter,
  THIRD_PARTY_SAFETY_WARNING,
  validatePackageListImport,
  ALLOWED_BIOS_OPERATIONS,
  SAFE_GPU_FLASHER_RE,
  isSafeBiosFilePath,
};
