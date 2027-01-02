'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');
const {
  IntegrationsEngine,
  validateIntegrationsCatalog,
} = require('../src/main/engine/integrations-engine');
const {
  buildReleaseManifest,
  writeReleaseManifest,
} = require('../tools/generate_release_manifest');

const REPO_ROOT = path.resolve(__dirname, '..');
const PS_EXE = path.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
);

const M9_ACTIONS = [
  'diag_crash_dumps',
  'diag_driver_store',
  'diag_events_advanced',
  'diag_ram_analysis',
];

function makeTempDir(prefix = 'ittoolkit-m9m10-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeIsolatedEngine(tempDir) {
  const prevCwd = process.cwd();
  const prevPortable = process.env.PORTABLE_EXECUTABLE_DIR;
  delete process.env.PORTABLE_EXECUTABLE_DIR;
  process.chdir(tempDir);
  try {
    return new ToolkitEngine({
      isPackaged: true,
      execPath: path.join(tempDir, 'ITToolkit.exe'),
      resourcesPath: REPO_ROOT,
    });
  } finally {
    process.chdir(prevCwd);
    if (prevPortable === undefined) delete process.env.PORTABLE_EXECUTABLE_DIR;
    else process.env.PORTABLE_EXECUTABLE_DIR = prevPortable;
  }
}

