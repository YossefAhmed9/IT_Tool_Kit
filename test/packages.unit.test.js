'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PackageEngine } = require('../src/main/engine/package-engine');

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-pkg-'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'cache', 'packages'), { recursive: true });
  return dir;
}

test('PackageEngine adapters, third-party warning, exclusions, pins, and opt-in schedule', () => {
  const dir = makeTempDir();
  try {
    const pkg = new PackageEngine({
      writableRoot: dir,
      settings: { offlineMode: false },
      loadCatalog: () => ({ apps: [], presets: [{ id: 'base', name: 'Base', apps: ['git'] }], userPresets: [] }),
      lastInventory: [{ name: 'Git', version: '2.45', wingetId: 'Git.Git' }],
      runAction: async () => ({ status: 'ok', data: { rows: [] } }),
    });

    const adapters = pkg.listAdapters();
    assert.equal(adapters.length, 4);
    assert.equal(adapters.find((a) => a.id === 'local').enabled, true);
    assert.equal(adapters.find((a) => a.id === 'chocolatey').enabled, false);
    assert.ok(adapters.find((a) => a.id === 'winget').thirdPartyWarning.includes('third-party'));

    const p0 = pkg.getPolicy();
    assert.equal(p0.schedule.autoInstallOptIn, false);

    pkg.setExclusion('Git.Git', true);
    pkg.setPin('7zip.7zip', '24.08');
    pkg.setSchedule({ checkEnabled: true, intervalHours: 12, autoInstallOptIn: false });

    const p1 = pkg.getPolicy();
    assert.deepEqual(p1.excludedIds, ['Git.Git']);
    assert.equal(p1.pinnedVersions['7zip.7zip'], '24.08');
    assert.equal(p1.schedule.checkEnabled, true);
    assert.equal(p1.schedule.autoInstallOptIn, false);

    const exported = pkg.exportPackageList();
    pkg.setExclusion('Git.Git', false);
    const imp = pkg.importPackageList(exported);
    assert.equal(imp.packageCount, 1);
    assert.ok(imp.policy.excludedIds.includes('Git.Git'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PackageEngine checkUpdates, offline mode, bulkUpdate outcomes, and cache management', async () => {
  const dir = makeTempDir();
  try {
    fs.writeFileSync(path.join(dir, 'cache', 'packages', 'demo.exe'), '12345');
    const pkg = new PackageEngine({
      writableRoot: dir,
      settings: { offlineMode: false },
      loadCatalog: () => ({
        apps: [{ id: 'sevenzip', detect: { wingetId: '7zip.7zip' }, installers: [{ method: 'offline', sha256: 'abc' }] }],
        presets: [],
        userPresets: [],
      }),
      runAction: async (actionId, _mode, params) => {
        if (params.Operation === 'CheckUpdates') {
          return {
            status: 'ok',
            data: {
              rows: [
                { id: '7zip.7zip', name: '7-Zip', installedVersion: '23.01', availableVersion: '24.08', source: 'winget' },
                { id: 'Foo.Bar', name: 'Foo', installedVersion: '1.0', availableVersion: '2.0', source: 'winget' },
              ],
            },
          };
        }
        return {
          status: params.PackageId === 'Foo.Bar' ? 'fail' : 'ok',
          summary: `updated ${params.PackageId}`,
          durationMs: 50,
          data: { exitCode: params.PackageId === 'Foo.Bar' ? 1 : 3010, restartRequired: params.PackageId === '7zip.7zip' },
        };
      },
    });

    const off = await pkg.checkUpdates({ online: false });
    assert.equal(off.offline, true);
    assert.equal(off.updates.length, 0);

    const on = await pkg.checkUpdates({ online: true });
    assert.equal(on.updates.length, 2);
    assert.equal(on.updates[0].trustState, 'Verified');
    assert.equal(on.updates[1].trustState, 'Unknown');

    pkg.setExclusion('Foo.Bar', true);
    const bulk = await pkg.bulkUpdate(on.updates, { online: true });
    assert.equal(bulk.succeeded, 1);
    assert.equal(bulk.skipped, 1);
    assert.equal(bulk.restartRequired, true);

    assert.equal(pkg.getCacheInfo().files, 1);
    assert.equal(pkg.clearCache().removed, 1);
    assert.equal(pkg.getCacheInfo().files, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
