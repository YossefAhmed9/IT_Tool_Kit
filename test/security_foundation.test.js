'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');
const {
  createSenderValidator,
  wrapIpcHandler,
  ALLOWED_DIAG_SCRIPTS,
  ALLOWED_AI_SCRIPTS,
  validateAiArgs,
  ALLOWED_NETWORK_ACTION_IDS,
  ALLOWED_OPEN_FOLDERS,
  ALLOWED_CLEANUP_MODES,
  validateSettingsPartial,
  validateCanonicalPath,
  validateActionParams,
  validateReportBasename,
  validateUninstallAppPayload,
  validateInstallerUninstallArgs,
} = require('../src/main/ipc/validators');
const {
  redactSensitiveText,
  redactObject,
  canonicalizeScriptPath,
  normalizeOperationResult,
  classifyInstallerTrust,
} = require('../src/main/engine/security-utils');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'ittoolkit-m0-') {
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

function assertNormalizedContract(res) {
  assert.equal(typeof res.durationMs, 'number');
  assert.ok(Number.isFinite(res.durationMs) && res.durationMs >= 0);
  assert.ok(Array.isArray(res.findings));
  assert.ok(Array.isArray(res.warnings));
  assert.ok(Array.isArray(res.changes));
  assert.ok(Object.prototype.hasOwnProperty.call(res, 'verification'));
  assert.ok(Array.isArray(res.outputs));
  assert.ok(Object.prototype.hasOwnProperty.call(res, 'rollbackRef'));
  assert.ok(Object.prototype.hasOwnProperty.call(res, 'id'));
  assert.ok(Object.prototype.hasOwnProperty.call(res, 'status'));
  assert.ok(Object.prototype.hasOwnProperty.call(res, 'summary'));
  assert.ok(Object.prototype.hasOwnProperty.call(res, 'data'));
  assert.ok(Object.prototype.hasOwnProperty.call(res, 'messages'));
}

test('createSenderValidator and wrapIpcHandler enforce strict sender and frame checks', async () => {
  const fakeWebContents = { id: 1 };
  const otherWebContents = { id: 2 };
  let destroyed = false;
  const fakeWin = {
    webContents: fakeWebContents,
    isDestroyed: () => destroyed,
  };

  const validateSender = createSenderValidator(() => fakeWin);

  // Valid exact webContents and local index.html URLs (with spaces, query, hash)
  assert.equal(
    validateSender({
      sender: fakeWebContents,
      senderFrame: { url: 'file:///D:/my%20programs/IT-Department/src/renderer/index.html' },
    }),
    true
  );
  assert.equal(
    validateSender({
      sender: fakeWebContents,
      senderFrame: { url: 'file:///C:/Lab%20Tools/src/renderer/index.html?view=net#top' },
    }),
    true
  );

  // Wrong webContents
  assert.throws(() => validateSender({
    sender: otherWebContents,
    senderFrame: { url: 'file:///D:/IT/src/renderer/index.html' },
  }), /IPC sender rejected/);

  // Evil remote URL
  assert.throws(() => validateSender({
    sender: fakeWebContents,
    senderFrame: { url: 'https://evil.example/src/renderer/index.html' },
  }), /IPC sender rejected/);

  // Local non-index.html URL
  assert.throws(() => validateSender({
    sender: fakeWebContents,
    senderFrame: { url: 'file:///D:/IT/src/renderer/other.html' },
  }), /IPC sender rejected/);

  // Destroyed window
  destroyed = true;
  assert.throws(() => validateSender({
    sender: fakeWebContents,
    senderFrame: { url: 'file:///D:/IT/src/renderer/index.html' },
  }), /IPC sender rejected/);
  destroyed = false;

  // Null window
  const nullValidator = createSenderValidator(() => null);
  assert.throws(() => nullValidator({
    sender: fakeWebContents,
    senderFrame: { url: 'file:///D:/IT/src/renderer/index.html' },
  }), /IPC sender rejected/);

  // wrapIpcHandler rejects sender BEFORE validateArgs and handler run
  let validateCalled = false;
  let handlerCalled = false;
  const wrapped = wrapIpcHandler('test:secure', {
    getMainWindow: () => fakeWin,
    validateArgs: (args) => {
      validateCalled = true;
      return args;
    },
    handler: (_event, val) => {
      handlerCalled = true;
      return `ok:${val}`;
    },
  });

  await assert.rejects(
    wrapped({ sender: otherWebContents, senderFrame: { url: 'https://evil.example' } }, 'hello'),
    /IPC sender rejected/
  );
  assert.equal(validateCalled, false);
  assert.equal(handlerCalled, false);

  const okRes = await wrapped(
    { sender: fakeWebContents, senderFrame: { url: 'file:///D:/IT/src/renderer/index.html' } },
    'hello'
  );
  assert.equal(okRes, 'ok:hello');
  assert.equal(validateCalled, true);
  assert.equal(handlerCalled, true);
});

test('allowlists: diag scripts, AI args, network IDs, open folders, cleanup modes, settings', () => {
  // ALLOWED_DIAG_SCRIPTS (12)
  assert.equal(ALLOWED_DIAG_SCRIPTS.size, 12);
  assert.equal(ALLOWED_DIAG_SCRIPTS.has('diag_network.ps1'), true);
  assert.equal(ALLOWED_DIAG_SCRIPTS.has('../evil.ps1'), false);
  assert.equal(ALLOWED_DIAG_SCRIPTS.has('fix_run.ps1'), false);

  // validateAiArgs
  assert.ok(Object.keys(ALLOWED_AI_SCRIPTS).length >= 6);
  assert.deepEqual(validateAiArgs('ai_gpu.ps1', []), []);
  assert.deepEqual(
    validateAiArgs('ai_env_create.ps1', ['-Template', 'ml_basic', '-Offline']),
    ['-Template', 'ml_basic', '-Offline']
  );
  assert.throws(() => validateAiArgs('unknown_ai.ps1', []), /Disallowed AI script/);
  assert.throws(() => validateAiArgs('ai_env_create.ps1', ['-Template', '../bad']), /Invalid slug/);
  assert.throws(() => validateAiArgs('ai_gpu.ps1', ['-Extra', 'cmd']), /does not accept arguments/);
  assert.throws(() => validateAiArgs('ai_env_create.ps1', ['-Template', 'ml_basic', '-Injected']), /Invalid arguments/);
  assert.throws(() => validateAiArgs('ai_env_test.ps1', ['-Template', 'ml_basic', '-Offline']), /Invalid arguments/);

  // ALLOWED_NETWORK_ACTION_IDS (10)
  assert.equal(ALLOWED_NETWORK_ACTION_IDS.size, 10);
  for (const id of [
    'net_ping', 'net_dns', 'net_port', 'net_reach', 'net_trace',
    'net_wifi_profiles', 'net_adapters_ip', 'net_connections', 'net_subnet_scan', 'dns_flush',
  ]) {
    assert.equal(ALLOWED_NETWORK_ACTION_IDS.has(id), true, `Missing network action ID: ${id}`);
  }

  // ALLOWED_OPEN_FOLDERS
  assert.deepEqual([...ALLOWED_OPEN_FOLDERS].sort(), ['config', 'logs', 'reports', 'root']);
  assert.equal(ALLOWED_OPEN_FOLDERS.has('C:\\Windows'), false);

  // ALLOWED_CLEANUP_MODES
  assert.deepEqual([...ALLOWED_CLEANUP_MODES].sort(), ['Apply', 'Check', 'Persist', 'Remove']);

  // validateSettingsPartial
  const validSettings = validateSettingsPartial({
    theme: 'light',
    scanlines: true,
    fontScale: 1.2,
    installTimeoutSec: 300,
    logRetentionDays: 30,
    defaultInstallScope: 'user',
    labStandardPreset: 'ai_lab_standard',
  });
  assert.equal(validSettings.theme, 'light');
  assert.equal(validSettings.fontScale, 1.2);

  const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.throws(() => validateSettingsPartial(protoPayload), /Disallowed setting key: __proto__/);
  assert.equal(({}).polluted, undefined);
  assert.throws(() => validateSettingsPartial({ evilKey: 'x' }), /Disallowed setting key/);
  assert.throws(() => validateSettingsPartial({ fontScale: 3.0 }), /between 0\.7 and 1\.5/);
  assert.throws(() => validateSettingsPartial({ installTimeoutSec: 10 }), /between 60 and 7200/);
  assert.throws(() => validateSettingsPartial({ logRetentionDays: 0 }), /between 1 and 3650/);
});

test('path, report basename, mergeReportsCsv, action params, and uninstall validators', async () => {
  const dir = makeTempDir('ittoolkit-m0-paths-');
  const outsideDir = makeTempDir('ittoolkit-m0-outside-');
  try {
    const safeSub = path.join(dir, 'safe_sub');
    fs.mkdirSync(safeSub, { recursive: true });
    assert.equal(
      validateCanonicalPath(safeSub, { allowedRoots: [dir], forOpenPath: true }),
      fs.realpathSync(safeSub)
    );

    for (const ext of ['.pdf', '.html', '.csv', '.log', '.json', '.txt']) {
      const f = path.join(dir, `sample${ext}`);
      fs.writeFileSync(f, 'ok', 'utf8');
      assert.equal(
        validateCanonicalPath(f, { allowedRoots: [dir], forOpenPath: true }),
        fs.realpathSync(f)
      );
    }

    for (const ext of ['.exe', '.bat', '.ps1', '.cmd']) {
      const bad = path.join(dir, `bad${ext}`);
      fs.writeFileSync(bad, 'echo hi', 'utf8');
      assert.throws(
        () => validateCanonicalPath(bad, { allowedRoots: [dir], forOpenPath: true }),
        /not allowed/
      );
    }

    assert.throws(() => validateCanonicalPath('a\0b.txt', { allowedRoots: [dir] }), /null byte/);
    assert.throws(() => validateCanonicalPath('\\\\server\\share\\x.txt', { allowedRoots: [dir] }), /UNC/);

    const outsideFile = path.join(outsideDir, 'escape.txt');
    fs.writeFileSync(outsideFile, 'outside', 'utf8');
    assert.throws(
      () => validateCanonicalPath(outsideFile, { allowedRoots: [dir], forOpenPath: true }),
      /outside allowed/
    );

    // validateReportBasename
    const reportsDir = path.join(dir, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    assert.equal(validateReportBasename('report_1.json', reportsDir), 'report_1.json');
    assert.throws(() => validateReportBasename('../settings.json', reportsDir), /Invalid report filename/);
    assert.throws(() => validateReportBasename('sub/a.json', reportsDir), /Invalid report filename/);
    assert.throws(() => validateReportBasename('a.exe', reportsDir), /safe \.json basename/);

    // engine.mergeReportsCsv traversal blocked
    const engine = makeIsolatedEngine(dir);
    assert.throws(() => engine.mergeReportsCsv(['../settings.json']), /Invalid report filename/);

    // validateActionParams using real actions catalog
    const manifest = engine.loadActions();
    const byId = new Map(manifest.actions.map((a) => [a.id, a]));
    const autorunsAction = byId.get('internals_autoruns');
    const policyAction = byId.get('internals_policy_unlock');
    const vssAction = byId.get('storage_vss');
    const pingAction = byId.get('net_ping');

    assert.throws(() => validateActionParams(autorunsAction, { TestRunKeyPath: 'HKCU\\Bad' }), /not allowed from renderer/);
    assert.throws(() => validateActionParams(policyAction, { TestHivePrefix: 'HKCU\\Bad' }), /not allowed from renderer/);
    assert.throws(() => validateActionParams(vssAction, { TestSnapshotDir: 'C:\\Bad' }), /not allowed from renderer/);
    assert.throws(() => validateActionParams(pingAction, { Undeclared: 'abc' }), /Unknown parameter/);
    assert.throws(() => validateActionParams(pingAction, { Count: '4' }), /must be a finite number/);
    assert.throws(
      () => validateActionParams(pingAction, { _credentials: { username: 'u', password: 'p' } }),
      /Credentials are not accepted/
    );

    for (const credActionId of ['repair_domain_trust', 'domain_fix_toolkit', 'enable_local_admin']) {
      const act = byId.get(credActionId);
      assert.ok(act, `Missing action ${credActionId}`);
      const clean = validateActionParams(act, {
        _credentials: { username: 'LAB\\admin', password: 'secret' },
        _runId: 'run_ok-123',
      });
      assert.deepEqual(clean._credentials, { username: 'LAB\\admin', password: 'secret' });
      assert.equal(clean._runId, 'run_ok-123');
    }

    assert.throws(() => validateActionParams(pingAction, { _runId: '../bad' }), /Invalid _runId/);

    // Direct engine.runAction call still works cleanly
    const pingRes = await engine.runAction('net_ping', 'Apply', {
      Target: '127.0.0.1',
      Count: 1,
      TimeoutMs: 1000,
    });
    assert.equal(pingRes.status, 'ok');
    assert.equal(pingRes.id, 'net_ping');

    // validateUninstallAppPayload
    const inv = [
      {
        name: 'Sample Tool',
        wingetId: 'Vendor.SampleTool',
        uninstallString: 'msiexec /x {11111111-1111-1111-1111-111111111111}',
        quietUninstall: 'msiexec /x {11111111-1111-1111-1111-111111111111} /qn',
      },
    ];
    assert.throws(
      () => validateUninstallAppPayload({ name: 'Sample Tool', uninstallString: 'cmd.exe /c whoami' }, inv),
      /does not match scanned inventory/
    );
    assert.throws(
      () => validateUninstallAppPayload({ name: 'Sample Tool', quietUninstall: 'powershell.exe -c evil' }, inv),
      /does not match scanned inventory/
    );
    const matched = validateUninstallAppPayload({ name: 'Sample Tool', wingetId: 'Vendor.SampleTool' }, inv);
    assert.equal(matched.name, 'Sample Tool');

    // validateInstallerUninstallArgs
    assert.deepEqual(
      validateInstallerUninstallArgs(['-Method', 'winget', '-WingetId', '7zip.7zip']),
      ['-Method', 'winget', '-WingetId', '7zip.7zip']
    );
    assert.throws(
      () => validateInstallerUninstallArgs(['-Method', 'command', '-Command', 'calc.exe']),
      /not allowed from renderer/
    );
    assert.throws(
      () => validateInstallerUninstallArgs(['-Method', 'command', '-WingetId', '7zip.7zip']),
      /Only -Method winget/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('canonicalizeScriptPath accepts valid scripts and blocks traversal, wrong ext, nulls, and UNC', () => {
  const scriptsRoot = path.join(REPO_ROOT, 'scripts');
  const resolved = canonicalizeScriptPath(scriptsRoot, 'diag_network.ps1');
  assert.equal(path.resolve(resolved), path.resolve(scriptsRoot, 'diag_network.ps1'));

  assert.throws(() => canonicalizeScriptPath(scriptsRoot, '../package.json'), /Only \.ps1|traversal/);
  assert.throws(() => canonicalizeScriptPath(scriptsRoot, '../evil.ps1'), /traversal/);
  assert.throws(() => canonicalizeScriptPath(scriptsRoot, 'foo.txt'), /Only \.ps1/);
  assert.throws(() => canonicalizeScriptPath(scriptsRoot, 'diag\0network.ps1'), /Invalid script path/);
  assert.throws(() => canonicalizeScriptPath(scriptsRoot, '\\\\server\\share\\evil.ps1'), /UNC/);
});

test('redactSensitiveText, redactObject, engine.log, and engine.appendAuditEntry redact secrets safely', () => {
  const dir = makeTempDir('ittoolkit-m0-redact-');
  try {
    const samplePem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtoken\n-----END RSA PRIVATE KEY-----';
    const sampleBitlocker = '123456-234567-345678-456789-567890-678901-789012-890123';
    const sampleWifi = '    Key Content            : mypass12345';
    const sampleBearer = 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig';
    const sampleJson = '{"user":"admin","password":"SuperSecretValue!"}';
    const sampleEnv = 'ITTOOLKIT_DOMAIN_PASS=DomainSecret99';
    const sampleCli = 'powershell.exe -File x.ps1 -Password CliSecretValue!';

    const combined = [samplePem, sampleBitlocker, sampleWifi, sampleBearer, sampleJson, sampleEnv, sampleCli].join('\n');
    const redacted = redactSensitiveText(combined);

    assert.ok(!redacted.includes('MIIEowIBAAKCAQEAtoken'));
    assert.ok(redacted.includes('[REDACTED_PRIVATE_KEY]'));
    assert.ok(!redacted.includes(sampleBitlocker));
    assert.ok(redacted.includes('[REDACTED_RECOVERY_KEY]'));
    assert.ok(!redacted.includes('mypass12345'));
    assert.ok(redacted.includes('Key Content : [REDACTED]'));
    assert.ok(!redacted.includes('eyJhbGciOiJIUzI1NiJ9'));
    assert.ok(redacted.includes('Bearer [REDACTED]'));
    assert.ok(!redacted.includes('SuperSecretValue!'));
    assert.ok(!redacted.includes('DomainSecret99'));
    assert.ok(!redacted.includes('CliSecretValue!'));

    // redactObject handles sensitive keys and cyclic references
    const cyclic = {
      ok: true,
      password: 'plainPassword',
      nested: { note: 'Key Content : wifiSecret', recovery_key: sampleBitlocker },
    };
    cyclic.self = cyclic;
    const redObj = redactObject(cyclic);
    assert.equal(redObj.ok, true);
    assert.equal(redObj.password, '[REDACTED]');
    assert.equal(redObj.nested.recovery_key, '[REDACTED]');
    assert.ok(!redObj.nested.note.includes('wifiSecret'));
    assert.equal(redObj.self, '[Circular]');

    // engine.log & engine.appendAuditEntry redact stored entries and disk files
    const engine = makeIsolatedEngine(dir);
    const logMsg = `Bearer secretTok999 ITTOOLKIT_DOMAIN_PASS=EnvPass888 ${sampleBitlocker}`;
    const logEntry = engine.log('INFO', 'SecTest', logMsg);
    assert.ok(!logEntry.message.includes('secretTok999'));
    assert.ok(!logEntry.message.includes('EnvPass888'));
    assert.ok(!logEntry.message.includes(sampleBitlocker));
    const logDisk = fs.readFileSync(engine.logFilePath, 'utf8');
    assert.ok(!logDisk.includes('secretTok999'));
    assert.ok(!logDisk.includes('EnvPass888'));
    assert.ok(!logDisk.includes(sampleBitlocker));

    const auditEntry = engine.appendAuditEntry({
      actionId: 'sec_test',
      mode: 'Apply',
      status: 'ok',
      summary: 'Key Content : auditWifiSecret -Password auditCliSecret',
      changed: [{ key: 'password', target: 'acct', after: 'jsonSecret' }],
      bytesFreed: 0,
    });
    assert.ok(!auditEntry.summary.includes('auditWifiSecret'));
    assert.ok(!auditEntry.summary.includes('auditCliSecret'));
    const auditDisk = fs.readFileSync(engine.auditFilePath, 'utf8');
    assert.ok(!auditDisk.includes('auditWifiSecret'));
    assert.ok(!auditDisk.includes('auditCliSecret'));
    assert.ok(!auditDisk.includes('jsonSecret'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ITK-004 normalizeOperationResult, runScript, and runAction preserve normalized & legacy contract', async () => {
  const dir = makeTempDir('ittoolkit-m0-norm-');
  try {
    const unit = normalizeOperationResult({
      id: 'demo',
      status: 'warn',
      summary: 'Minor warning',
      data: { jsonPath: 'C:\\out\\r.json' },
      messages: ['msg1'],
    }, { durationMs: 42 });
    assertNormalizedContract(unit);
    assert.equal(unit.id, 'demo');
    assert.equal(unit.status, 'warn');
    assert.equal(unit.durationMs, 42);
    assert.deepEqual(unit.warnings, ['Minor warning']);
    assert.equal(unit.outputs.length, 1);
    assert.equal(unit.outputs[0].kind, 'json');

    const engine = makeIsolatedEngine(dir);

    // runScript success path
    const scriptOk = await engine.runScript('net_ping.ps1', ['-Target', '127.0.0.1', '-Count', '1', '-TimeoutMs', '1000']);
    assertNormalizedContract(scriptOk);
    assert.equal(scriptOk.status, 'ok');

    // runScript invalid script path early-return error path
    const scriptErr = await engine.runScript('../evil.ps1', []);
    assertNormalizedContract(scriptErr);
    assert.equal(scriptErr.status, 'error');
    assert.equal(scriptErr.data.badArgs, true);

    // runAction success path
    const actionOk = await engine.runAction('net_ping', 'Apply', { Target: '127.0.0.1', Count: 1, TimeoutMs: 1000 });
    assertNormalizedContract(actionOk);
    assert.equal(actionOk.status, 'ok');

    // runAction unknown actionId early-return error path
    const actionErr = await engine.runAction('nonexistent_action_id', 'Apply', {});
    assertNormalizedContract(actionErr);
    assert.equal(actionErr.status, 'error');
    assert.equal(actionErr.data.badArgs, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('classifyInstallerTrust returns Verified, Signed, Unknown, and Invalid accurately', () => {
  assert.equal(
    classifyInstallerTrust({
      expectedSha256: 'abc123',
      actualSha256: 'ABC123',
      signatureInfo: { status: 'Unknown', publisher: '' },
    }).trustState,
    'Verified'
  );

  assert.equal(
    classifyInstallerTrust({
      expectedSha256: '',
      actualSha256: '',
      signatureInfo: { status: 'Valid', publisher: 'CN=Test Pub' },
    }).trustState,
    'Signed'
  );

  assert.equal(
    classifyInstallerTrust({
      expectedSha256: '',
      actualSha256: '',
      signatureInfo: { status: 'NotSigned', publisher: '' },
    }).trustState,
    'Unknown'
  );

  assert.equal(
    classifyInstallerTrust({
      expectedSha256: 'aaaa',
      actualSha256: 'bbbb',
      signatureInfo: { status: 'Valid', publisher: 'CN=Test Pub' },
    }).trustState,
    'Invalid'
  );

  assert.equal(
    classifyInstallerTrust({
      expectedSha256: '',
      actualSha256: '',
      signatureInfo: { status: 'NotTrusted', publisher: 'CN=Bad Pub', statusMessage: 'Untrusted root' },
    }).trustState,
    'Invalid'
  );
});

test('cancelProcess terminates an in-flight script promptly and returns cancelled warn result', { timeout: 20000 }, async () => {
  const dir = makeTempDir('ittoolkit-m0-cancel-');
  try {
    const engine = makeIsolatedEngine(dir);
    const start = Date.now();
    let cancelReturned = false;
    const cancelTimer = setTimeout(() => {
      cancelReturned = engine.cancelProcess('cancel_test_1');
    }, 200);

    const res = await engine.runScript(
      'net_ping.ps1',
      ['-Target', '127.0.0.1', '-Count', '20', '-TimeoutMs', '1000'],
      30000,
      null,
      { runId: 'cancel_test_1' }
    );
    clearTimeout(cancelTimer);
    const elapsed = Date.now() - start;

    assert.equal(cancelReturned, true);
    assert.equal(res.status, 'warn');
    assert.equal(res.data.cancelled, true);
    assert.ok(elapsed < 15000, `Expected quick cancellation, took ${elapsed}ms`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('privilege matrix consistency across catalog/actions.json and audit docs exist', () => {
  const dir = makeTempDir('ittoolkit-m0-matrix-');
  try {
    const engine = makeIsolatedEngine(dir);
    const manifest = engine.loadActions();
    assert.deepEqual(manifest.errors, []);
    assert.ok(manifest.actions.length > 0);

    const validRisks = new Set(['safe', 'caution', 'destructive']);
    const scriptsRoot = path.join(REPO_ROOT, 'scripts');

    for (const action of manifest.actions) {
      assert.equal(typeof action.needsAdmin, 'boolean', `${action.id}.needsAdmin must be boolean`);
      assert.ok(validRisks.has(action.risk), `${action.id}.risk invalid: ${action.risk}`);
      assert.equal(typeof action.supportsPreview, 'boolean', `${action.id}.supportsPreview must be boolean`);
      assert.equal(typeof action.supportsUndo, 'boolean', `${action.id}.supportsUndo must be boolean`);
      const scriptPath = path.join(scriptsRoot, action.script);
      assert.ok(fs.existsSync(scriptPath), `${action.id} script missing: ${scriptPath}`);
    }

    for (const docName of ['BASELINE_AUDIT.md', 'PRIVILEGE_MATRIX.md']) {
      const docPath = path.join(REPO_ROOT, 'docs', docName);
      assert.ok(fs.existsSync(docPath), `Missing docs/${docName}`);
      const stat = fs.statSync(docPath);
      assert.ok(stat.size > 0, `docs/${docName} must be non-empty`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
