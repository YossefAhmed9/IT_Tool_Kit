'use strict';

const fs = require('fs');
const path = require('path');
const { redactSensitiveObject, redactSensitiveText } = require('../services/redaction');

const STEP_OUTCOMES = Object.freeze({
  PASS: 'Pass',
  FAIL: 'Fail',
  WARNING: 'Warning',
  SKIPPED: 'Skipped',
  UNKNOWN: 'Unknown',
});

function validateWorkflowsManifest(raw, knownActionIds = null) {
  const errors = [];
  const workflows = [];
  if (!raw || raw.schemaVersion !== 1 || !Array.isArray(raw.workflows)) {
    return { schemaVersion: 1, workflows: [], errors: ['Invalid schemaVersion or missing "workflows" array'] };
  }
  const seenWf = new Set();
  for (let i = 0; i < raw.workflows.length; i++) {
    const wf = raw.workflows[i];
    if (!wf || typeof wf.id !== 'string' || !wf.id.trim()) {
      errors.push(`workflows[${i}] missing id`);
      continue;
    }
    if (seenWf.has(wf.id)) {
      errors.push(`Duplicate workflow id: ${wf.id}`);
      continue;
    }
    if (!wf.name || !wf.symptom) {
      errors.push(`Workflow ${wf.id} missing name or symptom`);
      continue;
    }
    if (!Array.isArray(wf.steps) || wf.steps.length === 0) {
      errors.push(`Workflow ${wf.id} must have at least one step`);
      continue;
    }

    const seenSteps = new Set();
    let stepBad = false;
    for (const s of wf.steps) {
      if (!s || !s.id || !s.name || !s.actionId) {
        errors.push(`Workflow ${wf.id} has malformed step`);
        stepBad = true;
        break;
      }
      if (seenSteps.has(s.id)) {
        errors.push(`Workflow ${wf.id} has duplicate step id ${s.id}`);
        stepBad = true;
        break;
      }
      if (knownActionIds && !knownActionIds.has(s.actionId)) {
        errors.push(`Workflow ${wf.id} step ${s.id} references unknown action "${s.actionId}"`);
        stepBad = true;
        break;
      }
      seenSteps.add(s.id);
    }
    if (stepBad) continue;

    const proposed = Array.isArray(wf.proposedActions) ? wf.proposedActions : [];
    for (const pa of proposed) {
      if (knownActionIds && pa && pa.actionId && !knownActionIds.has(pa.actionId)) {
        errors.push(`Workflow ${wf.id} proposedAction references unknown action "${pa.actionId}"`);
      }
    }

    seenWf.add(wf.id);
    workflows.push({
      id: wf.id,
      name: String(wf.name),
      symptom: String(wf.symptom),
      category: String(wf.category || 'General'),
      prerequisites: Array.isArray(wf.prerequisites) ? wf.prerequisites.map(String) : [],
      steps: wf.steps.map((s) => ({
        id: s.id,
        name: String(s.name),
        why: String(s.why || ''),
        actionId: s.actionId,
        params: (s.params && typeof s.params === 'object') ? s.params : {},
        stopOnFail: Boolean(s.stopOnFail),
      })),
      proposedActions: proposed.map((pa) => ({
        actionId: pa.actionId,
        title: String(pa.title || pa.actionId),
        whenStepFails: Array.isArray(pa.whenStepFails) ? pa.whenStepFails.map(String) : [],
        risk: String(pa.risk || 'caution'),
        needsAdmin: Boolean(pa.needsAdmin),
        supportsPreview: Boolean(pa.supportsPreview),
        supportsUndo: Boolean(pa.supportsUndo),
        rationale: String(pa.rationale || ''),
        verifyStepId: pa.verifyStepId || null,
      })),
    });
  }
  return { schemaVersion: 1, workflows, errors };
}

function mapActionStatusToOutcome(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'ok') return STEP_OUTCOMES.PASS;
  if (s === 'warn') return STEP_OUTCOMES.WARNING;
  if (s === 'fail' || s === 'error') return STEP_OUTCOMES.FAIL;
  return STEP_OUTCOMES.UNKNOWN;
}

class TroubleshootEngine {
  constructor(engine) {
    this.engine = engine;
    this.sessions = new Map();
    this._loadSessions();
  }

  get workflowsPath() {
    return path.join(this.engine.toolkitRoot, 'catalog', 'workflows.json');
  }

  get sessionsPath() {
    return path.join(this.engine.writableRoot, 'config', 'state', 'troubleshoot_sessions.json');
  }

