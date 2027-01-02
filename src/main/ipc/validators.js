'use strict';

const fs = require('fs');
const path = require('path');
const { normalizeServerUrl } = require('../engine/fleet/meshctrl');

const ALLOWED_DIAG_SCRIPTS = new Set([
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
]);

const ALLOWED_AI_SCRIPTS = Object.freeze({
  'ai_gpu.ps1': Object.freeze({ allowTemplate: false, allowOffline: false }),
  'ai_python.ps1': Object.freeze({ allowTemplate: false, allowOffline: false }),
  'ai_llm.ps1': Object.freeze({ allowTemplate: false, allowOffline: false }),
  'ai_virt.ps1': Object.freeze({ allowTemplate: false, allowOffline: false }),
  'ai_env_create.ps1': Object.freeze({ allowTemplate: true, allowOffline: true }),
  'ai_env_test.ps1': Object.freeze({ allowTemplate: true, allowOffline: false }),
});

const ALLOWED_NETWORK_ACTION_IDS = new Set([
  'net_ping',
  'net_dns',
  'net_port',
  'net_reach',
  'net_trace',
  'net_wifi_profiles',
  'net_adapters_ip',
  'net_connections',
  'net_subnet_scan',
  'dns_flush',
]);

const ALLOWED_OPEN_FOLDERS = new Set([
  'logs',
  'reports',
  'config',
  'root',
]);

const ALLOWED_CLEANUP_MODES = new Set([
  'Check',
  'Apply',
  'Persist',
  'Remove',
]);

const BLOCKED_RENDERER_PARAM_NAMES = new Set([
  'TestRunKeyPath',
  'TestHivePrefix',
  'TestSnapshotDir',
]);

const SAFE_OPEN_EXTENSIONS = new Set([
  '.pdf',
  '.html',
  '.csv',
  '.log',
  '.json',
  '.txt',
]);

const BLOCKED_OPEN_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.ps1',
  '.vbs',
  '.msi',
  '.scr',
  '.com',
  '.js',
  '.wsf',
  '.hta',
  '.reg',
]);

const ALLOWED_CREDENTIAL_ACTION_IDS = new Set([
  'domain_fix_toolkit',
  'enable_local_admin',
]);

const ALLOWED_ADV_DIAG_TOOL_IDS = new Set([
  'process_explorer',
  'process_monitor',
  'rammap',
  'tcpview',
  'crash_dump_analyzer',
  'driver_store_inspector',
  'advanced_event_correlator',
  'autoruns_advanced',
]);

const SAFE_PKG_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.\-_+]{1,120}$/;
const SAFE_INF_NAME_RE = /^oem\d+\.inf$/i;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
const FLEET_SECRET_KEY_RE = /^(?:token|tokenorpassword|password|passwd|pwd|passphrase|apikey|api_key|accesstoken|access_token|authtoken|auth_token|bearertoken|bearer_token|clientsecret|client_secret|secret|auth|authorization|credential|credentials|bearer|xmeshauth|x-meshauth|privatekey|private_key|recoverykey|recovery_key|keycontent|key_content)$/i;
const PROHIBITED_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_FLEET_ROLES = new Set(['viewer', 'operator', 'admin']);
const ALLOWED_WEBUI_SECTIONS = new Set([
  '',
  'desktop',
  'terminal',
  'files',
  'details',
  'events',
  'console',
  'amt',
  'power',
  'plugins',
  'server',
]);
const SAFE_WEBUI_NODE_ID_RE = /^[A-Za-z0-9_@$./:-]{1,256}$/;
const VALID_WINPE_USB_MODES = new Set(['Preview', 'Apply']);
const WINPE_CMD_META_RE = /["&|<>^%!;\`$]/;
const TRAVERSAL_SEGMENT_RE = /(^|[\\/])\.\.([\\/]|$)/;

const VALID_THEMES = new Set(['dark', 'light']);
const VALID_INSTALL_SCOPES = new Set(['auto', 'user', 'machine']);

function isPlainObject(val) {
  if (val === null || typeof val !== 'object') return false;
  if (Object.prototype.toString.call(val) !== '[object Object]') return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function validateBoolean(val, label) {
  if (typeof val !== 'boolean') {
    throw new Error(`${label} must be a boolean`);
  }
  return val;
}

function validateBoundedString(val, label, maxLen = 256) {
  if (typeof val !== 'string') {
    throw new Error(`${label} must be a string`);
  }
  if (val.includes('\0')) {
    throw new Error(`${label} contains invalid null byte`);
  }
  if (val.length > maxLen) {
    throw new Error(`${label} exceeds maximum length of ${maxLen}`);
  }
  return val;
}

function validatePositiveInt(val, min = 1, max = Number.MAX_SAFE_INTEGER) {
  if (typeof val !== 'number' || !Number.isInteger(val)) {
    throw new Error('Expected an integer value');
  }
  if (val < min || val > max) {
    throw new Error(`Integer must be between ${min} and ${max}`);
  }
  return val;
}

function validateFiniteNumber(val, label, min, max) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new Error(`${label} must be a finite number`);
  }
  if (val < min || val > max) {
    throw new Error(`${label} must be between ${min} and ${max}`);
  }
  return val;
}

