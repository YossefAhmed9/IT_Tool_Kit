'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');
const {
  HardwareEngine,
  BOOT_CRITICAL_CLASSES,
  compareDriverLists,
  validateInfName,
} = require('../src/main/engine/hardware-engine');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'ittoolkit-m4-') {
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

test('M4 actions exist in catalog/actions.json and integrity manifest passes', () => {
  const dir = makeTempDir('ittoolkit-m4-cat-');
  try {
    const engine = makeIsolatedEngine(dir);
    const manifest = engine.loadActions();
    assert.deepEqual(manifest.errors, []);
    const byId = new Map(manifest.actions.map((a) => [a.id, a]));

    for (const id of ['drv_inventory', 'drv_manage', 'prn_manage']) {
      assert.ok(byId.has(id), `Missing M4 action: ${id}`);
    }
    const drvManage = byId.get('drv_manage');
    assert.equal((drvManage.params || []).find((p) => p.name === 'ConfirmRemoval').switch, true);

    const prnManage = byId.get('prn_manage');
    assert.equal((prnManage.params || []).find((p) => p.name === 'ConfirmClearQueue').switch, true);
    assert.equal((prnManage.params || []).find((p) => p.name === 'ConfirmSpoolerRestart').switch, true);

    assert.equal(engine.verifyIntegrity().ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M4 scripts drv_inventory.ps1, drv_manage.ps1, prn_manage.ps1 pass Windows PowerShell 5.1 AST check', () => {
  assertPsAstValid(['drv_inventory.ps1', 'drv_manage.ps1', 'prn_manage.ps1']);
});

test('M4 live read-only action checks and safety confirmation guards', { timeout: 90000 }, async () => {
  const dir = makeTempDir('ittoolkit-m4-live-');
  try {
    const engine = makeIsolatedEngine(dir);

    // drv_inventory All / Problems
    const invAll = await engine.runAction('drv_inventory', 'Apply', { Filter: 'All' });
    assert.ok(['ok', 'warn'].includes(invAll.status), `Unexpected drv_inventory All status: ${invAll.status}`);
    assert.ok(Array.isArray(invAll.data.drivers));
    assert.equal(typeof invAll.data.totalCount, 'number');

    const invProb = await engine.runAction('drv_inventory', 'Apply', { Filter: 'Problems' });
    assert.ok(['ok', 'warn'].includes(invProb.status), `Unexpected drv_inventory Problems status: ${invProb.status}`);
    assert.ok(Array.isArray(invProb.data.drivers));
    assert.equal(invProb.data.filter, 'Problems');

    // prn_manage List & Undo
    const prnList = await engine.runAction('prn_manage', 'Apply', { Operation: 'List' });
    assert.ok(['ok', 'warn'].includes(prnList.status), `Unexpected prn_manage List status: ${prnList.status}`);
    assert.ok(Array.isArray(prnList.data.printers));
    assert.equal(typeof prnList.data.spoolerRunning, 'boolean');

    // runAction enforces supportsUndo: false; invoking the script directly returns unsupported
    const prnUndoAction = await engine.runAction('prn_manage', 'Undo', { Operation: 'ClearQueue' });
    assert.equal(prnUndoAction.status, 'error');
    assert.equal(prnUndoAction.data.badArgs, true);
    const prnUndoScript = await engine.runScript('prn_manage.ps1', ['-Mode', 'Undo', '-Operation', 'ClearQueue']);
    assert.equal(prnUndoScript.status, 'unsupported');

    // drv_manage Remove invalid INF rejected
    const drvBadInf = await engine.runAction('drv_manage', 'Apply', {
      Operation: 'Remove',
      InfName: 'system.inf',
      ConfirmRemoval: true,
    });
    assert.equal(drvBadInf.status, 'fail');
    assert.equal(drvBadInf.data.blocked, true);
    assert.equal(drvBadInf.data.badArgs, true);

    // drv_manage Remove without -ConfirmRemoval blocked
    const drvNoConfirm = await engine.runAction('drv_manage', 'Apply', {
      Operation: 'Remove',
      InfName: 'oem99999.inf',
      ConfirmRemoval: false,
    });
    assert.equal(drvNoConfirm.status, 'fail');
    assert.equal(drvNoConfirm.data.blocked, true);
    assert.ok(String(drvNoConfirm.summary).includes('ConfirmRemoval'));

    // prn_manage ClearQueue blocked without confirmation switch
    const prnClearBlocked = await engine.runAction('prn_manage', 'Apply', {
      Operation: 'ClearQueue',
      PrinterName: 'ITToolkit_Nonexistent_Test_Printer',
      ConfirmClearQueue: false,
    });
    assert.equal(prnClearBlocked.status, 'fail');
    assert.equal(prnClearBlocked.data.blocked, true);

    // prn_manage RestartSpooler blocked without confirmation switch
    const prnRestartBlocked = await engine.runAction('prn_manage', 'Apply', {
      Operation: 'RestartSpooler',
      ConfirmSpoolerRestart: false,
    });
    assert.equal(prnRestartBlocked.status, 'fail');
    assert.equal(prnRestartBlocked.data.blocked, true);

    // prn_manage TestConnectivity bad host rejected
    const prnBadHost = await engine.runAction('prn_manage', 'Apply', {
      Operation: 'TestConnectivity',
      HostAddress: 'bad host;whoami',
    });
    assert.equal(prnBadHost.status, 'fail');
    assert.equal(prnBadHost.data.badArgs, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HardwareEngine pure helpers, path traversal guards, and XSS-safe printer report export', async () => {
  const dir = makeTempDir('ittoolkit-m4-hw-');
  try {
    // BOOT_CRITICAL_CLASSES
    for (const cls of ['SCSIAdapter', 'HDC', 'DiskDrive', 'Net', 'System', 'Processor', 'ACPI', 'Display']) {
      assert.ok(BOOT_CRITICAL_CLASSES.has(cls), `Missing boot-critical class: ${cls}`);
    }

    // validateInfName
    assert.equal(validateInfName('oem0.inf'), true);
    assert.equal(validateInfName('oem42.INF'), true);
    assert.equal(validateInfName('  oem7.inf  '), true);
    assert.equal(validateInfName('system.inf'), false);
    assert.equal(validateInfName('disk.inf'), false);
    assert.equal(validateInfName('../oem1.inf'), false);
    assert.equal(validateInfName('oem1.inf;calc'), false);
    assert.equal(validateInfName('oem1.inf\0'), false);
    assert.equal(validateInfName(''), false);

    // compareDriverLists covers all 5 buckets
    const currentDrivers = [
      { hardwareId: 'PCI\\MATCH', deviceName: 'Match Dev', version: '2.0.0', infName: 'oem1.inf', provider: 'V1' },
      { hardwareId: 'PCI\\NEWER', deviceName: 'Newer Dev', version: '3.1.0', infName: 'oem2.inf', provider: 'V2' },
      { hardwareId: 'PCI\\OLDER', deviceName: 'Older Dev', version: '1.0.0', infName: 'oem3.inf', provider: 'V3' },
      { hardwareId: 'PCI\\LOCAL', deviceName: 'Local Only', version: '4.0.0', infName: 'oem4.inf', provider: 'V4' },
    ];
    const packDrivers = [
      { hardwareId: 'PCI\\MATCH', deviceName: 'Match Dev', version: '2.0.0', infName: 'oem1.inf', provider: 'V1' },
      { hardwareId: 'PCI\\NEWER', deviceName: 'Newer Dev', version: '3.0.0', infName: 'oem2.inf', provider: 'V2' },
      { hardwareId: 'PCI\\OLDER', deviceName: 'Older Dev', version: '1.5.0', infName: 'oem3.inf', provider: 'V3' },
      { hardwareId: 'PCI\\BACKUP', deviceName: 'Backup Only', version: '5.0.0', infName: 'oem5.inf', provider: 'V5' },
    ];

    const cmp = compareDriverLists(currentDrivers, packDrivers);
    assert.equal(cmp.matched.length, 1);
    assert.equal(cmp.newerLocal.length, 1);
    assert.equal(cmp.olderLocal.length, 1);
    assert.equal(cmp.onlyInBackup.length, 1);
    assert.equal(cmp.onlyLocal.length, 1);
    assert.equal(cmp.matched[0].hardwareId, 'PCI\\MATCH');
    assert.equal(cmp.newerLocal[0].hardwareId, 'PCI\\NEWER');
    assert.equal(cmp.olderLocal[0].hardwareId, 'PCI\\OLDER');
    assert.equal(cmp.onlyInBackup[0].hardwareId, 'PCI\\BACKUP');
    assert.equal(cmp.onlyLocal[0].hardwareId, 'PCI\\LOCAL');

    // Traversal rejection & XSS-safe printer report export
    const stubEngine = {
      writableRoot: dir,
      lastIdentity: { pcName: 'HW-LAB<script>' },
      log: () => {},
      loadActions: () => ({ actions: [{ id: 'prn_manage' }, { id: 'drv_manage' }, { id: 'drv_inventory' }] }),
      runAction: async (actionId, _mode, params) => {
        if (actionId === 'prn_manage' && params.Operation === 'List') {
          return {
            status: 'ok',
            summary: '1 printer',
            data: {
              spoolerRunning: true,
              spoolerStatus: 'Running',
              printers: [
                {
                  name: 'Office <script>alert(1)</script>',
                  driverName: '<img src=x onerror=alert(2)>',
                  portName: 'IP_10.0.0.5',
                  hostAddress: '10.0.0.5',
                  status: 'Normal',
                  jobCount: 2,
                  isDefault: true,
                  isNetwork: true,
                },
              ],
            },
          };
        }
        return { status: 'ok', data: {} };
      },
    };

    const hw = new HardwareEngine(stubEngine);
    fs.mkdirSync(hw.packsRoot, { recursive: true });

    await assert.rejects(() => hw.compareDriverPack('../outside'), /traversal/);
    await assert.rejects(() => hw.compareDriverPack('\\\\server\\share\\pack'), /UNC/);
    await assert.rejects(() => hw.compareDriverPack(path.resolve(dir, 'outside_pack')), /inside toolkit drivers folder/);
    await assert.rejects(() => hw.importDriverPack('../outside', 'Preview'), /traversal/);
    await assert.rejects(() => hw.importDriverPack('\\\\server\\share\\pack', 'Preview'), /UNC/);
    await assert.rejects(() => hw.importDriverPack(hw.packsRoot, 'Preview'), /specific pack folder/);

    const exported = await hw.exportPrinterReport();
    assert.equal(exported.ok, true);
    assert.equal(exported.printerCount, 1);
    assert.ok(fs.existsSync(exported.jsonPath));
    assert.ok(fs.existsSync(exported.htmlPath));

    const jsonData = JSON.parse(fs.readFileSync(exported.jsonPath, 'utf8'));
    assert.equal(jsonData.printerCount, 1);
    assert.equal(jsonData.spoolerStatus, 'Running');
    assert.equal(jsonData.printers[0].name, 'Office <script>alert(1)</script>');

    const html = fs.readFileSync(exported.htmlPath, 'utf8');
    assert.ok(!html.includes('<script>alert(1)</script>'), 'Printer name XSS must be escaped');
    assert.ok(!html.includes('<img src=x onerror=alert(2)>'), 'Driver name XSS must be escaped');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(2)&gt;'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('src/renderer/screens/hardware.js passes node -c and contains data-hw-tab IDs', () => {
  const screenPath = path.join(REPO_ROOT, 'src', 'renderer', 'screens', 'hardware.js');
  const check = spawnSync(process.execPath, ['-c', screenPath], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  assert.equal(check.status, 0, check.stderr || check.stdout);

  const src = fs.readFileSync(screenPath, 'utf8');
  assert.ok(src.includes('data-hw-tab='), 'hardware.js must render data-hw-tab attributes');
  for (const tabId of ['drivers', 'printers']) {
    const re = new RegExp(`id:\\s*'${tabId}'`);
    assert.ok(re.test(src), `hardware.js missing tab definition for "${tabId}"`);
  }
});
