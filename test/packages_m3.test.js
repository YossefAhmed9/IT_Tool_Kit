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
  PackageEngine,
  THIRD_PARTY_SAFETY_WARNING,
} = require('../src/main/engine/package-engine');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'ittoolkit-m3-') {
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

function assertPsAstValid(scriptNames) {
  const psPath = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const scriptsDir = path.join(REPO_ROOT, 'scripts');
  const quoted = scriptNames.map((n) => `'${path.join(scriptsDir, n).replace(/'/g, "''")}'`).join(',');
  const astCheck = [
    "$ErrorActionPreference = 'Stop'",
    `$paths = @(${quoted})`,
    '$errors = @()',
    'foreach ($p in $paths) {',
    '  $tok = $null; $err = $null',
    '  [void][System.Management.Automation.Language.Parser]::ParseFile($p, [ref]$tok, [ref]$err)',
    '  if ($err -and $err.Count -gt 0) {',
    '    foreach ($e in $err) { $errors += "$([System.IO.Path]::GetFileName($p)):$($e.Extent.StartLineNumber): $($e.Message)" }',
    '  }',
    '}',
    'if ($errors.Count -gt 0) { $errors -join "`n" | Write-Error; exit 1 }',
    'Write-Output "OK:$($paths.Count)"',
  ].join('; ');

  const res = spawnSync(psPath, ['-NoProfile', '-NonInteractive', '-Command', astCheck], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.ok(res.stdout.includes(`OK:${scriptNames.length}`), `Unexpected AST output: ${res.stdout}`);
}

test('M3 catalog/baselines.json, actions.json boolArg flags, and integrity manifest', () => {
  const dir = makeTempDir('ittoolkit-m3-cat-');
  try {
    const baselinesRaw = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'catalog', 'baselines.json'), 'utf8')
    );
    const appsRaw = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'catalog', 'apps.json'), 'utf8')
    );
    const appIds = new Set((appsRaw.apps || []).map((a) => a.id));

    assert.equal(baselinesRaw.schemaVersion, 1);
    assert.ok(Array.isArray(baselinesRaw.baselines));
    assert.equal(baselinesRaw.baselines.length, 5);
    for (const b of baselinesRaw.baselines) {
      assert.ok(b.id && b.name && b.version, 'baseline must have id, name, version');
      assert.ok(Array.isArray(b.apps) && b.apps.length > 0, `${b.id} must have apps`);
      for (const item of b.apps) {
        assert.ok(appIds.has(item.appId), `Baseline ${b.id} references unknown appId "${item.appId}"`);
      }
    }

    const engine = makeIsolatedEngine(dir);
    const manifest = engine.loadActions();
    assert.deepEqual(manifest.errors, []);
    const byId = new Map(manifest.actions.map((a) => [a.id, a]));

    const wg = byId.get('pkg_winget');
    const sch = byId.get('pkg_schedule');
    assert.ok(wg, 'pkg_winget must exist in catalog/actions.json');
    assert.ok(sch, 'pkg_schedule must exist in catalog/actions.json');

    const wgSilent = (wg.params || []).find((p) => p.name === 'Silent');
    const wgDl = (wg.params || []).find((p) => p.name === 'DownloadOnly');
    const schAuto = (sch.params || []).find((p) => p.name === 'AutoInstall');
    assert.equal(wgSilent && wgSilent.boolArg, true);
    assert.equal(wgDl && wgDl.boolArg, true);
    assert.equal(schAuto && schAuto.boolArg, true);
    assert.equal(schAuto && schAuto.default, false);

    assert.equal(engine.verifyIntegrity().ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M3 scripts pkg_winget.ps1 and pkg_schedule.ps1 pass Windows PowerShell 5.1 AST check', () => {
  assertPsAstValid(['pkg_winget.ps1', 'pkg_schedule.ps1']);
});

