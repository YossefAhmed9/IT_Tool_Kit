'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const SENSITIVE_KEY_NAME_RE = /^(?:password|passwd|pwd|passphrase|ittoolkit_domain_pass|api_?key|access_?token|auth_?token|bearer_?token|id_?token|refresh_?token|client_?secret|secret|private_?key|recovery_?key|bitlocker_?key|key_?content)$/i;

const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const BITLOCKER_RECOVERY_KEY_RE = /\b\d{6}(?:-\d{6}){7}\b/g;
const WIFI_KEY_CONTENT_RE = /Key\s+Content\s*:\s*.*/gi;
const BEARER_TOKEN_RE = /\b(Bearer)\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JSON_DOUBLE_SECRET_RE = /("(?:password|passwd|pwd|ITTOOLKIT_DOMAIN_PASS|api_key|apikey|access_token|auth_token|client_secret|secret)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi;
const JSON_SINGLE_SECRET_RE = /('(?:password|passwd|pwd|ITTOOLKIT_DOMAIN_PASS|api_key|apikey|access_token|auth_token|client_secret|secret)'\s*:\s*')((?:\\.|[^'\\])*)(')/gi;
const CLI_FLAG_SECRET_RE = /(^|[\s;,])(--?(?:password|passwd|pwd|ITTOOLKIT_DOMAIN_PASS|api_key|apikey|access_token|auth_token|client_secret|secret)(?:\s+|=))(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&|;,"']+)/gi;
const KV_SECRET_RE = /(^|[\s&;,?])((?:password|passwd|pwd|ITTOOLKIT_DOMAIN_PASS|api_key|apikey|access_token|auth_token|client_secret|secret)\s*[=:]\s*)(?!["']?\[REDACTED\])(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&;,;"']+)/gi;

const AUTHENTICODE_PS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$sig = Get-AuthenticodeSignature -LiteralPath $env:ITTOOLKIT_SIG_TARGET',
  "$pub = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Subject } else { '' }",
  "$thumb = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Thumbprint } else { '' }",
  '[ordered]@{ status = [string]$sig.Status; statusMessage = [string]$sig.StatusMessage; publisher = $pub; thumbprint = $thumb } | ConvertTo-Json -Compress',
].join('; ');

function redactSensitiveText(text) {
  if (text === null || text === undefined) return '';
  let out = String(text);
  out = out.replace(PEM_PRIVATE_KEY_RE, '[REDACTED_PRIVATE_KEY]');
  out = out.replace(BITLOCKER_RECOVERY_KEY_RE, '[REDACTED_RECOVERY_KEY]');
  out = out.replace(WIFI_KEY_CONTENT_RE, 'Key Content : [REDACTED]');
  out = out.replace(BEARER_TOKEN_RE, '$1 [REDACTED]');
  out = out.replace(JSON_DOUBLE_SECRET_RE, '$1[REDACTED]$3');
  out = out.replace(JSON_SINGLE_SECRET_RE, '$1[REDACTED]$3');
  out = out.replace(CLI_FLAG_SECRET_RE, '$1$2[REDACTED]');
  out = out.replace(KV_SECRET_RE, '$1$2[REDACTED]');
  return out;
}

function redactObject(obj, depth = 0, seen = new WeakSet()) {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') return redactSensitiveText(obj);
  if (typeof obj !== 'object') return obj;
  if (depth > 8) return '[MAX_DEPTH]';
  if (obj instanceof Date) return obj.toISOString();
  if (obj instanceof Error) {
    return {
      name: obj.name,
      message: redactSensitiveText(obj.message),
    };
  }
  if (seen.has(obj)) return '[Circular]';
  seen.add(obj);

  try {
    if (Array.isArray(obj)) {
      return obj.map((item) => redactObject(item, depth + 1, seen));
    }
    const clone = {};
    for (const key of Object.keys(obj)) {
      if (SENSITIVE_KEY_NAME_RE.test(key)) {
        clone[key] = '[REDACTED]';
      } else {
        clone[key] = redactObject(obj[key], depth + 1, seen);
      }
    }
    return clone;
  } finally {
    seen.delete(obj);
  }
}

function normalizeForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isStrictlyInside(candidate, root) {
  const rel = path.relative(normalizeForCompare(root), normalizeForCompare(candidate));
  return Boolean(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !rel.startsWith('../') && !path.isAbsolute(rel);
}

function canonicalizeScriptPath(scriptsRoot, relativeScriptPath) {
  if (typeof scriptsRoot !== 'string' || !scriptsRoot.trim() || scriptsRoot.includes('\0')) {
    throw new Error('Invalid scripts root path');
  }
  if (typeof relativeScriptPath !== 'string' || !relativeScriptPath.trim() || relativeScriptPath.includes('\0')) {
    throw new Error('Invalid script path');
  }
  if (/^(\\\\|\/\/)/.test(relativeScriptPath)) {
    throw new Error('UNC script paths are not allowed');
  }
  if (!relativeScriptPath.toLowerCase().endsWith('.ps1')) {
    throw new Error('Only .ps1 script files are allowed');
  }

  const rootResolved = path.resolve(scriptsRoot);
  const target = path.resolve(rootResolved, relativeScriptPath);
  if (!isStrictlyInside(target, rootResolved)) {
    throw new Error('Script path traversal blocked');
  }

  if (fs.existsSync(target) && fs.existsSync(rootResolved)) {
    try {
      const realRoot = fs.realpathSync(rootResolved);
      const realTarget = fs.realpathSync(target);
      if (!isStrictlyInside(realTarget, realRoot)) {
        throw new Error('Script symlink traversal blocked');
      }
    } catch (err) {
      if (err && err.message === 'Script symlink traversal blocked') throw err;
      if (!err || (err.code !== 'EPERM' && err.code !== 'EACCES' && err.code !== 'ENOENT')) {
        throw err;
      }
    }
  }

  return target;
}

function normalizeActionMetadata(action) {
  if (!action || typeof action !== 'object') return action;
  const estSec = Number(action.estimatedSeconds);
  const defaultTimeout = Math.max(120000, ((Number.isFinite(estSec) && estSec > 0 ? estSec : 30) * 1000) * 4);
  const timeoutMs = (typeof action.timeoutMs === 'number' && Number.isFinite(action.timeoutMs) && action.timeoutMs > 0)
    ? action.timeoutMs
    : defaultTimeout;
  return {
    ...action,
    timeoutMs,
    prerequisites: Array.isArray(action.prerequisites) ? [...action.prerequisites] : [],
    verificationStep: action.verificationStep !== undefined ? action.verificationStep : null,
  };
}

function extractOutputsFromData(data) {
  if (!data || typeof data !== 'object') return [];
  const outputs = [];
  if (typeof data.bundleDir === 'string' && data.bundleDir) {
    outputs.push({ kind: 'directory', path: data.bundleDir, label: 'bundleDir' });
  }
  if (Array.isArray(data.files)) {
    for (const f of data.files) {
      if (typeof f === 'string' && f) {
        outputs.push({ kind: 'file', path: f, label: path.basename(f) });
      } else if (f && typeof f === 'object' && typeof f.path === 'string' && f.path) {
        outputs.push({ kind: f.kind || 'file', path: f.path, label: f.label || path.basename(f.path) });
      }
    }
  }
  for (const [key, kind] of [
    ['targetPath', 'path'],
    ['exportPath', 'file'],
    ['jsonPath', 'json'],
    ['htmlPath', 'html'],
  ]) {
    if (typeof data[key] === 'string' && data[key]) {
      outputs.push({ kind, path: data[key], label: key });
    }
  }
  return outputs;
}

function normalizeOperationResult(raw, meta = {}) {
  const base = (raw && typeof raw === 'object')
    ? { ...raw }
    : { status: 'error', summary: String(raw || 'Empty result'), data: {}, messages: [] };
  const safeMeta = (meta && typeof meta === 'object') ? meta : {};
  const data = (base.data && typeof base.data === 'object') ? base.data : {};

  let durationMs = 0;
  if (typeof base.durationMs === 'number' && Number.isFinite(base.durationMs) && base.durationMs >= 0) {
    durationMs = base.durationMs;
  } else if (typeof safeMeta.durationMs === 'number' && Number.isFinite(safeMeta.durationMs) && safeMeta.durationMs >= 0) {
    durationMs = safeMeta.durationMs;
  }

  let findings;
  if (Array.isArray(base.findings)) {
    findings = base.findings;
  } else if (Array.isArray(data.tests)) {
    findings = data.tests.map((t) => ({
      id: (t && t.id) || '',
      name: (t && t.name) || '',
      category: (t && t.category) || '',
      status: (t && t.status) || '',
      summary: (t && t.summary) || '',
      messages: (t && Array.isArray(t.messages)) ? t.messages : [],
    }));
  } else {
    findings = [];
  }

  let warnings;
  if (Array.isArray(base.warnings)) {
    warnings = base.warnings.map((w) => String(w));
  } else if (Array.isArray(data.tests)) {
    warnings = data.tests
      .filter((t) => t && t.status === 'warn' && t.summary)
      .map((t) => String(t.summary));
  } else if (base.status === 'warn' && base.summary) {
    warnings = [String(base.summary)];
  } else {
    warnings = [];
  }

  const changes = Array.isArray(base.changes)
    ? base.changes
    : (Array.isArray(base.changed) ? base.changed : []);
  const verification = base.verification !== undefined ? base.verification : null;
  const outputs = Array.isArray(base.outputs) ? base.outputs : extractOutputsFromData(data);
  const rollbackRef = base.rollbackRef !== undefined
    ? base.rollbackRef
    : (safeMeta.rollbackRef || (base.undo ? {
      undoAvailable: true,
      undoKey: base.id || null,
      restorePointCreated: false,
      restorePointSummary: '',
    } : null));

  return {
    ...base,
    durationMs,
    findings,
    warnings,
    changes,
    verification,
    outputs,
    rollbackRef,
  };
}

function classifyInstallerTrust({ expectedSha256, actualSha256, signatureInfo } = {}) {
  const sigPublisher = (signatureInfo && typeof signatureInfo.publisher === 'string')
    ? signatureInfo.publisher
    : '';
  const expHash = typeof expectedSha256 === 'string' ? expectedSha256.trim().toLowerCase() : '';
  const actHash = typeof actualSha256 === 'string' ? actualSha256.trim().toLowerCase() : '';

  if (expHash && (!actHash || actHash !== expHash)) {
    return {
      trustState: 'Invalid',
      publisher: sigPublisher,
      reason: 'SHA-256 hash mismatch',
    };
  }
  if (signatureInfo && ['HashMismatch', 'NotTrusted', 'Incompatible'].includes(signatureInfo.status)) {
    return {
      trustState: 'Invalid',
      publisher: sigPublisher,
      reason: signatureInfo.statusMessage || signatureInfo.status,
    };
  }
  if (expHash && actHash && actHash === expHash) {
    return {
      trustState: 'Verified',
      publisher: sigPublisher,
      reason: 'SHA-256 matched manifest',
    };
  }
  if (signatureInfo && signatureInfo.status === 'Valid') {
    return {
      trustState: 'Signed',
      publisher: sigPublisher,
      reason: 'Valid Authenticode signature',
    };
  }
  return {
    trustState: 'Unknown',
    publisher: sigPublisher,
    reason: 'No manifest SHA-256 hash or valid Authenticode signature',
  };
}

function inspectAuthenticodeSignature(filePath, psPath = 'powershell.exe', timeoutMs = 15000) {
  return new Promise((resolve) => {
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) {
      resolve({ status: 'Unknown', statusMessage: 'Invalid file path', publisher: '', thumbprint: '' });
      return;
    }
    const resolvedPath = path.resolve(filePath);
    if (!fs.existsSync(resolvedPath)) {
      resolve({ status: 'Unknown', statusMessage: 'File not found', publisher: '', thumbprint: '' });
      return;
    }

    const args = ['-NoProfile', '-NonInteractive', '-Command', AUTHENTICODE_PS_SCRIPT];
    const env = { ...process.env, ITTOOLKIT_SIG_TARGET: resolvedPath };

    try {
      execFile(
        psPath || 'powershell.exe',
        args,
        {
          env,
          timeout: timeoutMs,
          windowsHide: true,
          shell: false,
          maxBuffer: 1024 * 1024,
        },
        (err, stdout) => {
          if (err) {
            resolve({
              status: 'Unknown',
              statusMessage: redactSensitiveText(err.message || 'Signature inspection failed'),
              publisher: '',
              thumbprint: '',
            });
            return;
          }
          try {
            const parsed = JSON.parse(String(stdout || '').trim());
            resolve({
              status: typeof parsed.status === 'string' && parsed.status ? parsed.status : 'Unknown',
              statusMessage: typeof parsed.statusMessage === 'string' ? parsed.statusMessage : '',
              publisher: typeof parsed.publisher === 'string' ? parsed.publisher : '',
              thumbprint: typeof parsed.thumbprint === 'string' ? parsed.thumbprint : '',
            });
          } catch (parseErr) {
            resolve({
              status: 'Unknown',
              statusMessage: redactSensitiveText(parseErr.message || 'Invalid signature output'),
              publisher: '',
              thumbprint: '',
            });
          }
        }
      );
    } catch (spawnErr) {
      resolve({
        status: 'Unknown',
        statusMessage: redactSensitiveText(spawnErr.message || 'Failed to launch PowerShell'),
        publisher: '',
        thumbprint: '',
      });
    }
  });
}

module.exports = {
  redactSensitiveText,
  redactObject,
  canonicalizeScriptPath,
  normalizeActionMetadata,
  normalizeOperationResult,
  classifyInstallerTrust,
  inspectAuthenticodeSignature,
};