const ALLOWED_SETTINGS_KEYS = Object.freeze({
  theme: (v) => {
    if (typeof v !== 'string' || !VALID_THEMES.has(v)) {
      throw new Error('theme must be "dark" or "light"');
    }
    return v;
  },
  scanlines: (v) => validateBoolean(v, 'scanlines'),
  bootAnimation: (v) => validateBoolean(v, 'bootAnimation'),
  fontScale: (v) => validateFiniteNumber(v, 'fontScale', 0.7, 1.5),
  sidebarCollapsed: (v) => validateBoolean(v, 'sidebarCollapsed'),
  confirmBeforeAction: (v) => validateBoolean(v, 'confirmBeforeAction'),
  autoElevateOnStart: (v) => validateBoolean(v, 'autoElevateOnStart'),
  defaultInstallScope: (v) => {
    if (typeof v !== 'string' || !VALID_INSTALL_SCOPES.has(v)) {
      throw new Error('defaultInstallScope must be "auto", "user", or "machine"');
    }
    return v;
  },
  installTimeoutSec: (v) => validatePositiveInt(v, 60, 7200),
  offlineMode: (v) => validateBoolean(v, 'offlineMode'),
  labStandardPreset: (v) => {
    const s = validateBoundedString(v, 'labStandardPreset', 100);
    if (s !== '' && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(s)) {
      throw new Error('labStandardPreset contains invalid characters');
    }
    return s;
  },
  driverSourcePath: (v) => validateBoundedString(v, 'driverSourcePath', 500),
  labName: (v) => validateBoundedString(v, 'labName', 120),
  roomNumber: (v) => validateBoundedString(v, 'roomNumber', 60),
  technicianName: (v) => validateBoundedString(v, 'technicianName', 120),
  logRetentionDays: (v) => validatePositiveInt(v, 1, 3650),
});

function validateSettingsPartial(partial) {
  if (!isPlainObject(partial)) {
    throw new Error('Settings update must be a plain object');
  }
  const clean = {};
  for (const key of Object.keys(partial)) {
    if (!Object.prototype.hasOwnProperty.call(ALLOWED_SETTINGS_KEYS, key)) {
      throw new Error(`Disallowed setting key: ${key}`);
    }
    clean[key] = ALLOWED_SETTINGS_KEYS[key](partial[key]);
  }
  return clean;
}

function isUncPath(rawPath) {
  return /^(\\\\|\/\/)/.test(rawPath);
}

function normalizeForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInsideRoot(candidatePath, rootPath) {
  const normCandidate = normalizeForCompare(candidatePath);
  const normRoot = normalizeForCompare(rootPath);
  const rel = path.relative(normRoot, normCandidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !rel.startsWith('../') && !path.isAbsolute(rel));
}

function validateSafeSlug(val, maxLen = 64) {
  if (typeof val !== 'string') {
    throw new Error('Expected a string slug');
  }
  if (val.length < 1 || val.length > maxLen) {
    throw new Error(`Slug length must be between 1 and ${maxLen}`);
  }
  if (val.includes('..') || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(val)) {
    throw new Error('Invalid slug characters');
  }
  return val;
}

function validateAiArgs(script, args) {
  if (typeof script !== 'string' || !Object.prototype.hasOwnProperty.call(ALLOWED_AI_SCRIPTS, script)) {
    throw new Error(`Disallowed AI script: ${String(script)}`);
  }
  const spec = ALLOWED_AI_SCRIPTS[script];
  const list = (args === undefined || args === null) ? [] : args;
  if (!Array.isArray(list)) {
    throw new Error('AI script args must be an array');
  }
  if (!spec.allowTemplate) {
    if (list.length !== 0) {
      throw new Error(`AI script "${script}" does not accept arguments`);
    }
    return [];
  }
  if (list.length === 2 && list[0] === '-Template') {
    return ['-Template', validateSafeSlug(list[1])];
  }
  if (spec.allowOffline && list.length === 3 && list[0] === '-Template' && list[2] === '-Offline') {
    return ['-Template', validateSafeSlug(list[1]), '-Offline'];
  }
  throw new Error(`Invalid arguments for AI script "${script}"`);
}

function validateSenderFrameUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_) {
    return false;
  }
  if (parsed.protocol !== 'file:') return false;
  if (parsed.hostname && parsed.hostname !== '') return false;

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch (_) {
    return false;
  }
  if (decodedPath.includes('\0')) return false;
  const normalized = decodedPath.replace(/\\/g, '/');
  const compareTarget = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  return compareTarget.endsWith('/src/renderer/index.html');
}

function createSenderValidator(getMainWindow) {
  return function validateSender(event) {
    const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
      throw new Error('IPC sender rejected');
    }
    if (!event || event.sender !== win.webContents) {
      throw new Error('IPC sender rejected');
    }
    if (event.senderFrame !== undefined && event.senderFrame !== null) {
      if (!validateSenderFrameUrl(event.senderFrame.url)) {
        throw new Error('IPC sender rejected');
      }
    }
    return true;
  };
}

