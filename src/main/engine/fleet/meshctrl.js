'use strict';

const childProcess = require('child_process');
const path = require('path');
const { redactSensitiveText } = require('../security-utils');

const FORBIDDEN_CREDENTIAL_FLAG_RE = /^--?(?:loginpass|token|loginkey|loginkeyfile)(?:=.*)?$/i;
const COMMAND_NAME_RE = /^[A-Za-z][A-Za-z0-9]*$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

const MESHCTRL_JSON_DOUBLE_SECRET_RE = /("(?:loginpass|login_?pass|loginkey|login_?key|tokenpass|token_?pass|logintoken|login_?token|token2fa|meshctrl_loginpass|meshctrl_token|meshctrl_loginkey|x-meshauth)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi;
const MESHCTRL_JSON_SINGLE_SECRET_RE = /('?(?:loginpass|login_?pass|loginkey|login_?key|tokenpass|token_?pass|logintoken|login_?token|token2fa|meshctrl_loginpass|meshctrl_token|meshctrl_loginkey|x-meshauth)'?\s*:\s*')((?:\\.|[^'\\])*)(')/gi;
const MESHCTRL_CLI_SECRET_RE = /(^|[\s;,])(--?(?:loginpass|token|loginkey|loginkeyfile)(?:\s+|=))(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&|;,"']+)/gi;
const MESHCTRL_KV_SECRET_RE = /(^|[\s&;,?])((?:loginpass|login_?pass|loginkey|login_?key|tokenpass|token_?pass|logintoken|login_?token|token2fa|meshctrl_loginpass|meshctrl_token|meshctrl_loginkey|x-meshauth)\s*[=:]\s*)(?!["']?\[REDACTED\])(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&;,;"']+)/gi;

const SAFE_ENV_KEYS = [
  'PATH',
  'Path',
  'SystemRoot',
  'SYSTEMROOT',
  'WINDIR',
  'windir',
  'TEMP',
  'TMP',
  'COMSPEC',
  'ComSpec',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'LANG',
  'LC_ALL',
];

function redactMeshCtrlText(text) {
  let out = redactSensitiveText(text);
  out = out.replace(MESHCTRL_JSON_DOUBLE_SECRET_RE, '$1[REDACTED]$3');
  out = out.replace(MESHCTRL_JSON_SINGLE_SECRET_RE, '$1[REDACTED]$3');
  out = out.replace(MESHCTRL_CLI_SECRET_RE, '$1$2[REDACTED]');
  out = out.replace(MESHCTRL_KV_SECRET_RE, '$1$2[REDACTED]');
  return out;
}

function resolveMeshCtrlPath() {
  const rawPath = path.join(__dirname, 'vendor', 'meshctrl.js');
  if (rawPath.includes('app.asar') && !rawPath.includes('app.asar.unpacked')) {
    return rawPath.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
  }
  return rawPath;
}

function normalizeFingerprint(fp) {
  if (fp === null || fp === undefined) return '';
  const hex = String(fp).replace(/[^A-Fa-f0-9]/g, '').toUpperCase();
  return hex.length === 64 ? hex : '';
}

function isLocalhostHost(hostname) {
  const lower = String(hostname || '').toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1';
}

function normalizeServerUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    throw new Error('Server URL must be a string');
  }
  if (CONTROL_CHAR_RE.test(rawUrl)) {
    throw new Error('Server URL must not contain control characters');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Server URL is required');
  }

  const schemeSepIdx = trimmed.indexOf('://');
  if (schemeSepIdx === -1) {
    throw new Error('Server URL must include a scheme (wss:// or https://)');
  }
  const afterScheme = trimmed.slice(schemeSepIdx + 3);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const rawAuthority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (rawAuthority.includes('@')) {
    throw new Error('Server URL must not include embedded credentials or "@"');
  }
  if (trimmed.includes('?')) {
    throw new Error('Server URL must not include a query string');
  }
  if (trimmed.includes('#')) {
    throw new Error('Server URL must not include a fragment');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    throw new Error('Invalid server URL');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Server URL must not include embedded credentials');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('Server URL must not include query strings or fragments');
  }
  if (!parsed.hostname) {
    throw new Error('Server URL must include a valid hostname');
  }

  let wsProtocol;
  if (parsed.protocol === 'wss:' || parsed.protocol === 'https:') {
    wsProtocol = 'wss:';
  } else if (parsed.protocol === 'ws:' || parsed.protocol === 'http:') {
    if (!isLocalhostHost(parsed.hostname)) {
      throw new Error('Insecure ws:// or http:// URLs are allowed only for localhost or 127.0.0.1');
    }
    wsProtocol = 'ws:';
  } else {
    throw new Error('Unsupported server URL scheme; use wss:// or https://');
  }

  let pathname = parsed.pathname || '';
  if (pathname === '/') {
    pathname = '';
  } else if (pathname.endsWith('/')) {
    pathname = pathname.replace(/\/+$/, '');
  }

  return `${wsProtocol}//${parsed.host}${pathname}`;
}

function toHttpsOrigin(rawUrl) {
  const wsUrl = normalizeServerUrl(rawUrl);
  const parsed = new URL(wsUrl);
  const httpProtocol = parsed.protocol === 'ws:' ? 'http:' : 'https:';
  return `${httpProtocol}//${parsed.host}`;
}

function safeKillChild(child) {
  if (!child || typeof child.kill !== 'function') return;
  try {
    child.kill();
  } catch (_) {
    // Ignore errors when child already exited.
  }
}

class MeshCtrlRunner {
  constructor({ execPath = process.execPath, scriptPath = null, execFileImpl = null, spawnImpl = null } = {}) {
    this.execPath = execPath || process.execPath;
    this.scriptPath = scriptPath || resolveMeshCtrlPath();
    this._execFile = execFileImpl || childProcess.execFile;
    this._spawn = spawnImpl || childProcess.spawn;
    this._activeChildren = new Map();
    this._nextRunId = 1;
  }

  _buildEnv({ credentials = null, pinnedFingerprint = '' } = {}) {
    const env = {};
    for (const key of SAFE_ENV_KEYS) {
      if (process.env[key] !== undefined) {
        env[key] = process.env[key];
      }
    }
    env.ELECTRON_RUN_AS_NODE = '1';

    if (pinnedFingerprint !== undefined && pinnedFingerprint !== null && String(pinnedFingerprint).trim() !== '') {
      const normalizedFp = normalizeFingerprint(pinnedFingerprint);
      if (!normalizedFp) {
        throw new Error('Invalid pinned TLS certificate fingerprint');
      }
      env.MESHCTRL_CERT_FINGERPRINT = normalizedFp;
    }

    if (credentials && typeof credentials === 'object') {
      const mappings = [
        ['MESHCTRL_LOGINUSER', credentials.loginuser !== undefined ? credentials.loginuser : credentials.username],
        ['MESHCTRL_LOGINPASS', credentials.loginpass !== undefined ? credentials.loginpass : credentials.password],
        ['MESHCTRL_TOKEN', credentials.token !== undefined ? credentials.token : credentials.token2fa],
        ['MESHCTRL_LOGINKEY', credentials.loginkey !== undefined ? credentials.loginkey : credentials.loginKey],
      ];
      for (const [envKey, rawVal] of mappings) {
        if (rawVal === undefined || rawVal === null) continue;
        const val = String(rawVal);
        if (!val) continue;
        if (val.includes('\0')) {
          throw new Error(`Invalid null byte in credential field ${envKey}`);
        }
        env[envKey] = val;
      }
    }

    return env;
  }

  _validateCommand(command) {
    if (typeof command !== 'string' || !command.trim() || command.includes('\0')) {
      throw new Error('Invalid MeshCtrl command');
    }
    if (!COMMAND_NAME_RE.test(command)) {
      throw new Error('Invalid MeshCtrl command name');
    }
    return command;
  }

  _validateArgs(args) {
    if (args === undefined || args === null) return [];
    if (!Array.isArray(args)) {
      throw new Error('MeshCtrl arguments must be an array of strings');
    }
    const safeArgs = [];
    for (const arg of args) {
      if (typeof arg !== 'string') {
        throw new Error('MeshCtrl arguments must contain only strings');
      }
      if (arg.includes('\0')) {
        throw new Error('MeshCtrl arguments must not contain null bytes');
      }
      if (FORBIDDEN_CREDENTIAL_FLAG_RE.test(arg.trim())) {
        const flagName = arg.trim().split('=')[0];
        throw new Error(`Forbidden CLI credential flag rejected: ${flagName} (pass credentials via environment only)`);
      }
      safeArgs.push(arg);
    }
    return safeArgs;
  }

  async run(command, args = [], options = {}) {
    const {
      serverUrl = '',
      credentials = null,
      pinnedFingerprint = '',
      timeoutMs = 30000,
      parseJson = false,
      signal = null,
      redactOutput = true,
    } = options || {};

    const safeCommand = this._validateCommand(command);
    const safeArgs = this._validateArgs(args);
    const wsUrl = serverUrl ? normalizeServerUrl(serverUrl) : '';
    const env = this._buildEnv({ credentials, pinnedFingerprint });
    const safeTimeoutMs = (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0)
      ? Math.floor(timeoutMs)
      : 30000;

    if (signal && signal.aborted) {
      return Promise.resolve({
        ok: false,
        exitCode: null,
        stdout: '',
        stderr: '',
        data: null,
        timedOut: false,
        cancelled: true,
        durationMs: 0,
        error: 'Cancelled',
      });
    }

    const argv = [this.scriptPath, safeCommand, ...safeArgs];
    if (wsUrl) {
      argv.push('--url', wsUrl);
    }

    const runId = this._nextRunId++;
    const startTime = Date.now();

    return new Promise((resolve) => {
      let child = null;
      let settled = false;
      let cancelled = false;

      const onAbort = () => {
        cancelled = true;
        safeKillChild(child);
      };

      const finish = (err, stdout, stderr) => {
        if (settled) return;
        settled = true;
        this._activeChildren.delete(runId);
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }

        const durationMs = Date.now() - startTime;
        const rawStdout = stdout == null ? '' : String(stdout);
        const rawStderr = stderr == null ? '' : String(stderr);
        const cleanStdout = redactOutput === false ? rawStdout : redactMeshCtrlText(rawStdout);
        const cleanStderr = redactMeshCtrlText(rawStderr);

        const timedOut = Boolean(
          !cancelled && err && (err.code === 'ETIMEDOUT' || err.killed === true)
        );

        let exitCode = 0;
        if (err) {
          if (typeof err.code === 'number') {
            exitCode = err.code;
          } else if (child && typeof child.exitCode === 'number') {
            exitCode = child.exitCode;
          } else {
            exitCode = null;
          }
        }

        let data = null;
        if (parseJson) {
          const textToParse = (redactOutput === false ? rawStdout : cleanStdout).trim();
          if (textToParse) {
            try {
              data = JSON.parse(textToParse);
            } catch (_) {
              data = null;
            }
          }
        }

        const ok = !err && !timedOut && !cancelled && exitCode === 0;
        let error = null;
        if (cancelled) {
          error = 'Cancelled';
        } else if (timedOut) {
          error = `Timed out after ${safeTimeoutMs}ms`;
        } else if (err) {
          error = redactMeshCtrlText(err.message || cleanStderr || 'MeshCtrl command failed');
        }

        resolve({
          ok,
          exitCode,
          stdout: cleanStdout,
          stderr: cleanStderr,
          data,
          timedOut,
          cancelled,
          durationMs,
          error,
        });
      };

      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      try {
        child = this._execFile(
          this.execPath,
          argv,
          {
            env,
            timeout: safeTimeoutMs,
            windowsHide: true,
            shell: false,
            maxBuffer: 10 * 1024 * 1024,
          },
          finish
        );
        if (child && !settled) {
          this._activeChildren.set(runId, child);
        }
      } catch (spawnErr) {
        finish(spawnErr, '', '');
      }
    });
  }

  spawnStream(command, args = [], options = {}) {
    const {
      serverUrl = '',
      credentials = null,
      pinnedFingerprint = '',
      onLine = null,
      onExit = null,
      onError = null,
    } = options || {};

    const safeCommand = this._validateCommand(command);
    if (safeCommand.toLowerCase() !== 'showevents') {
      throw new Error('spawnStream is restricted to ShowEvents');
    }
    const safeArgs = this._validateArgs(args);
    const wsUrl = serverUrl ? normalizeServerUrl(serverUrl) : '';
    const env = this._buildEnv({ credentials, pinnedFingerprint });

    const argv = [this.scriptPath, safeCommand, ...safeArgs];
    if (wsUrl) {
      argv.push('--url', wsUrl);
    }

    const runId = this._nextRunId++;
    const child = this._spawn(this.execPath, argv, {
      env,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this._activeChildren.set(runId, child);

    let stdoutBuffer = '';
    let stderrBuffer = '';
    let cancelled = false;
    let exited = false;

    const emitLines = (chunk, isStderr) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
      if (isStderr) {
        stderrBuffer += text;
        const lines = stderrBuffer.split(/\r?\n/);
        stderrBuffer = lines.pop() || '';
        for (const line of lines) {
          if (line && typeof onError === 'function') {
            onError(redactMeshCtrlText(line));
          }
        }
      } else {
        stdoutBuffer += text;
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() || '';
        for (const line of lines) {
          if (typeof onLine === 'function') {
            onLine(redactMeshCtrlText(line));
          }
        }
      }
    };

    if (child.stdout && typeof child.stdout.on === 'function') {
      child.stdout.on('data', (chunk) => emitLines(chunk, false));
    }
    if (child.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('data', (chunk) => emitLines(chunk, true));
    }

    const finishExit = (code, signal, err) => {
      if (exited) return;
      exited = true;
      this._activeChildren.delete(runId);

      if (stdoutBuffer && typeof onLine === 'function') {
        onLine(redactMeshCtrlText(stdoutBuffer));
        stdoutBuffer = '';
      }
      if (stderrBuffer && typeof onError === 'function') {
        onError(redactMeshCtrlText(stderrBuffer));
        stderrBuffer = '';
      }
      if (typeof onExit === 'function') {
        onExit({
          code: typeof code === 'number' ? code : null,
          signal: signal || null,
          cancelled,
          error: err ? redactMeshCtrlText(err.message || String(err)) : null,
        });
      }
    };

    if (typeof child.on === 'function') {
      child.on('error', (err) => finishExit(null, null, err));
      child.on('close', (code, signal) => finishExit(code, signal, null));
    }

    return {
      pid: child && typeof child.pid === 'number' ? child.pid : null,
      cancel: () => {
        if (cancelled) return;
        cancelled = true;
        this._activeChildren.delete(runId);
        safeKillChild(child);
      },
    };
  }

  cancelAll() {
    const entries = Array.from(this._activeChildren.values());
    this._activeChildren.clear();
    for (const child of entries) {
      safeKillChild(child);
    }
  }
}

module.exports = {
  MeshCtrlRunner,
  resolveMeshCtrlPath,
  normalizeFingerprint,
  normalizeServerUrl,
  toHttpsOrigin,
};
