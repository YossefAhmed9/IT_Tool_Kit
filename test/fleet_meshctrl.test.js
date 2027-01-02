'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  MeshCtrlRunner,
  resolveMeshCtrlPath,
  normalizeFingerprint,
  normalizeServerUrl,
  toHttpsOrigin,
} = require('../src/main/engine/fleet/meshctrl');
const { FleetAuth } = require('../src/main/engine/fleet/auth');
const { FleetAuditLog } = require('../src/main/engine/fleet/audit');
const { buildLabTree, filterLabTree } = require('../src/main/engine/fleet/inventory');
const {
  FLEET_ACTION_REGISTRY,
  EXCLUDED_COMMANDS,
  listActionsForSession,
  validateAndBuildAction,
} = require('../src/main/engine/fleet/actions');
const {
  FleetQueue,
  RESULT_STATES,
  MAX_FLEET_CONCURRENCY,
} = require('../src/main/engine/fleet/queue');
const { FleetController } = require('../src/main/engine/fleet/fleet-controller');
const {
  validateCertFingerprint,
  validateFleetCtrlSignIn,
  validateFleetCtrlActionReq,
  validateWebUiTarget,
} = require('../src/main/ipc/validators');

const REPO_ROOT = path.resolve(__dirname, '..');
const PS_EXE = path.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
);
const ELECTRON_EXE = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const SAMPLE_FP_A = 'A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90';
const SAMPLE_FP_A_COLON = SAMPLE_FP_A.match(/.{2}/g).join(':').toLowerCase();
const SAMPLE_FP_B = '1111111122222222333333334444444455555555666666667777777788888888';

const EXPECTED_FLEET_SCRIPTS = [
  'fleet_close_app.ps1',
  'fleet_install_catalog_app.ps1',
  'fleet_lab_cleanup.ps1',
  'fleet_lock_screen.ps1',
  'fleet_quick_status.ps1',
  'fleet_signout_user.ps1',
  'fleet_start_app.ps1',
];

function makeTempDir(prefix = 'ittoolkit-fleet-meshctrl-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    // Ignore transient Windows handle teardown delays.
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runFleetScript(scriptName, args = [], timeout = 30000) {
  const scriptPath = path.join(REPO_ROOT, 'scripts', 'fleet', scriptName);
  const proc = spawnSync(
    PS_EXE,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...args],
    {
      encoding: 'utf8',
      timeout,
      windowsHide: true,
    }
  );
  assert.equal(proc.status, 0, `${scriptName} exited ${proc.status}: ${proc.stderr || proc.stdout}`);
  const lines = String(proc.stdout || '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line.startsWith('RESULT:')) {
      return JSON.parse(line.slice('RESULT:'.length));
    }
  }
  assert.fail(`${scriptName} did not emit a RESULT: JSON line. stdout=${proc.stdout} stderr=${proc.stderr}`);
}

function makeMockExecFile(handler) {
  const calls = [];
  const execFileImpl = (execPath, argv, opts, cb) => {
    const call = { execPath, argv, opts };
    calls.push(call);
    const fakeChild = { pid: 9000 + calls.length, exitCode: 0, kill() {} };
    Promise.resolve()
      .then(() => handler(call, calls.length - 1))
      .then(
        (res) => {
          if (!res) {
            cb(null, '', '');
          } else {
            cb(res.err || null, res.stdout || '', res.stderr || '');
          }
        },
        (err) => cb(err, '', '')
      );
    return fakeChild;
  };
  return { execFileImpl, calls };
}

// ── 1. Vendored meshctrl.js 1.1.57 & Compatibility Matrix ───────────────────

test('vendored meshctrl.js 1.1.57 exists, passes node -c, carries security patches, and runs help under Electron node mode', () => {
  const vendorPath = resolveMeshCtrlPath();
  assert.equal(path.basename(vendorPath), 'meshctrl.js');
  assert.equal(fs.existsSync(vendorPath), true, 'vendor/meshctrl.js must exist');

  const syntax = spawnSync(process.execPath, ['-c', vendorPath], { encoding: 'utf8', windowsHide: true });
  assert.equal(syntax.status, 0, `node -c failed: ${syntax.stderr}`);

  const src = fs.readFileSync(vendorPath, 'utf8');
  assert.match(src, /MESHCTRL_LOGINUSER/);
  assert.match(src, /MESHCTRL_LOGINPASS/);
  assert.match(src, /MESHCTRL_TOKEN/);
  assert.match(src, /MESHCTRL_LOGINKEY/);
  assert.match(src, /MESHCTRL_CERT_FINGERPRINT/);
  assert.match(src, /delete\s+process\.env\.MESHCTRL_CERT_FINGERPRINT/);
  assert.match(src, /timingSafeEqual/);

  assert.equal(fs.existsSync(ELECTRON_EXE), true, 'electron.exe must exist for ELECTRON_RUN_AS_NODE test');
  const helpRun = spawnSync(ELECTRON_EXE, [vendorPath, 'help'], {
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
    env: {
      SystemRoot: process.env.SystemRoot || 'C:\\Windows',
      PATH: process.env.PATH || '',
      ELECTRON_RUN_AS_NODE: '1',
    },
  });
  assert.equal(helpRun.status, 0, `electron meshctrl help failed: ${helpRun.stderr}`);
  assert.match(helpRun.stdout, /Possible actions are:/i);
  assert.match(helpRun.stdout, /devicepower/i);
});