function wrapIpcHandler(channel, { getMainWindow, validateArgs, handler }) {
  const validateSender = createSenderValidator(getMainWindow);
  return async function ipcWrappedHandler(event, ...args) {
    validateSender(event);
    let normalizedArgs = args;
    if (typeof validateArgs === 'function') {
      normalizedArgs = await validateArgs(args);
      if (!Array.isArray(normalizedArgs)) {
        throw new Error(`Invalid validated arguments for IPC channel "${channel}"`);
      }
    }
    return handler(event, ...normalizedArgs);
  };
}

function validateCanonicalPath(rawPath, opts = {}) {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    throw new Error('Path must be a non-empty string');
  }
  if (rawPath.includes('\0')) {
    throw new Error('Path contains invalid null byte');
  }
  if (!opts.allowUnc && isUncPath(rawPath)) {
    throw new Error('UNC paths are not allowed');
  }

  const resolved = path.resolve(rawPath);
  let canonical = resolved;
  const exists = fs.existsSync(resolved);

  if (opts.mustExist === true && !exists) {
    throw new Error('Path does not exist');
  }
  if (opts.mustExist !== false && exists) {
    try {
      canonical = fs.realpathSync(resolved);
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'ENOENT')) {
        canonical = resolved;
      } else {
        throw err;
      }
    }
  }

  if (Array.isArray(opts.allowedRoots)) {
    if (opts.allowedRoots.length === 0) {
      throw new Error('Path is outside allowed directories');
    }
    const allowed = opts.allowedRoots.some((root) => {
      if (typeof root !== 'string' || !root.trim()) return false;
      let rootResolved = path.resolve(root);
      if (fs.existsSync(rootResolved)) {
        try {
          rootResolved = fs.realpathSync(rootResolved);
        } catch (err) {
          if (!err || (err.code !== 'EPERM' && err.code !== 'EACCES' && err.code !== 'ENOENT')) {
            throw err;
          }
        }
      }
      return isPathInsideRoot(canonical, rootResolved);
    });
    if (!allowed) {
      throw new Error('Path is outside allowed directories');
    }
  }

  if (opts.forOpenPath === true) {
    if (!exists) {
      throw new Error('Target path does not exist');
    }
    const stat = fs.statSync(canonical);
    if (!stat.isDirectory()) {
      if (!stat.isFile()) {
        throw new Error('Target path is neither a file nor a directory');
      }
      const ext = path.extname(canonical).toLowerCase();
      if (BLOCKED_OPEN_EXTENSIONS.has(ext) || !SAFE_OPEN_EXTENSIONS.has(ext)) {
        throw new Error(`Opening file type "${ext || '(none)'}" is not allowed`);
      }
    }
  }

  return canonical;
}

function validateActionParams(action, params) {
  if (params === undefined || params === null) {
    return {};
  }
  if (!isPlainObject(params)) {
    throw new Error('Action params must be a plain object');
  }

  const declared = new Map();
  if (action && Array.isArray(action.params)) {
    for (const pDef of action.params) {
      if (pDef && typeof pDef.name === 'string') {
        declared.set(pDef.name, pDef);
      }
    }
  }

  const allowCreds = Boolean(
    action && (action.requiresCredentials || ALLOWED_CREDENTIAL_ACTION_IDS.has(action.id))
  );
  const sanitized = {};

  for (const key of Object.keys(params)) {
    if (BLOCKED_RENDERER_PARAM_NAMES.has(key)) {
      throw new Error(`Parameter "${key}" is not allowed from renderer`);
    }
    const val = params[key];

    if (key === '_credentials') {
      if (!allowCreds) {
        throw new Error('Credentials are not accepted for this action');
      }
      if (!isPlainObject(val) || typeof val.username !== 'string' || typeof val.password !== 'string') {
        throw new Error('Invalid credentials payload');
      }
      if (val.username.includes('\0') || val.password.includes('\0')) {
        throw new Error('Credentials contain invalid null byte');
      }
      sanitized._credentials = {
        username: val.username,
        password: val.password,
      };
      continue;
    }

    if (key === '_runId') {
      if (typeof val !== 'string' || val.length === 0 || val.length > 80 || !/^[A-Za-z0-9_-]+$/.test(val)) {
        throw new Error('Invalid _runId value');
      }
      sanitized._runId = val;
      continue;
    }

    if (!declared.has(key)) {
      throw new Error(`Unknown parameter "${key}" for action "${(action && action.id) || 'unknown'}"`);
    }

    const pDef = declared.get(key);
    if (pDef.type === 'boolean') {
      if (typeof val !== 'boolean') {
        throw new Error(`Parameter "${key}" must be a boolean`);
      }
      sanitized[key] = val;
    } else if (pDef.type === 'number') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new Error(`Parameter "${key}" must be a finite number`);
      }
      sanitized[key] = val;
    } else if (pDef.type === 'string') {
      if (typeof val !== 'string' || val.includes('\0')) {
        throw new Error(`Parameter "${key}" must be a valid string`);
      }
      sanitized[key] = val;
    } else {
      throw new Error(`Unsupported parameter type for "${key}"`);
    }
  }

  return sanitized;
}

