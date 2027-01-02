'use strict';

const VALID_OPERATION_STATUSES = new Set([
  'ok',
  'warn',
  'fail',
  'error',
  'unsupported',
  'needs_admin',
  'cancelled',
  'unknown',
]);

function normalizeStringArray(value) {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (value === null || value === undefined || value === '') return [];
  return [String(value)];
}

function normalizeActionMetadata(rawAction) {
  const a = rawAction && typeof rawAction === 'object' ? rawAction : {};
  const supportsPreview = Boolean(a.supportsPreview);
  const supportsUndo = Boolean(a.supportsUndo);
  const needsAdmin = Boolean(a.needsAdmin);
  const requiresCredentials = Boolean(a.requiresCredentials);
  const tags = Array.isArray(a.tags) ? a.tags.map((t) => String(t)) : [];
  const params = Array.isArray(a.params) ? a.params : [];

  let timeoutMs;
  if (Number.isInteger(a.timeoutMs) && a.timeoutMs > 0) {
    timeoutMs = a.timeoutMs;
  } else if (a.script === 'fix_run.ps1' || supportsPreview) {
    timeoutMs = 600000;
  } else {
    const est = Number.isFinite(Number(a.estimatedSeconds)) && Number(a.estimatedSeconds) > 0
      ? Number(a.estimatedSeconds)
      : 30;
    timeoutMs = Math.max(60000, Math.round(est * 4000));
  }

  let prerequisites;
  if (Array.isArray(a.prerequisites)) {
    prerequisites = a.prerequisites.map((p) => String(p));
  } else {
    prerequisites = [];
    if (needsAdmin) prerequisites.push('Administrator privileges');
    if (tags.includes('authorized')) prerequisites.push('Explicit authorization');
  }

  const verification = (typeof a.verification === 'string' && a.verification.trim())
    ? a.verification.trim()
    : null;

  let rollbackNote;
  if (typeof a.rollbackNote === 'string' && a.rollbackNote.trim()) {
    rollbackNote = a.rollbackNote.trim();
  } else if (supportsUndo) {
    rollbackNote = 'Reversible via stored Undo snapshot';
  } else if (a.risk === 'safe') {
    rollbackNote = 'Read-only or low-impact operation';
  } else {
    rollbackNote = 'Irreversible — preview changes before applying';
  }

  return {
    ...a,
    supportsPreview,
    supportsUndo,
    needsAdmin,
    requiresCredentials,
    params,
    tags,
    timeoutMs,
    prerequisites,
    verification,
    rollbackNote,
  };
}

function statusToSeverity(status) {
  switch (status) {
    case 'fail':
    case 'error':
      return 'high';
    case 'warn':
    case 'needs_admin':
      return 'medium';
    case 'unknown':
    case 'unsupported':
    case 'cancelled':
      return 'info';
    default:
      return 'low';
  }
}

function normalizeFinding(item, fallbackIdx = 0) {
  if (!item || typeof item !== 'object') {
    return {
      id: `finding_${fallbackIdx}`,
      name: `Finding ${fallbackIdx + 1}`,
      status: 'unknown',
      summary: String(item ?? ''),
      severity: 'info',
    };
  }
  const rawStatus = String(item.status || 'unknown').toLowerCase();
  const status = VALID_OPERATION_STATUSES.has(rawStatus) ? rawStatus : 'unknown';
  return {
    id: String(item.id || `finding_${fallbackIdx}`),
    name: String(item.name || item.id || `Finding ${fallbackIdx + 1}`),
    status,
    summary: String(item.summary ?? ''),
    severity: String(item.severity || statusToSeverity(status)),
  };
}

function normalizeOperationResult(raw, ctx = {}) {
  if (!raw || typeof raw !== 'object') return raw;

  const result = { ...raw };
  const rawStatus = String(result.status || 'unknown').toLowerCase();
  result.status = VALID_OPERATION_STATUSES.has(rawStatus) ? rawStatus : 'unknown';
  result.summary = String(result.summary ?? '');
  result.messages = normalizeStringArray(result.messages);

  if (result.changed !== undefined && !Array.isArray(result.changed)) {
    result.changed = result.changed ? [result.changed] : [];
  }
  if (result.data && Array.isArray(result.data.tests)) {
    result.data = {
      ...result.data,
      tests: result.data.tests.map((t) => ({
        ...t,
        messages: normalizeStringArray(t.messages),
      })),
    };
  }

  const dur = Number(result.durationMs);
  if (result.durationMs !== undefined) {
    result.durationMs = Number.isFinite(dur) && dur >= 0 ? Math.round(dur) : 0;
  }

  let findingsSource = [];
  if (Array.isArray(result.findings)) {
    findingsSource = result.findings;
  } else if (result.data && Array.isArray(result.data.findings)) {
    findingsSource = result.data.findings;
  } else if (result.data && Array.isArray(result.data.tests)) {
    findingsSource = result.data.tests;
  }
  const findings = findingsSource.map((item, idx) => normalizeFinding(item, idx));

  const warningSet = new Set(normalizeStringArray(result.warnings));
  for (const f of findings) {
    if (f.status === 'warn' && f.summary) {
      warningSet.add(`${f.name}: ${f.summary}`);
    }
  }
  const warnings = Array.from(warningSet);

  const changes = Array.isArray(result.changed)
    ? result.changed
    : (Array.isArray(result.changes) ? result.changes : []);

  let verification = null;
  if (result.verification && typeof result.verification === 'object' && !Array.isArray(result.verification)) {
    verification = { ...result.verification };
  } else if (ctx.mode === 'Apply' || ctx.mode === 'Undo') {
    verification = {
      verified: Boolean(ctx.verified),
      status: result.status,
      summary: result.summary,
    };
  }

  result.resultSchemaVersion = 2;
  result.timestamp = (typeof result.timestamp === 'string' && result.timestamp)
    ? result.timestamp
    : new Date().toISOString();
  result.findings = findings;
  result.warnings = warnings;
  result.changes = changes;
  result.verification = verification;
  result.outputRef = ctx.outputRef !== undefined ? ctx.outputRef : (result.outputRef || null);
  result.rollbackRef = ctx.rollbackRef !== undefined ? ctx.rollbackRef : (result.rollbackRef || null);

  return result;
}

module.exports = {
  VALID_OPERATION_STATUSES,
  normalizeActionMetadata,
  normalizeOperationResult,
};
