'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  isBootCriticalDriver,
  validateInfName,
  validatePrinterName,
  compareDriverManifests,
  HardwareEngine,
} = require('../src/main/engine/hardware-engine');

test('isBootCriticalDriver, INF validation, and printer name validation work properly', () => {
  assert.equal(isBootCriticalDriver({ deviceClass: 'DiskDrive' }), true);
  assert.equal(isBootCriticalDriver({ deviceClass: 'Net' }), true);
  assert.equal(isBootCriticalDriver({ deviceClass: 'Printer' }), false);
  assert.equal(isBootCriticalDriver({ bootCritical: true }), true);

  assert.equal(validateInfName('oem12.inf'), true);
  assert.equal(validateInfName('bad.inf'), false);
  assert.equal(validateInfName('../oem1.inf'), false);

  assert.equal(validatePrinterName('HP LaserJet Lab 204'), true);
  assert.equal(validatePrinterName(''), false);
  assert.equal(validatePrinterName('bad;calc'), false);
});

test('compareDriverManifests detects missing, added, and version-changed drivers', () => {
  const diff = compareDriverManifests(
    [
      { infName: 'oem1.inf', version: '2.0' },
      { infName: 'oem3.inf', version: '1.0' },
    ],
    [
      { infName: 'oem1.inf', version: '1.0' },
      { infName: 'oem2.inf', version: '1.5' },
    ]
  );
  assert.equal(diff.missingInCurrent.length, 1);
  assert.equal(diff.missingInCurrent[0].infName, 'oem2.inf');
  assert.equal(diff.addedInCurrent.length, 1);
  assert.equal(diff.addedInCurrent[0].infName, 'oem3.inf');
  assert.equal(diff.versionChanged.length, 1);
});

test('HardwareEngine guards critical driver removal, review step, queue clear, and exports report', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-hw-'));
  try {
    const hw = new HardwareEngine({
      writableRoot: dir,
      runAction: async (id, mode, params) => ({ status: 'ok', summary: `${id}:${params.Operation}:${mode}`, data: {} }),
    });

    const blockedCrit = await hw.runDriverOp('Remove', 'Apply', { InfName: 'oem5.inf', driverInfo: { deviceClass: 'SCSIAdapter' }, reviewed: true });
    assert.equal(blockedCrit.status, 'fail');
    assert.equal(blockedCrit.data.blocked, true);

    const needsReview = await hw.runDriverOp('Remove', 'Apply', { InfName: 'oem5.inf', driverInfo: { deviceClass: 'Printer' }, reviewed: false });
    assert.equal(needsReview.status, 'error');
    assert.equal(needsReview.data.reviewRequired, true);

    const needsConfirm = await hw.runPrinterOp('ClearQueue', 'Apply', { PrinterName: 'Lab Printer', ConfirmQueueClear: false });
    assert.equal(needsConfirm.status, 'error');
    assert.equal(needsConfirm.data.confirmationRequired, true);

    const okClear = await hw.runPrinterOp('ClearQueue', 'Apply', { PrinterName: 'Lab Printer', ConfirmQueueClear: true });
    assert.equal(okClear.status, 'ok');

    const reportPath = hw.exportPrinterReport({ rows: [{ name: 'Lab Printer' }] }, { pingOk: true });
    assert.ok(fs.existsSync(reportPath));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
