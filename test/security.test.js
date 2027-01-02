'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { ToolkitEngine, DEFAULT_SETTINGS } = require('../src/main/engine');
const {
  normalizeActionMetadata,
  normalizeOperationResult,
} = require('../src/shared/schemas/action-result');
const {
  redactSensitiveText,
  redactSensitiveArgs,
  redactSensitiveObject,
} = require('../src/main/services/redaction');
const {
  TRUST_STATES,
  classifyInstallerTrust,
} = require('../src/main/services/installer-trust');
const {
  validateIpcSender,
  assertSafeRelativeScript,
  validateOpenPath,
  validateOpenFolder,
  validateDiagRunOne,
  validateAiTabCall,
  validateAiDeleteEnv,
  validateSettingsPartial,
  validateActionRun,
  validateReportFileNames,
  validateWingetUninstallPayload,
} = require('../src/main/ipc/security');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempToolkit() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-sec-'));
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

test('standard-user default: autoElevateOnStart defaults to false', () => {
  assert.equal(DEFAULT_SETTINGS.autoElevateOnStart, false);
});

test('normalizeActionMetadata fills timeoutMs, prerequisites, verification, and rollbackNote', () => {
  const safe = normalizeActionMetadata({
    id: 'net_ping',
    category: 'network',
    risk: 'safe',
    needsAdmin: false,
    supportsPreview: false,
    supportsUndo: false,
    script: 'net_ping.ps1',
    estimatedSeconds: 8,
  });
  assert.equal(safe.timeoutMs, 60000);
  assert.deepEqual(safe.prerequisites, []);
  assert.equal(safe.verification, null);
  assert.match(safe.rollbackNote, /Read-only/i);

  const undoable = normalizeActionMetadata({
    id: 'wu_reset',
    category: 'repair',
    risk: 'caution',
    needsAdmin: true,
    supportsPreview: true,
    supportsUndo: true,
    script: 'reset_wu.ps1',
    tags: ['authorized'],
  });
  assert.equal(undoable.timeoutMs, 600000);
  assert.ok(undoable.prerequisites.includes('Administrator privileges'));
  assert.ok(undoable.prerequisites.includes('Explicit authorization'));
  assert.match(undoable.rollbackNote, /Undo snapshot/i);
});

test('normalizeOperationResult preserves legacy fields and adds v2 metadata', () => {
  const res = normalizeOperationResult({
    id: 'diag_net',
    status: 'warn',
    summary: 'Slow DNS',
    data: {
      tests: [
        { id: 't1', name: 'DNS', status: 'warn', summary: '800ms', messages: 'single' },
      ],
    },
    messages: 'top message',
    changed: 'one-change',
    bytesFreed: 42,
    durationMs: 123.4,
  }, { mode: 'Apply', verified: true, rollbackRef: 'snap_1', outputRef: 'out.json' });

  assert.equal(res.id, 'diag_net');
  assert.equal(res.status, 'warn');
  assert.equal(res.bytesFreed, 42);
  assert.equal(res.durationMs, 123);
  assert.deepEqual(res.messages, ['top message']);
  assert.deepEqual(res.changed, ['one-change']);
  assert.deepEqual(res.data.tests[0].messages, ['single']);
  assert.equal(res.resultSchemaVersion, 2);
  assert.equal(res.findings.length, 1);
  assert.equal(res.warnings.length, 1);
  assert.deepEqual(res.changes, ['one-change']);
  assert.deepEqual(res.verification, { verified: true, status: 'warn', summary: 'Slow DNS' });
  assert.equal(res.rollbackRef, 'snap_1');
  assert.equal(res.outputRef, 'out.json');
});

test('redaction masks Wi-Fi keys, BitLocker keys, bearer tokens, passwords, and CLI flags', () => {
  const raw = [
    'Key Content            : SuperSecretWifi123',
    'Recovery key: 123456-234567-345678-456789-567890-678901-789012-890123',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456',
    'password=myPlainPassword',
    '-UndoJson {"secret":"abc"}',
  ].join('\n');

  const redacted = redactSensitiveText(raw);
  assert.ok(!redacted.includes('SuperSecretWifi123'));
  assert.ok(!redacted.includes('123456-234567-345678-456789-567890-678901-789012-890123'));
  assert.ok(!redacted.includes('eyJhbGciOiJIUzI1NiJ9'));
  assert.ok(!redacted.includes('myPlainPassword'));
  assert.ok(!redacted.includes('"abc"'));

  const args = redactSensitiveArgs(['-Mode', 'Apply', '-Password', 'hunter2', '-UndoJson', '{"a":1}', '-Target', '8.8.8.8']);
  assert.deepEqual(args, ['-Mode', 'Apply', '-Password', '[REDACTED]', '-UndoJson', '[REDACTED]', '-Target', '8.8.8.8']);

  const obj = redactSensitiveObject({ nested: { token: 'xyz', ok: true, recoveryKey: '111111-222222' } });
  assert.equal(obj.nested.token, '[REDACTED]');
  assert.equal(obj.nested.recoveryKey, '[REDACTED]');
  assert.equal(obj.nested.ok, true);
});

