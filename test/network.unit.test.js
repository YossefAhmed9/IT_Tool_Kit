'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  validateSafeHost,
  validatePort,
  validatePrivateCidr,
} = require('../src/main/ipc/security');
const {
  DEFAULT_NETWORK_PROFILES,
  NetworkEngine,
  validateNetworkParams,
  validateNetworkProfile,
} = require('../src/main/engine/network-engine');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-net-unit-'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
  return dir;
}

function makeFakeEngine(writableRoot, handler) {
  return {
    writableRoot,
    log: () => {},
    cancelOperation: () => true,
    runAction: async (actionId, mode, params, options) => handler(actionId, mode, params, options),
  };
}

test('network validators accept valid hosts/ports/private CIDRs and reject unsafe inputs', () => {
  assert.equal(validateSafeHost('microsoft.com'), true);
  assert.equal(validateSafeHost('192.168.1.1'), true);
  assert.equal(validateSafeHost('::1'), true);
  assert.equal(validateSafeHost('host; calc.exe'), false);
  assert.equal(validateSafeHost('-badflag'), false);
  assert.equal(validateSafeHost(''), false);

  assert.equal(validatePort(443), true);
  assert.equal(validatePort(1), true);
  assert.equal(validatePort(65535), true);
  assert.equal(validatePort(0), false);
  assert.equal(validatePort(70000), false);
  assert.equal(validatePort('abc'), false);

  assert.equal(validatePrivateCidr('192.168.1.0/24'), true);
  assert.equal(validatePrivateCidr('10.0.5.0/28'), true);
  assert.equal(validatePrivateCidr('172.16.0.0/24'), true);
  assert.equal(validatePrivateCidr('169.254.1.0/24'), true);
  assert.equal(validatePrivateCidr('8.8.8.0/24'), false);
  assert.equal(validatePrivateCidr('10.0.0.0/8'), false);
  assert.equal(validatePrivateCidr('192.168.1.0/16'), false);
  assert.equal(validatePrivateCidr('192.168.1.0/31'), false);
  assert.equal(validatePrivateCidr('not-a-cidr'), false);
});

test('validateNetworkParams enforces authorization and private CIDR for net_discover', () => {
  assert.throws(() => validateNetworkParams('net_discover', { SubnetCidr: '192.168.1.0/24', Authorized: false }));
  assert.throws(() => validateNetworkParams('net_discover', { SubnetCidr: '8.8.8.0/24', Authorized: true }));
  const ok = validateNetworkParams('net_discover', { SubnetCidr: '192.168.10.0/24', Authorized: true, Concurrency: 99, TimeoutMs: 50 });
  assert.equal(ok.Authorized, 'true');
  assert.equal(ok.Concurrency, 32);
  assert.equal(ok.TimeoutMs, 100);

  assert.throws(() => validateNetworkParams('net_dns', { Name: 'example.com', RecordType: 'ANY' }));
  assert.deepEqual(validateNetworkParams('net_dns', { Name: 'example.com', RecordType: 'mx' }), {
    Name: 'example.com',
    Server: '',
    RecordType: 'MX',
  });
  assert.throws(() => validateNetworkParams('arbitrary_action', {}));
});

test('NetworkEngine profile CRUD, JSON import/export, and invalid rejection', () => {
  const dir = makeTempDir();
  try {
    const net = new NetworkEngine(makeFakeEngine(dir, async () => ({ status: 'ok', summary: 'ok', data: {} })));
    const initial = net.listProfiles();
    assert.equal(initial.length, DEFAULT_NETWORK_PROFILES.length);
    assert.throws(() => net.deleteProfile('default_local'));

    const saved = net.saveProfile({
      name: 'AI Lab B204',
      description: 'Gateway + DNS + Printer',
      pingTargets: ['192.168.20.1'],
      dnsHosts: ['microsoft.com'],
      portChecks: [{ host: '192.168.20.10', port: 9100 }],
      fileServer: '\\\\fileserver\\share',
      printer: '192.168.20.10',
      includeIpConfig: true,
      includeWifi: true,
      includeConnections: false,
    });
    assert.ok(saved.id);
    assert.equal(net.listProfiles().length, DEFAULT_NETWORK_PROFILES.length + 1);

    const exported = net.exportProfiles();
    const parsed = JSON.parse(exported);
    assert.equal(parsed.profiles.length, 1);

    assert.throws(() => net.importProfiles('not-json'));
    assert.throws(() => net.importProfiles(JSON.stringify([{ name: 'Bad', pingTargets: ['bad;host'] }])));
    assert.throws(() => validateNetworkProfile({ name: 'BadPort', portChecks: [{ host: 'localhost', port: 99999 }] }));

    assert.equal(net.deleteProfile(saved.id), true);
    assert.equal(net.listProfiles().length, DEFAULT_NETWORK_PROFILES.length);

    const imported = net.importProfiles(exported);
    assert.equal(imported.importedCount, 1);
    assert.equal(net.listProfiles().length, DEFAULT_NETWORK_PROFILES.length + 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('NetworkEngine diagnostic bundle marks unsupported as unknown, escapes HTML, and redacts secrets', async () => {
  const dir = makeTempDir();
  try {
    const fake = makeFakeEngine(dir, async (actionId) => {
      if (actionId === 'net_wifi_profiles') {
        return { status: 'unsupported', summary: 'No Wi-Fi adapter', data: { token: 'secret-token-xyz' }, durationMs: 12 };
      }
      if (actionId === 'net_ipconfig') {
        return { status: 'ok', summary: '1/1 adapter connected <script>alert(1)</script>', data: {}, durationMs: 20 };
      }
      return { status: 'ok', summary: 'Key Content : LeakTestPass', data: {}, durationMs: 15 };
    });

    const net = new NetworkEngine(fake);
    const out = await net.runDiagnosticBundle({
      profileId: 'default_local',
    });

    assert.equal(out.report.summary.unknown, 1);
    assert.ok(out.report.summary.ok >= 1);
    assert.ok(fs.existsSync(out.jsonPath));
    assert.ok(fs.existsSync(out.htmlPath));

    const jsonText = fs.readFileSync(out.jsonPath, 'utf8');
    const htmlText = fs.readFileSync(out.htmlPath, 'utf8');
    assert.ok(!jsonText.includes('secret-token-xyz'));
    assert.ok(!jsonText.includes('LeakTestPass'));
    assert.ok(!htmlText.includes('<script>alert(1)</script>'));
    assert.ok(htmlText.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('all scripts/net_*.ps1 follow PowerShell 5.1 safety rules and never read Wi-Fi keys', () => {
  const scriptsDir = path.join(REPO_ROOT, 'scripts');
  const netScripts = fs.readdirSync(scriptsDir).filter((f) => f.startsWith('net_') && f.endsWith('.ps1'));
  assert.ok(netScripts.length >= 9, `Expected >= 9 net_*.ps1 scripts, got ${netScripts.length}`);

  for (const name of netScripts) {
    const content = fs.readFileSync(path.join(scriptsDir, name), 'utf8');
    assert.ok(!content.includes('\r\n'), `${name} must use LF line endings`);
    assert.ok(!/-Parallel\b/i.test(content), `${name} must not use PS7-only -Parallel`);
    assert.ok(!/\?\?/.test(content), `${name} must not use PS7-only null-coalescing ??`);
  }

  const wifiContent = fs.readFileSync(path.join(scriptsDir, 'net_wifi_profiles.ps1'), 'utf8');
  assert.ok(!/key\s*=\s*clear/i.test(wifiContent), 'net_wifi_profiles.ps1 must never request key=clear');
});
