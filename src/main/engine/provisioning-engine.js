'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { redactObject, redactSensitiveText } = require('./security-utils');

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SAFE_COMPUTER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,14}$/;
const SAFE_TIMEZONE_RE = /^[A-Za-z0-9 _()+\-./]{1,80}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
const VALID_POWER_PLANS = new Set(['', 'Balanced', 'HighPerformance', 'PowerSaver', 'LabNoSleep']);
const VALID_STEP_KINDS = new Set([
  'system_config',
  'network_check',
  'driver_pack',
  'app_baseline',
  'lab_policy',
  'domain_join',
  'printer_setup',
  'ai_env',
  'final_diagnostics',
  'asset_register',
]);

const ALLOWED_OVERRIDE_KEYS = new Set([
  'computerName',
  'timeZone',
  'powerPlan',
  'baselineId',
  'applyLabPolicy',
  'aiProfile',
  'printers',
  'domain',
  'enableDomainJoin',
  'credentialsProvided',
  'driverPackId',
  'applyDriverPack',
  'enablePrinters',
  'enableAiEnv',
  'enabledStepIds',
  'skipStepIds',
]);

const ROLLBACK_NOTES = {
  system_config: 'Re-run prov_system_config.ps1 with the previous computer name, time zone, or power plan (rename revert requires restart).',
  network_check: 'Read-only diagnostic check; no changes to roll back.',
  driver_pack: 'Use Device Manager Roll Back Driver or System Restore to revert installed drivers.',
  app_baseline: 'Remove installed baseline applications via Apps & Features or toolkit uninstall action.',
  lab_policy: 'Use Lab Cleanup remove/undo actions to restore previous lab policy settings.',
  domain_join: 'Unjoin the workstation via Remove-Computer or AD admin tools with authorized credentials (restart required).',
  printer_setup: 'Remove configured printers from Settings > Bluetooth & devices > Printers & scanners.',
  ai_env: 'Delete the created Python environment via ai_env_delete.ps1.',
  final_diagnostics: 'Read-only diagnostic check; no changes to roll back.',
  asset_register: 'Remove or detach the report link inside the local asset registry.',
};

const DEFAULT_AUTOPILOT_NOTES = 'Local/offline provisioning works independently of Windows Autopilot. Devices may optionally enroll in Autopilot/Intune separately.';
const DEFAULT_OSDCLOUD_NOTES = 'Runs on an existing Windows OS independently of OSDCloud. OSDCloud may be used beforehand for bare-metal WinPE imaging.';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatFileTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join('-') + '_' + [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

function sanitizeSafeSegment(raw, fallback = 'item') {
  const cleaned = String(raw || '').replace(/[^A-Za-z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.slice(0, 48) || fallback;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function sanitizeOverrides(overrides) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    return {};
  }
  const safe = {};
  for (const key of Object.keys(overrides)) {
    if (!ALLOWED_OVERRIDE_KEYS.has(key)) continue;
    const val = overrides[key];
    if (key === 'printers' || key === 'enabledStepIds' || key === 'skipStepIds') {
      safe[key] = Array.isArray(val) ? val.map((item) => String(item).trim()).filter(Boolean) : [];
    } else if (
      key === 'applyLabPolicy'
      || key === 'enableDomainJoin'
      || key === 'credentialsProvided'
      || key === 'applyDriverPack'
      || key === 'enablePrinters'
      || key === 'enableAiEnv'
    ) {
      safe[key] = val === true;
    } else if (val === null || val === undefined) {
      safe[key] = val;
    } else {
      safe[key] = redactSensitiveText(String(val).trim());
    }
  }
  return redactObject(safe);
}

function detectCycleOrMissingDeps(steps) {
  const stepMap = new Map();
  for (const s of steps) {
    stepMap.set(s.id, s);
  }

  const missing = [];
  for (const s of steps) {
    for (const dep of s.dependsOn) {
      if (dep === s.id) {
        return { missing, cycle: [s.id, s.id] };
      }
      if (!stepMap.has(dep)) {
        missing.push({ stepId: s.id, depId: dep });
      }
    }
  }
  if (missing.length > 0) {
    return { missing, cycle: null };
  }

  // DFS 3-color cycle detection: 0 = unvisited, 1 = visiting, 2 = visited
  const color = new Map();
  const stack = [];
  function visit(id) {
    color.set(id, 1);
    stack.push(id);
    const node = stepMap.get(id);
    for (const dep of node.dependsOn) {
      const state = color.get(dep) || 0;
      if (state === 1) {
        const startIdx = stack.indexOf(dep);
        return stack.slice(startIdx).concat(dep);
      }
      if (state === 0) {
        const cyc = visit(dep);
        if (cyc) return cyc;
      }
    }
    stack.pop();
    color.set(id, 2);
    return null;
  }

  for (const s of steps) {
    if ((color.get(s.id) || 0) === 0) {
      const cycle = visit(s.id);
      if (cycle) {
        return { missing: [], cycle };
      }
    }
  }

  return { missing: [], cycle: null };
}

function validateProvisioningProfiles(raw) {
  const errors = [];
  const profiles = [];

  if (!raw || typeof raw !== 'object' || raw.schemaVersion !== 1 || !Array.isArray(raw.profiles)) {
    return {
      schemaVersion: 1,
      profiles: [],
      errors: ['Invalid schemaVersion (expected 1) or missing "profiles" array'],
    };
  }

  const seenProfileIds = new Set();

  for (let i = 0; i < raw.profiles.length; i++) {
    const p = raw.profiles[i];
    const pLabel = `profiles[${i}]`;
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      errors.push(`${pLabel} must be an object`);
      continue;
    }

    let ok = true;
    const id = typeof p.id === 'string' ? p.id.trim() : '';
    if (!SAFE_ID_RE.test(id)) {
      errors.push(`${pLabel} has invalid id "${id}"`);
      continue;
    }
    if (seenProfileIds.has(id)) {
      errors.push(`Duplicate profile id "${id}"`);
      continue;
    }

    const name = typeof p.name === 'string' ? p.name.trim() : '';
    if (!name) {
      errors.push(`Profile "${id}" missing required name`);
      ok = false;
    }

    const version = typeof p.version === 'string' ? p.version.trim() : '';
    if (!SEMVER_RE.test(version)) {
      errors.push(`Profile "${id}" has invalid version "${version}" (expected semver e.g. 1.0.0)`);
      ok = false;
    }

    const powerPlan = p.powerPlan === undefined || p.powerPlan === null ? '' : String(p.powerPlan).trim();
    if (!VALID_POWER_PLANS.has(powerPlan)) {
      errors.push(`Profile "${id}" has invalid powerPlan "${powerPlan}"`);
      ok = false;
    }

    if (!Array.isArray(p.steps) || p.steps.length === 0) {
      errors.push(`Profile "${id}" missing non-empty "steps" array`);
      continue;
    }

    const seenStepIds = new Set();
    const validSteps = [];

    for (let s = 0; s < p.steps.length; s++) {
      const st = p.steps[s];
      const sLabel = `${id}.steps[${s}]`;
      if (!st || typeof st !== 'object' || Array.isArray(st)) {
        errors.push(`${sLabel} must be an object`);
        ok = false;
        continue;
      }

      const stepId = typeof st.id === 'string' ? st.id.trim() : '';
      if (!SAFE_ID_RE.test(stepId)) {
        errors.push(`${sLabel} has invalid step id "${stepId}"`);
        ok = false;
        continue;
      }
      if (seenStepIds.has(stepId)) {
        errors.push(`Profile "${id}" has duplicate step id "${stepId}"`);
        ok = false;
        continue;
      }

      const stepName = typeof st.name === 'string' ? st.name.trim() : '';
      if (!stepName) {
        errors.push(`${sLabel} (${stepId}) missing required name`);
        ok = false;
      }

      const kind = typeof st.kind === 'string' ? st.kind.trim() : '';
      if (!VALID_STEP_KINDS.has(kind)) {
        errors.push(`${sLabel} (${stepId}) has invalid kind "${kind}"`);
        ok = false;
      }

      if (!Array.isArray(st.dependsOn)) {
        errors.push(`${sLabel} (${stepId}).dependsOn must be an array`);
        ok = false;
      }
      const dependsOn = Array.isArray(st.dependsOn)
        ? st.dependsOn.map((d) => String(d).trim()).filter(Boolean)
        : [];

      const optional = Boolean(st.optional);
      const rebootPossible = Boolean(st.rebootPossible);
      const idempotent = st.idempotent !== undefined ? Boolean(st.idempotent) : true;

      if (kind === 'domain_join') {
        if (st.optional !== true) {
          errors.push(`${sLabel} (${stepId}): domain_join step must have optional: true`);
          ok = false;
        }
        if (st.rebootPossible !== true) {
          errors.push(`${sLabel} (${stepId}): domain_join step must have rebootPossible: true`);
          ok = false;
        }
      }

      const actionId = (st.actionId === null || st.actionId === undefined || st.actionId === '')
        ? null
        : String(st.actionId).trim();

      const params = (st.params && typeof st.params === 'object' && !Array.isArray(st.params))
        ? redactObject(cloneJson(st.params))
        : {};

      seenStepIds.add(stepId);
      validSteps.push({
        id: stepId,
        name: stepName,
        kind,
        description: typeof st.description === 'string' ? st.description : '',
        dependsOn,
        idempotent,
        rebootPossible,
        optional,
        verifyKind: typeof st.verifyKind === 'string' ? st.verifyKind.trim() : kind,
        actionId,
        params,
      });
    }

    if (ok && validSteps.length === p.steps.length) {
      const graphCheck = detectCycleOrMissingDeps(validSteps);
      if (graphCheck.missing.length > 0) {
        for (const m of graphCheck.missing) {
          errors.push(`Profile "${id}" step "${m.stepId}" depends on missing step "${m.depId}"`);
        }
        ok = false;
      }
      if (graphCheck.cycle) {
        errors.push(`Profile "${id}" contains circular dependency: ${graphCheck.cycle.join(' -> ')}`);
        ok = false;
      }
    }

    if (ok) {
      seenProfileIds.add(id);
      profiles.push({
        id,
        name,
        version,
        description: typeof p.description === 'string' ? p.description : '',
        namingPrefix: typeof p.namingPrefix === 'string' ? p.namingPrefix.trim() : 'PC-',
        timeZone: typeof p.timeZone === 'string' && p.timeZone.trim() ? p.timeZone.trim() : 'UTC',
        powerPlan: powerPlan || 'Balanced',
        baselineId: (typeof p.baselineId === 'string' && p.baselineId.trim()) ? p.baselineId.trim() : null,
        applyLabPolicy: Boolean(p.applyLabPolicy),
        aiProfile: (typeof p.aiProfile === 'string' && p.aiProfile.trim()) ? p.aiProfile.trim() : null,
        printers: Array.isArray(p.printers) ? p.printers.map((pr) => String(pr).trim()).filter(Boolean) : [],
        optionalDomainJoin: Boolean(p.optionalDomainJoin),
        autopilotNotes: typeof p.autopilotNotes === 'string' && p.autopilotNotes.trim()
          ? p.autopilotNotes.trim()
          : DEFAULT_AUTOPILOT_NOTES,
        osdCloudNotes: typeof p.osdCloudNotes === 'string' && p.osdCloudNotes.trim()
          ? p.osdCloudNotes.trim()
          : DEFAULT_OSDCLOUD_NOTES,
        steps: validSteps,
      });
    }
  }

  return {
    schemaVersion: 1,
    profiles,
    errors,
  };
}

function topologicalSortSteps(steps) {
  const indexById = new Map();
  const stepById = new Map();
  const inDegree = new Map();
  const dependents = new Map();

  steps.forEach((step, idx) => {
    indexById.set(step.id, idx);
    stepById.set(step.id, step);
    inDegree.set(step.id, 0);
    dependents.set(step.id, []);
  });

  for (const step of steps) {
    const uniqueDeps = new Set(step.dependsOn || []);
    for (const dep of uniqueDeps) {
      if (!stepById.has(dep)) {
        throw new Error(`Step "${step.id}" depends on missing step "${dep}"`);
      }
      if (dep === step.id) {
        throw new Error(`Step "${step.id}" cannot depend on itself`);
      }
      inDegree.set(step.id, inDegree.get(step.id) + 1);
      dependents.get(dep).push(step.id);
    }
  }

  const ready = [];
  for (const step of steps) {
    if (inDegree.get(step.id) === 0) {
      ready.push(step.id);
    }
  }
  ready.sort((a, b) => indexById.get(a) - indexById.get(b));

  const ordered = [];
  while (ready.length > 0) {
    const currentId = ready.shift();
    ordered.push(stepById.get(currentId));
    for (const nextId of dependents.get(currentId)) {
      const nextDeg = inDegree.get(nextId) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) {
        ready.push(nextId);
        ready.sort((a, b) => indexById.get(a) - indexById.get(b));
      }
    }
  }

  if (ordered.length !== steps.length) {
    throw new Error('Circular dependency detected in provisioning profile steps');
  }
  return ordered;
}

