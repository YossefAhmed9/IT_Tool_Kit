'use strict';

const crypto = require('crypto');
const { redactSensitiveText } = require('../security-utils');
const { redactArgsForDisplay } = require('./actions');

const RESULT_STATES = ['Sent', 'Succeeded', 'Failed', 'Offline', 'Timed out'];
const MAX_FLEET_CONCURRENCY = 10;
const MAX_STORED_BATCHES = 50;
const DEFAULT_ITEM_TIMEOUT_MS = 60000;
const SENSITIVE_FLAGS_RE = /^--(?:pass|loginpass|loginkey|token|loginkeyfile)(?:=|$)/i;

function nowIso() {
  return new Date().toISOString();
}

function safeDetail(value, maxLen = 1000) {
  if (value === null || value === undefined) return '';
  const cleaned = redactSensitiveText(String(value).replace(/\0/g, '').trim());
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned;
}

function containsSensitiveFlag(args) {
  if (!Array.isArray(args)) return false;
  return args.some((a) => SENSITIVE_FLAGS_RE.test(String(a)));
}

function isTimeoutError(res, err) {
  if (res && res.timedOut === true) return true;
  if (res && res.code === 'ETIMEDOUT') return true;
  if (err && (err.code === 'ETIMEDOUT' || err.name === 'TimeoutError')) return true;
  const msg = String((res && (res.error || res.stderr)) || (err && err.message) || '').toLowerCase();
  return msg.includes('timed out') || msg.includes('etimedout') || msg.includes('timeout');
}

function isOfflineMessage(res) {
  const msg = String((res && (res.error || res.stderr || res.stdout)) || '').toLowerCase();
  return msg.includes('device not connected')
    || msg.includes('device is offline')
    || msg.includes('unable to connect to device')
    || msg.includes('agent not connected');
}

function buildSummary(results) {
  const summary = {
    total: results.length,
    pending: 0,
    running: 0,
    Sent: 0,
    Succeeded: 0,
    Failed: 0,
    Offline: 0,
    'Timed out': 0,
  };
  for (const item of results) {
    if (item.state === 'Pending') summary.pending += 1;
    else if (item.state === 'Running') summary.running += 1;
    else if (Object.prototype.hasOwnProperty.call(summary, item.state)) summary[item.state] += 1;
  }
  return summary;
}

function cloneSnapshot(batch) {
  return {
    batchId: batch.batchId,
    actionId: batch.actionId,
    actionLabel: batch.actionLabel,
    command: batch.command,
    level: batch.level,
    dryRun: Boolean(batch.dryRun),
    autoRetryForbidden: Boolean(batch.autoRetryForbidden),
    retryOfBatchId: batch.retryOfBatchId || null,
    status: batch.status,
    cancelled: Boolean(batch.cancelled),
    maxConcurrency: batch.maxConcurrency,
    peakConcurrency: batch.peakConcurrency || 0,
    startedAt: batch.startedAt,
    finishedAt: batch.finishedAt,
    summary: buildSummary(batch.results),
    results: batch.results.map((r) => ({
      index: r.index,
      targetId: r.targetId,
      targetName: r.targetName,
      command: r.command,
      args: Array.isArray(r.args) ? [...r.args] : [],
      expectState: r.expectState,
      state: r.state,
      detail: r.detail,
      output: r.output,
      json: r.json !== undefined ? r.json : null,
      exitCode: r.exitCode !== undefined ? r.exitCode : null,
      cancelled: Boolean(r.cancelled),
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      durationMs: r.durationMs,
    })),
  };
}

class FleetQueue {
  constructor({
    runner = null,
    auth = null,
    audit = null,
    inventory = null,
    onProgress = null,
    maxConcurrency = MAX_FLEET_CONCURRENCY,
    defaultTimeoutMs = DEFAULT_ITEM_TIMEOUT_MS,
  } = {}) {
    this.runner = runner;
    this.auth = auth;
    this.audit = audit;
    this.inventory = inventory;
    this.onProgress = typeof onProgress === 'function' ? onProgress : null;

    const requested = Number(maxConcurrency);
    this.maxConcurrency = Math.max(
      1,
      Math.min(MAX_FLEET_CONCURRENCY, Number.isFinite(requested) ? Math.floor(requested) : MAX_FLEET_CONCURRENCY)
    );

    const requestedTimeout = Number(defaultTimeoutMs);
    this.defaultTimeoutMs = (Number.isFinite(requestedTimeout) && requestedTimeout > 0)
      ? Math.floor(requestedTimeout)
      : DEFAULT_ITEM_TIMEOUT_MS;

    this._batches = new Map();
    this._rawInvocations = new Map();
    this._controllers = new Map();
    this._actionMeta = new Map();
  }

