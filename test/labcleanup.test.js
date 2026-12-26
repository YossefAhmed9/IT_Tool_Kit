const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');

const REPO_ROOT = path.resolve(__dirname, '..');
const PS_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const LABCLEANUP_DIR = path.join(REPO_ROOT, 'scripts', 'labcleanup');
const COMMON_PS1 = path.join(LABCLEANUP_DIR, 'labcleanup_common.ps1');
const RUNNER_PS1 = path.join(LABCLEANUP_DIR, 'labcleanup_startup_runner.ps1');

function makeRepoEngine() {
  const prevCwd = process.cwd();
  process.chdir(REPO_ROOT);
  try {
    return new ToolkitEngine({
      isPackaged: false,
      execPath: process.execPath,
      resourcesPath: REPO_ROOT,
    });
  } finally {
    process.chdir(prevCwd);
  }
}

function runPsCommand(command) {
  return spawnSync(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
}

function psSingleQuote(str) {
  return `'${String(str).replace(/'/g, "''")}'`;
}

function writeNonEmptyFile(filePath, content = 'img-bytes') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

test('cleanup_tasks.json defines 8 ordered tasks with gpu_restart last and integrity passes', () => {
  const engine = makeRepoEngine();
  const tasks = engine.loadCleanupTasks();
  assert.equal(tasks.length, 8);
  const sorted = [...tasks].sort((a, b) => (a.order || 0) - (b.order || 0));
  for (let i = 0; i < sorted.length; i++) {
    assert.equal(sorted[i].order, i + 1, `Expected order ${i + 1} at index ${i}`);
    const fullScript = path.join(REPO_ROOT, sorted[i].script);
    assert.equal(fs.existsSync(fullScript), true, `Missing script: ${fullScript}`);
  }
  assert.equal(sorted[7].id, 'gpu_restart');
  assert.equal(engine.verifyIntegrity().ok, true);
});

test('PowerShell AST parser reports 0 syntax errors across all scripts/labcleanup/*.ps1', () => {
  const files = fs.readdirSync(LABCLEANUP_DIR).filter((f) => f.endsWith('.ps1')).map((f) => path.join(LABCLEANUP_DIR, f));
  assert.ok(files.length >= 9, `Expected >= 9 .ps1 files in scripts/labcleanup, found ${files.length}`);

  const fileListExpr = files.map(psSingleQuote).join(',');
  const ps = `
    $files = @(${fileListExpr})
    $errs = @()
    foreach ($f in $files) {
      $tokens = $null
      $parseErrs = $null
      [void][System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$tokens, [ref]$parseErrs)
      foreach ($e in $parseErrs) {
        $errs += ($f + ':' + $e.Extent.StartLineNumber + ': ' + $e.Message)
      }
    }
    if ($errs.Count -gt 0) {
      Write-Output ($errs -join [Environment]::NewLine)
      exit 1
    }
    Write-Output "OK:$($files.Count)"
  `;
  const r = runPsCommand(ps);
  assert.equal(r.status, 0, `AST parse errors:\n${r.stdout}\n${r.stderr}`);
  assert.ok(r.stdout.includes(`OK:${files.length}`));
});

test('Resolve-LabImageSource covers campus, default Windows fallback, 4K fallback, external precedence, and none', () => {
  const sandbox = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-img-')));
  try {
    const tkRoot = path.join(sandbox, 'tk');
    const extRoot = path.join(sandbox, 'ext');
    const webRoot = path.join(sandbox, 'web');
    const emptyWebRoot = path.join(sandbox, 'empty_web');
    const web4kOnly = path.join(sandbox, 'web4k');

    const img0 = path.join(webRoot, 'Wallpaper', 'Windows', 'img0.jpg');
    const img4k = path.join(web4kOnly, '4K', 'Wallpaper', 'Windows', 'img0_3840x2160.jpg');
    const tkWall = path.join(tkRoot, 'assets', 'campus', 'wallpaper.jpg');
    const extWall = path.join(extRoot, 'assets', 'campus', 'wallpaper.jpg');

    fs.mkdirSync(emptyWebRoot, { recursive: true });
    writeNonEmptyFile(img0, 'default-img0');
    writeNonEmptyFile(img4k, 'default-4k');
    writeNonEmptyFile(tkWall, 'tk-campus');
    writeNonEmptyFile(extWall, 'ext-campus');

    const emptyTk = path.join(sandbox, 'empty_tk');
    fs.mkdirSync(emptyTk, { recursive: true });

    const ps = `
      . ${psSingleQuote(COMMON_PS1)}
      $res = [ordered]@{
        campusTk     = Resolve-LabImageSource -Kind 'wallpaper' -ToolkitRoot ${psSingleQuote(tkRoot)} -ExternalRoot '' -WindowsWebRoot ${psSingleQuote(webRoot)}
        extPrecedence = Resolve-LabImageSource -Kind 'wallpaper' -ToolkitRoot ${psSingleQuote(tkRoot)} -ExternalRoot ${psSingleQuote(extRoot)} -WindowsWebRoot ${psSingleQuote(webRoot)}
        wallFallback = Resolve-LabImageSource -Kind 'wallpaper' -ToolkitRoot ${psSingleQuote(emptyTk)} -ExternalRoot '' -WindowsWebRoot ${psSingleQuote(webRoot)}
        lockFallback = Resolve-LabImageSource -Kind 'lockscreen' -ToolkitRoot ${psSingleQuote(emptyTk)} -ExternalRoot '' -WindowsWebRoot ${psSingleQuote(webRoot)}
        fallback4k   = Resolve-LabImageSource -Kind 'wallpaper' -ToolkitRoot ${psSingleQuote(emptyTk)} -ExternalRoot '' -WindowsWebRoot ${psSingleQuote(web4kOnly)}
        noneFound    = Resolve-LabImageSource -Kind 'wallpaper' -ToolkitRoot ${psSingleQuote(emptyTk)} -ExternalRoot '' -WindowsWebRoot ${psSingleQuote(emptyWebRoot)}
      }
      $res | ConvertTo-Json -Compress -Depth 4
    `;
    const r = runPsCommand(ps);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());

    assert.equal(out.campusTk.found, true);
    assert.equal(out.campusTk.source, 'campus');
    assert.equal(out.campusTk.isFallback, false);
    assert.equal(path.resolve(out.campusTk.path), path.resolve(tkWall));

    assert.equal(out.extPrecedence.found, true);
    assert.equal(out.extPrecedence.source, 'campus');
    assert.equal(out.extPrecedence.isFallback, false);
    assert.equal(path.resolve(out.extPrecedence.path), path.resolve(extWall));

    assert.equal(out.wallFallback.found, true);
    assert.equal(out.wallFallback.source, 'windows_default');
    assert.equal(out.wallFallback.isFallback, true);
    assert.equal(path.resolve(out.wallFallback.path), path.resolve(img0));

    assert.equal(out.lockFallback.found, true);
    assert.equal(out.lockFallback.source, 'windows_default');
    assert.equal(out.lockFallback.isFallback, true);
    assert.equal(path.resolve(out.lockFallback.path), path.resolve(img0));

    assert.equal(out.fallback4k.found, true);
    assert.equal(out.fallback4k.source, 'windows_default');
    assert.equal(out.fallback4k.isFallback, true);
    assert.equal(path.resolve(out.fallback4k.path), path.resolve(img4k));

    assert.equal(out.noneFound.found, false);
    assert.equal(out.noneFound.source, 'none');
    assert.equal(out.noneFound.isFallback, true);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('Get-LabDisplayAdapters returns at least one physical adapter and excludes remote/mirror drivers', () => {
  const ps = `
    . ${psSingleQuote(COMMON_PS1)}
    $adapters = @(Get-LabDisplayAdapters)
    $adapters | ConvertTo-Json -Compress -Depth 3
  `;
  const r = runPsCommand(ps);
  assert.equal(r.status, 0, r.stderr);
  const raw = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
  const adapters = Array.isArray(raw) ? raw : [raw];
  assert.ok(adapters.length >= 1, 'Expected at least 1 physical display adapter');
  for (const a of adapters) {
    assert.ok(a.instanceId, 'Adapter missing instanceId');
    assert.ok(!/Remote Display|RDPUDD|Mirror|Indirect Display/i.test(a.friendlyName), `Virtual adapter leaked: ${a.friendlyName}`);
    assert.ok(!/^(SWD\\|ROOT\\RDP)/i.test(a.instanceId), `Virtual instanceId leaked: ${a.instanceId}`);
  }
});

test('labcleanup_startup_runner.ps1 seeds default wallpapers, moves stray desktop items, preserves allowlist, and writes startup.log', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-runner-'));
  try {
    const dataDir = path.join(sandbox, 'data');
    const fakeWeb = path.join(sandbox, 'web');
    const fakeDesktop = path.join(sandbox, 'desktop');
    const img0 = path.join(fakeWeb, 'Wallpaper', 'Windows', 'img0.jpg');
    writeNonEmptyFile(img0, 'fake-windows-default-wallpaper');
    writeNonEmptyFile(path.join(dataDir, 'cleanup_allowed_items.json'), JSON.stringify({
      allowedNames: ['desktop.ini', 'keep_me.lnk'],
    }));
    writeNonEmptyFile(path.join(fakeDesktop, 'desktop.ini'), '[Shell]');
    writeNonEmptyFile(path.join(fakeDesktop, 'keep_me.lnk'), 'shortcut');
    writeNonEmptyFile(path.join(fakeDesktop, 'stray_note.txt'), 'remove me');

    const r = spawnSync(PS_EXE, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', RUNNER_PS1,
      '-DataDir', dataDir,
      '-WindowsWebRoot', fakeWeb,
      '-DesktopPathsOverride', fakeDesktop,
      '-SkipRegistry', '-SkipPowerCfg', '-SkipExplorer', '-SkipGpuRestart',
    ], {
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
    });
    assert.equal(r.status, 0, r.stderr);

    const wallOut = path.join(dataDir, 'wallpaper.jpg');
    const lockOut = path.join(dataDir, 'lockscreen.jpg');
    assert.equal(fs.readFileSync(wallOut, 'utf8'), 'fake-windows-default-wallpaper');
    assert.equal(fs.readFileSync(lockOut, 'utf8'), 'fake-windows-default-wallpaper');

    assert.equal(fs.existsSync(path.join(fakeDesktop, 'desktop.ini')), true);
    assert.equal(fs.existsSync(path.join(fakeDesktop, 'keep_me.lnk')), true);
    assert.equal(fs.existsSync(path.join(fakeDesktop, 'stray_note.txt')), false);

    const recycleRoot = path.join(dataDir, 'Recycle');
    const dayDirs = fs.readdirSync(recycleRoot);
    assert.equal(dayDirs.length, 1);
    const recycledFiles = fs.readdirSync(path.join(recycleRoot, dayDirs[0]));
    assert.ok(recycledFiles.some((f) => f.endsWith('_stray_note.txt')), `Expected recycled stray_note.txt in ${recycledFiles}`);

    const logText = fs.readFileSync(path.join(dataDir, 'startup.log'), 'utf8');
    assert.ok(logText.includes('Seeded missing wallpaper.jpg from default Windows wallpaper'));
    assert.ok(logText.includes('Seeded missing lockscreen.jpg from default Windows wallpaper'));
    assert.ok(logText.includes('Desktop cleanup complete: moved 1 item(s)'));
    assert.ok(logText.includes('=== LabCleanup startup runner end (ok) ==='));
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('cleanup_wallpaper, cleanup_lockscreen, cleanup_startup_task, and cleanup_gpu_restart Check mode emit valid RESULT JSON', async () => {
  const engine = makeRepoEngine();
  const scripts = [
    'labcleanup/cleanup_wallpaper.ps1',
    'labcleanup/cleanup_lockscreen.ps1',
    'labcleanup/cleanup_startup_task.ps1',
    'labcleanup/cleanup_gpu_restart.ps1',
  ];
  for (const script of scripts) {
    const res = await engine.runScript(script, ['-Mode', 'Check'], 30000, null, { silent: true });
    assert.ok(['ok', 'needs_admin'].includes(res.status), `${script} unexpected status ${res.status}: ${res.summary}`);
    assert.ok(Array.isArray(res.messages), `${script} messages must be array`);
  }
});

test('renderer index.html and app.js default Lab Policy task count to 8', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'app.js'), 'utf8');

  assert.equal(html.includes('0/7'), false);
  assert.equal(html.includes('0/8'), true);
  assert.equal(html.includes('0/8 PERMANENT'), true);

  assert.equal(appJs.includes('|| 7'), false);
  assert.equal(appJs.includes('|| 8'), true);
  assert.equal(appJs.includes('WINDOWS DEFAULT'), true);
});
