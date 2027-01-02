'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');
const {
  loadHealthScoreV2Config,
  computeHealthScoreV2,
} = require('../src/main/engine/health-score-v2');
const {
  AssetEngine,
  computeMachineId,
} = require('../src/main/engine/asset-engine');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'ittoolkit-m6-') {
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

function assertPsAstValid(scriptNames) {
  const psPath = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const scriptsDir = path.join(REPO_ROOT, 'scripts');
  const quoted = scriptNames.map((n) => `'${path.join(scriptsDir, n).replace(/'/g, "''")}'`).join(',');
  const astCheck = [
    "$ErrorActionPreference = 'Stop'",
    `$paths = @(${quoted})`,
    '$errors = @()',
    'foreach ($p in $paths) {',
    '  $tok = $null; $err = $null',
    '  [void][System.Management.Automation.Language.Parser]::ParseFile($p, [ref]$tok, [ref]$err)',
    '  if ($err -and $err.Count -gt 0) {',
    '    foreach ($e in $err) { $errors += "$([System.IO.Path]::GetFileName($p)):$($e.Extent.StartLineNumber): $($e.Message)" }',
    '  }',
    '}',
    'if ($errors.Count -gt 0) { $errors -join "`n" | Write-Error; exit 1 }',
    'Write-Output "OK:$($paths.Count)"',
  ].join('; ');

  const res = spawnSync(psPath, ['-NoProfile', '-NonInteractive', '-Command', astCheck], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.ok(res.stdout.includes(`OK:${scriptNames.length}`), `Unexpected AST output: ${res.stdout}`);
}

test('M6 catalog/health_score_v2.json weights sum strictly to 100 across 7 categories and asset_collect exists', () => {
  const dir = makeTempDir('ittoolkit-m6-cat-');
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'catalog', 'health_score_v2.json'), 'utf8')
    );
    const catKeys = Object.keys(raw.categories || {});
    assert.equal(catKeys.length, 7);
    const weightSum = catKeys.reduce((acc, k) => acc + Number(raw.categories[k].weight), 0);
    assert.equal(weightSum, 100);

    const engine = makeIsolatedEngine(dir);
    const manifest = engine.loadActions();
    assert.deepEqual(manifest.errors, []);
    assert.ok(manifest.actions.some((a) => a.id === 'asset_collect'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M6 scripts/asset_collect.ps1 passes AST check and live read-only execution', { timeout: 60000 }, async () => {
  assertPsAstValid(['asset_collect.ps1']);

  const dir = makeTempDir('ittoolkit-m6-live-');
  try {
    const engine = makeIsolatedEngine(dir);
    const res = await engine.runAction('asset_collect', 'Apply', {});
    assert.equal(res.status, 'ok', res.summary);
    assert.equal(typeof res.data.computerName, 'string');
    assert.ok(res.data.computerName.length > 0);
    assert.ok(Object.prototype.hasOwnProperty.call(res.data, 'serialNumber'));
    assert.ok(Object.prototype.hasOwnProperty.call(res.data, 'cpu'));
    assert.ok(Array.isArray(res.data.storageSummary));
    assert.ok(Array.isArray(res.data.networkAdapters));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('computeHealthScoreV2 weighted math, critical findings >= 75, deductions, incomplete unknowns, and trend delta', () => {
  const cfg = loadHealthScoreV2Config(REPO_ROOT);

  // 1. Weighted math with exact calculation:
  // hardware_storage (w=20): ok (100 -> 20)
  // security (w=20): 1 critical (-18 => 82 -> 16.4)
  // network (w=15): 1 warn (-5 => 95 -> 14.25)
  // windows_stability (w=15): ok (100 -> 15)
  // drivers (w=10): ok (100 -> 10)
  // applications (w=10): ok via appsChecked:true (100 -> 10)
  // policy_compliance (w=10): ok (100 -> 10)
  // total = 95.65 / 100 -> rounded score 96 (>= 75!) while criticalFindings is surfaced!
  const fullEval = computeHealthScoreV2({
    tests: [
      { id: 'hw_cpu', name: 'CPU', status: 'ok', summary: 'Healthy' },
      { id: 'st_smart', name: 'SMART Health', status: 'ok', summary: 'Healthy' },
      { id: 'sec_defender', name: 'Defender', status: 'warn', summary: 'RTP = False' },
      { id: 'net_dns', name: 'DNS', status: 'warn', summary: 'Slow DNS' },
      { id: 'win_act', name: 'Activation', status: 'ok', summary: 'Licensed' },
      { id: 'drv_pnp', name: 'Drivers', status: 'ok', summary: 'All OK' },
      { id: 'dom_trust', name: 'Domain Trust', status: 'ok', summary: 'Valid' },
    ],
    appsChecked: true,
    brokenAppsCount: 0,
    previousScore: 90,
    previousTests: [
      { id: 'net_dns', name: 'DNS', status: 'ok', summary: 'Fast DNS' },
    ],
    config: cfg,
  });

  assert.equal(fullEval.incomplete, false);
  assert.equal(fullEval.completenessPct, 100);
  assert.equal(fullEval.evaluatedWeight, 100);
  assert.equal(fullEval.categories.security.score, 82);
  assert.equal(fullEval.categories.security.earnedWeight, 16.4);
  assert.equal(fullEval.categories.network.score, 95);
  assert.equal(fullEval.categories.network.earnedWeight, 14.25);
  assert.equal(fullEval.rawWeightedScore, 95.65);
  assert.equal(fullEval.score, 96);
  assert.equal(fullEval.grade, 'GOOD');
  assert.ok(fullEval.score >= 75);
  assert.ok(fullEval.criticalFindings.length >= 1, 'Critical finding must surface even when score >= 75');
  assert.equal(fullEval.criticalFindings[0].testId, 'sec_defender');
  assert.equal(fullEval.deductions.length, 2);
  assert.equal(fullEval.trend.direction, 'improved');
  assert.equal(fullEval.trend.delta, 6);
  assert.equal(fullEval.trend.previousScore, 90);

  // 2. Unknown / unsupported / skipped checks never count as pass and set incomplete: true
  const incEval = computeHealthScoreV2({
    tests: [
      { id: 'hw_cpu', name: 'CPU', status: 'ok', summary: 'Healthy' },
      { id: 'sec_bitlocker', name: 'BitLocker', status: 'needs_admin', summary: 'Requires elevation' },
      { id: 'net_wifi', name: 'Wi-Fi', status: 'unsupported', summary: 'No Wi-Fi' },
    ],
    appsChecked: false,
    previousScore: 96,
    config: cfg,
  });
  assert.equal(incEval.incomplete, true);
  assert.ok(incEval.completenessPct < 100);
  assert.equal(incEval.categories.security.passedCount, 0);
  assert.equal(incEval.categories.security.unknownCount, 1);
  assert.equal(incEval.categories.security.score, null);
  assert.ok(incEval.unknownCategories.includes('security'));
  assert.ok(incEval.unknownCategories.includes('applications'));
  assert.equal(incEval.unknownChecks.length, 2);
  assert.equal(incEval.trend.direction, 'improved'); // 100 vs 96

  // 3. regressed, unchanged, and baseline trend directions
  const regEval = computeHealthScoreV2({
    tests: [
      { id: 'hw_cpu', name: 'CPU', status: 'fail', summary: 'Thermal throttle' },
    ],
    previousScore: 95,
    previousTests: [{ id: 'hw_cpu', name: 'CPU', status: 'ok', summary: 'Normal' }],
    config: cfg,
  });
  assert.equal(regEval.trend.direction, 'regressed');
  assert.ok(regEval.trend.delta < 0);
  assert.equal(regEval.trend.newlyFailed.length, 1);

  const sameEval = computeHealthScoreV2({
    tests: [{ id: 'hw_cpu', name: 'CPU', status: 'ok', summary: 'OK' }],
    previousScore: 100,
    config: cfg,
  });
  assert.equal(sameEval.trend.direction, 'unchanged');
  assert.equal(sameEval.trend.delta, 0);

  const baseEval = computeHealthScoreV2({
    tests: [{ id: 'hw_cpu', name: 'CPU', status: 'ok', summary: 'OK' }],
    previousScore: null,
    config: cfg,
  });
  assert.equal(baseEval.trend.direction, 'baseline');
  assert.equal(baseEval.trend.delta, null);
});

test('AssetEngine machineId privacy, CRUD, maintenance, report linking, healthV2, XSS-safe export, and retention purge', async () => {
  const dir = makeTempDir('ittoolkit-m6-asset-');
  try {
    // computeMachineId stability & fallback on placeholders
    const id1 = computeMachineId({
      biosUuid: '11111111-2222-3333-4444-555555555555',
      serialNumber: 'ABCDE12345678',
      computerName: 'LAB-01',
    });
    const id2 = computeMachineId({
      biosUuid: '11111111-2222-3333-4444-555555555555',
      serialNumber: 'ABCDE12345678',
      computerName: 'LAB-RENAMED',
    });
    assert.match(id1, /^pc_[0-9a-f]{16}$/);
    assert.equal(id1, id2);
    const idFallback = computeMachineId({
      biosUuid: '00000000-0000-0000-0000-000000000000',
      serialNumber: 'To be filled by O.E.M.',
      computerName: 'LAB-FALLBACK',
    });
    assert.match(idFallback, /^pc_[0-9a-f]{16}$/);

    const rawUuid = 'A9B8C7D6-E5F4-4321-8765-FEDCBA987654';
    const rawSerial = 'SN-SUPERSECRET-9876';
    let scanTests = [
      { id: 'hw_cpu', name: 'CPU', status: 'ok', summary: 'OK' },
      { id: 'sec_defender', name: 'Defender', status: 'ok', summary: 'OK' },
    ];

    const stubEngine = {
      toolkitRoot: REPO_ROOT,
      writableRoot: dir,
      settings: { roomNumber: 'R101', labName: 'AI Lab' },
      lastInventory: [{ name: 'Python', health: 'OK' }],
      loadLastScan: () => ({ tests: scanTests }),
      loadLastCleanup: () => ({ tasks: [] }),
      runAction: async (actionId) => {
        if (actionId === 'asset_collect') {
          return {
            status: 'ok',
            data: {
              computerName: 'ASSET-PC<script>',
              manufacturer: 'Dell',
              model: 'Precision 3660',
              serialNumber: rawSerial,
              biosUuid: rawUuid,
              osEdition: 'Windows 11 Pro',
              osCaption: 'Microsoft Windows 11 Pro',
              osVersion: '10.0.22631',
              osBuild: '22631',
              osArchitecture: '64-bit',
              domainOrWorkgroup: 'LAB.LOCAL',
              partOfDomain: true,
              cpu: { name: 'Core i7', cores: 16, logicalProcessors: 24 },
              ramGb: 32,
              storageSummary: [{ driveLetter: 'C:', label: 'OS', fileSystem: 'NTFS', totalGb: 512, freeGb: 200, freePct: 39 }],
              gpus: [{ name: 'NVIDIA RTX', driverVersion: '551.0', adapterRamMb: 8192 }],
              networkAdapters: [{ name: 'Ethernet', status: 'Up', macAddress: 'AA:BB:CC:DD:EE:FF', linkSpeed: '1 Gbps', ipv4: '10.0.0.10' }],
              activationState: 'Licensed',
              installedAppsCount: 42,
              driverCount: 120,
              problemDriverCount: 0,
            },
          };
        }
        return { status: 'unsupported', data: {} };
      },
    };

    const assets = new AssetEngine(stubEngine);

    // collectCurrentAsset
    const collected = await assets.collectCurrentAsset();
    assert.equal(collected.machineId, computeMachineId({ biosUuid: rawUuid, serialNumber: rawSerial, computerName: 'ASSET-PC<script>' }));
    assert.equal(collected.serialNumber, '****9876');
    assert.equal(Object.prototype.hasOwnProperty.call(collected, 'biosUuid'), false);
    assert.ok(!JSON.stringify(collected).includes(rawUuid));
    assert.ok(!JSON.stringify(collected).includes(rawSerial));

    // Verify raw disk store also never contains biosUuid or raw serial
    const storeDisk = fs.readFileSync(path.join(dir, 'config', 'state', 'assets.json'), 'utf8');
    assert.ok(!storeDisk.toLowerCase().includes('biosuuid'));
    assert.ok(!storeDisk.includes(rawUuid));
    assert.ok(!storeDisk.includes(rawSerial));

    // listAssets / getAsset
    const list = assets.listAssets();
    assert.equal(list.length, 1);
    assert.equal(list[0].machineId, collected.machineId);
    assert.equal(assets.getAsset('pc_does_not_exist'), null);
    assert.equal(assets.getAsset(collected.machineId).computerName, 'ASSET-PC<script>');

    // updateAssignment
    const updated = assets.updateAssignment(collected.machineId, {
      room: 'B202',
      lab: 'CS Lab',
      group: 'Row-A',
      notes: '<img src=x onerror=alert(3)>',
    });
    assert.equal(updated.assignment.room, 'B202');
    assert.equal(updated.assignment.lab, 'CS Lab');
    assert.equal(updated.assignment.group, 'Row-A');

    // addMaintenanceRecord (old + recent)
    const oldIso = new Date(Date.now() - 45 * 86400 * 1000).toISOString();
    const recentIso = new Date().toISOString();
    const oldRec = assets.addMaintenanceRecord(collected.machineId, {
      timestamp: oldIso,
      technician: 'Tech Old',
      ticketRef: 'T-001',
      symptom: 'Old fan noise',
      notes: 'Replaced fan',
    });
    assert.ok(oldRec.id);
    assets.addMaintenanceRecord(collected.machineId, {
      timestamp: recentIso,
      technician: 'Tech <script>alert(2)</script>',
      ticketRef: 'T-002',
      symptom: 'BIOS check',
      notes: 'Bearer topSecretToken12345',
    });

    // linkReportToAsset
    const repRef = assets.linkReportToAsset(collected.machineId, {
      kind: 'provisioning',
      path: path.join(dir, 'reports', 'prov.json'),
      label: 'Provisioning Report',
    });
    assert.equal(repRef.kind, 'provisioning');
    // Re-linking same path updates without duplicating
    assets.linkReportToAsset(collected.machineId, {
      kind: 'provisioning',
      path: path.join(dir, 'reports', 'prov.json'),
      label: 'Provisioning Report v2',
    });
    assert.equal(assets.getAsset(collected.machineId).attachedReports.length, 1);
    assert.equal(assets.getAsset(collected.machineId).attachedReports[0].label, 'Provisioning Report v2');

    // evaluateHealthV2 tracks trend against previous snapshot
    scanTests = [
      { id: 'hw_cpu', name: 'CPU', status: 'ok', summary: 'OK' },
      { id: 'sec_defender', name: 'Defender', status: 'fail', summary: 'AV = False' },
    ];
    const hv2 = assets.evaluateHealthV2(collected.machineId);
    assert.equal(hv2.trend.direction, 'regressed');
    assert.equal(hv2.criticalFindings.length, 1);
    assert.equal(assets.getAsset(collected.machineId).healthHistory.length, 2);

    // exportAssetReport JSON + XSS-safe HTML
    const exp = assets.exportAssetReport(collected.machineId);
    assert.ok(fs.existsSync(exp.jsonPath));
    assert.ok(fs.existsSync(exp.htmlPath));
    const jsonText = fs.readFileSync(exp.jsonPath, 'utf8');
    assert.ok(!jsonText.includes(rawUuid));
    assert.ok(!jsonText.includes(rawSerial));
    assert.ok(!jsonText.includes('topSecretToken12345'));

    const html = fs.readFileSync(exp.htmlPath, 'utf8');
    assert.ok(!html.includes('<script>alert(2)</script>'));
    assert.ok(!html.includes('<img src=x onerror=alert(3)>'));
    assert.ok(!html.includes('ASSET-PC<script>'));
    assert.ok(html.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(3)&gt;'));
    assert.ok(!html.includes(rawUuid));

    // purgeRetention validation & pruning old entries
    assert.throws(() => assets.purgeRetention(0), /positive integer/);
    assert.throws(() => assets.purgeRetention(-3), /positive integer/);
    assert.throws(() => assets.purgeRetention(1.5), /positive integer/);
    assert.throws(() => assets.purgeRetention('30'), /positive integer/);

    // Age first healthHistory snapshot directly in store so retention purge removes it
    const storePath = path.join(dir, 'config', 'state', 'assets.json');
    const storeData = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    storeData.assets[collected.machineId].healthHistory[0].evaluatedAt = oldIso;
    fs.writeFileSync(storePath, JSON.stringify(storeData, null, 2), 'utf8');

    const purgeRes = assets.purgeRetention(30);
    assert.equal(purgeRes.ok, true);
    assert.equal(purgeRes.purgedCount, 2); // 1 old maintenance + 1 old health snapshot
    const afterPurge = assets.getAsset(collected.machineId);
    assert.equal(afterPurge.maintenanceHistory.length, 1);
    assert.equal(afterPurge.maintenanceHistory[0].ticketRef, 'T-002');
    assert.equal(afterPurge.healthHistory.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('src/renderer/screens/assets.js passes node -c and contains all 3 data-asset-tab IDs', () => {
  const screenPath = path.join(REPO_ROOT, 'src', 'renderer', 'screens', 'assets.js');
  const check = spawnSync(process.execPath, ['-c', screenPath], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  assert.equal(check.status, 0, check.stderr || check.stdout);

  const src = fs.readFileSync(screenPath, 'utf8');
  assert.ok(src.includes('data-asset-tab='), 'assets.js must render data-asset-tab attributes');
  for (const tabId of ['inventory', 'health_v2', 'maintenance']) {
    const re = new RegExp(`id:\\s*'${tabId}'`);
    assert.ok(re.test(src), `assets.js missing tab definition for "${tabId}"`);
  }
});