test('M3 live read-only checks for pkg_winget and pkg_schedule including boolArg env-splat binding', { timeout: 60000 }, async () => {
  const dir = makeTempDir('ittoolkit-m3-live-');
  try {
    const engine = makeIsolatedEngine(dir);

    const detect = await engine.runAction('pkg_winget', 'Apply', { Operation: 'DetectSources' });
    assert.equal(detect.status, 'ok', detect.summary);
    assert.ok(Array.isArray(detect.data.sources));
    const sourceIds = detect.data.sources.map((s) => s.id);
    assert.ok(sourceIds.includes('winget'));
    assert.ok(sourceIds.includes('choco'));
    assert.ok(sourceIds.includes('scoop'));

    // runAction enforces supportsUndo: false; invoking the script directly returns unsupported
    const wgUndoAction = await engine.runAction('pkg_winget', 'Undo', { Operation: 'Upgrade', PackageId: '7zip.7zip' });
    assert.equal(wgUndoAction.status, 'error');
    assert.equal(wgUndoAction.data.badArgs, true);
    const wgUndoScript = await engine.runScript('pkg_winget.ps1', [
      '-Mode', 'Undo', '-Operation', 'Upgrade', '-PackageId', '7zip.7zip',
    ]);
    assert.equal(wgUndoScript.status, 'unsupported');

    const wgBadPkg = await engine.runAction('pkg_winget', 'Apply', {
      Operation: 'Upgrade',
      PackageId: 'bad pkg;whoami',
    });
    assert.equal(wgBadPkg.status, 'error');
    assert.equal(wgBadPkg.data.badArgs, true);

    const schStatus = await engine.runAction('pkg_schedule', 'Apply', {
      Operation: 'Status',
      TaskName: 'ITToolkit_TestNonexistent_M3',
    });
    assert.equal(schStatus.status, 'ok', schStatus.summary);
    assert.equal(schStatus.data.taskName, 'ITToolkit_TestNonexistent_M3');
    assert.equal(typeof schStatus.data.enabled, 'boolean');

    // Default check-only preview (AutoInstall: false via env-splat [bool] binding)
    const schPreviewSafe = await engine.runAction('pkg_schedule', 'Preview', {
      Operation: 'Enable',
      Schedule: 'Weekly',
      AutoInstall: false,
      TaskName: 'ITToolkit_TestPreview_M3',
    });
    assert.equal(schPreviewSafe.status, 'ok', schPreviewSafe.summary);
    assert.equal(schPreviewSafe.data.autoInstall, false);
    assert.equal(schPreviewSafe.data.modeLabel, 'check only');
    assert.equal(schPreviewSafe.data.warning, '');

    // AutoInstall: true must bind as $true and emit warning
    const schPreviewAuto = await engine.runAction('pkg_schedule', 'Preview', {
      Operation: 'Enable',
      Schedule: 'Daily',
      AutoInstall: true,
      TaskName: 'ITToolkit_TestPreview_M3',
    });
    assert.equal(schPreviewAuto.status, 'warn', schPreviewAuto.summary);
    assert.equal(schPreviewAuto.data.autoInstall, true);
    assert.equal(schPreviewAuto.data.modeLabel, 'auto-install updates');
    assert.ok(String(schPreviewAuto.data.warning || '').toLowerCase().includes('autoinstall'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PackageEngine unit tests with injected wingetRunner in isolated temp dir', async () => {
  const dir = makeTempDir('ittoolkit-m3-pkg-');
  try {
    const calls = [];
    const emitted = [];
    const audits = [];
    const fakeCatalogApps = [
      {
        id: 'sevenzip',
        name: '7-Zip',
        category: 'Utilities',
        publisher: 'Igor Pavlov',
        detect: { wingetId: '7zip.7zip' },
        installers: [{ method: 'winget', wingetId: '7zip.7zip' }],
      },
      {
        id: 'notepadpp',
        name: 'Notepad++',
        category: 'Editors',
        publisher: 'Don Ho',
        detect: { wingetId: 'NotepadPlus.Other' },
        installers: [{ method: 'winget', wingetId: 'NotepadPlus.Other' }],
      },
    ];

    const stubEngine = {
      toolkitRoot: REPO_ROOT,
      writableRoot: dir,
      externalRoot: dir,
      settings: { offlineMode: false },
      lastInventory: [
        { name: '7-Zip', wingetId: '7zip.7zip', version: '23.01', publisher: 'Igor Pavlov', source: 'winget' },
      ],
      loadCatalog: () => ({ apps: fakeCatalogApps }),
      log: () => {},
      emit: (ev, payload) => emitted.push({ ev, payload }),
      appendAuditEntry: (entry) => audits.push(entry),
    };

    const wingetRunner = async (actionId, mode, params) => {
      calls.push({ actionId, mode, params });
      if (actionId === 'pkg_winget' && params.Operation === 'DetectSources') {
        return {
          status: 'ok',
          summary: 'Detected',
          data: {
            sources: [
              { id: 'winget', available: true, version: '1.8.0', path: 'C:\\winget.exe', thirdParty: false },
              { id: 'choco', available: true, version: '2.2.0', path: 'C:\\choco.exe', thirdParty: true },
              { id: 'scoop', available: false, version: '', path: '', thirdParty: true },
            ],
          },
          messages: [],
        };
      }
      if (actionId === 'pkg_winget' && params.Operation === 'ListUpdates') {
        return {
          status: 'ok',
          summary: 'Updates found',
          data: {
            packages: [
              { id: '7zip.7zip', name: '7-Zip', installedVersion: '23.01', availableVersion: '24.08', source: 'winget' },
              { id: 'Notepad++.Notepad++', name: 'Notepad++ (x64)', installedVersion: '8.5', availableVersion: '8.6', source: 'winget' },
              { id: 'Vendor.Unmatched', name: 'Totally Random Tool', installedVersion: '1.0', availableVersion: '2.0', source: 'winget' },
            ],
          },
          messages: [],
        };
      }
      if (actionId === 'pkg_winget' && params.Operation === 'Upgrade') {
        if (params.PackageId === 'Fail.Pkg') {
          return { status: 'fail', summary: 'Upgrade failed', data: { exitCode: 1603, durationMs: 25 }, messages: [] };
        }
        return {
          status: 'ok',
          summary: `Upgraded ${params.PackageId}`,
          data: {
            exitCode: 0,
            durationMs: 40,
            verified: true,
            postVersion: params.Version || '24.08',
            restartRequired: params.PackageId === 'Reboot.Pkg',
          },
          messages: [],
        };
      }
      if (actionId === 'pkg_winget' && params.Operation === 'Rollback') {
        return {
          status: 'ok',
          summary: `Rolled back ${params.PackageId} to ${params.Version}`,
          data: { exitCode: 0, durationMs: 15, verified: true, postVersion: params.Version },
          messages: [],
        };
      }
      if (actionId === 'pkg_schedule') {
        return { status: 'ok', summary: 'Schedule updated', data: { ...params }, messages: [] };
      }
      return { status: 'unsupported', summary: 'Unhandled mock', data: {}, messages: [] };
    };

    const pkg = new PackageEngine(stubEngine, { wingetRunner });

    // 1. listSources (Local + WinGet + optional Choco/Scoop carrying third-party warnings)
    const sources = await pkg.listSources();
    assert.equal(sources.length, 4);
    const bySourceId = new Map(sources.map((s) => [s.id, s]));
    assert.equal(bySourceId.get('local').thirdParty, false);
    assert.equal(bySourceId.get('winget').available, true);
    assert.equal(bySourceId.get('winget').thirdParty, false);
    assert.equal(bySourceId.get('choco').thirdParty, true);
    assert.equal(bySourceId.get('choco').warning, THIRD_PARTY_SAFETY_WARNING);
    assert.equal(bySourceId.get('choco').enabled, false);
    assert.equal(bySourceId.get('scoop').thirdParty, true);
    assert.equal(bySourceId.get('scoop').warning, THIRD_PARTY_SAFETY_WARNING);

    // 2. scanUpdates match confidence + offlineMode
    const onlineScan = await pkg.scanUpdates({ offlineMode: false });
    assert.equal(onlineScan.offline, false);
    assert.equal(onlineScan.sourceStatus, 'ok');
    assert.equal(onlineScan.updates.length, 3);
    const updMap = new Map(onlineScan.updates.map((u) => [u.id, u]));
    assert.equal(updMap.get('7zip.7zip').matchConfidence, 'High');
    assert.equal(updMap.get('Notepad++.Notepad++').matchConfidence, 'Medium');
    assert.equal(updMap.get('Vendor.Unmatched').matchConfidence, 'None');

    const callCountBeforeOffline = calls.length;
    const offlineScan = await pkg.scanUpdates({ offlineMode: true });
    assert.equal(offlineScan.offline, true);
    assert.equal(offlineScan.sourceStatus, 'offline');
    assert.equal(offlineScan.updates.length, 0);
    assert.ok(offlineScan.warnings.length > 0);
    assert.equal(calls.length, callCountBeforeOffline, 'offlineMode must skip remote runner calls');

    // 3. Policy exclusions/pins + Rollback requires explicit version
    pkg.savePolicy({
      excludedIds: ['Excluded.App'],
      pinnedVersions: { 'Pinned.App': '1.2.3' },
    });

    const excludedRes = await pkg.applyOperation({ packageId: 'Excluded.App', operation: 'Upgrade', mode: 'Apply' });
    assert.equal(excludedRes.status, 'skipped');
    assert.equal(excludedRes.blockedByPolicy, true);

    const pinnedRes = await pkg.applyOperation({
      packageId: 'Pinned.App',
      operation: 'Upgrade',
      version: '2.0.0',
      mode: 'Apply',
    });
    assert.equal(pinnedRes.status, 'skipped');
    assert.equal(pinnedRes.blockedByPolicy, true);

    const rollbackNoVer = await pkg.applyOperation({ packageId: '7zip.7zip', operation: 'Rollback', mode: 'Apply' });
    assert.equal(rollbackNoVer.status, 'error');
    assert.equal(rollbackNoVer.data.badArgs, true);

    const rollbackOk = await pkg.applyOperation({
      packageId: '7zip.7zip',
      operation: 'Rollback',
      version: '23.01',
      mode: 'Apply',
    });
    assert.equal(rollbackOk.status, 'ok');
    assert.equal(rollbackOk.postVersion, '23.01');

    // Third-party disabled by policy
    const chocoBlocked = await pkg.applyOperation({
      packageId: 'some.pkg',
      operation: 'Install',
      source: 'choco',
    });
    assert.equal(chocoBlocked.status, 'unsupported');
    assert.equal(chocoBlocked.warning, THIRD_PARTY_SAFETY_WARNING);

    // 4. bulkUpdate per-package outcomes & progress events
    emitted.length = 0;
    const bulk = await pkg.bulkUpdate([
      { packageId: '7zip.7zip' },
      { packageId: 'Excluded.App' },
      { packageId: 'Fail.Pkg' },
      { packageId: 'Reboot.Pkg' },
    ]);
    assert.equal(bulk.done, 2);
    assert.equal(bulk.failed, 1);
    assert.equal(bulk.skipped, 1);
    assert.equal(bulk.restartRequired, true);
    assert.deepEqual(bulk.restartPackages, ['Reboot.Pkg']);
    assert.equal(bulk.items.length, 4);
    assert.ok(audits.length >= 2);
    const progEvents = emitted.filter((e) => e.ev === 'progress' && e.payload.source === 'packages');
    assert.ok(progEvents.length >= 4);
    assert.equal(progEvents[progEvents.length - 1].payload.percent, 100);
    assert.ok(emitted.some((e) => e.ev === 'install:update'));

    // 5. exportPackageList / importPackageList roundtrip & malformed / __proto__ rejection
    const exported = pkg.exportPackageList({
      packages: [{ id: '7zip.7zip', name: '7-Zip', version: '24.08', source: 'winget' }],
    });
    assert.equal(exported.schemaVersion, 1);
    assert.equal(exported.packages.length, 1);

    const badJson = pkg.importPackageList('{not valid json');
    assert.equal(badJson.ok, false);

    const badSchema = pkg.importPackageList(JSON.stringify({ schemaVersion: 99, packages: [] }));
    assert.equal(badSchema.ok, false);

    const protoAttack = pkg.importPackageList(
      '{"schemaVersion":1,"policy":{"__proto__":{"polluted":true}},"packages":[]}'
    );
    assert.equal(protoAttack.ok, false);
    assert.ok(String(protoAttack.error).includes('__proto__'));
    assert.equal(({}).polluted, undefined);

    const imported = pkg.importPackageList(JSON.stringify({
      schemaVersion: 1,
      policy: { excludedIds: ['Imported.Excluded'], pinnedVersions: { 'Imported.Pin': '3.0.0' } },
      packages: [{ id: 'Extra.Pkg', name: 'Extra', version: '1.0', source: 'winget', excluded: true }],
    }));
    assert.equal(imported.ok, true);
    assert.equal(imported.importedPackages, 1);
    const nextPolicy = pkg.getPolicy();
    assert.ok(nextPolicy.excludedIds.includes('Imported.Excluded'));
    assert.ok(nextPolicy.excludedIds.includes('Extra.Pkg'));
    assert.equal(nextPolicy.pinnedVersions['Imported.Pin'], '3.0.0');

    // 6. getCacheSummary SHA-256 verification & tamper detection
    const cacheDir = pkg.cacheDir;
    fs.mkdirSync(cacheDir, { recursive: true });
    const cachedFile = path.join(cacheDir, '7zip.msi');
    const originalContent = Buffer.from('installer-payload-v1');
    fs.writeFileSync(cachedFile, originalContent);
    const validSha = crypto.createHash('sha256').update(originalContent).digest('hex');

    fs.writeFileSync(
      pkg.cacheIndexPath,
      JSON.stringify({
        schemaVersion: 1,
        entries: [
          {
            packageId: '7zip.7zip',
            version: '24.08',
            source: 'winget',
            fileName: '7zip.msi',
            relativePath: '7zip.msi',
            bytes: originalContent.length,
            sha256: validSha,
          },
          {
            packageId: 'Evil.Escape',
            version: '1.0',
            source: 'winget',
            fileName: 'evil.msi',
            relativePath: '../escape.msi',
            bytes: 10,
            sha256: validSha,
          },
        ],
      }),
      'utf8'
    );

    const cacheOk = await pkg.getCacheSummary();
    assert.equal(cacheOk.entries.length, 2);
    const goodEntry = cacheOk.entries.find((e) => e.packageId === '7zip.7zip');
    const travEntry = cacheOk.entries.find((e) => e.packageId === 'Evil.Escape');
    assert.equal(goodEntry.exists, true);
    assert.equal(goodEntry.hashValid, true);
    assert.equal(goodEntry.trustState, 'Verified');
    assert.equal(travEntry.trustState, 'Invalid');
    assert.equal(travEntry.hashValid, false);

    // Tamper the cached file on disk -> hashValid must become false and trustState Invalid
    fs.writeFileSync(cachedFile, Buffer.from('tampered-payload!'));
    const cacheTampered = await pkg.getCacheSummary();
    const tamperedEntry = cacheTampered.entries.find((e) => e.packageId === '7zip.7zip');
    assert.equal(tamperedEntry.exists, true);
    assert.equal(tamperedEntry.hashValid, false);
    assert.equal(tamperedEntry.trustState, 'Invalid');

    // 7. setSchedule defaults AutoInstall to false
    calls.length = 0;
    const schedDefault = await pkg.setSchedule({ operation: 'Enable', schedule: 'Weekly', mode: 'Preview' });
    assert.equal(schedDefault.status, 'ok');
    const schedCall = calls.find((c) => c.actionId === 'pkg_schedule');
    assert.ok(schedCall);
    assert.equal(schedCall.params.AutoInstall, false);
    assert.equal(schedCall.params.Schedule, 'Weekly');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('src/renderer/screens/updates.js passes node -c and contains all 4 data-pkg-tab IDs', () => {
  const screenPath = path.join(REPO_ROOT, 'src', 'renderer', 'screens', 'updates.js');
  const check = spawnSync(process.execPath, ['-c', screenPath], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  assert.equal(check.status, 0, check.stderr || check.stdout);

  const src = fs.readFileSync(screenPath, 'utf8');
  assert.ok(src.includes('data-pkg-tab='), 'updates.js must render data-pkg-tab attributes');
  for (const tabId of ['updates', 'sources', 'baselines', 'schedule']) {
    const re = new RegExp(`id:\\s*'${tabId}'`);
    assert.ok(re.test(src), `updates.js missing tab definition for "${tabId}"`);
  }
});
