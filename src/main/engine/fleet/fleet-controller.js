'use strict';

const path = require('path');
const { redactSensitiveText } = require('../security-utils');
const { FleetInventory } = require('./inventory');
const {
  FLEET_ACTION_TABS,
  listActionsForSession,
  validateAndBuildAction,
  redactArgsForDisplay,
} = require('./actions');
const { FleetQueue } = require('./queue');

const DEFAULT_TOOLKIT_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const SAFE_EVENT_FILTER_RE = /^[A-Za-z0-9_,.-]{0,200}$/;
const SAFE_NODE_ID_RE = /^[A-Za-z0-9_@$./:-]{1,256}$/;
const ALLOWED_WEBUI_SECTIONS = new Set([
  '',
  'general',
  'desktop',
  'terminal',
  'files',
  'details',
  'notes',
  'events',
  'console',
  'amt',
  'power',
  'software',
  'registry',
  'plugins',
  'server',
]);

function fallbackToHttpsOrigin(rawUrl) {
  const parsed = new URL(rawUrl);
  const proto = parsed.protocol === 'ws:' ? 'http:' : 'https:';
  return `${proto}//${parsed.host}`;
}

class FleetController {
  constructor({
    writableRoot = '',
    userDataDir = '',
    toolkitRoot = '',
    runner = null,
    auth = null,
    audit = null,
    inventory = null,
    queue = null,
    engine = null,
    onProgress = null,
    onLiveEvent = null,
    onStatusChanged = null,
    maxConcurrency = 10,
  } = {}) {
    this.writableRoot = writableRoot || userDataDir || '';
    this.userDataDir = this.writableRoot;
    this.toolkitRoot = (typeof toolkitRoot === 'string' && toolkitRoot.trim())
      ? toolkitRoot.trim()
      : DEFAULT_TOOLKIT_ROOT;
    this.engine = engine || null;
    this.onLiveEvent = typeof onLiveEvent === 'function' ? onLiveEvent : null;
    this._onStatusChanged = typeof onStatusChanged === 'function' ? onStatusChanged : null;
    this._liveEventsProc = null;

    if (runner) {
      this.runner = runner;
    } else {
      const { MeshCtrlRunner } = require('./meshctrl');
      this.runner = new MeshCtrlRunner();
    }

    if (audit) {
      this.audit = audit;
    } else {
      const { FleetAuditLog } = require('./audit');
      this.audit = new FleetAuditLog({ writableRoot: this.writableRoot });
    }

    if (auth) {
      this.auth = auth;
    } else {
      const { FleetAuth } = require('./auth');
      this.auth = new FleetAuth({
        writableRoot: this.writableRoot,
        runner: this.runner,
        onStatusChanged: (status) => {
          if (status && status.locked) {
            this.stopLiveEvents();
            if (this.queue && typeof this.queue.shutdown === 'function') {
              this.queue.shutdown();
            }
            if (this.inventory && typeof this.inventory.clearCache === 'function') {
              this.inventory.clearCache();
            }
          }
          if (this._onStatusChanged) {
            try {
              this._onStatusChanged({ ...status, dryRun: this._dryRun });
            } catch (_) {
              // Ignore listener exceptions.
            }
          }
        },
      });
    }

    this.inventory = inventory || new FleetInventory({
      runner: this.runner,
      auth: this.auth,
      engine: this.engine,
    });

    this.queue = queue || new FleetQueue({
      runner: this.runner,
      auth: this.auth,
      audit: this.audit,
      inventory: this.inventory,
      onProgress,
      maxConcurrency,
    });

    const cfg = this._safeGetConfig();
    this._dryRun = (cfg && typeof cfg.dryRunDefault === 'boolean') ? cfg.dryRunDefault : true;
  }

  _safeGetConfig() {
    try {
      if (this.auth && typeof this.auth.getConfig === 'function') {
        return this.auth.getConfig() || {};
      }
    } catch (_) {
      // Fall back to safe defaults.
    }
    return {};
  }

