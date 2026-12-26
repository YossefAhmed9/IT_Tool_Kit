const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');
const { writeIntegrityManifest } = require('../tools/generate_integrity');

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

function makeTempToolkit() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-internals-'));
  fs.mkdirSync(path.join(dir, 'catalog'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts', 'common'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'config', 'state'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
  fs.copyFileSync(
    path.join(REPO_ROOT, 'scripts', 'common', 'common.ps1'),
    path.join(dir, 'scripts', 'common', 'common.ps1')
  );
  return dir;
}

function runPsCommand(command) {
  return spawnSync(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
}

function killSafe(child) {
  if (!child || child.exitCode !== null) return;
  try {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  } catch (_) {}
}

function removeRegKeySafe(regPath) {
  const escaped = regPath.replace(/'/g, "''");
  runPsCommand(`if (Test-Path -LiteralPath '${escaped}') { Remove-Item -LiteralPath '${escaped}' -Recurse -Force -ErrorAction SilentlyContinue }`);
}

function waitForStdoutLine(child, expected, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for "${expected}" (stdout="${buf}")`));
    }, timeoutMs);
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.includes(expected)) {
        cleanup();
        resolve(buf);
      }
    };
    const onExit = (code) => {
      cleanup();
      reject(new Error(`Child exited early with code ${code} (stdout="${buf}")`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.stdout.removeListener('data', onData);
      child.removeListener('exit', onExit);
    };
    child.stdout.on('data', onData);
    child.on('exit', onExit);
  });
}

test('manifest validates all 5 Module A entries and integrity passes', () => {
  const engine = makeEngine(REPO_ROOT);
  const manifest = engine.loadActions();
  assert.deepEqual(manifest.errors, []);
  assert.equal(engine.integrityStatus.ok, true);

  const policyUnlock = manifest.actions.find((a) => a.id === 'internals_policy_unlock');
  assert.ok(policyUnlock, 'Missing internals_policy_unlock');
  assert.equal(policyUnlock.category, 'repair');
  assert.equal(policyUnlock.supportsPreview, true);
  assert.equal(policyUnlock.supportsUndo, true);

  for (const id of ['internals_process_control', 'internals_file_locks', 'internals_autoruns', 'internals_services']) {
    const a = manifest.actions.find((x) => x.id === id);
    assert.ok(a, `Missing ${id}`);
    assert.equal(a.category, 'internals');
    assert.equal(a.supportsPreview, true);
  }
});

test('PowerShell AST parser reports 0 syntax errors across all 6 Module A scripts', () => {
  const files = [
    'sys_processes.ps1',
    'sys_process_control.ps1',
    'sys_file_locks.ps1',
    'sys_autoruns.ps1',
    'sys_services.ps1',
    'internals_policy_unlock.ps1',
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

test('sys_processes lists current process and inspects exePath and signatureStatus', async () => {
  const engine = makeEngine(REPO_ROOT);
  const listRes = await engine.runScript('sys_processes.ps1', [], 30000, null, { silent: true });
  assert.equal(listRes.status, 'ok', listRes.summary);
  assert.ok(Array.isArray(listRes.data.processes) && listRes.data.processes.length > 0);
  const self = listRes.data.processes.find((p) => p.pid === process.pid);
  assert.ok(self, `Expected current Node PID ${process.pid} in process list`);
  assert.equal(typeof self.ramMb, 'number');

  const inspRes = await engine.runScript('sys_processes.ps1', ['-InspectPid', String(process.pid)], 30000, null, { silent: true });
  assert.equal(inspRes.status, 'ok', inspRes.summary);
  assert.ok(inspRes.data.process.exePath, 'Expected exePath on inspected process');
  assert.ok(inspRes.data.process.signatureStatus, 'Expected signatureStatus on inspected process');
});

test('sys_process_control blocks PID 4 and suspends/resumes/kills a child PowerShell process', async () => {
  const engine = makeEngine(REPO_ROOT);

  const blockKill = await engine.runAction('internals_process_control', 'Apply', {
    TargetPid: 4,
    Operation: 'Kill',
  });
  assert.equal(blockKill.status, 'fail');
  assert.ok(blockKill.summary.includes('BLOCKED'), blockKill.summary);

  const blockSuspend = await engine.runAction('internals_process_control', 'Apply', {
    TargetPid: 4,
    Operation: 'Suspend',
  });
  assert.equal(blockSuspend.status, 'fail');
  assert.ok(blockSuspend.summary.includes('BLOCKED'), blockSuspend.summary);

  const child = spawn(PS_EXE, ['-NoProfile', '-NonInteractive', '-Command', 'Write-Output READY; Start-Sleep -Seconds 60'], {
    windowsHide: true,
  });
  try {
    await waitForStdoutLine(child, 'READY');

    const suspRes = await engine.runAction('internals_process_control', 'Apply', {
      TargetPid: child.pid,
      Operation: 'Suspend',
    });
    assert.equal(suspRes.status, 'ok', `${suspRes.summary} ${(suspRes.messages || []).join(' ')}`);

    const inspSusp = await engine.runScript('sys_processes.ps1', ['-InspectPid', String(child.pid)], 30000, null, { silent: true });
    assert.equal(inspSusp.status, 'ok');
    assert.equal(inspSusp.data.process.isSuspended, true, 'Expected child process to be suspended');

    const resumeRes = await engine.runAction('internals_process_control', 'Apply', {
      TargetPid: child.pid,
      Operation: 'Resume',
    });
    assert.equal(resumeRes.status, 'ok', `${resumeRes.summary} ${(resumeRes.messages || []).join(' ')}`);

    const inspResumed = await engine.runScript('sys_processes.ps1', ['-InspectPid', String(child.pid)], 30000, null, { silent: true });
    assert.equal(inspResumed.status, 'ok');
    assert.equal(inspResumed.data.process.isSuspended, false, 'Expected child process to be resumed');

    const killRes = await engine.runAction('internals_process_control', 'Apply', {
      TargetPid: child.pid,
      Operation: 'Kill',
    });
    assert.equal(killRes.status, 'ok', killRes.summary);
  } finally {
    killSafe(child);
  }
});

test('sys_file_locks blocks Documents deletion and unlocks/deletes a live locked temp file', async () => {
  const engine = makeEngine(REPO_ROOT);

  const docsDir = path.join(os.homedir(), 'Documents');
  if (fs.existsSync(docsDir)) {
    const blocked = await engine.runAction('internals_file_locks', 'Apply', {
      TargetPath: docsDir,
      Action: 'KillAndDelete',
    });
    assert.equal(blocked.status, 'fail');
    assert.ok(blocked.summary.includes('BLOCKED'), blocked.summary);
  }

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-lock-'));
  const lockedFile = path.join(sandbox, 'held.dat');
  fs.writeFileSync(lockedFile, 'locked-content');

  const escapedFile = lockedFile.replace(/'/g, "''");
  const child = spawn(PS_EXE, [
    '-NoProfile', '-NonInteractive', '-Command',
    `$fs = [System.IO.File]::Open('${escapedFile}', [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None); Write-Output 'LOCKED'; Start-Sleep -Seconds 60; $fs.Close()`,
  ], { windowsHide: true });

  try {
    await waitForStdoutLine(child, 'LOCKED');

    const prevRes = await engine.runAction('internals_file_locks', 'Preview', {
      TargetPath: lockedFile,
      Action: 'Inspect',
    });
    assert.equal(prevRes.status, 'ok', prevRes.summary);
    assert.ok(Array.isArray(prevRes.data.lockers));
    assert.ok(
      prevRes.data.lockers.some((lk) => lk.pid === child.pid),
      `Expected locker PID ${child.pid}, got ${JSON.stringify(prevRes.data.lockers)}`
    );

    const delRes = await engine.runAction('internals_file_locks', 'Apply', {
      TargetPath: lockedFile,
      Action: 'KillAndDelete',
    });
    assert.equal(delRes.status, 'ok', `${delRes.summary} ${(delRes.messages || []).join(' ')}`);
    assert.equal(delRes.data.deleted, true);
    assert.equal(fs.existsSync(lockedFile), false);
  } finally {
    killSafe(child);
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('sys_autoruns lists live entries including Winlogon and toggles an isolated Run key', async () => {
  const engine = makeEngine(REPO_ROOT);
  const livePrev = await engine.runAction('internals_autoruns', 'Preview', { Operation: 'List' });
  assert.equal(livePrev.status, 'ok', livePrev.summary);
  assert.ok(Array.isArray(livePrev.data.items));
  assert.ok(livePrev.data.items.some((it) => it.category === 'Winlogon' && it.name === 'Shell'));

  const testKey = `HKCU:\\Software\\ITToolkit_Test_AR_${Date.now()}`;
  const backupKey = `${testKey}_ITToolkitDisabled`;
  try {
    const setup = runPsCommand(`New-Item -Path '${testKey}' -Force | Out-Null; New-ItemProperty -LiteralPath '${testKey}' -Name 'SampleApp' -Value 'C:\\Windows\\notepad.exe' -PropertyType String -Force | Out-Null`);
    assert.equal(setup.status, 0, setup.stderr);

    const list1 = await engine.runAction('internals_autoruns', 'Preview', {
      Operation: 'List',
      TestRunKeyPath: testKey,
    });
    assert.equal(list1.status, 'ok', list1.summary);
    const entry = list1.data.items.find((it) => it.name === 'SampleApp');
    assert.ok(entry && entry.enabled === true);

    const disRes = await engine.runAction('internals_autoruns', 'Apply', {
      ItemId: entry.id,
      Operation: 'Disable',
      TestRunKeyPath: testKey,
    });
    assert.equal(disRes.status, 'ok', disRes.summary);
    assert.equal(disRes.data.enabled, false);

    const list2 = await engine.runAction('internals_autoruns', 'Preview', {
      Operation: 'List',
      TestRunKeyPath: testKey,
    });
    const disabledEntry = list2.data.items.find((it) => it.name === 'SampleApp');
    assert.ok(disabledEntry && disabledEntry.enabled === false);

    const enRes = await engine.runAction('internals_autoruns', 'Apply', {
      ItemId: entry.id,
      Operation: 'Enable',
      TestRunKeyPath: testKey,
    });
    assert.equal(enRes.status, 'ok', enRes.summary);
    assert.equal(enRes.data.enabled, true);
  } finally {
    removeRegKeySafe(testKey);
    removeRegKeySafe(backupKey);
  }
});

test('sys_services lists W32Time and blocks stopping or disabling critical service RpcSs', async () => {
  const engine = makeEngine(REPO_ROOT);
  const listRes = await engine.runAction('internals_services', 'Preview', { Operation: 'List' });
  assert.equal(listRes.status, 'ok', listRes.summary);
  assert.ok(listRes.data.services.some((s) => s.name.toLowerCase() === 'w32time'));

  const stopRes = await engine.runAction('internals_services', 'Apply', {
    ServiceName: 'RpcSs',
    Operation: 'Stop',
  });
  assert.equal(stopRes.status, 'fail');
  assert.ok(stopRes.summary.includes('BLOCKED'), stopRes.summary);

  const disRes = await engine.runAction('internals_services', 'Apply', {
    ServiceName: 'RpcSs',
    Operation: 'SetDisabled',
  });
  assert.equal(disRes.status, 'fail');
  assert.ok(disRes.summary.includes('BLOCKED'), disRes.summary);
});

test('internals_policy_unlock live Preview works and isolated Preview -> Apply -> Undo round-trips exact values', async () => {
  const repoEngine = makeEngine(REPO_ROOT);
  const livePrev = await repoEngine.runAction('internals_policy_unlock', 'Preview', {});
  assert.ok(['ok', 'warn'].includes(livePrev.status), livePrev.summary);
  assert.ok(Array.isArray(livePrev.data.rules) && livePrev.data.rules.length >= 20);

  const dir = makeTempToolkit();
  const hive = `HKCU:\\Software\\ITToolkit_Test_POL_${Date.now()}`;
  try {
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'internals_policy_unlock.ps1'),
      path.join(dir, 'scripts', 'internals_policy_unlock.ps1')
    );
    fs.writeFileSync(path.join(dir, 'catalog', 'actions.json'), JSON.stringify({
      schemaVersion: 1,
      actions: [{
        id: 'internals_policy_unlock',
        name: 'Policy Unlock',
        description: 'Test',
        category: 'repair',
        script: 'internals_policy_unlock.ps1',
        risk: 'caution',
        needsAdmin: false,
        supportsPreview: true,
        supportsUndo: true,
        params: [
          { name: 'TargetIds', type: 'string', default: '', label: 'Target IDs' },
          { name: 'TestHivePrefix', type: 'string', default: '', label: 'Test Hive' },
        ],
        estimatedSeconds: 2,
        tags: ['policy'],
      }],
    }));
    writeIntegrityManifest(dir);

    const kTask = `${hive}\\HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System`;
    const kCmd = `${hive}\\HKCU\\Software\\Policies\\Microsoft\\Windows\\System`;
    const kIfeo = `${hive}\\HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\taskmgr.exe`;
    const setup = runPsCommand([
      `New-Item -Path '${kTask}' -Force | Out-Null`,
      `New-ItemProperty -LiteralPath '${kTask}' -Name 'DisableTaskMgr' -Value 1 -PropertyType DWord -Force | Out-Null`,
      `New-Item -Path '${kCmd}' -Force | Out-Null`,
      `New-ItemProperty -LiteralPath '${kCmd}' -Name 'DisableCMD' -Value 2 -PropertyType DWord -Force | Out-Null`,
      `New-Item -Path '${kIfeo}' -Force | Out-Null`,
      `New-ItemProperty -LiteralPath '${kIfeo}' -Name 'Debugger' -Value 'notepad.exe' -PropertyType String -Force | Out-Null`,
    ].join('\n'));
    assert.equal(setup.status, 0, setup.stderr);

    const engine = makeEngine(dir);
    const prev = await engine.runAction('internals_policy_unlock', 'Preview', { TestHivePrefix: hive });
    assert.equal(prev.status, 'warn', prev.summary);
    assert.equal(prev.data.restrictedCount, 3);

    const applied = await engine.runAction('internals_policy_unlock', 'Apply', { TestHivePrefix: hive });
    assert.equal(applied.status, 'ok', applied.summary);
    assert.equal(applied.data.unlocked, 3);
    assert.ok(engine.getUndoIds().includes('internals_policy_unlock'));

    const afterApply = await engine.runAction('internals_policy_unlock', 'Preview', { TestHivePrefix: hive });
    assert.equal(afterApply.status, 'ok');
    assert.equal(afterApply.data.restrictedCount, 0);

    const undone = await engine.runAction('internals_policy_unlock', 'Undo', {});
    assert.equal(undone.status, 'ok', undone.summary);
    assert.equal(undone.data.restored, 3);
    assert.equal(engine.getUndoIds().includes('internals_policy_unlock'), false);

    const verify = runPsCommand([
      '[ordered]@{',
      `  task = (Get-ItemProperty -LiteralPath '${kTask}' -Name 'DisableTaskMgr').DisableTaskMgr`,
      `  cmd  = (Get-ItemProperty -LiteralPath '${kCmd}' -Name 'DisableCMD').DisableCMD`,
      `  ifeo = (Get-ItemProperty -LiteralPath '${kIfeo}' -Name 'Debugger').Debugger`,
      '} | ConvertTo-Json -Compress',
    ].join('\n'));
    assert.equal(verify.status, 0, verify.stderr);
    const vals = JSON.parse(verify.stdout.trim());
    assert.equal(vals.task, 1);
    assert.equal(vals.cmd, 2);
    assert.equal(vals.ifeo, 'notepad.exe');
  } finally {
    removeRegKeySafe(hive);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('headless Electron CLI runs internals_policy_unlock Preview cleanly', () => {
  const electronExe = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const res = spawnSync(electronExe, ['.', '--run', 'internals_policy_unlock', '--mode', 'Preview', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
  assert.equal(res.status, 0, res.stderr);
  const json = JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  assert.equal(json.id, 'internals_policy_unlock');
  assert.ok(['ok', 'warn'].includes(json.status));
  assert.ok(Array.isArray(json.data.rules));
});
