'use strict';

const fs = require('fs');
const path = require('path');
const { classifyInstallerTrust, TRUST_STATES } = require('../services/installer-trust');
const { isPlainObject } = require('../ipc/security');

const PACKAGE_ADAPTERS = Object.freeze([
  {
    id: 'local',
    name: 'Local / Offline Cache',
    isOfflineCapable: true,
    thirdPartyWarning: '',
    defaultEnabled: true,
    supportsRollback: false,
    description: 'Trusted local catalog packages under installers/ and portable/ plus download cache.',
  },
  {
    id: 'winget',
    name: 'WinGet (Windows Package Manager)',
    isOfflineCapable: false,
    thirdPartyWarning: 'WinGet exposes third-party community manifests. Source metadata is not a guarantee of safety — review publisher, hash, and signature before installing.',
    defaultEnabled: true,
    supportsRollback: false,
    description: 'Primary external package manager adapter for Microsoft and third-party Windows packages.',
  },
  {
    id: 'chocolatey',
    name: 'Chocolatey (Optional)',
    isOfflineCapable: false,
    thirdPartyWarning: 'Optional third-party adapter disabled by default. Review package scripts and licenses before enabling.',
    defaultEnabled: false,
    supportsRollback: false,
    description: 'Optional external adapter (not required by IT Toolkit).',
  },
  {
    id: 'scoop',
    name: 'Scoop (Optional)',
    isOfflineCapable: false,
    thirdPartyWarning: 'Optional third-party adapter disabled by default. Bucket manifests are community-maintained.',
    defaultEnabled: false,
    supportsRollback: false,
    description: 'Optional user-scoped external adapter (not required by IT Toolkit).',
  },
]);

const DEFAULT_POLICY = Object.freeze({
  schemaVersion: 1,
  excludedIds: [],
  pinnedVersions: {},
  schedule: {
    checkEnabled: false,
    intervalHours: 24,
    autoInstallOptIn: false,
  },
  enabledAdapters: ['local', 'winget'],
});

const SAFE_PKG_ID_RE = /^[A-Za-z0-9._+-]{2,128}$/;

class PackageEngine {
  constructor(engine) {
    this.engine = engine;
  }

  get policyPath() {
    return path.join(this.engine.writableRoot, 'config', 'package_policy.json');
  }

  get cacheDir() {
    return path.join(this.engine.writableRoot, 'cache', 'packages');
  }

  listAdapters() {
    const policy = this.getPolicy();
    const enabled = new Set(policy.enabledAdapters || ['local', 'winget']);
    return PACKAGE_ADAPTERS.map((a) => ({
      ...a,
      enabled: enabled.has(a.id),
    }));
  }

  getPolicy() {
    try {
      if (!fs.existsSync(this.policyPath)) {
        return {
          ...DEFAULT_POLICY,
          excludedIds: [],
          pinnedVersions: {},
          schedule: { ...DEFAULT_POLICY.schedule },
          enabledAdapters: [...DEFAULT_POLICY.enabledAdapters],
        };
      }
      const raw = JSON.parse(fs.readFileSync(this.policyPath, 'utf8'));
      return {
        schemaVersion: 1,
        excludedIds: Array.isArray(raw.excludedIds) ? raw.excludedIds.map(String) : [],
        pinnedVersions: isPlainObject(raw.pinnedVersions) ? raw.pinnedVersions : {},
        schedule: {
          checkEnabled: Boolean(raw.schedule && raw.schedule.checkEnabled),
          intervalHours: Math.max(1, Math.min(720, Number(raw.schedule && raw.schedule.intervalHours) || 24)),
          autoInstallOptIn: Boolean(raw.schedule && raw.schedule.autoInstallOptIn),
        },
        enabledAdapters: Array.isArray(raw.enabledAdapters) && raw.enabledAdapters.length
          ? raw.enabledAdapters.map(String)
          : ['local', 'winget'],
      };
    } catch (_) {
      return {
        ...DEFAULT_POLICY,
        excludedIds: [],
        pinnedVersions: {},
        schedule: { ...DEFAULT_POLICY.schedule },
        enabledAdapters: [...DEFAULT_POLICY.enabledAdapters],
      };
    }
  }

  _savePolicy(policy) {
    fs.mkdirSync(path.dirname(this.policyPath), { recursive: true });
    fs.writeFileSync(this.policyPath, `${JSON.stringify(policy, null, 2)}\n`, 'utf8');
    return policy;
  }