  _safeSessionStatus() {
    try {
      if (this.auth && typeof this.auth.getSessionStatus === 'function') {
        const s = this.auth.getSessionStatus();
        if (s && typeof s === 'object') return s;
      }
    } catch (_) {
      // Fall back to locked/unauthenticated state.
    }
    return {
      signedIn: false,
      locked: true,
      isAdmin: false,
      username: '',
    };
  }

  _isSignedIn(session) {
    return Boolean(session && (session.signedIn === true || session.authenticated === true));
  }

  _sessionAccount(session) {
    if (!session || typeof session !== 'object') return '';
    return session.username || session.account || session.user || '';
  }

  _safeAudit(entry) {
    if (!this.audit || typeof this.audit.append !== 'function') return;
    try {
      this.audit.append(entry);
    } catch (_) {
      // Audit logging errors should not break control flow.
    }
  }

  _buildTargetNamesMap(extraNames = {}) {
    const map = {};
    const tree = this.inventory && typeof this.inventory.getCachedTree === 'function'
      ? this.inventory.getCachedTree()
      : null;

    if (tree && Array.isArray(tree.labs)) {
      for (const lab of tree.labs) {
        if (!lab) continue;
        if (lab.id) map[lab.id] = lab.name || lab.id;
        if (Array.isArray(lab.devices)) {
          for (const dev of lab.devices) {
            if (dev && dev.id) map[dev.id] = dev.name || dev.id;
          }
        }
      }
    }

    if (extraNames && typeof extraNames === 'object') {
      for (const key of Object.keys(extraNames)) {
        const val = extraNames[key];
        if (typeof val === 'string' && val.trim()) {
          map[key] = val.trim();
        }
      }
    }
    return map;
  }

  getStatus() {
    const session = this._safeSessionStatus();
    const cached = this.inventory && typeof this.inventory.getCachedTree === 'function'
      ? this.inventory.getCachedTree()
      : null;
    const cfg = this._safeGetConfig();

    return {
      ...session,
      signedIn: this._isSignedIn(session),
      dryRun: this._dryRun,
      serverUrl: cfg.serverUrl || session.serverUrl || '',
      pinnedFingerprint: cfg.pinnedFingerprint || cfg.certFingerprint || session.pinnedFingerprint || '',
      liveEventsActive: Boolean(this._liveEventsProc),
      lastFetchedAt: cached ? cached.fetchedAt : null,
      auditFilePath: (this.audit && typeof this.audit.getFilePath === 'function')
        ? this.audit.getFilePath()
        : null,
    };
  }

  async inspectCert(serverUrl) {
    if (this.auth && typeof this.auth.inspectCert === 'function') {
      return this.auth.inspectCert(serverUrl);
    }
    const { inspectServerCertificate } = require('./auth');
    return inspectServerCertificate(serverUrl);
  }

  async pinCert(serverUrlOrParams, expectedFingerprint) {
    if (!this.auth || typeof this.auth.pinCert !== 'function') {
      throw new Error('FleetAuth.pinCert is not available');
    }
    let urlArg = serverUrlOrParams;
    let fpArg = expectedFingerprint;
    if (serverUrlOrParams && typeof serverUrlOrParams === 'object') {
      urlArg = serverUrlOrParams.serverUrl;
      fpArg = serverUrlOrParams.expectedFingerprint || serverUrlOrParams.fingerprint || serverUrlOrParams.pinnedFingerprint;
    }
    const result = await this.auth.pinCert(urlArg, fpArg);
    this._safeAudit({
      account: this._sessionAccount(this._safeSessionStatus()),
      actionId: 'pin_cert',
      command: 'PinCert',
      level: 'D',
      dryRun: false,
      resultCounts: { Succeeded: 1 },
      summary: 'Pinned JARVIS TLS certificate fingerprint',
    });
    return result;
  }