test('compat_1_1_57.json and MESHCTRL_1_1_57_COMPAT.md record ServerVersion unsupported and validate every registry action', () => {
  const compatPath = path.join(REPO_ROOT, 'src', 'main', 'engine', 'fleet', 'compat_1_1_57.json');
  const docPath = path.join(REPO_ROOT, 'docs', 'MESHCTRL_1_1_57_COMPAT.md');
  assert.equal(fs.existsSync(compatPath), true, 'compat_1_1_57.json must exist');
  assert.equal(fs.existsSync(docPath), true, 'docs/MESHCTRL_1_1_57_COMPAT.md must exist');

  const compat = JSON.parse(fs.readFileSync(compatPath, 'utf8'));
  assert.equal(compat.version, '1.1.57');
  assert.equal(compat.topLevelOk, true);
  assert.equal(compat.commands.ServerVersion.supported, false);

  const docText = fs.readFileSync(docPath, 'utf8');
  assert.match(docText, /ServerVersion/);
  assert.match(docText, /1\.1\.57/);

  assert.ok(FLEET_ACTION_REGISTRY.length > 0);
  const forbidden = new Set(['config', 'indexagenterrorlog', 'serverversion']);
  for (const action of FLEET_ACTION_REGISTRY) {
    assert.equal(
      forbidden.has(action.command.toLowerCase()),
      false,
      `Action ${action.id} must not use excluded/unsupported command ${action.command}`
    );
    assert.ok(
      compat.commands[action.command] && compat.commands[action.command].supported === true,
      `Action ${action.id} command ${action.command} must be supported in compat_1_1_57.json`
    );
  }
});

// ── 2. All 7 scripts/fleet/*.ps1 Quick Actions ──────────────────────────────

test('all 7 scripts/fleet/*.ps1 pass Windows PowerShell 5.1 AST syntax check', () => {
  const fleetDir = path.join(REPO_ROOT, 'scripts', 'fleet');
  const actual = fs.readdirSync(fleetDir).filter((f) => f.endsWith('.ps1')).sort();
  assert.deepEqual(actual, EXPECTED_FLEET_SCRIPTS);

  const psCmd = [
    `$dir = '${fleetDir.replace(/'/g, "''")}'`,
    '$files = Get-ChildItem -Path $dir -Filter *.ps1 | Select-Object -ExpandProperty FullName',
    '$errs = @()',
    'foreach ($f in $files) {',
    '  $t = $null; $e = $null',
    '  [void][System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$t, [ref]$e)',
    '  foreach ($err in $e) { $errs += "${f}:$($err.Extent.StartLineNumber): $($err.Message)" }',
    '}',
    'if ($errs.Count -gt 0) { Write-Output ($errs -join "`n"); exit 1 }',
    'Write-Output "AST_OK:$($files.Count)"',
  ].join('; ');

  const proc = spawnSync(PS_EXE, ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
  });
  assert.equal(proc.status, 0, `PS 5.1 AST failed: ${proc.stdout || proc.stderr}`);
  assert.match(proc.stdout, /AST_OK:7/);
});

test('fleet_quick_status.ps1 runs live read-only and returns status ok', () => {
  const result = runFleetScript('fleet_quick_status.ps1');
  assert.equal(result.id, 'fleet_quick_status');
  assert.equal(result.status, 'ok');
  assert.ok(result.data && typeof result.data.computerName === 'string' && result.data.computerName.length > 0);
  assert.ok(result.data.diskC && typeof result.data.diskC.totalGb === 'number');
});

test('fleet quick-action safety guards block lsass close and reject shell injection inputs', () => {
  const closeLsass = runFleetScript('fleet_close_app.ps1', ['-ProcessName', 'lsass']);
  assert.equal(closeLsass.status, 'fail');
  assert.equal(closeLsass.data.blocked, true);
  assert.equal(closeLsass.data.closedCount, 0);

  const startInjected = runFleetScript('fleet_start_app.ps1', ['-AppPath', 'calc.exe;whoami']);
  assert.equal(startInjected.status, 'fail');
  assert.equal(startInjected.data.started, false);

  const installInjected = runFleetScript('fleet_install_catalog_app.ps1', ['-WingetId', 'bad;id']);
  assert.equal(installInjected.status, 'fail');
  assert.equal(installInjected.data.installed, false);
});

// ── 3. MeshCtrlRunner (meshctrl.js) ─────────────────────────────────────────

