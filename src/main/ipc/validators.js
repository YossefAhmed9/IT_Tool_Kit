'use strict';

const fs = require('fs');
const path = require('path');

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

module.exports = {
  createSenderValidator,
  wrapIpcHandler,
  ALLOWED_DIAG_SCRIPTS,
  ALLOWED_AI_SCRIPTS,
  validateAiArgs,
  ALLOWED_NETWORK_ACTION_IDS,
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
};
