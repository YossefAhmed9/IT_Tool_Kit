'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');
const {
  ProvisioningEngine,
  validateProvisioningProfiles,
} = require('../src/main/engine/provisioning-engine');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'ittoolkit-m5-') {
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

test('M5 catalog/provisioning_profiles.json has 6 valid versioned profiles and prov_system_config exists', () => {
  const dir = makeTempDir('ittoolkit-m5-cat-');
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'catalog', 'provisioning_profiles.json'), 'utf8')
    );
    const validated = validateProvisioningProfiles(raw);
    assert.deepEqual(validated.errors, []);
    assert.equal(validated.profiles.length, 6);

    const ids = validated.profiles.map((p) => p.id);
    for (const expected of [
      'general_lab',
      'ai_lab',
      'programming_lab',
      'staff_pc',
      'it_tech_workstation',
      'custom',
    ]) {
      assert.ok(ids.includes(expected), `Missing provisioning profile: ${expected}`);
    }

    const engine = makeIsolatedEngine(dir);
    const manifest = engine.loadActions();
    assert.deepEqual(manifest.errors, []);
    assert.ok(manifest.actions.some((a) => a.id === 'prov_system_config'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M5 scripts/prov_system_config.ps1 passes AST check and live Preview/Undo/validation checks', { timeout: 60000 }, async () => {
  assertPsAstValid(['prov_system_config.ps1']);

  const dir = makeTempDir('ittoolkit-m5-live-');
  try {
    const engine = makeIsolatedEngine(dir);

    const preview = await engine.runAction('prov_system_config', 'Preview', { PowerPlan: 'Balanced' });
    assert.equal(preview.status, 'ok', preview.summary);
    assert.equal(preview.data.mode, 'Preview');
    assert.equal(preview.data.requested.powerPlan, 'Balanced');

    // runAction enforces supportsUndo: false; invoking the script directly returns unsupported
    const undoAction = await engine.runAction('prov_system_config', 'Undo', {});
    assert.equal(undoAction.status, 'error');
    assert.equal(undoAction.data.badArgs, true);
    const undoScript = await engine.runScript('prov_system_config.ps1', ['-Mode', 'Undo']);
    assert.equal(undoScript.status, 'unsupported');

    const badName = await engine.runAction('prov_system_config', 'Preview', {
      ComputerName: 'INVALID_NAME_TOO_LONG!',
    });
    assert.equal(badName.status, 'error');
    assert.equal(badName.data.badArgs, true);

    const badTz = await engine.runAction('prov_system_config', 'Preview', {
      TimeZoneId: 'Mars/Olympus_Mons',
    });
    assert.equal(badTz.status, 'error');
    assert.equal(badTz.data.badArgs, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ProvisioningEngine custom profiles, preflight, topological plan, pause/reboot/resume, retry, and XSS-safe report', async () => {
  const dir = makeTempDir('ittoolkit-m5-prov-');
  try {
    const executedLog = [];
    const attemptCounter = new Map();
    let failOnceStepId = 'network_check';
    let rebootAfterStepId = 'driver_pack';

    const stubEngine = {
      toolkitRoot: REPO_ROOT,
      writableRoot: dir,
      lastIdentity: {
        pcName: 'LAB-PC<script>',
        manufacturer: 'Dell Inc.',
        model: 'OptiPlex 7090',
        osCaption: 'Windows 11 Pro',
      },
      isAdmin: true,
      loadSettings: () => ({ offlineMode: false }),
      log: () => {},
      emit: () => {},
      hardware: {
        listDriverPacks: () => [
          { id: 'dell_7090', name: 'Dell OptiPlex 7090 Pack', manufacturer: 'Dell', model: 'OptiPlex 7090' },
        ],
      },
    };

    const stepExecutor = async (step, ctx) => {
      executedLog.push({ stepId: step.id, attempt: ctx.attempt });
      const count = (attemptCounter.get(step.id) || 0) + 1;
      attemptCounter.set(step.id, count);

      if (step.id === failOnceStepId && count === 1) {
        return { status: 'fail', summary: 'Transient network glitch' };
      }
      if (step.id === rebootAfterStepId && count === 1) {
        return {
          status: 'ok',
          summary: 'Driver pack staged; reboot needed',
          restartRequired: true,
        };
      }
      return {
        status: 'ok',
        summary: `Completed ${step.id} <img src=x onerror=alert(1)>`,
        restartRequired: false,
        verification: { ok: true, note: 'Verified ok' },
      };
    };

    const prov = new ProvisioningEngine(stubEngine, { stepExecutor });

    // 1. saveCustomProfile
    const saved = prov.saveCustomProfile({
      id: 'xss_custom_lab',
      name: 'Lab <script>alert(9)</script>',
      version: '2.1.0',
      powerPlan: 'LabNoSleep',
      baselineId: 'general_lab',
      steps: [
        { id: 'final_step', name: 'Final', kind: 'final_diagnostics', dependsOn: ['net_step'] },
        { id: 'sys_step', name: 'Sys', kind: 'system_config', dependsOn: [] },
        { id: 'net_step', name: 'Net', kind: 'network_check', dependsOn: ['sys_step'] },
      ],
    });
    assert.equal(saved.id, 'xss_custom_lab');
    assert.equal(saved.version, '2.1.0');
    assert.equal(saved.builtIn, false);
    assert.throws(
      () => prov.saveCustomProfile({
        id: 'general_lab',
        name: 'Overwrite attempt',
        version: '1.0.0',
        steps: [{ id: 's1', name: 'S1', kind: 'system_config', dependsOn: [] }],
      }),
      /Cannot overwrite built-in profile/
    );

    // 2. preflight (driver pack matching + invalid computerName check)
    const pfOk = prov.preflight('general_lab', { computerName: 'GLAB-101' });
    assert.equal(pfOk.ok, true);
    assert.ok(pfOk.matchedDriverPack);
    assert.equal(pfOk.matchedDriverPack.id, 'dell_7090');

    const pfBadName = prov.preflight('general_lab', { computerName: 'BAD NAME!!' });
    assert.equal(pfBadName.ok, false);
    const pcCheck = pfBadName.checks.find((c) => c.id === 'computer_name');
    assert.equal(pcCheck.status, 'fail');

    const pfDomWarn = prov.preflight('general_lab', { enableDomainJoin: true, credentialsProvided: false });
    assert.ok(pfDomWarn.warnings.some((w) => w.includes('credentialsProvided=true')));

    // 3. buildPlan topological order, domain_join opt-in gate, Autopilot independence notes
    const customPlan = prov.buildPlan('xss_custom_lab', {});
    assert.deepEqual(
      customPlan.steps.map((s) => s.id),
      ['sys_step', 'net_step', 'final_step']
    );

    const planDefault = prov.buildPlan('general_lab', {});
    const domDefault = planDefault.steps.find((s) => s.kind === 'domain_join');
    assert.equal(domDefault.skipped, true);
    assert.equal(planDefault.optionalDomainJoin, false);
    assert.ok(planDefault.autopilotNotes.toLowerCase().includes('independent'));

    const planHalfOptIn = prov.buildPlan('general_lab', { enableDomainJoin: true, credentialsProvided: false });
    assert.equal(planHalfOptIn.steps.find((s) => s.kind === 'domain_join').skipped, true);
    assert.equal(planHalfOptIn.optionalDomainJoin, false);

    const planBothOptIn = prov.buildPlan('general_lab', {
      enableDomainJoin: true,
      credentialsProvided: true,
      domain: 'lab.local',
    });
    assert.equal(planBothOptIn.steps.find((s) => s.kind === 'domain_join').skipped, false);
    assert.equal(planBothOptIn.optionalDomainJoin, true);

    // 4. Simulated interruption (stopAfterStepId) + retry on transient failure + reboot pause + clean resume
    const pausedRun = await prov.startOrResume({
      profileId: 'general_lab',
      maxRetries: 1,
      stopAfterStepId: 'network_check',
    });
    assert.equal(pausedRun.status, 'paused');
    assert.ok(pausedRun.completedStepIds.includes('system_config'));
    assert.ok(pausedRun.completedStepIds.includes('network_check'));
    const netStepAfterPause = pausedRun.steps.find((s) => s.id === 'network_check');
    assert.equal(netStepAfterPause.attempts, 2, 'Transient failure must retry once and succeed');

    // Resume hits driver_pack which returns restartRequired: true -> pauses with paused_reboot
    const rebootRun = await prov.startOrResume({
      runId: pausedRun.runId,
      maxRetries: 1,
    });
    assert.equal(rebootRun.status, 'paused_reboot');
    assert.equal(rebootRun.pendingReboot, true);
    assert.equal(rebootRun.pendingRebootStepId, 'driver_pack');

    // Confirm already-completed steps were NOT re-executed on resume
    const execIdsBeforeFinalResume = executedLog.map((e) => e.stepId);
    assert.equal(execIdsBeforeFinalResume.filter((id) => id === 'system_config').length, 1);

    // Resume after reboot -> finishes remaining steps cleanly without repeating completed steps
    rebootAfterStepId = null;
    failOnceStepId = null;
    const finishedRun = await prov.startOrResume({
      runId: rebootRun.runId,
      maxRetries: 1,
    });
    assert.equal(finishedRun.status, 'completed');
    assert.equal(finishedRun.pendingReboot, false);
    assert.equal(executedLog.filter((e) => e.stepId === 'system_config').length, 1);
    assert.equal(executedLog.filter((e) => e.stepId === 'driver_pack').length, 1);
    assert.equal(executedLog.filter((e) => e.stepId === 'network_check').length, 2);

    // 5. exportReport JSON + XSS-safe HTML with profile/version & machine info
    const xssRun = await prov.startOrResume({
      profileId: 'xss_custom_lab',
      maxRetries: 0,
    });
    assert.equal(xssRun.status, 'completed');
    const exp = prov.exportReport(xssRun.runId);
    assert.equal(exp.ok, true);
    assert.ok(fs.existsSync(exp.jsonPath));
    assert.ok(fs.existsSync(exp.htmlPath));

    const jsonReport = JSON.parse(fs.readFileSync(exp.jsonPath, 'utf8'));
    assert.equal(jsonReport.profileId, 'xss_custom_lab');
    assert.equal(jsonReport.profileVersion, '2.1.0');
    assert.equal(jsonReport.machine.pcName, 'LAB-PC<script>');

    const htmlReport = fs.readFileSync(exp.htmlPath, 'utf8');
    assert.ok(!htmlReport.includes('<script>alert(9)</script>'), 'Profile name XSS must be escaped');
    assert.ok(!htmlReport.includes('<img src=x onerror=alert(1)>'), 'Step summary XSS must be escaped');
    assert.ok(!htmlReport.includes('LAB-PC<script>'), 'Machine pcName XSS must be escaped');
    assert.ok(htmlReport.includes('&lt;script&gt;alert(9)&lt;/script&gt;'));
    assert.ok(htmlReport.includes('v2.1.0'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('src/renderer/screens/provisioning.js passes node -c', () => {
  const screenPath = path.join(REPO_ROOT, 'src', 'renderer', 'screens', 'provisioning.js');
  const check = spawnSync(process.execPath, ['-c', screenPath], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  assert.equal(check.status, 0, check.stderr || check.stdout);
});
