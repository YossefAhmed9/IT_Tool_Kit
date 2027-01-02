'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');
const { WinPeEngine, verifyWinPeManifest } = require('../src/main/engine/winpe-engine');

const REPO_ROOT = path.resolve(__dirname, '..');
const PS_EXE = path.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
);

function makeTempDir(prefix = 'ittoolkit-m7-') {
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

function runPsScriptJson(scriptRel, scriptArgs = [], timeout = 60000) {
  const scriptPath = path.join(REPO_ROOT, 'scripts', scriptRel);
  const proc = spawnSync(
    PS_EXE,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...scriptArgs],
    {
      encoding: 'utf8',
      timeout,
      windowsHide: true,
    }
  );
  assert.equal(proc.status, 0, `${scriptRel} exited ${proc.status}: ${proc.stderr || proc.stdout}`);
  const lines = String(proc.stdout || '').split(/\r?\n/);
  let parsed = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line.startsWith('RESULT:')) {
      parsed = JSON.parse(line.slice('RESULT:'.length).trim());
      break;
    }
    if (line.startsWith('{') && line.endsWith('}')) {
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === 'object' && 'status' in obj) {
          parsed = obj;
          break;
        }
      } catch (_) {}
    }
  }
  assert.ok(parsed, `No RESULT JSON emitted by ${scriptRel}. stdout=${proc.stdout}`);
  return parsed;
}

