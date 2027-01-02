'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { redactSensitiveObject, redactSensitiveText } = require('../services/redaction');

const REMOTE_READONLY_ALLOWLIST = new Set([
  'diag_hardware',
  'diag_storage',
  'diag_memory',
  'diag_drivers',
  'diag_windows',
  'diag_events',
  'diag_startup',
  'diag_security',
  'diag_network',
  'diag_peripherals',
  'diag_lab',
  'diag_domain',
  'net_ipconfig',
  'net_ping',
  'net_dns',
  'net_reach',
  'net_wifi_profiles',
  'net_connections',
]);

const VALID_ROLES = new Set(['viewer', 'operator', 'admin']);

const DEFAULT_FLEET_CONFIG = Object.freeze({
  schemaVersion: 1,
  enabled: false,
  serverUrl: '',
  username: '',
  allowedGroups: [],
  role: 'viewer',
  maxConcurrency: 5,
  defaultJobExpiryMin: 30,
  maintenanceWindow: {
    enabled: false,
    startHour: 0,
    endHour: 24,
  },
});

class FleetEngine {
  constructor(engine, { transport = null } = {}) {
    this.engine = engine;
    this.transport = transport;
    this.usedNonces = new Set();
    this.activeJobs = new Set();
  }

  get configPath() {
    return path.join(this.engine.writableRoot, 'config', 'fleet_config.json');
  }

  get devicesPath() {
    return path.join(this.engine.writableRoot, 'config', 'state', 'fleet_devices.json');
  }

  get jobsPath() {
    return path.join(this.engine.writableRoot, 'config', 'state', 'fleet_jobs.json');
  }

  get secretPath() {
    return path.join(this.engine.writableRoot, 'config', 'state', 'fleet_cred.dpapi');
  }

  getConfig() {
    try {
      if (!fs.existsSync(this.configPath)) {
        return { ...DEFAULT_FLEET_CONFIG, allowedGroups: [], maintenanceWindow: { ...DEFAULT_FLEET_CONFIG.maintenanceWindow } };
      }
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      return {
        schemaVersion: 1,
        enabled: Boolean(raw.enabled),
        serverUrl: String(raw.serverUrl || ''),
        username: String(raw.username || ''),
        allowedGroups: Array.isArray(raw.allowedGroups) ? raw.allowedGroups.map(String) : [],
        role: VALID_ROLES.has(raw.role) ? raw.role : 'viewer',
        maxConcurrency: Math.max(1, Math.min(50, Number(raw.maxConcurrency) || 5)),
        defaultJobExpiryMin: Math.max(1, Math.min(1440, Number(raw.defaultJobExpiryMin) || 30)),
        maintenanceWindow: {
          enabled: Boolean(raw.maintenanceWindow && raw.maintenanceWindow.enabled),
          startHour: Math.max(0, Math.min(23, Number(raw.maintenanceWindow && raw.maintenanceWindow.startHour) || 0)),
          endHour: Math.max(1, Math.min(24, Number(raw.maintenanceWindow && raw.maintenanceWindow.endHour) || 24)),
        },
        secretConfigured: fs.existsSync(this.secretPath),
      };
    } catch (_) {
      return { ...DEFAULT_FLEET_CONFIG, allowedGroups: [], maintenanceWindow: { ...DEFAULT_FLEET_CONFIG.maintenanceWindow }, secretConfigured: false };
    }
  }

