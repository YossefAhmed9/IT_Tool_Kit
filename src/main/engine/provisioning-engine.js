'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { redactSensitiveObject } = require('../services/redaction');

const VALID_COMPUTER_NAME_RE = /^[A-Za-z0-9-]{1,15}$/;

function escapeHtmlBasic(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

class ProvisioningEngine {
  constructor(engine) {
    this.engine = engine;
    this.cancelled = false;
  }

  get profilesPath() {
    return path.join(this.engine.toolkitRoot, 'catalog', 'provisioning_profiles.json');
  }

  get customProfilesPath() {
    return path.join(this.engine.writableRoot, 'config', 'custom_provisioning_profiles.json');
  }

  get runStatePath() {
    return path.join(this.engine.writableRoot, 'config', 'state', 'provisioning_run.json');
  }

  listProfiles() {
    let builtIn = [];
    try {
      const raw = JSON.parse(fs.readFileSync(this.profilesPath, 'utf8'));
      builtIn = Array.isArray(raw.profiles) ? raw.profiles : [];
    } catch (_) {}

    let custom = [];
    try {
      if (fs.existsSync(this.customProfilesPath)) {
        const raw = JSON.parse(fs.readFileSync(this.customProfilesPath, 'utf8'));
        custom = Array.isArray(raw.profiles) ? raw.profiles : [];
      }
    } catch (_) {}

    return [...builtIn, ...custom];
  }

  saveCustomProfile(profile) {
    if (!profile || !profile.id || !profile.name || !Array.isArray(profile.steps)) {
      throw new Error('Custom profile requires id, name, and steps array');
    }
    let custom = [];
    try {
      if (fs.existsSync(this.customProfilesPath)) {
        const raw = JSON.parse(fs.readFileSync(this.customProfilesPath, 'utf8'));
        custom = Array.isArray(raw.profiles) ? raw.profiles : [];
      }
    } catch (_) {}
    const clean = {
      id: String(profile.id).replace(/[^a-z0-9_-]/gi, '_').toLowerCase(),
      name: String(profile.name).slice(0, 80),
      profileVersion: String(profile.profileVersion || '1.0.0'),
      description: String(profile.description || '').slice(0, 300),
      steps: profile.steps,
      isCustom: true,
    };
    const idx = custom.findIndex((p) => p.id === clean.id);
    if (idx >= 0) custom[idx] = clean;
    else custom.push(clean);
    fs.mkdirSync(path.dirname(this.customProfilesPath), { recursive: true });
    fs.writeFileSync(this.customProfilesPath, `${JSON.stringify({ schemaVersion: 1, profiles: custom }, null, 2)}\n`, 'utf8');
    return clean;
  }

  getActiveRun() {
    try {
      if (!fs.existsSync(this.runStatePath)) return null;
      return JSON.parse(fs.readFileSync(this.runStatePath, 'utf8'));
    } catch (_) {
      return null;
    }
  }

  _saveRunState(state) {
    fs.mkdirSync(path.dirname(this.runStatePath), { recursive: true });
    // Never persist credentials in provisioning state
    const safe = redactSensitiveObject(state);
    fs.writeFileSync(this.runStatePath, `${JSON.stringify(safe, null, 2)}\n`, 'utf8');
    return safe;
  }

  async runPreflight(profileId, config = {}) {
    const profile = this.listProfiles().find((p) => p.id === profileId);
    if (!profile) throw new Error(`Unknown provisioning profile: ${String(profileId)}`);

    if (config.computerName && !VALID_COMPUTER_NAME_RE.test(String(config.computerName))) {
      return { ok: false, profileId, issues: [`Invalid computer name: ${config.computerName}`] };
    }
    if (config.domainJoin && config.domainJoin.enabled && config.domainJoin.authorized !== true) {
      return { ok: false, profileId, issues: ['Domain join requires explicit authorization (domainJoin.authorized = true).'] };
    }

    const res = await this.engine.runAction('prov_apply', 'Preview', { Operation: 'Preflight' });
    const issues = [];
    if (res.status === 'fail' || res.status === 'error') {
      issues.push(res.summary || 'Preflight failed');
    }
    return {
      ok: issues.length === 0,
      profileId: profile.id,
      profileVersion: profile.profileVersion || '1.0.0',
      issues,
      preflightData: res.data || {},
    };
  }

  buildPlan(profileId, config = {}) {
    const profile = this.listProfiles().find((p) => p.id === profileId);
    if (!profile) throw new Error(`Unknown provisioning profile: ${String(profileId)}`);

    return {
      profileId: profile.id,
      profileName: profile.name,
      profileVersion: profile.profileVersion || '1.0.0',
      offlineIndependent: true,
      optionalIntegrations: {
        autopilot: 'Optional — only for licensed Intune/Entra ID environments; local provisioning has no cloud dependency.',
        osdCloud: 'Optional external OS imaging integration evaluated separately from workstation provisioning.',
      },
      config: {
        computerName: config.computerName || '',
        timeZone: config.timeZone || '',
        powerPlan: config.powerPlan || 'Balanced',
        domainJoinRequested: Boolean(config.domainJoin && config.domainJoin.enabled),
      },
      steps: (profile.steps || []).map((s) => ({
        id: s.id,
        name: s.name,
        phase: s.phase,
        idempotent: Boolean(s.idempotent),
        dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn : [],
        requiresAdmin: Boolean(s.requiresAdmin),
        rebootRequired: Boolean(s.rebootRequired),
        retryCount: Number(s.retryCount || 0),
        verification: s.verification || '',
      })),
    };
  }

  cancelRun() {
    this.cancelled = true;
    const active = this.getActiveRun();
    if (active && active.status === 'running') {
      active.status = 'interrupted';
      active.updatedAt = new Date().toISOString();
      this._saveRunState(active);
    }
    return true;
  }

  async startRun(profileId, config = {}) {
    const profile = this.listProfiles().find((p) => p.id === profileId);
    if (!profile) throw new Error(`Unknown provisioning profile: ${String(profileId)}`);
    if (config.computerName && !VALID_COMPUTER_NAME_RE.test(String(config.computerName))) {
      throw new Error(`Invalid computer name: ${config.computerName}`);
    }
    if (config.domainJoin && config.domainJoin.enabled && config.domainJoin.authorized !== true) {
      throw new Error('Domain join requires explicit authorization.');
    }

    const runState = {
      runId: `prov_${profile.id}_${Date.now()}`,
      profileId: profile.id,
      profileName: profile.name,
      profileVersion: profile.profileVersion || '1.0.0',
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: 'running',
      config: {
        computerName: config.computerName || '',
        timeZone: config.timeZone || '',
        powerPlan: config.powerPlan || 'Balanced',
        room: config.room || '',
        lab: config.lab || '',
      },
      completedStepIds: [],
      pendingReboots: [],
      failures: [],
      stepResults: {},
      reportPaths: null,
    };

    this._saveRunState(runState);
    return this._executeFromState(runState, profile);
  }

  async resumeRun(runId = null) {
    const runState = this.getActiveRun();
    if (!runState) throw new Error('No provisioning run available to resume.');
    if (runId && runState.runId !== runId) throw new Error(`Provisioning run ID mismatch: ${runId}`);
    const profile = this.listProfiles().find((p) => p.id === runState.profileId);
    if (!profile) throw new Error(`Profile missing: ${runState.profileId}`);
    runState.status = 'running';
    runState.updatedAt = new Date().toISOString();
    this._saveRunState(runState);
    return this._executeFromState(runState, profile);
  }

  async _executeFromState(runState, profile) {
    this.cancelled = false;
    const completedSet = new Set(runState.completedStepIds || []);

    for (const step of profile.steps || []) {
      if (this.cancelled) {
        runState.status = 'interrupted';
        runState.updatedAt = new Date().toISOString();
        return this._saveRunState(runState);
      }

      if (completedSet.has(step.id) && step.idempotent) {
        continue;
      }

      const maxAttempts = 1 + Math.max(0, Number(step.retryCount || 0));
      let res = null;
      let attempts = 0;

      while (attempts < maxAttempts) {
        attempts++;
        const mergedParams = { ...(step.params || {}) };
        if (mergedParams.Operation === 'RenameComputer') {
          mergedParams.ComputerName = runState.config.computerName || '';
        }
        if (mergedParams.Operation === 'SetPowerPlan' && !mergedParams.PowerPlan) {
          mergedParams.PowerPlan = runState.config.powerPlan || 'Balanced';
        }
        res = await this.engine.runAction(step.actionId, 'Apply', mergedParams);
        if (res && (res.status === 'ok' || res.status === 'warn')) break;
      }

      const ok = Boolean(res && (res.status === 'ok' || res.status === 'warn'));
      runState.stepResults[step.id] = {
        id: step.id,
        name: step.name,
        status: res ? res.status : 'error',
        attempts,
        summary: res ? String(res.summary || '') : 'No output',
        verification: step.verification || '',
        verified: ok,
        completedAt: new Date().toISOString(),
      };

      if (ok) {
        completedSet.add(step.id);
        runState.completedStepIds = Array.from(completedSet);
        if (step.rebootRequired && res.data && res.data.rebootRequired) {
          runState.pendingReboots.push(step.id);
          runState.status = 'pending_reboot';
          runState.updatedAt = new Date().toISOString();
          return this._saveRunState(runState);
        }
      } else {
        runState.failures.push({
          stepId: step.id,
          name: step.name,
          attempts,
          summary: res ? String(res.summary || '') : 'Failed',
        });
      }

      runState.updatedAt = new Date().toISOString();
      this._saveRunState(runState);
    }

    runState.status = runState.failures.length > 0 ? 'completed_with_failures' : 'completed';
    runState.completedAt = new Date().toISOString();
    runState.reportPaths = this._writeReport(runState);
    this._saveRunState(runState);

    try {
      if (this.engine.assets && typeof this.engine.assets.captureLocalAsset === 'function') {
        this.engine.assets.captureLocalAsset({ room: runState.config.room, lab: runState.config.lab, group: runState.profileId });
      }
    } catch (_) {}

    return runState;
  }

  _writeReport(runState) {
    const reportsDir = path.join(this.engine.writableRoot, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const pcName = (process.env.COMPUTERNAME || os.hostname() || 'PC').replace(/[^A-Za-z0-9_-]/g, '_');
    const base = path.join(reportsDir, `provisioning_${pcName}_${Date.now()}`);
    const jsonPath = `${base}.json`;
    const htmlPath = `${base}.html`;
    fs.writeFileSync(jsonPath, `${JSON.stringify(redactSensitiveObject(runState), null, 2)}\n`, 'utf8');
    const rows = Object.values(runState.stepResults || {})
      .map((s) => `<tr><td>${escapeHtmlBasic(s.name)}</td><td>${escapeHtmlBasic(s.status)}</td><td>${escapeHtmlBasic(s.verified ? 'YES' : 'NO')}</td><td>${escapeHtmlBasic(s.summary)}</td></tr>`)
      .join('');
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Provisioning Report - ${escapeHtmlBasic(pcName)}</title></head><body><h1>Provisioning Report — ${escapeHtmlBasic(pcName)}</h1><p>Profile: ${escapeHtmlBasic(runState.profileName)} (v${escapeHtmlBasic(runState.profileVersion)}) | Status: ${escapeHtmlBasic(runState.status)} | Pending Reboots: ${escapeHtmlBasic((runState.pendingReboots || []).join(', ') || 'None')}</p><table border="1" cellpadding="6" cellspacing="0"><thead><tr><th>Step</th><th>Status</th><th>Verified</th><th>Summary</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
    fs.writeFileSync(htmlPath, html, 'utf8');
    return { jsonPath, htmlPath };
  }
}

module.exports = {
  ProvisioningEngine,
  VALID_COMPUTER_NAME_RE,
};