function buildPlannedSummary(step, effectiveParams, skipped, skipReason) {
  if (skipped) {
    return `SKIPPED: ${skipReason || 'Optional step disabled.'}`;
  }
  switch (step.kind) {
    case 'system_config': {
      const parts = [];
      if (effectiveParams.computerName) parts.push(`computer name "${effectiveParams.computerName}"`);
      if (effectiveParams.timeZone) parts.push(`time zone "${effectiveParams.timeZone}"`);
      if (effectiveParams.powerPlan) parts.push(`power plan "${effectiveParams.powerPlan}"`);
      return parts.length > 0
        ? `Configure ${parts.join(', ')} (no automatic reboot).`
        : 'Inspect system configuration (no overrides requested).';
    }
    case 'network_check':
      return 'Run network diagnostics (adapters, gateway, DNS, internet, and clock sync).';
    case 'driver_pack':
      return effectiveParams.driverPackId
        ? `Apply driver pack "${effectiveParams.driverPackId}".`
        : 'Match and apply an approved local driver pack if available for this model.';
    case 'app_baseline':
      return effectiveParams.baselineId
        ? `Install and verify software baseline "${effectiveParams.baselineId}".`
        : 'Verify configured software baseline.';
    case 'lab_policy':
      return 'Apply lab hygiene and workstation policy configuration.';
    case 'domain_join':
      return effectiveParams.domain
        ? `Opt-in join to domain "${effectiveParams.domain}" using explicitly provided credentials.`
        : 'Opt-in domain join (requires target domain and explicit credentials).';
    case 'printer_setup':
      return Array.isArray(effectiveParams.printers) && effectiveParams.printers.length > 0
        ? `Configure ${effectiveParams.printers.length} printer(s): ${effectiveParams.printers.join(', ')}.`
        : 'Configure assigned printers.';
    case 'ai_env':
      return effectiveParams.aiProfile
        ? `Provision and verify AI Python environment "${effectiveParams.aiProfile}".`
        : 'Provision and verify configured AI Python environment.';
    case 'final_diagnostics':
      return 'Run final Windows diagnostics to verify OS health after provisioning.';
    case 'asset_register':
      return 'Register and link provisioning report to local asset inventory when available.';
    default:
      return step.description || `Execute ${step.name}.`;
  }
}

