'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');
const {
  FleetEngine,
  ALLOWED_REMOTE_DIAG_ACTIONS,
  validateMeshServerUrl,
  computeJobSignature,
} = require('../src/main/engine/fleet-engine');

const REPO_ROOT = path.resolve(__dirname, '..');
const PS_EXE = path.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
);

function makeTempDir(prefix = 'ittoolkit-m8-') {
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

function runCredStore(args, stdinText = undefined) {
  const scriptPath = path.join(REPO_ROOT, 'scripts', 'cred_store.ps1');
  const opts = {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  };
  if (stdinText !== undefined) {
    opts.input = stdinText;
  }
  const proc = spawnSync(
    PS_EXE,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...args],
    opts
  );
  assert.equal(proc.status, 0, `cred_store.ps1 exited ${proc.status}: ${proc.stderr || proc.stdout}`);
  const lines = String(proc.stdout || '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line.startsWith('RESULT:')) {
      return JSON.parse(line.slice('RESULT:'.length).trim());
    }
    if (line.startsWith('{') && line.endsWith('}')) {
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === 'object' && 'status' in obj) return obj;
      } catch (_) {}
    }
  }
  throw new Error(`No RESULT JSON from cred_store.ps1: ${proc.stdout}`);
}

function createMockCredRunner(initial = null) {
  let stored = initial;
  const calls = [];
  const runner = async ({ operation, storePath, stdin }) => {
    calls.push({ operation, storePath, hasStdin: typeof stdin === 'string' });
    if (operation === 'Status') {
      return {
        status: 'ok',
        data: {
          exists: Boolean(stored),
          bytes: stored ? Buffer.byteLength(stored, 'utf8') : 0,
          updatedAt: stored ? new Date().toISOString() : null,
        },
      };
    }
    if (operation === 'Save') {
      if (!stdin) return { status: 'fail', data: { exists: false } };
      stored = stdin;
      return {
        status: 'ok',
        data: { exists: true, updatedAt: new Date().toISOString() },
      };
    }
    if (operation === 'Load') {
      return {
        status: 'ok',
        data: { exists: Boolean(stored), secret: stored },
      };
    }
    if (operation === 'Delete') {
      stored = null;
      return { status: 'ok', data: { exists: false, deleted: true } };
    }
    return { status: 'fail', data: {} };
  };
  return { runner, calls, getStored: () => stored };
}

test('PowerShell 5.1 AST parser reports 0 syntax errors on scripts/cred_store.ps1', () => {
  const filePath = path.join(REPO_ROOT, 'scripts', 'cred_store.ps1');
  const res = runPsCommand([
    `$f = '${filePath.replace(/'/g, "''")}'`,
    '$tokens = $null; $parseErrs = $null',
    '$null = [System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$tokens, [ref]$parseErrs)',
    '$errors = @($parseErrs | ForEach-Object { "$f`:$($_.Extent.StartLineNumber): $($_.Message)" })',
    'ConvertTo-Json -InputObject @($errors) -Compress',
  ].join('\n'));
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout.trim()), []);
});