  _emitProgress(batch) {
    if (!this.onProgress) return;
    try {
      this.onProgress(cloneSnapshot(batch));
    } catch (_) {
      // Never let listener errors crash queue workers.
    }
  }

  _pruneBatches() {
    if (this._batches.size <= MAX_STORED_BATCHES) return;
    for (const [id, batch] of this._batches.entries()) {
      if (this._batches.size <= MAX_STORED_BATCHES) break;
      if (batch.status === 'running') continue;
      this._batches.delete(id);
      this._rawInvocations.delete(id);
      this._controllers.delete(id);
      this._actionMeta.delete(id);
    }
  }

  recordPreviewBatch({ action = {}, invocations = [], account = '' } = {}) {
    const batchId = `fleet_dry_${crypto.randomBytes(6).toString('hex')}`;
    const ts = nowIso();
    const results = invocations.map((inv, index) => ({
      index,
      targetId: inv.targetId || '',
      targetName: inv.targetName || inv.targetId || '(server)',
      command: inv.command || action.command || '',
      args: Array.isArray(inv.redactedArgs) ? [...inv.redactedArgs] : redactArgsForDisplay(inv.args || []),
      expectState: inv.expectState || (action.noProofCompletion ? 'Sent' : 'Succeeded'),
      state: inv.expectState || (action.noProofCompletion ? 'Sent' : 'Succeeded'),
      detail: 'Dry-run preview (not executed)',
      output: '',
      json: null,
      exitCode: null,
      cancelled: false,
      startedAt: ts,
      finishedAt: ts,
      durationMs: 0,
    }));

    const batch = {
      batchId,
      actionId: action.id || '',
      actionLabel: action.label || action.id || '',
      command: action.command || '',
      level: action.level || 'A',
      dryRun: true,
      autoRetryForbidden: Boolean(action.autoRetryForbidden),
      retryOfBatchId: null,
      account: account || '',
      status: 'preview',
      cancelled: false,
      maxConcurrency: this.maxConcurrency,
      peakConcurrency: 0,
      startedAt: ts,
      finishedAt: ts,
      results,
    };

    this._batches.set(batchId, batch);
    this._pruneBatches();
    this._emitProgress(batch);
    return cloneSnapshot(batch);
  }

  _classifySuccess(inv, res) {
    const state = inv.expectState === 'Sent' ? 'Sent' : 'Succeeded';
    const stdoutText = safeDetail(res && res.stdout, 4000);
    const detail = state === 'Sent'
      ? (stdoutText || 'Command sent to MeshCentral (no completion proof returned).')
      : (stdoutText || 'Completed successfully.');
    const parsedJson = (res && res.data !== undefined && res.data !== null)
      ? res.data
      : ((res && res.json !== undefined) ? res.json : null);
    return {
      state,
      detail: safeDetail(detail, 1000),
      output: stdoutText,
      json: parsedJson,
      exitCode: (res && typeof res.exitCode === 'number') ? res.exitCode : 0,
    };
  }

  _isTargetOffline(inv, isOfflineFn) {
    if (inv.allowOffline === true || !inv.targetId) return false;
    try {
      if (typeof isOfflineFn === 'function') {
        return Boolean(isOfflineFn(inv.targetId));
      }
      if (this.inventory && typeof this.inventory.isDeviceOffline === 'function') {
        return Boolean(this.inventory.isDeviceOffline(inv.targetId));
      }
    } catch (_) {
      return false;
    }
    return false;
  }

