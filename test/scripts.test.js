const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');

const REPO_ROOT = path.resolve(__dirname, '..');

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

test('sys_status, sys_identity, sys_metrics return valid contract JSON', async () => {
  const engine = makeRepoEngine();
  const [st, id, met] = await Promise.all([
    engine.runScript('sys_status.ps1', [], 30000, null, { silent: true }),
    engine.runScript('sys_identity.ps1', [], 30000, null, { silent: true }),
    engine.runScript('sys_metrics.ps1', [], 30000, null, { silent: true }),
  ]);

  assert.equal(st.status, 'ok');
  assert.equal(typeof st.data.isAdmin, 'boolean');
  assert.equal(typeof st.data.internetUp, 'boolean');
  assert.equal(typeof st.data.pendingReboot, 'boolean');
  assert.ok(Array.isArray(st.messages));

  assert.equal(id.status, 'ok');
  assert.ok(id.data.pcName);
  assert.ok(Array.isArray(id.messages));

  assert.equal(met.status, 'ok');
  assert.equal(typeof met.data.cpuPct, 'number');
  assert.equal(typeof met.data.ramPct, 'number');
  assert.ok(Array.isArray(met.data.drives));
});

test('all 11 diagnostic scripts obey contract and always return messages arrays', async () => {
  const engine = makeRepoEngine();
  const diagScripts = [
    'diag_hardware.ps1',
    'diag_storage.ps1',
    'diag_memory.ps1',
    'diag_drivers.ps1',
    'diag_windows.ps1',
    'diag_events.ps1',
    'diag_startup.ps1',
    'diag_security.ps1',
    'diag_network.ps1',
    'diag_peripherals.ps1',
    'diag_lab.ps1',
  ];

  let totalTests = 0;
  for (const script of diagScripts) {
    const res = await engine.runScript(script, [], 60000, null, { silent: true });
    assert.equal(res.status, 'ok', `${script} failed: ${res.summary}`);
    assert.ok(Array.isArray(res.messages), `${script} messages not array`);
    assert.ok(Array.isArray(res.data.tests), `${script} data.tests not array`);
    for (const t of res.data.tests) {
      totalTests++;
      assert.ok(t.id, `${script} test missing id`);
      assert.ok(Array.isArray(t.messages), `${script}/${t.id} messages not array`);
      assert.ok(['ok', 'warn', 'fail', 'error', 'unsupported', 'needs_admin'].includes(t.status), `Bad status ${t.status} on ${t.id}`);
    }
  }
  assert.ok(totalTests >= 29, `Expected >= 29 diagnostic tests (excluding st_speed), got ${totalTests}`);
});

test('AI Lab scripts sanitize null bytes, exclude WindowsApps alias, and list envs', async () => {
  const engine = makeRepoEngine();
  const [gpu, py, llm, virt, envList] = await Promise.all([
    engine.runScript('ai_gpu.ps1', [], 30000, null, { silent: true }),
    engine.runScript('ai_python.ps1', [], 30000, null, { silent: true }),
    engine.runScript('ai_llm.ps1', [], 30000, null, { silent: true }),
    engine.runScript('ai_virt.ps1', [], 30000, null, { silent: true }),
    engine.runScript('ai_env_list.ps1', [], 30000, null, { silent: true }),
  ]);

  assert.ok(['ok', 'warn', 'unsupported', 'fail'].includes(gpu.status));
  assert.equal(py.status, 'ok');
  for (const inst of py.data.installs || []) {
    assert.ok(!String(inst.path).toLowerCase().includes('\\microsoft\\windowsapps\\'), `WindowsApps alias leaked: ${inst.path}`);
  }
  assert.ok(['ok', 'warn'].includes(llm.status));
  assert.equal(virt.status, 'ok');
  assert.ok(!String(virt.data.wslStatus || '').includes('\u0000'), 'wslStatus contains null byte');
  assert.ok(!String(virt.data.wslDistros || '').includes('\u0000'), 'wslDistros contains null byte');
  assert.equal(envList.status, 'ok');
  assert.equal(envList.data.envs.length, 5);
});

test('inv_health runs generic checks cleanly on a temp test exe', async () => {
  const engine = makeRepoEngine();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-health-'));
  const fakeExe = path.join(tmpDir, 'fakeapp.exe');
  fs.writeFileSync(fakeExe, 'stub');
  try {
    const okRes = await engine.runScript('inv_health.ps1', [
      '-AppId', 'nonexistent_generic_test',
      '-InstallLocation', tmpDir,
      '-DisplayIcon', `${fakeExe},0`,
    ], 30000, null, { silent: true });
    assert.equal(okRes.status, 'ok');
    assert.equal(okRes.data.health, 'HEALTHY');
    assert.ok(Array.isArray(okRes.data.checks));
    assert.equal(okRes.data.checks.length, 3);

    fs.unlinkSync(fakeExe);
    const brokenRes = await engine.runScript('inv_health.ps1', [
      '-AppId', 'nonexistent_generic_test',
      '-InstallLocation', tmpDir,
      '-DisplayIcon', `${fakeExe},0`,
    ], 30000, null, { silent: true });
    assert.equal(brokenRes.data.health, 'BROKEN');
    assert.ok(brokenRes.data.checks.some((c) => c.type === 'exeExists' && c.status === 'FAIL'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('install_run rejects missing file and empty Args cleanly without PS error', async () => {
  const engine = makeRepoEngine();
  const res = await engine.runScript('install_run.ps1', [
    '-Method', 'offline',
    '-Scope', 'user',
    '-File', path.join(os.tmpdir(), 'does_not_exist_12345.exe'),
  ], 30000, null, { silent: true });
  assert.equal(res.status, 'fail');
  assert.ok(res.messages.some((m) => m.includes('FILE MISSING')));
});