  _loadSessions() {
    try {
      if (!fs.existsSync(this.sessionsPath)) return;
      const raw = JSON.parse(fs.readFileSync(this.sessionsPath, 'utf8'));
      const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.sessions) ? raw.sessions : []);
      for (const s of list.slice(-50)) {
        if (s && s.sessionId) this.sessions.set(s.sessionId, s);
      }
    } catch (_) {}
  }

  _saveSessions() {
    try {
      fs.mkdirSync(path.dirname(this.sessionsPath), { recursive: true });
      const list = Array.from(this.sessions.values()).slice(-50);
      fs.writeFileSync(this.sessionsPath, `${JSON.stringify({ schemaVersion: 1, sessions: list }, null, 2)}\n`, 'utf8');
    } catch (_) {}
  }

  loadWorkflows() {
    try {
      if (!fs.existsSync(this.workflowsPath)) {
        return { schemaVersion: 1, workflows: [], errors: [`File not found: ${this.workflowsPath}`] };
      }
      const raw = JSON.parse(fs.readFileSync(this.workflowsPath, 'utf8'));
      const actionManifest = this.engine.loadActions ? this.engine.loadActions() : { actions: [] };
      const knownIds = actionManifest && Array.isArray(actionManifest.actions) && actionManifest.actions.length > 0
        ? new Set(actionManifest.actions.map((a) => a.id))
        : null;
      return validateWorkflowsManifest(raw, knownIds);
    } catch (e) {
      return { schemaVersion: 1, workflows: [], errors: [e.message] };
    }
  }

  listWorkflows() {
    return this.loadWorkflows();
  }

  listSessions() {
    return Array.from(this.sessions.values()).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  }

  _deriveAssessment(workflow, stepResults) {
    const failed = stepResults.filter((s) => s.outcome === STEP_OUTCOMES.FAIL);
    const warned = stepResults.filter((s) => s.outcome === STEP_OUTCOMES.WARNING);
    const unknown = stepResults.filter((s) => s.outcome === STEP_OUTCOMES.UNKNOWN);
    const failedIds = new Set([...failed, ...warned].map((s) => s.id));

    const evidence = [...failed, ...warned].map((s) => ({
      stepId: s.id,
      name: s.name,
      outcome: s.outcome,
      summary: s.summary,
    }));

    const proposedActions = workflow.proposedActions.filter(
      (pa) => pa.whenStepFails.length === 0 || pa.whenStepFails.some((id) => failedIds.has(id))
    );

    let likelyCause = 'No deterministic faults detected in executed checks.';
    let confidence = 'Low';
    let resolutionStatus = 'resolved';

    if (failed.length > 0) {
      likelyCause = `${failed[0].name}: ${failed[0].summary}`;
      confidence = failed.length >= 2 || proposedActions.length > 0 ? 'High' : 'Medium';
      resolutionStatus = 'unresolved';
    } else if (warned.length > 0) {
      likelyCause = `${warned[0].name}: ${warned[0].summary}`;
      confidence = 'Medium';
      resolutionStatus = 'partially_resolved';
    } else if (unknown.length > 0) {
      likelyCause = `${unknown.length} check(s) could not be completed (Unknown).`;
      confidence = 'Low';
      resolutionStatus = 'unresolved';
    }

    return { likelyCause, confidence, evidence, proposedActions, resolutionStatus };
  }

  async runDiagnosis(workflowId, overrideParams = {}) {
    const manifest = this.loadWorkflows();
    const workflow = manifest.workflows.find((w) => w.id === workflowId);
    if (!workflow) {
      throw new Error(`Unknown workflow: ${String(workflowId)}`);
    }

    const sessionId = `ts_${workflow.id}_${Date.now()}`;
    const stepResults = [];
    let halted = false;
    let haltReason = '';

    for (const step of workflow.steps) {
      if (halted) {
        stepResults.push({
          id: step.id,
          name: step.name,
          why: step.why,
          actionId: step.actionId,
          outcome: STEP_OUTCOMES.SKIPPED,
          summary: `Skipped because earlier step failed (${haltReason})`,
          durationMs: 0,
          findings: [],
        });
        continue;
      }

      const params = { ...step.params, ...(overrideParams && overrideParams[step.id] ? overrideParams[step.id] : {}) };
      const res = await this.engine.runAction(step.actionId, 'Apply', params);
      const outcome = mapActionStatusToOutcome(res && res.status);
      stepResults.push({
        id: step.id,
        name: step.name,
        why: step.why,
        actionId: step.actionId,
        outcome,
        rawStatus: res ? res.status : 'unknown',
        summary: redactSensitiveText(res ? res.summary : 'No response'),
        durationMs: Number(res && res.durationMs ? res.durationMs : 0),
        findings: Array.isArray(res && res.findings) ? res.findings : [],
      });

      if (step.stopOnFail && outcome === STEP_OUTCOMES.FAIL) {
        halted = true;
        haltReason = step.name;
      }
    }

    const assessment = this._deriveAssessment(workflow, stepResults);
    const session = {
      sessionId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      symptom: workflow.symptom,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      steps: stepResults,
      actionsApplied: [],
      ...assessment,
    };

    this.sessions.set(sessionId, session);
    this._saveSessions();
    this.engine.log?.('INFO', 'Troubleshoot', `Diagnosis ${workflow.id} complete: ${session.resolutionStatus}`);
    return session;
  }

  async previewAction(sessionId, actionId, params = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown troubleshoot session: ${String(sessionId)}`);
    return this.engine.runAction(actionId, 'Preview', params);
  }

  async applyAction(sessionId, actionId, params = {}, { approved = false } = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown troubleshoot session: ${String(sessionId)}`);
    if (approved !== true) {
      return {
        id: actionId,
        status: 'error',
        summary: 'Explicit user approval is required before applying a remediation action.',
        data: { approvalRequired: true },
        messages: ['Set approved=true only after reviewing risk and preview details.'],
      };
    }

    const res = await this.engine.runAction(actionId, 'Apply', params);
    session.actionsApplied.push({
      actionId,
      mode: 'Apply',
      status: res.status,
      summary: redactSensitiveText(res.summary || ''),
      timestamp: new Date().toISOString(),
    });
    session.updatedAt = new Date().toISOString();

    const verifiedSession = await this.verifySession(sessionId);
    return { actionResult: res, session: verifiedSession };
  }

  async undoAction(sessionId, actionId) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown troubleshoot session: ${String(sessionId)}`);
    const res = await this.engine.runAction(actionId, 'Undo', {});
    session.actionsApplied.push({
      actionId,
      mode: 'Undo',
      status: res.status,
      summary: redactSensitiveText(res.summary || ''),
      timestamp: new Date().toISOString(),
    });
    session.updatedAt = new Date().toISOString();
    const verifiedSession = await this.verifySession(sessionId);
    return { actionResult: res, session: verifiedSession };
  }

  async verifySession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown troubleshoot session: ${String(sessionId)}`);
    const manifest = this.loadWorkflows();
    const workflow = manifest.workflows.find((w) => w.id === session.workflowId);
    if (!workflow) return session;

    const prevFailed = session.steps.filter(
      (s) => s.outcome === STEP_OUTCOMES.FAIL || s.outcome === STEP_OUTCOMES.WARNING || s.outcome === STEP_OUTCOMES.SKIPPED
    );
    let improved = 0;

    for (const s of prevFailed) {
      const def = workflow.steps.find((st) => st.id === s.id);
      if (!def) continue;
      const res = await this.engine.runAction(def.actionId, 'Apply', def.params);
      const nextOutcome = mapActionStatusToOutcome(res && res.status);
      if (s.outcome !== STEP_OUTCOMES.PASS && nextOutcome === STEP_OUTCOMES.PASS) {
        improved++;
      }
      s.outcome = nextOutcome;
      s.rawStatus = res ? res.status : 'unknown';
      s.summary = redactSensitiveText(res ? res.summary : 'No response');
      s.verifiedAt = new Date().toISOString();
    }

    const assessment = this._deriveAssessment(workflow, session.steps);
    session.likelyCause = assessment.likelyCause;
    session.confidence = assessment.confidence;
    session.evidence = assessment.evidence;
    session.proposedActions = assessment.proposedActions;
    if (assessment.resolutionStatus === 'resolved') {
      session.resolutionStatus = 'resolved';
    } else if (improved > 0) {
      session.resolutionStatus = 'partially_resolved';
    } else {
      session.resolutionStatus = assessment.resolutionStatus;
    }
    session.updatedAt = new Date().toISOString();
    this._saveSessions();
    return session;
  }

  exportSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown troubleshoot session: ${String(sessionId)}`);
    const reportsDir = path.join(this.engine.writableRoot, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const safeId = String(session.sessionId).replace(/[^A-Za-z0-9_-]/g, '_');
    const outPath = path.join(reportsDir, `troubleshoot_${safeId}.json`);
    const payload = redactSensitiveObject({ schemaVersion: 1, exportedAt: new Date().toISOString(), session });
    fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

    // Best-effort link to local machine maintenance history
    try {
      if (this.engine.assets && typeof this.engine.assets.addMaintenanceRecordForLocal === 'function') {
        this.engine.assets.addMaintenanceRecordForLocal({
          symptom: session.symptom,
          workflowId: session.workflowId,
          findings: session.evidence.map((e) => `${e.name}: ${e.summary}`),
          repairsPerformed: session.actionsApplied.map((a) => `${a.actionId} (${a.mode}: ${a.status})`),
          beforeAfter: `Resolution: ${session.resolutionStatus}`,
          attachedReports: [path.basename(outPath)],
          operationRefs: [session.sessionId],
        });
      }
    } catch (_) {}

    return outPath;
  }
}

module.exports = {
  STEP_OUTCOMES,
  TroubleshootEngine,
  validateWorkflowsManifest,
  mapActionStatusToOutcome,
};