test('M7 catalog actions exist and verifyIntegrity passes', () => {
  const dir = makeTempDir('ittoolkit-m7-cat-');
  try {
    const engine = makeIsolatedEngine(dir);
    const manifest = engine.loadActions();
    assert.deepEqual(manifest.errors, []);

    const integrity = engine.verifyIntegrity();
    assert.equal(integrity.ok, true, `Integrity check failed: ${JSON.stringify(integrity)}`);

    const builder = manifest.actions.find((a) => a.id === 'winpe_builder');
    const offline = manifest.actions.find((a) => a.id === 'winpe_offline_tools');
    assert.ok(builder, 'Missing winpe_builder in catalog/actions.json');
    assert.ok(offline, 'Missing winpe_offline_tools in catalog/actions.json');
    assert.equal(builder.category, 'recovery');
    assert.equal(builder.risk, 'destructive');
    assert.equal(builder.supportsPreview, true);
    assert.equal(builder.supportsUndo, false);
    assert.equal(offline.category, 'recovery');
    assert.equal(offline.risk, 'caution');
    assert.equal(offline.supportsPreview, true);
    assert.equal(offline.supportsUndo, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PowerShell 5.1 AST parser reports 0 syntax errors on M7 scripts', () => {
  const files = ['winpe_builder.ps1', 'winpe_offline_tools.ps1'].map((f) =>
    path.join(REPO_ROOT, 'scripts', f)
  );
  const fileList = files.map((f) => `'${f.replace(/'/g, "''")}'`).join(', ');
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
});

test('live read-only checks: winpe_builder Detect/Undo and winpe_offline_tools InspectDisksAndImages/Undo', { timeout: 120000 }, async () => {
  const dir = makeTempDir('ittoolkit-m7-live-');
  try {
    const engine = makeIsolatedEngine(dir);

    const detectRes = await engine.winpe.detectEnvironment();
    assert.equal(detectRes.status, 'ok', detectRes.summary);
    assert.equal(typeof detectRes.data.adkInstalled, 'boolean');
    assert.equal(typeof detectRes.data.winpeAddonInstalled, 'boolean');
    assert.ok(Array.isArray(detectRes.data.usbDisks));

    const builderUndo = runPsScriptJson('winpe_builder.ps1', ['-Mode', 'Undo', '-Operation', 'Detect']);
    assert.equal(builderUndo.status, 'unsupported');

    const inspectRes = await engine.winpe.runOfflineTool({
      operation: 'InspectDisksAndImages',
      mode: 'Preview',
    });
    assert.ok(['ok', 'warn'].includes(inspectRes.status), `Unexpected status: ${inspectRes.status} (${inspectRes.summary})`);
    assert.ok(Array.isArray(inspectRes.data.volumes));

    const offlineUndo = runPsScriptJson('winpe_offline_tools.ps1', ['-Mode', 'Undo', '-Operation', 'InspectDisksAndImages']);
    assert.equal(offlineUndo.status, 'unsupported');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('USB format safety guard blocks disk -1, Disk 0, and empty/mismatched confirmDeviceName in both JS and PS1', { timeout: 120000 }, async () => {
  const dir = makeTempDir('ittoolkit-m7-usb-');
  try {
    const engine = makeIsolatedEngine(dir);
    assert.ok(engine.winpe instanceof WinPeEngine);

    // JS pre-flight + delegation via WinPeEngine.createUsb
    const negJs = await engine.winpe.createUsb({
      diskNumber: -1,
      confirmDeviceName: 'SanDisk Ultra',
      mode: 'Preview',
    });
    assert.equal(negJs.status, 'fail');
    assert.equal(negJs.data.blocked, true);

    const emptyJs = await engine.winpe.createUsb({
      diskNumber: 1,
      confirmDeviceName: '   ',
      mode: 'Preview',
    });
    assert.equal(emptyJs.status, 'fail');
    assert.equal(emptyJs.data.blocked, true);

    const mismatchJs = await engine.winpe.createUsb({
      diskNumber: 1,
      confirmDeviceName: 'Wrong USB Name',
      targetFriendlyName: 'Exact USB Name',
      mode: 'Preview',
    });
    assert.equal(mismatchJs.status, 'fail');
    assert.equal(mismatchJs.data.blocked, true);

    const disk0Js = await engine.winpe.createUsb({
      diskNumber: 0,
      confirmDeviceName: 'Attempted Confirm',
      mode: 'Preview',
    });
    assert.equal(disk0Js.status, 'fail');
    assert.equal(disk0Js.data.blocked, true);

    // Direct PowerShell safety gate via winpe_builder.ps1
    const negPs = runPsScriptJson('winpe_builder.ps1', [
      '-Mode', 'Preview',
      '-Operation', 'CreateUsb',
      '-DiskNumber', '-1',
      '-ConfirmDeviceName', 'SanDisk Ultra',
    ]);
    assert.equal(negPs.status, 'fail');
    assert.equal(negPs.data.blocked, true);

    const disk0Ps = runPsScriptJson('winpe_builder.ps1', [
      '-Mode', 'Preview',
      '-Operation', 'CreateUsb',
      '-DiskNumber', '0',
      '-ConfirmDeviceName', 'Attempted Confirm',
    ]);
    assert.equal(disk0Ps.status, 'fail');
    assert.equal(disk0Ps.data.blocked, true);

    const disk0EmptyPs = runPsScriptJson('winpe_builder.ps1', [
      '-Mode', 'Preview',
      '-Operation', 'CreateUsb',
      '-DiskNumber', '0',
      '-ConfirmDeviceName', '',
    ]);
    assert.equal(disk0EmptyPs.status, 'fail');
    assert.equal(disk0EmptyPs.data.blocked, true);

    // Query Disk 0 FriendlyName if present to also test exact-name mismatch path on Disk 0
    const d0NameRes = runPsCommand('try { (Get-Disk -Number 0 -ErrorAction Stop).FriendlyName } catch { "" }');
    const disk0Name = (d0NameRes.stdout || '').trim();
    if (disk0Name) {
      const disk0ExactNamePs = runPsScriptJson('winpe_builder.ps1', [
        '-Mode', 'Preview',
        '-Operation', 'CreateUsb',
        '-DiskNumber', '0',
        '-ConfirmDeviceName', disk0Name,
      ]);
      assert.equal(disk0ExactNamePs.status, 'fail');
      assert.equal(disk0ExactNamePs.data.blocked, true);
      assert.match(disk0ExactNamePs.summary, /USB|SYSTEM|BOOT/i);
    }

    // Mismatched name guard on any existing disk (Disk 0 or higher)
    const mismatchPs = runPsScriptJson('winpe_builder.ps1', [
      '-Mode', 'Preview',
      '-Operation', 'CreateUsb',
      '-DiskNumber', '0',
      '-ConfirmDeviceName', 'DEFINITELY_NOT_REAL_DISK_NAME_XYZ',
    ]);
    assert.equal(mismatchPs.status, 'fail');
    assert.equal(mismatchPs.data.blocked, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('isolated workspace: stageWorkspace Preview -> Apply -> verifyMedia pass -> tamper mismatch', { timeout: 120000 }, async () => {
  const dir = makeTempDir('ittoolkit-m7-stage-');
  const wsDir = path.join(dir, 'winpe_ws');
  try {
    const engine = makeIsolatedEngine(dir);

    const preview = await engine.winpe.stageWorkspace({ workspaceDir: wsDir, mode: 'Preview' });
    assert.equal(preview.status, 'ok', preview.summary);
    assert.equal(preview.data.mode, 'Preview');
    assert.ok(preview.data.fileCount > 0);
    assert.equal(fs.existsSync(wsDir), false, 'Preview must not create workspace directory or files');

    const apply = await engine.winpe.stageWorkspace({ workspaceDir: wsDir, mode: 'Apply' });
    assert.equal(apply.status, 'ok', apply.summary);
    assert.equal(apply.data.mode, 'Apply');
    assert.ok(fs.existsSync(path.join(wsDir, 'winpe_manifest.json')));
    assert.ok(fs.existsSync(path.join(wsDir, 'ITToolkit', 'startnet.cmd')));

    const verifyOk = engine.winpe.verifyMedia(wsDir);
    assert.equal(verifyOk.ok, true, JSON.stringify(verifyOk));
    assert.ok(verifyOk.checkedCount > 0);
    assert.deepEqual(verifyOk.mismatches, []);
    assert.deepEqual(verifyOk.missing, []);
    assert.equal(verifyWinPeManifest(wsDir).ok, true);

    // Tamper 1 staged file and verify mismatch detection
    const startnetPath = path.join(wsDir, 'ITToolkit', 'startnet.cmd');
    fs.appendFileSync(startnetPath, '\r\nrem tampered\r\n', 'utf8');

    const verifyBad = engine.winpe.verifyMedia(wsDir);
    assert.equal(verifyBad.ok, false);
    assert.equal(verifyBad.mismatches.length, 1);
    assert.equal(verifyBad.mismatches[0].rel, 'ITToolkit/startnet.cmd');
    assert.equal(verifyBad.mismatches[0].reason, 'sha256_mismatch');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SafeDataCopy Preview blocks protected paths and computes exact counts/bytes without copying', { timeout: 120000 }, async () => {
  const dir = makeTempDir('ittoolkit-m7-copy-');
  const srcDir = path.join(dir, 'source');
  const nestedDir = path.join(srcDir, 'nested');
  const dstDir = path.join(dir, 'dest');
  try {
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'alpha.bin'), Buffer.alloc(1234, 0x41));
    fs.writeFileSync(path.join(nestedDir, 'beta.txt'), Buffer.alloc(4321, 0x42));

    const engine = makeIsolatedEngine(dir);

    const protectedRes = await engine.winpe.runOfflineTool({
      operation: 'SafeDataCopy',
      mode: 'Preview',
      sourcePath: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'),
      destPath: dstDir,
    });
    assert.equal(protectedRes.status, 'fail');
    assert.equal(protectedRes.data.blocked, true);

    const previewRes = await engine.winpe.runOfflineTool({
      operation: 'SafeDataCopy',
      mode: 'Preview',
      sourcePath: srcDir,
      destPath: dstDir,
    });
    assert.equal(previewRes.status, 'ok', previewRes.summary);
    assert.equal(previewRes.data.mode, 'Preview');
    assert.equal(previewRes.data.fileCount, 2);
    assert.equal(previewRes.data.totalBytes, 5555);
    assert.equal(fs.existsSync(dstDir), false, 'Preview must not create destination or copy files');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('docs/WINPE_RECOVERY_GUIDE.md exists and src/renderer/screens/recovery.js passes syntax/tab checks', () => {
  const guidePath = path.join(REPO_ROOT, 'docs', 'WINPE_RECOVERY_GUIDE.md');
  assert.ok(fs.existsSync(guidePath), 'docs/WINPE_RECOVERY_GUIDE.md must exist');
  const guideStat = fs.statSync(guidePath);
  assert.ok(guideStat.size > 0, 'docs/WINPE_RECOVERY_GUIDE.md must be non-empty');

  const screenPath = path.join(REPO_ROOT, 'src', 'renderer', 'screens', 'recovery.js');
  const check = spawnSync(process.execPath, ['-c', screenPath], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  assert.equal(check.status, 0, check.stderr || check.stdout);

  const src = fs.readFileSync(screenPath, 'utf8');
  assert.match(src, /id:\s*['"]builder['"]/);
  assert.match(src, /id:\s*['"]offline_tools['"]/);
});
