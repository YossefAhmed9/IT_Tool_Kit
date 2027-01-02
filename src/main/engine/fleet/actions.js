'use strict';

const fs = require('fs');
const path = require('path');
const { canonicalizeScriptPath } = require('../security-utils');

const DEFAULT_TOOLKIT_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

const EXCLUDED_COMMANDS = new Set(['config', 'indexagenterrorlog', 'serverversion']);

const FLEET_ACTION_TABS = [
  'power',
  'message',
  'run',
  'files',
  'quick',
  'remote',
  'info',
  'manage',
  'admin',
];

const QUICK_SCRIPT_ALLOWLIST = new Set([
  'fleet_start_app.ps1',
  'fleet_close_app.ps1',
  'fleet_signout_user.ps1',
  'fleet_lock_screen.ps1',
  'fleet_lab_cleanup.ps1',
  'fleet_install_catalog_app.ps1',
  'fleet_quick_status.ps1',
]);

const SENSITIVE_ARG_FLAGS = new Set([
  '--pass',
  '--loginpass',
  '--loginkey',
  '--token',
  '--loginkeyfile',
]);

const SAFE_WINGET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{1,127}$/;
const SAFE_PROCESS_NAME_RE = /^[A-Za-z0-9._ -]{1,80}$/;
const SAFE_APP_NAME_RE = /^[A-Za-z0-9._:\\/() -]{1,200}$/;
const SAFE_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/;
const SAFE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SAFE_TOPIC_RE = /^[A-Za-z0-9]+$/;
const SAFE_PARAM_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const SAFE_SHARING_TYPES = new Set(['desktop', 'terminal', 'files', 'http', 'https']);
const SAFE_CONSENT_VALUES = new Set(['notify', 'prompt', 'none']);
const SAFE_REPORT_TYPES = new Set(['sessions', 'traffic', 'logins', 'db']);
const SAFE_GROUPBY_VALUES = new Set(['user', 'day', 'device']);
const SAFE_ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?$/;
const SAFE_RIGHTS_TOKEN_RE = /^(?:none|full|[a-z,]+)$/i;

const DEVICE_GROUP_PERMISSION_FLAGS = [
  'fullrights',
  'editgroup',
  'manageusers',
  'managedevices',
  'remotecontrol',
  'agentconsole',
  'serverfiles',
  'wakedevices',
  'notes',
  'desktopviewonly',
  'limiteddesktop',
  'noterminal',
  'nofiles',
  'noamt',
  'limitedevents',
  'chatnotify',
  'uninstall',
];

const DEVICE_PERMISSION_FLAGS = [
  'fullrights',
  'remotecontrol',
  'agentconsole',
  'serverfiles',
  'wakedevices',
  'notes',
  'desktopviewonly',
  'limiteddesktop',
  'noterminal',
  'nofiles',
  'noamt',
  'limitedevents',
  'chatnotify',
  'uninstall',
];

function cleanSingleLine(val, label, { required = false, maxLen = 500 } = {}) {
  const s = val === null || val === undefined ? '' : String(val);
  if (s.includes('\0')) {
    throw new Error(`${label} contains invalid null byte`);
  }
  const trimmed = s.trim();
  if (/[\r\n]/.test(trimmed)) {
    throw new Error(`${label} must be a single line`);
  }
  if (required && !trimmed) {
    throw new Error(`${label} is required`);
  }
  if (trimmed.length > maxLen) {
    throw new Error(`${label} exceeds maximum length (${maxLen})`);
  }
  return trimmed;
}

function cleanMultiLine(val, label, { required = false, maxLen = 8000 } = {}) {
  const s = val === null || val === undefined ? '' : String(val);
  if (s.includes('\0')) {
    throw new Error(`${label} contains invalid null byte`);
  }
  const trimmed = s.trim();
  if (required && !trimmed) {
    throw new Error(`${label} is required`);
  }
  if (trimmed.length > maxLen) {
    throw new Error(`${label} exceeds maximum length (${maxLen})`);
  }
  return trimmed;
}

function cleanOptionalInt(val, label, { min = 0, max = 2147483647, required = false } = {}) {
  if (val === null || val === undefined || String(val).trim() === '') {
    if (required) throw new Error(`${label} is required`);
    return null;
  }
  const raw = String(val).trim();
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`${label} must be an integer`);
  }
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    throw new Error(`${label} must be between ${min} and ${max}`);
  }
  return num;
}

function cleanHttpUrl(val, label) {
  const urlStr = cleanSingleLine(val, label, { required: true, maxLen: 2048 });
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch (_) {
    throw new Error(`${label} must be a valid http:// or https:// URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} must use http:// or https://`);
  }
  return parsed.toString();
}

function psSingleQuote(value) {
  const str = String(value === null || value === undefined ? '' : value);
  if (str.includes('\0') || /[\r\n]/.test(str)) {
    throw new Error('Quick script parameter contains unsafe control characters');
  }
  return `'${str.replace(/'/g, "''")}'`;
}

function redactArgsForDisplay(args) {
  if (!Array.isArray(args)) return [];
  const out = [];
  let redactNext = false;
  for (const item of args) {
    const str = String(item);
    if (redactNext) {
      out.push('[REDACTED]');
      redactNext = false;
      continue;
    }
    const lower = str.toLowerCase();
    if (SENSITIVE_ARG_FLAGS.has(lower)) {
      out.push(str);
      redactNext = true;
      continue;
    }
    let matchedEq = false;
    for (const flag of SENSITIVE_ARG_FLAGS) {
      if (lower.startsWith(`${flag}=`)) {
        out.push(`${str.slice(0, flag.length + 1)}[REDACTED]`);
        matchedEq = true;
        break;
      }
    }
    if (!matchedEq) {
      out.push(str);
    }
  }
  return out;
}

