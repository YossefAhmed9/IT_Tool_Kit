const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine, DEFAULT_SETTINGS } = require('../src/main/engine');
const { parseCliArgs } = require('../src/main/cli');
const { writeIntegrityManifest } = require('../tools/generate_integrity');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempToolkit() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-domain-'));
  fs.mkdirSync(path.join(dir, 'catalog'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts', 'common'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'config', 'state'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
  fs.copyFileSync(
    path.join(REPO_ROOT, 'scripts', 'common', 'common.ps1'),
    path.join(dir, 'scripts', 'common', 'common.ps1')
  );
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

test('manifest validates with diag_domain and repair_domain_trust and integrity passes', () => {
  const engine = makeEngine(REPO_ROOT);
  const manifest = engine.loadActions();
  assert.deepEqual(manifest.errors, []);
  assert.equal(engine.integrityStatus.ok, true);

  const diag = manifest.actions.find((a) => a.id === 'diag_domain');
  assert.ok(diag, 'Missing diag_domain action');
  assert.equal(diag.category, 'diagnose');
  assert.equal(diag.needsAdmin, false);

  const repair = manifest.actions.find((a) => a.id === 'repair_domain_trust');
  assert.ok(repair, 'Missing repair_domain_trust action');
  assert.equal(repair.category, 'repair');
  assert.equal(repair.needsAdmin, true);
  assert.equal(repair.supportsPreview, true);
  assert.equal(repair.requiresCredentials, true);
});

test('diag_domain.ps1 returns all 5 tests obeying diagnostic contract', async () => {
  const engine = makeEngine(REPO_ROOT);
  const res = await engine.runScript('diag_domain.ps1', [], 60000, null, { silent: true });
  assert.equal(res.status, 'ok', res.summary);
  assert.ok(Array.isArray(res.data.tests));
  assert.equal(res.data.tests.length, 5);

  const expectedIds = [
    'dom_membership',
    'dom_dc_reach',
    'dom_trust',
    'dom_time_skew',
    'dom_local_admins',
  ];
  const validStatuses = new Set(['ok', 'warn', 'fail', 'error', 'unsupported', 'needs_admin']);
  for (const id of expectedIds) {
    const t = res.data.tests.find((x) => x.id === id);
    assert.ok(t, `Missing test ${id}`);
    assert.ok(Array.isArray(t.messages), `${id} messages must be an array`);
    assert.ok(validStatuses.has(t.status), `Invalid status ${t.status} on ${id}`);
  }

  const localAdmins = res.data.tests.find((x) => x.id === 'dom_local_admins');
  assert.ok(Array.isArray(localAdmins.data.enabled), 'dom_local_admins.data.enabled must be an array');
});

test('repair_domain_trust.ps1 Preview and Undo obey unified lifecycle contract', async () => {
  const engine = makeEngine(REPO_ROOT);
  const prev = await engine.runAction('repair_domain_trust', 'Preview');
  assert.ok(['ok', 'warn'].includes(prev.status), `Unexpected status ${prev.status}: ${prev.summary}`);
  assert.ok(Array.isArray(prev.changed));
  assert.equal(prev.bytesFreed, 0);
  assert.equal(prev.risk, 'caution');
  assert.equal(prev.needsAdmin, true);
  assert.ok(Array.isArray(prev.data.enabledLocalAdmins));

  const undo = await engine.runScript('repair_domain_trust.ps1', ['-Mode', 'Undo'], 30000, null, { silent: true });
  assert.equal(undo.status, 'unsupported');
});

test('stdin credential pipe delivers secrets without leaking them to logs or audit journal', async () => {
  const dir = makeTempToolkit();
  const secretPass = 'SuperSecret_Test_Password_987!';
  try {
    fs.writeFileSync(path.join(dir, 'scripts', 'mock_cred.ps1'), [
      'param(',
      "    [ValidateSet('Preview', 'Apply', 'Undo')]",
      "    [string]$Mode = 'Preview',",
      '    [switch]$ReadCredentialsFromStdin',
      ')',
      "$ErrorActionPreference = 'Stop'",
      ". (Join-Path $PSScriptRoot 'common\\common.ps1')",
      '$gotUser = ""',
      '$gotPassLen = 0',
      'if ($ReadCredentialsFromStdin) {',
      '    $raw = [Console]::In.ReadToEnd()',
      '    $obj = $raw | ConvertFrom-Json',
      '    $gotUser = [string]$obj.username',
      '    $gotPassLen = ([string]$obj.password).Length',
      '}',
      "Write-Result -Id 'mock_cred' -Status 'ok' -Summary 'checked creds' -Data @{ gotUser = $gotUser; gotPassLen = $gotPassLen } -Messages @() -Changed @() -BytesFreed 0 -Risk 'caution' -NeedsAdmin $false",
      'exit 0',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'catalog', 'actions.json'), JSON.stringify({
      schemaVersion: 1,
      actions: [{
        id: 'mock_cred',
        name: 'Mock Cred',
        description: 'Test stdin creds',
        category: 'repair',
        script: 'mock_cred.ps1',
        risk: 'caution',
        needsAdmin: false,
        supportsPreview: true,
        supportsUndo: false,
        requiresCredentials: true,
        params: [],
        estimatedSeconds: 1,
        tags: ['test'],
      }],
    }));
    writeIntegrityManifest(dir);

    const engine = makeEngine(dir);
    const res = await engine.runAction('mock_cred', 'Apply', {
      _credentials: { username: 'CAMPUS\\itadmin', password: secretPass },
    });
    assert.equal(res.status, 'ok', res.summary);
    assert.equal(res.data.gotUser, 'CAMPUS\\itadmin');
    assert.equal(res.data.gotPassLen, secretPass.length);

    const logText = fs.readFileSync(engine.logFilePath, 'utf8');
    assert.equal(logText.includes(secretPass), false, 'Password leaked into session log file');
    assert.equal(JSON.stringify(engine.logEntries).includes(secretPass), false, 'Password leaked into in-memory logs');

    const auditText = fs.readFileSync(engine.auditFilePath, 'utf8');
    assert.equal(auditText.includes(secretPass), false, 'Password leaked into audit.jsonl');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('repair_domain_trust persists last_domain.json on unjoin, attaches on Preview, and clears on rejoin', async () => {
  const dir = makeTempToolkit();
  try {
    const flagFile = path.join(dir, 'mock_step.txt');
    fs.writeFileSync(path.join(dir, 'scripts', 'repair_domain_trust.ps1'), [
      'param(',
      "    [ValidateSet('Preview', 'Apply', 'Undo')]",
      "    [string]$Mode = 'Preview',",
      "    [string]$TargetDomain = '',",
      "    [string]$AllowFallbackUnjoin = 'false',",
      '    [switch]$ReadCredentialsFromStdin',
      ')',
      "$ErrorActionPreference = 'Stop'",
      ". (Join-Path $PSScriptRoot 'common\\common.ps1')",
      `if ($Mode -eq 'Preview') {`,
      "    Write-Result -Id 'repair_domain_trust' -Status 'ok' -Summary 'preview' -Data @{ partOfDomain = $false } -Messages @() -Changed @() -BytesFreed 0 -Risk 'caution' -NeedsAdmin $true",
      '    exit 0',
      '}',
      `$step = if (Test-Path -LiteralPath '${flagFile.replace(/'/g, "''")}') { (Get-Content -LiteralPath '${flagFile.replace(/'/g, "''")}' -Raw).Trim() } else { '' }`,
      "if ($step -eq 'unjoin') {",
      "    Write-Result -Id 'repair_domain_trust' -Status 'warn' -Summary 'unjoined' -Data @{ unjoinedFrom = 'campus.edu'; restartRequired = $true } -Messages @() -Changed @() -BytesFreed 0 -Risk 'caution' -NeedsAdmin $true",
      "} else {",
      "    Write-Result -Id 'repair_domain_trust' -Status 'ok' -Summary 'joined' -Data @{ joinedDomain = 'campus.edu'; restartRequired = $true } -Messages @() -Changed @() -BytesFreed 0 -Risk 'caution' -NeedsAdmin $true",
      '}',
      'exit 0',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'catalog', 'actions.json'), JSON.stringify({
      schemaVersion: 1,
      actions: [{
        id: 'repair_domain_trust',
        name: 'Domain Trust Repair',
        description: 'Mock',
        category: 'repair',
        script: 'repair_domain_trust.ps1',
        risk: 'caution',
        needsAdmin: true,
        supportsPreview: true,
        supportsUndo: false,
        requiresCredentials: true,
        params: [
          { name: 'AllowFallbackUnjoin', type: 'boolean', default: false, label: 'Fallback' },
          { name: 'TargetDomain', type: 'string', default: '', label: 'Target Domain', modalOnly: true },
        ],
        estimatedSeconds: 1,
        tags: ['domain'],
      }],
    }));
    writeIntegrityManifest(dir);

    const engine = makeEngine(dir);
    fs.writeFileSync(flagFile, 'unjoin', 'utf8');
    const unjoinRes = await engine.runAction('repair_domain_trust', 'Apply', {
      _credentials: { username: 'CAMPUS\\admin', password: 'NeverStoredPassword!' },
    });
    assert.equal(unjoinRes.status, 'warn');
    assert.equal(fs.existsSync(engine.lastDomainPath), true);
    const savedRaw = fs.readFileSync(engine.lastDomainPath, 'utf8');
    const savedObj = JSON.parse(savedRaw);
    assert.equal(savedObj.domain, 'campus.edu');
    assert.equal(savedRaw.includes('NeverStoredPassword!'), false);

    const prevRes = await engine.runAction('repair_domain_trust', 'Preview');
    assert.equal(prevRes.data.savedDomain, 'campus.edu');

    fs.writeFileSync(flagFile, 'join', 'utf8');
    const joinRes = await engine.runAction('repair_domain_trust', 'Apply', {
      TargetDomain: 'campus.edu',
      _credentials: { username: 'CAMPUS\\admin', password: 'NeverStoredPassword!' },
    });
    assert.equal(joinRes.status, 'ok');
    assert.equal(fs.existsSync(engine.lastDomainPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('headless Electron CLI runs diag_domain and repair_domain_trust Preview cleanly', () => {
  const electronExe = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const runCli = (args) => spawnSync(electronExe, ['.', ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });

  const diagRes = runCli(['--run', 'diag_domain', '--json']);
  assert.equal(diagRes.status, 0, diagRes.stderr);
  const diagJson = JSON.parse(diagRes.stdout.trim().split(/\r?\n/).pop());
  assert.equal(diagJson.id, 'diag_domain');
  assert.equal(diagJson.status, 'ok');

  const prevRes = runCli(['--run', 'repair_domain_trust', '--mode', 'Preview', '--json']);
  assert.equal(prevRes.status, 0, prevRes.stderr);
  const prevJson = JSON.parse(prevRes.stdout.trim().split(/\r?\n/).pop());
  assert.equal(prevJson.id, 'repair_domain_trust');
  assert.ok(Array.isArray(prevJson.changed) && prevJson.changed.length >= 2);
});

test('common.ps1 event summary, clock skew formatting, and invalid-host safety work cleanly', () => {
  const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const commonPath = path.join(REPO_ROOT, 'scripts', 'common', 'common.ps1').replace(/'/g, "''");
  const script = [
    `. '${commonPath}'`,
    '$ev1 = "This computer was not able to set up a secure session with a domain controller in domain BUA due to the following:`r`n`r`nThere are currently no logon servers available to service the logon request."',
    '$ev2 = "Line one`nLine two"',
    '$evLong = ("A" * 20) + ":`n" + ("B" * 300)',
    '$out = [ordered]@{',
    '  ev1 = Format-EventMessageSummary -Message $ev1',
    '  ev2 = Format-EventMessageSummary -Message $ev2',
    '  evEmpty = Format-EventMessageSummary -Message ""',
    '  evBlank = Format-EventMessageSummary -Message "   `r`n  "',
    '  evTrunc = Format-EventMessageSummary -Message $evLong -MaxLength 80',
    '  skewAhead = Format-ClockSkew -OffsetSec -43898.51 -TargetHost "bua-dc1.bua.local"',
    '  skewBehind = Format-ClockSkew -OffsetSec 43898.51 -TargetHost "bua-dc1.bua.local"',
    '  skewSync = Format-ClockSkew -OffsetSec 0.15 -TargetHost "bua-dc1.bua.local"',
    '  skewSubMin = Format-ClockSkew -OffsetSec -45.2',
    '  skewDay = Format-ClockSkew -OffsetSec 97200',
    '  badNtp = ($null -eq (Get-NtpUtcTime -HostName "bad host;id"))',
    '  badSkew = (Get-ClockSkewVsHost -HostName "bad host;id")',
    '}',
    '$out | ConvertTo-Json -Compress -Depth 4',
  ].join('\n');

  const res = spawnSync(psExe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  assert.equal(res.status, 0, res.stderr);
  const data = JSON.parse(res.stdout.trim());

  assert.equal(
    data.ev1,
    'This computer was not able to set up a secure session with a domain controller in domain BUA due to the following: There are currently no logon servers available to service the logon request.'
  );
  assert.equal(data.ev2, 'Line one Line two');
  assert.equal(data.evEmpty, '');
  assert.equal(data.evBlank, '');
  assert.equal(data.evTrunc.length, 80);
  assert.ok(data.evTrunc.endsWith('...'));

  assert.equal(data.skewAhead, '43898.51s (~12h 11m, local clock ahead of bua-dc1.bua.local)');
  assert.equal(data.skewBehind, '43898.51s (~12h 11m, local clock behind bua-dc1.bua.local)');
  assert.equal(data.skewSync, '0.15s (in sync)');
  assert.equal(data.skewSubMin, '45.2s (local clock ahead)');
  assert.equal(data.skewDay, '97200s (~1d 3h, local clock behind)');

  assert.equal(data.badNtp, true);
  assert.equal(data.badSkew.ok, false);
  assert.equal(data.badSkew.raw, 'Invalid hostname');
});

test('PowerShell parser reports 0 syntax errors on modified domain and time scripts', () => {
  const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const files = [
    path.join(REPO_ROOT, 'scripts', 'common', 'common.ps1'),
    path.join(REPO_ROOT, 'scripts', 'diag_domain.ps1'),
    path.join(REPO_ROOT, 'scripts', 'repair_domain_trust.ps1'),
    path.join(REPO_ROOT, 'scripts', 'repair_domain_methods.ps1'),
    path.join(REPO_ROOT, 'scripts', 'repair_enable_local_admin.ps1'),
    path.join(REPO_ROOT, 'scripts', 'fix_run.ps1'),
  ];
  const fileList = files.map((f) => `'${f.replace(/'/g, "''")}'`).join(', ');
  const script = [
    `$files = @(${fileList})`,
    '$errors = @()',
    'foreach ($f in $files) {',
    '  $tokens = $null; $parseErrs = $null',
    '  $null = [System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$tokens, [ref]$parseErrs)',
    '  foreach ($e in $parseErrs) { $errors += "$f`:$($e.Extent.StartLineNumber): $($e.Message)" }',
    '}',
    'ConvertTo-Json -InputObject @($errors) -Compress',
  ].join('\n');

  const res = spawnSync(psExe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  assert.equal(res.status, 0, res.stderr);
  const parseErrors = JSON.parse(res.stdout.trim());
  assert.deepEqual(parseErrors, []);
});

test('Set-W32TimeUnlimitedPhase writes MaxPos/MaxNegPhaseCorrection DWORD 0xFFFFFFFF to isolated key', () => {
  const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const commonPath = path.join(REPO_ROOT, 'scripts', 'common', 'common.ps1').replace(/'/g, "''");
  const regKey = `HKCU\\Software\\ITToolkit_Test_W32_${Date.now()}`;
  const psKey = `HKCU:\\Software\\ITToolkit_Test_W32_${regKey.split('ITToolkit_Test_W32_')[1]}`;
  const script = [
    `. '${commonPath}'`,
    'try {',
    `  $r = Set-W32TimeUnlimitedPhase -RegKeyPath '${regKey}'`,
    `  $props = Get-ItemProperty -LiteralPath '${psKey}' -ErrorAction Stop`,
    `  $pos = [uint32]$props.MaxPosPhaseCorrection`,
    `  $neg = [uint32]$props.MaxNegPhaseCorrection`,
    '  [ordered]@{ ok = $r.ok; pos = $pos; neg = $neg } | ConvertTo-Json -Compress',
    '} finally {',
    `  if (Test-Path -LiteralPath '${psKey}') { Remove-Item -LiteralPath '${psKey}' -Recurse -Force -ErrorAction SilentlyContinue }`,
    '}',
  ].join('\n');

  const res = spawnSync(psExe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  assert.equal(res.status, 0, res.stderr);
  const data = JSON.parse(res.stdout.trim());
  assert.equal(data.ok, true);
  assert.equal(data.pos, 0xFFFFFFFF);
  assert.equal(data.neg, 0xFFFFFFFF);
});

test('enable_local_admin manifest, Preview, non-existent/system guards, and CLI work cleanly', async () => {
  const engine = makeEngine(REPO_ROOT);
  const manifest = engine.loadActions();
  assert.deepEqual(manifest.errors, []);
  const act = manifest.actions.find((a) => a.id === 'enable_local_admin');
  assert.ok(act, 'Missing enable_local_admin action');
  assert.equal(act.category, 'repair');
  assert.equal(act.supportsPreview, true);
  assert.equal(act.supportsUndo, true);
  assert.equal(act.needsAdmin, true);

  const prev = await engine.runAction('enable_local_admin', 'Preview', {});
  assert.ok(['ok', 'warn'].includes(prev.status), prev.summary);
  assert.ok(Array.isArray(prev.data.candidates));
  assert.ok(Array.isArray(prev.data.enabledAdmins));

  for (const excluded of ['guest', 'defaultaccount', 'wdagutilityaccount']) {
    assert.equal(
      prev.data.candidates.some((c) => String(c.name).toLowerCase() === excluded),
      false,
      `System account ${excluded} must not appear in candidates`
    );
  }

  // Negative guard: refuses nonexistent user (must never create a new account)
  const missing = await engine.runAction('enable_local_admin', 'Apply', {
    AccountName: 'NewUserThatDoesNotExist_999',
  });
  assert.equal(missing.status, 'fail');
  assert.ok(missing.summary.includes('BLOCKED'), missing.summary);
  assert.equal(missing.data.notFound, true);

  // Negative guard: refuses Guest and DefaultAccount
  for (const sysName of ['Guest', 'DefaultAccount']) {
    const sysRes = await engine.runAction('enable_local_admin', 'Apply', {
      AccountName: sysName,
    });
    assert.equal(sysRes.status, 'fail');
    assert.ok(sysRes.summary.includes('BLOCKED'), sysRes.summary);
    assert.equal(sysRes.data.systemAccount, true);
  }

  // Headless CLI Preview check
  const electronExe = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const cliRes = spawnSync(electronExe, ['.', '--run', 'enable_local_admin', '--mode', 'Preview', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
  assert.equal(cliRes.status, 0, cliRes.stderr);
  const cliJson = JSON.parse(cliRes.stdout.trim().split(/\r?\n/).pop());
  assert.equal(cliJson.id, 'enable_local_admin');
  assert.ok(Array.isArray(cliJson.data.candidates));
});

test('auto-elevation setting, pending install persistence, and --no-auto-elevate flag work cleanly', () => {
  assert.equal(DEFAULT_SETTINGS.autoElevateOnStart, false);

  const cliCheck = parseCliArgs(['ITToolkit.exe', '--no-auto-elevate'], true);
  assert.equal(cliCheck.isCli, false);

  const dir = makeTempToolkit();
  try {
    const engine = makeEngine(dir);
    assert.equal(engine.savePendingInstall(['vscode', 'python312'], true), true);
    assert.equal(fs.existsSync(engine.pendingInstallPath), true);

    const consumed = engine.consumePendingInstall();
    assert.deepEqual(consumed, { appIds: ['vscode', 'python312'], autoStart: true });
    assert.equal(fs.existsSync(engine.pendingInstallPath), false, 'consumePendingInstall must delete file');
    assert.equal(engine.consumePendingInstall(), null);

    // Expired queue must be discarded
    fs.writeFileSync(engine.pendingInstallPath, JSON.stringify({
      appIds: ['git'],
      autoStart: true,
      savedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
    }));
    assert.equal(engine.consumePendingInstall(10 * 60 * 1000), null);
    assert.equal(fs.existsSync(engine.pendingInstallPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('domain_fix_toolkit manifest, enriched diag_domain, and repair_domain_trust FixPublicDns validate cleanly', async () => {
  const engine = makeEngine(REPO_ROOT);
  const manifest = engine.loadActions();
  assert.deepEqual(manifest.errors, []);

  const solver = manifest.actions.find((a) => a.id === 'domain_fix_toolkit');
  assert.ok(solver, 'Missing domain_fix_toolkit action');
  assert.equal(solver.category, 'repair');
  assert.equal(solver.needsAdmin, false);
  assert.equal(solver.supportsPreview, true);
  assert.equal(solver.supportsUndo, false);

  const trust = manifest.actions.find((a) => a.id === 'repair_domain_trust');
  assert.ok(trust.params.some((p) => p.name === 'FixPublicDns' && p.type === 'boolean' && p.default === true));

  const diagRes = await engine.runScript('diag_domain.ps1', [], 60000, null, { silent: true });
  assert.equal(diagRes.status, 'ok');
  assert.equal(diagRes.data.tests.length, 5);
  const mem = diagRes.data.tests.find((t) => t.id === 'dom_membership');
  const trustT = diagRes.data.tests.find((t) => t.id === 'dom_trust');
  const skewT = diagRes.data.tests.find((t) => t.id === 'dom_time_skew');
  const laT = diagRes.data.tests.find((t) => t.id === 'dom_local_admins');

  assert.equal('cachedLogonsCount' in mem.data, true);
  assert.ok(trustT.data.services && trustT.data.services.Netlogon && trustT.data.services.W32Time);
  if (skewT.status !== 'unsupported' && skewT.data.dcHost) {
    assert.ok(skewT.data.timeZoneId !== undefined);
  }
  assert.equal(typeof laT.data.lapsConfigured, 'boolean');
  assert.equal(engine.verifyIntegrity().ok, true);
});

test('repair_domain_methods.ps1 Preview, UserQuickFix, ExportBundle, RemoteWinRM guard, and CLI work un-elevated', async () => {
  const engine = makeEngine(REPO_ROOT);

  const prev = await engine.runAction('domain_fix_toolkit', 'Preview', {});
  assert.ok(['ok', 'warn'].includes(prev.status), prev.summary);
  assert.equal(prev.needsAdmin, false);
  assert.ok(Array.isArray(prev.data.methods) && prev.data.methods.length === 4);
  const methodIds = prev.data.methods.map((m) => m.id);
  for (const id of ['UserQuickFix', 'AdLdapCheckRepair', 'RemoteWinRM', 'ExportBundle']) {
    assert.ok(methodIds.includes(id), `Missing method ${id}`);
  }

  const undo = await engine.runScript('repair_domain_methods.ps1', ['-Mode', 'Undo'], 30000, null, { silent: true });
  assert.equal(undo.status, 'unsupported');

  const quick = await engine.runAction('domain_fix_toolkit', 'Apply', { Method: 'UserQuickFix' });
  assert.ok(['ok', 'warn'].includes(quick.status), quick.summary);
  assert.equal(quick.data.method, 'UserQuickFix');
  assert.ok(Array.isArray(quick.changed) && quick.changed.length >= 2);

  const badHost = await engine.runAction('domain_fix_toolkit', 'Apply', {
    Method: 'RemoteWinRM',
    TargetComputer: 'bad host;whoami',
    _credentials: { username: 'CAMPUS\\admin', password: 'ignored' },
  });
  assert.equal(badHost.status, 'fail');
  assert.equal(badHost.data.blocked, true);

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-dom-bundle-'));
  try {
    const exp = await engine.runAction('domain_fix_toolkit', 'Apply', {
      Method: 'ExportBundle',
      OutputDir: outDir,
      PcNameOverride: 'LAB-PC-99',
      TargetDomain: 'campus.edu',
    });
    assert.equal(exp.status, 'ok', exp.summary);
    assert.equal(exp.data.files.length, 4);
    const dir = exp.data.bundleDir;
    for (const fname of [
      'Fix-Domain-LAB-PC-99.ps1',
      'Run-Fix-Domain.cmd',
      'JARVIS_OneLiner.txt',
      'Remote_Fix_From_TechPC.ps1',
    ]) {
      const full = path.join(dir, fname);
      assert.equal(fs.existsSync(full), true, `Missing exported bundle file: ${fname}`);
      const content = fs.readFileSync(full, 'utf8');
      assert.equal(content.includes('YourNewPass'), false, `${fname} must not contain hardcoded passwords`);
      assert.equal(content.includes('ignored'), false, `${fname} must not leak credentials`);
    }
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }

  const electronExe = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const cliRes = spawnSync(electronExe, ['.', '--run', 'domain_fix_toolkit', '--mode', 'Preview', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
  assert.equal(cliRes.status, 0, cliRes.stderr);
  const cliJson = JSON.parse(cliRes.stdout.trim().split(/\r?\n/).pop());
  assert.equal(cliJson.id, 'domain_fix_toolkit');
  assert.equal(cliJson.needsAdmin, false);
});