test('MeshCtrlRunner blocks CLI credential flags on argv and passes credentials only via env', async () => {
  const { execFileImpl, calls } = makeMockExecFile(() => ({ stdout: '{"ok":true}' }));
  const runner = new MeshCtrlRunner({
    execPath: ELECTRON_EXE,
    scriptPath: resolveMeshCtrlPath(),
    execFileImpl,
  });

  for (const badArg of [
    '--loginpass',
    '--loginpass=secret',
    '--token',
    '--token=123456',
    '-token',
    '--loginkey',
    '--loginkey=abc',
    '--loginkeyfile',
    '--loginkeyfile=key.txt',
  ]) {
    await assert.rejects(
      () => runner.run('UserInfo', [badArg]),
      /Forbidden CLI credential flag/i
    );
  }
  assert.equal(calls.length, 0);

  const prevFakeSecret = process.env.UNRELATED_SUPER_SECRET;
  process.env.UNRELATED_SUPER_SECRET = 'do-not-leak';
  try {
    const res = await runner.run('UserInfo', ['--json'], {
      serverUrl: 'https://jarvis.campus.local:4430/',
      pinnedFingerprint: SAMPLE_FP_A_COLON,
      credentials: {
        loginuser: 'tech.admin',
        loginpass: 'MasterSecret!42',
        token2fa: '654321',
      },
      parseJson: true,
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.data, { ok: true });
    assert.equal(calls.length, 1);

    const call = calls[0];
    assert.equal(call.opts.shell, false);
    assert.equal(call.opts.windowsHide, true);
    assert.equal(call.argv.includes('tech.admin'), false);
    assert.equal(call.argv.includes('MasterSecret!42'), false);
    assert.equal(call.argv.includes('654321'), false);
    assert.deepEqual(call.argv.slice(-2), ['--url', 'wss://jarvis.campus.local:4430']);

    assert.equal(call.opts.env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(call.opts.env.MESHCTRL_LOGINUSER, 'tech.admin');
    assert.equal(call.opts.env.MESHCTRL_LOGINPASS, 'MasterSecret!42');
    assert.equal(call.opts.env.MESHCTRL_TOKEN, '654321');
    assert.equal(call.opts.env.MESHCTRL_CERT_FINGERPRINT, SAMPLE_FP_A);
    assert.equal(call.opts.env.UNRELATED_SUPER_SECRET, undefined);
  } finally {
    if (prevFakeSecret === undefined) delete process.env.UNRELATED_SUPER_SECRET;
    else process.env.UNRELATED_SUPER_SECRET = prevFakeSecret;
  }
});

test('normalizeServerUrl, toHttpsOrigin, and normalizeFingerprint validate inputs strictly', () => {
  assert.equal(normalizeServerUrl('https://jarvis.campus.local/'), 'wss://jarvis.campus.local');
  assert.equal(normalizeServerUrl('wss://jarvis.campus.local:4430/mesh/'), 'wss://jarvis.campus.local:4430/mesh');
  assert.equal(normalizeServerUrl('http://localhost:8080/'), 'ws://localhost:8080');
  assert.equal(normalizeServerUrl('ws://127.0.0.1:4430'), 'ws://127.0.0.1:4430');

  assert.throws(() => normalizeServerUrl('http://jarvis.campus.local'), /localhost/i);
  assert.throws(() => normalizeServerUrl('ws://10.0.0.5:443'), /localhost/i);
  assert.throws(() => normalizeServerUrl('wss://user:pass@jarvis.campus.local'), /credentials/i);
  assert.throws(() => normalizeServerUrl('wss://jarvis.campus.local?x=1'), /query/i);
  assert.throws(() => normalizeServerUrl('wss://jarvis.campus.local#frag'), /fragment/i);
  assert.throws(() => normalizeServerUrl('ftp://jarvis.campus.local'), /scheme/i);
  assert.throws(() => normalizeServerUrl('wss://jarvis\n.campus.local'), /control/i);

  assert.equal(toHttpsOrigin('wss://jarvis.campus.local:4430/mesh'), 'https://jarvis.campus.local:4430');
  assert.equal(toHttpsOrigin('ws://127.0.0.1:8080/path'), 'http://127.0.0.1:8080');

  assert.equal(normalizeFingerprint(SAMPLE_FP_A_COLON), SAMPLE_FP_A);
  assert.equal(normalizeFingerprint('  ' + SAMPLE_FP_A.toLowerCase() + '  '), SAMPLE_FP_A);
  assert.equal(normalizeFingerprint('ABCD'), '');
  assert.equal(normalizeFingerprint('Z'.repeat(64)), '');
  assert.equal(normalizeFingerprint(null), '');
});

// ── 4. FleetAuth (auth.js) ──────────────────────────────────────────────────

test('FleetAuth enforces certificate pinning, never persists secrets, parses ephemeral token, clears password, revokes on lock/shutdown, and auto-locks', async () => {
  const tmpDir = makeTempDir('ittoolkit-fleet-auth-');
  try {
    let liveFp = SAMPLE_FP_A;
    const certInspector = async (serverUrl) => ({
      ok: true,
      serverUrl,
      fingerprint256: liveFp,
      subjectCN: 'jarvis.campus.local',
      issuerCN: 'Campus CA',
      selfSigned: false,
    });

    const runnerCalls = [];
    const mockRunner = {
      async run(command, args, opts) {
        runnerCalls.push({ command, args, opts });
        if (command === 'UserInfo') {
          return {
            ok: true,
            exitCode: 0,
            stdout: '{}',
            stderr: '',
            data: { userinfo: { name: 'labadmin', siteadmin: 4294967295 } },
          };
        }
        if (command === 'LoginTokens' && args[0] === '--add') {
          // Simulate MeshCentral 1.1.57 util.inspect output.
          return {
            ok: true,
            exitCode: 0,
            data: null,
            stdout: "{ name: 'fleet', tokenUser: '~t:ephemUser01', tokenPass: 'ephemPass99!' }",
            stderr: '',
          };
        }
        if (command === 'LoginTokens' && args[0] === '--remove') {
          return { ok: true, exitCode: 0, stdout: 'Removed token', stderr: '', data: null };
        }
        return { ok: true, exitCode: 0, stdout: '', stderr: '', data: null };
      },
    };

    const auth = new FleetAuth({
      writableRoot: tmpDir,
      runner: mockRunner,
      certInspector,
      inactivityLockMs: 70,
    });

    // 1. Refuse sign-in without pinned cert fingerprint.
    await assert.rejects(
      () => auth.signIn({
        serverUrl: 'wss://jarvis.campus.local',
        username: 'labadmin',
        password: 'SuperSecretPassword!',
        token2fa: '112233',
      }),
      /not pinned/i
    );

    // 2. Refuse pinCert on mismatched fingerprint.
    await assert.rejects(
      () => auth.pinCert('wss://jarvis.campus.local', SAMPLE_FP_B),
      /mismatch/i
    );

    // 3. Pin valid fingerprint.
    await auth.pinCert('wss://jarvis.campus.local', SAMPLE_FP_A_COLON);

    // 4. Refuse sign-in when live cert changes / mismatches pin.
    liveFp = SAMPLE_FP_B;
    await assert.rejects(
      () => auth.signIn({
        serverUrl: 'wss://jarvis.campus.local',
        username: 'labadmin',
        password: 'SuperSecretPassword!',
        token2fa: '112233',
      }),
      /mismatch/i
    );

    // 5. Successful sign-in mints ephemeral token and clears master password from RAM.
    liveFp = SAMPLE_FP_A;
    const status = await auth.signIn({
      serverUrl: 'wss://jarvis.campus.local',
      username: 'labadmin',
      password: 'SuperSecretPassword!',
      token2fa: '112233',
    });
    assert.equal(status.signedIn, true);
    assert.equal(status.isAdmin, true);
    assert.equal(status.hasEphemeralToken, true);
    assert.equal(auth._session.password, '');

    const activeCreds = auth.getActiveCredentials();
    assert.deepEqual(activeCreds, {
      loginuser: '~t:ephemUser01',
      loginpass: 'ephemPass99!',
    });

    // 6. Verify fleet_meshctrl.json never contains password, 2FA code, or token.
    const cfgPath = path.join(tmpDir, 'config', 'fleet_meshctrl.json');
    const rawCfg = fs.readFileSync(cfgPath, 'utf8');
    assert.equal(rawCfg.includes('SuperSecretPassword!'), false);
    assert.equal(rawCfg.includes('112233'), false);
    assert.equal(rawCfg.includes('ephemUser01'), false);
    assert.equal(rawCfg.includes('ephemPass99!'), false);
    const parsedCfg = JSON.parse(rawCfg);
    assert.equal(parsedCfg.pinnedFingerprint, SAMPLE_FP_A);

    // 7. Auto-lock after short inactivityLockMs and revoke token.
    await delay(200);
    const lockedStatus = auth.getSessionStatus();
    assert.equal(lockedStatus.signedIn, false);
    assert.equal(lockedStatus.locked, true);
    assert.equal(lockedStatus.lockReason, 'inactivity');
    const removeCallsAfterAuto = runnerCalls.filter((c) => c.command === 'LoginTokens' && c.args[0] === '--remove');
    assert.equal(removeCallsAfterAuto.length, 1);
    assert.deepEqual(removeCallsAfterAuto[0].args, ['--remove', 'fleet']);

    // 8. Re-sign-in and confirm manual lock() and shutdown() revoke token cleanly.
    await auth.signIn({
      serverUrl: 'wss://jarvis.campus.local',
      username: 'labadmin',
      password: 'AnotherSecretPassword!',
    });
    await auth.lock('manual');
    assert.equal(auth.getSessionStatus().lockReason, 'manual');
    assert.equal(runnerCalls.filter((c) => c.command === 'LoginTokens' && c.args[0] === '--remove').length, 2);

    await auth.signIn({
      serverUrl: 'wss://jarvis.campus.local',
      username: 'labadmin',
      password: 'ThirdSecretPassword!',
    });
    await auth.shutdown();
    assert.equal(auth.getSessionStatus().lockReason, 'shutdown');
    assert.equal(runnerCalls.filter((c) => c.command === 'LoginTokens' && c.args[0] === '--remove').length, 3);
  } finally {
    cleanupDir(tmpDir);
  }
});

// ── 5. FleetAuditLog (audit.js) ─────────────────────────────────────────────

test('FleetAuditLog redacts passwords, tokens, BitLocker recovery keys, and Wi-Fi Key Content and reads newest-first', () => {
  const tmpDir = makeTempDir('ittoolkit-fleet-audit-');
  try {
    const audit = new FleetAuditLog({ writableRoot: tmpDir });
    const recoveryKey = '123456-234567-345678-456789-567890-678901-789012-890123';

    audit.append({
      account: 'labadmin',
      actionId: 'first_action',
      command: 'RunCommand',
      level: 'C',
      dryRun: false,
      targets: [{ id: 'node//1', name: 'LAB1-PC01', password: 'NestedTargetPassword!' }],
      summary: `loginpass=TopSecretPass! --token 998877 recovery=${recoveryKey} Key Content : WifiSecretKey42!`,
    });

    audit.append({
      account: 'labadmin',
      actionId: 'second_action',
      command: 'ServerInfo',
      level: 'A',
      dryRun: true,
      targets: [],
      summary: 'Second entry',
    });

    const raw = fs.readFileSync(audit.getFilePath(), 'utf8');
    assert.equal(raw.includes('TopSecretPass!'), false);
    assert.equal(raw.includes('NestedTargetPassword!'), false);
    assert.equal(raw.includes('998877'), false);
    assert.equal(raw.includes(recoveryKey), false);
    assert.equal(raw.includes('WifiSecretKey42!'), false);
    assert.match(raw, /\[REDACTED_RECOVERY_KEY\]/);
    assert.match(raw, /\[REDACTED\]/);

    const entries = audit.readEntries(10);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].actionId, 'second_action');
    assert.equal(entries[1].actionId, 'first_action');
    assert.equal(entries[1].targets[0].password, '[REDACTED]');
  } finally {
    cleanupDir(tmpDir);
  }
});

