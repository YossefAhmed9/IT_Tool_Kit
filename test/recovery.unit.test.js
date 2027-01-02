'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { RecoveryEngine, validateUsbConfirmation } = require('../src/main/engine/recovery-engine');

test('validateUsbConfirmation blocks system disk, non-USB, and mismatched names', () => {
  assert.throws(() => validateUsbConfirmation({ diskNumber: 0, busType: 'USB', friendlyName: 'Flash', confirmDeviceName: 'Flash' }));
  assert.throws(() => validateUsbConfirmation({ diskNumber: 1, busType: 'SATA', friendlyName: 'SSD', confirmDeviceName: 'SSD' }));
  assert.throws(() => validateUsbConfirmation({ diskNumber: 1, busType: 'USB', isSystem: true, friendlyName: 'Flash', confirmDeviceName: 'Flash' }));
  assert.throws(() => validateUsbConfirmation({ diskNumber: 1, busType: 'USB', friendlyName: 'SanDisk Ultra', confirmDeviceName: 'Wrong Name' }));
  assert.equal(validateUsbConfirmation({ diskNumber: 2, busType: 'USB', isBoot: false, isSystem: false, friendlyName: 'SanDisk Ultra', confirmDeviceName: 'SanDisk Ultra' }), true);
});

test('RecoveryEngine generates WinPE build manifest with SHA-256 hashes and enforces BitLocker policy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-winpe-'));
  try {
    const rec = new RecoveryEngine({
      toolkitRoot: path.resolve(__dirname, '..'),
      runAction: async (_id, _mode, params) => ({ status: 'ok', summary: params.Operation, data: {} }),
    });
    const { manifestPath, manifest } = rec.generateBuildManifest(dir, ['net_ping.ps1', 'diag_storage.ps1']);
    assert.ok(fs.existsSync(manifestPath));
    assert.equal(manifest.includedFiles.length, 2);
    assert.match(manifest.bitlockerPolicy, /Never bypass BitLocker/i);
    await assert.rejects(() => rec.createUsb({ diskNumber: 0, busType: 'USB', friendlyName: 'X', confirmDeviceName: 'X' }, 'Apply'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
