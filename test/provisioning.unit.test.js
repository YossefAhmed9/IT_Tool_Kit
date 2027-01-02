'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ProvisioningEngine } = require('../src/main/engine/provisioning-engine');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-prov-'));
  fs.mkdirSync(path.join(dir, 'config', 'state'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
  return dir;
}

test('ProvisioningEngine loads all 6 versioned profiles, builds preview plan, and guards domain join', async () => {
  const dir = makeTempDir();
  try {
    const pv = new ProvisioningEngine({
      toolkitRoot: REPO_ROOT,
      writableRoot: dir,
      runAction: async () => ({ status: 'ok', summary: 'ok', data: {} }),
    });
    const profiles = pv.listProfiles();
    assert.equal(profiles.length, 6);
    for (const id of ['general_lab', 'ai_lab', 'programming_lab', 'staff_pc', 'it_technician', 'custom']) {
      assert.ok(profiles.some((p) => p.id === id), `Missing profile: ${id}`);
    }

    const plan = pv.buildPlan('ai_lab', { computerName: 'AI-LAB-01' });
    assert.equal(plan.profileVersion, '1.0.0');
    assert.equal(plan.offlineIndependent, true);
    assert.ok(plan.steps.length >= 4);

    const denied = await pv.runPreflight('ai_lab', { domainJoin: { enabled: true, authorized: false } });
    assert.equal(denied.ok, false);
    await assert.rejects(() => pv.startRun('ai_lab', { computerName: 'INVALID NAME WITH SPACES' }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ProvisioningEngine pauses on reboot, resumes skipping completed steps, retries failures, writes report & registers asset', async () => {
  const dir = makeTempDir();
  try {
    const calls = [];
    let powerAttempts = 0;
    let capturedAsset = false;

    const pv = new ProvisioningEngine({
      toolkitRoot: REPO_ROOT,
      writableRoot: dir,
      assets: { captureLocalAsset: () => { capturedAsset = true; } },
      runAction: async (actionId, _mode, params) => {
        calls.push(`${actionId}:${params.Operation || ''}`);
        if (params.Operation === 'RenameComputer') {
          return { status: 'ok', summary: 'Renamed', data: { rebootRequired: true } };
        }
        if (params.Operation === 'SetPowerPlan') {
          powerAttempts++;
          return powerAttempts === 1
            ? { status: 'fail', summary: 'Transient error', data: {} }
            : { status: 'ok', summary: 'Power plan set', data: {} };
        }
        return { status: 'ok', summary: 'ok', data: {} };
      },
    });

    const first = await pv.startRun('general_lab', { computerName: 'LAB-01' });
    assert.equal(first.status, 'pending_reboot');
    assert.ok(first.completedStepIds.includes('preflight'));
    assert.ok(first.completedStepIds.includes('naming'));

    const callsBeforeResume = calls.length;
    const resumed = await pv.resumeRun(first.runId);
    assert.equal(resumed.status, 'completed');
    assert.equal(powerAttempts, 2, 'Should retry failed step once');
    assert.ok(!calls.slice(callsBeforeResume).includes('prov_apply:Preflight'), 'Should skip completed idempotent preflight');
    assert.ok(fs.existsSync(resumed.reportPaths.jsonPath));
    assert.ok(fs.existsSync(resumed.reportPaths.htmlPath));
    assert.equal(capturedAsset, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