  saveConfig(partial = {}) {
    if (!partial || typeof partial !== 'object') throw new Error('Invalid fleet config');
    const cur = this.getConfig();
    if (partial.serverUrl !== undefined) {
      const u = String(partial.serverUrl || '').trim();
      if (u && !/^https:\/\//i.test(u)) {
        throw new Error('Fleet serverUrl must use https://');
      }
      cur.serverUrl = u;
    }
    if (partial.enabled !== undefined) cur.enabled = Boolean(partial.enabled);
    if (partial.username !== undefined) cur.username = String(partial.username || '').trim().slice(0, 128);
    if (Array.isArray(partial.allowedGroups)) cur.allowedGroups = partial.allowedGroups.map(String);
    if (partial.role !== undefined) {
      if (!VALID_ROLES.has(partial.role)) throw new Error(`Invalid fleet role: ${partial.role}`);
      cur.role = partial.role;
    }
    if (partial.maxConcurrency !== undefined) cur.maxConcurrency = Math.max(1, Math.min(50, Number(partial.maxConcurrency) || 5));
    if (partial.defaultJobExpiryMin !== undefined) cur.defaultJobExpiryMin = Math.max(1, Math.min(1440, Number(partial.defaultJobExpiryMin) || 30));
    if (partial.maintenanceWindow && typeof partial.maintenanceWindow === 'object') {
      cur.maintenanceWindow = {
        enabled: Boolean(partial.maintenanceWindow.enabled),
        startHour: Math.max(0, Math.min(23, Number(partial.maintenanceWindow.startHour) || 0)),
        endHour: Math.max(1, Math.min(24, Number(partial.maintenanceWindow.endHour) || 24)),
      };
    }

    // Never persist secret/token/password in fleet_config.json
    const { secretConfigured, secret, token, password, ...safeToPersist } = cur;
    void secretConfigured; void secret; void token; void password;
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, `${JSON.stringify(safeToPersist, null, 2)}\n`, 'utf8');
    return this.getConfig();
  }

  async setSecret(secretValue) {
    const val = String(secretValue || '').trim();
    if (!val) throw new Error('Secret value cannot be empty');
    if (this.engine.runScript) {
      return this.engine.runScript('fleet_cred.ps1', ['-Operation', 'Set', '-StorePath', this.secretPath], 30000, null, { stdin: `${val}\n` });
    }
    return { status: 'unsupported', summary: 'DPAPI credential script unavailable' };
  }

  _requireEnabled() {
    const cfg = this.getConfig();
    if (!cfg.enabled) throw new Error('Fleet mode is disabled. Enable it explicitly to use MeshCentral integration.');
    if (!cfg.serverUrl) throw new Error('Fleet serverUrl is not configured.');
    return cfg;
  }

  _readDevices() {
    try {
      if (!fs.existsSync(this.devicesPath)) return [];
      const raw = JSON.parse(fs.readFileSync(this.devicesPath, 'utf8'));
      return Array.isArray(raw.devices) ? raw.devices : [];
    } catch (_) {
      return [];
    }
  }

  _writeDevices(devices) {
    fs.mkdirSync(path.dirname(this.devicesPath), { recursive: true });
    fs.writeFileSync(this.devicesPath, `${JSON.stringify({ schemaVersion: 1, syncedAt: new Date().toISOString(), devices }, null, 2)}\n`, 'utf8');
  }

  listDevices() {
    return this._readDevices();
  }

  _readJobs() {
    try {
      if (!fs.existsSync(this.jobsPath)) return [];
      const raw = JSON.parse(fs.readFileSync(this.jobsPath, 'utf8'));
      return Array.isArray(raw.jobs) ? raw.jobs : [];
    } catch (_) {
      return [];
    }
  }

  _writeJobs(jobs) {
    fs.mkdirSync(path.dirname(this.jobsPath), { recursive: true });
    fs.writeFileSync(this.jobsPath, `${JSON.stringify({ schemaVersion: 1, jobs: jobs.slice(-200) }, null, 2)}\n`, 'utf8');
  }

  listJobs() {
    return this._readJobs().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async testConnection() {
    const cfg = this._requireEnabled();
    if (!this.transport || typeof this.transport.ping !== 'function') {
      return { ok: false, status: 'offline', summary: 'No MeshCentral transport configured or server unreachable.' };
    }
    return this.transport.ping(cfg);
  }

  async syncInventory() {
    const cfg = this._requireEnabled();
    if (!this.transport || typeof this.transport.listDevices !== 'function') {
      throw new Error('MeshCentral API transport not available (standalone mode remains unaffected).');
    }
    const remoteRaw = await this.transport.listDevices(cfg);
    const allowed = cfg.allowedGroups.length > 0 ? new Set(cfg.allowedGroups) : null;
    const prev = this._readDevices();
    const prevById = new Map(prev.map((d) => [d.nodeId, d]));
    const seenIds = new Set();
    const nameCounts = new Map();

    const filtered = (Array.isArray(remoteRaw) ? remoteRaw : []).filter(
      (d) => d && d.nodeId && (!allowed || allowed.has(String(d.group || '')))
    );
    for (const d of filtered) {
      const nm = String(d.name || '').toLowerCase();
      nameCounts.set(nm, (nameCounts.get(nm) || 0) + 1);
    }

    const synced = filtered.map((d) => {
      seenIds.add(d.nodeId);
      const old = prevById.get(d.nodeId);
      const renamed = Boolean(old && old.name && d.name && old.name !== d.name);
      const duplicate = (nameCounts.get(String(d.name || '').toLowerCase()) || 0) > 1;
      const assetId = old && old.assetId
        ? old.assetId
        : crypto.createHash('sha256').update(`mesh|${d.nodeId}`).digest('hex').slice(0, 16);
      return {
        nodeId: String(d.nodeId),
        assetId,
        name: String(d.name || d.nodeId),
        group: String(d.group || 'default'),
        online: Boolean(d.online),
        lastSeen: d.lastSeen || new Date().toISOString(),
        deleted: false,
        renamed,
        previousName: renamed ? old.name : null,
        duplicate,
        os: String(d.os || 'Unknown'),
        healthScore: typeof d.healthScore === 'number' ? d.healthScore : null,
      };
    });

    // Retain deleted endpoints flagged cleanly for auditability
    for (const old of prev) {
      if (!seenIds.has(old.nodeId)) {
        synced.push({ ...old, online: false, deleted: true });
      }
    }

    this._writeDevices(synced);
    return { syncedCount: filtered.length, devices: synced };
  }

  _checkMaintenanceWindow(cfg) {
    if (!cfg.maintenanceWindow || !cfg.maintenanceWindow.enabled) return true;
    const hour = new Date().getHours();
    const { startHour, endHour } = cfg.maintenanceWindow;
    if (startHour <= endHour) return hour >= startHour && hour < endHour;
    return hour >= startHour || hour < endHour;
  }

  async runRemoteDiagnostic({ actionId, targetIds = [], expiryMin = null, nonce = null } = {}) {
    const cfg = this._requireEnabled();
    if (!REMOTE_READONLY_ALLOWLIST.has(actionId)) {
      throw new Error(`Disallowed remote diagnostic action: ${String(actionId)}`);
    }
    const useNonce = nonce || crypto.randomBytes(12).toString('hex');
    if (this.usedNonces.has(useNonce)) {
      throw new Error('Replay detected: duplicate job nonce rejected.');
    }
    this.usedNonces.add(useNonce);

    const jobId = `job_diag_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const now = Date.now();
    const expMin = Number(expiryMin || cfg.defaultJobExpiryMin || 30);
    const expiresAt = new Date(now + expMin * 60 * 1000).toISOString();

    const devicesById = new Map(this._readDevices().map((d) => [d.nodeId, d]));
    const results = {};

    for (const tid of targetIds) {
      const dev = devicesById.get(tid);
      if (!dev || dev.deleted) {
        results[tid] = { status: 'fail', summary: 'Target device not found or deleted' };
        continue;
      }
      if (!dev.online) {
        results[tid] = { status: 'expired', summary: 'Endpoint offline (job queued/expired)' };
        continue;
      }
      if (this.transport && typeof this.transport.dispatch === 'function') {
        const out = await this.transport.dispatch({ jobId, nonce: useNonce, targetId: tid, actionId, mode: 'Apply', params: {}, expiresAt });
        results[tid] = redactSensitiveObject(out);
      } else {
        results[tid] = { status: 'offline', summary: 'Transport unavailable' };
      }
    }

    const job = {
      jobId,
      type: 'diagnostic',
      actionId,
      nonce: useNonce,
      createdAt: new Date(now).toISOString(),
      expiresAt,
      targetIds: [...targetIds],
      status: 'completed',
      results,
    };
    const jobs = this._readJobs();
    jobs.push(job);
    this._writeJobs(jobs);
    return job;
  }

  async runRemoteDeployment({
    actionId,
    mode = 'Apply',
    params = {},
    targetIds = [],
    approved = false,
    approvedBy = '',
    pilotJobId = null,
    allowDestructiveBulk = false,
    nonce = null,
  } = {}) {
    const cfg = this._requireEnabled();
    if (cfg.role === 'viewer') {
      throw new Error('Role "viewer" is not authorized to perform state-changing remote deployments.');
    }
    if (approved !== true || !String(approvedBy || '').trim()) {
      throw new Error('Explicit user approval and approver identity are required for remote deployments.');
    }
    if (!this._checkMaintenanceWindow(cfg)) {
      throw new Error('Outside configured maintenance window.');
    }
    if (targetIds.length === 0) {
      throw new Error('At least one target endpoint is required.');
    }

    const actionManifest = this.engine.loadActions ? this.engine.loadActions() : { actions: [] };
    const actionMeta = (actionManifest.actions || []).find((a) => a.id === actionId);
    if (!actionMeta) {
      throw new Error(`Unknown action (arbitrary remote shell blocked): ${String(actionId)}`);
    }

    // Block destructive actions from bulk execution by default
    if (actionMeta.risk === 'destructive' && targetIds.length > 1 && allowDestructiveBulk !== true) {
      throw new Error(`BLOCKED: Destructive action "${actionId}" cannot run in bulk by default.`);
    }

    // Enforce pilot-first on multi-endpoint deployments
    if (targetIds.length > 1) {
      if (cfg.role !== 'admin') {
        throw new Error('Role "admin" is required for multi-endpoint group deployments.');
      }
      const pilot = this._readJobs().find((j) => j.jobId === pilotJobId && j.actionId === actionId && j.type === 'deployment');
      if (!pilot || !pilot.targetIds || pilot.targetIds.length !== 1 || pilot.status !== 'completed') {
        throw new Error('Pilot-first required: provide a passing pilotJobId executed on 1 endpoint before group rollout.');
      }
    }

    const useNonce = nonce || crypto.randomBytes(12).toString('hex');
    if (this.usedNonces.has(useNonce)) {
      throw new Error('Replay detected: duplicate deployment nonce rejected.');
    }
    this.usedNonces.add(useNonce);

    const jobId = `job_dep_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    this.activeJobs.add(jobId);
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + cfg.defaultJobExpiryMin * 60 * 1000).toISOString();
    const results = {};
    let failedCount = 0;

    try {
      const devicesById = new Map(this._readDevices().map((d) => [d.nodeId, d]));
      const batches = [];
      for (let i = 0; i < targetIds.length; i += cfg.maxConcurrency) {
        batches.push(targetIds.slice(i, i + cfg.maxConcurrency));
      }
      for (const batch of batches) {
        if (!this.activeJobs.has(jobId)) {
          for (const tid of batch) results[tid] = { status: 'cancelled', summary: 'Cancelled by user' };
          continue;
        }
        await Promise.all(batch.map(async (tid) => {
          const dev = devicesById.get(tid);
          if (!dev || !dev.online || dev.deleted) {
            failedCount++;
            results[tid] = { status: 'fail', summary: 'Endpoint offline or deleted', verified: false };
            return;
          }
          if (this.transport && typeof this.transport.dispatch === 'function') {
            const out = await this.transport.dispatch({ jobId, nonce: useNonce, targetId: tid, actionId, mode, params, expiresAt });
            if (!out || out.status === 'fail' || out.status === 'error') failedCount++;
            results[tid] = redactSensitiveObject({ ...out, verified: Boolean(out && out.status === 'ok') });
          } else {
            failedCount++;
            results[tid] = { status: 'offline', summary: 'Transport unavailable', verified: false };
          }
        }));
      }
    } finally {
      this.activeJobs.delete(jobId);
    }

    const job = {
      jobId,
      type: 'deployment',
      actionId,
      mode,
      nonce: useNonce,
      approved: true,
      approvedBy: redactSensitiveText(String(approvedBy)),
      pilotJobId: pilotJobId || null,
      createdAt,
      expiresAt,
      targetIds: [...targetIds],
      status: failedCount > 0 ? 'completed_with_failures' : 'completed',
      results,
    };
    const jobs = this._readJobs();
    jobs.push(job);
    this._writeJobs(jobs);
    this.engine.appendAuditEntry?.({
      actionId: `fleet:${actionId}`,
      mode,
      status: failedCount > 0 ? 'warn' : 'ok',
      summary: `Fleet deployment ${jobId} approved by ${approvedBy} (${targetIds.length} targets, ${failedCount} failed)`,
      changed: [],
      bytesFreed: 0,
    });
    return job;
  }

  cancelJob(jobId) {
    return this.activeJobs.delete(jobId);
  }

  getDashboard() {
    const cfg = this.getConfig();
    const devices = this._readDevices().filter((d) => !d.deleted);
    const jobs = this._readJobs();
    const staleCutoff = Date.now() - 7 * 86400 * 1000;

    const online = devices.filter((d) => d.online).length;
    const offline = devices.length - online;
    const staleAlerts = devices.filter((d) => !d.online && Date.parse(d.lastSeen || '') < staleCutoff);
    const failedJobs = jobs.filter((j) => j.status === 'completed_with_failures');

    const groups = {};
    for (const d of devices) {
      const g = d.group || 'default';
      if (!groups[g]) groups[g] = { group: g, total: 0, online: 0, offline: 0 };
      groups[g].total++;
      if (d.online) groups[g].online++;
      else groups[g].offline++;
    }

    return {
      enabled: cfg.enabled,
      role: cfg.role,
      totalDevices: devices.length,
      online,
      offline,
      groups: Object.values(groups),
      staleAlerts: staleAlerts.map((d) => ({ nodeId: d.nodeId, name: d.name, lastSeen: d.lastSeen })),
      failedDeploymentAlerts: failedJobs.slice(-10).map((j) => ({ jobId: j.jobId, actionId: j.actionId, createdAt: j.createdAt })),
      policyAutomation: {
        requiresHumanApprovalForHighRisk: true,
        proposals: [],
      },
    };
  }
}

module.exports = {
  REMOTE_READONLY_ALLOWLIST,
  DEFAULT_FLEET_CONFIG,
  FleetEngine,
};