test('live DPAPI roundtrip on scripts/cred_store.ps1 in isolated temp dir', { timeout: 60000 }, () => {
  const dir = makeTempDir('ittoolkit-m8-dpapi-');
  const storePath = path.join(dir, 'fleet_cred.dpapi');
  const sentinelSecret = 'UNIT_TEST_SECRET_SENTINEL_98765_XY';
  const payload = JSON.stringify({ username: 'lab-admin', tokenOrPassword: sentinelSecret });

  try {
    // Rejected without -ReadSecretFromStdin
    const missingFlag = runCredStore(['-Operation', 'Save', '-StorePath', storePath], payload);
    assert.equal(missingFlag.status, 'fail');

    // Rejected on protected path
    const protectedRes = runCredStore(
      [
        '-Operation', 'Save',
        '-StorePath', path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'ittoolkit_should_fail.dpapi'),
        '-ReadSecretFromStdin',
      ],
      payload
    );
    assert.equal(protectedRes.status, 'fail');

    // Save via stdin
    const saveRes = runCredStore(
      ['-Operation', 'Save', '-StorePath', storePath, '-ReadSecretFromStdin'],
      payload
    );
    assert.equal(saveRes.status, 'ok', saveRes.summary);
    assert.equal(saveRes.data.exists, true);
    assert.ok(fs.existsSync(storePath), 'DPAPI blob must exist on disk');

    // Must NOT be plaintext on disk
    const rawBytes = fs.readFileSync(storePath);
    assert.equal(rawBytes.includes(Buffer.from(sentinelSecret, 'utf8')), false, 'Secret must not appear as UTF-8 plaintext');
    assert.equal(rawBytes.includes(Buffer.from(sentinelSecret, 'utf16le')), false, 'Secret must not appear as UTF-16LE plaintext');
    assert.equal(rawBytes.includes(Buffer.from('lab-admin', 'utf8')), false, 'Username must not appear as plaintext');

    // Status
    const statusRes = runCredStore(['-Operation', 'Status', '-StorePath', storePath]);
    assert.equal(statusRes.status, 'ok');
    assert.equal(statusRes.data.exists, true);
    assert.ok(statusRes.data.bytes > 0);

    // Load
    const loadRes = runCredStore(['-Operation', 'Load', '-StorePath', storePath]);
    assert.equal(loadRes.status, 'ok');
    assert.equal(loadRes.data.exists, true);
    const decoded = JSON.parse(loadRes.data.secret);
    assert.equal(decoded.username, 'lab-admin');
    assert.equal(decoded.tokenOrPassword, sentinelSecret);

    // Delete
    const delRes = runCredStore(['-Operation', 'Delete', '-StorePath', storePath]);
    assert.equal(delRes.status, 'ok');
    assert.equal(delRes.data.deleted, true);
    assert.equal(delRes.data.exists, false);
    assert.equal(fs.existsSync(storePath), false, 'DPAPI blob must be removed on Delete');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validateMeshServerUrl enforces HTTPS (except localhost/127.0.0.1) and rejects credentials, javascript:, query strings', () => {
  assert.equal(validateMeshServerUrl('https://mesh.campus.edu/'), 'https://mesh.campus.edu');
  assert.equal(validateMeshServerUrl('https://mesh.campus.edu:8443/api'), 'https://mesh.campus.edu:8443/api');
  assert.equal(validateMeshServerUrl('http://localhost:8080/'), 'http://localhost:8080');
  assert.equal(validateMeshServerUrl('http://127.0.0.1:4430'), 'http://127.0.0.1:4430');

  assert.throws(() => validateMeshServerUrl('http://remote.example'), /HTTPS/i);
  assert.throws(() => validateMeshServerUrl('https://user:pass@mesh.campus.edu'), /credentials/i);
  assert.throws(() => validateMeshServerUrl('https://@mesh.campus.edu'), /credentials/i);
  assert.throws(() => validateMeshServerUrl('javascript:alert(1)'), /scheme|https/i);
  assert.throws(() => validateMeshServerUrl('https://mesh.campus.edu?token=abc'), /query/i);
  assert.throws(() => validateMeshServerUrl('https://mesh.campus.edu#frag'), /fragment/i);
});

