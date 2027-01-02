'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');
const { NetworkEngine } = require('../src/main/engine/network-engine');

const REPO_ROOT = path.resolve(__dirname, '..');
const M1_NETWORK_ACTIONS = [
  'net_ping',
  'net_dns',
  'net_port',
  'net_reach',
  'net_trace',
  'net_wifi_profiles',
  'net_adapters_ip',
  'net_connections',
  'net_subnet_scan',
];

function makeTempDir(prefix = 'ittoolkit-m1-') {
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

test('M1 network actions exist in catalog/actions.json, integrity passes, and Authorized is a switch', () => {
  const dir = makeTempDir('ittoolkit-m1-cat-');
  try {
    const engine = makeIsolatedEngine(dir);
    const manifest = engine.loadActions();
    assert.deepEqual(manifest.errors, []);

    const byId = new Map(manifest.actions.map((a) => [a.id, a]));
    for (const id of M1_NETWORK_ACTIONS) {
      assert.ok(byId.has(id), `Missing M1 network action: ${id}`);
    }

    const scanAction = byId.get('net_subnet_scan');
    const authParam = (scanAction.params || []).find((p) => p.name === 'Authorized');
    assert.ok(authParam, 'net_subnet_scan must declare Authorized parameter');
    assert.equal(authParam.switch, true);

    assert.equal(engine.verifyIntegrity().ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('all scripts/net_*.ps1 pass Windows PowerShell 5.1 AST syntax parsing', () => {
  const psPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const scriptsDir = path.join(REPO_ROOT, 'scripts');
  const netFiles = fs.readdirSync(scriptsDir).filter((f) => /^net_.*\.ps1$/i.test(f));
  assert.ok(netFiles.length >= 9, `Expected >= 9 net_*.ps1 scripts, found ${netFiles.length}`);

  const astCheck = [
    "$ErrorActionPreference = 'Stop'",
    `$files = Get-ChildItem -LiteralPath '${scriptsDir.replace(/'/g, "''")}' -Filter 'net_*.ps1'`,
    '$errors = @()',
    'foreach ($f in $files) {',
    '  $tok = $null; $err = $null',
    '  [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$tok, [ref]$err)',
    '  if ($err -and $err.Count -gt 0) {',
    '    foreach ($e in $err) { $errors += "$($f.Name):$($e.Extent.StartLineNumber): $($e.Message)" }',
    '  }',
    '}',
    'if ($errors.Count -gt 0) { $errors -join "`n" | Write-Error; exit 1 }',
    'Write-Output "OK:$($files.Count)"',
  ].join('; ');

  const res = spawnSync(psPath, ['-NoProfile', '-NonInteractive', '-Command', astCheck], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.ok(res.stdout.includes(`OK:${netFiles.length}`), `Unexpected AST output: ${res.stdout}`);
});

test('direct M1 network action execution contracts and safety guards', { timeout: 120000 }, async () => {
  const dir = makeTempDir('ittoolkit-m1-actions-');
  try {
    const engine = makeIsolatedEngine(dir);

    // net_adapters_ip
    const adapters = await engine.runAction('net_adapters_ip', 'Apply', {});
    assert.ok(['ok', 'warn'].includes(adapters.status), `Unexpected net_adapters_ip status: ${adapters.status}`);
    assert.ok(Array.isArray(adapters.data.adapters));
    assert.ok(Array.isArray(adapters.data.routes));
    assert.equal(typeof adapters.data.offline, 'boolean');

    // net_connections
    const conns = await engine.runAction('net_connections', 'Apply', { StateFilter: 'Listening', Limit: 15 });
    assert.ok(['ok', 'unsupported'].includes(conns.status), `Unexpected net_connections status: ${conns.status}`);
    assert.ok(Array.isArray(conns.data.rows));
    assert.ok(conns.data.rows.length <= 15);
    assert.equal(typeof conns.data.listeningCount, 'number');
    assert.equal(typeof conns.data.establishedCount, 'number');

    // net_wifi_profiles (never exposes Key Content)
    const wifi = await engine.runAction('net_wifi_profiles', 'Apply', {});
    assert.ok(['ok', 'warn', 'unsupported'].includes(wifi.status), `Unexpected net_wifi_profiles status: ${wifi.status}`);
    assert.equal(wifi.data.credentialsHidden, true);
    assert.ok(!JSON.stringify(wifi).includes('Key Content'), 'Serialized Wi-Fi result must never contain Key Content');

    // net_ping loopback
    const ping = await engine.runAction('net_ping', 'Apply', { Target: '127.0.0.1', Count: 1, TimeoutMs: 1000 });
    assert.equal(ping.status, 'ok');
    assert.equal(ping.data.timeoutMs, 1000);

    // net_dns invalid hostname and valid lookup shape
    const dnsBad = await engine.runAction('net_dns', 'Apply', { Name: 'bad host;calc' });
    assert.equal(dnsBad.status, 'error');
    assert.equal(dnsBad.data.badArgs, true);
    const dnsOk = await engine.runAction('net_dns', 'Apply', { Name: 'localhost', RecordType: 'A' });
    assert.ok(['ok', 'warn', 'fail'].includes(dnsOk.status), `Unexpected net_dns status: ${dnsOk.status}`);
    assert.equal(typeof dnsOk.summary, 'string');
    assert.equal(typeof dnsOk.data, 'object');

    // net_port invalid port
    const portBad = await engine.runAction('net_port', 'Apply', { Target: '127.0.0.1', Port: 99999 });
    assert.equal(portBad.status, 'error');
    assert.equal(portBad.data.badArgs, true);

    // net_trace invalid hostname
    const traceBad = await engine.runAction('net_trace', 'Apply', { Target: 'bad host;calc' });
    assert.equal(traceBad.status, 'error');
    assert.equal(traceBad.data.badArgs, true);

    // net_subnet_scan safety guards + loopback /32
    const scanNoAuth = await engine.runAction('net_subnet_scan', 'Apply', { SubnetCidr: '127.0.0.1/32', Authorized: false });
    assert.equal(scanNoAuth.status, 'fail');
    assert.equal(scanNoAuth.data.blocked, true);

    const scanBroad = await engine.runAction('net_subnet_scan', 'Apply', { SubnetCidr: '10.0.0.0/16', Authorized: true });
    assert.equal(scanBroad.status, 'fail');
    assert.equal(scanBroad.data.blocked, true);

    const scanLoopback = await engine.runAction('net_subnet_scan', 'Apply', {
      SubnetCidr: '127.0.0.1/32',
      Authorized: true,
      TimeoutMs: 500,
    });
    assert.equal(scanLoopback.status, 'ok');
    assert.ok(scanLoopback.data.aliveCount >= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('NetworkEngine profiles CRUD, import/export validation, and diagnostic bundle reporting', async () => {
  const dir = makeTempDir('ittoolkit-m1-netengine-');
  try {
    const progressEvents = [];
    const logs = [];
    const stubEngine = {
      writableRoot: dir,
      lastIdentity: { pcName: 'LAB-TEST-PC' },
      log: (level, src, msg) => logs.push({ level, src, msg }),
      emit: (ev, payload) => {
        if (ev === 'progress') progressEvents.push(payload);
      },
      runAction: async (actionId) => {
        if (actionId === 'net_adapters_ip') return { id: actionId, status: 'ok', summary: 'Adapters ok', durationMs: 12, messages: [], data: {} };
        if (actionId === 'net_reach') return { id: actionId, status: 'warn', summary: 'Gateway ok, DNS slow', durationMs: 15, messages: [], data: {} };
        if (actionId === 'net_ping') return { id: actionId, status: 'fail', summary: 'Packet loss 100%', durationMs: 20, messages: [], data: {} };
        if (actionId === 'net_wifi_profiles') return { id: actionId, status: 'unsupported', summary: 'No Wi-Fi adapter', durationMs: 5, messages: [], data: { credentialsHidden: true } };
        return { id: actionId, status: 'ok', summary: `${actionId} ok`, durationMs: 8, messages: [], data: {} };
      },
    };

    const net = new NetworkEngine(stubEngine);

    // Default profile seeding
    const seeded = net.listProfiles();
    assert.equal(seeded.length, 1);
    assert.equal(seeded[0].id, 'campus_default');

    // Save + validation rejections
    const saved = net.saveProfile({
      id: 'lab_xss',
      name: 'Lab <script>alert(1)</script>',
      pingTarget: '1.1.1.1',
      dnsHost: 'example.com',
      portChecks: [{ target: 'example.com', port: 443 }],
    });
    assert.equal(saved.id, 'lab_xss');

    assert.throws(() => net.saveProfile({ id: 'bad id!', name: 'Bad ID' }), /Invalid profile id/);
    assert.throws(() => net.saveProfile({ id: 'bad_host', name: 'Bad Host', pingTarget: '8.8.8.8;whoami' }), /Invalid host\/IP/);
    assert.throws(
      () => net.saveProfile({ id: 'bad_port', name: 'Bad Port', portChecks: [{ target: 'example.com', port: 70000 }] }),
      /between 1 and 65535/
    );

    // Export / import roundtrip (both { profiles } object and raw array)
    const expPath = path.join(dir, 'exported_profiles.json');
    const expRes = net.exportProfilesToJson(['campus_default', 'lab_xss'], expPath);
    assert.equal(expRes.ok, true);
    assert.equal(expRes.count, 2);
    const expText = fs.readFileSync(expPath, 'utf8');

    const countBeforeBadImport = net.listProfiles().length;
    assert.throws(() => net.importProfilesFromJson('{bad json'), /Invalid JSON/);
    assert.throws(
      () => net.importProfilesFromJson(JSON.stringify([
        { id: 'valid_one', name: 'Valid One', pingTarget: '1.1.1.1' },
        { id: 'bad one!', name: 'Invalid One' },
      ])),
      /profiles\[1\]/
    );
    // All-or-nothing: valid_one must NOT have been saved
    assert.equal(net.listProfiles().length, countBeforeBadImport);
    assert.ok(!net.listProfiles().some((p) => p.id === 'valid_one'));

    const impObj = net.importProfilesFromJson(expText);
    assert.equal(impObj.ok, true);
    assert.equal(impObj.importedCount, 2);

    const impArr = net.importProfilesFromJson(JSON.stringify([
      { id: 'arr_prof', name: 'Array Profile', pingTarget: '9.9.9.9' },
    ]));
    assert.equal(impArr.ok, true);
    assert.ok(impArr.profiles.some((p) => p.id === 'arr_prof'));

    // Run diagnostic bundle with XSS profile name
    const bundle = await net.runDiagnosticBundle({
      profileId: 'lab_xss',
      checks: ['net_adapters_ip', 'net_reach', 'net_ping', 'net_wifi_profiles'],
      runId: 'bundle_test_1',
    });
    assert.equal(bundle.ok, true);
    assert.deepEqual(bundle.counts, { pass: 1, warn: 1, fail: 1, unknown: 1 });
    assert.ok(progressEvents.length >= 4);
    assert.equal(progressEvents[progressEvents.length - 1].percent, 100);
    assert.ok(fs.existsSync(bundle.jsonPath));
    assert.ok(fs.existsSync(bundle.htmlPath));

    const jsonReport = JSON.parse(fs.readFileSync(bundle.jsonPath, 'utf8'));
    assert.deepEqual(jsonReport.counts, { pass: 1, warn: 1, fail: 1, unknown: 1 });
    const htmlReport = fs.readFileSync(bundle.htmlPath, 'utf8');
    assert.ok(!htmlReport.includes('<script>alert(1)</script>'), 'XSS payload must be HTML-escaped');
    assert.ok(htmlReport.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

    // Delete profile
    const delRes = net.deleteProfile('arr_prof');
    assert.equal(delRes.ok, true);
    assert.ok(!net.listProfiles().some((p) => p.id === 'arr_prof'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('src/renderer/screens/network.js passes node -c and defines all 7 data-net-tab IDs', () => {
  const screenPath = path.join(REPO_ROOT, 'src', 'renderer', 'screens', 'network.js');
  const check = spawnSync(process.execPath, ['-c', screenPath], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  assert.equal(check.status, 0, check.stderr || check.stdout);

  const src = fs.readFileSync(screenPath, 'utf8');
  assert.ok(src.includes('data-net-tab='), 'network.js must render data-net-tab attributes');
  for (const tabId of ['connectivity', 'ip', 'dns', 'ports', 'routing', 'wifi', 'profiles']) {
    const re = new RegExp(`id:\\s*'${tabId}'`);
    assert.ok(re.test(src), `network.js missing tab definition for "${tabId}"`);
  }
});
