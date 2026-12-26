const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine, validateActionsManifest } = require('../src/main/engine');
const { parseCliArgs, mapResultToExitCode } = require('../src/main/cli');
const { writeIntegrityManifest } = require('../tools/generate_integrity');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempToolkit() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-p0-'));
  fs.mkdirSync(path.join(dir, 'catalog'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'config', 'state'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
  return dir;
}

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

test('catalog/actions.json validates cleanly with all actions and 0 errors', () => {
  const engine = makeEngine(REPO_ROOT);
  const manifest = engine.loadActions();
  assert.deepEqual(manifest.errors, []);
  assert.ok(manifest.actions.length >= 36);
  const repairs = manifest.actions.filter((a) => a.category === 'repair');
  assert.ok(repairs.length >= 14);
  const cleanups = manifest.actions.filter((a) => a.category === 'cleanup');
  assert.equal(cleanups.length, 11);
  const netReset = manifest.actions.find((a) => a.id === 'net_reset');
  const wuReset = manifest.actions.find((a) => a.id === 'wu_reset');
  assert.equal(netReset.script, 'reset_net.ps1');
  assert.equal(netReset.supportsPreview, true);
  assert.equal(wuReset.script, 'reset_wu.ps1');
  assert.equal(wuReset.supportsPreview, true);
  assert.equal(wuReset.supportsUndo, true);
});

test('validateActionsManifest catches duplicate id, missing script, bad category and bad risk', () => {
  const dir = makeTempToolkit();
  try {
    const scriptsDir = path.join(dir, 'scripts');
    fs.writeFileSync(path.join(scriptsDir, 'ok.ps1'), '');

    const res = validateActionsManifest({
      schemaVersion: 1,
      actions: [
        { id: 'a1', name: 'A1', category: 'repair', risk: 'safe', script: 'ok.ps1' },
        { id: 'a1', name: 'Dup', category: 'repair', risk: 'safe', script: 'ok.ps1' },
        { id: 'a2', name: 'BadCat', category: 'nope', risk: 'safe', script: 'ok.ps1' },
        { id: 'a3', name: 'BadRisk', category: 'repair', risk: 'extreme', script: 'ok.ps1' },
        { id: 'a4', name: 'NoScript', category: 'repair', risk: 'safe', script: 'missing.ps1' },
      ],
    }, scriptsDir);

    assert.equal(res.actions.length, 1);
    assert.equal(res.errors.length, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migrated net_reset and wu_reset Preview modes follow unified lifecycle contract', async () => {
  const engine = makeEngine(REPO_ROOT);
  const netPrev = await engine.runAction('net_reset', 'Preview');
  assert.equal(netPrev.status, 'ok');
  assert.equal(netPrev.risk, 'caution');
  assert.equal(netPrev.needsAdmin, true);
  assert.ok(Array.isArray(netPrev.changed) && netPrev.changed.length >= 3);
  assert.equal(typeof netPrev.bytesFreed, 'number');

  const wuPrev = await engine.runAction('wu_reset', 'Preview');
  assert.equal(wuPrev.status, 'ok');
  assert.equal(wuPrev.risk, 'caution');
  assert.equal(wuPrev.needsAdmin, true);
  assert.ok(Array.isArray(wuPrev.changed) && wuPrev.changed.length >= 3);
  assert.equal(typeof wuPrev.bytesFreed, 'number');
});

test('integrity verification detects tamper, blocks Apply, allows Preview/safe, and regenerates', async () => {
  const dir = makeTempToolkit();
  try {
    const commonDir = path.join(dir, 'scripts', 'common');
    fs.mkdirSync(commonDir, { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'common', 'common.ps1'), path.join(commonDir, 'common.ps1'));
    const scriptPath = path.join(dir, 'scripts', 'demo_action.ps1');
    fs.writeFileSync(scriptPath, [
      "param([string]$Mode = 'Preview')",
      '. (Join-Path $PSScriptRoot "common\\common.ps1")',
      "Write-Result -Id 'demo' -Status 'ok' -Summary \"mode=$Mode\" -Changed @() -BytesFreed 0 -Risk 'caution' -NeedsAdmin $false",
      'exit 0',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'catalog', 'actions.json'), JSON.stringify({
      schemaVersion: 1,
      actions: [{
        id: 'demo',
        name: 'Demo',
        description: 'Demo action',
        category: 'repair',
        script: 'demo_action.ps1',
        risk: 'caution',
        needsAdmin: false,
        supportsPreview: true,
        supportsUndo: false,
        params: [],
        estimatedSeconds: 1,
        tags: ['demo'],
      }],
    }));
    writeIntegrityManifest(dir);

    const engine = makeEngine(dir);
    assert.equal(engine.integrityStatus.ok, true);

    // Tamper with script
    fs.appendFileSync(scriptPath, '\n# tampered\n');
    const badStatus = engine.verifyIntegrity();
    assert.equal(badStatus.ok, false);
    assert.ok(badStatus.mismatches.includes('scripts/demo_action.ps1'));

    // Apply must be blocked and audited
    const blocked = await engine.runAction('demo', 'Apply');
    assert.equal(blocked.status, 'fail');
    assert.equal(blocked.data.integrityBlocked, true);

    // Preview must still work
    const prev = await engine.runAction('demo', 'Preview');
    assert.equal(prev.status, 'ok');

    // Audit journal must contain both entries
    const journal = engine.readAuditJournal();
    assert.ok(journal.some((e) => e.actionId === 'demo' && e.mode === 'Apply' && e.status === 'fail'));
    assert.ok(journal.some((e) => e.actionId === 'demo' && e.mode === 'Preview' && e.status === 'ok'));

    // Regenerate restores ok state
    const regen = engine.regenerateIntegrity();
    assert.equal(regen.ok, true);
    const allowed = await engine.runAction('demo', 'Apply');
    assert.equal(allowed.status, 'ok');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseCliArgs and mapResultToExitCode handle all CLI flags and exit codes', () => {
  assert.equal(parseCliArgs(['electron.exe', '.'], false).isCli, false);

  const listP = parseCliArgs(['ITToolkit.exe', '--list'], true);
  assert.equal(listP.isCli, true);
  assert.equal(listP.command, 'list');

  const runP = parseCliArgs(['electron.exe', '.', '--run', 'clean_temp', '--mode', 'Preview', '--param', 'days=30', '--json', '--silent'], false);
  assert.equal(runP.isCli, true);
  assert.equal(runP.command, 'run');
  assert.equal(runP.actionId, 'clean_temp');
  assert.equal(runP.mode, 'Preview');
  assert.deepEqual(runP.params, { days: '30' });
  assert.equal(runP.json, true);
  assert.equal(runP.silent, true);

  assert.ok(parseCliArgs(['ITToolkit.exe', '--run', 'x', '--mode', 'Bogus'], true).error);
  assert.ok(parseCliArgs(['ITToolkit.exe', '--run'], true).error);

  assert.equal(mapResultToExitCode({ status: 'ok' }), 0);
  assert.equal(mapResultToExitCode({ status: 'warn' }), 0);
  assert.equal(mapResultToExitCode({ status: 'fail' }), 1);
  assert.equal(mapResultToExitCode({ status: 'error' }), 1);
  assert.equal(mapResultToExitCode({ status: 'needs_admin' }), 2);
  assert.equal(mapResultToExitCode({ status: 'error', data: { badArgs: true } }), 3);
});

test('headless Electron CLI --list, --run diag_network, --run net_reset Preview, and unknown action', () => {
  const electronExe = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const runElectronCli = (cliArgs) => spawnSync(electronExe, ['.', ...cliArgs], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });

  const listRes = runElectronCli(['--list']);
  assert.equal(listRes.status, 0, listRes.stderr);
  const listJson = JSON.parse(listRes.stdout.trim().split(/\r?\n/).pop());
  assert.equal(listJson.schemaVersion, 1);
  assert.ok(listJson.actions.length >= 25);

  const diagRes = runElectronCli(['--run', 'diag_network', '--json']);
  assert.equal(diagRes.status, 0, diagRes.stderr);
  const diagJson = JSON.parse(diagRes.stdout.trim().split(/\r?\n/).pop());
  assert.equal(diagJson.id, 'diag_network');
  assert.equal(diagJson.status, 'ok');

  const prevRes = runElectronCli(['--run', 'net_reset', '--mode', 'Preview', '--json']);
  assert.equal(prevRes.status, 0, prevRes.stderr);
  const prevJson = JSON.parse(prevRes.stdout.trim().split(/\r?\n/).pop());
  assert.equal(prevJson.id, 'net_reset');
  assert.equal(prevJson.status, 'ok');
  assert.ok(Array.isArray(prevJson.changed) && prevJson.changed.length >= 3);

  const badRes = runElectronCli(['--run', 'nonexistent_action', '--json']);
  assert.equal(badRes.status, 3);
});
