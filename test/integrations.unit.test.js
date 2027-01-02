'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { IntegrationsEngine } = require('../src/main/engine/integrations-engine');
const { TRUST_STATES } = require('../src/main/services/installer-trust');

const REPO_ROOT = path.resolve(__dirname, '..');

test('IntegrationsEngine loads catalog documenting builtin vs external licensing and verifies external SHA-256', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-intg-'));
  try {
    const attached = [];
    const eng = {
      toolkitRoot: REPO_ROOT,
      writableRoot: dir,
      runAction: async (actionId) => ({ status: 'ok', summary: `Ran ${actionId}`, data: { count: 3 } }),
      assets: { addMaintenanceRecordForLocal: (r) => { attached.push(r); return r; } },
    };
    const intg = new IntegrationsEngine(eng);
    const list = intg.listIntegrations();
    assert.ok(list.some((t) => t.kind === 'builtin'));
    assert.ok(list.some((t) => t.kind === 'external' && t.redistributionAllowed === false));
    for (const t of list) {
      assert.ok(t.sourceUrl && t.license && t.verificationMethod);
    }

    const res = await intg.runBuiltinTool('builtin_driverstore');
    assert.equal(res.status, 'ok');

    const fakeBin = path.join(dir, 'procexp.exe');
    fs.writeFileSync(fakeBin, 'demo-binary-content');
    const expectedHash = crypto.createHash('sha256').update('demo-binary-content').digest('hex');

    assert.equal(intg.verifyExternalBinary('ext_procexp', fakeBin, expectedHash).trustState, TRUST_STATES.VERIFIED);
    assert.equal(intg.verifyExternalBinary('ext_procexp', fakeBin, '0000').trustState, TRUST_STATES.INVALID);
    assert.equal(intg.verifyExternalBinary('ext_procexp', fakeBin, '').trustState, TRUST_STATES.UNKNOWN);
    assert.equal(intg.verifyExternalBinary('ext_procexp', path.join(dir, 'missing.exe'), expectedHash).exists, false);

    const att = intg.attachOutputToAsset(null, 'builtin_driverstore', res);
    assert.ok(fs.existsSync(att.reportPath));
    assert.equal(attached.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
