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
  for (const key of [
    'windows_update', 'ms_catalog', 'intel', 'amd', 'dell', 'hp', 'lenovo',
    'github', 'github_api', 'github_raw', 'github_cdn',
    'techpowerup', 'majorgeeks', 'station_drivers', 'sourceforge',
  ]) {
    assert.equal(typeof sourcesTest.data.endpoints[key], 'boolean', `Missing boolean endpoint ${key}`);
  }
  assert.equal(typeof sourcesTest.data.officialReachable, 'boolean');
  assert.equal(typeof sourcesTest.data.mirrorReachable, 'boolean');
  assert.equal(typeof sourcesTest.data.githubReachable, 'boolean');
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

test('repair_gpu_drivers.ps1 Preview returns mirrorLinks, githubTools, detects .cab packs, and handles GitHub repo DriverSource', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-gpu-cab-'));
  try {
    fs.mkdirSync(path.join(sandbox, 'drivers', 'intel'), { recursive: true });
    fs.writeFileSync(path.join(sandbox, 'drivers', 'intel', 'sample.cab'), 'cab-stub');

    const engine = makeEngine(REPO_ROOT);
    const res = await engine.runScript('repair_gpu_drivers.ps1', [
      '-Mode', 'Preview',
      '-DriversRoot', sandbox,
      '-DriverSource', 'https://github.com/lostindark/DriverStoreExplorer',
    ], 60000, null, { silent: true });

    assert.ok(['ok', 'warn'].includes(res.status), res.summary);
    assert.equal(res.data.offlineCabCounts.intel, 1);
    assert.equal(res.data.hasOfflineDrivers, true);
    assert.ok(Array.isArray(res.data.mirrorLinks) && res.data.mirrorLinks.length >= 3);
    assert.ok(Array.isArray(res.data.githubTools) && res.data.githubTools.length === 4);

    const mirrorUrls = res.data.mirrorLinks.map((m) => m.url).join('\n');
    assert.ok(mirrorUrls.includes('techpowerup.com'));
    assert.ok(mirrorUrls.includes('majorgeeks.com'));
    assert.ok(mirrorUrls.includes('station-drivers.com'));
    assert.ok(mirrorUrls.includes('sourceforge.net'));

    const ghUrls = res.data.githubTools.map((g) => g.url).join('\n');
    assert.ok(ghUrls.includes('OpenDriverUpdater/OpenDriverUpdater'));
    assert.ok(ghUrls.includes('lostindark/DriverStoreExplorer'));
    assert.ok(ghUrls.includes('HawaiiBeach/TinyNvidiaUpdateChecker'));
    assert.ok(ghUrls.includes('GSDragoon/RadeonSoftwareSlimmer'));
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('catalog/apps.json loads cleanly with all 4 GitHub driver tools under Drivers', () => {
  const engine = makeEngine(REPO_ROOT);
  const cat = engine.loadCatalog();
  assert.deepEqual(cat.errors, {});
  const ids = [
    'open_driver_updater',
    'driver_store_explorer',
    'tiny_nvidia_updater',
    'radeon_software_slimmer',
  ];
  for (const id of ids) {
    const app = cat.apps.find((a) => a.id === id);
    assert.ok(app, `Missing GitHub driver tool in catalog: ${id}`);
    assert.equal(app.category, 'Drivers');
    assert.equal(app.installers[0].method, 'url');
    assert.ok(app.installers[0].url.startsWith('https://github.com/'));
  }
});

test('install_run.ps1 extracts .zip and stages --copy-portable .exe cleanly for -Method url', async () => {
  const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-inst-url-'));
  try {
    const zipSrcDir = path.join(sandbox, 'zip_src');
    const zipFile = path.join(sandbox, 'tool.zip');
    const zipDest = path.join(sandbox, 'zip_out');
    fs.mkdirSync(zipSrcDir, { recursive: true });
    fs.writeFileSync(path.join(zipSrcDir, 'hello.txt'), 'zip-ok');

    const comp = spawnSync(psExe, [
      '-NoProfile', '-NonInteractive', '-Command',
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${zipSrcDir}', '${zipFile}')`,
    ], { encoding: 'utf8', windowsHide: true });
    assert.equal(comp.status, 0, comp.stderr);

    const engine = makeEngine(REPO_ROOT);
    const zipRes = await engine.runScript('install_run.ps1', [
      '-Method', 'url', '-Scope', 'user', '-File', zipFile, '-Dest', zipDest, '-AppId', 'ziptest',
    ], 30000, null, { silent: true });
    assert.equal(zipRes.status, 'ok', `${zipRes.summary}: ${(zipRes.messages || []).join(' | ')}`);
    assert.equal(fs.readFileSync(path.join(zipDest, 'hello.txt'), 'utf8'), 'zip-ok');

    const exeFile = path.join(sandbox, 'tinytest_MyTool.exe');
    const exeDest = path.join(sandbox, 'exe_out');
    fs.writeFileSync(exeFile, 'exe-stub');
    const exeRes = await engine.runScript('install_run.ps1', [
      '-Method', 'url', '-Scope', 'user', '-File', exeFile, '-Args', '--copy-portable', '-Dest', exeDest, '-AppId', 'tinytest',
    ], 30000, null, { silent: true });
    assert.equal(exeRes.status, 'ok', `${exeRes.summary}: ${(exeRes.messages || []).join(' | ')}`);
    assert.equal(fs.readFileSync(path.join(exeDest, 'MyTool.exe'), 'utf8'), 'exe-stub');
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('PowerShell AST parser reports 0 syntax errors on modified driver/installer scripts and integrity passes', () => {
  const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const files = ['diag_drivers.ps1', 'repair_gpu_drivers.ps1', 'install_run.ps1'].map((f) => path.join(REPO_ROOT, 'scripts', f));
  const listExpr = files.map((f) => `'${f.replace(/'/g, "''")}'`).join(',');
  const ps = `
    $errs = @()
    foreach ($f in @(${listExpr})) {
      $t = $null; $pe = $null
      [void][System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$t, [ref]$pe)
      foreach ($e in $pe) { $errs += ($f + ':' + $e.Extent.StartLineNumber + ': ' + $e.Message) }
    }
    if ($errs.Count -gt 0) { Write-Output ($errs -join [Environment]::NewLine); exit 1 }
    Write-Output 'OK'
  `;
  const r = spawnSync(psExe, ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const engine = makeEngine(REPO_ROOT);
  assert.equal(engine.verifyIntegrity().ok, true);
});