  _appendAudit(batch, snapshot) {
    if (!this.audit || typeof this.audit.append !== 'function') return;
    try {
      const s = snapshot.summary || {};
      const statusLabel = batch.cancelled ? 'Cancelled' : 'Completed';
      this.audit.append({
        account: batch.account || '',
        actionId: batch.actionId,
        command: batch.command,
        level: batch.level,
        dryRun: Boolean(batch.dryRun),
        targets: snapshot.results.map((r) => ({
          id: r.targetId,
          name: r.targetName,
          state: r.state,
        })),
        resultCounts: {
          Sent: s.Sent || 0,
          Succeeded: s.Succeeded || 0,
          Failed: s.Failed || 0,
          Offline: s.Offline || 0,
          'Timed out': s['Timed out'] || 0,
        },
        summary: `${statusLabel} batch ${batch.batchId}${batch.retryOfBatchId ? ` (retry of ${batch.retryOfBatchId})` : ''}: ${s.total || 0} target(s)`,
      });
    } catch (_) {
      // Audit failures must not crash already-executed results.
    }
  }

  startBatch({
    action = {},
    invocations = [],
    account = '',
    isOfflineFn = null,
    timeoutMs = null,
    retryOfBatchId = null,
  } = {}) {
    if (!this.runner || typeof this.runner.run !== 'function') {
      throw new Error('MeshCtrlRunner is not configured');
    }

    const batchId = `fleet_${crypto.randomBytes(6).toString('hex')}`;
    const startedAt = nowIso();
    const itemTimeout = (Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0)
      ? Math.floor(Number(timeoutMs))
      : this.defaultTimeoutMs;

    const results = invocations.map((inv, index) => ({
      index,
      targetId: inv.targetId || '',
      targetName: inv.targetName || inv.targetId || '(server)',
      command: inv.command || action.command || '',
      args: Array.isArray(inv.redactedArgs) ? [...inv.redactedArgs] : redactArgsForDisplay(inv.args || []),
      expectState: inv.expectState === 'Sent' ? 'Sent' : 'Succeeded',
      state: 'Pending',
      detail: '',
      output: '',
      json: null,
      exitCode: null,
      cancelled: false,
      startedAt: null,
      finishedAt: null,
      durationMs: 0,
    }));

    const batch = {
      batchId,
      actionId: action.id || '',
      actionLabel: action.label || action.id || '',
      command: action.command || '',
      level: action.level || 'A',
      dryRun: false,
      autoRetryForbidden: Boolean(action.autoRetryForbidden),
      retryOfBatchId: retryOfBatchId || null,
      account: account || '',
      status: results.length === 0 ? 'completed' : 'running',
      cancelled: false,
      maxConcurrency: this.maxConcurrency,
      peakConcurrency: 0,
      startedAt,
      finishedAt: results.length === 0 ? startedAt : null,
      results,
    };

    const rawCopy = invocations.map((inv) => {
      const sensitive = containsSensitiveFlag(inv.args);
      return {
        targetId: inv.targetId || '',
        targetName: inv.targetName || inv.targetId || '(server)',
        command: inv.command || action.command || '',
        args: sensitive ? null : (Array.isArray(inv.args) ? [...inv.args] : []),
        redactedArgs: Array.isArray(inv.redactedArgs) ? [...inv.redactedArgs] : redactArgsForDisplay(inv.args || []),
        parseJson: Boolean(inv.parseJson),
        expectState: inv.expectState === 'Sent' ? 'Sent' : 'Succeeded',
        allowOffline: Boolean(inv.allowOffline),
        hasSensitiveArgs: sensitive,
      };
    });

    const controllers = new Set();
    this._batches.set(batchId, batch);
    this._rawInvocations.set(batchId, rawCopy);
    this._controllers.set(batchId, controllers);
    this._actionMeta.set(batchId, { ...action });
    this._pruneBatches();
    this._emitProgress(batch);

    const credentials = (this.auth && typeof this.auth.getActiveCredentials === 'function')
      ? this.auth.getActiveCredentials()
      : null;
    const sessionStatus = (this.auth && typeof this.auth.getSessionStatus === 'function')
      ? this.auth.getSessionStatus()
      : null;
    const authConfig = (this.auth && typeof this.auth.getConfig === 'function')
      ? this.auth.getConfig()
      : null;
    const serverUrl = (sessionStatus && sessionStatus.serverUrl) || (authConfig && authConfig.serverUrl) || '';
    const pinnedFingerprint = (sessionStatus && sessionStatus.pinnedFingerprint) || (authConfig && authConfig.pinnedFingerprint) || '';

    let nextIndex = 0;
    let activeCount = 0;

    const runSingle = async (idx) => {
      const inv = invocations[idx];
      const result = batch.results[idx];

      if (batch.cancelled) {
        result.state = 'Failed';
        result.cancelled = true;
        result.detail = 'Cancelled before execution';
        result.finishedAt = nowIso();
        this._emitProgress(batch);
        return;
      }

      if (this._isTargetOffline(inv, isOfflineFn)) {
        const ts = nowIso();
        result.state = 'Offline';
        result.detail = 'Device is offline according to latest inventory.';
        result.startedAt = ts;
        result.finishedAt = ts;
        result.durationMs = 0;
        this._emitProgress(batch);
        return;
      }

      const startMs = Date.now();
      result.state = 'Running';
      result.startedAt = new Date(startMs).toISOString();
      activeCount += 1;
      if (activeCount > batch.peakConcurrency) {
        batch.peakConcurrency = activeCount;
      }
      this._emitProgress(batch);

      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      if (controller) controllers.add(controller);

      try {
        const res = await this.runner.run(
          inv.command || action.command,
          Array.isArray(inv.args) ? [...inv.args] : [],
          {
            serverUrl,
            pinnedFingerprint,
            credentials,
            parseJson: Boolean(inv.parseJson),
            timeoutMs: itemTimeout,
            signal: controller ? controller.signal : undefined,
          }
        );

        const endMs = Date.now();
        result.finishedAt = new Date(endMs).toISOString();
        result.durationMs = Math.max(0, endMs - startMs);

        if (batch.cancelled || (res && res.cancelled === true)) {
          result.state = 'Failed';
          result.cancelled = true;
          result.detail = safeDetail((res && (res.error || res.stderr)) || 'Cancelled', 1000);
          result.exitCode = (res && typeof res.exitCode === 'number') ? res.exitCode : null;
        } else if (isTimeoutError(res, null)) {
          result.state = 'Timed out';
          result.detail = safeDetail((res && (res.error || res.stderr)) || `Timed out after ${itemTimeout} ms`, 1000);
          result.exitCode = (res && typeof res.exitCode === 'number') ? res.exitCode : null;
        } else if (!res || res.ok === false || (typeof res.exitCode === 'number' && res.exitCode !== 0)) {
          result.state = isOfflineMessage(res) ? 'Offline' : 'Failed';
          result.detail = safeDetail((res && (res.error || res.stderr || res.stdout)) || 'Command failed', 1000);
          result.output = safeDetail(res && res.stdout, 4000);
          result.exitCode = (res && typeof res.exitCode === 'number') ? res.exitCode : null;
        } else {
          const classified = this._classifySuccess(inv, res);
          result.state = classified.state;
          result.detail = classified.detail;
          result.output = classified.output;
          result.json = classified.json;
          result.exitCode = classified.exitCode;
        }
      } catch (err) {
        const endMs = Date.now();
        result.finishedAt = new Date(endMs).toISOString();
        result.durationMs = Math.max(0, endMs - startMs);
        if (batch.cancelled || (err && err.name === 'AbortError')) {
          result.state = 'Failed';
          result.cancelled = true;
          result.detail = 'Cancelled';
        } else if (isTimeoutError(null, err)) {
          result.state = 'Timed out';
          result.detail = safeDetail(err.message || `Timed out after ${itemTimeout} ms`, 1000);
        } else {
          result.state = 'Failed';
          result.detail = safeDetail(err && err.message ? err.message : 'Execution error', 1000);
        }
      } finally {
        if (controller) controllers.delete(controller);
        activeCount -= 1;
        this._emitProgress(batch);
      }
    };

    const workerCount = Math.min(this.maxConcurrency, invocations.length);
    const workerLoop = async () => {
      while (nextIndex < invocations.length) {
        const idx = nextIndex;
        nextIndex += 1;
        // Single attempt only: auto-retry is strictly forbidden.
        await runSingle(idx);
      }
    };

    const promise = (async () => {
      if (workerCount > 0) {
        const workers = [];
        for (let i = 0; i < workerCount; i += 1) {
          workers.push(workerLoop());
        }
        await Promise.all(workers);
      }
      batch.finishedAt = nowIso();
      batch.status = batch.cancelled ? 'cancelled' : 'completed';
      this._controllers.delete(batchId);
      const snapshot = cloneSnapshot(batch);
      this._emitProgress(batch);
      this._appendAudit(batch, snapshot);
      return snapshot;
    })();

    return {
      batchId,
      promise,
    };
  }