test('classifyInstallerTrust returns Verified, Signed, Unknown, or Invalid properly', () => {
  assert.equal(classifyInstallerTrust({ hasManifestSha256: true, sha256Matched: true }), TRUST_STATES.VERIFIED);
  assert.equal(classifyInstallerTrust({ hasManifestSha256: true, sha256Matched: false }), TRUST_STATES.INVALID);
  assert.equal(classifyInstallerTrust({ authenticodeStatus: 'HashMismatch' }), TRUST_STATES.INVALID);
  assert.equal(classifyInstallerTrust({ authenticodeStatus: 'Valid' }), TRUST_STATES.SIGNED);
  assert.equal(classifyInstallerTrust({ isLocalDiscovered: true }), TRUST_STATES.UNKNOWN);
  assert.equal(classifyInstallerTrust({}), TRUST_STATES.UNKNOWN);
});

test('validateIpcSender accepts main window renderer file URL and rejects foreign senders/frames', () => {
  const rendererDir = path.join(REPO_ROOT, 'src', 'renderer');
  const mainFrame = { url: pathToFileURL(path.join(rendererDir, 'index.html')).href };
  const win = {
    isDestroyed: () => false,
    webContents: { id: 42, mainFrame },
  };

  assert.equal(validateIpcSender({ sender: { id: 42 }, senderFrame: mainFrame }, () => win, rendererDir), true);
  assert.throws(() => validateIpcSender({ sender: { id: 99 }, senderFrame: mainFrame }, () => win, rendererDir), /Unauthorized/);
  assert.throws(() => validateIpcSender({ sender: { id: 42 }, senderFrame: { url: 'https://evil.example/' } }, () => win, rendererDir), /Unauthorized/);
  assert.throws(() => validateIpcSender({ sender: { id: 42 }, senderFrame: { url: pathToFileURL('/etc/passwd').href } }, () => win, rendererDir), /Unauthorized/);
  assert.throws(() => validateIpcSender({ sender: { id: 42 }, senderFrame: { ...mainFrame } }, () => win, rendererDir), /Unauthorized/);
});

test('script allowlist, path containment, openPath, and openFolder block traversal and executables', () => {
  const scriptsRoot = path.join(REPO_ROOT, 'scripts');
  assert.ok(assertSafeRelativeScript('net_ping.ps1', scriptsRoot).endsWith('net_ping.ps1'));
  assert.throws(() => assertSafeRelativeScript('../package.json', scriptsRoot));
  assert.throws(() => assertSafeRelativeScript('..\\evil.ps1', scriptsRoot));
  assert.throws(() => assertSafeRelativeScript('/etc/evil.ps1', scriptsRoot));
  assert.throws(() => assertSafeRelativeScript('C:\\Windows\\System32\\evil.ps1', scriptsRoot));
  assert.throws(() => assertSafeRelativeScript('not_a_script.js', scriptsRoot));

  assert.throws(() => validateOpenPath('javascript:alert(1)'));
  assert.throws(() => validateOpenPath('ms-msdt:/id PCWDiagnostic'));
  assert.throws(() => validateOpenPath('/tmp/payload.exe'));
  assert.throws(() => validateOpenPath('C:\\Temp\\run.ps1'));
  assert.ok(validateOpenPath('/tmp/report.html').endsWith('report.html'));
  assert.ok(validateOpenPath('C:\\Reports\\out.pdf').toLowerCase().endsWith('out.pdf'));

  const roots = { writableRoot: '/tmp/tk', externalRoot: '/tmp/usb' };
  assert.equal(validateOpenFolder('reports', roots), path.join('/tmp/tk', 'reports'));
  assert.equal(validateOpenFolder('/tmp/tk/logs', roots), '/tmp/tk/logs');
  assert.throws(() => validateOpenFolder('/etc', roots));
});