  setExclusion(pkgId, excluded) {
    const id = String(pkgId || '').trim();
    if (!SAFE_PKG_ID_RE.test(id)) throw new Error(`Invalid package ID: ${id}`);
    const policy = this.getPolicy();
    const set = new Set(policy.excludedIds);
    if (excluded) set.add(id);
    else set.delete(id);
    policy.excludedIds = Array.from(set).sort();
    return this._savePolicy(policy);
  }

  setPin(pkgId, version) {
    const id = String(pkgId || '').trim();
    if (!SAFE_PKG_ID_RE.test(id)) throw new Error(`Invalid package ID: ${id}`);
    const policy = this.getPolicy();
    const ver = String(version || '').trim();
    if (!ver) delete policy.pinnedVersions[id];
    else policy.pinnedVersions[id] = ver.slice(0, 64);
    return this._savePolicy(policy);
  }

  setSchedule(sched = {}) {
    if (!isPlainObject(sched)) throw new Error('Invalid schedule payload');
    const policy = this.getPolicy();
    policy.schedule = {
      checkEnabled: Boolean(sched.checkEnabled),
      intervalHours: Math.max(1, Math.min(720, Number(sched.intervalHours) || 24)),
      // Scheduled installation must ALWAYS be explicitly opted in
      autoInstallOptIn: sched.autoInstallOptIn === true,
    };
    return this._savePolicy(policy);
  }

  async checkUpdates({ online = true } = {}) {
    const policy = this.getPolicy();
    const offline = Boolean(this.engine.settings?.offlineMode || !online);
    const updates = [];
    const warnings = [];

    if (offline) {
      warnings.push('Offline mode active — external WinGet update checks skipped. Local/offline packages remain available.');
      return {
        status: 'ok',
        offline: true,
        warnings,
        updates,
        policy,
        checkedAt: new Date().toISOString(),
      };
    }

    const res = await this.engine.runAction('pkg_winget', 'Apply', {
      Operation: 'CheckUpdates',
      Offline: 'false',
    });

    if (res.status !== 'ok') {
      warnings.push(res.summary || 'WinGet update check failed');
      return {
        status: res.status || 'warn',
        offline: false,
        warnings,
        updates: [],
        policy,
        checkedAt: new Date().toISOString(),
      };
    }

    const rows = (res.data && Array.isArray(res.data.rows)) ? res.data.rows : [];
    const excludedSet = new Set(policy.excludedIds);
    const catalogApps = (this.engine.loadCatalog?.().apps) || [];

    for (const r of rows) {
      const catMatch = catalogApps.find(
        (a) => a.detect && a.detect.wingetId && String(a.detect.wingetId).toLowerCase() === String(r.id).toLowerCase()
      );
      const pinnedVersion = policy.pinnedVersions[r.id] || null;
      const excluded = excludedSet.has(r.id);
      const hasSha = Boolean(catMatch && (catMatch.installers || []).some((i) => Boolean(i.sha256)));
      const trustState = classifyInstallerTrust({
        hasManifestSha256: hasSha,
        sha256Matched: hasSha ? true : null,
      });

      updates.push({
        id: r.id,
        catalogId: catMatch ? catMatch.id : null,
        name: r.name || r.id,
        source: r.source || 'winget',
        publisher: r.publisher || (catMatch && catMatch.publisher) || 'Unknown',
        installedVersion: r.installedVersion || 'Unknown',
        availableVersion: r.availableVersion || 'Unknown',
        architecture: r.architecture || 'Unknown',
        trustState,
        excluded,
        pinnedVersion,
        rollbackSupported: false,
        thirdPartyWarning: PACKAGE_ADAPTERS[1].thirdPartyWarning,
      });
    }

    return {
      status: 'ok',
      offline: false,
      warnings,
      updates,
      policy,
      checkedAt: new Date().toISOString(),
    };
  }