  async runBatch(opts = {}) {
    const started = this.startBatch(opts);
    return started.promise;
  }

  cancelBatch(batchId) {
    const batch = this._batches.get(batchId);
    if (!batch) return null;

    batch.cancelled = true;
    const controllers = this._controllers.get(batchId);
    if (controllers) {
      for (const controller of controllers) {
        try {
          controller.abort();
        } catch (_) {
          // Ignore already-aborted controller errors.
        }
      }
    }

    const ts = nowIso();
    for (const result of batch.results) {
      if (result.state === 'Pending') {
        result.state = 'Failed';
        result.cancelled = true;
        result.detail = 'Cancelled before execution';
        result.finishedAt = ts;
      }
    }

    if (batch.status === 'running') {
      batch.status = 'cancelled';
    }
    this._emitProgress(batch);
    return cloneSnapshot(batch);
  }

  async retryFailed(batchId, { account = '', isOfflineFn = null, timeoutMs = null } = {}) {
    const batch = this._batches.get(batchId);
    if (!batch) {
      throw new Error(`Batch not found: ${batchId}`);
    }
    if (batch.dryRun) {
      throw new Error('Cannot retry a dry-run preview batch');
    }
    if (batch.status === 'running') {
      throw new Error('Wait for the batch to finish or cancel it before retrying failed items');
    }

    const rawList = this._rawInvocations.get(batchId);
    if (!Array.isArray(rawList)) {
      throw new Error('Invocation details are no longer available in memory (session was locked or cleared)');
    }

    const actionMeta = this._actionMeta.get(batchId) || {
      id: batch.actionId,
      label: batch.actionLabel,
      command: batch.command,
      level: batch.level,
      autoRetryForbidden: batch.autoRetryForbidden,
    };

    const retryInvocations = [];
    for (const result of batch.results) {
      if (result.state !== 'Failed' && result.state !== 'Timed out') continue;
      const raw = rawList[result.index];
      if (!raw) continue;
      if (raw.hasSensitiveArgs || !Array.isArray(raw.args)) {
        throw new Error('Password-bearing actions cannot be retried from memory; submit the form again.');
      }
      retryInvocations.push({
        targetId: raw.targetId,
        targetName: raw.targetName,
        command: raw.command,
        args: [...raw.args],
        redactedArgs: [...raw.redactedArgs],
        parseJson: raw.parseJson,
        expectState: raw.expectState,
        allowOffline: raw.allowOffline,
      });
    }

    if (retryInvocations.length === 0) {
      throw new Error('No failed or timed-out items to retry');
    }

    return this.runBatch({
      action: actionMeta,
      invocations: retryInvocations,
      account: account || batch.account || '',
      isOfflineFn,
      timeoutMs,
      retryOfBatchId: batchId,
    });
  }

  getBatch(batchId) {
    const batch = this._batches.get(batchId);
    return batch ? cloneSnapshot(batch) : null;
  }

  listBatches() {
    return Array.from(this._batches.values())
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
      .map(cloneSnapshot);
  }

  shutdown() {
    for (const [batchId, batch] of this._batches.entries()) {
      if (batch.status === 'running') {
        this.cancelBatch(batchId);
      }
    }
    this._controllers.clear();
    this._rawInvocations.clear();
  }
}

module.exports = {
  FleetQueue,
  RESULT_STATES,
  MAX_FLEET_CONCURRENCY,
};