function validateReportBasename(fileName, reportsDir) {
  if (typeof fileName !== 'string' || fileName.length === 0) {
    throw new Error('Report filename must be a non-empty string');
  }
  if (fileName.includes('\0') || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
    throw new Error('Invalid report filename');
  }
  if (!/^[A-Za-z0-9._-]+\.json$/i.test(fileName)) {
    throw new Error('Report filename must be a safe .json basename');
  }
  if (reportsDir) {
    const resolvedRoot = path.resolve(reportsDir);
    const resolvedTarget = path.resolve(resolvedRoot, fileName);
    if (!isPathInsideRoot(resolvedTarget, resolvedRoot) || path.basename(resolvedTarget) !== fileName) {
      throw new Error('Report filename escapes reports directory');
    }
  }
  return fileName;
}

function validateSafeHostOrIp(val) {
  if (typeof val !== 'string' || val.length < 1 || val.length > 254) {
    throw new Error('Host or IP must be a valid string');
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9.\-:_]{0,253}$/.test(val)) {
    throw new Error('Host or IP contains invalid characters');
  }
  return val;
}

function validateCidrSubnet(val) {
  if (typeof val !== 'string') {
    throw new Error('CIDR subnet must be a string');
  }
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(val);
  if (!match) {
    throw new Error('Invalid IPv4 CIDR subnet format');
  }
  for (let i = 1; i <= 4; i++) {
    const raw = match[i];
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 0 || num > 255 || String(num) !== raw) {
      throw new Error('Invalid IPv4 octet in CIDR subnet');
    }
  }
  const prefixRaw = match[5];
  const prefix = Number(prefixRaw);
  if (!Number.isInteger(prefix) || prefix < 24 || prefix > 32 || String(prefix) !== prefixRaw) {
    throw new Error('CIDR prefix length must be between 24 and 32');
  }
  return val;
}

function validateUninstallAppPayload(appObj, lastInventory) {
  if (!isPlainObject(appObj)) {
    throw new Error('App uninstall payload must be a plain object');
  }
  if (typeof appObj.name !== 'string' || appObj.name.trim().length === 0 || appObj.name.includes('\0')) {
    throw new Error('App uninstall payload missing valid name');
  }

  for (const field of ['quietUninstall', 'uninstallString', 'wingetId']) {
    if (appObj[field] !== undefined && appObj[field] !== null) {
      if (typeof appObj[field] !== 'string' || appObj[field].includes('\0')) {
        throw new Error(`Invalid ${field} field in app uninstall payload`);
      }
    }
  }

  const quietUninstall = appObj.quietUninstall || '';
  const uninstallString = appObj.uninstallString || '';
  const wingetId = appObj.wingetId || '';
  const inv = Array.isArray(lastInventory) ? lastInventory : [];

  if (!quietUninstall && !uninstallString && !wingetId) {
    throw new Error('App uninstall payload missing uninstall identifier');
  }

  const matched = inv.find((entry) => {
    if (!entry || typeof entry !== 'object' || entry.name !== appObj.name) return false;
    if (quietUninstall && entry.quietUninstall !== quietUninstall) return false;
    if (uninstallString && entry.uninstallString !== uninstallString) return false;
    if (wingetId && entry.wingetId !== wingetId) return false;
    return true;
  });

  if (!matched) {
    throw new Error('App uninstall payload does not match scanned inventory');
  }

  return { ...matched };
}

function validateInstallerUninstallArgs(args) {
  if (!Array.isArray(args)) {
    throw new Error('Uninstall args must be an array');
  }
  for (const item of args) {
    if (typeof item !== 'string' || item.includes('\0')) {
      throw new Error('Uninstall args must be valid strings');
    }
    const lower = item.toLowerCase();
    if (lower === '-command' || lower === '/command' || lower === '-co') {
      throw new Error('Raw command uninstall is not allowed from renderer');
    }
  }

  if (args.length !== 4) {
    throw new Error('Only winget uninstall arguments are allowed from renderer');
  }

  let method = '';
  let wingetId = '';
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i].toLowerCase();
    const val = args[i + 1];
    if (flag === '-method') {
      if (method) throw new Error('Duplicate -Method flag');
      method = val;
    } else if (flag === '-wingetid') {
      if (wingetId) throw new Error('Duplicate -WingetId flag');
      wingetId = val;
    } else {
      throw new Error(`Disallowed uninstall argument: ${args[i]}`);
    }
  }

  if (method.toLowerCase() !== 'winget') {
    throw new Error('Only -Method winget is allowed from renderer');
  }
  if (!wingetId || !/^[A-Za-z0-9._+-]{1,128}$/.test(wingetId)) {
    throw new Error('Invalid winget package ID');
  }
  return ['-Method', 'winget', '-WingetId', wingetId];
}

function validateDiagTestId(testId) {
  if (testId === undefined || testId === null || testId === '') {
    return '';
  }
  if (typeof testId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(testId)) {
    throw new Error('Invalid diagnostic test ID');
  }
  return testId;
}

function validateSafePackageId(val) {
  if (typeof val !== 'string' || val.includes('\0') || PROHIBITED_PROTO_KEYS.has(val) || !SAFE_PKG_ID_RE.test(val)) {
    throw new Error('Invalid package ID');
  }
  return val;
}

