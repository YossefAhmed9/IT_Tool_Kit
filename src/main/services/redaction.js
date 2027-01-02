'use strict';

const SENSITIVE_FLAGS = new Set([
  '-password',
  '-credential',
  '-token',
  '-secret',
  '-undojson',
  '-apikey',
]);

const SENSITIVE_KEY_RE = /pass(word)?|secret|token|keycontent|recoverykey|authorization|apikey/i;

function redactSensitiveText(input) {
  if (input === null || input === undefined) return '';
  let text = String(input);
  if (!text) return text;

  // PEM private key blocks
  text = text.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED-PRIVATE-KEY]'
  );

  // Wi-Fi key content from netsh output
  text = text.replace(/(Key\s*Content\s*:\s*)([^\r\n]+)/gi, '$1[REDACTED]');

  // BitLocker 48-digit recovery keys (8 groups of 6 digits)
  text = text.replace(/\b\d{6}(?:-\d{6}){7}\b/g, '[REDACTED-RECOVERY-KEY]');

  // Authorization Bearer headers and bare Bearer tokens
  text = text.replace(/(Authorization\s*:\s*Bearer\s+)([^\s,;]+)/gi, '$1[REDACTED]');
  text = text.replace(/(\bBearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi, '$1[REDACTED]');

  // JSON-style "password": "...", "token": "...", etc.
  text = text.replace(
    /("(?:password|pass|secret|token|apiKey|api_key|keyContent|recoveryKey|authorization)"\s*:\s*")([^"]*)(")/gi,
    '$1[REDACTED]$3'
  );

  // Query/config style token=..., password=..., secret=..., apikey=...
  text = text.replace(
    /(\b(?:password|passwd|secret|token|api_key|apikey|recovery_key)\s*[=:]\s*)([^\s&;,"']+)/gi,
    '$1[REDACTED]'
  );

  // PowerShell-style -Password <val>, -UndoJson <val>, etc.
  text = text.replace(
    /(^|\s)(-(?:Password|Credential|Token|Secret|UndoJson|ApiKey)\s+)("[^"]*"|'[^']*'|\S+)/gi,
    '$1$2[REDACTED]'
  );

  return text;
}

function redactSensitiveArgs(args = []) {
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
    if (SENSITIVE_FLAGS.has(str.toLowerCase())) {
      out.push(str);
      redactNext = true;
    } else {
      out.push(redactSensitiveText(str));
    }
  }
  return out;
}

function redactSensitiveObject(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSensitiveText(value);
  if (typeof value !== 'object') return value;

  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveObject(item, seen));
  }

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactSensitiveObject(v, seen);
    }
  }
  return out;
}

module.exports = {
  redactSensitiveText,
  redactSensitiveArgs,
  redactSensitiveObject,
};
