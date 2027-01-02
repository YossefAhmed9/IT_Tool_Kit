'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { classifyInstallerTrust, TRUST_STATES } = require('../services/installer-trust');
const { redactSensitiveObject } = require('../services/redaction');

class IntegrationsEngine {
  constructor(engine) {
    this.engine = engine;
  }

  get catalogPath() {
    return path.join(this.engine.toolkitRoot, 'catalog', 'integrations.json');
  }

  listIntegrations() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.catalogPath, 'utf8'));
      return Array.isArray(raw.tools) ? raw.tools : [];
    } catch (_) {
      return [];
    }
  }

  async runBuiltinTool(toolId, params = {}) {
    const tool = this.listIntegrations().find((t) => t.id === toolId && t.kind === 'builtin');
    if (!tool || !tool.actionId) {
      throw new Error(`Unknown built-in diagnostic tool: ${String(toolId)}`);
    }
    return this.engine.runAction(tool.actionId, 'Apply', params);
  }

  verifyExternalBinary(toolId, filePath, expectedSha256 = '') {
    const tool = this.listIntegrations().find((t) => t.id === toolId && t.kind === 'external');
    if (!tool) {
      throw new Error(`Unknown external integration: ${String(toolId)}`);
    }
    if (!filePath || !fs.existsSync(filePath)) {
      return {
        toolId,
        exists: false,
        trustState: TRUST_STATES.UNKNOWN,
        sha256: null,
        summary: 'External binary not found at specified path.',
      };
    }
    const actualHash = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toLowerCase();
    const hasExpected = Boolean(expectedSha256 && String(expectedSha256).trim());
    const matched = hasExpected ? actualHash === String(expectedSha256).trim().toLowerCase() : null;
    const trustState = classifyInstallerTrust({
      hasManifestSha256: hasExpected,
      sha256Matched: matched,
    });
    return {
      toolId,
      exists: true,
      filePath,
      sha256: actualHash,
      expectedMatched: matched,
      trustState,
      redistributionAllowed: Boolean(tool.redistributionAllowed),
      license: tool.license,
      summary: matched === false
        ? 'HASH MISMATCH — binary does not match expected SHA-256!'
        : (matched === true ? 'SHA-256 verified.' : 'Present locally — verify Authenticode signature before running.'),
    };
  }

  attachOutputToAsset(machineId, toolId, result) {
    const reportsDir = path.join(this.engine.writableRoot, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const safeTool = String(toolId || 'tool').replace(/[^A-Za-z0-9_-]/g, '_');
    const outPath = path.join(reportsDir, `integration_${safeTool}_${Date.now()}.json`);
    fs.writeFileSync(outPath, `${JSON.stringify(redactSensitiveObject({ toolId, result, capturedAt: new Date().toISOString() }), null, 2)}\n`, 'utf8');

    let maintenanceRecord = null;
    if (this.engine.assets) {
      const rec = {
        symptom: `Advanced diagnostic: ${toolId}`,
        findings: [result && result.summary ? String(result.summary) : 'Diagnostic output attached'],
        attachedReports: [path.basename(outPath)],
        operationRefs: [toolId],
      };
      maintenanceRecord = machineId
        ? this.engine.assets.addMaintenanceRecord(machineId, rec)
        : this.engine.assets.addMaintenanceRecordForLocal(rec);
    }
    return { reportPath: outPath, maintenanceRecord };
  }
}

module.exports = {
  IntegrationsEngine,
};