// ── 6. Inventory, Actions, Queue, FleetController ───────────────────────────

test('buildLabTree and filterLabTree link M6 assets and filter accurately', () => {
  const groups = [
    { _id: 'mesh//lab1', name: 'Lab 1' },
    { _id: 'mesh//lab2', name: 'Lab 2' },
  ];
  const devices = [
    { _id: 'node//1', name: 'LAB1-PC01.campus.local', meshid: 'mesh//lab1', conn: 1, ip: '10.1.0.10', osdesc: 'Windows 11' },
    { _id: 'node//2', name: 'LAB1-PC02', meshid: 'mesh//lab1', conn: 2, amt: { ver: '16.1' }, ip: '10.1.0.11' },
    { _id: 'node//3', name: 'LAB2-PC01', meshid: 'mesh//lab2', conn: 0, ip: '10.2.0.10' },
  ];
  const localAssets = [
    { machineId: 'asset-lab1-01', computerName: 'LAB1-PC01' },
    { machineId: 'asset-lab2-01', hostname: 'lab2-pc01.campus.local' },
  ];

  const tree = buildLabTree(groups, devices, localAssets);
  assert.equal(tree.totals.labs, 2);
  assert.equal(tree.totals.devices, 3);
  assert.equal(tree.totals.online, 1);
  assert.equal(tree.totals.offline, 2);
  assert.equal(tree.totals.amt, 1);

  const lab1 = tree.labs.find((l) => l.id === 'mesh//lab1');
  const pc1 = lab1.devices.find((d) => d.id === 'node//1');
  const pc2 = lab1.devices.find((d) => d.id === 'node//2');
  assert.equal(pc1.assetMachineId, 'asset-lab1-01');
  assert.equal(pc2.assetMachineId, null);

  const lab2 = tree.labs.find((l) => l.id === 'mesh//lab2');
  assert.equal(lab2.devices[0].assetMachineId, 'asset-lab2-01');

  const onlineOnly = filterLabTree(tree, { filter: 'online' });
  assert.equal(onlineOnly.totals.devices, 1);
  assert.equal(onlineOnly.labs.length, 1);

  const amtOnly = filterLabTree(tree, { filter: 'amt' });
  assert.equal(amtOnly.totals.devices, 1);
  assert.equal(amtOnly.labs[0].devices[0].id, 'node//2');

  const searchLab2 = filterLabTree(tree, { search: '10.2.0.10' });
  assert.equal(searchLab2.totals.devices, 1);
  assert.equal(searchLab2.labs[0].id, 'mesh//lab2');

  const groupScoped = filterLabTree(tree, { groupIds: ['mesh//lab2'] });
  assert.equal(groupScoped.labs.length, 1);
  assert.equal(groupScoped.labs[0].id, 'mesh//lab2');
});

