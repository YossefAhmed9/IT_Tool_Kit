'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  STEP_OUTCOMES,
  TroubleshootEngine,
  validateWorkflowsManifest,
} = require('../src/main/engine/troubleshoot-engine');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-ts-'));
  fs.mkdirSync(path.join(dir, 'config', 'state'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
  return dir;
}

test('catalog/workflows.json validates cleanly with all 11 roadmap workflows', () => {
  const actions = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'catalog', 'actions.json'), 'utf8')).actions;
  const knownIds = new Set(actions.map((a) => a.id));
  knownIds.add('hw_printers'); // added in M4

  const raw = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'catalog', 'workflows.json'), 'utf8'));
  const res = validateWorkflowsManifest(raw, knownIds);
  assert.deepEqual(res.errors, []);
  assert.equal(res.workflows.length, 11);

  for (const id of [
    'no_internet',
    'slow_computer',
    'high_cpu',
    'high_ram',
    'windows_update_failure',
    'domain_connectivity',
    'gpu_display_driver',
    'printer_not_working',
    'disk_almost_full',
    'windows_startup',
    'bsod_crash',
  ]) {
    assert.ok(res.workflows.some((w) => w.id === id), `Missing workflow: ${id}`);
  }
});

test('no_internet workflow branches on stopOnFail, requires approval, re-verifies, and exports', async () => {
  const dir = makeTempDir();
  try {
    let fixed = false;
    const maintenanceAdded = [];
    const fakeEngine = {
      toolkitRoot: REPO_ROOT,
      writableRoot: dir,
      log: () => {},
      loadActions: () => ({ actions: [] }),
      assets: {
        addMaintenanceRecordForLocal: (rec) => maintenanceAdded.push(rec),
      },
      runAction: async (actionId, mode) => {
        if (actionId === 'net_reset' && mode === 'Apply') {
          fixed = true;
          return { status: 'ok', summary: 'Network reset complete', durationMs: 10 };
        }
        if (actionId === 'net_reset' && mode === 'Preview') {
          return { status: 'ok', summary: 'Would reset Winsock & IP', durationMs: 5 };
        }
        if (actionId === 'net_ipconfig') {
          return fixed
            ? { status: 'ok', summary: 'Ethernet connected', durationMs: 5 }
            : { status: 'fail', summary: 'No active adapter', durationMs: 5 };
        }
        return { status: 'ok', summary: `${actionId} ok`, durationMs: 5 };
      },
    };

    const ts = new TroubleshootEngine(fakeEngine);
    const session = await ts.runDiagnosis('no_internet');
    assert.equal(session.steps[0].outcome, STEP_OUTCOMES.FAIL);
    assert.equal(session.steps[1].outcome, STEP_OUTCOMES.SKIPPED);
    assert.equal(session.resolutionStatus, 'unresolved');
    assert.ok(session.proposedActions.some((a) => a.actionId === 'net_reset'));

    // Unapproved apply must be blocked
    const denied = await ts.applyAction(session.sessionId, 'net_reset', {}, { approved: false });
    assert.equal(denied.status, 'error');
    assert.equal(denied.data.approvalRequired, true);
    assert.equal(fixed, false);

    // Preview works safely
    const prev = await ts.previewAction(session.sessionId, 'net_reset', {});
    assert.equal(prev.status, 'ok');

    // Approved apply runs and auto-verifies
    const applied = await ts.applyAction(session.sessionId, 'net_reset', {}, { approved: true });
    assert.equal(applied.actionResult.status, 'ok');
    assert.equal(applied.session.resolutionStatus, 'resolved');

    // Export writes report and links maintenance history
    const outPath = ts.exportSession(session.sessionId);
    assert.ok(fs.existsSync(outPath));
    assert.equal(maintenanceAdded.length, 1);
    assert.equal(maintenanceAdded[0].workflowId, 'no_internet');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('slow_computer workflow reports partially_resolved when only some checks improve', async () => {
  const dir = makeTempDir();
  try {
    let storageFixed = false;
    const fakeEngine = {
      toolkitRoot: REPO_ROOT,
      writableRoot: dir,
      log: () => {},
      loadActions: () => ({ actions: [] }),
      runAction: async (actionId) => {
        if (actionId === 'clean_temp') {
          storageFixed = true;
          return { status: 'ok', summary: 'Cleaned 1 GB', durationMs: 5 };
        }
        if (actionId === 'diag_storage') {
          return storageFixed
            ? { status: 'ok', summary: 'Disk OK', durationMs: 5 }
            : { status: 'fail', summary: 'Disk almost full', durationMs: 5 };
        }
        if (actionId === 'diag_startup') {
          return { status: 'warn', summary: 'High startup count', durationMs: 5 };
        }
        return { status: 'ok', summary: 'OK', durationMs: 5 };
      },
    };

    const ts = new TroubleshootEngine(fakeEngine);
    const sess = await ts.runDiagnosis('slow_computer');
    assert.equal(sess.resolutionStatus, 'unresolved');
    const out = await ts.applyAction(sess.sessionId, 'clean_temp', {}, { approved: true });
    assert.equal(out.session.resolutionStatus, 'partially_resolved');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
