const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');

const REPO_ROOT = path.resolve(__dirname, '..');
const PS_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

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

function runPsCommand(command) {
  return spawnSync(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
}

test('manifest validates all 4 Module C storage entries and integrity passes', () => {
  const engine = makeEngine(REPO_ROOT);
  const manifest = engine.loadActions();
  assert.deepEqual(manifest.errors, []);
  assert.equal(engine.integrityStatus.ok, true);

  for (const id of ['storage_space_analyzer', 'storage_disks_smart', 'storage_bitlocker', 'storage_vss']) {
    const a = manifest.actions.find((x) => x.id === id);
    assert.ok(a, `Missing ${id}`);
    assert.equal(a.category, 'storage');
  }
  const bl = manifest.actions.find((x) => x.id === 'storage_bitlocker');
  const vss = manifest.actions.find((x) => x.id === 'storage_vss');
  assert.equal(bl.supportsPreview, true);
  assert.equal(vss.supportsPreview, true);
});

test('PowerShell AST parser reports 0 syntax errors across all 4 Module C scripts', () => {
  const files = [
    'storage_space_analyzer.ps1',
    'storage_disks_smart.ps1',
    'storage_bitlocker.ps1',
    'storage_vss.ps1',
  ].map((f) => path.join(REPO_ROOT, 'scripts', f));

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

test('storage_space_analyzer reports exact bytes, counts, folder ranking, largest file, and categories', async () => {
  const engine = makeEngine(REPO_ROOT);
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-space-'));
  try {
    const dirBig = path.join(sandbox, 'Videos');
    const dirSmall = path.join(sandbox, 'Notes');
    const dirNested = path.join(dirBig, 'Nested');
    fs.mkdirSync(dirNested, { recursive: true });
    fs.mkdirSync(dirSmall, { recursive: true });

    fs.writeFileSync(path.join(dirBig, 'clip.mp4'), Buffer.alloc(100000, 0x11));
    fs.writeFileSync(path.join(dirNested, 'model.bin'), Buffer.alloc(40000, 0x22));
    fs.writeFileSync(path.join(dirSmall, 'readme.txt'), Buffer.alloc(5000, 0x33));
    fs.writeFileSync(path.join(sandbox, 'root.txt'), Buffer.alloc(1000, 0x44));

    const res = await engine.runScript('storage_space_analyzer.ps1', [
      '-RootPath', sandbox,
      '-TopFolders', '10',
      '-TopFiles', '10',
      '-MaxSeconds', '15',
    ], 30000, null, { silent: true });

    assert.equal(res.status, 'ok', res.summary);
    assert.equal(res.data.totalBytes, 146000);
    assert.equal(res.data.totalFiles, 4);
    assert.equal(res.data.timedOut, false);
    assert.equal(res.data.folders[0].name, 'Videos');
    assert.equal(res.data.folders[0].bytes, 140000);
    assert.equal(res.data.topFiles[0].name, 'clip.mp4');
    assert.equal(res.data.topFiles[0].bytes, 100000);

    const videoCat = res.data.categories.find((c) => c.name === 'Video');
    assert.ok(videoCat && videoCat.bytes === 100000, `Unexpected Video category: ${JSON.stringify(videoCat)}`);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('storage_disks_smart returns disks and volumes without null characters in driveLetter', async () => {
  const engine = makeEngine(REPO_ROOT);
  const res = await engine.runScript('storage_disks_smart.ps1', [], 30000, null, { silent: true });
  assert.ok(['ok', 'warn', 'fail'].includes(res.status), res.summary);
  assert.ok(Array.isArray(res.data.disks) && res.data.disks.length >= 1);
  assert.ok(Array.isArray(res.data.volumes) && res.data.volumes.length >= 1);

  for (const v of res.data.volumes) {
    assert.equal(String(v.driveLetter || '').includes('\u0000'), false, 'Volume driveLetter contains null char');
  }
  for (const dk of res.data.disks) {
    assert.ok(typeof dk.number === 'number');
    assert.ok(Array.isArray(dk.partitions));
    for (const p of dk.partitions) {
      assert.equal(String(p.driveLetter || '').includes('\u0000'), false, 'Partition driveLetter contains null char');
    }
  }
});

test('storage_bitlocker Preview and Undo obey unified lifecycle contract', async () => {
  const engine = makeEngine(REPO_ROOT);
  const prev = await engine.runAction('storage_bitlocker', 'Preview', { Operation: 'Status' });
  assert.ok(['ok', 'needs_admin'].includes(prev.status), prev.summary);
  assert.ok(Array.isArray(prev.data.volumes));

  const undo = await engine.runScript('storage_bitlocker.ps1', ['-Mode', 'Undo'], 30000, null, { silent: true });
  assert.equal(undo.status, 'unsupported');
});

test('storage_vss live List works, blocks traversal, and Browse/Restore succeed in isolated test snapshot', async () => {
  const engine = makeEngine(REPO_ROOT);
  const liveList = await engine.runAction('storage_vss', 'Preview', { Operation: 'List' });
  assert.ok(['ok', 'needs_admin'].includes(liveList.status), liveList.summary);

  const snapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit_vss_test_'));
  const destDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-vss-dest-'));
  try {
    const subDir = path.join(snapDir, 'Docs');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(subDir, 'report.txt'), 'original-backup-data', 'utf8');

    const traversal = await engine.runAction('storage_vss', 'Preview', {
      Operation: 'Browse',
      SubPath: '..\\..\\Windows',
      TestSnapshotDir: snapDir,
    });
    assert.equal(traversal.status, 'fail');
    assert.ok(traversal.summary.includes('BLOCKED'), traversal.summary);

    const browseRoot = await engine.runAction('storage_vss', 'Preview', {
      Operation: 'Browse',
      SubPath: '',
      TestSnapshotDir: snapDir,
    });
    assert.equal(browseRoot.status, 'ok', browseRoot.summary);
    assert.ok(browseRoot.data.entries.some((e) => e.name === 'Docs' && e.isDir === true));

    const restore1 = await engine.runAction('storage_vss', 'Apply', {
      Operation: 'Restore',
      SubPath: 'Docs\\report.txt',
      RestoreDest: destDir,
      TestSnapshotDir: snapDir,
    });
    assert.equal(restore1.status, 'ok', restore1.summary);
    assert.equal(fs.readFileSync(restore1.data.targetPath, 'utf8'), 'original-backup-data');

    const restore2 = await engine.runAction('storage_vss', 'Apply', {
      Operation: 'Restore',
      SubPath: 'Docs\\report.txt',
      RestoreDest: destDir,
      TestSnapshotDir: snapDir,
    });
    assert.equal(restore2.status, 'ok', restore2.summary);
    assert.notEqual(restore2.data.targetPath, restore1.data.targetPath, 'Second restore must not overwrite first file');
    assert.equal(fs.readFileSync(restore2.data.targetPath, 'utf8'), 'original-backup-data');
  } finally {
    fs.rmSync(snapDir, { recursive: true, force: true });
    fs.rmSync(destDir, { recursive: true, force: true });
  }
});

test('headless Electron CLI runs storage_disks_smart cleanly', () => {
  const electronExe = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const res = spawnSync(electronExe, ['.', '--run', 'storage_disks_smart', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
  assert.ok([0, 1].includes(res.status), `Unexpected CLI exit ${res.status}: ${res.stderr}`);
  const json = JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  assert.equal(json.id, 'storage_disks_smart');
  assert.ok(['ok', 'warn', 'fail'].includes(json.status), `${json.status}: ${json.summary} ${(json.messages || []).join(' | ')}`);
  assert.ok(Array.isArray(json.data.disks) && json.data.disks.length >= 1);
});