function runPsCommand(command, timeout = 30000) {
  return spawnSync(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

test('all 4 M9 actions exist in catalog/actions.json, integrity passes, and PS1 AST has 0 errors', () => {
  const dir = makeTempDir('ittoolkit-m9-cat-');
  try {
    const engine = makeIsolatedEngine(dir);
    const manifest = engine.loadActions();
    assert.deepEqual(manifest.errors, []);

    const integrity = engine.verifyIntegrity();
    assert.equal(integrity.ok, true, `Integrity failed: ${JSON.stringify(integrity)}`);

    const scriptFiles = [];
    for (const id of M9_ACTIONS) {
      const action = manifest.actions.find((a) => a.id === id);
      assert.ok(action, `Missing M9 action ${id}`);
      assert.equal(action.risk, 'safe');
      scriptFiles.push(path.join(REPO_ROOT, 'scripts', action.script));
    }

    const fileList = scriptFiles.map((f) => `'${f.replace(/'/g, "''")}'`).join(', ');
    const res = runPsCommand([
      `$files = @(${fileList})`,
      '$errors = @()',
      'foreach ($f in $files) {',
      '  $tokens = $null; $parseErrs = $null',
      '  $null = [System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$tokens, [ref]$parseErrs)',
      '  foreach ($e in $parseErrs) { $errors += "$f`:$($e.Extent.StartLineNumber): $($e.Message)" }',
      '}',
      'ConvertTo-Json -InputObject @($errors) -Compress',
    ].join('\n'));
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout.trim()), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('live read-only checks on all 4 M9 diagnostic scripts', { timeout: 120000 }, async () => {
  const dir = makeTempDir('ittoolkit-m9-live-');
  try {
    const engine = makeIsolatedEngine(dir);

    const dumps = await engine.runAction('diag_crash_dumps', 'Apply', {});
    assert.ok(['ok', 'warn'].includes(dumps.status), `diag_crash_dumps: ${dumps.status} (${dumps.summary})`);

    const driverStore = await engine.runAction('diag_driver_store', 'Apply', {});
    assert.ok(['ok', 'warn', 'unsupported'].includes(driverStore.status), `diag_driver_store: ${driverStore.status} (${driverStore.summary})`);

    const events = await engine.runAction('diag_events_advanced', 'Apply', { Hours: 24, Limit: 10 });
    assert.ok(['ok', 'warn'].includes(events.status), `diag_events_advanced: ${events.status} (${events.summary})`);

    const ram = await engine.runAction('diag_ram_analysis', 'Apply', { TopCount: 10 });
    assert.ok(['ok', 'warn'].includes(ram.status), `diag_ram_analysis: ${ram.status} (${ram.summary})`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('catalog/integrations.json validates cleanly with 8 tools and required metadata', () => {
  const catalogPath = path.join(REPO_ROOT, 'catalog', 'integrations.json');
  const raw = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const validated = validateIntegrationsCatalog(raw);
  assert.equal(validated.ok, true, `Validation errors: ${JSON.stringify(validated.errors)}`);
  assert.deepEqual(validated.errors, []);
  assert.equal(validated.tools.length, 8);

  const kinds = new Set(validated.tools.map((t) => t.kind));
  assert.ok(kinds.has('builtin'), 'Expected builtin tools');
  assert.ok(kinds.has('hybrid'), 'Expected hybrid tools');
  assert.ok(kinds.has('external'), 'Expected external tools');

  for (const tool of validated.tools) {
    assert.ok(typeof tool.license === 'string' && tool.license.length > 0, `${tool.id} missing license`);
    assert.ok(typeof tool.redistributionPolicy === 'string' && tool.redistributionPolicy.length > 0, `${tool.id} missing redistributionPolicy`);
    assert.ok('sourceUrl' in tool, `${tool.id} missing sourceUrl property`);
    if (tool.kind === 'external' || tool.kind === 'hybrid') {
      assert.ok(typeof tool.sourceUrl === 'string' && tool.sourceUrl.startsWith('https://'), `${tool.id} needs https sourceUrl`);
    }
  }
});

test('IntegrationsEngine blocks unsigned exe, rejects UNC/non-.exe paths, and attaches redacted report to machine history', { timeout: 60000 }, async () => {
  const dir = makeTempDir('ittoolkit-m9-int-');
  try {
    const engine = makeIsolatedEngine(dir);
    assert.ok(engine.integrations instanceof IntegrationsEngine);

    // Create unsigned fake .exe and non-.exe files in isolated temp dir
    const fakeExe = path.join(dir, 'procexp64.exe');
    const fakeBat = path.join(dir, 'helper.bat');
    fs.writeFileSync(fakeExe, Buffer.from('MZ_FAKE_UNSIGNED_BINARY_DATA'));
    fs.writeFileSync(fakeBat, '@echo off\r\necho nope\r\n', 'utf8');

    const unsignedLaunch = await engine.integrations.launchExternal('process_explorer', fakeExe);
    assert.equal(unsignedLaunch.ok, false);
    assert.equal(unsignedLaunch.blocked, true);
    assert.equal(unsignedLaunch.launched, false);

    const uncVerify = await engine.integrations.verifyTool('process_explorer', '\\\\evil-server\\share\\procexp64.exe');
    assert.equal(uncVerify.ok, false);
    assert.equal(uncVerify.verified, false);
    assert.match(uncVerify.reason, /UNC/i);

    const nonExeVerify = await engine.integrations.verifyTool('process_explorer', fakeBat);
    assert.equal(nonExeVerify.ok, false);
    assert.equal(nonExeVerify.verified, false);
    assert.match(nonExeVerify.reason, /\.exe/i);

    // Seed an asset so attachToMachineHistory exercises real engine.assets.addMaintenanceRecord
    const machineId = 'pc_m9_test_01';
    engine.assets._saveStore({
      schemaVersion: 1,
      assets: {
        [machineId]: {
          machineId,
          computerName: 'LAB-M9-01',
          maintenanceHistory: [],
          attachedReports: [],
        },
      },
    });

    const attached = engine.integrations.attachToMachineHistory(machineId, {
      toolId: 'rammap',
      status: 'ok',
      summary: 'Key Content : SUPER_SECRET_WIFI_PW and recovery 123456-234567-345678-456789-567890-678901-789012-890123',
      data: { password: 'TOP_SECRET_PASSWORD_999', usedPct: 55 },
    });

    assert.equal(attached.ok, true);
    assert.equal(attached.maintenanceAttached, true, attached.maintenanceError);
    assert.ok(fs.existsSync(attached.reportPath));

    const savedReport = fs.readFileSync(attached.reportPath, 'utf8');
    assert.equal(savedReport.includes('SUPER_SECRET_WIFI_PW'), false, 'Wi-Fi secret must be redacted');
    assert.equal(savedReport.includes('123456-234567-345678-456789-567890-678901-789012-890123'), false, 'Recovery key must be redacted');
    assert.equal(savedReport.includes('TOP_SECRET_PASSWORD_999'), false, 'Password field must be redacted');

    const asset = engine.assets.getAsset(machineId);
    assert.ok(asset);
    assert.equal(asset.maintenanceHistory.length, 1);
    assert.equal(asset.maintenanceHistory[0].attachedReports[0].path, attached.reportPath);
    assert.ok(asset.attachedReports.some((r) => r.path === attached.reportPath));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tools/generate_release_manifest.js produces deterministic SHA-256 manifest and handles missing dist/', () => {
  const dir = makeTempDir('ittoolkit-m10-manifest-');
  try {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'catalog'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'test-pkg', version: '9.9.9' }), 'utf8');
    fs.writeFileSync(path.join(dir, 'integrity.json'), '{"ok":true}\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'src', 'b.js'), 'module.exports = 2;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'module.exports = 1;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'scripts', 'check.ps1'), 'Write-Output "ok"\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'catalog', 'actions.json'), '{"actions":[]}\n', 'utf8');

    // No dist/ folder exists -> handled cleanly with empty artifacts
    const m1 = buildReleaseManifest(dir);
    const m2 = buildReleaseManifest(dir);
    assert.equal(m1.version, '9.9.9');
    assert.deepEqual(m1.artifacts, []);
    assert.equal(m1.fileCount, 6);
    assert.deepEqual(m1.files, m2.files);
    assert.deepEqual(Object.keys(m1.files), Object.keys(m2.files));

    const expectedHash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(dir, 'src', 'a.js')))
      .digest('hex')
      .toLowerCase();
    assert.equal(m1.files['src/a.js'].sha256, expectedHash);

    const outPath = path.join(dir, 'out', 'release_manifest.json');
    const written = writeReleaseManifest(dir, outPath);
    assert.equal(written.outPath, outPath);
    assert.equal(written.fileCount, 6);
    assert.equal(written.artifactCount, 0);
    assert.ok(fs.existsSync(outPath));
    const parsedOut = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    assert.deepEqual(parsedOut.files, m1.files);
    assert.deepEqual(parsedOut.artifacts, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('all 4 M10 docs exist and are non-empty, and src/renderer/screens/advanced_diag.js passes node -c', () => {
  const docs = [
    'WINDOWS_COMPATIBILITY.md',
    'DATA_PRIVACY_RETENTION.md',
    'THIRD_PARTY_LICENSES.md',
    'TROUBLESHOOTING_SECURITY_RECOVERY.md',
  ];
  for (const name of docs) {
    const full = path.join(REPO_ROOT, 'docs', name);
    assert.ok(fs.existsSync(full), `Missing docs/${name}`);
    assert.ok(fs.statSync(full).size > 0, `docs/${name} must be non-empty`);
  }

  const screenPath = path.join(REPO_ROOT, 'src', 'renderer', 'screens', 'advanced_diag.js');
  const check = spawnSync(process.execPath, ['-c', screenPath], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  assert.equal(check.status, 0, check.stderr || check.stdout);
});
