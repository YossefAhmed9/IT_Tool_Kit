'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { FleetEngine } = require('../src/main/engine/fleet-engine');

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-fleet-'));
  fs.mkdirSync(path.join(dir, 'config', 'state'), { recursive: true });
  return dir;
}

test('FleetEngine stays standalone when disabled and never writes secrets to fleet_config.json', async () => {
  const dir = makeTempDir();
  try {
    const fl = new FleetEngine({ writableRoot: dir, loadActions: () => ({ actions: [] }) });
    assert.equal(fl.getConfig().enabled, false);
    await assert.rejects(() => fl.syncInventory(), /disabled/i);

    fl.saveConfig({ enabled: true, serverUrl: 'https://mesh.example.org', role: 'admin', token: 'NEVER_STORE', password: 'NO' });
    const raw = fs.readFileSync(fl.configPath, 'utf8');
    assert.ok(!raw.includes('NEVER_STORE'));
    assert.ok(!raw.includes('NO'));
    assert.throws(() => fl.saveConfig({ serverUrl: 'http://insecure.example.org' }), /https/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FleetEngine M8.1-M8.4: sync (renamed/dup/deleted), read-only allowlist, pilot-first, RBAC, destructive bulk block, replay & dashboard', async () => {
  const dir = makeTempDir();
  try {
    let remoteDevices = [
      { nodeId: 'n1', name: 'LAB-01', group: 'ai_lab', online: true, lastSeen: new Date().toISOString() },
      { nodeId: 'n2', name: 'LAB-02', group: 'ai_lab', online: true, lastSeen: new Date().toISOString() },
      { nodeId: 'n3', name: 'LAB-02', group: 'ai_lab', online: false, lastSeen: '2020-01-01T00:00:00Z' },
    ];
    const transport = {
      ping: async () => ({ ok: true, status: 'ok' }),
      listDevices: async () => remoteDevices,
      dispatch: async ({ targetId, actionId }) => ({ status: 'ok', summary: `${actionId} on ${targetId}` }),
    };
    const eng = {
      writableRoot: dir,
      appendAuditEntry: () => {},
      loadActions: () => ({
        actions: [
          { id: 'dns_flush', risk: 'safe' },
          { id: 'chkdsk_schedule', risk: 'destructive' },
        ],
      }),
    };

    const fl = new FleetEngine(eng, { transport });
    fl.saveConfig({ enabled: true, serverUrl: 'https://mesh.example.org', allowedGroups: ['ai_lab'], role: 'admin' });

    const sync1 = await fl.syncInventory();
    assert.equal(sync1.syncedCount, 3);
    assert.equal(sync1.devices.filter((d) => d.duplicate).length, 2);

    // Rename n1 and delete n3
    remoteDevices = [
      { nodeId: 'n1', name: 'LAB-01-RENAMED', group: 'ai_lab', online: true, lastSeen: new Date().toISOString() },
      { nodeId: 'n2', name: 'LAB-02', group: 'ai_lab', online: false, lastSeen: '2020-01-01T00:00:00Z' },
    ];
    const sync2 = await fl.syncInventory();
    assert.equal(sync2.devices.find((d) => d.nodeId === 'n1').renamed, true);
    assert.equal(sync2.devices.find((d) => d.nodeId === 'n3').deleted, true);

    // M8.2 read-only allowlist & replay protection
    await assert.rejects(() => fl.runRemoteDiagnostic({ actionId: 'arbitrary_shell', targetIds: ['n1'] }));
    const diagJob = await fl.runRemoteDiagnostic({ actionId: 'net_ipconfig', targetIds: ['n1', 'n2'], nonce: 'abc123' });
    assert.equal(diagJob.results.n1.status, 'ok');
    assert.equal(diagJob.results.n2.status, 'expired');
    await assert.rejects(() => fl.runRemoteDiagnostic({ actionId: 'net_ipconfig', targetIds: ['n1'], nonce: 'abc123' }), /Replay/i);

    // M8.3 approval, destructive bulk block, pilot-first
    await assert.rejects(() => fl.runRemoteDeployment({ actionId: 'dns_flush', targetIds: ['n1'], approved: false }));
    await assert.rejects(() => fl.runRemoteDeployment({ actionId: 'chkdsk_schedule', targetIds: ['n1', 'n2'], approved: true, approvedBy: 'admin' }), /Destructive/i);
    await assert.rejects(() => fl.runRemoteDeployment({ actionId: 'dns_flush', targetIds: ['n1', 'n2'], approved: true, approvedBy: 'admin' }), /Pilot-first/i);

    const pilot = await fl.runRemoteDeployment({ actionId: 'dns_flush', targetIds: ['n1'], approved: true, approvedBy: 'admin' });
    assert.equal(pilot.status, 'completed');

    const rollout = await fl.runRemoteDeployment({ actionId: 'dns_flush', targetIds: ['n1', 'n2'], approved: true, approvedBy: 'admin', pilotJobId: pilot.jobId });
    assert.equal(rollout.status, 'completed_with_failures'); // n2 offline

    // M8.4 dashboard alerts
    const dash = fl.getDashboard();
    assert.equal(dash.totalDevices, 2);
    assert.equal(dash.staleAlerts.length, 1);
    assert.equal(dash.failedDeploymentAlerts.length, 1);
    assert.equal(dash.policyAutomation.requiresHumanApprovalForHighRisk, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
