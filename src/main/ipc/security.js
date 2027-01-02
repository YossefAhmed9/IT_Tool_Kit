'use strict';

const net = require('net');
const path = require('path');
const { fileURLToPath } = require('url');

const DIAG_SCRIPT_ALLOWLIST = new Set([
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

const AI_ENV_TEMPLATES = new Set(['ml_basic', 'dl_cpu', 'dl_cuda', 'nlp', 'cv']);

const AI_TAB_ALLOWLIST = new Map([
  ['ai_gpu.ps1', { allowArgs: false }],
  ['ai_python.ps1', { allowArgs: false }],
  ['ai_llm.ps1', { allowArgs: false }],
  ['ai_virt.ps1', { allowArgs: false }],
  ['ai_env_create.ps1', { allowArgs: true, allowOffline: true }],
  ['ai_env_test.ps1', { allowArgs: true, allowOffline: false }],
]);

const NETWORK_ACTION_ALLOWLIST = new Set([
  'net_ping',
  'net_dns',
  'net_port',
  'net_reach',
  'net_trace',
  'net_wifi_profiles',
  'net_ipconfig',
  'net_connections',
  'net_discover',
  'dns_flush',
]);

const BLOCKED_OPEN_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.ps1',
  '.psm1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.msi',
  '.msp',
  '.scr',
  '.com',
  '.pif',
  '.hta',
  '.lnk',
  '.reg',
  '.wsf',
  '.wsh',
]);

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const SAFE_TEST_ID_RE = /^[A-Za-z0-9_-]{0,64}$/;
const SAFE_REPORT_JSON_RE = /^[A-Za-z0-9._-]+\.json$/;
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WIN_ABS_PATH_RE = /^[a-zA-Z]:[\\/]/;
const UNC_PATH_RE = /^\\\\[^\\/\s]+[\\/][^\\/\s]+/;
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))*\.?$/;

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function isPathInside(candidate, root, caseInsensitive = process.platform === 'win32') {
  const c = caseInsensitive ? candidate.toLowerCase() : candidate;
  const r = caseInsensitive ? root.toLowerCase() : root;
  const sep = (r.includes('\\') && !r.includes('/')) ? '\\' : path.sep;
  const normRoot = r.endsWith(sep) ? r.slice(0, -1) : r;
  return c === normRoot || c.startsWith(normRoot + sep);
}

function validateIpcSender(event, getMainWindow, rendererDir) {
  const win = typeof getMainWindow === 'function' ? getMainWindow() : getMainWindow;
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
    throw new Error('Unauthorized IPC sender: window unavailable');
  }
  if (!event || !event.sender || !win.webContents || event.sender.id !== win.webContents.id) {
    throw new Error('Unauthorized IPC sender');
  }

  if (event.senderFrame) {
    if (win.webContents.mainFrame && event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Unauthorized IPC sender: non-main frame');
    }
    const rawUrl = event.senderFrame.url;
    if (rawUrl) {
      let filePath;
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'file:') {
          throw new Error('Unauthorized IPC sender: non-file origin');
        }
        filePath = fileURLToPath(parsed);
      } catch (err) {
        if (err && String(err.message).startsWith('Unauthorized IPC sender')) throw err;
        throw new Error('Unauthorized IPC sender: invalid frame URL');
      }
      const resolvedFile = path.resolve(filePath);
      const resolvedRenderer = path.resolve(rendererDir);
      if (!isPathInside(resolvedFile, resolvedRenderer, process.platform === 'win32')) {
        throw new Error('Unauthorized IPC sender: frame outside renderer directory');
      }
    }
  }
  return true;
}

function createSecureIpcRegistrar(ipcMain, getMainWindow, rendererDir) {
  return {
    handle(channel, validatorOrHandler, maybeHandler) {
      const validator = typeof maybeHandler === 'function' ? validatorOrHandler : null;
      const handler = typeof maybeHandler === 'function' ? maybeHandler : validatorOrHandler;
      ipcMain.handle(channel, async (event, ...args) => {
        validateIpcSender(event, getMainWindow, rendererDir);
        if (validator) validator(args);
        return handler(event, ...args);
      });
    },
  };
}

function assertSafeId(val, label = 'id', maxLen = 80) {
  if (typeof val !== 'string' || val.length === 0 || val.length > maxLen || !SAFE_ID_RE.test(val)) {
    throw new Error(`Invalid ${label}: ${String(val)}`);
  }
  return val;
}

