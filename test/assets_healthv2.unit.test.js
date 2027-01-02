'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  HEALTH_SCORE_V2_VERSION,
  computeHealthScoreV2,
  compareHealthScans,
} = require('../src/shared/schemas/health-score-v2');
const { AssetEngine, computeMachineId } = require('../src/main/engine/asset-engine');

test('Health Score V2 tracks weighted categories, critical issues, deductions, and never treats unknown as pass', () => {
  const partial = computeHealthScoreV2({
    tests: [
      { id: 't1', category: 'Storage', name: 'Disk Space', status: 'fail', summary: 'C: 2% free' },
      { id: 't2', category: 'Network', name: 'DNS', status: 'unknown', summary: 'Offline' },
    ],
    apps: [],
    cleanup: [],
  });
  assert.equal(partial.formulaVersion, HEALTH_SCORE_V2_VERSION);
  assert.equal(partial.incomplete, true);
  assert.ok(partial.missingCategories.includes('security'));
  assert.equal(partial.categories.network.covered, false);
  assert.equal(partial.categories.network.status, 'unknown');
  assert.equal(partial.criticalIssues.length, 1);
  assert.equal(partial.deductions[0].evidence, 'C: 2% free');

  const improved = computeHealthScoreV2({
    tests: [
      { id: 't1', category: 'Storage', name: 'Disk Space', status: 'ok', summary: 'C: 50% free' },
    ],
  });
  const trend = compareHealthScans(improved, partial);
  assert.ok(trend.delta > 0);
  assert.equal(trend.resolvedIssues.length, 1);
});

test('AssetEngine captures deterministic privacy-conscious machine ID, maintenance records, pruning & redacted export', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-ast-'));
  try {
    const eng = {
      writableRoot: dir,
      settings: { labName: 'AI Lab', roomNumber: '204', technicianName: 'Alice', logRetentionDays: 90 },
      lastIdentity: { pcName: 'LAB-01', manufacturer: 'Dell', model: 'OptiPlex', serialNumber: 'SN12345', osCaption: 'Windows 11 Pro', osBuild: '26100' },
      lastMetrics: { ramTotalGb: 32 },
      lastInventory: [{ name: 'Python', version: '3.12', health: 'HEALTHY' }],
      loadLastScan: () => ({ tests: [{ id: 's1', category: 'Security', name: 'Defender', status: 'ok', summary: 'Active' }] }),
      loadLastCleanup: () => ({ tasks: [{ id: 'w', name: 'Wallpaper', uiState: 'APPLIED PERMANENTLY' }] }),
    };

    const assets = new AssetEngine(eng);
    const id1 = computeMachineId(eng.lastIdentity);
    const id2 = computeMachineId(eng.lastIdentity);
    assert.equal(id1, id2);
    assert.equal(id1.length, 16);
    assert.ok(!id1.includes('SN12345'), 'Machine ID must hash serial number');

    const captured = assets.captureLocalAsset({});
    assert.equal(captured.machineId, id1);
    assert.equal(captured.serialPresent, true);
    assert.equal(captured.serialNumber, undefined);

    const rec = assets.addMaintenanceRecord(id1, {
      ticketRef: 'IT-42',
      symptom: 'Slow boot',
      notes: 'Wi-Fi Key Content : SecretWifiPass',
      repairsPerformed: ['clean_temp'],
    });
    assert.ok(!rec.notes.includes('SecretWifiPass'));

    const exportPath = assets.exportAssets(id1);
    assert.ok(fs.existsSync(exportPath));
    const rawExport = fs.readFileSync(exportPath, 'utf8');
    assert.ok(!rawExport.includes('SecretWifiPass'));
    assert.ok(!rawExport.includes('SN12345'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