test('FleetEngine standalone default, config secret stripping, credentials lifecycle, and syncDevices reconciliation', async () => {
  const dir = makeTempDir('ittoolkit-m8-sync-');
  try {
    const engine = makeIsolatedEngine(dir);
    const audits = [];
    const origAudit = engine.appendAuditEntry.bind(engine);
    engine.appendAuditEntry = (entry) => {
      audits.push(entry);
      return origAudit(entry);
    };

    // Seed M6 asset to verify machineId mapping
    engine.assets._saveStore({
      schemaVersion: 1,
      assets: {
        pc_lab_asset_01: {
          machineId: 'pc_lab_asset_01',
          computerName: 'LAB1-PC01',
          maintenanceHistory: [],
          attachedReports: [],
        },
      },
    });

    let networkCalls = 0;
    let inventoryPayload = { groups: [], devices: [] };
    const mockCred = createMockCredRunner();
    const transport = {
      async testConnection() {
        networkCalls += 1;
        return { ok: true, serverVersion: '1.1.0', groupCount: 1, latencyMs: 12 };
      },
      async fetchInventory() {
        networkCalls += 1;
        return inventoryPayload;
      },
      async runAction() {
        networkCalls += 1;
        return { status: 'ok', summary: 'ok', data: {} };
      },
    };

    const fleet = new FleetEngine(engine, { transport, credRunner: mockCred.runner });

    // Standalone-inactive default: zero network calls
    const defCfg = await fleet.getConfig();
    assert.equal(defCfg.enabled, false);
    assert.equal(defCfg.credentialsStored, false);

    const disabledConn = await fleet.testConnection();
    assert.equal(disabledConn.ok, false);
    assert.equal(disabledConn.enabled, false);
    await assert.rejects(() => fleet.syncDevices(), /disabled/i);
    assert.equal(networkCalls, 0);

    // saveConfig strips secret keys both in return value and on disk
    const savedCfg = await fleet.saveConfig({
      enabled: true,
      serverUrl: 'https://mesh.campus.edu/',
      allowedGroups: ['Lab-1'],
      role: 'admin',
      maxConcurrency: 2,
      token: 'SHOULD_STRIP',
      password: 'SHOULD_STRIP',
      apiKey: 'SHOULD_STRIP',
    });
    assert.equal(savedCfg.enabled, true);
    assert.equal(savedCfg.serverUrl, 'https://mesh.campus.edu');
    assert.equal('token' in savedCfg, false);
    assert.equal('password' in savedCfg, false);
    assert.equal('apiKey' in savedCfg, false);

    const diskCfg = fs.readFileSync(path.join(dir, 'config', 'fleet_config.json'), 'utf8');
    assert.equal(diskCfg.includes('SHOULD_STRIP'), false);

    // saveCredentials / clearCredentials
    const credSave = await fleet.saveCredentials({ username: 'ops', tokenOrPassword: 'MOCK_DPAPI_VALUE_123' });
    assert.equal(credSave.ok, true);
    assert.equal((await fleet.getConfig()).credentialsStored, true);
    assert.ok(audits.some((a) => a.actionId === 'fleet_credentials_save'));

    const credClear = await fleet.clearCredentials();
    assert.equal(credClear.ok, true);
    assert.equal((await fleet.getConfig()).credentialsStored, false);
    assert.ok(audits.some((a) => a.actionId === 'fleet_credentials_clear'));

    // Re-save creds for sync
    await fleet.saveCredentials({ username: 'ops', tokenOrPassword: 'MOCK_DPAPI_VALUE_456' });

    // Initial sync: 2 new devices (one maps to M6 machineId), 1 out-of-group filtered out
    inventoryPayload = {
      groups: [
        { _id: 'g1', name: 'Lab-1' },
        { _id: 'g2', name: 'Excluded-Lab' },
      ],
      devices: [
        { _id: 'n1', name: 'LAB1-PC01', meshid: 'g1', online: true, serialNumber: 'SN-AAA111' },
        { _id: 'n2', name: 'LAB1-PC02', meshid: 'g1', online: true, serialNumber: 'SN-BBB222' },
        { _id: 'n_skip', name: 'EXCL-PC01', meshid: 'g2', online: true, serialNumber: 'SN-ZZZ999' },
      ],
    };
    const sync1 = await fleet.syncDevices();
    assert.equal(sync1.counts.active, 2);
    assert.equal(sync1.counts.new, 2);
    assert.equal(sync1.devices.find((d) => d.nodeId === 'n1').machineId, 'pc_lab_asset_01');

    // Second sync: n1 renamed, n2 removed (tombstoned), n3 & n4 duplicates (same serial + name)
    inventoryPayload = {
      groups: [{ _id: 'g1', name: 'Lab-1' }],
      devices: [
        { _id: 'n1', name: 'LAB1-PC01-NEW', meshid: 'g1', online: true, serialNumber: 'SN-AAA111' },
        { _id: 'n3', name: 'LAB1-DUP', meshid: 'g1', online: true, serialNumber: 'SN-DUP001' },
        { _id: 'n4', name: 'LAB1-DUP', meshid: 'g1', online: false, serialNumber: 'SN-DUP001' },
      ],
    };
    const sync2 = await fleet.syncDevices();
    assert.equal(sync2.counts.active, 3);
    assert.equal(sync2.counts.renamed, 1);
    assert.equal(sync2.counts.deleted, 1);
    assert.equal(sync2.counts.duplicates, 2);

    const renamed = sync2.devices.find((d) => d.nodeId === 'n1');
    assert.equal(renamed.syncState, 'renamed');
    assert.equal(renamed.renamedFrom, 'LAB1-PC01');
    assert.ok(renamed.previousNames.includes('LAB1-PC01'));
    assert.equal(renamed.machineId, 'pc_lab_asset_01');

    const dup = sync2.devices.find((d) => d.nodeId === 'n3');
    assert.equal(dup.isDuplicate, true);
    assert.ok(dup.duplicateFlags.includes('duplicate_serial'));
    assert.ok(dup.duplicateFlags.includes('duplicate_name'));

    const allWithDeleted = fleet.listDevices({ includeDeleted: true });
    const tombstoned = allWithDeleted.find((d) => d.nodeId === 'n2');
    assert.ok(tombstoned && tombstoned.tombstoned === true && tombstoned.syncState === 'deleted');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FleetEngine remote diagnostics allowlist, offline_skipped, expired jobs, and XSS-safe exportLabComparison', async () => {
  const dir = makeTempDir('ittoolkit-m8-diag-');
  try {
    const engine = makeIsolatedEngine(dir);
    const mockCred = createMockCredRunner(JSON.stringify({ username: 'ops', tokenOrPassword: 'TOK' }));
    const runCalls = [];
    const transport = {
      async fetchInventory() {
        return {
          groups: [{ _id: 'g1', name: 'Lab-XSS <script>alert(1)</script>' }],
          devices: [
            { _id: 'n_on', name: 'PC-ON <img src=x onerror=alert(1)>', meshid: 'g1', online: true },
            { _id: 'n_off', name: 'PC-OFF', meshid: 'g1', online: false },
          ],
        };
      },
      async runAction(req) {
        runCalls.push(req);
        return { status: 'ok', summary: 'Healthy', data: { healthScore: 92 } };
      },
    };

    const fleet = new FleetEngine(engine, { transport, credRunner: mockCred.runner });
    await fleet.saveConfig({ enabled: true, serverUrl: 'https://mesh.campus.edu', role: 'operator' });
    await fleet.syncDevices();

    // Enforce ALLOWED_REMOTE_DIAG_ACTIONS
    assert.ok(ALLOWED_REMOTE_DIAG_ACTIONS.has('diag_hardware'));
    await assert.rejects(
      () => fleet.runRemoteDiagnostic({ actionId: 'cmd.exe /c whoami', targetNodeIds: ['n_on'] }),
      /allowlisted/i
    );
    await assert.rejects(
      () => fleet.runRemoteDiagnostic({ actionId: 'net_reset', targetNodeIds: ['n_on'] }),
      /allowlisted/i
    );

    // Offline node skipped, online node executed
    const diagJob = await fleet.runRemoteDiagnostic({
      actionId: 'diag_hardware',
      targetNodeIds: ['n_on', 'n_off'],
    });
    assert.equal(diagJob.counts.ok, 1);
    assert.equal(diagJob.counts.offlineSkipped, 1);
    assert.equal(diagJob.resultsByNode.n_off.status, 'offline_skipped');
    assert.equal(runCalls.length, 1);
    assert.equal(runCalls[0].nodeId, 'n_on');

    // Expired job does not invoke transport
    const expiredJob = await fleet.runRemoteDiagnostic({
      actionId: 'diag_hardware',
      targetNodeIds: ['n_on'],
      expiresAt: new Date(Date.now() - 60000).toISOString(),
    });
    assert.equal(expiredJob.status, 'expired');
    assert.equal(expiredJob.counts.expired, 1);
    assert.equal(runCalls.length, 1);

    // XSS-safe exportLabComparison
    const exp = fleet.exportLabComparison('Lab-XSS <script>alert(1)</script>');
    assert.ok(fs.existsSync(exp.jsonPath));
    assert.ok(fs.existsSync(exp.htmlPath));
    const html = fs.readFileSync(exp.htmlPath, 'utf8');
    assert.equal(html.includes('<script>alert(1)</script>'), false);
    assert.equal(html.includes('<img src=x onerror=alert(1)>'), false);
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    const json = JSON.parse(fs.readFileSync(exp.jsonPath, 'utf8'));
    assert.equal(json.summary.totalDevices, 2);
    assert.equal(json.summary.averageHealthScore, 92);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FleetEngine M8.3 security gates, pilot-first rollout within maxConcurrency, and M8.4 dashboard/policies', async () => {
  const dir = makeTempDir('ittoolkit-m8-deploy-');
  try {
    const engine = makeIsolatedEngine(dir);
    const audits = [];
    const origAudit = engine.appendAuditEntry.bind(engine);
    engine.appendAuditEntry = (entry) => {
      audits.push(entry);
      return origAudit(entry);
    };

    const actions = engine.loadActions().actions;
    const destructiveAction = actions.find((a) => a.risk === 'destructive');
    const cautionAction = actions.find((a) => a.risk === 'caution');
    const safeAction = actions.find((a) => a.risk === 'safe');
    assert.ok(destructiveAction && cautionAction && safeAction);

    const mockCred = createMockCredRunner(JSON.stringify({ username: 'ops', tokenOrPassword: 'TOK' }));
    let pilotShouldFail = true;
    let activeInFlight = 0;
    let peakInFlight = 0;
    const executedNodes = [];

    const transport = {
      async fetchInventory() {
        return {
          groups: [{ _id: 'g1', name: 'Lab-A' }],
          devices: [
            { _id: 'p1', name: 'PC-1', meshid: 'g1', online: true },
            { _id: 'p2', name: 'PC-2', meshid: 'g1', online: true },
            { _id: 'p3', name: 'PC-3', meshid: 'g1', online: true },
            { _id: 'p4', name: 'PC-4', meshid: 'g1', online: true },
            { _id: 'p5', name: 'PC-5', meshid: 'g1', online: true, lastSeenAt: new Date(Date.now() - 200 * 3600000).toISOString() },
          ],
        };
      },
      async runAction(req) {
        executedNodes.push(req.nodeId);
        activeInFlight += 1;
        peakInFlight = Math.max(peakInFlight, activeInFlight);
        await new Promise((r) => setTimeout(r, 25));
        activeInFlight -= 1;
        if (req.nodeId === 'p1' && pilotShouldFail) {
          return { status: 'fail', summary: 'Pilot failed' };
        }
        return { status: 'ok', summary: 'Applied ok', data: { healthScore: 80 } };
      },
    };

    const fleet = new FleetEngine(engine, { transport, credRunner: mockCred.runner });
    await fleet.saveConfig({
      enabled: true,
      serverUrl: 'https://mesh.campus.edu',
      role: 'operator',
      maxConcurrency: 2,
      staleAfterHours: 72,
    });
    await fleet.syncDevices();

    // Mark p5 offline & stale via state file so dashboard alerts catch it
    const statePath = path.join(dir, 'config', 'state', 'fleet_state.json');
    const stInit = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const p5 = stInit.devices.find((d) => d.nodeId === 'p5');
    p5.online = false;
    p5.lastSeenAt = new Date(Date.now() - 200 * 3600000).toISOString();
    fs.writeFileSync(statePath, JSON.stringify(stInit, null, 2), 'utf8');

    // 1. Block bulk destructive by default
    assert.throws(
      () => fleet.createDeployment({
        actionId: destructiveAction.id,
        mode: 'Apply',
        targetNodeIds: ['p1', 'p2'],
      }),
      /destructive/i
    );

    // 2. Block viewer role & empty approvedBy
    const gatedJob = fleet.createDeployment({
      actionId: safeAction.id,
      mode: 'Apply',
      targetNodeIds: ['p1'],
    });
    await assert.rejects(
      () => fleet.approveAndRunDeployment(gatedJob.jobId, { approvedBy: 'Alice', role: 'viewer' }),
      /viewer|authorized/i
    );
    await assert.rejects(
      () => fleet.approveAndRunDeployment(gatedJob.jobId, { approvedBy: '   ', role: 'operator' }),
      /approvedBy|approver/i
    );

    // 3. Cancel pending job
    const cancelled = fleet.cancelJob(gatedJob.jobId);
    assert.equal(cancelled.status, 'cancelled');
    await assert.rejects(
      () => fleet.approveAndRunDeployment(gatedJob.jobId, { approvedBy: 'Alice', role: 'operator' }),
      /cancelled/i
    );

    // 4. Detect tampered signature
    const tamperJob = fleet.createDeployment({
      actionId: safeAction.id,
      mode: 'Apply',
      targetNodeIds: ['p1'],
    });
    const stTamper = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const tRec = stTamper.jobs.find((j) => j.jobId === tamperJob.jobId);
    tRec.actionId = 'tampered_action';
    fs.writeFileSync(statePath, JSON.stringify(stTamper, null, 2), 'utf8');
    assert.notEqual(computeJobSignature(tRec), tRec.signature);
    await assert.rejects(
      () => fleet.approveAndRunDeployment(tamperJob.jobId, { approvedBy: 'Alice', role: 'operator' }),
      /signature/i
    );

    // 5. Detect nonce replay
    const replayJob = fleet.createDeployment({
      actionId: safeAction.id,
      mode: 'Apply',
      targetNodeIds: ['p1'],
    });
    const stReplay = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    stReplay.usedNonces.push(replayJob.nonce);
    fs.writeFileSync(statePath, JSON.stringify(stReplay, null, 2), 'utf8');
    await assert.rejects(
      () => fleet.approveAndRunDeployment(replayJob.jobId, { approvedBy: 'Alice', role: 'operator' }),
      /replay|nonce/i
    );

    // 6. Pilot-first gate: pilot_failed stops rollout
    executedNodes.length = 0;
    pilotShouldFail = true;
    const failPilotJob = fleet.createDeployment({
      actionId: safeAction.id,
      mode: 'Apply',
      targetNodeIds: ['p1', 'p2', 'p3'],
      pilotNodeId: 'p1',
    });
    assert.equal(failPilotJob.pilotRequired, true);
    const failedRes = await fleet.approveAndRunDeployment(failPilotJob.jobId, {
      approvedBy: 'Lead Tech',
      role: 'operator',
    });
    assert.equal(failedRes.status, 'pilot_failed');
    assert.deepEqual(executedNodes, ['p1']);
    await assert.rejects(
      () => fleet.approveAndRunDeployment(failPilotJob.jobId, { approvedBy: 'Lead Tech', role: 'operator' }),
      /not awaiting approval/i
    );

    // 7. Pilot-first gate: pilot_passed -> second approval runs group rollout within maxConcurrency
    executedNodes.length = 0;
    peakInFlight = 0;
    pilotShouldFail = false;
    const passPilotJob = fleet.createDeployment({
      actionId: safeAction.id,
      mode: 'Apply',
      targetNodeIds: ['p1', 'p2', 'p3', 'p4'],
      pilotNodeId: 'p1',
    });
    const pilotRes = await fleet.approveAndRunDeployment(passPilotJob.jobId, {
      approvedBy: 'Lead Tech',
      role: 'operator',
    });
    assert.equal(pilotRes.status, 'pilot_passed');
    assert.deepEqual(executedNodes, ['p1']);

    const rolloutRes = await fleet.approveAndRunDeployment(passPilotJob.jobId, {
      approvedBy: 'IT Manager',
      role: 'admin',
    });
    assert.equal(rolloutRes.status, 'completed');
    assert.deepEqual(executedNodes.sort(), ['p1', 'p2', 'p3', 'p4']);
    assert.ok(peakInFlight <= 2, `Expected peakInFlight <= maxConcurrency (2), got ${peakInFlight}`);
    assert.ok(audits.some((a) => a.actionId === `fleet_deploy:${safeAction.id}` && a.status === 'ok'));

    // 8. M8.4 saveAutomationPolicy forces requiresHumanApproval: true for caution/destructive
    const cautionPolicy = fleet.saveAutomationPolicy({
      id: 'pol_caution',
      name: 'Nightly Temp Cleanup',
      actionId: cautionAction.id,
      schedule: '0 3 * * *',
      risk: 'caution',
      requiresHumanApproval: false,
      targetGroups: ['Lab-A'],
    });
    assert.equal(cautionPolicy.requiresHumanApproval, true);

    const destructivePolicy = fleet.saveAutomationPolicy({
      id: 'pol_destructive',
      name: 'Blocked Auto Destructive',
      actionId: destructiveAction.id,
      schedule: '0 4 * * 0',
      risk: 'destructive',
      requiresHumanApproval: false,
      targetGroups: ['Lab-A'],
    });
    assert.equal(destructivePolicy.requiresHumanApproval, true);

    // 9. M8.4 getDashboard metrics & alerts
    const dash = fleet.getDashboard();
    assert.equal(dash.enabled, true);
    assert.equal(dash.counts.total, 5);
    assert.equal(dash.counts.online, 4);
    assert.equal(dash.counts.offline, 1);
    assert.equal(dash.counts.stale, 1);
    assert.ok(dash.counts.failedJobs >= 1);
    assert.equal(dash.alerts.offlineStale.length, 1);
    assert.equal(dash.alerts.offlineStale[0].nodeId, 'p5');
    assert.ok(dash.alerts.failedDeployments.some((j) => j.jobId === failPilotJob.jobId));
    assert.ok(dash.pendingAutomationApprovals.some((p) => p.kind === 'policy' && p.policyId === 'pol_caution'));
    assert.ok(dash.pendingAutomationApprovals.some((p) => p.kind === 'policy' && p.policyId === 'pol_destructive'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('src/renderer/screens/fleet.js passes node -c and defines all 5 data-fleet-tab IDs', () => {
  const screenPath = path.join(REPO_ROOT, 'src', 'renderer', 'screens', 'fleet.js');
  const check = spawnSync(process.execPath, ['-c', screenPath], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  assert.equal(check.status, 0, check.stderr || check.stdout);

  const src = fs.readFileSync(screenPath, 'utf8');
  assert.match(src, /data-fleet-tab=/);
  for (const tabId of ['overview', 'devices', 'diagnostics', 'deployments', 'settings']) {
    assert.match(src, new RegExp(`id:\\s*['"]${tabId}['"]`), `Missing fleet tab id: ${tabId}`);
  }
});