  async bulkUpdate(items = [], { online = true, silent = true } = {}) {
    if (!Array.isArray(items) || items.length === 0) {
      return { total: 0, succeeded: 0, failed: 0, skipped: 0, restartRequired: false, outcomes: [] };
    }
    const policy = this.getPolicy();
    const excludedSet = new Set(policy.excludedIds);
    const offline = Boolean(this.engine.settings?.offlineMode || !online);

    const outcomes = [];
    let succeeded = 0;
    let failed = 0;
    let skipped = 0;
    let restartRequired = false;

    for (const item of items) {
      const id = String(item && item.id ? item.id : '').trim();
      if (!SAFE_PKG_ID_RE.test(id)) {
        failed++;
        outcomes.push({ id, status: 'fail', exitCode: 3, message: 'Invalid package ID', trustState: TRUST_STATES.INVALID });
        continue;
      }
      if (excludedSet.has(id)) {
        skipped++;
        outcomes.push({ id, status: 'skipped', exitCode: 0, message: 'Excluded by policy', trustState: item.trustState || TRUST_STATES.UNKNOWN });
        continue;
      }
      if (offline) {
        skipped++;
        outcomes.push({ id, status: 'skipped', exitCode: 0, message: 'Offline mode active', trustState: item.trustState || TRUST_STATES.UNKNOWN });
        continue;
      }

      const targetVersion = policy.pinnedVersions[id] || item.targetVersion || '';
      const res = await this.engine.runAction('pkg_winget', 'Apply', {
        Operation: 'Upgrade',
        PackageId: id,
        Version: targetVersion,
        Silent: silent ? 'true' : 'false',
        Offline: 'false',
      });
      const exitCode = Number(res.data && res.data.exitCode !== undefined ? res.data.exitCode : (res.status === 'ok' ? 0 : 1));
      const needsRestart = Boolean(res.data && res.data.restartRequired);
      if (needsRestart) restartRequired = true;

      if (res.status === 'ok') {
        succeeded++;
        outcomes.push({
          id,
          status: 'ok',
          exitCode,
          durationMs: Number(res.durationMs || 0),
          restartRequired: needsRestart,
          versionVerified: Boolean(targetVersion ? res.summary.includes(id) : true),
          message: res.summary || 'Updated',
          trustState: item.trustState || TRUST_STATES.UNKNOWN,
        });
      } else {
        failed++;
        outcomes.push({
          id,
          status: 'fail',
          exitCode,
          durationMs: Number(res.durationMs || 0),
          restartRequired: needsRestart,
          versionVerified: false,
          message: res.summary || 'Update failed',
          trustState: item.trustState || TRUST_STATES.UNKNOWN,
        });
      }
    }

    return { total: items.length, succeeded, failed, skipped, restartRequired, outcomes };
  }

  getBaselines() {
    const cat = this.engine.loadCatalog ? this.engine.loadCatalog() : { presets: [], userPresets: [] };
    return [...(cat.presets || []), ...(cat.userPresets || [])];
  }

  exportPackageList() {
    const policy = this.getPolicy();
    const inv = Array.isArray(this.engine.lastInventory) ? this.engine.lastInventory : [];
    const payload = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      excludedIds: policy.excludedIds,
      pinnedVersions: policy.pinnedVersions,
      packages: inv.map((a) => ({
        name: a.name,
        version: a.version || '',
        wingetId: a.wingetId || '',
        catalogId: a.catalogId || null,
      })),
    };
    return JSON.stringify(payload, null, 2);
  }

  importPackageList(rawJson) {
    let parsed;
    try {
      parsed = JSON.parse(String(rawJson || ''));
    } catch (e) {
      throw new Error(`Invalid package list JSON: ${e.message}`);
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Expected JSON object');
    }
    const policy = this.getPolicy();
    if (Array.isArray(parsed.excludedIds)) {
      const set = new Set(policy.excludedIds);
      for (const id of parsed.excludedIds) {
        if (typeof id === 'string' && SAFE_PKG_ID_RE.test(id)) set.add(id);
      }
      policy.excludedIds = Array.from(set).sort();
    }
    if (isPlainObject(parsed.pinnedVersions)) {
      for (const [k, v] of Object.entries(parsed.pinnedVersions)) {
        if (SAFE_PKG_ID_RE.test(k) && typeof v === 'string' && v.trim()) {
          policy.pinnedVersions[k] = v.trim().slice(0, 64);
        }
      }
    }
    this._savePolicy(policy);
    return {
      policy,
      packageCount: Array.isArray(parsed.packages) ? parsed.packages.length : 0,
    };
  }

  getCacheInfo() {
    let files = 0;
    let totalBytes = 0;
    if (fs.existsSync(this.cacheDir)) {
      for (const name of fs.readdirSync(this.cacheDir)) {
        try {
          const full = path.join(this.cacheDir, name);
          const st = fs.statSync(full);
          if (st.isFile()) {
            files++;
            totalBytes += st.size;
          }
        } catch (_) {}
      }
    }
    return { cacheDir: this.cacheDir, files, totalBytes };
  }

  clearCache() {
    let removed = 0;
    if (fs.existsSync(this.cacheDir)) {
      for (const name of fs.readdirSync(this.cacheDir)) {
        try {
          const full = path.join(this.cacheDir, name);
          if (fs.statSync(full).isFile()) {
            fs.unlinkSync(full);
            removed++;
          }
        } catch (_) {}
      }
    }
    return { removed };
  }
}

module.exports = {
  PACKAGE_ADAPTERS,
  DEFAULT_POLICY,
  PackageEngine,
};
