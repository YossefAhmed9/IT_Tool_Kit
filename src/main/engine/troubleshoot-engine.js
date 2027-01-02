const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const VALID_STEP_OUTCOMES = ['Pass', 'Fail', 'Warning', 'Skipped', 'Unknown'];
const VALID_STEP_MODES = new Set(['Apply', 'Preview']);
const STATUS_RANK = {
  fail: 4,
  error: 4,
  warn: 3,
  ok: 2,
  needs_admin: 1,
  unsupported: 1,
  skipped: 0,
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getFromMapOrObj(collection, key) {
  if (!collection) return undefined;
  if (typeof collection.get === 'function') return collection.get(key);
  if (Object.prototype.hasOwnProperty.call(collection, key)) return collection[key];
  return undefined;
}

function hasInMapOrObj(collection, key) {
  if (!collection) return false;
  if (typeof collection.has === 'function') return collection.has(key);
  return Object.prototype.hasOwnProperty.call(collection, key);
}

function uniqueStrings(items) {
  const out = [];
  const seen = new Set();
  for (const raw of items || []) {
    const s = String(raw ?? '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function formatBytes(bytes) {
  const num = Number(bytes || 0);
  if (!Number.isFinite(num) || num <= 0) return '0 B';
  if (num >= 1024 ** 3) return `${(num / (1024 ** 3)).toFixed(1)} GB`;
  if (num >= 1024 ** 2) return `${(num / (1024 ** 2)).toFixed(1)} MB`;
  if (num >= 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${Math.round(num)} B`;
}

function matchesPattern(text, pattern) {
  const hay = String(text || '');
  const needle = String(pattern || '');
  if (!needle) return true;
  try {
    return new RegExp(needle, 'i').test(hay);
  } catch (_) {
    return hay.toLowerCase().includes(needle.toLowerCase());
  }
}

function mapStatusToOutcome(status) {
  const norm = String(status || '').trim().toLowerCase();
  if (norm === 'ok') return 'Pass';
  if (norm === 'warn') return 'Warning';
  if (norm === 'fail' || norm === 'error') return 'Fail';
  if (norm === 'skipped') return 'Skipped';
  return 'Unknown';
}

function validateConditionNode(cond, stepIds, pathLabel, errors) {
  if (!cond || typeof cond !== 'object' || Array.isArray(cond)) {
    errors.push(`${pathLabel} must be an object`);
    return false;
  }
  const hasAll = Array.isArray(cond.all);
  const hasAny = Array.isArray(cond.any);
  if (hasAll) {
    if (cond.all.length === 0) {
      errors.push(`${pathLabel}.all must not be empty`);
      return false;
    }
    let ok = true;
    for (let i = 0; i < cond.all.length; i++) {
      if (!validateConditionNode(cond.all[i], stepIds, `${pathLabel}.all[${i}]`, errors)) ok = false;
    }
    return ok;
  }
  if (hasAny) {
    if (cond.any.length === 0) {
      errors.push(`${pathLabel}.any must not be empty`);
      return false;
    }
    let ok = true;
    for (let i = 0; i < cond.any.length; i++) {
      if (!validateConditionNode(cond.any[i], stepIds, `${pathLabel}.any[${i}]`, errors)) ok = false;
    }
    return ok;
  }
  if (typeof cond.stepId !== 'string' || !cond.stepId.trim()) {
    errors.push(`${pathLabel} missing stepId`);
    return false;
  }
  if (!stepIds.has(cond.stepId)) {
    errors.push(`${pathLabel} references unknown stepId "${cond.stepId}"`);
    return false;
  }
  if (cond.outcomes !== undefined) {
    if (!Array.isArray(cond.outcomes) || cond.outcomes.length === 0) {
      errors.push(`${pathLabel}.outcomes must be a non-empty array`);
      return false;
    }
    for (const o of cond.outcomes) {
      if (!VALID_STEP_OUTCOMES.includes(o)) {
        errors.push(`${pathLabel}.outcomes contains invalid outcome "${o}"`);
        return false;
      }
    }
  }
  return true;
}

function validateWorkflowsManifest(raw, actionsById) {
  const errors = [];
  const workflows = [];
  if (!raw || raw.schemaVersion !== 1 || !Array.isArray(raw.workflows)) {
    return {
      schemaVersion: 1,
      workflows: [],
      errors: ['Invalid schemaVersion or missing "workflows" array'],
    };
  }

  const seenWfIds = new Set();
  for (let i = 0; i < raw.workflows.length; i++) {
    const wf = raw.workflows[i];
    const wfLabel = `workflows[${i}]`;
    if (!wf || typeof wf.id !== 'string' || !wf.id.trim()) {
      errors.push(`${wfLabel} missing id`);
      continue;
    }
    if (seenWfIds.has(wf.id)) {
      errors.push(`Duplicate workflow id: ${wf.id}`);
      continue;
    }
    let wfOk = true;
    for (const reqField of ['name', 'category', 'symptom']) {
      if (typeof wf[reqField] !== 'string' || !wf[reqField].trim()) {
        errors.push(`Workflow "${wf.id}" missing required field "${reqField}"`);
        wfOk = false;
      }
    }
    if (!Array.isArray(wf.steps) || wf.steps.length === 0) {
      errors.push(`Workflow "${wf.id}" missing non-empty "steps" array`);
      continue;
    }
    if (!Array.isArray(wf.rules)) {
      errors.push(`Workflow "${wf.id}" missing "rules" array`);
      continue;
    }

    const stepIds = new Set();
    const validSteps = [];
    for (let s = 0; s < wf.steps.length; s++) {
      const st = wf.steps[s];
      const stLabel = `${wf.id}.steps[${s}]`;
      if (!st || typeof st.id !== 'string' || !st.id.trim()) {
        errors.push(`${stLabel} missing id`);
        wfOk = false;
        continue;
      }
      if (stepIds.has(st.id)) {
        errors.push(`${wf.id} has duplicate step id "${st.id}"`);
        wfOk = false;
        continue;
      }
      if (typeof st.name !== 'string' || !st.name.trim()) {
        errors.push(`${stLabel} (${st.id}) missing name`);
        wfOk = false;
        continue;
      }
      if (typeof st.actionId !== 'string' || !st.actionId.trim()) {
        errors.push(`${stLabel} (${st.id}) missing actionId`);
        wfOk = false;
        continue;
      }
      if (!hasInMapOrObj(actionsById, st.actionId)) {
        errors.push(`${stLabel} (${st.id}) references unknown actionId "${st.actionId}"`);
        wfOk = false;
        continue;
      }
      const mode = st.mode || 'Apply';
      if (!VALID_STEP_MODES.has(mode)) {
        errors.push(`${stLabel} (${st.id}) has invalid mode "${mode}"`);
        wfOk = false;
        continue;
      }
      if (st.skipIf !== null && st.skipIf !== undefined) {
        if (!validateConditionNode(st.skipIf, stepIds, `${stLabel}.skipIf`, errors)) {
          wfOk = false;
        }
      }
      if (st.runIf !== null && st.runIf !== undefined) {
        if (!validateConditionNode(st.runIf, stepIds, `${stLabel}.runIf`, errors)) {
          wfOk = false;
        }
      }
      stepIds.add(st.id);
      validSteps.push({
        ...st,
        mode,
        params: (st.params && typeof st.params === 'object' && !Array.isArray(st.params)) ? { ...st.params } : {},
        why: typeof st.why === 'string' ? st.why : '',
        skipIf: st.skipIf || null,
        runIf: st.runIf || null,
      });
    }

    const seenRuleIds = new Set();
    const validRules = [];
    for (let r = 0; r < wf.rules.length; r++) {
      const rule = wf.rules[r];
      const rLabel = `${wf.id}.rules[${r}]`;
      if (!rule || typeof rule.id !== 'string' || !rule.id.trim()) {
        errors.push(`${rLabel} missing id`);
        wfOk = false;
        continue;
      }
      if (seenRuleIds.has(rule.id)) {
        errors.push(`${wf.id} has duplicate rule id "${rule.id}"`);
        wfOk = false;
        continue;
      }
      if (!validateConditionNode(rule.when, stepIds, `${rLabel}.when`, errors)) {
        wfOk = false;
        continue;
      }
      for (const reqField of ['likelyCause', 'confidence', 'severity', 'recommendedNextStep']) {
        if (typeof rule[reqField] !== 'string' || !rule[reqField].trim()) {
          errors.push(`${rLabel} (${rule.id}) missing required field "${reqField}"`);
          wfOk = false;
        }
      }
      const proposed = rule.proposedActions === undefined ? [] : rule.proposedActions;
      if (!Array.isArray(proposed)) {
        errors.push(`${rLabel} (${rule.id}).proposedActions must be an array`);
        wfOk = false;
        continue;
      }
      const validProposed = [];
      for (let p = 0; p < proposed.length; p++) {
        const pa = proposed[p];
        const pLabel = `${rLabel}.proposedActions[${p}]`;
        if (!pa || typeof pa.actionId !== 'string' || !pa.actionId.trim()) {
          errors.push(`${pLabel} missing actionId`);
          wfOk = false;
          continue;
        }
        if (!hasInMapOrObj(actionsById, pa.actionId)) {
          errors.push(`${pLabel} references unknown actionId "${pa.actionId}"`);
          wfOk = false;
          continue;
        }
        if (pa.verifyStepIds !== undefined) {
          if (!Array.isArray(pa.verifyStepIds)) {
            errors.push(`${pLabel}.verifyStepIds must be an array`);
            wfOk = false;
            continue;
          }
          for (const vid of pa.verifyStepIds) {
            if (!stepIds.has(vid)) {
              errors.push(`${pLabel}.verifyStepIds references unknown stepId "${vid}"`);
              wfOk = false;
            }
          }
        }
        validProposed.push({
          actionId: pa.actionId,
          params: (pa.params && typeof pa.params === 'object' && !Array.isArray(pa.params)) ? { ...pa.params } : {},
          rationale: typeof pa.rationale === 'string' ? pa.rationale : '',
          verifyStepIds: Array.isArray(pa.verifyStepIds) ? [...pa.verifyStepIds] : [],
        });
      }
      seenRuleIds.add(rule.id);
      validRules.push({
        id: rule.id,
        when: rule.when,
        likelyCause: rule.likelyCause,
        confidence: rule.confidence,
        severity: rule.severity,
        recommendedNextStep: rule.recommendedNextStep,
        proposedActions: validProposed,
      });
    }

    if (wfOk) {
      seenWfIds.add(wf.id);
      workflows.push({
        id: wf.id,
        name: wf.name,
        category: wf.category,
        symptom: wf.symptom,
        description: typeof wf.description === 'string' ? wf.description : '',
        prerequisites: Array.isArray(wf.prerequisites) ? wf.prerequisites.map(String) : [],
        featured: Boolean(wf.featured),
        steps: validSteps,
        rules: validRules,
      });
    }
  }

  return { schemaVersion: 1, workflows, errors };
}

function evaluateCondition(cond, stepResultsById) {
  if (!cond || typeof cond !== 'object' || Array.isArray(cond)) {
    return { matched: false, evidence: [] };
  }

  if (Array.isArray(cond.all)) {
    if (cond.all.length === 0) return { matched: false, evidence: [] };
    const collected = [];
    for (const sub of cond.all) {
      const res = evaluateCondition(sub, stepResultsById);
      if (!res.matched) return { matched: false, evidence: [] };
      collected.push(...res.evidence);
    }
    return { matched: true, evidence: uniqueStrings(collected) };
  }

  if (Array.isArray(cond.any)) {
    if (cond.any.length === 0) return { matched: false, evidence: [] };
    const collected = [];
    let anyMatched = false;
    for (const sub of cond.any) {
      const res = evaluateCondition(sub, stepResultsById);
      if (res.matched) {
        anyMatched = true;
        collected.push(...res.evidence);
      }
    }
    return { matched: anyMatched, evidence: anyMatched ? uniqueStrings(collected) : [] };
  }

  const step = getFromMapOrObj(stepResultsById, cond.stepId);
  if (!step) return { matched: false, evidence: [] };

  if (Array.isArray(cond.outcomes) && cond.outcomes.length > 0) {
    if (!cond.outcomes.includes(step.outcome)) {
      return { matched: false, evidence: [] };
    }
  }

  const stepEvidence = Array.isArray(step.evidence) ? step.evidence.map(String) : [];
  const combinedText = [step.summary || '', ...stepEvidence].join('\n');

  if (cond.matchText && !matchesPattern(combinedText, cond.matchText)) {
    return { matched: false, evidence: [] };
  }
  if (cond.notMatchText && matchesPattern(combinedText, cond.notMatchText)) {
    return { matched: false, evidence: [] };
  }

  const evidence = [];
  const label = step.name || step.id;
  if (step.summary) {
    evidence.push(`${label} [${step.outcome}]: ${step.summary}`);
  } else {
    evidence.push(`${label} [${step.outcome}]`);
  }
  if (cond.matchText) {
    const matchedLines = stepEvidence.filter((ln) => matchesPattern(ln, cond.matchText));
    for (const ln of matchedLines.slice(0, 4)) evidence.push(ln);
  } else {
    for (const ln of stepEvidence.slice(0, 3)) evidence.push(ln);
  }

  return { matched: true, evidence: uniqueStrings(evidence) };
}

function evaluateWorkflowRules(workflow, stepResults, actionsById) {
  const stepResultsById = stepResults instanceof Map
    ? stepResults
    : new Map((Array.isArray(stepResults) ? stepResults : []).map((s) => [s.id, s]));

  const causes = [];
  const proposedMap = new Map();

  for (const rule of (workflow && Array.isArray(workflow.rules) ? workflow.rules : [])) {
    const check = evaluateCondition(rule.when, stepResultsById);
    if (!check.matched) continue;

    causes.push({
      id: rule.id,
      likelyCause: rule.likelyCause,
      confidence: rule.confidence,
      severity: rule.severity,
      evidence: check.evidence,
      recommendedNextStep: rule.recommendedNextStep,
    });

    for (const pa of (Array.isArray(rule.proposedActions) ? rule.proposedActions : [])) {
      const existing = proposedMap.get(pa.actionId);
      if (existing) {
        existing.verifyStepIds = uniqueStrings([...existing.verifyStepIds, ...(pa.verifyStepIds || [])]);
        existing.evidence = uniqueStrings([...existing.evidence, ...check.evidence]);
        continue;
      }
      const action = getFromMapOrObj(actionsById, pa.actionId);
      proposedMap.set(pa.actionId, {
        actionId: pa.actionId,
        name: action ? action.name : pa.actionId,
        description: action ? (action.description || '') : '',
        risk: action ? (action.risk || 'caution') : 'caution',
        needsAdmin: action ? Boolean(action.needsAdmin) : false,
        supportsPreview: action ? Boolean(action.supportsPreview) : false,
        supportsUndo: action ? Boolean(action.supportsUndo) : false,
        commandPreview: action ? (action.commandPreview || null) : null,
        params: (pa.params && typeof pa.params === 'object' && !Array.isArray(pa.params)) ? { ...pa.params } : {},
        rationale: pa.rationale || '',
        evidence: [...check.evidence],
        verifyStepIds: uniqueStrings(pa.verifyStepIds || []),
      });
    }
  }

  return {
    causes,
    proposedActions: Array.from(proposedMap.values()),
  };
}

function computeResolutionStatus(beforeSteps, afterSteps) {
  const before = Array.isArray(beforeSteps) ? beforeSteps : [];
  const after = Array.isArray(afterSteps) ? afterSteps : [];
  const beforeById = new Map(before.map((s) => [s.id, s]));
  const afterById = new Map(after.map((s) => [s.id, s]));

  const issueSteps = before.filter((s) => s.outcome === 'Fail' || s.outcome === 'Warning');
  if (issueSteps.length === 0) return 'No Issue Detected';

  const beforeFails = before.filter((s) => s.outcome === 'Fail').length;
  const effectiveAfterFails = after.filter((a) => {
    if (a.outcome === 'Fail') return true;
    const b = beforeById.get(a.id);
    return Boolean(b && b.outcome === 'Fail' && (a.outcome === 'Unknown' || a.outcome === 'Skipped'));
  }).length;
  const hasNewFailure = after.some((a) => {
    const b = beforeById.get(a.id);
    return a.outcome === 'Fail' && (!b || b.outcome !== 'Fail');
  });

  const allIssuesPassed = issueSteps.every((b) => {
    const a = afterById.get(b.id);
    return a && a.outcome === 'Pass';
  });
  if (allIssuesPassed && !hasNewFailure) return 'Resolved';

  const improved = issueSteps.some((b) => {
    const a = afterById.get(b.id);
    if (!a) return false;
    return (b.outcome === 'Fail' && (a.outcome === 'Warning' || a.outcome === 'Pass'))
      || (b.outcome === 'Warning' && a.outcome === 'Pass');
  });
  if ((improved || effectiveAfterFails < beforeFails) && effectiveAfterFails <= beforeFails) {
    return 'Partially Resolved';
  }
  return 'Unresolved';
}

function buildTroubleshootReportHtml(session) {
  const machine = session.machine || {};
  const steps = Array.isArray(session.steps) ? session.steps : [];
  const initialSteps = Array.isArray(session.initialSteps) ? session.initialSteps : [];
  const initialById = new Map(initialSteps.map((s) => [s.id, s]));
  const causes = Array.isArray(session.causes) ? session.causes : [];
  const proposed = Array.isArray(session.proposedActions) ? session.proposedActions : [];
  const taken = Array.isArray(session.actionsTaken) ? session.actionsTaken : [];
  const verifications = Array.isArray(session.verifications) ? session.verifications : [];

  const outcomeClass = (o) => `oc-${String(o || 'Unknown').toLowerCase()}`;
  const resClass = (r) => {
    const s = String(r || '').toLowerCase();
    if (s === 'resolved' || s === 'no issue detected') return 'oc-pass';
    if (s === 'partially resolved') return 'oc-warning';
    return 'oc-fail';
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Troubleshoot Report - ${escapeHtml(session.workflowName || session.workflowId)}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; border-radius: 0; }
    body { font-family: Inter, Segoe UI, sans-serif; background: #F2EBDD; color: #1B1B1B; margin: 0; padding: 14px; font-size: 11px; line-height: 1.35; }
    h1 { font-family: Consolas, monospace; font-size: 18px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 6px; margin: 0 0 10px 0; }
    h2 { font-family: Consolas, monospace; font-size: 13px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 3px; margin: 14px 0 6px 0; break-after: avoid; }
    .card { background: #FBF6EA; border: 2px solid #1B1B1B; padding: 10px 12px; margin-bottom: 10px; break-inside: avoid; }
    .meta-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    .kv-label { font-family: Consolas, monospace; font-size: 9px; color: #5C574D; text-transform: uppercase; }
    .kv-val { font-family: Consolas, monospace; font-size: 11px; font-weight: 700; word-break: break-word; }
    table { width: 100%; border-collapse: collapse; margin-top: 4px; background: #FBF6EA; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th, td { border: 1px solid #1B1B1B; padding: 4px 6px; text-align: left; vertical-align: top; word-break: break-word; }
    th { background: #E8DFCB; font-family: Consolas, monospace; font-size: 10px; text-transform: uppercase; }
    .oc-pass { color: #0B7A43; font-weight: 700; }
    .oc-warning { color: #8A6100; font-weight: 700; }
    .oc-fail { color: #B3261E; font-weight: 700; }
    .oc-skipped, .oc-unknown { color: #5C574D; font-weight: 700; }
    .badge { display: inline-block; border: 2px solid currentColor; padding: 1px 6px; font-family: Consolas, monospace; font-size: 10px; text-transform: uppercase; }
    ul { margin: 4px 0 0 16px; padding: 0; }
    .footer-note { font-family: Consolas, monospace; font-size: 9px; color: #5C574D; margin-top: 10px; }
  </style>
</head>
<body>
  <h1>GUIDED TROUBLESHOOT &mdash; ${escapeHtml(session.workflowName || session.workflowId)}</h1>
  <div class="card">
    <div class="meta-grid">
      <div><div class="kv-label">Session ID</div><div class="kv-val">${escapeHtml(session.sessionId)}</div></div>
      <div><div class="kv-label">PC Name</div><div class="kv-val">${escapeHtml(machine.pcName || '-')}</div></div>
      <div><div class="kv-label">Started</div><div class="kv-val">${escapeHtml(session.startedAt || '-')}</div></div>
      <div><div class="kv-label">Resolution</div><div class="kv-val"><span class="badge ${resClass(session.resolutionStatus)}">${escapeHtml(session.resolutionStatus || 'Unresolved')}</span></div></div>
    </div>
    <div style="margin-top:8px;"><b>Symptom:</b> ${escapeHtml(session.symptom || '-')}</div>
  </div>

  <h2>Diagnostic Steps (${steps.length})</h2>
  <table>
    <thead><tr><th>Step</th><th>Action</th><th>Initial</th><th>Current</th><th>Summary &amp; Evidence</th></tr></thead>
    <tbody>
      ${steps.length
        ? steps.map((s) => {
          const init = initialById.get(s.id);
          const initOutcome = init ? init.outcome : s.outcome;
          const ev = Array.isArray(s.evidence) && s.evidence.length > 0
            ? `<ul>${s.evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`
            : '';
          const skipLine = s.skippedReason ? `<div><em>${escapeHtml(s.skippedReason)}</em></div>` : '';
          return `<tr>
            <td><b>${escapeHtml(s.name)}</b><div class="kv-label">${escapeHtml(s.id)}</div></td>
            <td>${escapeHtml(s.actionId)}</td>
            <td class="${outcomeClass(initOutcome)}">${escapeHtml(initOutcome)}</td>
            <td class="${outcomeClass(s.outcome)}">${escapeHtml(s.outcome)}</td>
            <td>${escapeHtml(s.summary || '')}${skipLine}${ev}</td>
          </tr>`;
        }).join('')
        : '<tr><td colspan="5">No diagnostic steps recorded.</td></tr>'}
    </tbody>
  </table>

  <h2>Detected Causes (${causes.length})</h2>
  ${causes.length
    ? causes.map((c) => `<div class="card">
        <div><span class="badge ${outcomeClass(c.severity === 'ok' ? 'Pass' : (c.severity === 'warn' ? 'Warning' : 'Fail'))}">${escapeHtml(c.severity)}</span> <b>${escapeHtml(c.likelyCause)}</b> (Confidence: ${escapeHtml(c.confidence)})</div>
        <div style="margin-top:4px;"><b>Recommended Next Step:</b> ${escapeHtml(c.recommendedNextStep)}</div>
        ${Array.isArray(c.evidence) && c.evidence.length ? `<ul>${c.evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>` : ''}
      </div>`).join('')
    : '<div class="card">No matching rules triggered.</div>'}

  <h2>Proposed Actions (${proposed.length})</h2>
  <table>
    <thead><tr><th>Action</th><th>Risk</th><th>Admin</th><th>Rationale</th><th>Verify Steps</th></tr></thead>
    <tbody>
      ${proposed.length
        ? proposed.map((a) => `<tr>
            <td><b>${escapeHtml(a.name)}</b><div class="kv-label">${escapeHtml(a.actionId)}</div></td>
            <td>${escapeHtml(String(a.risk || '').toUpperCase())}</td>
            <td>${a.needsAdmin ? 'YES' : 'NO'}</td>
            <td>${escapeHtml(a.rationale || a.description || '')}</td>
            <td>${escapeHtml((a.verifyStepIds || []).join(', ') || '-')}</td>
          </tr>`).join('')
        : '<tr><td colspan="5">No repair actions proposed.</td></tr>'}
    </tbody>
  </table>

  <h2>Actions Taken (${taken.length})</h2>
  <table>
    <thead><tr><th>Timestamp</th><th>Action ID</th><th>Status</th><th>Changed</th><th>Summary</th></tr></thead>
    <tbody>
      ${taken.length
        ? taken.map((t) => `<tr>
            <td>${escapeHtml(t.timestamp || '-')}</td>
            <td>${escapeHtml(t.actionId)}</td>
            <td>${escapeHtml(t.status || '-')}</td>
            <td>${escapeHtml(t.changedCount ?? 0)}</td>
            <td>${escapeHtml(t.summary || '')}</td>
          </tr>`).join('')
        : '<tr><td colspan="5">No repair actions were executed in this session.</td></tr>'}
    </tbody>
  </table>

  <h2>Verification Runs (${verifications.length})</h2>
  <table>
    <thead><tr><th>Timestamp</th><th>After Action</th><th>Steps Re-Run</th><th>Result</th></tr></thead>
    <tbody>
      ${verifications.length
        ? verifications.map((v) => `<tr>
            <td>${escapeHtml(v.timestamp || '-')}</td>
            <td>${escapeHtml(v.actionId || '-')}</td>
            <td>${escapeHtml((v.stepIds || []).join(', ') || '-')}</td>
            <td class="${resClass(v.resolutionStatus)}">${escapeHtml(v.resolutionStatus || '-')}</td>
          </tr>`).join('')
        : '<tr><td colspan="4">No post-action verification runs recorded.</td></tr>'}
    </tbody>
  </table>

  <div class="footer-note">IT Toolkit Guided Troubleshooting Report &middot; Workflow ID: ${escapeHtml(session.workflowId)}</div>
</body>
</html>`;
}

class TroubleshootEngine {
  constructor(engine, options = {}) {
    this.engine = engine;
    this.stepRunner = typeof options.stepRunner === 'function' ? options.stepRunner : null;
    this.historyMax = Number(options.historyMax) > 0 ? Number(options.historyMax) : 200;
    this.historyPath = path.join(this.engine.writableRoot, 'config', 'state', 'maintenance_history.json');
  }

  _buildActionsById() {
    const actionsById = new Map();
    if (this.engine && typeof this.engine.loadActions === 'function') {
      const manifest = this.engine.loadActions();
      const list = manifest && Array.isArray(manifest.actions) ? manifest.actions : [];
      for (const a of list) {
        if (a && a.id) actionsById.set(a.id, a);
      }
    }
    return actionsById;
  }

  _log(level, msg) {
    if (this.engine && typeof this.engine.log === 'function') {
      this.engine.log(level, 'Troubleshoot', msg);
    }
  }

  _emitProgress(payload) {
    if (this.engine && typeof this.engine.emit === 'function') {
      this.engine.emit('progress', payload);
    }
  }

  _readHistory() {
    try {
      if (!fs.existsSync(this.historyPath)) return [];
      const raw = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
      if (Array.isArray(raw)) return raw;
      if (raw && Array.isArray(raw.sessions)) return raw.sessions;
    } catch (e) {
      this._log('WARN', `Failed reading maintenance_history.json: ${e.message}`);
    }
    return [];
  }

  _writeHistory(sessions) {
    const capped = (Array.isArray(sessions) ? sessions : []).slice(0, this.historyMax);
    fs.mkdirSync(path.dirname(this.historyPath), { recursive: true });
    fs.writeFileSync(this.historyPath, `${JSON.stringify({ schemaVersion: 1, sessions: capped }, null, 2)}\n`, 'utf8');
    return capped;
  }

  _saveSession(session) {
    const list = this._readHistory();
    const idx = list.findIndex((s) => s && s.sessionId === session.sessionId);
    if (idx >= 0) {
      list[idx] = session;
    } else {
      list.unshift(session);
    }
    list.sort((a, b) => String(b.completedAt || b.startedAt || '').localeCompare(String(a.completedAt || a.startedAt || '')));
    this._writeHistory(list);
  }

  _getMachineInfo() {
    const id = (this.engine && this.engine.lastIdentity && typeof this.engine.lastIdentity === 'object')
      ? this.engine.lastIdentity
      : {};
    let username = process.env.USERNAME || '';
    if (!username) {
      try {
        username = os.userInfo().username;
      } catch (_) {
        username = 'unknown';
      }
    }
    return {
      pcName: id.pcName || process.env.COMPUTERNAME || os.hostname() || 'UNKNOWN',
      osCaption: id.osCaption || '',
      osBuild: id.osBuild || '',
      osRelease: os.release(),
      domainOrWorkgroup: id.domainOrWorkgroup || '',
      partOfDomain: Boolean(id.partOfDomain),
      user: username,
    };
  }

  loadWorkflows() {
    const workflowsPath = path.join(this.engine.toolkitRoot, 'catalog', 'workflows.json');
    try {
      if (!fs.existsSync(workflowsPath)) {
        return { schemaVersion: 1, workflows: [], errors: [`File not found: ${workflowsPath}`] };
      }
      const raw = JSON.parse(fs.readFileSync(workflowsPath, 'utf8'));
      const actionsById = this._buildActionsById();
      const validated = validateWorkflowsManifest(raw, actionsById);
      if (validated.errors.length > 0) {
        this._log('ERROR', `workflows.json errors: ${validated.errors.join('; ')}`);
      }
      return validated;
    } catch (e) {
      this._log('ERROR', `workflows.json invalid: ${e.message}`);
      return { schemaVersion: 1, workflows: [], errors: [e.message] };
    }
  }

  _normalizeStepResponse(step, res, durationMs) {
    const safeRes = (res && typeof res === 'object') ? res : {};
    const data = (safeRes.data && typeof safeRes.data === 'object') ? safeRes.data : {};
    const baseMsgs = Array.isArray(safeRes.messages) ? safeRes.messages.map(String) : [];

    let status = String(safeRes.status || 'unknown').toLowerCase();
    let summary = String(safeRes.summary || '');
    let evidence = [...baseMsgs];

    if (step.extractTestId && Array.isArray(data.tests)) {
      const target = data.tests.find((t) => t && t.id === step.extractTestId);
      if (target) {
        status = String(target.status || 'unknown').toLowerCase();
        summary = String(target.summary || target.name || summary);
        const tMsgs = Array.isArray(target.messages) ? target.messages.map(String) : [];
        evidence = uniqueStrings([`${target.name || target.id}: ${target.summary || ''}`, ...tMsgs]);
      } else {
        status = 'unsupported';
        summary = `Sub-test "${step.extractTestId}" not returned by ${step.actionId}`;
      }
    } else if (Array.isArray(step.watchServices) && step.watchServices.length > 0 && Array.isArray(data.services)) {
      const svcEvidence = [];
      let worst = 'ok';
      for (const wanted of step.watchServices) {
        const lower = String(wanted).toLowerCase();
        const found = data.services.find((sv) => sv && String(sv.name || '').toLowerCase() === lower);
        if (!found) {
          svcEvidence.push(`Service ${wanted}: not found`);
          if (STATUS_RANK.fail > STATUS_RANK[worst]) worst = 'fail';
          continue;
        }
        const stText = String(found.state || 'Unknown');
        const modeText = String(found.startMode || 'Unknown');
        svcEvidence.push(`Service ${found.name} (${found.displayName || found.name}): ${stText} [StartMode: ${modeText}]`);
        if (stText.toLowerCase() !== 'running') {
          const sev = modeText.toLowerCase() === 'auto' ? 'fail' : 'warn';
          if (STATUS_RANK[sev] > STATUS_RANK[worst]) worst = sev;
        }
      }
      if (STATUS_RANK[status] !== undefined && STATUS_RANK[status] > STATUS_RANK[worst]) {
        worst = status;
      }
      status = worst;
      summary = svcEvidence.join('; ');
      evidence = uniqueStrings([...svcEvidence, ...baseMsgs]);
    } else if (Array.isArray(data.tests) && data.tests.length > 0) {
      let worst = STATUS_RANK[status] >= STATUS_RANK.fail ? status : 'unknown';
      const problemLines = [];
      const allLines = [];
      for (const t of data.tests) {
        if (!t) continue;
        const ts = String(t.status || 'unknown').toLowerCase();
        const tRank = STATUS_RANK[ts] !== undefined ? STATUS_RANK[ts] : 1;
        const wRank = STATUS_RANK[worst] !== undefined ? STATUS_RANK[worst] : -1;
        if (tRank > wRank) worst = ts;
        const line = `${t.name || t.id} [${String(t.status || 'unknown').toUpperCase()}]: ${t.summary || ''}`;
        allLines.push(line);
        if (ts === 'fail' || ts === 'error' || ts === 'warn') {
          problemLines.push(line);
          if (Array.isArray(t.messages)) {
            for (const m of t.messages.slice(0, 3)) problemLines.push(`  - ${String(m)}`);
          }
        }
      }
      status = worst;
      if (problemLines.length > 0) {
        summary = problemLines.filter((l) => !l.startsWith('  - ')).slice(0, 3).join(' | ');
        evidence = uniqueStrings([...problemLines, ...baseMsgs]);
      } else {
        evidence = uniqueStrings([...allLines.slice(0, 5), ...baseMsgs]);
      }
    } else if (Array.isArray(data.folders) && data.folders.length > 0) {
      const topFolders = data.folders.slice(0, 5).map((f) => `${f.fullPath || f.name}: ${formatBytes(f.bytes)} (${f.pct ?? 0}%)`);
      const topCats = Array.isArray(data.categories)
        ? data.categories.slice(0, 4).map((c) => `${c.name}: ${formatBytes(c.bytes)} (${c.pct ?? 0}%)`)
        : [];
      evidence = uniqueStrings([
        ...topFolders,
        ...(topCats.length ? [`Categories: ${topCats.join(', ')}`] : []),
        ...baseMsgs,
      ]);
    }

    return {
      id: step.id,
      name: step.name,
      why: step.why || '',
      actionId: step.actionId,
      outcome: mapStatusToOutcome(status),
      status,
      summary,
      evidence: evidence.slice(0, 16),
      durationMs: Number.isFinite(durationMs) ? durationMs : Number(safeRes.durationMs || 0),
      skippedReason: null,
    };
  }

  async _executeStep(step, runId) {
    const mode = step.mode || 'Apply';
    const params = (step.params && typeof step.params === 'object') ? { ...step.params } : {};

    // Safety guard: diagnostic workflows must NEVER execute mutating repair/cleanup actions.
    const actionsById = this._buildActionsById();
    const actionMeta = actionsById.get(step.actionId);
    if (actionMeta && actionMeta.risk !== 'safe') {
      if (!(mode === 'Preview' && actionMeta.supportsPreview)) {
        throw new Error(`Refusing to execute non-safe action "${step.actionId}" (mode=${mode}) in diagnostic workflow step "${step.id}"`);
      }
    }

    const start = Date.now();
    try {
      const res = this.stepRunner
        ? await this.stepRunner(step, { runId, mode, params })
        : await this.engine.runAction(step.actionId, mode, params);
      return this._normalizeStepResponse(step, res, Date.now() - start);
    } catch (e) {
      return {
        id: step.id,
        name: step.name,
        why: step.why || '',
        actionId: step.actionId,
        outcome: 'Fail',
        status: 'error',
        summary: `Step execution failed: ${e.message}`,
        evidence: [String(e.message)],
        durationMs: Date.now() - start,
        skippedReason: null,
      };
    }
  }

  async runWorkflow(workflowId, opts = {}) {
    const { workflows, errors } = this.loadWorkflows();
    const workflow = workflows.find((w) => w.id === workflowId);
    if (!workflow) {
      const detail = errors.length ? ` (${errors.join('; ')})` : '';
      throw new Error(`Workflow "${workflowId}" not found${detail}`);
    }

    const actionsById = this._buildActionsById();
    const sessionId = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    const steps = [];
    const stepResultsById = new Map();
    const total = workflow.steps.length;

    for (let i = 0; i < total; i++) {
      const step = workflow.steps[i];
      const pct = Math.round((i / Math.max(1, total)) * 90);
      this._emitProgress({
        percent: pct,
        text: `Step ${i + 1}/${total}: ${step.name}`,
        source: 'troubleshoot',
        workflowId,
      });

      if (step.skipIf) {
        const skipCheck = evaluateCondition(step.skipIf, stepResultsById);
        if (skipCheck.matched) {
          const reason = step.skipIf.reason || 'Skipped based on previous step outcome.';
          const skippedRecord = {
            id: step.id,
            name: step.name,
            why: step.why || '',
            actionId: step.actionId,
            outcome: 'Skipped',
            status: 'skipped',
            summary: reason,
            evidence: skipCheck.evidence,
            durationMs: 0,
            skippedReason: reason,
          };
          steps.push(skippedRecord);
          stepResultsById.set(step.id, skippedRecord);
          continue;
        }
      }

      if (step.runIf) {
        const runCheck = evaluateCondition(step.runIf, stepResultsById);
        if (!runCheck.matched) {
          const reason = step.runIf.reason || 'Skipped because prerequisite condition was not met.';
          const skippedRecord = {
            id: step.id,
            name: step.name,
            why: step.why || '',
            actionId: step.actionId,
            outcome: 'Skipped',
            status: 'skipped',
            summary: reason,
            evidence: [],
            durationMs: 0,
            skippedReason: reason,
          };
          steps.push(skippedRecord);
          stepResultsById.set(step.id, skippedRecord);
          continue;
        }
      }

      const stepResult = await this._executeStep(step, `${sessionId}:${step.id}:${opts.tag || 'init'}`);
      steps.push(stepResult);
      stepResultsById.set(step.id, stepResult);
    }

    const { causes, proposedActions } = evaluateWorkflowRules(workflow, steps, actionsById);
    const hasIssue = steps.some((s) => s.outcome === 'Fail' || s.outcome === 'Warning');
    const completedAt = new Date().toISOString();

    const session = {
      sessionId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      category: workflow.category,
      symptom: workflow.symptom,
      startedAt,
      completedAt,
      machine: this._getMachineInfo(),
      steps,
      initialSteps: steps.map((s) => ({ ...s, evidence: [...(s.evidence || [])] })),
      causes,
      proposedActions,
      actionsTaken: [],
      verifications: [],
      resolutionStatus: hasIssue ? 'Unresolved' : 'No Issue Detected',
    };

    this._saveSession(session);
    this._emitProgress({
      percent: 100,
      text: `Completed ${workflow.name}`,
      source: 'troubleshoot',
      workflowId,
    });
    this._log('INFO', `Workflow "${workflow.id}" finished (${session.resolutionStatus}, session=${sessionId})`);
    return session;
  }

  async verifyRemediation(sessionId, actionId, actionResult) {
    const history = this._readHistory();
    const session = history.find((s) => s && s.sessionId === sessionId);
    if (!session) {
      throw new Error(`Troubleshooting session "${sessionId}" not found`);
    }

    const { workflows } = this.loadWorkflows();
    const workflow = workflows.find((w) => w.id === session.workflowId);
    if (!workflow) {
      throw new Error(`Workflow "${session.workflowId}" not found for verification`);
    }

    const timestamp = new Date().toISOString();
    const safeActionRes = (actionResult && typeof actionResult === 'object') ? actionResult : {};
    if (!Array.isArray(session.actionsTaken)) session.actionsTaken = [];
    session.actionsTaken.push({
      actionId,
      status: safeActionRes.status || 'unknown',
      summary: safeActionRes.summary || '',
      timestamp,
      changedCount: Array.isArray(safeActionRes.changed) ? safeActionRes.changed.length : 0,
    });

    const wantedIds = new Set();
    for (const pa of (Array.isArray(session.proposedActions) ? session.proposedActions : [])) {
      if (pa && pa.actionId === actionId && Array.isArray(pa.verifyStepIds)) {
        for (const id of pa.verifyStepIds) wantedIds.add(id);
      }
    }
    for (const st of (Array.isArray(session.steps) ? session.steps : [])) {
      if (st && (st.outcome === 'Fail' || st.outcome === 'Warning')) {
        wantedIds.add(st.id);
      }
    }

    const stepsToVerify = workflow.steps.filter((s) => wantedIds.has(s.id));
    const stepIds = stepsToVerify.map((s) => s.id);
    const currentById = new Map((session.steps || []).map((s) => [s.id, s]));

    const before = {};
    for (const s of stepsToVerify) {
      const prev = currentById.get(s.id);
      before[s.id] = prev ? { outcome: prev.outcome, status: prev.status, summary: prev.summary } : null;
    }

    const after = {};
    for (let i = 0; i < stepsToVerify.length; i++) {
      const stepDef = stepsToVerify[i];
      this._emitProgress({
        percent: Math.round((i / Math.max(1, stepsToVerify.length)) * 90),
        text: `Verifying ${i + 1}/${stepsToVerify.length}: ${stepDef.name}`,
        source: 'troubleshoot',
        workflowId: session.workflowId,
      });
      const updated = await this._executeStep(stepDef, `${sessionId}:${stepDef.id}:verify:${Date.now()}`);
      currentById.set(stepDef.id, updated);
      after[stepDef.id] = { outcome: updated.outcome, status: updated.status, summary: updated.summary };
    }

    session.steps = workflow.steps
      .map((def) => currentById.get(def.id))
      .filter(Boolean);

    const initialSteps = Array.isArray(session.initialSteps) ? session.initialSteps : session.steps;
    session.resolutionStatus = computeResolutionStatus(initialSteps, session.steps);

    if (!Array.isArray(session.verifications)) session.verifications = [];
    session.verifications.push({
      timestamp,
      actionId,
      stepIds,
      before,
      after,
      resolutionStatus: session.resolutionStatus,
    });

    const actionsById = this._buildActionsById();
    const reEval = evaluateWorkflowRules(workflow, session.steps, actionsById);
    session.causes = reEval.causes;
    session.proposedActions = reEval.proposedActions;
    session.updatedAt = new Date().toISOString();

    this._saveSession(session);
    this._emitProgress({
      percent: 100,
      text: `Verification complete: ${session.resolutionStatus}`,
      source: 'troubleshoot',
      workflowId: session.workflowId,
    });
    this._log('INFO', `Verified session=${sessionId} after action=${actionId} -> ${session.resolutionStatus}`);
    return session;
  }

  listHistory(limit = 50) {
    const list = this._readHistory();
    list.sort((a, b) => String(b.completedAt || b.startedAt || '').localeCompare(String(a.completedAt || a.startedAt || '')));
    const n = Number(limit);
    if (!Number.isFinite(n) || n <= 0) return list;
    return list.slice(0, n);
  }

  exportSession(sessionId) {
    const history = this._readHistory();
    const session = history.find((s) => s && s.sessionId === sessionId);
    if (!session) {
      throw new Error(`Troubleshooting session "${sessionId}" not found`);
    }

    const reportsDir = path.join(this.engine.writableRoot, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const ts = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const safeWf = String(session.workflowId || 'workflow').replace(/[^A-Za-z0-9_-]/g, '_');
    const safePc = String((session.machine && session.machine.pcName) || os.hostname() || 'PC').replace(/[^A-Za-z0-9_-]/g, '_');
    const base = path.join(reportsDir, `troubleshoot_${safeWf}_${safePc}_${ts}`);

    const jsonPath = `${base}.json`;
    const htmlPath = `${base}.html`;

    fs.writeFileSync(jsonPath, `${JSON.stringify(session, null, 2)}\n`, 'utf8');
    fs.writeFileSync(htmlPath, buildTroubleshootReportHtml(session), 'utf8');
    this._log('INFO', `Exported troubleshooting session ${sessionId} to ${path.basename(base)}.{json,html}`);
    return { ok: true, sessionId, jsonPath, htmlPath };
  }
}

module.exports = {
  VALID_STEP_OUTCOMES,
  mapStatusToOutcome,
  validateWorkflowsManifest,
  evaluateCondition,
  evaluateWorkflowRules,
  computeResolutionStatus,
  TroubleshootEngine,
};