function computePlanSteps(profile, overrides = {}) {
  if (!profile || typeof profile !== 'object' || !Array.isArray(profile.steps)) {
    throw new Error('Invalid provisioning profile: missing steps array');
  }

  const graphCheck = detectCycleOrMissingDeps(
    profile.steps.map((s) => ({
      id: String(s.id || '').trim(),
      dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn.map((d) => String(d).trim()).filter(Boolean) : [],
    }))
  );
  if (graphCheck.missing.length > 0) {
    const first = graphCheck.missing[0];
    throw new Error(`Step "${first.stepId}" depends on missing step "${first.depId}"`);
  }
  if (graphCheck.cycle) {
    throw new Error(`Circular dependency detected: ${graphCheck.cycle.join(' -> ')}`);
  }

  const rawOverrides = (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) ? overrides : {};
  const safeOverrides = sanitizeOverrides(rawOverrides);
  const enabledSet = new Set(Array.isArray(safeOverrides.enabledStepIds) ? safeOverrides.enabledStepIds : []);
  const skipSet = new Set(Array.isArray(safeOverrides.skipStepIds) ? safeOverrides.skipStepIds : []);

  const effectiveTimeZone = safeOverrides.timeZone !== undefined ? safeOverrides.timeZone : (profile.timeZone || '');
  const effectivePowerPlan = safeOverrides.powerPlan !== undefined ? safeOverrides.powerPlan : (profile.powerPlan || '');
  const effectiveBaselineId = safeOverrides.baselineId !== undefined
    ? (safeOverrides.baselineId || null)
    : (profile.baselineId || null);
  const effectiveAiProfile = safeOverrides.aiProfile !== undefined
    ? (safeOverrides.aiProfile || null)
    : (profile.aiProfile || null);
  const effectivePrinters = Array.isArray(safeOverrides.printers)
    ? safeOverrides.printers
    : (Array.isArray(profile.printers) ? profile.printers : []);
  const effectiveApplyLabPolicy = safeOverrides.applyLabPolicy !== undefined
    ? Boolean(safeOverrides.applyLabPolicy)
    : Boolean(profile.applyLabPolicy);

  // Strict opt-in domain join gate: ALWAYS requires BOTH explicit booleans === true
  const domainJoinAuthorized = rawOverrides.enableDomainJoin === true && rawOverrides.credentialsProvided === true;

  const orderedSteps = topologicalSortSteps(profile.steps);

  return orderedSteps.map((step) => {
    const baseParams = (step.params && typeof step.params === 'object' && !Array.isArray(step.params))
      ? redactObject(cloneJson(step.params))
      : {};
    const effectiveParams = { ...baseParams };

    if (step.kind === 'system_config') {
      if (safeOverrides.computerName) effectiveParams.computerName = safeOverrides.computerName;
      if (effectiveTimeZone) effectiveParams.timeZone = effectiveTimeZone;
      if (effectivePowerPlan) effectiveParams.powerPlan = effectivePowerPlan;
    } else if (step.kind === 'driver_pack' && safeOverrides.driverPackId) {
      effectiveParams.driverPackId = safeOverrides.driverPackId;
    } else if (step.kind === 'app_baseline' && effectiveBaselineId) {
      effectiveParams.baselineId = effectiveBaselineId;
    } else if (step.kind === 'ai_env' && effectiveAiProfile) {
      effectiveParams.aiProfile = effectiveAiProfile;
    } else if (step.kind === 'printer_setup') {
      effectiveParams.printers = [...effectivePrinters];
    } else if (step.kind === 'domain_join' && safeOverrides.domain) {
      effectiveParams.domain = safeOverrides.domain;
    }

    let skipped = false;
    let skipReason = null;

    if (step.kind === 'domain_join') {
      if (!domainJoinAuthorized) {
        skipped = true;
        if (rawOverrides.enableDomainJoin === true && rawOverrides.credentialsProvided !== true) {
          skipReason = 'Domain join skipped: explicit credentials confirmation (credentialsProvided=true) is required.';
        } else {
          skipReason = 'Domain join skipped: strictly opt-in (requires enableDomainJoin=true and credentialsProvided=true).';
        }
      }
    } else if (step.optional) {
      if (skipSet.has(step.id)) {
        skipped = true;
        skipReason = 'Skipped by explicit override.';
      } else if (enabledSet.has(step.id)) {
        skipped = false;
      } else if (step.kind === 'lab_policy') {
        if (!effectiveApplyLabPolicy) {
          skipped = true;
          skipReason = 'Optional lab policy disabled for this profile.';
        }
      } else if (step.kind === 'printer_setup') {
        if (!(safeOverrides.enablePrinters === true || effectivePrinters.length > 0)) {
          skipped = true;
          skipReason = 'Optional printer setup skipped (no printers configured).';
        }
      } else if (step.kind === 'ai_env') {
        if (!(safeOverrides.enableAiEnv === true || Boolean(effectiveAiProfile))) {
          skipped = true;
          skipReason = 'Optional AI environment step skipped (no aiProfile selected).';
        }
      } else if (step.kind === 'app_baseline') {
        if (!effectiveBaselineId) {
          skipped = true;
          skipReason = 'Optional app baseline skipped (no baselineId selected).';
        }
      } else if (step.kind === 'driver_pack') {
        if (!(safeOverrides.applyDriverPack === true || Boolean(safeOverrides.driverPackId))) {
          skipped = true;
          skipReason = 'Optional driver pack step disabled for this run.';
        }
      } else {
        skipped = true;
        skipReason = 'Optional step not enabled.';
      }
    } else if (step.kind === 'lab_policy' && safeOverrides.applyLabPolicy === false) {
      skipped = true;
      skipReason = 'Lab policy disabled by override (applyLabPolicy=false).';
    }

    const rollbackNote = ROLLBACK_NOTES[step.kind] || 'Review step output for manual rollback options.';
    const plannedSummary = buildPlannedSummary(step, effectiveParams, skipped, skipReason);

    return {
      id: step.id,
      name: step.name,
      kind: step.kind,
      description: step.description || '',
      dependsOn: Array.isArray(step.dependsOn) ? [...step.dependsOn] : [],
      idempotent: Boolean(step.idempotent),
      rebootPossible: Boolean(step.rebootPossible),
      optional: Boolean(step.optional),
      verifyKind: step.verifyKind || step.kind,
      actionId: step.actionId || null,
      params: effectiveParams,
      skipped,
      skipReason,
      rollbackNote,
      plannedSummary,
    };
  });
}

