'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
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

test('network actions are registered in catalog/actions.json', () => {
  const engine = makeRepoEngine();
  const manifest = engine.loadActions();
  assert.deepEqual(manifest.errors, []);

  for (const id of [
    'net_ping',
    'net_dns',
    'net_port',
    'net_reach',
    'net_trace',
    'net_wifi_profiles',
    'net_ipconfig',
    'net_connections',
    'net_discover',
  ]) {
    const action = manifest.actions.find((a) => a.id === id);
    assert.ok(action, `Missing network action: ${id}`);
    assert.equal(action.category, 'network');
    assert.equal(action.risk, 'safe');
    assert.equal(action.needsAdmin, false);
  }
});

test('net_ipconfig, net_connections, net_wifi_profiles obey contract on Windows', async () => {
  const engine = makeRepoEngine();

  const ipRes = await engine.network.runNetworkAction('net_ipconfig', {});
  assert.ok(['ok', 'warn'].includes(ipRes.status), `net_ipconfig: ${ipRes.summary}`);
  assert.ok(Array.isArray(ipRes.data.adapters));
  assert.ok(Array.isArray(ipRes.data.routes));

  const connRes = await engine.network.runNetworkAction('net_connections', { State: 'Listen', Limit: 50 });
  assert.equal(connRes.status, 'ok', connRes.summary);
  assert.ok(Array.isArray(connRes.data.rows));

  const wifiRes = await engine.network.runNetworkAction('net_wifi_profiles', {});
  assert.ok(['ok', 'warn', 'unsupported'].includes(wifiRes.status), `net_wifi_profiles: ${wifiRes.summary}`);
});

test('net_ping, net_dns, net_port, and net_discover negative checks work on Windows', async () => {
  const engine = makeRepoEngine();

  const pingRes = await engine.network.runNetworkAction('net_ping', { Target: '127.0.0.1', Count: 1, TimeoutMs: 1000 });
  assert.equal(pingRes.status, 'ok', pingRes.summary);
  assert.equal(pingRes.data.received, 1);

  const badDns = await engine.network.runNetworkAction('net_dns', { Name: 'localhost', RecordType: 'INVALID' });
  assert.equal(badDns.status, 'error');
  assert.equal(badDns.data.badArgs, true);

  const badPort = await engine.network.runNetworkAction('net_port', { Target: '127.0.0.1', Port: 99999 });
  assert.equal(badPort.status, 'error');
  assert.equal(badPort.data.badArgs, true);

  const unauth = await engine.network.runNetworkAction('net_discover', { SubnetCidr: '192.168.1.0/24', Authorized: false });
  assert.equal(unauth.status, 'error');
  assert.equal(unauth.data.badArgs, true);

  const pub = await engine.network.runNetworkAction('net_discover', { SubnetCidr: '8.8.8.0/24', Authorized: true });
  assert.equal(pub.status, 'error');
  assert.equal(pub.data.badArgs, true);
});