test('actions registry rejects excluded commands, enforces adminOnly, uses --openurl and --devid, and enforces Level D confirmation', () => {
  assert.equal(EXCLUDED_COMMANDS.has('config'), true);
  assert.equal(EXCLUDED_COMMANDS.has('indexagenterrorlog'), true);
  assert.equal(EXCLUDED_COMMANDS.has('serverversion'), true);

  for (const excluded of ['config', 'indexagenterrorlog', 'serverversion', 'ServerVersion']) {
    assert.throws(
      () => validateAndBuildAction(excluded, [], {}, { isAdmin: true }),
      /excluded/i
    );
  }

  const userActions = listActionsForSession({ isAdmin: false });
  const adminActions = listActionsForSession({ isAdmin: true });
  assert.equal(userActions.some((a) => a.id === 'list_users'), false);
  assert.equal(adminActions.some((a) => a.id === 'list_users'), true);
  assert.throws(
    () => validateAndBuildAction('list_users', [], {}, { isAdmin: false }),
    /administrator/i
  );
  const adminBuilt = validateAndBuildAction('list_users', [], {}, { isAdmin: true });
  assert.equal(adminBuilt.action.command, 'ListUsers');

  const openUrl = validateAndBuildAction(
    'device_open_url',
    ['node//1'],
    { openurl: 'https://campus.edu/lab' },
    { isAdmin: false }
  );
  assert.deepEqual(openUrl.invocations[0].args, ['--id', 'node//1', '--openurl', 'https://campus.edu/lab']);

  const move = validateAndBuildAction(
    'move_device_group',
    ['node//1'],
    { groupId: 'mesh//lab2' },
    { isAdmin: false, targetNames: { 'node//1': 'LAB1-PC01' }, confirmText: 'LAB1-PC01' }
  );
  assert.equal(move.invocations[0].args[0], '--devid');
  assert.equal(move.invocations[0].args[1], 'node//1');
  assert.ok(move.invocations[0].args.includes('--id'));

  // Level D confirmation required (single target = exact target name; multi target = ALL SELECTED).
  assert.throws(
    () => validateAndBuildAction(
      'remove_device',
      ['node//1'],
      {},
      { isAdmin: false, targetNames: { 'node//1': 'LAB1-PC01' }, confirmText: 'wrong-name' }
    ),
    /Level D confirmation mismatch/i
  );
  assert.throws(
    () => validateAndBuildAction(
      'remove_device',
      ['node//1', 'node//2'],
      {},
      { isAdmin: false, targetNames: { 'node//1': 'PC01', 'node//2': 'PC02' }, confirmText: 'PC01' }
    ),
    /ALL SELECTED/i
  );
  const confirmedMulti = validateAndBuildAction(
    'remove_device',
    ['node//1', 'node//2'],
    {},
    { isAdmin: false, targetNames: { 'node//1': 'PC01', 'node//2': 'PC02' }, confirmText: 'ALL SELECTED' }
  );
  assert.equal(confirmedMulti.invocations.length, 2);
});