  async signIn(params = {}) {
    if (!this.auth || typeof this.auth.signIn !== 'function') {
      throw new Error('FleetAuth.signIn is not available');
    }
    const result = await this.auth.signIn(params);
    const session = this._safeSessionStatus();
    const ok = !(result && result.ok === false) && this._isSignedIn(session);
    this._safeAudit({
      account: this._sessionAccount(session) || (typeof params.username === 'string' ? params.username : (typeof params.user === 'string' ? params.user : '')),
      actionId: 'sign_in',
      command: 'SignIn',
      level: 'A',
      dryRun: false,
      resultCounts: ok ? { Succeeded: 1 } : { Failed: 1 },
      summary: ok ? 'Signed in to JARVIS' : 'Sign-in failed',
    });
    return result;
  }

  async lock(reason = 'manual') {
    const cleanReason = (typeof reason === 'string' && reason.trim()) ? reason.trim().slice(0, 40) : 'manual';
    const account = this._sessionAccount(this._safeSessionStatus());
    this.stopLiveEvents();
    if (this.queue && typeof this.queue.shutdown === 'function') {
      this.queue.shutdown();
    }
    if (this.inventory && typeof this.inventory.clearCache === 'function') {
      this.inventory.clearCache();
    }
    let res = { ok: true };
    if (this.auth && typeof this.auth.lock === 'function') {
      res = await this.auth.lock(cleanReason);
    }
    this._safeAudit({
      account,
      actionId: 'lock',
      command: 'Lock',
      level: 'A',
      dryRun: false,
      resultCounts: { Succeeded: 1 },
      summary: 'Fleet session locked',
    });
    return res;
  }

  setDryRun(enabled) {
    this._dryRun = Boolean(enabled);
    if (this.auth && typeof this.auth.setDryRun === 'function') {
      this.auth.setDryRun(this._dryRun);
    }
    if (this.auth && typeof this.auth.saveNonSecretConfig === 'function') {
      try {
        this.auth.saveNonSecretConfig({ dryRunDefault: this._dryRun });
      } catch (_) {
        // Non-fatal if config file cannot be persisted.
      }
    }
    this._safeAudit({
      account: this._sessionAccount(this._safeSessionStatus()),
      actionId: 'set_dry_run',
      command: 'DryRun',
      level: 'A',
      dryRun: this._dryRun,
      resultCounts: {},
      summary: this._dryRun ? 'Dry-Run mode enabled' : 'Dry-Run mode disabled',
    });
    return { dryRun: this._dryRun };
  }

  async getInventory(opts = {}) {
    return this.inventory.fetch(opts || {});
  }

  listActions() {
    const session = this._safeSessionStatus();
    const isAdmin = session.isAdmin === true;
    return {
      tabs: [...FLEET_ACTION_TABS],
      actions: listActionsForSession({ isAdmin }),
    };
  }

  previewAction(req = {}) {
    const session = this._safeSessionStatus();
    const targetNames = this._buildTargetNamesMap(req.targetNames);
    const built = validateAndBuildAction(
      req.actionId,
      Array.isArray(req.targetIds) ? req.targetIds : [],
      req.formValues && typeof req.formValues === 'object' ? req.formValues : {},
      {
        isAdmin: session.isAdmin === true,
        targetNames,
        toolkitRoot: this.toolkitRoot,
        mode: 'preview',
      }
    );

    return {
      dryRun: this._dryRun,
      action: built.action,
      expectedConfirm: built.expectedConfirm,
      targetCount: built.invocations.length,
      invocations: built.invocations.map((inv) => ({
        targetId: inv.targetId,
        targetName: inv.targetName,
        command: inv.command,
        args: Array.isArray(inv.redactedArgs) ? [...inv.redactedArgs] : redactArgsForDisplay(inv.args),
        expectState: inv.expectState,
        offline: (!inv.allowOffline && inv.targetId && this.inventory && typeof this.inventory.isDeviceOffline === 'function')
          ? this.inventory.isDeviceOffline(inv.targetId)
          : false,
      })),
    };
  }