test('payload validators reject malformed/disallowed diag, ai, action, settings, uninstall, and report inputs', () => {
  assert.equal(validateDiagRunOne('diag_network.ps1', 'net_dns'), true);
  assert.throws(() => validateDiagRunOne('reset_net.ps1', ''));
  assert.throws(() => validateDiagRunOne('diag_network.ps1', 'bad;id'));

  assert.equal(validateAiTabCall('ai_gpu.ps1', []), true);
  assert.equal(validateAiTabCall('ai_env_create.ps1', ['-Template', 'ml_basic', '-Offline']), true);
  assert.throws(() => validateAiTabCall('ai_gpu.ps1', ['-Extra', 'x']));
  assert.throws(() => validateAiTabCall('evil.ps1', []));
  assert.throws(() => validateAiTabCall('ai_env_test.ps1', ['-Template', 'invalid_env']));
  assert.equal(validateAiDeleteEnv('cv'), true);
  assert.throws(() => validateAiDeleteEnv('../all'));

  assert.equal(validateActionRun('net_ping', 'Apply', { Count: 2 }), true);
  assert.throws(() => validateActionRun('bad id!', 'Apply', {}));
  assert.throws(() => validateActionRun('net_ping', 'Exec', {}));

  const clean = validateSettingsPartial({ theme: 'light', fontScale: 1.15, unknownKey: 'ignored' }, DEFAULT_SETTINGS);
  assert.deepEqual(clean, { theme: 'light', fontScale: 1.15 });
  assert.throws(() => validateSettingsPartial({ fontScale: 99 }, DEFAULT_SETTINGS));
  assert.throws(() => validateSettingsPartial(JSON.parse('{"__proto__":{"polluted":true}}'), DEFAULT_SETTINGS));

  assert.deepEqual(validateWingetUninstallPayload({ method: 'winget', wingetId: '7zip.7zip' }), ['-Method', 'winget', '-WingetId', '7zip.7zip']);
  assert.throws(() => validateWingetUninstallPayload({ method: 'command', command: 'calc.exe' }));
  assert.throws(() => validateWingetUninstallPayload(['-Method', 'command', '-Command', 'calc.exe']));

  assert.deepEqual(validateReportFileNames(['pc1.json', 'pc2.json']), ['pc1.json', 'pc2.json']);
  assert.throws(() => validateReportFileNames(['../secret.json']));
  assert.throws(() => validateReportFileNames(['sub/pc1.json']));
});

test('ToolkitEngine runScript blocks traversal/unlisted scripts, logs redact secrets, and mergeReportsCsv blocks traversal', async () => {
  const dir = makeTempToolkit();
  try {
    const engine = makeEngine(dir);

    // Log redaction
    const entry = engine.log('INFO', 'Test', 'Wi-Fi Key Content : MyWifiPass999');
    assert.ok(!entry.line.includes('MyWifiPass999'));
    assert.ok(entry.line.includes('[REDACTED]'));

    // Unlisted script rejected
    const unlisted = await engine.runScript('evil_unlisted.ps1', []);
    assert.equal(unlisted.status, 'error');
    assert.equal(unlisted.data.badArgs, true);

    // Traversal rejected
    const trav = await engine.runScript('../outside.ps1', []);
    assert.equal(trav.status, 'error');
    assert.equal(trav.data.badArgs, true);

    // mergeReportsCsv rejects traversal
    assert.throws(() => engine.mergeReportsCsv(['../config/settings.json']));

    // Locally discovered installer defaults to Unknown (verified: false)
    const instDir = path.join(dir, 'installers');
    fs.mkdirSync(instDir, { recursive: true });
    fs.writeFileSync(path.join(instDir, 'mystery.exe'), 'fake-binary');
    fs.writeFileSync(path.join(dir, 'catalog', 'apps.json'), JSON.stringify({ schemaVersion: 1, apps: [] }));
    fs.writeFileSync(path.join(dir, 'catalog', 'presets.json'), JSON.stringify({ presets: [] }));
    const cat = engine.loadCatalog();
    const discovered = cat.apps.find((a) => a.id === 'mystery');
    assert.ok(discovered);
    assert.equal(discovered.verified, false);
    assert.equal(discovered.trustState, TRUST_STATES.UNKNOWN);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