function assertSafeRelativeScript(relScript, scriptsRoot) {
  if (typeof relScript !== 'string' || !relScript.trim()) {
    throw new Error('Invalid script path: empty');
  }
  if (relScript.includes('\0')) {
    throw new Error('Invalid script path: contains NUL byte');
  }
  const normalized = relScript.replace(/\\/g, '/').trim();
  if (normalized.startsWith('/') || WIN_ABS_PATH_RE.test(normalized) || UNC_PATH_RE.test(relScript)) {
    throw new Error(`Invalid script path: absolute path rejected (${relScript})`);
  }
  const segments = normalized.split('/');
  if (segments.some((s) => s === '..' || s === '' || s === '.')) {
    throw new Error(`Invalid script path: traversal rejected (${relScript})`);
  }
  if (!normalized.toLowerCase().endsWith('.ps1')) {
    throw new Error(`Invalid script path: must be a .ps1 file (${relScript})`);
  }
  const resolvedRoot = path.resolve(scriptsRoot);
  const resolvedTarget = path.resolve(resolvedRoot, ...segments);
  if (!isPathInside(resolvedTarget, resolvedRoot, process.platform === 'win32') || resolvedTarget === resolvedRoot) {
    throw new Error(`Invalid script path: escapes scripts directory (${relScript})`);
  }
  return resolvedTarget;
}

function validateOpenPath(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    throw new Error('Invalid path: empty');
  }
  if (targetPath.includes('\0')) {
    throw new Error('Invalid path: contains NUL byte');
  }
  const trimmed = targetPath.trim();

  const isWinAbs = WIN_ABS_PATH_RE.test(trimmed) || UNC_PATH_RE.test(trimmed);
  const isPosixAbs = trimmed.startsWith('/');
  if (!isWinAbs && !isPosixAbs) {
    if (URI_SCHEME_RE.test(trimmed)) {
      throw new Error(`Invalid path: URI scheme rejected (${trimmed})`);
    }
    throw new Error(`Invalid path: must be an absolute path (${trimmed})`);
  }
  if (!isWinAbs && URI_SCHEME_RE.test(trimmed)) {
    throw new Error(`Invalid path: URI scheme rejected (${trimmed})`);
  }

  const ext = (isWinAbs ? path.win32.extname(trimmed) : path.extname(trimmed)).toLowerCase();
  if (BLOCKED_OPEN_EXTENSIONS.has(ext)) {
    throw new Error(`Blocked executable/script extension: ${ext}`);
  }
  return isWinAbs ? path.win32.normalize(trimmed) : path.resolve(trimmed);
}

function validateOpenFolder(kindOrPath, roots = {}) {
  const known = {
    logs: roots.writableRoot ? path.join(roots.writableRoot, 'logs') : null,
    reports: roots.writableRoot ? path.join(roots.writableRoot, 'reports') : null,
    config: roots.writableRoot ? path.join(roots.writableRoot, 'config') : null,
    root: roots.externalRoot || null,
  };
  if (typeof kindOrPath !== 'string' || !kindOrPath.trim()) {
    throw new Error('Invalid folder target');
  }
  if (Object.prototype.hasOwnProperty.call(known, kindOrPath) && known[kindOrPath]) {
    return known[kindOrPath];
  }
  const canonical = validateOpenPath(kindOrPath);
  const allowedRoots = [roots.writableRoot, roots.externalRoot]
    .filter(Boolean)
    .map((r) => path.resolve(r));
  const insideAllowed = allowedRoots.some((root) => isPathInside(canonical, root, process.platform === 'win32'));
  if (!insideAllowed) {
    throw new Error('Folder path is outside allowed toolkit directories');
  }
  return canonical;
}

function validateDiagRunOne(script, testId) {
  if (typeof script !== 'string' || !DIAG_SCRIPT_ALLOWLIST.has(script)) {
    throw new Error(`Disallowed diagnostic script: ${String(script)}`);
  }
  if (testId !== undefined && testId !== null && testId !== '') {
    if (typeof testId !== 'string' || !SAFE_TEST_ID_RE.test(testId)) {
      throw new Error(`Invalid diagnostic test ID: ${String(testId)}`);
    }
  }
  return true;
}

function validateAiTabCall(script, args = []) {
  if (typeof script !== 'string' || !AI_TAB_ALLOWLIST.has(script)) {
    throw new Error(`Disallowed AI tab script: ${String(script)}`);
  }
  if (args === undefined || args === null) args = [];
  if (!Array.isArray(args)) {
    throw new Error('Invalid AI tab args: expected array');
  }
  const spec = AI_TAB_ALLOWLIST.get(script);
  if (!spec.allowArgs) {
    if (args.length > 0) {
      throw new Error(`AI script ${script} does not accept arguments`);
    }
    return true;
  }

  // Only ['-Template', <validTemplate>] and optional '-Offline' (for ai_env_create.ps1)
  if (args.length < 2 || args.length > 3) {
    throw new Error(`Invalid argument count for ${script}`);
  }
  if (args[0] !== '-Template' || !AI_ENV_TEMPLATES.has(args[1])) {
    throw new Error(`Invalid -Template argument for ${script}`);
  }
  if (args.length === 3) {
    if (!spec.allowOffline || args[2] !== '-Offline') {
      throw new Error(`Unexpected argument "${String(args[2])}" for ${script}`);
    }
  }
  return true;
}