  async executeAction(req = {}) {
    const session = this._safeSessionStatus();
    const targetNames = this._buildTargetNamesMap(req.targetNames);
    const account = this._sessionAccount(session);

    const built = validateAndBuildAction(
      req.actionId,
      Array.isArray(req.targetIds) ? req.targetIds : [],
      req.formValues && typeof req.formValues === 'object' ? req.formValues : {},
      {
        isAdmin: session.isAdmin === true,
        confirmText: typeof req.confirmText === 'string' ? req.confirmText : '',
        targetNames,
        toolkitRoot: this.toolkitRoot,
        mode: this._dryRun ? 'preview' : 'execute',
      }
    );

    if (this._dryRun) {
      const previewBatch = this.queue.recordPreviewBatch({
        action: built.action,
        invocations: built.invocations,
        account,
      });
      this._safeAudit({
        account,
        actionId: built.action.id,
        command: built.action.command,
        level: built.action.level,
        dryRun: true,
        targets: previewBatch.results.map((r) => ({
          id: r.targetId,
          name: r.targetName,
          args: r.args,
        })),
        resultCounts: {
          Sent: previewBatch.summary.Sent || 0,
          Succeeded: previewBatch.summary.Succeeded || 0,
          Failed: 0,
          Offline: 0,
          'Timed out': 0,
        },
        summary: `Dry-run preview ${previewBatch.batchId}: ${previewBatch.summary.total} target(s) (not executed)`,
      });
      return previewBatch;
    }

    if (!this._isSignedIn(session)) {
      throw new Error('Fleet session is locked. Sign in to JARVIS first.');
    }
    if (this.auth && typeof this.auth.touchActivity === 'function') {
      this.auth.touchActivity();
    }

    return this.queue.runBatch({
      action: built.action,
      invocations: built.invocations,
      account,
      timeoutMs: req.timeoutMs || null,
    });
  }

  cancelBatch(batchId) {
    return this.queue.cancelBatch(batchId);
  }

  async retryFailed(batchId) {
    if (this._dryRun) {
      throw new Error('Disable Dry-Run before retrying live actions.');
    }
    const session = this._safeSessionStatus();
    if (!this._isSignedIn(session)) {
      throw new Error('Fleet session is locked. Sign in to JARVIS first.');
    }
    if (this.auth && typeof this.auth.touchActivity === 'function') {
      this.auth.touchActivity();
    }
    return this.queue.retryFailed(batchId, {
      account: this._sessionAccount(session),
    });
  }

  getBatch(batchId) {
    return this.queue.getBatch(batchId);
  }

  listBatches() {
    return this.queue.listBatches();
  }

  listAudit(limitOrOpts = 200) {
    if (!this.audit || typeof this.audit.readEntries !== 'function') {
      return [];
    }
    const limit = (limitOrOpts && typeof limitOrOpts === 'object')
      ? limitOrOpts.limit
      : limitOrOpts;
    return this.audit.readEntries(limit);
  }