function loadQuickScript(scriptName, params = {}, toolkitRoot = '') {
  const cleanName = cleanSingleLine(scriptName, 'Quick script name', { required: true, maxLen: 100 });
  if (!QUICK_SCRIPT_ALLOWLIST.has(cleanName)) {
    throw new Error(`Quick script is not in the reviewed allowlist: ${cleanName}`);
  }

  const root = (typeof toolkitRoot === 'string' && toolkitRoot.trim())
    ? toolkitRoot.trim()
    : DEFAULT_TOOLKIT_ROOT;
  const scriptsDir = path.join(root, 'scripts', 'fleet');
  const scriptPath = canonicalizeScriptPath(scriptsDir, cleanName);

  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Quick script not found: scripts/fleet/${cleanName}`);
  }

  const body = fs.readFileSync(scriptPath, 'utf8').replace(/^\uFEFF/, '');
  const paramTokens = [];
  if (params && typeof params === 'object') {
    for (const key of Object.keys(params)) {
      const val = params[key];
      if (val === undefined || val === null || val === '') continue;
      if (!SAFE_PARAM_NAME_RE.test(key)) {
        throw new Error(`Invalid quick script parameter name: ${key}`);
      }
      paramTokens.push(`-${key} ${psSingleQuote(val)}`);
    }
  }

  const suffix = paramTokens.length > 0 ? ` ${paramTokens.join(' ')}` : '';
  return `& {\n${body}\n}${suffix}`;
}

function permFields(flagNames) {
  return flagNames.map((name) => ({
    name,
    label: name,
    type: 'checkbox',
    required: false,
    default: false,
  }));
}

function appendBooleanFlags(args, form, flagNames) {
  for (const name of flagNames) {
    if (form[name] === true) {
      args.push(`--${name}`);
    }
  }
}

function buildMessageArgs(targetId, form, includeTimeout) {
  const msg = cleanMultiLine(form.msg, 'Message', { required: true, maxLen: 2000 });
  const args = ['--id', targetId, '--msg', msg];
  const title = cleanSingleLine(form.title, 'Title', { required: false, maxLen: 120 });
  if (title) args.push('--title', title);
  if (includeTimeout) {
    const timeout = cleanOptionalInt(form.timeout, 'Timeout (ms)', { min: 0, max: 86400000 });
    if (timeout !== null) args.push('--timeout', String(timeout));
  }
  return args;
}

function makePowerAction(id, label, description, flag, level, amtOnly = false) {
  return {
    id,
    tab: 'power',
    label,
    description,
    command: 'DevicePower',
    level,
    targetMode: 'many',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: true,
    parseJson: false,
    amtOnly,
    fields: [],
    buildArgs(targetId) {
      return [flag, '--id', targetId];
    },
  };
}

function makeQuickAction({
  id,
  label,
  description,
  scriptName,
  level,
  runAsUser = false,
  fields = [],
  extractParams = () => ({}),
}) {
  return {
    id,
    tab: 'quick',
    label,
    description,
    command: 'RunCommand',
    level,
    targetMode: 'many',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    scriptName,
    fields,
    buildArgs(targetId, form, ctx) {
      const params = extractParams(form || {});
      const script = loadQuickScript(scriptName, params, ctx && ctx.toolkitRoot);
      const args = ['--id', targetId, '--run', script, '--powershell', '--reply'];
      if (runAsUser) args.push('--runasuser');
      return args;
    },
  };
}

const FLEET_ACTION_REGISTRY = [
  // ---- Power ----
  makePowerAction('power_wake', 'Wake', 'Send Wake-on-LAN packet to selected PCs.', '--wake', 'B', false),
  makePowerAction('power_sleep', 'Sleep', 'Place selected PCs into low-power sleep.', '--sleep', 'C', false),
  makePowerAction('power_reset', 'Restart', 'Restart selected PCs.', '--reset', 'C', false),
  makePowerAction('power_off', 'Shut down', 'Power off selected PCs.', '--off', 'C', false),
  makePowerAction('power_amt_on', 'AMT Power On', 'Power on Intel AMT devices out-of-band.', '--amton', 'C', true),
  makePowerAction('power_amt_off', 'AMT Power Off', 'Power off Intel AMT devices out-of-band.', '--amtoff', 'C', true),
  makePowerAction('power_amt_reset', 'AMT Reset', 'Reset Intel AMT devices out-of-band.', '--amtreset', 'C', true),

  // ---- Message ----
  {
    id: 'device_message',
    tab: 'message',
    label: 'Message box (PC)',
    description: 'Display a modal message box on selected PCs.',
    command: 'DeviceMessage',
    level: 'B',
    targetMode: 'many',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: true,
    parseJson: false,
    fields: [
      { name: 'msg', label: 'Message', type: 'textarea', required: true, placeholder: 'Lab notice...' },
      { name: 'title', label: 'Title', type: 'text', required: false, default: 'IT Support', placeholder: 'IT Support' },
      { name: 'timeout', label: 'Auto-close (ms, 0 = manual)', type: 'number', required: false, min: 0, max: 86400000, default: 120000 },
    ],
    buildArgs: (targetId, form) => buildMessageArgs(targetId, form, true),
  },
  {
    id: 'group_message',
    tab: 'message',
    label: 'Message box (Lab)',
    description: 'Display a modal message box on all PCs in selected labs.',
    command: 'GroupMessage',
    level: 'B',
    targetMode: 'group',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: true,
    parseJson: false,
    fields: [
      { name: 'msg', label: 'Message', type: 'textarea', required: true, placeholder: 'Lab notice...' },
      { name: 'title', label: 'Title', type: 'text', required: false, default: 'IT Support', placeholder: 'IT Support' },
      { name: 'timeout', label: 'Auto-close (ms, 0 = manual)', type: 'number', required: false, min: 0, max: 86400000, default: 120000 },
    ],
    buildArgs: (targetId, form) => buildMessageArgs(targetId, form, true),
  },
  {
    id: 'device_toast',
    tab: 'message',
    label: 'Toast notification (PC)',
    description: 'Show a toast notification on selected PCs.',
    command: 'DeviceToast',
    level: 'B',
    targetMode: 'many',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: true,
    parseJson: false,
    fields: [
      { name: 'msg', label: 'Message', type: 'textarea', required: true, placeholder: 'Short notification...' },
      { name: 'title', label: 'Title', type: 'text', required: false, default: 'IT Support', placeholder: 'IT Support' },
    ],
    buildArgs: (targetId, form) => buildMessageArgs(targetId, form, false),
  },
  {
    id: 'group_toast',
    tab: 'message',
    label: 'Toast notification (Lab)',
    description: 'Show a toast notification on all PCs in selected labs.',
    command: 'GroupToast',
    level: 'B',
    targetMode: 'group',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: true,
    parseJson: false,
    fields: [
      { name: 'msg', label: 'Message', type: 'textarea', required: true, placeholder: 'Short notification...' },
      { name: 'title', label: 'Title', type: 'text', required: false, default: 'IT Support', placeholder: 'IT Support' },
    ],
    buildArgs: (targetId, form) => buildMessageArgs(targetId, form, false),
  },
  {
    id: 'device_open_url',
    tab: 'message',
    label: 'Open URL',
    description: 'Open an http:// or https:// link in the default browser on selected PCs.',
    command: 'DeviceOpenUrl',
    level: 'B',
    targetMode: 'many',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: true,
    parseJson: false,
    fields: [
      { name: 'openurl', label: 'URL (http/https)', type: 'url', required: true, placeholder: 'https://example.edu' },
    ],
    buildArgs(targetId, form) {
      const openurl = cleanHttpUrl(form.openurl, 'URL');
      return ['--id', targetId, '--openurl', openurl];
    },
  },

  // ---- Run ----
  {
    id: 'run_command',
    tab: 'run',
    label: 'Run command',
    description: 'Execute a command or PowerShell snippet on selected PCs.',
    command: 'RunCommand',
    level: 'C',
    targetMode: 'many',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'run', label: 'Command', type: 'textarea', required: true, placeholder: 'hostname' },
      { name: 'powershell', label: 'Run in Windows PowerShell', type: 'checkbox', required: false, default: false },
      { name: 'runasuser', label: 'Attempt run as logged-in user', type: 'checkbox', required: false, default: false },
      { name: 'runasuseronly', label: 'Only run as logged-in user', type: 'checkbox', required: false, default: false },
      { name: 'reply', label: 'Wait for output reply', type: 'checkbox', required: false, default: true },
    ],
    buildArgs(targetId, form) {
      const run = cleanMultiLine(form.run, 'Command', { required: true, maxLen: 8000 });
      const args = ['--id', targetId, '--run', run];
      if (form.powershell === true) args.push('--powershell');
      if (form.runasuser === true) args.push('--runasuser');
      if (form.runasuseronly === true) args.push('--runasuseronly');
      if (form.reply !== false) args.push('--reply');
      return args;
    },
    resolveExpectState(form) {
      return form && form.reply === false ? 'Sent' : 'Succeeded';
    },
  },
  {
    id: 'shell_info',
    tab: 'run',
    label: 'Interactive shell',
    description: 'Launch notice for interactive single-PC shell (use Web UI Terminal for full TTY).',
    command: 'Shell',
    level: 'C',
    targetMode: 'single',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: true,
    interactive: true,
    parseJson: false,
    fields: [
      { name: 'powershell', label: 'Windows PowerShell', type: 'checkbox', required: false, default: true },
    ],
    buildArgs(targetId, form) {
      const args = ['--id', targetId];
      if (form.powershell === true) args.push('--powershell');
      return args;
    },
  },

  // ---- Files ----
  {
    id: 'file_upload',
    tab: 'files',
    label: 'Send file (Upload)',
    description: 'Upload a local file to selected remote PCs.',
    command: 'Upload',
    level: 'C',
    targetMode: 'many',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'file', label: 'Local file path', type: 'path', required: true, placeholder: 'D:\\deploy\\file.txt' },
      { name: 'target', label: 'Remote destination path', type: 'path', required: true, placeholder: 'C:\\Temp\\' },
    ],
    buildArgs(targetId, form) {
      const file = cleanSingleLine(form.file, 'Local file path', { required: true, maxLen: 512 });
      const target = cleanSingleLine(form.target, 'Remote path', { required: true, maxLen: 512 });
      return ['--id', targetId, '--file', file, '--target', target];
    },
  },
  {
    id: 'file_download',
    tab: 'files',
    label: 'Get file (Download)',
    description: 'Download a file from selected remote PCs.',
    command: 'Download',
    level: 'B',
    targetMode: 'many',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'file', label: 'Remote file path', type: 'path', required: true, placeholder: 'C:\\Temp\\log.txt' },
      { name: 'target', label: 'Local destination folder', type: 'path', required: false, placeholder: 'D:\\downloads\\' },
    ],
    buildArgs(targetId, form) {
      const file = cleanSingleLine(form.file, 'Remote file path', { required: true, maxLen: 512 });
      const args = ['--id', targetId, '--file', file];
      const target = cleanSingleLine(form.target, 'Local destination path', { required: false, maxLen: 512 });
      if (target) args.push('--target', target);
      return args;
    },
  },

  // ---- Quick ----
  makeQuickAction({
    id: 'quick_start_app',
    label: 'Start app',
    description: 'Start a program as the logged-in user.',
    scriptName: 'fleet_start_app.ps1',
    level: 'B',
    runAsUser: true,
    fields: [
      { name: 'appName', label: 'Program name or path', type: 'text', required: true, placeholder: 'notepad.exe' },
    ],
    extractParams(form) {
      const appName = cleanSingleLine(form.appName, 'Program name', { required: true, maxLen: 200 });
      if (!SAFE_APP_NAME_RE.test(appName)) {
        throw new Error('Program name contains disallowed characters');
      }
      return { AppName: appName };
    },
  }),
  makeQuickAction({
    id: 'quick_close_app',
    label: 'Close app',
    description: 'Close a running program by process name.',
    scriptName: 'fleet_close_app.ps1',
    level: 'C',
    runAsUser: false,
    fields: [
      { name: 'processName', label: 'Process name', type: 'text', required: true, placeholder: 'chrome' },
    ],
    extractParams(form) {
      const processName = cleanSingleLine(form.processName, 'Process name', { required: true, maxLen: 80 });
      if (!SAFE_PROCESS_NAME_RE.test(processName)) {
        throw new Error('Process name contains disallowed characters');
      }
      return { ProcessName: processName };
    },
  }),
  makeQuickAction({
    id: 'quick_signout_user',
    label: 'Sign out user',
    description: 'Sign out the currently active interactive user.',
    scriptName: 'fleet_signout_user.ps1',
    level: 'C',
  }),
  makeQuickAction({
    id: 'quick_lock_screen',
    label: 'Lock screen',
    description: 'Lock the interactive user session.',
    scriptName: 'fleet_lock_screen.ps1',
    level: 'B',
    runAsUser: true,
  }),
  makeQuickAction({
    id: 'quick_lab_cleanup',
    label: 'Lab cleanup',
    description: 'Apply reviewed IT Toolkit lab cleanup tasks.',
    scriptName: 'fleet_lab_cleanup.ps1',
    level: 'C',
  }),
  makeQuickAction({
    id: 'quick_install_app',
    label: 'Install catalog app',
    description: 'Silently install a Winget catalog app by verified package ID.',
    scriptName: 'fleet_install_catalog_app.ps1',
    level: 'C',
    fields: [
      { name: 'wingetId', label: 'Winget package ID', type: 'text', required: true, placeholder: 'Mozilla.Firefox' },
    ],
    extractParams(form) {
      const wingetId = cleanSingleLine(form.wingetId, 'Winget ID', { required: true, maxLen: 128 });
      if (!SAFE_WINGET_ID_RE.test(wingetId)) {
        throw new Error('Winget ID format is invalid');
      }
      return { WingetId: wingetId };
    },
  }),
  makeQuickAction({
    id: 'quick_status',
    label: 'Quick status',
    description: 'Check disk space, uptime, and logged-in user.',
    scriptName: 'fleet_quick_status.ps1',
    level: 'A',
  }),

  // ---- Remote ----
  {
    id: 'web_relay',
    tab: 'remote',
    label: 'Web relay URL',
    description: 'Generate a MeshCentral web relay URL to an HTTP/HTTPS port on one PC.',
    command: 'WebRelay',
    level: 'B',
    targetMode: 'single',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'type', label: 'Protocol', type: 'select', required: true, default: 'https', options: ['http', 'https'] },
      { name: 'port', label: 'Port (optional)', type: 'number', required: false, min: 1, max: 65535, placeholder: '443' },
    ],
    buildArgs(targetId, form) {
      const proto = cleanSingleLine(form.type, 'Protocol', { required: true, maxLen: 10 }).toLowerCase();
      if (proto !== 'http' && proto !== 'https') {
        throw new Error('Protocol must be http or https');
      }
      const args = ['--id', targetId, '--type', proto];
      const port = cleanOptionalInt(form.port, 'Port', { min: 1, max: 65535 });
      if (port !== null) args.push('--port', String(port));
      return args;
    },
  },
  {
    id: 'sharing_list',
    tab: 'remote',
    label: 'List share links',
    description: 'List active guest sharing links for a device.',
    command: 'DeviceSharing',
    level: 'A',
    targetMode: 'single',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: false,
    fields: [],
    buildArgs(targetId) {
      return ['--id', targetId];
    },
  },
  {
    id: 'sharing_add',
    tab: 'remote',
    label: 'Add share link',
    description: 'Create a guest sharing link for a single device.',
    command: 'DeviceSharing',
    level: 'D',
    targetMode: 'single',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'guestName', label: 'Guest name', type: 'text', required: true, placeholder: 'Guest' },
      { name: 'type', label: 'Share types (comma-separated)', type: 'text', required: false, default: 'desktop', placeholder: 'desktop,terminal,files' },
      { name: 'consent', label: 'Consent mode', type: 'select', required: false, default: 'notify', options: ['notify', 'prompt', 'none'] },
      { name: 'start', label: 'Start (ISO datetime)', type: 'datetime', required: false, placeholder: '2027-01-02T20:00:00' },
      { name: 'end', label: 'End (ISO datetime)', type: 'datetime', required: false, placeholder: '2027-01-02T21:00:00' },
      { name: 'duration', label: 'Duration (minutes)', type: 'number', required: false, min: 1, max: 525600 },
      { name: 'port', label: 'HTTP/HTTPS port', type: 'number', required: false, min: 1, max: 65535 },
      { name: 'viewonly', label: 'View only desktop', type: 'checkbox', required: false, default: false },
      { name: 'daily', label: 'Repeat daily', type: 'checkbox', required: false, default: false },
      { name: 'weekly', label: 'Repeat weekly', type: 'checkbox', required: false, default: false },
    ],
    buildArgs(targetId, form) {
      if (form.daily === true && form.weekly === true) {
        throw new Error('Cannot specify both daily and weekly recurrence');
      }
      const guestName = cleanSingleLine(form.guestName, 'Guest name', { required: true, maxLen: 120 });
      const args = ['--id', targetId, '--add', guestName];
      const rawTypes = cleanSingleLine(form.type, 'Share types', { required: false, maxLen: 80 });
      if (rawTypes) {
        const types = rawTypes.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
        for (const t of types) {
          if (!SAFE_SHARING_TYPES.has(t)) throw new Error(`Invalid share type: ${t}`);
        }
        if (types.length > 0) args.push('--type', types.join(','));
      }
      const consent = cleanSingleLine(form.consent, 'Consent', { required: false, maxLen: 20 }).toLowerCase();
      if (consent) {
        if (!SAFE_CONSENT_VALUES.has(consent)) throw new Error(`Invalid consent mode: ${consent}`);
        args.push('--consent', consent);
      }
      const start = cleanSingleLine(form.start, 'Start time', { required: false, maxLen: 40 });
      if (start) {
        if (!SAFE_ISO_DATETIME_RE.test(start)) throw new Error('Start time must be ISO datetime');
        args.push('--start', start);
      }
      const end = cleanSingleLine(form.end, 'End time', { required: false, maxLen: 40 });
      if (end) {
        if (!SAFE_ISO_DATETIME_RE.test(end)) throw new Error('End time must be ISO datetime');
        args.push('--end', end);
      }
      const duration = cleanOptionalInt(form.duration, 'Duration', { min: 1, max: 525600 });
      if (duration !== null) args.push('--duration', String(duration));
      const port = cleanOptionalInt(form.port, 'Port', { min: 1, max: 65535 });
      if (port !== null) args.push('--port', String(port));
      if (form.viewonly === true) args.push('--viewonly');
      if (form.daily === true) args.push('--daily');
      if (form.weekly === true) args.push('--weekly');
      return args;
    },
  },
  {
    id: 'sharing_remove',
    tab: 'remote',
    label: 'Remove share link',
    description: 'Delete an existing guest sharing link.',
    command: 'DeviceSharing',
    level: 'D',
    targetMode: 'single',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'shareId', label: 'Share ID', type: 'text', required: true, placeholder: 'Share link ID' },
    ],
    buildArgs(targetId, form) {
      const shareId = cleanSingleLine(form.shareId, 'Share ID', { required: true, maxLen: 200 });
      return ['--id', targetId, '--remove', shareId];
    },
  },

  // ---- Info ----
  {
    id: 'list_devices',
    tab: 'info',
    label: 'List devices',
    description: 'Query device inventory with optional filters.',
    command: 'ListDevices',
    level: 'A',
    targetMode: 'none',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: true,
    fields: [
      { name: 'groupId', label: 'Group ID (optional)', type: 'text', required: false },
      { name: 'group', label: 'Group name (optional)', type: 'text', required: false },
      { name: 'filter', label: 'Filter string', type: 'text', required: false, placeholder: 'group:Lab1' },
      { name: 'details', label: 'Include details', type: 'checkbox', required: false, default: true },
      { name: 'count', label: 'Count only', type: 'checkbox', required: false, default: false },
    ],
    buildArgs(_targetId, form) {
      const args = [];
      const groupId = cleanSingleLine(form.groupId, 'Group ID', { maxLen: 200 });
      const group = cleanSingleLine(form.group, 'Group name', { maxLen: 200 });
      const filter = cleanSingleLine(form.filter, 'Filter', { maxLen: 200 });
      if (groupId) args.push('--id', groupId);
      if (group) args.push('--group', group);
      if (filter) args.push('--filter', filter);
      if (form.count === true) {
        args.push('--count');
      } else {
        if (form.details !== false) args.push('--details');
        args.push('--json');
      }
      return args;
    },
    resolveParseJson(form) {
      return !(form && form.count === true);
    },
  },
  {
    id: 'list_device_groups',
    tab: 'info',
    label: 'List labs',
    description: 'List device groups visible to this account.',
    command: 'ListDeviceGroups',
    level: 'A',
    targetMode: 'none',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: true,
    fields: [
      { name: 'hex', label: 'Display meshid in hex', type: 'checkbox', required: false, default: false },
    ],
    buildArgs(_targetId, form) {
      const args = ['--json'];
      if (form.hex === true) args.push('--hex');
      return args;
    },
  },
  {
    id: 'device_info',
    tab: 'info',
    label: 'Device details',
    description: 'Fetch detailed information for selected devices.',
    command: 'DeviceInfo',
    level: 'A',
    targetMode: 'many',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: true,
    fields: [
      { name: 'raw', label: 'Raw JSON output', type: 'checkbox', required: false, default: false },
    ],
    buildArgs(targetId, form) {
      const args = ['--id', targetId, '--json'];
      if (form.raw === true) args.push('--raw');
      return args;
    },
  },
  {
    id: 'list_events',
    tab: 'info',
    label: 'Event history',
    description: 'List server events optionally filtered by device or user.',
    command: 'ListEvents',
    level: 'A',
    targetMode: 'device_or_none',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: true,
    fields: [
      { name: 'userid', label: 'User ID (optional)', type: 'text', required: false },
      { name: 'limit', label: 'Max events', type: 'number', required: false, min: 1, max: 1000, default: 100 },
      { name: 'raw', label: 'Raw JSON output', type: 'checkbox', required: false, default: false },
    ],
    buildArgs(targetId, form) {
      const args = ['--json'];
      if (targetId) args.push('--id', targetId);
      const userid = cleanSingleLine(form.userid, 'User ID', { maxLen: 200 });
      if (userid) args.push('--userid', userid);
      const limit = cleanOptionalInt(form.limit, 'Limit', { min: 1, max: 1000 });
      if (limit !== null) args.push('--limit', String(limit));
      if (form.raw === true) args.push('--raw');
      return args;
    },
  },
  {
    id: 'report_csv',
    tab: 'info',
    label: 'Server report',
    description: 'Generate sessions, traffic, logins, or database reports.',
    command: 'Report',
    level: 'A',
    targetMode: 'none',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'type', label: 'Report type', type: 'select', required: true, default: 'sessions', options: ['sessions', 'traffic', 'logins', 'db'] },
      { name: 'devicegroup', label: 'Device group ID (sessions)', type: 'text', required: false },
      { name: 'groupby', label: 'Group by', type: 'select', required: false, default: '', options: ['', 'user', 'day', 'device'] },
      { name: 'start', label: 'Start (ISO datetime)', type: 'datetime', required: false },
      { name: 'end', label: 'End (ISO datetime)', type: 'datetime', required: false },
      { name: 'showtraffic', label: 'Include traffic data', type: 'checkbox', required: false, default: false },
      { name: 'json', label: 'JSON output', type: 'checkbox', required: false, default: false },
    ],
    buildArgs(_targetId, form) {
      const type = cleanSingleLine(form.type, 'Report type', { required: true, maxLen: 20 }).toLowerCase();
      if (!SAFE_REPORT_TYPES.has(type)) throw new Error(`Invalid report type: ${type}`);
      const args = ['--type', type];
      const dg = cleanSingleLine(form.devicegroup, 'Device group ID', { maxLen: 200 });
      if (dg) args.push('--devicegroup', dg);
      const gb = cleanSingleLine(form.groupby, 'Group by', { maxLen: 20 }).toLowerCase();
      if (gb) {
        if (!SAFE_GROUPBY_VALUES.has(gb)) throw new Error(`Invalid groupby value: ${gb}`);
        args.push('--groupby', gb);
      }
      const start = cleanSingleLine(form.start, 'Start date', { maxLen: 40 });
      if (start) {
        if (!SAFE_ISO_DATETIME_RE.test(start)) throw new Error('Start date must be ISO datetime');
        args.push('--start', start);
      }
      const end = cleanSingleLine(form.end, 'End date', { maxLen: 40 });
      if (end) {
        if (!SAFE_ISO_DATETIME_RE.test(end)) throw new Error('End date must be ISO datetime');
        args.push('--end', end);
      }
      if (form.showtraffic === true) args.push('--showtraffic');
      if (form.json === true) args.push('--json');
      return args;
    },
    resolveParseJson(form) {
      return Boolean(form && form.json === true);
    },
  },
  {
    id: 'server_info',
    tab: 'info',
    label: 'Server info',
    description: 'Query MeshCentral server information and version (ServerInfo --json).',
    command: 'ServerInfo',
    level: 'A',
    targetMode: 'none',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: true,
    fields: [],
    buildArgs: () => ['--json'],
  },
  {
    id: 'user_info',
    tab: 'info',
    label: 'My account',
    description: 'Show account information and rights for the active login.',
    command: 'UserInfo',
    level: 'A',
    targetMode: 'none',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: true,
    fields: [],
    buildArgs: () => ['--json'],
  },
  {
    id: 'cmd_help',
    tab: 'info',
    label: 'Command help',
    description: 'Inspect built-in MeshCtrl 1.1.57 help text.',
    command: 'Help',
    level: 'A',
    targetMode: 'none',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'topic', label: 'Command name (optional)', type: 'text', required: false, placeholder: 'DevicePower' },
    ],
    buildArgs(_targetId, form) {
      const topic = cleanSingleLine(form.topic, 'Help topic', { maxLen: 64 });
      if (!topic) return [];
      if (!SAFE_TOPIC_RE.test(topic)) throw new Error('Help topic must contain only letters and digits');
      return [topic];
    },
  },

  // ---- Manage ----
  {
    id: 'edit_device',
    tab: 'manage',
    label: 'Edit device',
    description: 'Update device name, description, tags, icon, or consent flags.',
    command: 'EditDevice',
    level: 'C',
    targetMode: 'many',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'name', label: 'Name', type: 'text', required: false },
      { name: 'desc', label: 'Description', type: 'text', required: false },
      { name: 'tags', label: 'Tags (comma-separated)', type: 'text', required: false },
      { name: 'icon', label: 'Icon (1-8)', type: 'number', required: false, min: 1, max: 8 },
      { name: 'consent', label: 'Consent flags (0-127)', type: 'number', required: false, min: 0, max: 127 },
    ],
    buildArgs(targetId, form) {
      const args = ['--id', targetId];
      const name = cleanSingleLine(form.name, 'Name', { maxLen: 120 });
      const desc = cleanSingleLine(form.desc, 'Description', { maxLen: 500 });
      const tags = cleanSingleLine(form.tags, 'Tags', { maxLen: 500 });
      const icon = cleanOptionalInt(form.icon, 'Icon', { min: 1, max: 8 });
      const consent = cleanOptionalInt(form.consent, 'Consent', { min: 0, max: 127 });
      if (name) args.push('--name', name);
      if (desc) args.push('--desc', desc);
      if (tags) args.push('--tags', tags);
      if (icon !== null) args.push('--icon', String(icon));
      if (consent !== null) args.push('--consent', String(consent));
      return args;
    },
  },
  {
    id: 'move_device_group',
    tab: 'manage',
    label: 'Move to lab',
    description: 'Move selected PCs to another MeshCentral device group.',
    command: 'MoveToDeviceGroup',
    level: 'D',
    targetMode: 'many',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'groupId', label: 'Target lab group ID', type: 'text', required: false },
      { name: 'groupName', label: 'Target lab group name', type: 'text', required: false },
    ],
    buildArgs(targetId, form) {
      const groupId = cleanSingleLine(form.groupId, 'Target group ID', { maxLen: 200 });
      const groupName = cleanSingleLine(form.groupName, 'Target group name', { maxLen: 200 });
      if (!groupId && !groupName) {
        throw new Error('Provide either Target lab group ID or Target lab group name');
      }
      const args = ['--devid', targetId];
      if (groupId) args.push('--id', groupId);
      else args.push('--group', groupName);
      return args;
    },
  },
  {
    id: 'remove_device',
    tab: 'manage',
    label: 'Remove device',
    description: 'Delete selected device records from MeshCentral.',
    command: 'RemoveDevice',
    level: 'D',
    targetMode: 'many',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [],
    buildArgs: (targetId) => ['--id', targetId],
  },
  {
    id: 'add_local_device',
    tab: 'manage',
    label: 'Add local device',
    description: 'Add an agentless local device (RDP/SSH/VNC) to a lab.',
    command: 'AddLocalDevice',
    level: 'D',
    targetMode: 'group',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'devicename', label: 'Device name', type: 'text', required: true },
      { name: 'hostname', label: 'Hostname or IP', type: 'text', required: true },
      { name: 'type', label: 'Type (4=Win, 6=Linux, 29=macOS)', type: 'select', required: false, default: '4', options: ['4', '6', '29'] },
    ],
    buildArgs(targetId, form) {
      const devicename = cleanSingleLine(form.devicename, 'Device name', { required: true, maxLen: 120 });
      const hostname = cleanSingleLine(form.hostname, 'Hostname', { required: true, maxLen: 253 });
      if (!SAFE_HOST_RE.test(hostname)) throw new Error('Invalid hostname or IP address');
      const args = ['--id', targetId, '--devicename', devicename, '--hostname', hostname];
      const type = cleanSingleLine(form.type, 'Device type', { maxLen: 10 });
      if (type) {
        if (!['4', '6', '29'].includes(type)) throw new Error('Device type must be 4, 6, or 29');
        args.push('--type', type);
      }
      return args;
    },
  },
  {
    id: 'add_amt_device',
    tab: 'manage',
    label: 'Add Intel AMT device',
    description: 'Add an out-of-band Intel AMT device to a lab.',
    command: 'AddAmtDevice',
    level: 'D',
    targetMode: 'group',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'devicename', label: 'Device name', type: 'text', required: true },
      { name: 'hostname', label: 'Hostname or IP', type: 'text', required: true },
      { name: 'user', label: 'AMT username', type: 'text', required: true },
      { name: 'pass', label: 'AMT password', type: 'password', required: true, sensitive: true },
      { name: 'notls', label: 'Disable TLS (not recommended)', type: 'checkbox', required: false, default: false },
    ],
    buildArgs(targetId, form) {
      const devicename = cleanSingleLine(form.devicename, 'Device name', { required: true, maxLen: 120 });
      const hostname = cleanSingleLine(form.hostname, 'Hostname', { required: true, maxLen: 253 });
      if (!SAFE_HOST_RE.test(hostname)) throw new Error('Invalid hostname or IP address');
      const user = cleanSingleLine(form.user, 'AMT username', { required: true, maxLen: 120 });
      const pass = cleanSingleLine(form.pass, 'AMT password', { required: true, maxLen: 256 });
      const args = ['--id', targetId, '--devicename', devicename, '--hostname', hostname, '--user', user, '--pass', pass];
      if (form.notls === true) args.push('--notls');
      return args;
    },
  },
  {
    id: 'add_device_group',
    tab: 'manage',
    label: 'Create lab',
    description: 'Create a new MeshCentral device group.',
    command: 'AddDeviceGroup',
    level: 'D',
    targetMode: 'none',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'name', label: 'Lab name', type: 'text', required: true },
      { name: 'desc', label: 'Description', type: 'text', required: false },
      { name: 'amtonly', label: 'AMT only', type: 'checkbox', required: false, default: false },
      { name: 'agentless', label: 'Agentless only', type: 'checkbox', required: false, default: false },
      { name: 'features', label: 'Feature flags', type: 'number', required: false, min: 0, max: 127 },
      { name: 'consent', label: 'Consent flags', type: 'number', required: false, min: 0, max: 127 },
    ],
    buildArgs(_targetId, form) {
      const name = cleanSingleLine(form.name, 'Lab name', { required: true, maxLen: 120 });
      const args = ['--name', name];
      const desc = cleanSingleLine(form.desc, 'Description', { maxLen: 500 });
      if (desc) args.push('--desc', desc);
      if (form.amtonly === true) args.push('--amtonly');
      if (form.agentless === true) args.push('--agentless');
      const features = cleanOptionalInt(form.features, 'Features', { min: 0, max: 127 });
      if (features !== null) args.push('--features', String(features));
      const consent = cleanOptionalInt(form.consent, 'Consent', { min: 0, max: 127 });
      if (consent !== null) args.push('--consent', String(consent));
      return args;
    },
  },
  {
    id: 'edit_device_group',
    tab: 'manage',
    label: 'Edit lab',
    description: 'Edit properties for selected MeshCentral device groups.',
    command: 'EditDeviceGroup',
    level: 'D',
    targetMode: 'group',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'name', label: 'New name', type: 'text', required: false },
      { name: 'desc', label: 'Description', type: 'text', required: false },
      { name: 'flags', label: 'Flags', type: 'number', required: false, min: 0, max: 127 },
      { name: 'consent', label: 'Consent flags', type: 'number', required: false, min: 0, max: 127 },
      { name: 'invitecodes', label: 'Invite codes (comma-separated)', type: 'text', required: false },
      { name: 'backgroundonly', label: 'Background only', type: 'checkbox', required: false, default: false },
      { name: 'interactiveonly', label: 'Interactive only', type: 'checkbox', required: false, default: false },
    ],
    buildArgs(targetId, form) {
      const args = ['--id', targetId];
      const name = cleanSingleLine(form.name, 'Name', { maxLen: 120 });
      const desc = cleanSingleLine(form.desc, 'Description', { maxLen: 500 });
      const invitecodes = cleanSingleLine(form.invitecodes, 'Invite codes', { maxLen: 500 });
      const flags = cleanOptionalInt(form.flags, 'Flags', { min: 0, max: 127 });
      const consent = cleanOptionalInt(form.consent, 'Consent', { min: 0, max: 127 });
      if (name) args.push('--name', name);
      if (desc) args.push('--desc', desc);
      if (flags !== null) args.push('--flags', String(flags));
      if (consent !== null) args.push('--consent', String(consent));
      if (invitecodes) args.push('--invitecodes', invitecodes);
      if (form.backgroundonly === true) args.push('--backgroundonly');
      if (form.interactiveonly === true) args.push('--interactiveonly');
      return args;
    },
  },
  {
    id: 'remove_device_group',
    tab: 'manage',
    label: 'Remove lab',
    description: 'Delete selected MeshCentral device groups.',
    command: 'RemoveDeviceGroup',
    level: 'D',
    targetMode: 'group',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [],
    buildArgs: (targetId) => ['--id', targetId],
  },
  {
    id: 'agent_download',
    tab: 'manage',
    label: 'Download agent installer',
    description: 'Download a MeshAgent installer bound to the selected lab.',
    command: 'AgentDownload',
    level: 'B',
    targetMode: 'group',
    adminOnly: false,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'type', label: 'Agent architecture type (1-11000)', type: 'number', required: true, min: 1, max: 11000, default: 4 },
      { name: 'installflags', label: 'Install flags (0=both, 1=interactive, 2=background)', type: 'select', required: false, default: '0', options: ['0', '1', '2'] },
    ],
    buildArgs(targetId, form) {
      const type = cleanOptionalInt(form.type, 'Agent type', { min: 1, max: 11000, required: true });
      const args = ['--id', targetId, '--type', String(type)];
      const flags = cleanSingleLine(form.installflags, 'Install flags', { maxLen: 4 });
      if (flags) {
        if (!['0', '1', '2'].includes(flags)) throw new Error('Install flags must be 0, 1, or 2');
        args.push('--installflags', flags);
      }
      return args;
    },
  },
  {
    id: 'generate_invite_link',
    tab: 'manage',
    label: 'Generate invite link',
    description: 'Create an agent installation invite URL for selected labs.',
    command: 'GenerateInviteLink',
    level: 'D',
    targetMode: 'group',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'hours', label: 'Validity hours (0 = infinite)', type: 'number', required: true, min: 0, max: 87600, default: 24 },
      { name: 'flags', label: 'Mode (0=both, 1=interactive, 2=background)', type: 'select', required: false, default: '0', options: ['0', '1', '2'] },
    ],
    buildArgs(targetId, form) {
      const hours = cleanOptionalInt(form.hours, 'Validity hours', { min: 0, max: 87600, required: true });
      const args = ['--id', targetId, '--hours', String(hours)];
      const flags = cleanSingleLine(form.flags, 'Mode flags', { maxLen: 4 });
      if (flags) {
        if (!['0', '1', '2'].includes(flags)) throw new Error('Mode flags must be 0, 1, or 2');
        args.push('--flags', flags);
      }
      return args;
    },
  },
  {
    id: 'send_invite_email',
    tab: 'manage',
    label: 'Email agent invite',
    description: 'Send an email with MeshAgent installation instructions.',
    command: 'SendInviteEmail',
    level: 'D',
    targetMode: 'group',
    adminOnly: false,
    autoRetryForbidden: true,
    noProofCompletion: true,
    parseJson: false,
    fields: [
      { name: 'email', label: 'Recipient email', type: 'text', required: true, placeholder: 'tech@example.edu' },
      { name: 'name', label: 'Recipient name', type: 'text', required: false },
      { name: 'message', label: 'Message', type: 'textarea', required: false },
    ],
    buildArgs(targetId, form) {
      const email = cleanSingleLine(form.email, 'Email', { required: true, maxLen: 254 });
      if (!SAFE_EMAIL_RE.test(email)) throw new Error('Invalid email address');
      const args = ['--id', targetId, '--email', email];
      const name = cleanSingleLine(form.name, 'Recipient name', { maxLen: 120 });
      const message = cleanMultiLine(form.message, 'Message', { maxLen: 2000 });
      if (name) args.push('--name', name);
      if (message) args.push('--message', message);
      return args;
    },
  },

  // ---- Admin (adminOnly: true) ----
  {
    id: 'list_users',
    tab: 'admin',
    label: 'List users',
    description: 'List MeshCentral user accounts.',
    command: 'ListUsers',
    level: 'A',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: true,
    fields: [
      { name: 'filter', label: 'Filter (2FA or NO2FA)', type: 'select', required: false, default: '', options: ['', '2FA', 'NO2FA'] },
      { name: 'nameexists', label: 'Check username exists', type: 'text', required: false },
    ],
    buildArgs(_targetId, form) {
      const args = ['--json'];
      const filter = cleanSingleLine(form.filter, 'Filter', { maxLen: 32 }).toUpperCase();
      if (filter) {
        if (!['2FA', 'NO2FA'].includes(filter)) throw new Error('Filter must be 2FA or NO2FA');
        args.push('--filter', filter);
      }
      const nameexists = cleanSingleLine(form.nameexists, 'Username', { maxLen: 120 });
      if (nameexists) args.push('--nameexists', nameexists);
      return args;
    },
  },
  {
    id: 'list_user_sessions',
    tab: 'admin',
    label: 'List user sessions',
    description: 'List active signed-in MeshCentral user sessions.',
    command: 'ListUserSessions',
    level: 'A',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: true,
    fields: [],
    buildArgs: () => ['--json'],
  },
  {
    id: 'add_user',
    tab: 'admin',
    label: 'Add user',
    description: 'Create a new MeshCentral user account.',
    command: 'AddUser',
    level: 'D',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'user', label: 'Username', type: 'text', required: true },
      { name: 'pass', label: 'Password (or use random)', type: 'password', required: false, sensitive: true },
      { name: 'randompass', label: 'Generate random password', type: 'checkbox', required: false, default: false },
      { name: 'rights', label: 'Rights (none|full|comma list)', type: 'text', required: false },
      { name: 'domain', label: 'Domain', type: 'text', required: false },
      { name: 'email', label: 'Email', type: 'text', required: false },
      { name: 'emailverified', label: 'Email verified', type: 'checkbox', required: false, default: false },
      { name: 'resetpass', label: 'Force password reset', type: 'checkbox', required: false, default: false },
      { name: 'realname', label: 'Real name', type: 'text', required: false },
      { name: 'phone', label: 'Phone', type: 'text', required: false },
    ],
    buildArgs(_targetId, form) {
      const user = cleanSingleLine(form.user, 'Username', { required: true, maxLen: 120 });
      const pass = cleanSingleLine(form.pass, 'Password', { required: false, maxLen: 256 });
      const randompass = form.randompass === true;
      if (!pass && !randompass) {
        throw new Error('Provide a password or enable random password');
      }
      const args = ['--user', user];
      if (pass) args.push('--pass', pass);
      if (randompass) args.push('--randompass');
      const rights = cleanSingleLine(form.rights, 'Rights', { maxLen: 300 });
      if (rights) {
        if (!SAFE_RIGHTS_TOKEN_RE.test(rights)) throw new Error('Invalid rights syntax');
        args.push('--rights', rights);
      }
      const domain = cleanSingleLine(form.domain, 'Domain', { maxLen: 120 });
      if (domain) args.push('--domain', domain);
      const email = cleanSingleLine(form.email, 'Email', { maxLen: 254 });
      if (email) {
        if (!SAFE_EMAIL_RE.test(email)) throw new Error('Invalid email address');
        args.push('--email', email);
      }
      if (form.emailverified === true) args.push('--emailverified');
      if (form.resetpass === true) args.push('--resetpass');
      const realname = cleanSingleLine(form.realname, 'Real name', { maxLen: 120 });
      if (realname) args.push('--realname', realname);
      const phone = cleanSingleLine(form.phone, 'Phone', { maxLen: 40 });
      if (phone) args.push('--phone', phone);
      return args;
    },
  },
  {
    id: 'edit_user',
    tab: 'admin',
    label: 'Edit user',
    description: 'Modify a MeshCentral user account.',
    command: 'EditUser',
    level: 'D',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'userid', label: 'User ID', type: 'text', required: true },
      { name: 'rights', label: 'Rights (none|full|comma list)', type: 'text', required: false },
      { name: 'realname', label: 'Real name', type: 'text', required: false },
      { name: 'domain', label: 'Domain', type: 'text', required: false },
      { name: 'email', label: 'Email', type: 'text', required: false },
      { name: 'emailverified', label: 'Email verified', type: 'checkbox', required: false, default: false },
      { name: 'resetpass', label: 'Force password reset', type: 'checkbox', required: false, default: false },
      { name: 'phone', label: 'Phone', type: 'text', required: false },
    ],
    buildArgs(_targetId, form) {
      const userid = cleanSingleLine(form.userid, 'User ID', { required: true, maxLen: 200 });
      const args = ['--userid', userid];
      const rights = cleanSingleLine(form.rights, 'Rights', { maxLen: 300 });
      if (rights) {
        if (!SAFE_RIGHTS_TOKEN_RE.test(rights)) throw new Error('Invalid rights syntax');
        args.push('--rights', rights);
      }
      const realname = cleanSingleLine(form.realname, 'Real name', { maxLen: 120 });
      if (realname) args.push('--realname', realname);
      const domain = cleanSingleLine(form.domain, 'Domain', { maxLen: 120 });
      if (domain) args.push('--domain', domain);
      const email = cleanSingleLine(form.email, 'Email', { maxLen: 254 });
      if (email) {
        if (!SAFE_EMAIL_RE.test(email)) throw new Error('Invalid email address');
        args.push('--email', email);
      }
      if (form.emailverified === true) args.push('--emailverified');
      if (form.resetpass === true) args.push('--resetpass');
      const phone = cleanSingleLine(form.phone, 'Phone', { maxLen: 40 });
      if (phone) args.push('--phone', phone);
      return args;
    },
  },
  {
    id: 'remove_user',
    tab: 'admin',
    label: 'Remove user',
    description: 'Delete a MeshCentral user account.',
    command: 'RemoveUser',
    level: 'D',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'userid', label: 'User ID', type: 'text', required: true },
    ],
    buildArgs(_targetId, form) {
      const userid = cleanSingleLine(form.userid, 'User ID', { required: true, maxLen: 200 });
      return ['--userid', userid];
    },
  },
  {
    id: 'list_user_groups',
    tab: 'admin',
    label: 'List user groups',
    description: 'List MeshCentral user groups.',
    command: 'ListUserGroups',
    level: 'A',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: true,
    fields: [],
    buildArgs: () => ['--json'],
  },
  {
    id: 'add_user_group',
    tab: 'admin',
    label: 'Add user group',
    description: 'Create a new MeshCentral user group.',
    command: 'AddUserGroup',
    level: 'D',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'name', label: 'User group name', type: 'text', required: true },
    ],
    buildArgs(_targetId, form) {
      const name = cleanSingleLine(form.name, 'User group name', { required: true, maxLen: 120 });
      return ['--name', name];
    },
  },
  {
    id: 'remove_user_group',
    tab: 'admin',
    label: 'Remove user group',
    description: 'Delete a MeshCentral user group.',
    command: 'RemoveUserGroup',
    level: 'D',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'groupid', label: 'User group ID (ugrp//...)', type: 'text', required: true },
    ],
    buildArgs(_targetId, form) {
      const groupid = cleanSingleLine(form.groupid, 'User group ID', { required: true, maxLen: 200 });
      return ['--groupid', groupid];
    },
  },
  {
    id: 'add_to_user_group',
    tab: 'admin',
    label: 'Add to user group',
    description: 'Add a user, device, or device group to a user group.',
    command: 'AddToUserGroup',
    level: 'D',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'id', label: 'Identifier (user//, node//, mesh//)', type: 'text', required: true },
      { name: 'groupid', label: 'User group ID (ugrp//...)', type: 'text', required: true },
      { name: 'rights', label: 'Rights bitmask (optional)', type: 'number', required: false, min: 0, max: 4294967295 },
    ],
    buildArgs(_targetId, form) {
      const id = cleanSingleLine(form.id, 'Identifier', { required: true, maxLen: 200 });
      const groupid = cleanSingleLine(form.groupid, 'User group ID', { required: true, maxLen: 200 });
      const args = ['--id', id, '--groupid', groupid];
      const rights = cleanOptionalInt(form.rights, 'Rights', { min: 0, max: 4294967295 });
      if (rights !== null) args.push('--rights', String(rights));
      return args;
    },
  },
  {
    id: 'remove_from_user_group',
    tab: 'admin',
    label: 'Remove from user group',
    description: 'Remove a user, device, or device group from a user group.',
    command: 'RemoveFromUserGroup',
    level: 'D',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'id', label: 'Identifier to remove', type: 'text', required: true },
      { name: 'groupid', label: 'User group ID (ugrp//...)', type: 'text', required: true },
    ],
    buildArgs(_targetId, form) {
      const id = cleanSingleLine(form.id, 'Identifier', { required: true, maxLen: 200 });
      const groupid = cleanSingleLine(form.groupid, 'User group ID', { required: true, maxLen: 200 });
      return ['--id', id, '--groupid', groupid];
    },
  },
  {
    id: 'remove_all_from_user_group',
    tab: 'admin',
    label: 'Clear user group',
    description: 'Remove all users from a user group.',
    command: 'RemoveAllUsersFromUserGroup',
    level: 'D',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'groupid', label: 'User group ID (ugrp//...)', type: 'text', required: true },
    ],
    buildArgs(_targetId, form) {
      const groupid = cleanSingleLine(form.groupid, 'User group ID', { required: true, maxLen: 200 });
      return ['--groupid', groupid];
    },
  },
  {
    id: 'list_users_of_device_group',
    tab: 'admin',
    label: 'List lab users',
    description: 'List users with permissions on selected labs.',
    command: 'ListUsersOfDeviceGroup',
    level: 'A',
    targetMode: 'group',
    adminOnly: true,
    autoRetryForbidden: false,
    noProofCompletion: false,
    parseJson: true,
    fields: [],
    buildArgs: (targetId) => ['--id', targetId, '--json'],
  },
  {
    id: 'add_user_to_device_group',
    tab: 'admin',
    label: 'Grant lab permission',
    description: 'Grant a user permissions on selected labs.',
    command: 'AddUserToDeviceGroup',
    level: 'D',
    targetMode: 'group',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'userid', label: 'User ID', type: 'text', required: true },
      ...permFields(DEVICE_GROUP_PERMISSION_FLAGS),
    ],
    buildArgs(targetId, form) {
      const userid = cleanSingleLine(form.userid, 'User ID', { required: true, maxLen: 200 });
      const args = ['--id', targetId, '--userid', userid];
      appendBooleanFlags(args, form, DEVICE_GROUP_PERMISSION_FLAGS);
      return args;
    },
  },
  {
    id: 'remove_user_from_device_group',
    tab: 'admin',
    label: 'Revoke lab permission',
    description: 'Remove a user from selected labs.',
    command: 'RemoveUserFromDeviceGroup',
    level: 'D',
    targetMode: 'group',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'userid', label: 'User ID', type: 'text', required: true },
    ],
    buildArgs(targetId, form) {
      const userid = cleanSingleLine(form.userid, 'User ID', { required: true, maxLen: 200 });
      return ['--id', targetId, '--userid', userid];
    },
  },
  {
    id: 'add_user_to_device',
    tab: 'admin',
    label: 'Grant PC permission',
    description: 'Grant a user permissions on selected devices.',
    command: 'AddUserToDevice',
    level: 'D',
    targetMode: 'many',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'userid', label: 'User ID', type: 'text', required: true },
      ...permFields(DEVICE_PERMISSION_FLAGS),
    ],
    buildArgs(targetId, form) {
      const userid = cleanSingleLine(form.userid, 'User ID', { required: true, maxLen: 200 });
      const args = ['--id', targetId, '--userid', userid];
      appendBooleanFlags(args, form, DEVICE_PERMISSION_FLAGS);
      return args;
    },
  },
  {
    id: 'remove_user_from_device',
    tab: 'admin',
    label: 'Revoke PC permission',
    description: 'Remove a user from selected devices.',
    command: 'RemoveUserFromDevice',
    level: 'D',
    targetMode: 'many',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: false,
    fields: [
      { name: 'userid', label: 'User ID', type: 'text', required: true },
    ],
    buildArgs(targetId, form) {
      const userid = cleanSingleLine(form.userid, 'User ID', { required: true, maxLen: 200 });
      return ['--id', targetId, '--userid', userid];
    },
  },
  {
    id: 'login_tokens',
    tab: 'admin',
    label: 'Login tokens',
    description: 'List, create, or remove account login tokens.',
    command: 'LoginTokens',
    level: 'D',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: false,
    parseJson: true,
    fields: [
      { name: 'mode', label: 'Operation', type: 'select', required: true, default: 'list', options: ['list', 'add', 'remove'] },
      { name: 'name', label: 'Token name (add/remove)', type: 'text', required: false },
      { name: 'expire', label: 'Expire minutes (add)', type: 'number', required: false, min: 1, max: 525600 },
    ],
    buildArgs(_targetId, form) {
      const mode = cleanSingleLine(form.mode || 'list', 'Operation', { required: true, maxLen: 16 }).toLowerCase();
      if (mode === 'list') return ['--json'];
      if (mode === 'add') {
        const name = cleanSingleLine(form.name, 'Token name', { required: true, maxLen: 120 });
        const args = ['--add', name];
        const expire = cleanOptionalInt(form.expire, 'Expire minutes', { min: 1, max: 525600 });
        if (expire !== null) args.push('--expire', String(expire));
        args.push('--json');
        return args;
      }
      if (mode === 'remove') {
        const name = cleanSingleLine(form.name, 'Token name', { required: true, maxLen: 120 });
        return ['--remove', name];
      }
      throw new Error(`Invalid login_tokens operation: ${mode}`);
    },
    resolveParseJson(form) {
      const mode = String((form && form.mode) || 'list').trim().toLowerCase();
      return mode !== 'remove';
    },
  },
  {
    id: 'broadcast',
    tab: 'admin',
    label: 'Broadcast to users',
    description: 'Send a message to signed-in MeshCentral operators (not lab PCs).',
    command: 'Broadcast',
    level: 'D',
    targetMode: 'none',
    adminOnly: true,
    autoRetryForbidden: true,
    noProofCompletion: true,
    parseJson: false,
    fields: [
      { name: 'msg', label: 'Broadcast message', type: 'textarea', required: true },
      { name: 'user', label: 'Specific user ID (optional)', type: 'text', required: false },
    ],
    buildArgs(_targetId, form) {
      const msg = cleanMultiLine(form.msg, 'Message', { required: true, maxLen: 2000 });
      const args = ['--msg', msg];
      const user = cleanSingleLine(form.user, 'User ID', { maxLen: 200 });
      if (user) args.push('--user', user);
      return args;
    },
  },
];

const ACTION_MAP = new Map(FLEET_ACTION_REGISTRY.map((a) => [a.id, a]));

function getActionDef(actionId) {
  if (typeof actionId !== 'string') return null;
  return ACTION_MAP.get(actionId.trim()) || null;
}

function serializeActionDef(action) {
  return {
    id: action.id,
    tab: action.tab,
    label: action.label,
    description: action.description,
    command: action.command,
    level: action.level,
    targetMode: action.targetMode,
    adminOnly: Boolean(action.adminOnly),
    autoRetryForbidden: Boolean(action.autoRetryForbidden),
    noProofCompletion: Boolean(action.noProofCompletion),
    interactive: Boolean(action.interactive),
    amtOnly: Boolean(action.amtOnly),
    parseJson: Boolean(action.parseJson),
    scriptName: action.scriptName || null,
    fields: Array.isArray(action.fields) ? action.fields.map((f) => ({ ...f })) : [],
  };
}

function listActionsForSession({ isAdmin = false } = {}) {
  return FLEET_ACTION_REGISTRY
    .filter((action) => !action.adminOnly || isAdmin === true)
    .map(serializeActionDef);
}

function normalizeTargetIds(targetIds) {
  if (!Array.isArray(targetIds)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of targetIds) {
    const id = cleanSingleLine(raw, 'Target ID', { required: false, maxLen: 256 });
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function computeExpectedConfirm(action, ids, targetNames, formValues) {
  if (ids.length > 1) return 'ALL SELECTED';
  if (ids.length === 1) {
    const id = ids[0];
    const mapped = targetNames && typeof targetNames === 'object' ? targetNames[id] : '';
    const trimmed = typeof mapped === 'string' ? mapped.trim() : '';
    return trimmed || id;
  }
  const f = formValues && typeof formValues === 'object' ? formValues : {};
  const candidate = f.name || f.user || f.userid || f.groupid || f.id || f.devicename
    || (action.id === 'login_tokens' ? (f.mode || 'list') : '')
    || (action.id === 'broadcast' ? 'BROADCAST' : '');
  const cleaned = String(candidate || '').trim();
  return cleaned || action.id;
}

function validateAndBuildAction(
  actionId,
  targetIds = [],
  formValues = {},
  {
    isAdmin = false,
    confirmText = '',
    targetNames = {},
    toolkitRoot = '',
    mode = 'execute',
  } = {}
) {
  if (typeof actionId !== 'string' || !actionId.trim()) {
    throw new Error('Action ID is required');
  }
  const rawId = actionId.trim();
  if (EXCLUDED_COMMANDS.has(rawId.toLowerCase())) {
    throw new Error(`Command is excluded from IT Toolkit Fleet: ${rawId}`);
  }

  const action = getActionDef(rawId);
  if (!action) {
    throw new Error(`Unknown Fleet action: ${rawId}`);
  }
  if (EXCLUDED_COMMANDS.has(action.command.toLowerCase())) {
    throw new Error(`Command is excluded from IT Toolkit Fleet: ${action.command}`);
  }
  if (action.adminOnly && isAdmin !== true) {
    throw new Error(`Action requires administrator rights: ${action.id}`);
  }

  const ids = normalizeTargetIds(targetIds);
  if (action.targetMode === 'single' && ids.length !== 1) {
    throw new Error(`${action.label} requires exactly 1 target`);
  }
  if ((action.targetMode === 'many' || action.targetMode === 'group') && ids.length < 1) {
    throw new Error(`${action.label} requires at least 1 target`);
  }

  const safeForm = (formValues && typeof formValues === 'object') ? formValues : {};
  const effectiveTargets = (action.targetMode === 'none')
    ? ['']
    : (action.targetMode === 'device_or_none' && ids.length === 0 ? [''] : ids);

  const expectedConfirm = action.level === 'D'
    ? computeExpectedConfirm(action, effectiveTargets.filter(Boolean), targetNames, safeForm)
    : null;

  if (action.level === 'D' && mode !== 'preview') {
    const typed = typeof confirmText === 'string' ? confirmText.trim() : '';
    if (!typed || typed !== expectedConfirm) {
      throw new Error(`Level D confirmation mismatch. Type "${expectedConfirm}" to confirm.`);
    }
  }

  const expectState = typeof action.resolveExpectState === 'function'
    ? action.resolveExpectState(safeForm)
    : (action.noProofCompletion ? 'Sent' : 'Succeeded');

  const parseJson = typeof action.resolveParseJson === 'function'
    ? action.resolveParseJson(safeForm)
    : Boolean(action.parseJson);

  const invocations = effectiveTargets.map((targetId) => {
    const args = action.buildArgs(targetId, safeForm, { toolkitRoot });
    const mappedName = targetId && targetNames && typeof targetNames === 'object'
      ? targetNames[targetId]
      : '';
    const targetName = targetId ? (String(mappedName || '').trim() || targetId) : '(server)';

    return {
      targetId,
      targetName,
      command: action.command,
      args,
      redactedArgs: redactArgsForDisplay(args),
      parseJson,
      expectState,
      allowOffline: action.id === 'power_wake' || action.amtOnly === true || action.targetMode === 'group' || !targetId,
    };
  });

  return {
    action: serializeActionDef(action),
    expectedConfirm,
    invocations,
  };
}

module.exports = {
  FLEET_ACTION_TABS,
  FLEET_ACTION_REGISTRY,
  EXCLUDED_COMMANDS,
  getActionDef,
  listActionsForSession,
  validateAndBuildAction,
  loadQuickScript,
  redactArgsForDisplay,
};