function validateAiDeleteEnv(template) {
  if (typeof template !== 'string' || !AI_ENV_TEMPLATES.has(template)) {
    throw new Error(`Invalid AI environment template: ${String(template)}`);
  }
  return true;
}

const NUMERIC_BOUNDS = {
  fontScale: [0.5, 2.5],
  installTimeoutSec: [60, 7200],
  logRetentionDays: [1, 3650],
};

function validateSettingsPartial(partial, defaultSettings) {
  if (!isPlainObject(partial)) {
    throw new Error('Invalid settings payload: expected plain object');
  }
  const sanitized = {};
  for (const key of Object.keys(partial)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      throw new Error(`Forbidden settings key: ${key}`);
    }
    if (!Object.prototype.hasOwnProperty.call(defaultSettings, key)) {
      continue;
    }
    const val = partial[key];
    const expectedType = typeof defaultSettings[key];
    if (typeof val !== expectedType) {
      throw new Error(`Invalid type for setting "${key}": expected ${expectedType}`);
    }
    if (expectedType === 'number') {
      if (!Number.isFinite(val)) {
        throw new Error(`Invalid number for setting "${key}"`);
      }
      if (Object.prototype.hasOwnProperty.call(NUMERIC_BOUNDS, key)) {
        const [min, max] = NUMERIC_BOUNDS[key];
        if (val < min || val > max) {
          throw new Error(`Setting "${key}" out of bounds (${min}-${max})`);
        }
      }
    }
    if (expectedType === 'string' && val.length > 1024) {
      throw new Error(`Setting "${key}" exceeds maximum length`);
    }
    sanitized[key] = val;
  }
  return sanitized;
}

function validateActionRun(id, mode, params) {
  assertSafeId(id, 'actionId');
  const effectiveMode = mode === undefined ? 'Apply' : mode;
  if (!['Preview', 'Apply', 'Undo'].includes(effectiveMode)) {
    throw new Error(`Invalid action mode: ${String(effectiveMode)}`);
  }
  if (params !== undefined && params !== null && !isPlainObject(params)) {
    throw new Error('Invalid action params: expected plain object');
  }
  if (params) {
    for (const key of Object.keys(params)) {
      if (FORBIDDEN_PROTO_KEYS.has(key)) {
        throw new Error(`Forbidden parameter key: ${key}`);
      }
    }
  }
  return true;
}

function validateReportFileNames(files) {
  if (!Array.isArray(files)) {
    throw new Error('Invalid report files list: expected array');
  }
  for (const f of files) {
    if (typeof f !== 'string' || f.includes('/') || f.includes('\\') || f.includes('..') || !SAFE_REPORT_JSON_RE.test(f)) {
      throw new Error(`Invalid report file name: ${String(f)}`);
    }
  }
  return files;
}

function validateSafeHost(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 253) return false;
  if (/[\s;|&$`<>'"\\]/.test(trimmed)) return false;
  if (trimmed.startsWith('-')) return false;
  if (net.isIP(trimmed) !== 0) return true;
  return HOSTNAME_RE.test(trimmed);
}

function validatePort(port) {
  const num = Number(port);
  return Number.isInteger(num) && num >= 1 && num <= 65535;
}

function validatePrivateCidr(cidr) {
  if (typeof cidr !== 'string') return false;
  const match = cidr.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
  if (!match) return false;
  const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  const prefix = Number(match[5]);
  if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return false;
  if (!Number.isInteger(prefix) || prefix < 24 || prefix > 30) return false;

  const [a, b] = octets;
  const isRfc1918 = (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
  const isLinkLocal = (a === 169 && b === 254);
  return isRfc1918 || isLinkLocal;
}

function validateWingetUninstallPayload(payload) {
  if (!isPlainObject(payload)) {
    throw new Error('Invalid uninstall payload: expected { method: "winget", wingetId }');
  }
  if (payload.method !== 'winget') {
    throw new Error(`Unsupported uninstall method: ${String(payload.method)}`);
  }
  if (typeof payload.wingetId !== 'string' || !/^[A-Za-z0-9._+-]{2,128}$/.test(payload.wingetId)) {
    throw new Error('Invalid wingetId');
  }
  return ['-Method', 'winget', '-WingetId', payload.wingetId];
}

module.exports = {
  DIAG_SCRIPT_ALLOWLIST,
  AI_ENV_TEMPLATES,
  AI_TAB_ALLOWLIST,
  NETWORK_ACTION_ALLOWLIST,
  BLOCKED_OPEN_EXTENSIONS,
  isPlainObject,
  isPathInside,
  validateIpcSender,
  createSecureIpcRegistrar,
  assertSafeId,
  assertSafeRelativeScript,
  validateOpenPath,
  validateOpenFolder,
  validateDiagRunOne,
  validateAiTabCall,
  validateAiDeleteEnv,
  validateSettingsPartial,
  validateActionRun,
  validateReportFileNames,
  validateSafeHost,
  validatePort,
  validatePrivateCidr,
  validateWingetUninstallPayload,
};