  startLiveEvents(filter = '') {
    const session = this._safeSessionStatus();
    if (!this._isSignedIn(session)) {
      throw new Error('Fleet session is locked. Sign in to JARVIS first.');
    }

    const cleanFilter = typeof filter === 'string' ? filter.trim() : '';
    if (!SAFE_EVENT_FILTER_RE.test(cleanFilter)) {
      throw new Error('Event filter contains disallowed characters');
    }

    this.stopLiveEvents();

    if (!this.runner || typeof this.runner.spawnStream !== 'function') {
      throw new Error('Live event streaming is not supported by the current runner');
    }

    const credentials = (this.auth && typeof this.auth.getActiveCredentials === 'function')
      ? this.auth.getActiveCredentials()
      : null;
    const cfg = this._safeGetConfig();
    const serverUrl = session.serverUrl || cfg.serverUrl || '';
    const pinnedFingerprint = session.pinnedFingerprint || cfg.pinnedFingerprint || cfg.certFingerprint || '';
    const args = cleanFilter ? ['--filter', cleanFilter] : [];

    const handle = this.runner.spawnStream('ShowEvents', args, {
      serverUrl,
      pinnedFingerprint,
      credentials,
      onLine: (line) => {
        if (!this.onLiveEvent) return;
        try {
          this.onLiveEvent({
            ts: new Date().toISOString(),
            line: redactSensitiveText(String(line || '')),
          });
        } catch (_) {
          // Ignore listener exceptions.
        }
      },
      onError: (err) => {
        if (!this.onLiveEvent) return;
        try {
          this.onLiveEvent({
            ts: new Date().toISOString(),
            error: redactSensitiveText(err && err.message ? err.message : String(err || '')),
          });
        } catch (_) {
          // Ignore listener exceptions.
        }
      },
      onExit: () => {
        this._liveEventsProc = null;
      },
    });

    this._liveEventsProc = handle || { cancel: () => {} };
    if (this.auth && typeof this.auth.touchActivity === 'function') {
      this.auth.touchActivity();
    }
    return { active: true, filter: cleanFilter };
  }

  stopLiveEvents() {
    if (this._liveEventsProc) {
      try {
        if (typeof this._liveEventsProc.cancel === 'function') {
          this._liveEventsProc.cancel();
        } else if (typeof this._liveEventsProc.kill === 'function') {
          this._liveEventsProc.kill();
        } else if (typeof this._liveEventsProc.stop === 'function') {
          this._liveEventsProc.stop();
        }
      } catch (_) {
        // Ignore errors when stopping already-exited stream process.
      }
      this._liveEventsProc = null;
    }
    return { active: false };
  }

  getWebUiUrl({ nodeId = '', section = '' } = {}) {
    const cfg = this._safeGetConfig();
    const rawServerUrl = typeof cfg.serverUrl === 'string' ? cfg.serverUrl.trim() : '';
    if (!rawServerUrl) {
      throw new Error('JARVIS server URL is not configured.');
    }

    let origin;
    try {
      const { toHttpsOrigin } = require('./meshctrl');
      origin = typeof toHttpsOrigin === 'function'
        ? toHttpsOrigin(rawServerUrl)
        : fallbackToHttpsOrigin(rawServerUrl);
    } catch (_) {
      throw new Error('Configured JARVIS server URL is invalid.');
    }
    if (!origin.startsWith('https://')) {
      throw new Error('JARVIS Web UI URL must use https://');
    }

    const url = new URL(origin);

    const cleanNodeId = typeof nodeId === 'string' ? nodeId.trim() : '';
    if (cleanNodeId) {
      if (!SAFE_NODE_ID_RE.test(cleanNodeId)) {
        throw new Error('Invalid MeshCentral device node ID');
      }
      url.searchParams.set('gotonode', cleanNodeId);
    }

    const cleanSection = typeof section === 'string' ? section.trim().toLowerCase() : '';
    if (cleanSection) {
      if (!ALLOWED_WEBUI_SECTIONS.has(cleanSection)) {
        throw new Error(`Unsupported Web UI section: ${cleanSection}`);
      }
      url.hash = cleanSection;
    }

    return {
      url: url.toString(),
      origin,
      pinnedFingerprint: cfg.pinnedFingerprint || cfg.certFingerprint || '',
      nodeId: cleanNodeId || null,
      section: cleanSection || null,
    };
  }

  async shutdown() {
    this.stopLiveEvents();
    if (this.queue && typeof this.queue.shutdown === 'function') {
      this.queue.shutdown();
    }
    if (this.inventory && typeof this.inventory.clearCache === 'function') {
      this.inventory.clearCache();
    }
    if (this.auth && typeof this.auth.shutdown === 'function') {
      await this.auth.shutdown();
    }
  }
}

module.exports = {
  FleetController,
};
