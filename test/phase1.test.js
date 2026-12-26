const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');

const REPO_ROOT = path.resolve(__dirname, '..');
const PS_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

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

function runPsScript(relScript, args = [], extraEnv = {}) {
  const full = path.join(REPO_ROOT, 'scripts', relScript);
  const r = spawnSync(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', full, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
    timeout: 60000,
    windowsHide: true,
  });
  const lines = (r.stdout || '').split(/\r?\n/);
  const resultLine = lines.find((l) => l.startsWith('RESULT:'));
  assert.ok(resultLine, `${relScript} produced no RESULT line (stderr=${r.stderr})`);
  return JSON.parse(resultLine.slice('RESULT:'.length));
}

const CLEANUP_IDS = [
  'clean_temp',
  'clean_wu_cache',
  'clean_delivery_opt',
  'clean_thumbs_icons',
  'clean_wer_dumps',
  'clean_browsers',
  'clean_app_caches',
  'clean_recycle',
  'clean_old_profiles',
  'clean_winold',
  'clean_dism',
];

const RESET_IDS = [
  'reset_spooler',
  'reset_audio',
  'reset_store_cache',
  'reset_icon_search',
  'reset_gpo',
  'reset_office_repair',
  'reset_browser',
];

test('actions.json contains all 11 cleanup actions and 7 new reset actions with Preview enabled', () => {
  const engine = makeRepoEngine();
  const manifest = engine.loadActions();
  assert.deepEqual(manifest.errors, []);

  for (const id of CLEANUP_IDS) {
    const a = manifest.actions.find((x) => x.id === id);
    assert.ok(a, `Missing cleanup action: ${id}`);
    assert.equal(a.category, 'cleanup');
    assert.equal(a.supportsPreview, true);
  }
  for (const id of RESET_IDS) {
    const a = manifest.actions.find((x) => x.id === id);
    assert.ok(a, `Missing reset action: ${id}`);
    assert.equal(a.category, 'repair');
    assert.equal(a.supportsPreview, true);
  }
});

test('all 11 clean_*.ps1 and 7 new reset_*.ps1 Preview modes obey unified lifecycle contract', async () => {
  const engine = makeRepoEngine();
  for (const id of [...CLEANUP_IDS, ...RESET_IDS]) {
    const res = await engine.runAction(id, 'Preview');
    assert.ok(['ok', 'warn', 'needs_admin', 'unsupported'].includes(res.status), `${id} unexpected status ${res.status}: ${res.summary}`);
    assert.ok(Array.isArray(res.changed), `${id} changed is not an array`);
    assert.ok(res.risk, `${id} missing risk field`);
    if (id.startsWith('clean_')) {
      assert.equal(typeof res.bytesFreed, 'number', `${id} missing numeric bytesFreed`);
    }
  }
});

test('clean_temp refuses to touch a protected user Documents folder (negative test)', () => {
  const docsDir = path.join(os.homedir(), 'Documents');
  if (!fs.existsSync(docsDir)) return;
  const sentinel = path.join(docsDir, `ittoolkit_sentinel_${Date.now()}.tmp`);
  fs.writeFileSync(sentinel, 'DO NOT DELETE');
  const oldTime = new Date(Date.now() - 5 * 86400 * 1000);
  fs.utimesSync(sentinel, oldTime, oldTime);
  try {
    const res = runPsScript('clean_temp.ps1', ['-Mode', 'Apply'], { TEMP: docsDir, TMP: docsDir });
    assert.equal(res.status, 'fail');
    assert.ok(res.summary.includes('BLOCKED'));
    assert.equal(fs.existsSync(sentinel), true, 'Sentinel file in Documents must NOT be deleted');
  } finally {
    try { fs.unlinkSync(sentinel); } catch (_) {}
  }
});

test('clean_temp Preview and Apply report exact bytesFreed within 5% on isolated sandbox', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-clean-sandbox-'));
  try {
    const oldA = path.join(sandbox, 'old_a.tmp');
    const oldB = path.join(sandbox, 'old_b.tmp');
    const fresh = path.join(sandbox, 'fresh.tmp');
    fs.writeFileSync(oldA, Buffer.alloc(1024000, 0x41));
    fs.writeFileSync(oldB, Buffer.alloc(1024000, 0x42));
    fs.writeFileSync(fresh, Buffer.alloc(1000, 0x43));

    const threeDaysAgo = new Date(Date.now() - 3 * 86400 * 1000);
    fs.utimesSync(oldA, threeDaysAgo, threeDaysAgo);
    fs.utimesSync(oldB, threeDaysAgo, threeDaysAgo);

    const expectedBytes = 2048000;
    const prev = runPsScript('clean_temp.ps1', ['-Mode', 'Preview'], { TEMP: sandbox, TMP: sandbox, ITTOOLKIT_CLEAN_TEMP_USER_ONLY: '1' });
    assert.equal(prev.status, 'ok');
    assert.equal(prev.bytesFreed, expectedBytes);

    const app = runPsScript('clean_temp.ps1', ['-Mode', 'Apply'], { TEMP: sandbox, TMP: sandbox, ITTOOLKIT_CLEAN_TEMP_USER_ONLY: '1' });
    assert.equal(app.status, 'ok');
    const diffPct = Math.abs(app.bytesFreed - expectedBytes) / expectedBytes;
    assert.ok(diffPct <= 0.05, `bytesFreed=${app.bytesFreed} vs expected=${expectedBytes}`);
    assert.equal(fs.existsSync(oldA), false);
    assert.equal(fs.existsSync(oldB), false);
    assert.equal(fs.existsSync(fresh), true, 'Fresh file (<1 day) must be preserved');
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('unattended CLI runs clean_temp --mode Apply --json on isolated sandbox', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-cli-clean-'));
  try {
    const oldFile = path.join(sandbox, 'stale.tmp');
    fs.writeFileSync(oldFile, Buffer.alloc(524288, 0x58));
    const twoDaysAgo = new Date(Date.now() - 2 * 86400 * 1000);
    fs.utimesSync(oldFile, twoDaysAgo, twoDaysAgo);

    const electronExe = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
    const r = spawnSync(electronExe, ['.', '--run', 'clean_temp', '--mode', 'Apply', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env, TEMP: sandbox, TMP: sandbox, ITTOOLKIT_CLEAN_TEMP_USER_ONLY: '1' },
      timeout: 60000,
      windowsHide: true,
    });
    assert.equal(r.status, 0, r.stderr);
    const parsed = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
    assert.equal(parsed.id, 'clean_temp');
    assert.equal(parsed.status, 'ok');
    assert.equal(parsed.bytesFreed, 524288);
    assert.equal(fs.existsSync(oldFile), false);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