test('FleetQueue caps concurrency at 10, uses exact 5 result states, never auto-retries power/run, retries only Failed/Timed out, and supports cancelBatch', async () => {
  assert.equal(MAX_FLEET_CONCURRENCY, 10);
  assert.deepEqual(RESULT_STATES, ['Sent', 'Succeeded', 'Failed', 'Offline', 'Timed out']);

  // 1. Concurrency cap <= 10 across 25 targets.
  let active = 0;
  let peak = 0;
  const concQueue = new FleetQueue({
    maxConcurrency: 50,
    runner: {
      async run() {
        active += 1;
        if (active > peak) peak = active;
        await delay(15);
        active -= 1;
        return { ok: true, exitCode: 0, stdout: 'done', stderr: '' };
      },
    },
  });
  assert.equal(concQueue.maxConcurrency, 10);
  const concTargets = Array.from({ length: 25 }, (_, i) => ({
    targetId: `node//${i}`,
    targetName: `PC-${i}`,
    command: 'DeviceInfo',
    args: ['--id', `node//${i}`],
    expectState: 'Succeeded',
  }));
  const concBatch = await concQueue.runBatch({ action: { id: 'device_info', command: 'DeviceInfo', level: 'A' }, invocations: concTargets });
  assert.ok(peak > 1 && peak <= 10, `expected 1 < peak <= 10, got ${peak}`);
  assert.ok(concBatch.peakConcurrency <= 10);
  assert.equal(concBatch.summary.Succeeded, 25);

  // 2. All 5 states + NO auto-retry on autoRetryForbidden power action + manual retryFailed() only retries Failed & Timed out.
  const runCounts = new Map();
  let allowRetrySuccess = false;
  const mixedQueue = new FleetQueue({
    runner: {
      async run(_cmd, args) {
        const id = args[args.indexOf('--id') + 1];
        runCounts.set(id, (runCounts.get(id) || 0) + 1);
        if (allowRetrySuccess) {
          return { ok: true, exitCode: 0, stdout: 'recovered', stderr: '' };
        }
        if (id === 'node//ok') return { ok: true, exitCode: 0, stdout: 'ok', stderr: '' };
        if (id === 'node//fail') return { ok: false, exitCode: 1, error: 'boom', stderr: 'boom' };
        if (id === 'node//timeout') return { ok: false, exitCode: null, timedOut: true, error: 'Timed out' };
        if (id === 'node//offline') return { ok: false, exitCode: 1, error: 'Device not connected' };
        return { ok: true, exitCode: 0, stdout: 'sent', stderr: '' };
      },
    },
  });

  const mixedBatch = await mixedQueue.runBatch({
    action: { id: 'power_reset', command: 'DevicePower', level: 'C', autoRetryForbidden: true },
    invocations: [
      { targetId: 'node//ok', targetName: 'OK', command: 'DevicePower', args: ['--reset', '--id', 'node//ok'], expectState: 'Succeeded', allowOffline: true },
      { targetId: 'node//sent', targetName: 'SENT', command: 'DevicePower', args: ['--reset', '--id', 'node//sent'], expectState: 'Sent', allowOffline: true },
      { targetId: 'node//fail', targetName: 'FAIL', command: 'DevicePower', args: ['--reset', '--id', 'node//fail'], expectState: 'Succeeded', allowOffline: true },
      { targetId: 'node//timeout', targetName: 'TIMEOUT', command: 'DevicePower', args: ['--reset', '--id', 'node//timeout'], expectState: 'Succeeded', allowOffline: true },
      { targetId: 'node//offline', targetName: 'OFFLINE', command: 'DevicePower', args: ['--reset', '--id', 'node//offline'], expectState: 'Succeeded', allowOffline: true },
    ],
  });
  assert.equal(mixedBatch.summary.Succeeded, 1);
  assert.equal(mixedBatch.summary.Sent, 1);
  assert.equal(mixedBatch.summary.Failed, 1);
  assert.equal(mixedBatch.summary['Timed out'], 1);
  assert.equal(mixedBatch.summary.Offline, 1);
  // Auto-retry forbidden: every target attempted strictly once.
  for (const [, count] of runCounts.entries()) {
    assert.equal(count, 1);
  }

  allowRetrySuccess = true;
  const retryBatch = await mixedQueue.retryFailed(mixedBatch.batchId);
  assert.equal(retryBatch.retryOfBatchId, mixedBatch.batchId);
  assert.deepEqual(
    retryBatch.results.map((r) => r.targetId).sort(),
    ['node//fail', 'node//timeout']
  );
  assert.equal(retryBatch.summary.Succeeded, 2);

  // 3. cancelBatch marks remaining pending items cancelled.
  const cancelQueue = new FleetQueue({
    maxConcurrency: 1,
    runner: {
      async run(_cmd, _args, opts) {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 200);
          if (opts.signal) {
            opts.signal.addEventListener('abort', () => {
              clearTimeout(t);
              resolve();
            }, { once: true });
          }
        });
        if (opts.signal && opts.signal.aborted) {
          return { ok: false, exitCode: null, cancelled: true, error: 'Cancelled' };
        }
        return { ok: true, exitCode: 0, stdout: 'ok', stderr: '' };
      },
    },
  });
  const started = cancelQueue.startBatch({
    action: { id: 'device_info', command: 'DeviceInfo', level: 'A' },
    invocations: Array.from({ length: 5 }, (_, i) => ({
      targetId: `node//c${i}`,
      targetName: `C-${i}`,
      command: 'DeviceInfo',
      args: ['--id', `node//c${i}`],
      expectState: 'Succeeded',
    })),
  });
  const cancelledSnap = cancelQueue.cancelBatch(started.batchId);
  assert.equal(cancelledSnap.cancelled, true);
  assert.equal(cancelledSnap.status, 'cancelled');
  const finalSnap = await started.promise;
  assert.equal(finalSnap.cancelled, true);
  assert.equal(finalSnap.status, 'cancelled');
  assert.ok(finalSnap.results.some((r) => r.cancelled === true && r.state === 'Failed'));
});

