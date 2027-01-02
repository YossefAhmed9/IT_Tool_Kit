'use strict';

const fs = require('fs');
const path = require('path');
const { redactObject, redactSensitiveText } = require('../security-utils');

const FLEET_SENSITIVE_KEY_RE = /^(?:password|passwd|pwd|passphrase|loginpass|login_?pass|loginkey|login_?key|login_?token|token_?pass|tokenpass|token2fa|totp|otp|token|x-?meshauth|meshctrl_loginpass|meshctrl_token|meshctrl_loginkey|api_?key|access_?token|auth_?token|bearer_?token|id_?token|refresh_?token|client_?secret|secret|private_?key|recovery_?key|bitlocker_?key|key_?content)$/i;

const FLEET_JSON_DOUBLE_SECRET_RE = /("(?:loginpass|login_?pass|loginkey|login_?key|tokenpass|token_?pass|logintoken|login_?token|token2fa|token|meshctrl_loginpass|meshctrl_token|meshctrl_loginkey|x-meshauth)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi;
const FLEET_JSON_SINGLE_SECRET_RE = /('?(?:loginpass|login_?pass|loginkey|login_?key|tokenpass|token_?pass|logintoken|login_?token|token2fa|token|meshctrl_loginpass|meshctrl_token|meshctrl_loginkey|x-meshauth)'?\s*:\s*')((?:\\.|[^'\\])*)(')/gi;
const FLEET_CLI_SECRET_RE = /(^|[\s;,])(--?(?:loginpass|token|loginkey|loginkeyfile)(?:\s+|=))(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&|;,"']+)/gi;
const FLEET_KV_SECRET_RE = /(^|[\s&;,?])((?:loginpass|login_?pass|loginkey|login_?key|tokenpass|token_?pass|logintoken|login_?token|token2fa|token|meshctrl_loginpass|meshctrl_token|meshctrl_loginkey|x-meshauth)\s*[=:]\s*)(?!["']?\[REDACTED\])(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&;,;"']+)/gi;
const FLEET_RECOVERY_KEY_RE = /\b\d{6}(?:-\d{6}){7}\b/g;

function redactFleetText(text) {
  let out = redactSensitiveText(text);
  out = out.replace(FLEET_RECOVERY_KEY_RE, '[REDACTED_RECOVERY_KEY]');
  out = out.replace(FLEET_JSON_DOUBLE_SECRET_RE, '$1[REDACTED]$3');
  out = out.replace(FLEET_JSON_SINGLE_SECRET_RE, '$1[REDACTED]$3');
  out = out.replace(FLEET_CLI_SECRET_RE, '$1$2[REDACTED]');
  out = out.replace(FLEET_KV_SECRET_RE, '$1$2[REDACTED]');
  return out;
}

function redactFleetValue(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactFleetText(value);
  if (typeof value !== 'object') return value;
  if (depth > 8) return '[MAX_DEPTH]';
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactFleetText(value.message),
    };
  }
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactFleetValue(item, depth + 1, seen));
    }
    const clone = {};
    for (const key of Object.keys(value)) {
      if (FLEET_SENSITIVE_KEY_RE.test(key)) {
        clone[key] = '[REDACTED]';
      } else {
        clone[key] = redactFleetValue(value[key], depth + 1, seen);
      }
    }
    return clone;
  } finally {
    seen.delete(value);
  }
}

class FleetAuditLog {
  constructor({ writableRoot, engineAuditFn = null, maxEntries = 2000 } = {}) {
    if (typeof writableRoot !== 'string' || !writableRoot.trim()) {
      throw new Error('writableRoot is required for FleetAuditLog');
    }
    this._writableRoot = writableRoot;
    this._filePath = path.join(writableRoot, 'logs', 'fleet_meshctrl_audit.jsonl');
    this._engineAuditFn = typeof engineAuditFn === 'function' ? engineAuditFn : null;
    this._maxEntries = (typeof maxEntries === 'number' && Number.isFinite(maxEntries) && maxEntries > 0)
      ? Math.floor(maxEntries)
      : 2000;
  }

  getFilePath() {
    return this._filePath;
  }

  _trimIfNeeded() {
    try {
      const content = fs.readFileSync(this._filePath, 'utf8');
      const lines = content.split(/\r?\n/).filter((line) => line.trim().length > 0);
      if (lines.length <= this._maxEntries) return;
      const kept = lines.slice(lines.length - this._maxEntries).join('\n') + '\n';
      const tmpPath = `${this._filePath}.tmp`;
      fs.writeFileSync(tmpPath, kept, 'utf8');
      fs.renameSync(tmpPath, this._filePath);
    } catch (_) {
      // Trimming is best-effort and must not lose the appended record.
    }
  }

  append({
    account = '',
    actionId = '',
    command = '',
    level = 'info',
    dryRun = false,
    targets = [],
    resultCounts = {},
    summary = '',
  } = {}) {
    const entry = redactObject(redactFleetValue({
      timestamp: new Date().toISOString(),
      account: String(account || ''),
      actionId: String(actionId || ''),
      command: String(command || ''),
      level: String(level || 'info'),
      dryRun: Boolean(dryRun),
      targets: Array.isArray(targets) ? targets : [],
      resultCounts: (resultCounts && typeof resultCounts === 'object') ? resultCounts : {},
      summary: String(summary || ''),
    }));

    fs.mkdirSync(path.dirname(this._filePath), { recursive: true });
    fs.appendFileSync(this._filePath, `${JSON.stringify(entry)}\n`, 'utf8');
    this._trimIfNeeded();

    if (this._engineAuditFn) {
      try {
        this._engineAuditFn({
          source: 'fleet',
          timestamp: entry.timestamp,
          account: entry.account,
          actionId: entry.actionId,
          command: entry.command,
          level: entry.level,
          dryRun: entry.dryRun,
          summary: entry.summary,
        });
      } catch (_) {
        // Mirror failures must never break fleet audit persistence.
      }
    }

    return entry;
  }

  readEntries(limit = 200) {
    if (!fs.existsSync(this._filePath)) return [];
    const safeLimit = (typeof limit === 'number' && Number.isFinite(limit) && limit > 0)
      ? Math.min(Math.floor(limit), this._maxEntries)
      : 200;

    const raw = fs.readFileSync(this._filePath, 'utf8');
    const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
    const slice = lines.slice(Math.max(0, lines.length - safeLimit)).reverse();

    const entries = [];
    for (const line of slice) {
      try {
        entries.push(JSON.parse(line));
      } catch (_) {
        // Skip malformed lines cleanly.
      }
    }
    return entries;
  }
}

module.exports = {
  FleetAuditLog,
};