function buildProvisioningReportHtml(run) {
  const machine = run.machine || {};
  const steps = Array.isArray(run.steps) ? run.steps : [];
  const completedCount = steps.filter((s) => s.status === 'completed').length;
  const failedCount = steps.filter((s) => s.status === 'failed' || s.status === 'blocked').length;
  const skippedCount = steps.filter((s) => s.status === 'skipped').length;
  const pendingCount = steps.filter((s) => s.status === 'pending' || s.status === 'running').length;

  const statusClass = (st) => {
    const s = String(st || '').toLowerCase();
    if (s === 'completed' || s === 'ok') return 'st-ok';
    if (s === 'failed' || s === 'blocked' || s === 'fail' || s === 'error') return 'st-fail';
    if (s === 'paused_reboot' || s === 'paused' || s === 'running' || s === 'warn') return 'st-warn';
    return 'st-muted';
  };

  const rowsHtml = steps.length
    ? steps.map((s) => {
      const verifyText = s.verification && typeof s.verification === 'object'
        ? `${s.verified ? 'VERIFIED' : 'UNVERIFIED'}${s.verification.note ? `: ${s.verification.note}` : ''}`
        : (s.verified ? 'VERIFIED' : (s.status === 'skipped' ? 'SKIPPED' : 'UNVERIFIED'));
      const rebootBadge = s.restartRequired
        ? 'REBOOT REQUIRED'
        : (s.rebootPossible ? 'Possible' : 'No');
      const detailParts = [];
      if (s.summary) detailParts.push(s.summary);
      if (s.error) detailParts.push(`Error: ${s.error}`);
      if (s.skipReason && s.status === 'skipped' && s.skipReason !== s.summary) detailParts.push(s.skipReason);
      return `<tr>
        <td><b>${escapeHtml(s.name)}</b><div class="sub">${escapeHtml(s.id)} &middot; ${escapeHtml(s.kind)}</div></td>
        <td class="${statusClass(s.status)}">${escapeHtml(String(s.status || 'pending').toUpperCase())}</td>
        <td>${escapeHtml(s.attempts || 0)}</td>
        <td>${escapeHtml(verifyText)}</td>
        <td>${escapeHtml(rebootBadge)}</td>
        <td>${escapeHtml(detailParts.join(' | ') || '-')}<div class="sub">Rollback: ${escapeHtml(s.rollbackNote || '-')}</div></td>
      </tr>`;
    }).join('')
    : '<tr><td colspan="6">No steps recorded.</td></tr>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>IT Toolkit Provisioning Report - ${escapeHtml(run.profileName || run.profileId)}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; border-radius: 0; }
    body { font-family: Consolas, 'Courier New', monospace; background: #F2EBDD; color: #1B1B1B; margin: 0; padding: 14px; font-size: 11px; line-height: 1.4; }
    h1 { font-size: 18px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 6px; margin: 0 0 10px 0; }
    h2 { font-size: 13px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 3px; margin: 14px 0 6px 0; break-after: avoid; }
    .box { background: #FBF6EA; border: 2px solid #1B1B1B; padding: 10px 12px; margin-bottom: 10px; break-inside: avoid; }
    .meta-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 10px; }
    .kpi { background: #FBF6EA; border: 2px solid #1B1B1B; padding: 8px 10px; }
    .label { font-size: 9px; color: #5C574D; text-transform: uppercase; }
    .val { font-size: 11px; font-weight: 700; word-break: break-word; }
    .kpi-num { font-size: 20px; font-weight: 700; }
    .sub { font-size: 9px; color: #5C574D; margin-top: 2px; word-break: break-word; }
    table { width: 100%; border-collapse: collapse; background: #FBF6EA; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th, td { border: 1px solid #1B1B1B; padding: 5px 6px; text-align: left; vertical-align: top; word-break: break-word; }
    th { background: #E8DFCB; font-size: 10px; text-transform: uppercase; }
    .st-ok { color: #0B7A43; font-weight: 700; }
    .st-warn { color: #8A6100; font-weight: 700; }
    .st-fail { color: #B3261E; font-weight: 700; }
    .st-muted { color: #5C574D; font-weight: 700; }
    .footer { font-size: 9px; color: #5C574D; margin-top: 12px; }
  </style>
</head>
<body>
  <h1>IT TOOLKIT &mdash; PROVISIONING REPORT</h1>
  <div class="box">
    <div class="meta-grid">
      <div><div class="label">Profile</div><div class="val">${escapeHtml(run.profileName || run.profileId)} (v${escapeHtml(run.profileVersion || '0.0.0')})</div></div>
      <div><div class="label">Status</div><div class="val ${statusClass(run.status)}">${escapeHtml(String(run.status || 'unknown').toUpperCase())}</div></div>
      <div><div class="label">PC Name</div><div class="val">${escapeHtml(machine.pcName || 'UNKNOWN')}</div></div>
      <div><div class="label">Pending Reboot</div><div class="val">${run.pendingReboot ? 'YES' : 'NO'}</div></div>
      <div><div class="label">Run ID</div><div class="val">${escapeHtml(run.runId || '-')}</div></div>
      <div><div class="label">Started</div><div class="val">${escapeHtml(run.startedAt || '-')}</div></div>
      <div><div class="label">Completed / Updated</div><div class="val">${escapeHtml(run.completedAt || run.updatedAt || '-')}</div></div>
      <div><div class="label">Mode</div><div class="val">${run.dryRun ? 'DRY RUN' : 'APPLY'}</div></div>
    </div>
  </div>

  <div class="kpi-grid">
    <div class="kpi"><div class="label">Completed</div><div class="kpi-num st-ok">${escapeHtml(completedCount)}</div></div>
    <div class="kpi"><div class="label">Failed / Blocked</div><div class="kpi-num st-fail">${escapeHtml(failedCount)}</div></div>
    <div class="kpi"><div class="label">Skipped</div><div class="kpi-num st-muted">${escapeHtml(skippedCount)}</div></div>
    <div class="kpi"><div class="label">Pending</div><div class="kpi-num st-warn">${escapeHtml(pendingCount)}</div></div>
  </div>

  <h2>Machine Details</h2>
  <div class="box">
    <div class="meta-grid">
      <div><div class="label">Manufacturer</div><div class="val">${escapeHtml(machine.manufacturer || '-')}</div></div>
      <div><div class="label">Model</div><div class="val">${escapeHtml(machine.model || '-')}</div></div>
      <div><div class="label">OS</div><div class="val">${escapeHtml(machine.osCaption || machine.osRelease || '-')}</div></div>
      <div><div class="label">Architecture</div><div class="val">${escapeHtml(machine.arch || '-')}</div></div>
    </div>
  </div>

  <h2>Provisioning Steps (${steps.length})</h2>
  <table>
    <thead>
      <tr>
        <th>Step</th>
        <th>Status</th>
        <th>Attempts</th>
        <th>Verification</th>
        <th>Reboot</th>
        <th>Summary / Errors / Rollback</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>

  <h2>Deployment Notes</h2>
  <div class="box">
    <div><b>Autopilot:</b> ${escapeHtml(run.autopilotNotes || DEFAULT_AUTOPILOT_NOTES)}</div>
    <div style="margin-top:4px;"><b>OSDCloud:</b> ${escapeHtml(run.osdCloudNotes || DEFAULT_OSDCLOUD_NOTES)}</div>
  </div>

  <div class="footer">Generated by IT Toolkit Provisioning Wizard &middot; Credentials, Wi-Fi keys, tokens, and BitLocker recovery keys are never stored or exported.</div>
</body>
</html>`;
}

class ProvisioningEngine {
  constructor(engine, { stepExecutor } = {}) {
    this.engine = engine || {};
    this.stepExecutor = typeof stepExecutor === 'function' ? stepExecutor : null;
    this.toolkitRoot = this.engine.toolkitRoot || path.resolve(__dirname, '..', '..', '..');
    this.writableRoot = this.engine.writableRoot || this.toolkitRoot;
    this.builtinProfilesPath = path.join(this.toolkitRoot, 'catalog', 'provisioning_profiles.json');
    this.customProfilesPath = path.join(this.writableRoot, 'config', 'custom_provisioning_profiles.json');
    this.runsPath = path.join(this.writableRoot, 'config', 'state', 'provisioning_runs.json');
    this.maxRuns = 100;
  }

  _log(level, message) {
    if (this.engine && typeof this.engine.log === 'function') {
      this.engine.log(level, 'Provisioning', redactSensitiveText(message));
    }
  }

  _emitProgress(payload) {
    if (this.engine && typeof this.engine.emit === 'function') {
      this.engine.emit('progress', {
        ...payload,
        source: 'provisioning',
      });
    }
  }

  _readJsonSafe(filePath, fallback) {
    try {
      if (!fs.existsSync(filePath)) return fallback;
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      this._log('WARN', `Failed reading ${filePath}: ${err.message}`);
      return fallback;
    }
  }

  _writeJsonAtomic(filePath, data) {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpPath, filePath);
  }

  _getMachineInfo() {
    const id = (this.engine && this.engine.lastIdentity && typeof this.engine.lastIdentity === 'object')
      ? this.engine.lastIdentity
      : {};
    let user = process.env.USERNAME || '';
    if (!user) {
      try {
        user = os.userInfo().username;
      } catch (_) {
        user = 'unknown';
      }
    }
    return {
      pcName: id.pcName || process.env.COMPUTERNAME || os.hostname() || 'UNKNOWN',
      manufacturer: id.manufacturer || id.vendor || '',
      model: id.model || id.systemModel || '',
      serial: id.serial || id.serialNumber || '',
      osCaption: id.osCaption || '',
      osBuild: id.osBuild || '',
      osRelease: os.release(),
      arch: process.arch,
      platform: process.platform,
      user,
    };
  }

  _loadBuiltinProfiles() {
    const raw = this._readJsonSafe(this.builtinProfilesPath, null);
    if (!raw) {
      this._log('ERROR', `Built-in provisioning profiles file missing or invalid: ${this.builtinProfilesPath}`);
      return [];
    }
    const validated = validateProvisioningProfiles(raw);
    if (validated.errors.length > 0) {
      this._log('ERROR', `provisioning_profiles.json errors: ${validated.errors.join('; ')}`);
    }
    return validated.profiles.map((p) => ({ ...p, builtIn: true }));
  }

  _loadCustomProfiles() {
    if (!fs.existsSync(this.customProfilesPath)) return [];
    const raw = this._readJsonSafe(this.customProfilesPath, null);
    if (!raw) return [];
    const validated = validateProvisioningProfiles(raw);
    if (validated.errors.length > 0) {
      this._log('WARN', `custom_provisioning_profiles.json errors: ${validated.errors.join('; ')}`);
    }
    return validated.profiles.map((p) => ({ ...p, builtIn: false }));
  }

  listProfiles() {
    const builtins = this._loadBuiltinProfiles();
    const customs = this._loadCustomProfiles();
    const byId = new Map();
    for (const p of builtins) {
      byId.set(p.id, cloneJson(p));
    }
    for (const p of customs) {
      byId.set(p.id, cloneJson(p));
    }
    return Array.from(byId.values());
  }

  getProfile(profileId) {
    const id = typeof profileId === 'string' ? profileId.trim() : '';
    if (!id) {
      throw new Error('Provisioning profileId is required');
    }
    const profile = this.listProfiles().find((p) => p.id === id);
    if (!profile) {
      throw new Error(`Provisioning profile not found: "${id}"`);
    }
    return profile;
  }

  saveCustomProfile(profile) {
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
      throw new Error('Custom profile must be an object');
    }
    const candidate = {
      ...cloneJson(profile),
      version: (typeof profile.version === 'string' && profile.version.trim()) ? profile.version.trim() : '1.0.0',
    };
    const validated = validateProvisioningProfiles({ schemaVersion: 1, profiles: [candidate] });
    if (validated.errors.length > 0 || validated.profiles.length !== 1) {
      throw new Error(`Invalid custom provisioning profile: ${validated.errors.join('; ')}`);
    }
    const saved = { ...validated.profiles[0], builtIn: false };

    const builtinIds = new Set(this._loadBuiltinProfiles().map((p) => p.id));
    if (builtinIds.has(saved.id) && saved.id !== 'custom') {
      throw new Error(`Cannot overwrite built-in profile "${saved.id}"; choose a unique custom profile id`);
    }

    const existingCustoms = this._loadCustomProfiles().map((p) => {
      const copy = { ...p };
      delete copy.builtIn;
      return copy;
    });
    const toStore = { ...saved };
    delete toStore.builtIn;

    const idx = existingCustoms.findIndex((p) => p.id === toStore.id);
    if (idx >= 0) {
      existingCustoms[idx] = toStore;
    } else {
      existingCustoms.push(toStore);
    }

    this._writeJsonAtomic(this.customProfilesPath, {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      profiles: existingCustoms,
    });
    this._log('INFO', `Saved custom provisioning profile "${saved.name}" (${saved.id} v${saved.version})`);
    return cloneJson(saved);
  }

  _matchLocalDriverPack(machine) {
    const warnings = [];
    const hardware = this.engine && this.engine.hardware;
    if (!hardware || typeof hardware.listDriverPacks !== 'function') {
      warnings.push('Local driver pack catalog is not available on this engine instance.');
      return { matchedDriverPack: null, totalPacks: 0, available: false, warnings };
    }
    let rawPacks;
    try {
      rawPacks = hardware.listDriverPacks();
    } catch (err) {
      warnings.push(`Failed reading driver packs: ${redactSensitiveText(err.message)}`);
      return { matchedDriverPack: null, totalPacks: 0, available: false, warnings };
    }
    if (rawPacks && typeof rawPacks.then === 'function') {
      warnings.push('Driver pack list returned asynchronously; skipped during synchronous preflight.');
      return { matchedDriverPack: null, totalPacks: 0, available: false, warnings };
    }
    const packs = Array.isArray(rawPacks)
      ? rawPacks
      : (rawPacks && Array.isArray(rawPacks.packs) ? rawPacks.packs : []);

    const mfg = String(machine.manufacturer || '').toLowerCase();
    const model = String(machine.model || '').toLowerCase();
    let matched = null;
    if (mfg || model) {
      matched = packs.find((pk) => {
        if (!pk || typeof pk !== 'object') return false;
        const pMfg = String(pk.manufacturer || pk.vendor || '').toLowerCase();
        const pModel = String(pk.model || pk.product || '').toLowerCase();
        const mfgMatch = !pMfg || (mfg && (mfg.includes(pMfg) || pMfg.includes(mfg)));
        const modelMatch = pModel && model && (model.includes(pModel) || pModel.includes(model));
        const modelsList = Array.isArray(pk.models) ? pk.models.map((m) => String(m).toLowerCase()) : [];
        const listMatch = model && modelsList.some((m) => model.includes(m) || m.includes(model));
        return mfgMatch && (modelMatch || listMatch);
      }) || null;
    }
    if (!matched) {
      warnings.push(
        packs.length === 0
          ? 'No local driver packs imported; driver pack step will report warn if no pack is added.'
          : `No local driver pack matched hardware "${machine.manufacturer || 'Unknown'} ${machine.model || 'Unknown'}".`
      );
    }
    return {
      matchedDriverPack: matched ? redactObject(cloneJson(matched)) : null,
      totalPacks: packs.length,
      available: true,
      warnings,
    };
  }

  _checkBaselinePresence(baselineId) {
    if (!baselineId) {
      return { present: true, source: 'none', detail: 'No baseline required for this profile.' };
    }
    if (this.engine && this.engine.baselines && typeof this.engine.baselines.getBaseline === 'function') {
      try {
        const b = this.engine.baselines.getBaseline(baselineId);
        if (b) return { present: true, source: 'engine.baselines', detail: `Found baseline "${baselineId}".` };
      } catch (_) {}
    }

    const baselinesPath = path.join(this.toolkitRoot, 'catalog', 'baselines.json');
    if (fs.existsSync(baselinesPath)) {
      const raw = this._readJsonSafe(baselinesPath, null);
      const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.baselines) ? raw.baselines : []);
      if (list.some((b) => b && b.id === baselineId)) {
        return { present: true, source: 'catalog/baselines.json', detail: `Found baseline "${baselineId}".` };
      }
    }

    const presetsPath = path.join(this.toolkitRoot, 'catalog', 'presets.json');
    if (fs.existsSync(presetsPath)) {
      const raw = this._readJsonSafe(presetsPath, null);
      const list = raw && Array.isArray(raw.presets) ? raw.presets : [];
      if (list.some((p) => p && p.id === baselineId)) {
        return { present: true, source: 'catalog/presets.json', detail: `Matched legacy preset "${baselineId}".` };
      }
    }

    return {
      present: false,
      source: 'missing',
      detail: `Baseline "${baselineId}" was not found in local catalog/baselines.json.`,
    };
  }

  preflight(profileId, overrides = {}) {
    const profile = this.getProfile(profileId);
    const rawOverrides = (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) ? overrides : {};
    const safeOverrides = sanitizeOverrides(rawOverrides);
    const machine = this._getMachineInfo();
    const checks = [];
    const warnings = [];

    // 1. OS / architecture check
    const isWin = process.platform === 'win32';
    const isSupportedArch = process.arch === 'x64' || process.arch === 'arm64';
    checks.push({
      id: 'os_arch',
      name: 'OS & Architecture',
      status: isWin && isSupportedArch ? 'ok' : 'warn',
      summary: isWin
        ? `Windows (${machine.osRelease}) / ${machine.arch}`
        : `Non-Windows host (${process.platform} / ${process.arch}); Windows-only steps require dryRun or Windows target.`,
    });
    if (!(isWin && isSupportedArch)) {
      warnings.push(`Host platform ${process.platform}/${process.arch} is not Windows x64/arm64.`);
    }

    // 2. Admin elevation check
    let isAdmin = null;
    if (typeof rawOverrides.isAdmin === 'boolean') isAdmin = rawOverrides.isAdmin;
    else if (typeof this.engine.isAdmin === 'boolean') isAdmin = this.engine.isAdmin;
    else if (this.engine.lastIdentity && typeof this.engine.lastIdentity.isAdmin === 'boolean') {
      isAdmin = this.engine.lastIdentity.isAdmin;
    }
    checks.push({
      id: 'admin_elevation',
      name: 'Administrator Elevation',
      status: isAdmin === true ? 'ok' : 'warn',
      summary: isAdmin === true
        ? 'Running with administrator privileges.'
        : (isAdmin === false
          ? 'Not elevated; rename, timezone, power plan, and baseline installs require admin privileges.'
          : 'Elevation status unknown; administrative steps will verify elevation at runtime.'),
    });
    if (isAdmin !== true) {
      warnings.push('Administrator elevation is recommended before applying provisioning changes.');
    }

    // 3. Online / offline mode check
    let offlineMode = false;
    if (typeof rawOverrides.offlineMode === 'boolean') {
      offlineMode = rawOverrides.offlineMode;
    } else if (typeof this.engine.loadSettings === 'function') {
      try {
        const settings = this.engine.loadSettings();
        offlineMode = Boolean(settings && settings.offlineMode);
      } catch (_) {}
    }
    const internetUp = typeof rawOverrides.internetUp === 'boolean'
      ? rawOverrides.internetUp
      : (this.engine.lastIdentity && typeof this.engine.lastIdentity.internetUp === 'boolean'
        ? this.engine.lastIdentity.internetUp
        : null);
    checks.push({
      id: 'connectivity_mode',
      name: 'Online / Offline Mode',
      status: offlineMode || internetUp === false ? 'warn' : 'ok',
      summary: offlineMode
        ? 'Offline mode active; provisioning uses local installers, driver packs, and works without Autopilot.'
        : (internetUp === false
          ? 'No internet connectivity detected; offline resources will be used where available.'
          : (internetUp === true
            ? 'Online mode active with internet connectivity.'
            : 'Online mode configured (internet status unchecked).')),
    });
    if (offlineMode || internetUp === false) {
      warnings.push('Offline connectivity detected; ensure local app installers and driver packs are staged.');
    }

    // 4. Local driver packs matching manufacturer/model
    const driverCheck = this._matchLocalDriverPack(machine);
    checks.push({
      id: 'driver_pack',
      name: 'Local Driver Pack',
      status: driverCheck.matchedDriverPack ? 'ok' : 'warn',
      summary: driverCheck.matchedDriverPack
        ? `Matched driver pack "${driverCheck.matchedDriverPack.name || driverCheck.matchedDriverPack.id || 'pack'}".`
        : `No matching local driver pack (${driverCheck.totalPacks} pack(s) indexed).`,
    });
    warnings.push(...driverCheck.warnings);

    // 5. Baseline presence
    const effectiveBaselineId = safeOverrides.baselineId !== undefined
      ? (safeOverrides.baselineId || null)
      : profile.baselineId;
    const baselineCheck = this._checkBaselinePresence(effectiveBaselineId);
    checks.push({
      id: 'baseline',
      name: 'Software Baseline',
      status: baselineCheck.present ? 'ok' : 'warn',
      summary: baselineCheck.detail,
    });
    if (!baselineCheck.present) {
      warnings.push(baselineCheck.detail);
    }

    // 6. Optional computer name validation
    if (safeOverrides.computerName) {
      const validPcName = SAFE_COMPUTER_NAME_RE.test(safeOverrides.computerName);
      checks.push({
        id: 'computer_name',
        name: 'Computer Name',
        status: validPcName ? 'ok' : 'fail',
        summary: validPcName
          ? `Computer name "${safeOverrides.computerName}" is valid.`
          : `Invalid computer name "${safeOverrides.computerName}" (must match ^[A-Za-z0-9][A-Za-z0-9-]{0,14}$).`,
      });
    }

    // 7. Optional domain join explicit opt-in check
    if (rawOverrides.enableDomainJoin === true && rawOverrides.credentialsProvided !== true) {
      checks.push({
        id: 'domain_join_gate',
        name: 'Domain Join Gate',
        status: 'warn',
        summary: 'Domain join requested without credentialsProvided=true; step will remain skipped.',
      });
      warnings.push('Domain join requires both enableDomainJoin=true and credentialsProvided=true.');
    }

    const ok = checks.every((c) => c.status !== 'fail');
    return {
      ok,
      ready: ok,
      profileId: profile.id,
      profileVersion: profile.version,
      machine,
      checks,
      warnings,
      matchedDriverPack: driverCheck.matchedDriverPack,
    };
  }

  buildPlan(profileId, overrides = {}) {
    const profile = this.getProfile(profileId);
    const rawOverrides = (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) ? overrides : {};
    const safeOverrides = sanitizeOverrides(rawOverrides);
    const steps = computePlanSteps(profile, rawOverrides);

    const activeSteps = steps.filter((s) => !s.skipped).length;
    const skippedSteps = steps.filter((s) => s.skipped).length;
    const rebootPossibleSteps = steps.filter((s) => !s.skipped && s.rebootPossible).length;
    const domainJoinEnabled = rawOverrides.enableDomainJoin === true && rawOverrides.credentialsProvided === true;

    return {
      profileId: profile.id,
      profileName: profile.name,
      profileVersion: profile.version,
      description: profile.description,
      namingPrefix: profile.namingPrefix,
      timeZone: safeOverrides.timeZone || profile.timeZone,
      powerPlan: safeOverrides.powerPlan || profile.powerPlan,
      baselineId: safeOverrides.baselineId !== undefined ? (safeOverrides.baselineId || null) : profile.baselineId,
      applyLabPolicy: safeOverrides.applyLabPolicy !== undefined ? Boolean(safeOverrides.applyLabPolicy) : Boolean(profile.applyLabPolicy),
      aiProfile: safeOverrides.aiProfile !== undefined ? (safeOverrides.aiProfile || null) : profile.aiProfile,
      printers: Array.isArray(safeOverrides.printers) ? [...safeOverrides.printers] : [...profile.printers],
      optionalDomainJoin: domainJoinEnabled,
      offlineCapable: true,
      autopilotNotes: profile.autopilotNotes || DEFAULT_AUTOPILOT_NOTES,
      osdCloudNotes: profile.osdCloudNotes || DEFAULT_OSDCLOUD_NOTES,
      steps,
      skippedOptionalSteps: steps
        .filter((s) => s.optional && s.skipped)
        .map((s) => ({ id: s.id, name: s.name, kind: s.kind, reason: s.skipReason })),
      rebootPossible: rebootPossibleSteps > 0,
      summary: {
        totalSteps: steps.length,
        activeSteps,
        skippedSteps,
        rebootPossibleSteps,
      },
      generatedAt: new Date().toISOString(),
    };
  }

  _readRuns() {
    const raw = this._readJsonSafe(this.runsPath, null);
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    if (Array.isArray(raw.runs)) return raw.runs;
    return [];
  }

  _saveRun(run) {
    const runs = this._readRuns();
    const redactedRun = redactObject(run);
    const idx = runs.findIndex((r) => r && r.runId === redactedRun.runId);
    if (idx >= 0) {
      runs[idx] = redactedRun;
    } else {
      runs.unshift(redactedRun);
    }
    runs.sort((a, b) => String(b.updatedAt || b.startedAt || '').localeCompare(String(a.updatedAt || a.startedAt || '')));
    const capped = runs.slice(0, this.maxRuns);
    this._writeJsonAtomic(this.runsPath, {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      runs: capped,
    });
    return redactedRun;
  }

  listRuns() {
    const runs = this._readRuns();
    return runs
      .slice()
      .sort((a, b) => String(b.updatedAt || b.startedAt || '').localeCompare(String(a.updatedAt || a.startedAt || '')))
      .map((r) => redactObject(cloneJson(r)));
  }

  getRun(runId) {
    const id = typeof runId === 'string' ? runId.trim() : '';
    if (!id) throw new Error('runId is required');
    const found = this._readRuns().find((r) => r && r.runId === id);
    if (!found) {
      throw new Error(`Provisioning run not found: "${id}"`);
    }
    return redactObject(cloneJson(found));
  }

  _verifyStepResult(step, result) {
    if (result && result.verification && typeof result.verification === 'object' && typeof result.verification.ok === 'boolean') {
      return {
        ok: Boolean(result.verification.ok),
        verifyKind: step.verifyKind || step.kind,
        note: result.verification.note
          ? redactSensitiveText(String(result.verification.note))
          : (result.verification.ok ? 'Verified by step executor.' : 'Verification reported failure.'),
      };
    }
    const status = String((result && result.status) || 'ok').toLowerCase();
    if (result && result.restartRequired === true && status !== 'fail' && status !== 'error' && status !== 'needs_admin') {
      return {
        ok: true,
        verifyKind: step.verifyKind || step.kind,
        note: 'Pending reboot to complete verification.',
      };
    }
    if (status === 'ok') {
      return {
        ok: true,
        verifyKind: step.verifyKind || step.kind,
        note: 'Step completed cleanly.',
      };
    }
    if (status === 'warn' || status === 'unsupported') {
      return {
        ok: true,
        verifyKind: step.verifyKind || step.kind,
        note: redactSensitiveText((result && result.summary) || `Completed with status "${status}".`),
      };
    }
    return {
      ok: false,
      verifyKind: step.verifyKind || step.kind,
      note: redactSensitiveText((result && result.summary) || `Step failed with status "${status}".`),
    };
  }

  async _defaultExecuteStep(step, ctx) {
    if (ctx.dryRun) {
      return {
        status: 'ok',
        summary: `[DRY RUN] ${step.plannedSummary}`,
        restartRequired: false,
        verification: { ok: true, note: 'Dry-run simulation; no system mutations executed.' },
      };
    }

    const params = step.params || {};
    if (step.kind === 'system_config') {
      if (typeof this.engine.runScript !== 'function') {
        return { status: 'unsupported', summary: 'engine.runScript is unavailable for system_config.' };
      }
      const args = ['-Mode', 'Apply'];
      if (params.computerName) {
        if (!SAFE_COMPUTER_NAME_RE.test(params.computerName)) {
          return { status: 'fail', summary: `Invalid computerName "${params.computerName}".` };
        }
        args.push('-ComputerName', params.computerName);
      }
      if (params.timeZone) {
        if (!SAFE_TIMEZONE_RE.test(params.timeZone)) {
          return { status: 'fail', summary: `Invalid timeZone "${params.timeZone}".` };
        }
        args.push('-TimeZoneId', params.timeZone);
      }
      if (params.powerPlan) {
        if (!VALID_POWER_PLANS.has(params.powerPlan)) {
          return { status: 'fail', summary: `Invalid powerPlan "${params.powerPlan}".` };
        }
        args.push('-PowerPlan', params.powerPlan);
      }
      const res = await this.engine.runScript('prov_system_config.ps1', args, 120000);
      return {
        ...res,
        restartRequired: Boolean(res && res.data && res.data.restartRequired),
      };
    }

    if (step.kind === 'network_check' || step.kind === 'final_diagnostics') {
      if (typeof this.engine.runAction !== 'function') {
        return { status: 'unsupported', summary: `engine.runAction is unavailable for ${step.actionId || step.kind}.` };
      }
      const actionId = step.actionId || (step.kind === 'network_check' ? 'diag_network' : 'diag_windows');
      return this.engine.runAction(actionId, 'Apply', {});
    }

    if (step.kind === 'driver_pack') {
      const matchInfo = this._matchLocalDriverPack(ctx.machine || {});
      if (!matchInfo.matchedDriverPack) {
        return {
          status: 'warn',
          summary: 'No matching local driver pack available; skipped offline driver installation.',
          verification: { ok: true, note: 'No matching local driver pack found.' },
        };
      }
      if (this.engine.hardware && typeof this.engine.hardware.applyDriverPack === 'function') {
        return this.engine.hardware.applyDriverPack(matchInfo.matchedDriverPack.id);
      }
      return {
        status: 'warn',
        summary: `Matched driver pack "${matchInfo.matchedDriverPack.name || matchInfo.matchedDriverPack.id}", but applyDriverPack handler is not registered.`,
        verification: { ok: true, note: 'Manual or hardware-engine driver pack apply pending.' },
      };
    }

    if (step.kind === 'app_baseline') {
      const baselineId = params.baselineId || null;
      if (this.engine.baselines && typeof this.engine.baselines.applyBaseline === 'function') {
        return this.engine.baselines.applyBaseline(baselineId);
      }
      const presetsRaw = this._readJsonSafe(path.join(this.toolkitRoot, 'catalog', 'presets.json'), null);
      const preset = presetsRaw && Array.isArray(presetsRaw.presets)
        ? presetsRaw.presets.find((p) => p && p.id === baselineId)
        : null;
      if (preset && typeof this.engine.installApps === 'function') {
        const res = await this.engine.installApps(preset.apps || [], {
          isAdmin: Boolean(this.engine.lastIdentity && this.engine.lastIdentity.isAdmin),
          internetUp: Boolean(this.engine.lastIdentity && this.engine.lastIdentity.internetUp),
          wingetAvailable: Boolean(this.engine.lastIdentity && this.engine.lastIdentity.wingetAvailable),
        });
        return res || { status: 'ok', summary: `Installed preset "${baselineId}".` };
      }
      return {
        status: 'warn',
        summary: `Baseline "${baselineId || 'none'}" handler is not registered on this engine.`,
        verification: { ok: true, note: 'Baseline engine integration pending.' },
      };
    }

    if (step.kind === 'lab_policy') {
      if (this.engine.labPolicy && typeof this.engine.labPolicy.apply === 'function') {
        return this.engine.labPolicy.apply(params);
      }
      return {
        status: 'warn',
        summary: 'Lab policy handler is not registered on this engine.',
        verification: { ok: true, note: 'Apply lab policies via Lab Cleanup module if required.' },
      };
    }

    if (step.kind === 'domain_join') {
      if (!(ctx.overrides && ctx.overrides.enableDomainJoin === true && ctx.overrides.credentialsProvided === true)) {
        return {
          status: 'warn',
          summary: 'Domain join skipped: requires explicit opt-in and credentials confirmation.',
          verification: { ok: true, note: 'Skipped by policy.' },
        };
      }
      return {
        status: 'warn',
        summary: 'Domain join requires interactive authorized credentials; run Domain Join workflow directly.',
        verification: { ok: true, note: 'Deferred to interactive credential prompt.' },
      };
    }

    if (step.kind === 'printer_setup') {
      const printers = Array.isArray(params.printers) ? params.printers : [];
      if (printers.length === 0) {
        return { status: 'ok', summary: 'No printers configured for installation.' };
      }
      return {
        status: 'warn',
        summary: `Printer setup handler not registered (${printers.length} printer(s) listed).`,
        verification: { ok: true, note: 'Configure listed printers manually or via printer module.' },
      };
    }

    if (step.kind === 'ai_env') {
      const aiProfile = params.aiProfile || '';
      if (!aiProfile) {
        return { status: 'ok', summary: 'No AI profile specified.' };
      }
      if (typeof this.engine.runScript === 'function' && SAFE_ID_RE.test(aiProfile)) {
        return this.engine.runScript('ai_env_create.ps1', ['-Profile', aiProfile], 600000);
      }
      return {
        status: 'warn',
        summary: `AI environment provisioning unavailable for "${aiProfile}".`,
      };
    }

    if (step.kind === 'asset_register') {
      return {
        status: 'ok',
        summary: 'Asset registration deferred until provisioning report export.',
        verification: { ok: true, note: 'Report will link to asset registry on completion.' },
      };
    }

    return {
      status: 'warn',
      summary: `No executor registered for step kind "${step.kind}".`,
    };
  }

  _recomputeRunStepLists(run) {
    run.completedStepIds = run.steps.filter((s) => s.status === 'completed').map((s) => s.id);
    run.failedStepIds = run.steps.filter((s) => s.status === 'failed' || s.status === 'blocked').map((s) => s.id);
    run.skippedStepIds = run.steps.filter((s) => s.status === 'skipped').map((s) => s.id);
    run.updatedAt = new Date().toISOString();
  }

  async startOrResume({
    runId,
    profileId,
    overrides = {},
    dryRun = false,
    maxRetries = 1,
    stopAfterStepId = null,
  } = {}) {
    const retries = Number.isInteger(maxRetries) && maxRetries >= 0 ? Math.min(5, maxRetries) : 1;
    let run;

    if (runId) {
      run = this.getRun(runId);
      run.pendingReboot = false;
      run.pendingRebootStepId = null;
      run.status = 'running';
      run.resumedAt = new Date().toISOString();
      run.updatedAt = run.resumedAt;
      this._saveRun(run);
      this._log('INFO', `Resuming provisioning run "${run.runId}" (${run.profileId} v${run.profileVersion})`);
    } else {
      const profile = this.getProfile(profileId);
      const rawOverrides = (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) ? overrides : {};
      const safeOverrides = sanitizeOverrides(rawOverrides);
      const planSteps = computePlanSteps(profile, rawOverrides);
      const newRunId = `prov_${sanitizeSafeSegment(profile.id, 'profile')}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const now = new Date().toISOString();

      run = {
        runId: newRunId,
        profileId: profile.id,
        profileName: profile.name,
        profileVersion: profile.version,
        machine: this._getMachineInfo(),
        dryRun: Boolean(dryRun),
        overrides: safeOverrides,
        startedAt: now,
        updatedAt: now,
        completedAt: null,
        status: 'running',
        pendingReboot: false,
        pendingRebootStepId: null,
        autopilotNotes: profile.autopilotNotes || DEFAULT_AUTOPILOT_NOTES,
        osdCloudNotes: profile.osdCloudNotes || DEFAULT_OSDCLOUD_NOTES,
        completedStepIds: [],
        failedStepIds: [],
        skippedStepIds: [],
        steps: planSteps.map((s) => ({
          id: s.id,
          name: s.name,
          kind: s.kind,
          description: s.description,
          dependsOn: [...s.dependsOn],
          idempotent: Boolean(s.idempotent),
          rebootPossible: Boolean(s.rebootPossible),
          optional: Boolean(s.optional),
          verifyKind: s.verifyKind,
          actionId: s.actionId,
          params: s.params,
          rollbackNote: s.rollbackNote,
          plannedSummary: s.plannedSummary,
          status: s.skipped ? 'skipped' : 'pending',
          skipReason: s.skipReason || null,
          attempts: 0,
          verified: false,
          verification: null,
          restartRequired: false,
          summary: s.skipped ? (s.skipReason || 'Skipped optional step.') : '',
          error: null,
          startedAt: null,
          completedAt: null,
          durationMs: 0,
        })),
        reportPaths: null,
        assetLinked: false,
      };
      this._recomputeRunStepLists(run);
      this._saveRun(run);
      this._log('INFO', `Started provisioning run "${run.runId}" (${run.profileId} v${run.profileVersion})`);
    }

    const stepMap = new Map(run.steps.map((s) => [s.id, s]));
    const total = Math.max(1, run.steps.length);

    for (let i = 0; i < run.steps.length; i++) {
      const step = run.steps[i];
      if (step.status === 'completed' || step.status === 'skipped') {
        continue;
      }

      // Runtime defense-in-depth gate for domain_join even on resumed runs
      if (
        step.kind === 'domain_join'
        && !(run.overrides && run.overrides.enableDomainJoin === true && run.overrides.credentialsProvided === true)
      ) {
        step.status = 'skipped';
        step.skipReason = 'Domain join skipped: requires explicit opt-in and credentials confirmation.';
        step.summary = step.skipReason;
        step.completedAt = new Date().toISOString();
        this._recomputeRunStepLists(run);
        this._saveRun(run);
        continue;
      }

      // Check dependencies (skipped optional dependencies count as satisfied)
      let unmetDep = null;
      for (const depId of step.dependsOn || []) {
        const dep = stepMap.get(depId);
        if (!dep || (dep.status !== 'completed' && dep.status !== 'skipped')) {
          unmetDep = { depId, status: dep ? dep.status : 'missing' };
          break;
        }
      }

      if (unmetDep) {
        step.status = 'blocked';
        step.verified = false;
        step.error = `Blocked by unmet dependency "${unmetDep.depId}" (${unmetDep.status}).`;
        step.summary = step.error;
        step.completedAt = new Date().toISOString();
        this._recomputeRunStepLists(run);
        this._saveRun(run);
        this._emitProgress({
          runId: run.runId,
          stepId: step.id,
          status: 'blocked',
          percent: Math.round(((i + 1) / total) * 95),
          text: `Blocked: ${step.name} (${unmetDep.depId} is ${unmetDep.status})`,
        });
        continue;
      }

      const stepStartMs = Date.now();
      step.startedAt = new Date().toISOString();
      step.status = 'running';
      step.error = null;
      this._saveRun(run);

      const percentStart = Math.round((i / total) * 95);
      this._emitProgress({
        runId: run.runId,
        stepId: step.id,
        status: 'running',
        percent: percentStart,
        text: `Running ${step.name} (${i + 1}/${total})`,
      });

      let succeeded = false;
      let lastResult = null;
      let lastError = '';

      for (let tryNum = 0; tryNum <= retries; tryNum++) {
        step.attempts = (step.attempts || 0) + 1;
        const ctx = {
          runId: run.runId,
          profileId: run.profileId,
          profileVersion: run.profileVersion,
          machine: run.machine,
          overrides: run.overrides,
          dryRun: Boolean(run.dryRun),
          attempt: tryNum + 1,
          totalAttemptsAllowed: retries + 1,
        };
        try {
          const execFn = this.stepExecutor
            ? this.stepExecutor
            : (st, c) => this._defaultExecuteStep(st, c);
          lastResult = await execFn(cloneJson(step), ctx);
          const normStatus = String((lastResult && lastResult.status) || 'ok').toLowerCase();
          if (normStatus === 'fail' || normStatus === 'error' || normStatus === 'needs_admin') {
            lastError = redactSensitiveText(
              (lastResult && (lastResult.error || lastResult.summary))
              || `Step returned status "${normStatus}".`
            );
          } else {
            succeeded = true;
            lastError = '';
            break;
          }
        } catch (err) {
          lastError = redactSensitiveText((err && err.message) || String(err));
          lastResult = { status: 'error', summary: lastError };
        }
      }

      step.durationMs = Math.max(0, Date.now() - stepStartMs);
      step.completedAt = new Date().toISOString();

      if (succeeded) {
        const verification = this._verifyStepResult(step, lastResult || { status: 'ok' });
        step.status = 'completed';
        step.verified = Boolean(verification.ok);
        step.verification = redactObject(verification);
        step.restartRequired = Boolean(lastResult && lastResult.restartRequired === true);
        step.summary = redactSensitiveText(
          (lastResult && lastResult.summary) || step.plannedSummary || `Completed ${step.name}.`
        );
        step.error = null;
      } else {
        step.status = 'failed';
        step.verified = false;
        step.verification = {
          ok: false,
          verifyKind: step.verifyKind || step.kind,
          note: lastError || 'Step execution failed.',
        };
        step.restartRequired = false;
        step.error = lastError || 'Step execution failed.';
        step.summary = redactSensitiveText((lastResult && lastResult.summary) || step.error);
      }

      this._recomputeRunStepLists(run);

      if (step.status === 'completed' && step.restartRequired) {
        run.pendingReboot = true;
        run.pendingRebootStepId = step.id;
        run.status = 'paused_reboot';
        this._saveRun(run);
        this._emitProgress({
          runId: run.runId,
          stepId: step.id,
          status: 'paused_reboot',
          percent: Math.round(((i + 1) / total) * 95),
          text: `Paused after ${step.name}: reboot required before resuming.`,
        });
        return redactObject(cloneJson(run));
      }

      this._saveRun(run);
      this._emitProgress({
        runId: run.runId,
        stepId: step.id,
        status: step.status,
        percent: Math.round(((i + 1) / total) * 95),
        text: `${step.status === 'completed' ? 'Completed' : 'Failed'}: ${step.name} (${i + 1}/${total})`,
      });

      const hasMorePending = run.steps.slice(i + 1).some((s) => s.status !== 'completed' && s.status !== 'skipped');
      if (stopAfterStepId && step.id === stopAfterStepId && hasMorePending) {
        run.status = 'paused';
        this._recomputeRunStepLists(run);
        this._saveRun(run);
        this._emitProgress({
          runId: run.runId,
          stepId: step.id,
          status: 'paused',
          percent: Math.round(((i + 1) / total) * 95),
          text: `Paused after step "${step.id}". Resume to finish remaining steps.`,
        });
        return redactObject(cloneJson(run));
      }
    }

    const hasFailures = run.steps.some((s) => s.status === 'failed' || s.status === 'blocked');
    run.status = hasFailures ? 'failed' : 'completed';
    run.pendingReboot = false;
    run.pendingRebootStepId = null;
    if (!hasFailures) {
      run.completedAt = new Date().toISOString();
    }
    this._recomputeRunStepLists(run);
    this._saveRun(run);

    if (!hasFailures) {
      try {
        const exported = this.exportReport(run.runId);
        run.reportPaths = { jsonPath: exported.jsonPath, htmlPath: exported.htmlPath };
        if (this.engine.assets && typeof this.engine.assets.linkReportToAsset === 'function') {
          let targetMachineId = overrides && overrides.machineId ? String(overrides.machineId).trim() : '';
          if (!targetMachineId && typeof this.engine.assets.listAssets === 'function') {
            const pcName = String((run.machine && run.machine.hostname) || '').toLowerCase();
            const match = this.engine.assets.listAssets().find((a) => String(a.computerName || '').toLowerCase() === pcName);
            if (match && match.machineId) targetMachineId = match.machineId;
          }
          if (targetMachineId) {
            await this.engine.assets.linkReportToAsset(targetMachineId, {
              kind: 'provisioning',
              path: exported.jsonPath,
              label: `Provisioning ${run.profileId} v${run.profileVersion} (${run.runId})`,
              timestamp: new Date().toISOString(),
            });
            run.assetLinked = true;
          }
        }
        this._saveRun(run);
      } catch (err) {
        this._log('WARN', `Post-run report export/link warning for "${run.runId}": ${err.message}`);
      }
    }

    this._emitProgress({
      runId: run.runId,
      status: run.status,
      percent: 100,
      text: hasFailures
        ? `Provisioning finished with ${run.failedStepIds.length} failed/blocked step(s).`
        : `Provisioning completed cleanly (${run.completedStepIds.length} completed, ${run.skippedStepIds.length} skipped).`,
    });

    return redactObject(cloneJson(run));
  }

  exportReport(runId) {
    const run = this.getRun(runId);
    const safeProfile = sanitizeSafeSegment(run.profileId, 'profile');
    const safePc = sanitizeSafeSegment((run.machine && run.machine.pcName) || os.hostname() || 'PC', 'PC');
    const stamp = formatFileTimestamp(new Date());
    const baseName = `provisioning_${safeProfile}_${safePc}_${stamp}`;
    const reportsDir = path.join(this.writableRoot, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });

    const jsonPath = path.join(reportsDir, `${baseName}.json`);
    const htmlPath = path.join(reportsDir, `${baseName}.html`);
    const generatedAt = new Date().toISOString();

    const reportPayload = redactObject({
      schemaVersion: 1,
      reportType: 'provisioning',
      generatedAt,
      ...run,
    });

    fs.writeFileSync(jsonPath, `${JSON.stringify(reportPayload, null, 2)}\n`, 'utf8');
    fs.writeFileSync(htmlPath, buildProvisioningReportHtml(reportPayload), 'utf8');

    // Record latest exported report paths on persisted run
    try {
      const latest = this.getRun(run.runId);
      latest.reportPaths = { jsonPath, htmlPath };
      this._saveRun(latest);
    } catch (_) {}

    this._log('INFO', `Exported provisioning report ${baseName}.{json,html}`);
    return {
      ok: true,
      runId: run.runId,
      profileId: run.profileId,
      jsonPath,
      htmlPath,
      generatedAt,
    };
  }
}

module.exports = {
  ProvisioningEngine,
  validateProvisioningProfiles,
  computePlanSteps,
};