test('FleetController enforces dryRun with 0 runner calls, converts Web UI URLs for server/plugins, and clears cache & live events on lock', async () => {
  const tmpDir = makeTempDir('ittoolkit-fleet-ctrl-');
  try {
    const runnerCalls = [];
    let streamCancelled = false;

    const mockRunner = {
      async run(cmd, args, opts) {
        runnerCalls.push({ cmd, args, opts });
        if (cmd === 'UserInfo') {
          return { ok: true, exitCode: 0, stdout: '{}', data: { userinfo: { name: 'admin', siteadmin: 1 } } };
        }
        if (cmd === 'LoginTokens' && args[0] === '--add') {
          return { ok: true, exitCode: 0, stdout: "{ name: 'fleet', tokenUser: '~t:u1', tokenPass: 'p1' }", data: null };
        }
        if (cmd === 'ListDeviceGroups') {
          return { ok: true, exitCode: 0, stdout: '[]', data: [{ _id: 'mesh//1', name: 'Lab 1' }] };
        }
        if (cmd === 'ListDevices') {
          return { ok: true, exitCode: 0, stdout: '[]', data: [{ _id: 'node//1', name: 'PC01', meshid: 'mesh//1', conn: 1 }] };
        }
        return { ok: true, exitCode: 0, stdout: 'ok', data: null };
      },
      spawnStream() {
        return {
          pid: 4321,
          cancel() {
            streamCancelled = true;
          },
        };
      },
    };

    const auth = new FleetAuth({
      writableRoot: tmpDir,
      runner: mockRunner,
      certInspector: async (url) => ({ ok: true, serverUrl: url, fingerprint256: SAMPLE_FP_A }),
    });
    const controller = new FleetController({
      writableRoot: tmpDir,
      runner: mockRunner,
      auth,
    });

    await controller.pinCert('wss://jarvis.campus.local:4430/mesh', SAMPLE_FP_A);
    await controller.signIn({
      serverUrl: 'wss://jarvis.campus.local:4430/mesh',
      username: 'admin',
      password: 'SecretPassword!',
    });

    // 1. Dry-run sends 0 calls and writes dry-run audit entry.
    controller.setDryRun(true);
    runnerCalls.length = 0;
    const dryBatch = await controller.executeAction({
      actionId: 'power_reset',
      targetIds: ['node//1'],
      targetNames: { 'node//1': 'PC01' },
    });
    assert.equal(runnerCalls.length, 0);
    assert.equal(dryBatch.dryRun, true);
    assert.equal(dryBatch.status, 'preview');
    const dryAudit = controller.listAudit(10).find((e) => e.actionId === 'power_reset');
    assert.ok(dryAudit);
    assert.equal(dryAudit.dryRun, true);

    // 2. getWebUiUrl supports 'server' & 'plugins' and converts wss:// -> https://.
    const serverUi = controller.getWebUiUrl({ section: 'server' });
    assert.equal(serverUi.origin, 'https://jarvis.campus.local:4430');
    assert.equal(serverUi.url, 'https://jarvis.campus.local:4430/#server');
    const pluginsUi = controller.getWebUiUrl({ nodeId: 'node//1', section: 'plugins' });
    assert.equal(pluginsUi.url, 'https://jarvis.campus.local:4430/?gotonode=node%2F%2F1#plugins');
    assert.throws(() => controller.getWebUiUrl({ section: 'invalid_section' }), /Unsupported Web UI section/i);

    // 3. lock(reason) stops live events and clears inventory cache.
    await controller.getInventory();
    assert.ok(controller.inventory.getCachedTree() !== null);
    controller.startLiveEvents('nodeconnect');
    assert.equal(controller.getStatus().liveEventsActive, true);

    await controller.lock('manual-test');
    assert.equal(streamCancelled, true);
    assert.equal(controller.getStatus().liveEventsActive, false);
    assert.equal(controller.inventory.getCachedTree(), null);
    assert.equal(controller.getStatus().signedIn, false);
  } finally {
    cleanupDir(tmpDir);
  }
});