function validateSafeInfName(val) {
  if (typeof val !== 'string' || CONTROL_CHAR_RE.test(val)) {
    throw new Error('Invalid INF package name');
  }
  const trimmed = val.trim();
  if (!trimmed || !SAFE_INF_NAME_RE.test(trimmed)) {
    throw new Error('Invalid INF package name (expected oem<N>.inf)');
  }
  return trimmed.toLowerCase();
}

function stripFleetSecretsDeep(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripFleetSecretsDeep(item, depth + 1));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (PROHIBITED_PROTO_KEYS.has(key) || FLEET_SECRET_KEY_RE.test(key)) continue;
    out[key] = stripFleetSecretsDeep(value[key], depth + 1);
  }
  return out;
}

function validateFleetServerUrlInput(rawUrl) {
  if (typeof rawUrl !== 'string') {
    throw new Error('serverUrl must be a string');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (/[\0\r\n\t]/.test(trimmed)) {
    throw new Error('serverUrl contains invalid control characters');
  }
  const schemeSep = trimmed.indexOf('://');
  if (schemeSep === -1) {
    throw new Error('serverUrl must include http:// or https:// scheme');
  }
  const afterScheme = trimmed.slice(schemeSep + 3);
  const pathStart = afterScheme.search(/[/?#]/);
  const authority = pathStart === -1 ? afterScheme : afterScheme.slice(0, pathStart);
  if (authority.includes('@')) {
    throw new Error('Embedded credentials in serverUrl are not allowed');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    throw new Error('Invalid serverUrl');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Embedded credentials in serverUrl are not allowed');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('serverUrl must use https:// (or http:// only for localhost / 127.0.0.1)');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) {
    throw new Error('serverUrl is missing hostname');
  }
  if (parsed.protocol === 'http:' && host !== 'localhost' && host !== '127.0.0.1') {
    throw new Error('Plain HTTP is permitted only for localhost or 127.0.0.1');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('serverUrl must not contain query strings or URL fragments');
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${normalizedPath}`;
}

function validateFleetConfig(partial) {
  if (!isPlainObject(partial)) {
    throw new Error('Fleet config update must be a plain object');
  }
  const clean = {};
  for (const key of Object.keys(partial)) {
    if (PROHIBITED_PROTO_KEYS.has(key) || FLEET_SECRET_KEY_RE.test(key)) {
      continue;
    }
    const val = partial[key];
    if (key === 'enabled') {
      clean.enabled = validateBoolean(val, 'enabled');
    } else if (key === 'serverUrl') {
      clean.serverUrl = validateFleetServerUrlInput(val);
    } else if (key === 'allowedGroups') {
      if (!Array.isArray(val) || val.length > 100) {
        throw new Error('allowedGroups must be an array with at most 100 entries');
      }
      clean.allowedGroups = val.map((g) => validateBoundedString(g, 'allowedGroups entry', 120));
    } else if (key === 'role') {
      if (typeof val !== 'string' || !VALID_FLEET_ROLES.has(val.trim().toLowerCase())) {
        throw new Error('role must be "viewer", "operator", or "admin"');
      }
      clean.role = val.trim().toLowerCase();
    } else if (key === 'maxConcurrency') {
      clean.maxConcurrency = validatePositiveInt(val, 1, 20);
    } else if (key === 'jobTtlSec') {
      clean.jobTtlSec = validatePositiveInt(val, 60, 86400);
    } else if (key === 'staleAfterHours') {
      clean.staleAfterHours = validatePositiveInt(val, 1, 8760);
    } else if (key === 'maintenanceWindows') {
      if (!Array.isArray(val) || val.length > 50) {
        throw new Error('maintenanceWindows must be an array with at most 50 entries');
      }
      clean.maintenanceWindows = val.map((item, idx) => {
        if (!isPlainObject(item)) {
          throw new Error(`maintenanceWindows[${idx}] must be a plain object`);
        }
        return stripFleetSecretsDeep(item);
      });
    } else if (key === 'automationPolicies') {
      if (!Array.isArray(val) || val.length > 100) {
        throw new Error('automationPolicies must be an array with at most 100 entries');
      }
      clean.automationPolicies = val.map((item, idx) => {
        if (!isPlainObject(item)) {
          throw new Error(`automationPolicies[${idx}] must be a plain object`);
        }
        return stripFleetSecretsDeep(item);
      });
    } else {
      throw new Error(`Disallowed fleet config key: ${key}`);
    }
  }
  return clean;
}

function validateMaintenanceRecord(rec) {
  if (!isPlainObject(rec)) {
    throw new Error('Maintenance record must be a plain object');
  }
  const stringLimits = {
    id: 64,
    timestamp: 64,
    technician: 120,
    ticketRef: 120,
    symptom: 500,
    workflowId: 120,
    findings: 2000,
    hardwareChanges: 1000,
    beforeAfter: 1000,
    notes: 2000,
  };
  const clean = {};
  for (const key of Object.keys(rec)) {
    if (PROHIBITED_PROTO_KEYS.has(key)) {
      throw new Error(`Disallowed maintenance record key: ${key}`);
    }
    const val = rec[key];
    if (Object.prototype.hasOwnProperty.call(stringLimits, key)) {
      if (val === undefined || val === null) continue;
      clean[key] = validateBoundedString(val, key, stringLimits[key]);
    } else if (key === 'actionsPerformed') {
      if (!Array.isArray(val) || val.length > 50) {
        throw new Error('actionsPerformed must be an array with at most 50 entries');
      }
      clean.actionsPerformed = val.map((item, idx) => {
        const s = validateBoundedString(item, `actionsPerformed[${idx}]`, 300).trim();
        if (!s) throw new Error(`actionsPerformed[${idx}] must be non-empty`);
        return s;
      });
    } else if (key === 'operationRefs') {
      if (!Array.isArray(val) || val.length > 50) {
        throw new Error('operationRefs must be an array with at most 50 entries');
      }
      clean.operationRefs = val.map((item, idx) => {
        const s = validateBoundedString(item, `operationRefs[${idx}]`, 120).trim();
        if (!s) throw new Error(`operationRefs[${idx}] must be non-empty`);
        return s;
      });
    } else if (key === 'attachedReports') {
      if (!Array.isArray(val) || val.length > 50) {
        throw new Error('attachedReports must be an array with at most 50 entries');
      }
      clean.attachedReports = val.map((item, idx) => {
        if (!isPlainObject(item)) {
          throw new Error(`attachedReports[${idx}] must be a plain object`);
        }
        const repPath = validateBoundedString(item.path, `attachedReports[${idx}].path`, 500).trim();
        if (!repPath) {
          throw new Error(`attachedReports[${idx}].path must be non-empty`);
        }
        const out = { path: repPath };
        if (item.kind !== undefined && item.kind !== null) {
          out.kind = validateBoundedString(item.kind, `attachedReports[${idx}].kind`, 40);
        }
        if (item.label !== undefined && item.label !== null) {
          out.label = validateBoundedString(item.label, `attachedReports[${idx}].label`, 160);
        }
        if (item.timestamp !== undefined && item.timestamp !== null) {
          out.timestamp = validateBoundedString(item.timestamp, `attachedReports[${idx}].timestamp`, 64);
        }
        return out;
      });
    } else {
      throw new Error(`Disallowed maintenance record key: ${key}`);
    }
  }
  const hasContent = Boolean(
    (clean.symptom && clean.symptom.trim())
    || (clean.findings && clean.findings.trim())
    || (clean.notes && clean.notes.trim())
    || (Array.isArray(clean.actionsPerformed) && clean.actionsPerformed.length > 0)
  );
  if (!hasContent) {
    throw new Error('Maintenance record requires non-empty symptom, findings, notes, or actionsPerformed');
  }
  return clean;
}

function validateProvisioningRequest(req) {
  if (!isPlainObject(req)) {
    throw new Error('Provisioning request must be a plain object');
  }
  const clean = {};
  const hasProfile = req.profileId !== undefined && req.profileId !== null && req.profileId !== '';
  const hasRun = req.runId !== undefined && req.runId !== null && req.runId !== '';
  if (!hasProfile && !hasRun) {
    throw new Error('Provisioning request requires profileId or runId');
  }
  if (hasProfile) {
    clean.profileId = validateSafeSlug(req.profileId, 64);
  }
  if (hasRun) {
    clean.runId = validateSafeSlug(req.runId, 100);
  }
  if (req.overrides !== undefined && req.overrides !== null) {
    if (!isPlainObject(req.overrides)) {
      throw new Error('overrides must be a plain object');
    }
    const safeOverrides = {};
    for (const key of Object.keys(req.overrides)) {
      if (PROHIBITED_PROTO_KEYS.has(key)) {
        throw new Error(`Disallowed override key: ${key}`);
      }
      const val = req.overrides[key];
      if (val === null || val === undefined || typeof val === 'boolean') {
        safeOverrides[key] = val;
      } else if (typeof val === 'string') {
        safeOverrides[key] = validateBoundedString(val, `overrides.${key}`, 500);
      } else if (Array.isArray(val)) {
        if (val.length > 100) throw new Error(`overrides.${key} exceeds maximum length`);
        safeOverrides[key] = val.map((item, idx) => validateBoundedString(item, `overrides.${key}[${idx}]`, 256));
      } else {
        throw new Error(`Invalid value type for overrides.${key}`);
      }
    }
    clean.overrides = safeOverrides;
  } else {
    clean.overrides = {};
  }
  clean.dryRun = req.dryRun === undefined ? false : validateBoolean(req.dryRun, 'dryRun');
  clean.maxRetries = req.maxRetries === undefined ? 1 : validatePositiveInt(req.maxRetries, 0, 5);
  if (req.stopAfterStepId !== undefined && req.stopAfterStepId !== null && req.stopAfterStepId !== '') {
    clean.stopAfterStepId = validateSafeSlug(req.stopAfterStepId, 64);
  }
  return clean;
}

function validateWinPeUsbRequest(req) {
  if (!isPlainObject(req)) {
    throw new Error('WinPE USB request must be a plain object');
  }
  const diskNumber = validatePositiveInt(req.diskNumber, 0, 255);
  const confirmRaw = validateBoundedString(req.confirmDeviceName, 'confirmDeviceName', 200);
  if (CONTROL_CHAR_RE.test(confirmRaw) || !confirmRaw.trim()) {
    throw new Error('confirmDeviceName must be a non-empty string without control characters');
  }
  const clean = {
    diskNumber,
    confirmDeviceName: confirmRaw.trim(),
    mode: 'Preview',
  };
  if (req.targetFriendlyName !== undefined && req.targetFriendlyName !== null && req.targetFriendlyName !== '') {
    const tgt = validateBoundedString(req.targetFriendlyName, 'targetFriendlyName', 200);
    if (CONTROL_CHAR_RE.test(tgt)) {
      throw new Error('targetFriendlyName contains invalid control characters');
    }
    clean.targetFriendlyName = tgt.trim();
  }
  if (req.workspaceDir !== undefined && req.workspaceDir !== null && req.workspaceDir !== '') {
    const ws = validateBoundedString(req.workspaceDir, 'workspaceDir', 500);
    if (CONTROL_CHAR_RE.test(ws) || TRAVERSAL_SEGMENT_RE.test(ws) || WINPE_CMD_META_RE.test(ws)) {
      throw new Error('workspaceDir contains invalid or disallowed characters');
    }
    clean.workspaceDir = ws.trim();
  }
  if (req.mode !== undefined && req.mode !== null && req.mode !== '') {
    if (typeof req.mode !== 'string' || !VALID_WINPE_USB_MODES.has(req.mode)) {
      throw new Error('mode must be "Preview" or "Apply"');
    }
    clean.mode = req.mode;
  }
  return clean;
}

function validateCertFingerprint(fp) {
  if (typeof fp !== 'string' || fp.includes('\0')) {
    throw new Error('Certificate fingerprint must be a string');
  }
  const cleaned = fp.replace(/[:\s]+/g, '');
  if (!/^[A-Fa-f0-9]{64}$/.test(cleaned)) {
    throw new Error('Invalid SHA-256 certificate fingerprint (expected 64 hex characters)');
  }
  return cleaned.toUpperCase();
}

function validateFleetCtrlSignIn(req) {
  if (!isPlainObject(req)) {
    throw new Error('Sign-in request must be a plain object');
  }
  const serverUrl = normalizeServerUrl(req.serverUrl);
  if (typeof req.username !== 'string' || CONTROL_CHAR_RE.test(req.username)) {
    throw new Error('Username must be a valid string');
  }
  const username = req.username.trim();
  if (!username || username.length > 128) {
    throw new Error('Username must be between 1 and 128 characters');
  }
  if (typeof req.password !== 'string' || req.password.includes('\0') || req.password.length < 1 || req.password.length > 512) {
    throw new Error('Password must be a non-empty string up to 512 characters');
  }
  let token2fa = '';
  if (req.token2fa !== undefined && req.token2fa !== null) {
    if (typeof req.token2fa !== 'string' || CONTROL_CHAR_RE.test(req.token2fa) || req.token2fa.length > 32) {
      throw new Error('2FA token must be a string up to 32 characters');
    }
    token2fa = req.token2fa.trim();
  }
  return {
    serverUrl,
    username,
    password: req.password,
    token2fa,
  };
}

function validateFleetCtrlActionReq(req) {
  if (!isPlainObject(req)) {
    throw new Error('Fleet action request must be a plain object');
  }
  const clean = {
    actionId: validateSafeSlug(req.actionId, 80),
  };
  if (req.targetIds !== undefined && req.targetIds !== null) {
    if (!Array.isArray(req.targetIds)) {
      throw new Error('targetIds must be an array');
    }
    clean.targetIds = req.targetIds.map((id, idx) => {
      const s = validateBoundedString(id, `targetIds[${idx}]`, 256);
      if (!s.trim()) {
        throw new Error(`targetIds[${idx}] must be non-empty`);
      }
      return s;
    });
  }
  if (req.formValues !== undefined && req.formValues !== null) {
    if (!isPlainObject(req.formValues)) {
      throw new Error('formValues must be a plain object');
    }
    const safeForm = {};
    for (const key of Object.keys(req.formValues)) {
      if (PROHIBITED_PROTO_KEYS.has(key)) {
        throw new Error(`Disallowed formValues key: ${key}`);
      }
      safeForm[key] = req.formValues[key];
    }
    clean.formValues = safeForm;
  }
  if (req.confirmText !== undefined && req.confirmText !== null) {
    clean.confirmText = validateBoundedString(req.confirmText, 'confirmText', 256);
  }
  if (req.targetNames !== undefined && req.targetNames !== null) {
    if (!isPlainObject(req.targetNames)) {
      throw new Error('targetNames must be a plain object');
    }
    const safeNames = {};
    for (const key of Object.keys(req.targetNames)) {
      if (PROHIBITED_PROTO_KEYS.has(key)) {
        throw new Error(`Disallowed targetNames key: ${key}`);
      }
      safeNames[key] = validateBoundedString(req.targetNames[key], `targetNames.${key}`, 256);
    }
    clean.targetNames = safeNames;
  }
  if (req.timeoutMs !== undefined && req.timeoutMs !== null) {
    clean.timeoutMs = validatePositiveInt(req.timeoutMs, 1000, 600000);
  }
  return clean;
}

function validateWebUiTarget(req) {
  if (!isPlainObject(req)) {
    throw new Error('Web UI target must be a plain object');
  }
  let nodeId = '';
  if (req.nodeId !== undefined && req.nodeId !== null) {
    const rawNodeId = validateBoundedString(req.nodeId, 'nodeId', 256).trim();
    if (rawNodeId && !SAFE_WEBUI_NODE_ID_RE.test(rawNodeId)) {
      throw new Error('Invalid MeshCentral device node ID');
    }
    nodeId = rawNodeId;
  }
  let section = '';
  if (req.section !== undefined && req.section !== null) {
    if (typeof req.section !== 'string' || req.section.includes('\0')) {
      throw new Error('section must be a valid string');
    }
    const cleanSection = req.section.trim().toLowerCase();
    if (!ALLOWED_WEBUI_SECTIONS.has(cleanSection)) {
      throw new Error(`Unsupported Web UI section: ${cleanSection}`);
    }
    section = cleanSection;
  }
  return { nodeId, section };
}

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
const ALLOWED_BIOS_MODES = new Set(['Preview', 'Apply']);
const SAFE_GPU_FLASHER_RE = /^(nvflash64?|amdvbflash|atiflash)\.exe$/i;

function validateBiosFilePath(rawPath, label = 'path', { allowEmpty = false } = {}) {
  if (rawPath === undefined || rawPath === null || rawPath === '') {
    if (allowEmpty) return '';
    throw new Error(`${label} is required`);
  }
  if (typeof rawPath !== 'string' || CONTROL_CHAR_RE.test(rawPath) || rawPath.length > 500) {
    throw new Error(`Invalid ${label}`);
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    if (allowEmpty) return '';
    throw new Error(`${label} is required`);
  }
  if (isUncPath(trimmed)) {
    throw new Error(`${label} must not be a UNC path`);
  }
  if (TRAVERSAL_SEGMENT_RE.test(trimmed)) {
    throw new Error(`${label} must not contain path traversal segments`);
  }
  return trimmed;
}

function validateBiosActionReq(req) {
  if (!isPlainObject(req)) {
    throw new Error('BIOS action request must be a plain object');
  }
  const operation = typeof req.operation === 'string' ? req.operation.trim() : '';
  if (!ALLOWED_BIOS_OPERATIONS.has(operation)) {
    throw new Error(`Unsupported BIOS operation: ${String(req.operation)}`);
  }
  let mode = 'Preview';
  if (req.mode !== undefined && req.mode !== null && req.mode !== '') {
    if (typeof req.mode !== 'string' || !ALLOWED_BIOS_MODES.has(req.mode)) {
      throw new Error(`Invalid BIOS mode: ${String(req.mode)}`);
    }
    mode = req.mode;
  }
  const gpuIndex = (req.gpuIndex === undefined || req.gpuIndex === null)
    ? 0
    : validatePositiveInt(req.gpuIndex, 0, 15);
  const confirmDangerous = req.confirmDangerous === undefined
    ? false
    : validateBoolean(req.confirmDangerous, 'confirmDangerous');

  const packagePath = validateBiosFilePath(req.packagePath, 'packagePath', {
    allowEmpty: operation !== 'LaunchCpuBiosUpdater' && operation !== 'LaunchGpuBiosUpdater' && operation !== 'InspectPackage',
  });
  const flasherPath = validateBiosFilePath(req.flasherPath, 'flasherPath', { allowEmpty: true });
  if (flasherPath) {
    const baseName = path.win32.basename(flasherPath);
    if (!SAFE_GPU_FLASHER_RE.test(baseName)) {
      throw new Error(`Disallowed GPU flasher executable: ${baseName}`);
    }
  }

  return {
    operation,
    mode,
    packagePath,
    flasherPath,
    gpuIndex,
    confirmDangerous,
  };
}

module.exports = {
  createSenderValidator,
  wrapIpcHandler,
  ALLOWED_DIAG_SCRIPTS,
  ALLOWED_AI_SCRIPTS,
  validateAiArgs,
  ALLOWED_NETWORK_ACTION_IDS,
  ALLOWED_ADV_DIAG_TOOL_IDS,
  ALLOWED_OPEN_FOLDERS,
  ALLOWED_CLEANUP_MODES,
  ALLOWED_SETTINGS_KEYS,
  validateSettingsPartial,
  BLOCKED_RENDERER_PARAM_NAMES,
  SAFE_OPEN_EXTENSIONS,
  BLOCKED_OPEN_EXTENSIONS,
  validateCanonicalPath,
  validateActionParams,
  validateReportBasename,
  validatePositiveInt,
  validateSafeSlug,
  validateSafeHostOrIp,
  validateCidrSubnet,
  validateUninstallAppPayload,
  validateInstallerUninstallArgs,
  validateDiagTestId,
  validateSafePackageId,
  validateSafeInfName,
  validateFleetConfig,
  validateCertFingerprint,
  validateFleetCtrlSignIn,
  validateFleetCtrlActionReq,
  validateWebUiTarget,
  validateMaintenanceRecord,
  validateProvisioningRequest,
  validateWinPeUsbRequest,
  ALLOWED_BIOS_OPERATIONS,
  SAFE_GPU_FLASHER_RE,
  validateBiosFilePath,
  validateBiosActionReq,
};
