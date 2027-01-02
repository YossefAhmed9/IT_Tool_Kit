'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { computeHealthScoreV2, compareHealthScans } = require('../../shared/schemas/health-score-v2');
const { redactSensitiveObject, redactSensitiveText } = require('../services/redaction');

function computeMachineId({ manufacturer = '', model = '', serialNumber = '', pcName = '' } = {}) {
  const seed = [
    String(manufacturer).trim().toLowerCase(),
    String(model).trim().toLowerCase(),
    String(serialNumber).trim().toLowerCase(),
    String(pcName || process.env.COMPUTERNAME || os.hostname() || 'unknown').trim().toLowerCase(),
  ].join('|');
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16);
}

class AssetEngine {
  constructor(engine) {
    this.engine = engine;
  }

  get assetsDir() {
    return path.join(this.engine.writableRoot, 'config', 'assets');
  }

  _assetPath(machineId) {
    const safe = String(machineId || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!safe) throw new Error('Invalid machineId');
    return path.join(this.assetsDir, `${safe}.json`);
  }

  _readAsset(filePath) {
    try {
      if (!fs.existsSync(filePath)) return null;
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (_) {
      return null;
    }
  }

  _writeAsset(asset) {
    fs.mkdirSync(this.assetsDir, { recursive: true });
    const fp = this._assetPath(asset.machineId);
    const safe = redactSensitiveObject(asset);
    fs.writeFileSync(fp, `${JSON.stringify(safe, null, 2)}\n`, 'utf8');
    return safe;
  }

  listAssets() {
    if (!fs.existsSync(this.assetsDir)) return [];
    const list = [];
    for (const f of fs.readdirSync(this.assetsDir)) {
      if (!f.endsWith('.json')) continue;
      const a = this._readAsset(path.join(this.assetsDir, f));
      if (a && a.machineId) list.push(a);
    }
    return list.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  }

  getAsset(machineId) {
    return this._readAsset(this._assetPath(machineId));
  }

  getHealthV2(customWeights = null) {
    const scan = this.engine.loadLastScan ? (this.engine.loadLastScan() || { tests: [] }) : { tests: [] };
    const cleanup = this.engine.loadLastCleanup ? (this.engine.loadLastCleanup() || { tasks: [] }) : { tasks: [] };
    const apps = Array.isArray(this.engine.lastInventory) ? this.engine.lastInventory : [];
    return computeHealthScoreV2({
      tests: scan.tests || [],
      apps,
      cleanup: cleanup.tasks || [],
      weights: customWeights,
    });
  }

  captureLocalAsset({ room = '', lab = '', group = '' } = {}) {
    const id = this.engine.lastIdentity || {};
    const pcName = id.pcName || process.env.COMPUTERNAME || os.hostname() || 'PC';
    const machineId = computeMachineId({
      manufacturer: id.manufacturer,
      model: id.model,
      serialNumber: id.serialNumber,
      pcName,
    });

    const existing = this.getAsset(machineId) || {
      machineId,
      createdAt: new Date().toISOString(),
      room: '',
      lab: '',
      group: '',
      notes: '',
      maintenanceHistory: [],
      healthHistory: [],
    };

    const healthV2 = this.getHealthV2();
    const prevHealth = existing.healthHistory.length > 0
      ? existing.healthHistory[existing.healthHistory.length - 1]
      : null;
    const trend = compareHealthScans(healthV2, prevHealth);

    const updated = {
      ...existing,
      updatedAt: new Date().toISOString(),
      pcName,
      manufacturer: id.manufacturer || existing.manufacturer || 'Unknown',
      model: id.model || existing.model || 'Unknown',
      serialPresent: Boolean(id.serialNumber),
      osCaption: id.osCaption || existing.osCaption || 'Unknown',
      osBuild: id.osBuild || existing.osBuild || 'Unknown',
      metrics: this.engine.lastMetrics || existing.metrics || {},
      installedAppsCount: Array.isArray(this.engine.lastInventory) ? this.engine.lastInventory.length : (existing.installedAppsCount || 0),
      room: room || existing.room || this.engine.settings?.roomNumber || '',
      lab: lab || existing.lab || this.engine.settings?.labName || '',
      group: group || existing.group || '',
      lastDiagnosticAt: new Date().toISOString(),
      healthState: healthV2.incomplete ? 'Incomplete' : (healthV2.score >= 85 ? 'Good' : (healthV2.score >= 60 ? 'Fair' : 'Poor')),
      currentHealthV2: healthV2,
      healthTrend: trend,
      healthHistory: [...(existing.healthHistory || []).slice(-29), healthV2],
    };

    return this._writeAsset(updated);
  }

  saveAssetMeta(machineId, { room, lab, group, notes } = {}) {
    const asset = this.getAsset(machineId);
    if (!asset) throw new Error(`Unknown asset: ${machineId}`);
    if (room !== undefined) asset.room = String(room).slice(0, 64);
    if (lab !== undefined) asset.lab = String(lab).slice(0, 64);
    if (group !== undefined) asset.group = String(group).slice(0, 64);
    if (notes !== undefined) asset.notes = redactSensitiveText(String(notes).slice(0, 2000));
    asset.updatedAt = new Date().toISOString();
    return this._writeAsset(asset);
  }

  addMaintenanceRecord(machineId, record = {}) {
    const asset = this.getAsset(machineId);
    if (!asset) throw new Error(`Unknown asset: ${machineId}`);
    const entry = {
      recordId: `mnt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      technician: String(record.technician || this.engine.settings?.technicianName || 'Unknown'),
      ticketRef: String(record.ticketRef || ''),
      symptom: redactSensitiveText(String(record.symptom || '')),
      workflowId: record.workflowId || null,
      findings: Array.isArray(record.findings) ? record.findings.map((f) => redactSensitiveText(String(f))) : [],
      repairsPerformed: Array.isArray(record.repairsPerformed) ? record.repairsPerformed.map((r) => redactSensitiveText(String(r))) : [],
      hardwareChanged: redactSensitiveText(String(record.hardwareChanged || '')),
      beforeAfter: redactSensitiveText(String(record.beforeAfter || '')),
      notes: redactSensitiveText(String(record.notes || '')),
      attachedReports: Array.isArray(record.attachedReports) ? record.attachedReports.map(String) : [],
      operationRefs: Array.isArray(record.operationRefs) ? record.operationRefs.map(String) : [],
    };
    asset.maintenanceHistory = [...(asset.maintenanceHistory || []), entry];
    asset.lastMaintenanceDate = entry.timestamp;
    asset.updatedAt = entry.timestamp;
    this._writeAsset(asset);
    return entry;
  }

  addMaintenanceRecordForLocal(record = {}) {
    const local = this.captureLocalAsset({});
    return this.addMaintenanceRecord(local.machineId, record);
  }

  exportAssets(machineId = null) {
    const reportsDir = path.join(this.engine.writableRoot, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const data = machineId ? [this.getAsset(machineId)].filter(Boolean) : this.listAssets();
    const outPath = path.join(reportsDir, `assets_${machineId || 'all'}_${Date.now()}.json`);
    const payload = redactSensitiveObject({
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      retentionDays: Number(this.engine.settings?.logRetentionDays || 90),
      assets: data,
    });
    fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return outPath;
  }

  pruneHistory(retentionDays = 90) {
    const cutoff = Date.now() - Math.max(1, Number(retentionDays || 90)) * 86400 * 1000;
    let pruned = 0;
    for (const asset of this.listAssets()) {
      const before = (asset.healthHistory || []).length;
      asset.healthHistory = (asset.healthHistory || []).filter((h) => {
        const ms = Date.parse(h.computedAt || '');
        return Number.isNaN(ms) || ms >= cutoff;
      });
      if (asset.healthHistory.length < before) {
        pruned += (before - asset.healthHistory.length);
        this._writeAsset(asset);
      }
    }
    return { pruned };
  }
}

module.exports = {
  AssetEngine,
  computeMachineId,
};
