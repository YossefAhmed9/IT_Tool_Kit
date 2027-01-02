'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ToolkitEngine } = require('../src/main/engine');
const {
  VALID_STEP_OUTCOMES,
  mapStatusToOutcome,
  evaluateCondition,
  evaluateWorkflowRules,
  computeResolutionStatus,
  TroubleshootEngine,
} = require('../src/main/engine/troubleshoot-engine');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'ittoolkit-m2-') {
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

test('catalog/workflows.json loads cleanly with 11 workflows and valid action references', () => {
  const dir = makeTempDir('ittoolkit-m2-wf-');
  try {
    const engine = makeIsolatedEngine(dir);
    const actionsManifest = engine.loadActions();
    assert.deepEqual(actionsManifest.errors, []);
    const actionIds = new Set(actionsManifest.actions.map((a) => a.id));

    const wfRes = engine.troubleshoot.loadWorkflows();
    assert.deepEqual(wfRes.errors, []);
    assert.equal(wfRes.workflows.length, 11);

    const noNet = wfRes.workflows.find((w) => w.id === 'no_internet');
    const slowPc = wfRes.workflows.find((w) => w.id === 'slow_computer');
    assert.ok(noNet && noNet.featured === true, 'no_internet must exist and be featured');
    assert.ok(slowPc && slowPc.featured === true, 'slow_computer must exist and be featured');

    const newM2Ids = [
      'high_cpu_usage',
      'high_ram_usage',
      'windows_startup_problem',
      'bsod_crash_investigation',
    ];
    for (const id of newM2Ids) {
      const wf = wfRes.workflows.find((w) => w.id === id);
      assert.ok(wf, `Missing new M2 workflow: ${id}`);
      assert.ok(typeof wf.name === 'string' && wf.name.trim().length > 0, `${id} missing name`);
      assert.ok(typeof wf.category === 'string' && wf.category.trim().length > 0, `${id} missing category`);
      assert.ok(typeof wf.symptom === 'string' && wf.symptom.trim().length > 0, `${id} missing symptom`);
      assert.ok(Array.isArray(wf.steps) && wf.steps.length > 0, `${id} must have at least one step`);
      assert.ok(Array.isArray(wf.rules) && wf.rules.length > 0, `${id} must have at least one rule`);
      for (const step of wf.steps) {
        assert.ok(typeof step.why === 'string' && step.why.trim().length > 0, `${id}.${step.id} missing why`);
      }
    }

    for (const wf of wfRes.workflows) {
      for (const step of wf.steps) {
        assert.ok(actionIds.has(step.actionId), `${wf.id}.${step.id} references missing action ${step.actionId}`);
      }
      for (const rule of wf.rules) {
        for (const pa of rule.proposedActions || []) {
          assert.ok(actionIds.has(pa.actionId), `${wf.id}.${rule.id} references missing action ${pa.actionId}`);
        }
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pure helpers: mapStatusToOutcome, evaluateCondition, evaluateWorkflowRules, computeResolutionStatus', () => {
  // mapStatusToOutcome
  assert.equal(mapStatusToOutcome('ok'), 'Pass');
  assert.equal(mapStatusToOutcome('warn'), 'Warning');
  assert.equal(mapStatusToOutcome('fail'), 'Fail');
  assert.equal(mapStatusToOutcome('error'), 'Fail');
  assert.equal(mapStatusToOutcome('skipped'), 'Skipped');
  assert.equal(mapStatusToOutcome('unsupported'), 'Unknown');
  assert.equal(mapStatusToOutcome('needs_admin'), 'Unknown');

  // evaluateCondition (all, any, matchText, notMatchText)
  const stepMap = new Map([
    ['adapters', { id: 'adapters', name: 'Adapters', outcome: 'Fail', summary: 'APIPA 169.254.1.2 assigned', evidence: ['No DHCP lease'] }],
    ['dns', { id: 'dns', name: 'DNS', outcome: 'Warning', summary: 'Slow lookup', evidence: ['900 ms'] }],
    ['wifi', { id: 'wifi', name: 'Wi-Fi', outcome: 'Pass', summary: 'Signal 80%', evidence: [] }],
  ]);

  assert.equal(
    evaluateCondition({ stepId: 'adapters', outcomes: ['Fail'], matchText: '169\\.254\\.' }, stepMap).matched,
    true
  );
  assert.equal(
    evaluateCondition({ stepId: 'adapters', outcomes: ['Fail'], notMatchText: '169\\.254\\.' }, stepMap).matched,
    false
  );
  assert.equal(
    evaluateCondition({
      all: [
        { stepId: 'adapters', outcomes: ['Fail'] },
        { stepId: 'dns', outcomes: ['Warning'] },
      ],
    }, stepMap).matched,
    true
  );
  assert.equal(
    evaluateCondition({
      all: [
        { stepId: 'adapters', outcomes: ['Fail'] },
        { stepId: 'wifi', outcomes: ['Fail'] },
      ],
    }, stepMap).matched,
    false
  );
  assert.equal(
    evaluateCondition({
      any: [
        { stepId: 'wifi', outcomes: ['Fail'] },
        { stepId: 'dns', outcomes: ['Warning'] },
      ],
    }, stepMap).matched,
    true
  );

  // evaluateWorkflowRules deduplicates proposed actions and enriches metadata
  const mockWf = {
    rules: [
      {
        id: 'r1',
        when: { stepId: 'adapters', outcomes: ['Fail'] },
        likelyCause: 'Cause 1',
        confidence: 'High',
        severity: 'fail',
        recommendedNextStep: 'Fix 1',
        proposedActions: [
          { actionId: 'dns_flush', params: {}, rationale: 'Flush DNS', verifyStepIds: ['dns'] },
        ],
      },
      {
        id: 'r2',
        when: { stepId: 'dns', outcomes: ['Warning'] },
        likelyCause: 'Cause 2',
        confidence: 'Medium',
        severity: 'warn',
        recommendedNextStep: 'Fix 2',
        proposedActions: [
          { actionId: 'dns_flush', params: {}, rationale: 'Flush again', verifyStepIds: ['adapters'] },
        ],
      },
    ],
  };
  const actionsById = new Map([
    ['dns_flush', { id: 'dns_flush', name: 'Flush DNS', description: 'Clear cache', risk: 'safe', needsAdmin: false, supportsPreview: false, supportsUndo: false }],
  ]);
  const evaluated = evaluateWorkflowRules(mockWf, stepMap, actionsById);
  assert.equal(evaluated.causes.length, 2);
  assert.equal(evaluated.proposedActions.length, 1);
  assert.equal(evaluated.proposedActions[0].name, 'Flush DNS');
  assert.equal(evaluated.proposedActions[0].risk, 'safe');
  assert.deepEqual(evaluated.proposedActions[0].verifyStepIds.sort(), ['adapters', 'dns']);

  // computeResolutionStatus
  assert.equal(
    computeResolutionStatus(
      [{ id: 'a', outcome: 'Pass' }],
      [{ id: 'a', outcome: 'Pass' }]
    ),
    'No Issue Detected'
  );
  assert.equal(
    computeResolutionStatus(
      [{ id: 'a', outcome: 'Fail' }, { id: 'b', outcome: 'Warning' }],
      [{ id: 'a', outcome: 'Pass' }, { id: 'b', outcome: 'Pass' }]
    ),
    'Resolved'
  );
  assert.equal(
    computeResolutionStatus(
      [{ id: 'a', outcome: 'Fail' }, { id: 'b', outcome: 'Fail' }],
      [{ id: 'a', outcome: 'Fail' }, { id: 'b', outcome: 'Pass' }]
    ),
    'Partially Resolved'
  );
  assert.equal(
    computeResolutionStatus(
      [{ id: 'a', outcome: 'Fail' }],
      [{ id: 'a', outcome: 'Fail' }]
    ),
    'Unresolved'
  );
  // Fail -> Unknown MUST stay Unresolved
  assert.equal(
    computeResolutionStatus(
      [{ id: 'a', outcome: 'Fail' }],
      [{ id: 'a', outcome: 'Unknown' }]
    ),
    'Unresolved'
  );
});

test('read-only safety guard refuses non-safe action in Apply mode inside _executeStep', async () => {
  const dir = makeTempDir('ittoolkit-m2-guard-');
  try {
    const engine = makeIsolatedEngine(dir);
    let runnerCalled = false;
    const tb = new TroubleshootEngine(engine, {
      stepRunner: async () => {
        runnerCalled = true;
        return { status: 'ok', summary: 'should not happen' };
      },
    });

    await assert.rejects(
      tb._executeStep({ id: 'bad_step', name: 'Bad', actionId: 'net_reset', mode: 'Apply', params: {} }, 'run1'),
      /Refusing to execute non-safe action "net_reset"/
    );
    assert.equal(runnerCalled, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('end-to-end no_internet and slow_computer workflows run read-only and persist history', { timeout: 120000 }, async () => {
  const dir = makeTempDir('ittoolkit-m2-e2e-');
  try {
    const engine = makeIsolatedEngine(dir);
    const validOutcomes = new Set(VALID_STEP_OUTCOMES);

    const noNetSession = await engine.troubleshoot.runWorkflow('no_internet');
    assert.equal(noNetSession.workflowId, 'no_internet');
    assert.ok(noNetSession.machine && noNetSession.machine.pcName);
    assert.deepEqual(noNetSession.actionsTaken, []);
    assert.ok(noNetSession.steps.length >= 4);
    for (const step of noNetSession.steps) {
      assert.ok(typeof step.why === 'string' && step.why.length > 0, `no_internet.${step.id} missing why`);
      assert.ok(validOutcomes.has(step.outcome), `Invalid outcome: ${step.outcome}`);
    }
    for (const pa of noNetSession.proposedActions) {
      assert.ok(typeof pa.rationale === 'string' && pa.rationale.length > 0);
      assert.ok(['safe', 'caution', 'destructive'].includes(pa.risk));
      assert.ok(Array.isArray(pa.evidence));
    }

    const slowSession = await engine.troubleshoot.runWorkflow('slow_computer');
    assert.equal(slowSession.workflowId, 'slow_computer');
    assert.ok(slowSession.machine && slowSession.machine.pcName);
    assert.deepEqual(slowSession.actionsTaken, []);
    assert.ok(slowSession.steps.length === 5);
    for (const step of slowSession.steps) {
      assert.ok(typeof step.why === 'string' && step.why.length > 0, `slow_computer.${step.id} missing why`);
      assert.ok(validOutcomes.has(step.outcome), `Invalid outcome: ${step.outcome}`);
    }
    for (const pa of slowSession.proposedActions) {
      assert.ok(typeof pa.rationale === 'string' && pa.rationale.length > 0);
      assert.ok(['safe', 'caution', 'destructive'].includes(pa.risk));
      assert.ok(Array.isArray(pa.evidence));
    }

    const historyFile = path.join(dir, 'config', 'state', 'maintenance_history.json');
    assert.ok(fs.existsSync(historyFile), 'maintenance_history.json should be created');
    const saved = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
    assert.equal(saved.sessions.length, 2);
    assert.ok(saved.sessions.some((s) => s.sessionId === noNetSession.sessionId && s.machine && s.machine.pcName));
    assert.ok(saved.sessions.some((s) => s.sessionId === slowSession.sessionId && s.machine && s.machine.pcName));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyRemediation transitions Unresolved -> Partially Resolved -> Resolved and persists history', async () => {
  const dir = makeTempDir('ittoolkit-m2-verify-');
  try {
    const engine = makeIsolatedEngine(dir);
    let phase = 'init';
    const tb = new TroubleshootEngine(engine, {
      stepRunner: async (step) => {
        if (step.id === 'adapters') return { status: 'ok', summary: 'Adapter up', messages: [] };
        if (step.id === 'reach') return { status: 'ok', summary: 'Reach ok', messages: [] };
        if (step.id === 'wifi') return { status: 'ok', summary: 'Wi-Fi ok', messages: [] };
        if (step.id === 'gateway') {
          return phase === 'resolved'
            ? { status: 'ok', summary: 'Gateway replied', messages: [] }
            : { status: 'fail', summary: 'Gateway timeout', messages: [] };
        }
        if (step.id === 'dns') {
          return phase === 'init'
            ? { status: 'fail', summary: 'DNS failed', messages: [] }
            : { status: 'ok', summary: 'DNS resolved', messages: [] };
        }
        return { status: 'ok', summary: 'ok', messages: [] };
      },
    });

    // Initial run: gateway and dns fail -> Unresolved
    const s0 = await tb.runWorkflow('no_internet');
    assert.equal(s0.resolutionStatus, 'Unresolved');
    assert.equal(s0.steps.find((s) => s.id === 'gateway').outcome, 'Fail');
    assert.equal(s0.steps.find((s) => s.id === 'dns').outcome, 'Fail');

    // First verification: dns -> Pass, gateway still Fail -> Partially Resolved
    phase = 'partial';
    const s1 = await tb.verifyRemediation(s0.sessionId, 'dns_flush', { status: 'ok', summary: 'Flushed DNS', changed: ['dns'] });
    assert.equal(s1.resolutionStatus, 'Partially Resolved');
    assert.equal(s1.actionsTaken.length, 1);
    assert.equal(s1.actionsTaken[0].actionId, 'dns_flush');
    assert.equal(s1.verifications.length, 1);
    assert.equal(s1.verifications[0].resolutionStatus, 'Partially Resolved');

    // Second verification: both Pass -> Resolved
    phase = 'resolved';
    const s2 = await tb.verifyRemediation(s0.sessionId, 'net_reset', { status: 'ok', summary: 'Reset stack', changed: ['ip', 'winsock'] });
    assert.equal(s2.resolutionStatus, 'Resolved');
    assert.equal(s2.actionsTaken.length, 2);
    assert.equal(s2.verifications.length, 2);
    assert.equal(s2.verifications[1].resolutionStatus, 'Resolved');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('listHistory orders newest-first and exportSession writes valid JSON and XSS-safe HTML', async () => {
  const dir = makeTempDir('ittoolkit-m2-export-');
  try {
    const engine = makeIsolatedEngine(dir);
    let label = 'First <script>alert(1)</script>';
    const tb = new TroubleshootEngine(engine, {
      stepRunner: async () => ({ status: 'ok', summary: label, messages: [] }),
    });

    const first = await tb.runWorkflow('no_internet');
    await new Promise((r) => setTimeout(r, 20));
    label = 'Second run';
    const second = await tb.runWorkflow('slow_computer');

    const hist = tb.listHistory(10);
    assert.equal(hist.length, 2);
    assert.equal(hist[0].sessionId, second.sessionId);
    assert.equal(hist[1].sessionId, first.sessionId);

    const exported = tb.exportSession(first.sessionId);
    assert.equal(exported.ok, true);
    assert.ok(fs.existsSync(exported.jsonPath));
    assert.ok(fs.existsSync(exported.htmlPath));

    const jsonData = JSON.parse(fs.readFileSync(exported.jsonPath, 'utf8'));
    assert.equal(jsonData.sessionId, first.sessionId);

    const htmlData = fs.readFileSync(exported.htmlPath, 'utf8');
    assert.ok(!htmlData.includes('<script>alert(1)</script>'), 'XSS payload must be escaped in troubleshoot HTML');
    assert.ok(htmlData.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('src/renderer/screens/troubleshoot.js passes node -c', () => {
  const screenPath = path.join(REPO_ROOT, 'src', 'renderer', 'screens', 'troubleshoot.js');
  const check = spawnSync(process.execPath, ['-c', screenPath], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  assert.equal(check.status, 0, check.stderr || check.stdout);
});
