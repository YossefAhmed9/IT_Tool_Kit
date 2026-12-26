const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeEngine(dir) {
  const prevCwd = process.cwd();
  process.chdir(dir);
  try {
    return new ToolkitEngine({
      isPackaged: false,
      execPath: process.execPath,
      resourcesPath: dir,
    });
  } finally {
    process.chdir(prevCwd);
  }
}

test('manifest validates repair_gpu_drivers and updated diag_drivers', () => {
  const engine = makeEngine(REPO_ROOT);
  const manifest = engine.loadActions();
  assert.deepEqual(manifest.errors, []);

  const repair = manifest.actions.find((a) => a.id === 'repair_gpu_drivers');
  assert.ok(repair, 'Missing repair_gpu_drivers action');
  assert.equal(repair.category, 'repair');
  assert.equal(repair.needsAdmin, true);
  assert.equal(repair.supportsPreview, true);

  const diag = manifest.actions.find((a) => a.id === 'diag_drivers');
  assert.ok(diag, 'Missing diag_drivers action');
  assert.equal(diag.category, 'diagnose');
  assert.ok(diag.tags.includes('intel'));
  assert.ok(diag.tags.includes('amd'));
});

test('diag_drivers.ps1 returns all 5 tests including Intel/AMD vendor, resolution, and campus sources', async () => {
  const engine = makeEngine(REPO_ROOT);
  const res = await engine.runScript('diag_drivers.ps1', [], 60000, null, { silent: true });
  assert.equal(res.status, 'ok', res.summary);
  assert.ok(Array.isArray(res.data.tests));
  assert.equal(res.data.tests.length, 5);

  const expectedIds = ['drv_problem', 'drv_gpu_vendors', 'drv_display_res', 'drv_gpu', 'drv_sources'];
  const validStatuses = new Set(['ok', 'warn', 'fail', 'error', 'unsupported', 'needs_admin']);
  for (const id of expectedIds) {
    const t = res.data.tests.find((x) => x.id === id);
    assert.ok(t, `Missing test ${id}`);
    assert.ok(Array.isArray(t.messages), `${id} messages must be an array`);
    assert.ok(validStatuses.has(t.status), `Invalid status ${t.status} on ${id}`);
  }

  const vendorTest = res.data.tests.find((x) => x.id === 'drv_gpu_vendors');
  assert.ok(Array.isArray(vendorTest.data.adapters) && vendorTest.data.adapters.length >= 1, 'Expected at least 1 GPU adapter');
  for (const a of vendorTest.data.adapters) {
    assert.ok(a.vendor, 'Adapter missing vendor');
    assert.ok(a.pciId !== undefined, 'Adapter missing pciId field');
    assert.ok(a.state, 'Adapter missing state');
  }

  const sourcesTest = res.data.tests.find((x) => x.id === 'drv_sources');
  for (const key of ['windows_update', 'ms_catalog', 'intel', 'amd', 'dell', 'hp', 'lenovo']) {
    assert.equal(typeof sourcesTest.data.endpoints[key], 'boolean', `Missing boolean endpoint ${key}`);
  }
});

test('repair_gpu_drivers.ps1 Preview and Undo obey unified lifecycle contract', async () => {
  const engine = makeEngine(REPO_ROOT);
  const prev = await engine.runAction('repair_gpu_drivers', 'Preview');
  assert.ok(['ok', 'warn'].includes(prev.status), `Unexpected status ${prev.status}: ${prev.summary}`);
  assert.ok(Array.isArray(prev.changed));
  assert.equal(prev.bytesFreed, 0);
  assert.equal(prev.risk, 'caution');
  assert.equal(prev.needsAdmin, true);
  assert.ok(Array.isArray(prev.data.adapters));
  assert.equal(typeof prev.data.offlineInfCounts, 'object');

  const undo = await engine.runScript('repair_gpu_drivers.ps1', ['-Mode', 'Undo'], 30000, null, { silent: true });
  assert.equal(undo.status, 'unsupported');
});

test('repair_gpu_drivers.ps1 Preview detects offline Intel and AMD .inf driver packs', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-gpu-drv-'));
  try {
    fs.mkdirSync(path.join(sandbox, 'drivers', 'intel'), { recursive: true });
    fs.mkdirSync(path.join(sandbox, 'drivers', 'amd'), { recursive: true });
    fs.writeFileSync(path.join(sandbox, 'drivers', 'intel', 'igdlh64.inf'), '[Version]\n');
    fs.writeFileSync(path.join(sandbox, 'drivers', 'amd', 'u038.inf'), '[Version]\n');

    const engine = makeEngine(REPO_ROOT);
    const res = await engine.runScript('repair_gpu_drivers.ps1', ['-Mode', 'Preview', '-DriversRoot', sandbox], 60000, null, { silent: true });
    assert.ok(['ok', 'warn'].includes(res.status), res.summary);
    assert.equal(res.data.offlineInfCounts.intel, 1);
    assert.equal(res.data.offlineInfCounts.amd, 1);
    assert.equal(res.data.hasOfflineDrivers, true);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('repair_gpu_drivers.ps1 Preview detects custom Campus DriverSource folder and forwards setting', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-gpu-campus-'));
  const engine = makeEngine(REPO_ROOT);
  const prevSource = engine.settings.driverSourcePath || '';
  try {
    fs.mkdirSync(path.join(sandbox, 'intel'), { recursive: true });
    fs.mkdirSync(path.join(sandbox, 'amd'), { recursive: true });
    fs.writeFileSync(path.join(sandbox, 'intel', 'igdlh64.inf'), '[Version]\n');
    fs.writeFileSync(path.join(sandbox, 'amd', 'u038.inf'), '[Version]\n');

    const directRes = await engine.runScript('repair_gpu_drivers.ps1', ['-Mode', 'Preview', '-DriverSource', sandbox], 60000, null, { silent: true });
    assert.ok(['ok', 'warn'].includes(directRes.status), directRes.summary);
    assert.equal(directRes.data.offlineInfCounts.intel, 1);
    assert.equal(directRes.data.offlineInfCounts.amd, 1);
    assert.equal(directRes.data.campusSourceReachable, true);

    engine.saveSettings({ driverSourcePath: sandbox });
    const fwdRes = await engine.runAction('repair_gpu_drivers', 'Preview');
    assert.ok(['ok', 'warn'].includes(fwdRes.status), fwdRes.summary);
    assert.equal(fwdRes.data.driverSource, sandbox);
    assert.equal(fwdRes.data.offlineInfCounts.intel, 1);
  } finally {
    engine.saveSettings({ driverSourcePath: prevSource });
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('headless Electron CLI runs diag_drivers and repair_gpu_drivers Preview cleanly', () => {
  const electronExe = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const runCli = (args) => spawnSync(electronExe, ['.', ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });

  const diagRes = runCli(['--run', 'diag_drivers', '--json']);
  assert.equal(diagRes.status, 0, diagRes.stderr);
  const diagJson = JSON.parse(diagRes.stdout.trim().split(/\r?\n/).pop());
  assert.equal(diagJson.id, 'diag_drivers');
  assert.equal(diagJson.status, 'ok');

  const prevRes = runCli(['--run', 'repair_gpu_drivers', '--mode', 'Preview', '--json']);
  assert.equal(prevRes.status, 0, prevRes.stderr);
  const prevJson = JSON.parse(prevRes.stdout.trim().split(/\r?\n/).pop());
  assert.equal(prevJson.id, 'repair_gpu_drivers');
  assert.ok(Array.isArray(prevJson.changed) && prevJson.changed.length >= 1);
});