// ── 7. IPC Validators ───────────────────────────────────────────────────────

test('IPC validators validate cert fingerprints, sign-in requests, fleet action requests, and Web UI targets', () => {
  assert.equal(validateCertFingerprint(SAMPLE_FP_A_COLON), SAMPLE_FP_A);
  assert.throws(() => validateCertFingerprint('abcd'), /64 hex/i);
  assert.throws(() => validateCertFingerprint('G'.repeat(64)), /64 hex/i);
  assert.throws(() => validateCertFingerprint(SAMPLE_FP_A + '\0'), /string/i);

  const cleanSignIn = validateFleetCtrlSignIn({
    serverUrl: 'https://jarvis.campus.local:4430/',
    username: '  techuser  ',
    password: 'StrongPassword!',
    token2fa: ' 123456 ',
  });
  assert.deepEqual(cleanSignIn, {
    serverUrl: 'wss://jarvis.campus.local:4430',
    username: 'techuser',
    password: 'StrongPassword!',
    token2fa: '123456',
  });
  assert.throws(() => validateFleetCtrlSignIn('not-an-object'), /plain object/i);
  assert.throws(() => validateFleetCtrlSignIn({ serverUrl: 'http://remote.host', username: 'u', password: 'p' }), /localhost/i);
  assert.throws(() => validateFleetCtrlSignIn({ serverUrl: 'wss://jarvis.local', username: '', password: 'p' }), /Username/i);
  assert.throws(() => validateFleetCtrlSignIn({ serverUrl: 'wss://jarvis.local', username: 'u', password: '' }), /Password/i);

  const cleanReq = validateFleetCtrlActionReq({
    actionId: 'power_reset',
    targetIds: ['node//1'],
    formValues: { note: 'maintenance' },
    confirmText: 'LAB1-PC01',
    targetNames: { 'node//1': 'LAB1-PC01' },
    timeoutMs: 30000,
  });
  assert.equal(cleanReq.actionId, 'power_reset');
  assert.equal(cleanReq.timeoutMs, 30000);
  assert.throws(() => validateFleetCtrlActionReq({ actionId: 'bad;id' }), /slug|invalid/i);
  assert.throws(() => validateFleetCtrlActionReq({ actionId: 'ok_id', formValues: JSON.parse('{"__proto__":{"x":1}}') }), /Disallowed/i);
  assert.throws(() => validateFleetCtrlActionReq({ actionId: 'ok_id', timeoutMs: 100 }), /between|range|1000/i);

  assert.deepEqual(validateWebUiTarget({ nodeId: 'node//abc_123', section: 'plugins' }), {
    nodeId: 'node//abc_123',
    section: 'plugins',
  });
  assert.deepEqual(validateWebUiTarget({ section: 'SERVER' }), { nodeId: '', section: 'server' });
  assert.throws(() => validateWebUiTarget({ section: 'evil' }), /Unsupported Web UI section/i);
  assert.throws(() => validateWebUiTarget({ nodeId: 'bad id;rm' }), /Invalid MeshCentral device node ID/i);
});

// ── 8. Renderer UI (src/renderer/screens/fleet.js) ──────────────────────────

test('src/renderer/screens/fleet.js passes node -c, defines console plus 5 legacy tabs, and has zero inline on*= attributes', () => {
  const uiPath = path.join(REPO_ROOT, 'src', 'renderer', 'screens', 'fleet.js');
  const syntax = spawnSync(process.execPath, ['-c', uiPath], { encoding: 'utf8', windowsHide: true });
  assert.equal(syntax.status, 0, `node -c failed on fleet.js: ${syntax.stderr}`);

  const src = fs.readFileSync(uiPath, 'utf8');
  for (const tabId of ['console', 'overview', 'devices', 'diagnostics', 'deployments', 'settings']) {
    assert.match(src, new RegExp(`id:\\s*'${tabId}'`), `Missing tab '${tabId}' in fleet.js`);
  }

  const inlineHandlers = src.match(
    /\bon(?:click|change|input|submit|load|error|key(?:down|up|press)|mouse(?:over|out|down|up|enter|leave)|focus|blur|dblclick|contextmenu|wheel|drag|drop|scroll|select|toggle)\s*=/gi
  ) || [];
  assert.deepEqual(inlineHandlers, [], `Found forbidden inline HTML event handler(s): ${inlineHandlers.join(', ')}`);
});
