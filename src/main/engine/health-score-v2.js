'use strict';

const fs = require('fs');
const path = require('path');
const { redactSensitiveText } = require('./security-utils');

const HEALTH_SCORE_V2_VERSION = '2.0.0';

const DEFAULT_V2_CONFIG = {
  schemaVersion: 1,
  formulaVersion: HEALTH_SCORE_V2_VERSION,
  categories: {
    hardware_storage: { weight: 20, label: 'Hardware & Storage' },
    windows_stability: { weight: 15, label: 'Windows Stability' },
    security: { weight: 20, label: 'Security' },
    network: { weight: 15, label: 'Network' },
    drivers: { weight: 10, label: 'Drivers' },
    applications: { weight: 10, label: 'Applications' },
    policy_compliance: { weight: 10, label: 'Policy Compliance' },
  },
  deductions: {
    warn: 5,
    fail: 12,
    critical: 18,
    brokenApp: 3,
    brokenAppCap: 10,
  },
  criticalPatterns: [
    {
      id: 'smart_health_critical',
      testIdRegex: '^st_smart$',
      summaryRegex: 'unhealthy|warning|fail|degrad|predict',
      statuses: ['warn', 'fail', 'error', 'critical'],
      reason: 'Disk SMART health reported unhealthy or degraded status',
    },
    {
      id: 'smart_generic_critical',
      summaryRegex: '\\bsmart\\b.*(unhealthy|warning|fail|degrad|predict)|\\bunhealthy\\b.*\\bdisk\\b',
      statuses: ['warn', 'fail', 'error', 'critical'],
      reason: 'Storage health indicates imminent failure risk',
    },
    {
      id: 'disk_space_critical',
      testIdRegex: '^st_space$',
      statuses: ['fail', 'error', 'critical'],
      reason: 'Drive free space is critically low (< 5% free)',
    },
    {
      id: 'disk_space_below_5pct',
      summaryRegex: 'below\\s+5%|\\b[0-4](?:\\.\\d+)?%\\s*free\\b',
      statuses: ['warn', 'fail', 'error', 'critical'],
      reason: 'Drive free space is below 5%',
    },
    {
      id: 'defender_disabled',
      testIdRegex: '^sec_defender$',
      summaryRegex: 'AV\\s*=\\s*False|RTP\\s*=\\s*False|\\bdisabled\\b|\\boff\\b',
      statuses: ['warn', 'fail', 'error', 'critical'],
      reason: 'Windows Defender or real-time protection is disabled',
    },
    {
      id: 'defender_generic_disabled',
      summaryRegex: '\\b(defender|antivirus)\\b.*\\b(disabled|off|inactive|false)\\b',
      statuses: ['warn', 'fail', 'error', 'critical'],
      reason: 'Antivirus protection appears disabled',
    },
    {
      id: 'bitlocker_disabled',
      testIdRegex: '^sec_bitlocker$',
      summaryRegex: '\\b(disabled|off|suspended|unprotected|unencrypted|fullydecrypted)\\b',
      statuses: ['ok', 'warn', 'fail', 'error', 'critical'],
      reason: 'BitLocker disk encryption is disabled or unprotected',
    },
    {
      id: 'bitlocker_generic_disabled',
      summaryRegex: '\\bbitlocker\\b.*\\b(disabled|off|suspended|unprotected|unencrypted)\\b',
      statuses: ['warn', 'fail', 'error', 'critical'],
      reason: 'BitLocker encryption appears disabled or suspended',
    },
    {
      id: 'domain_trust_broken',
      testIdRegex: '^dom_trust$',
      statuses: ['fail', 'error', 'critical'],
      reason: 'Active Directory domain trust / secure channel is broken',
    },
    {
      id: 'domain_trust_generic_broken',
      summaryRegex: '(domain\\s+trust|secure\\s+channel).*\\b(broken|fail|error|lost|invalid)\\b',
      statuses: ['warn', 'fail', 'error', 'critical'],
      reason: 'Domain trust relationship failed verification',
    },
    {
      id: 'bsod_bugcheck_fail',
      testIdRegex: '^evt_bsod$',
      statuses: ['fail', 'error', 'critical'],
      reason: 'Repeated BSOD / BugCheck / unexpected shutdown events detected',
    },
    {
      id: 'bsod_bugcheck_generic',
      summaryRegex: '\\b(bsod|bugcheck|stop\\s+code)\\b|\\bwer1001\\s*:\\s*[1-9]\\d*',
      statuses: ['warn', 'fail', 'error', 'critical'],
      reason: 'BSOD or BugCheck crash event detected',
    },
  ],
  categoryMapping: {
    byTestIdPrefix: {
      hw_: 'hardware_storage',
      st_: 'hardware_storage',
      mem_: 'hardware_storage',
      per_: 'hardware_storage',
      win_: 'windows_stability',
      evt_: 'windows_stability',
      start_: 'windows_stability',
      svc_: 'windows_stability',
      sec_: 'security',
      net_: 'network',
      drv_: 'drivers',
      app_: 'applications',
      lab_: 'policy_compliance',
      dom_: 'policy_compliance',
      pol_: 'policy_compliance',
      gpo_: 'policy_compliance',
      cln_: 'policy_compliance',
      cleanup_: 'policy_compliance',
    },
    byCategory: {
      hardware: 'hardware_storage',
      storage: 'hardware_storage',
      memory: 'hardware_storage',
      peripherals: 'hardware_storage',
      windows: 'windows_stability',
      events: 'windows_stability',
      startup: 'windows_stability',
      services: 'windows_stability',
      security: 'security',
      network: 'network',
      drivers: 'drivers',
      applications: 'applications',
      apps: 'applications',
      lab: 'policy_compliance',
      domain: 'policy_compliance',
      policy: 'policy_compliance',
      compliance: 'policy_compliance',
      cleanup: 'policy_compliance',
    },
  },
};

const UNKNOWN_STATUSES = new Set([
  '',
  'unsupported',
  'skipped',
  'unknown',
  'needs_admin',
  'not_applicable',
  'n/a',
]);

const PASS_STATUSES = new Set(['ok', 'pass', 'passed']);
const WARN_STATUSES = new Set(['warn', 'warning']);
const FAIL_STATUSES = new Set(['fail', 'failed', 'error']);

function cloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function normalizeConfig(raw) {
  const base = cloneJson(DEFAULT_V2_CONFIG);
  if (!raw || typeof raw !== 'object') return base;

  const categories = {};
  if (raw.categories && typeof raw.categories === 'object' && !Array.isArray(raw.categories)) {
    let totalWeight = 0;
    for (const key of Object.keys(raw.categories)) {
      const def = raw.categories[key];
      const weight = Number(def && def.weight);
      if (Number.isFinite(weight) && weight > 0) {
        categories[key] = {
          weight,
          label: (def && typeof def.label === 'string' && def.label.trim()) ? def.label.trim() : key,
        };
        totalWeight += weight;
      }
    }
    if (Object.keys(categories).length > 0 && totalWeight > 0) {
      base.categories = categories;
    }
  }

  if (typeof raw.formulaVersion === 'string' && raw.formulaVersion.trim()) {
    base.formulaVersion = raw.formulaVersion.trim();
  }

  if (raw.deductions && typeof raw.deductions === 'object') {
    for (const key of ['warn', 'fail', 'critical', 'brokenApp', 'brokenAppCap']) {
      const val = Number(raw.deductions[key]);
      if (Number.isFinite(val) && val >= 0) {
        base.deductions[key] = val;
      }
    }
  }

  if (Array.isArray(raw.criticalPatterns)) {
    base.criticalPatterns = raw.criticalPatterns.filter((r) => r && typeof r === 'object');
  }

  if (raw.categoryMapping && typeof raw.categoryMapping === 'object') {
    if (raw.categoryMapping.byTestIdPrefix && typeof raw.categoryMapping.byTestIdPrefix === 'object') {
      base.categoryMapping.byTestIdPrefix = { ...raw.categoryMapping.byTestIdPrefix };
    }
    if (raw.categoryMapping.byCategory && typeof raw.categoryMapping.byCategory === 'object') {
      base.categoryMapping.byCategory = { ...raw.categoryMapping.byCategory };
    }
  }

  return base;
}

function loadHealthScoreV2Config(rootDir) {
  try {
    if (!rootDir || typeof rootDir !== 'string') {
      return cloneJson(DEFAULT_V2_CONFIG);
    }
    const cfgPath = path.join(rootDir, 'catalog', 'health_score_v2.json');
    if (!fs.existsSync(cfgPath)) {
      return cloneJson(DEFAULT_V2_CONFIG);
    }
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return normalizeConfig(parsed);
  } catch (_) {
    return cloneJson(DEFAULT_V2_CONFIG);
  }
}

function resolveCategory(test, config) {
  const validKeys = config.categories;
  const mapping = config.categoryMapping || {};
  const byPrefix = mapping.byTestIdPrefix || {};
  const byCat = mapping.byCategory || {};

  const testId = String((test && test.id) || '').trim().toLowerCase();
  if (testId) {
    const prefixes = Object.keys(byPrefix).sort((a, b) => b.length - a.length);
    for (const prefix of prefixes) {
      if (testId.startsWith(prefix.toLowerCase())) {
        const mapped = byPrefix[prefix];
        if (mapped && Object.prototype.hasOwnProperty.call(validKeys, mapped)) {
          return mapped;
        }
      }
    }
  }

  const rawCat = String((test && test.category) || '').trim().toLowerCase();
  if (rawCat) {
    if (Object.prototype.hasOwnProperty.call(validKeys, rawCat)) {
      return rawCat;
    }
    if (Object.prototype.hasOwnProperty.call(byCat, rawCat)) {
      const mapped = byCat[rawCat];
      if (mapped && Object.prototype.hasOwnProperty.call(validKeys, mapped)) {
        return mapped;
      }
    }
  }

  if (Object.prototype.hasOwnProperty.call(validKeys, 'windows_stability')) {
    return 'windows_stability';
  }
  return Object.keys(validKeys)[0];
}

function compileRegex(pattern) {
  if (typeof pattern !== 'string' || !pattern) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch (_) {
    return null;
  }
}

function findCriticalMatch(test, status, config) {
  const rules = Array.isArray(config.criticalPatterns) ? config.criticalPatterns : [];
  const testId = String((test && test.id) || '').trim();
  const summary = String((test && test.summary) || '').trim();
  const messages = (test && Array.isArray(test.messages))
    ? test.messages.map((m) => String(m || '')).join(' ')
    : '';
  const combinedText = `${summary} ${messages}`.trim();

  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    const allowedStatuses = Array.isArray(rule.statuses)
      ? rule.statuses.map((s) => String(s || '').trim().toLowerCase())
      : ['warn', 'fail', 'error', 'critical'];
    if (!allowedStatuses.includes(status)) continue;

    const idRe = compileRegex(rule.testIdRegex);
    const sumRe = compileRegex(rule.summaryRegex);
    if (!idRe && !sumRe) continue;

    if (idRe && !idRe.test(testId)) continue;
    if (sumRe && !sumRe.test(combinedText)) continue;

    return {
      ruleId: String(rule.id || 'critical_rule'),
      reason: String(rule.reason || 'Matched critical finding rule'),
    };
  }
  return null;
}

function computeTrend({ score, hasEvaluated, previousScore, previousTests, currentTests }) {
  const hasPrev = typeof previousScore === 'number' && Number.isFinite(previousScore);
  const delta = (hasPrev && hasEvaluated) ? Math.round(score - previousScore) : null;

  let direction = 'baseline';
  if (hasPrev && hasEvaluated) {
    if (delta > 0) direction = 'improved';
    else if (delta < 0) direction = 'regressed';
    else direction = 'unchanged';
  }

  const newlyFailed = [];
  const resolved = [];
  const prevList = Array.isArray(previousTests) ? previousTests : [];
  const currList = Array.isArray(currentTests) ? currentTests : [];

  if (prevList.length > 0 && currList.length > 0) {
    const prevById = new Map();
    for (const pt of prevList) {
      if (pt && typeof pt.id === 'string' && pt.id.trim()) {
        prevById.set(pt.id.trim(), pt);
      }
    }

    const isFailing = (st) => FAIL_STATUSES.has(st) || st === 'critical';
    for (const ct of currList) {
      if (!ct || typeof ct.id !== 'string' || !ct.id.trim()) continue;
      const id = ct.id.trim();
      const prev = prevById.get(id);
      if (!prev) continue;

      const prevSt = String(prev.status || '').trim().toLowerCase();
      const currSt = String(ct.status || '').trim().toLowerCase();
      if (UNKNOWN_STATUSES.has(prevSt) || UNKNOWN_STATUSES.has(currSt)) continue;

      if (!isFailing(prevSt) && isFailing(currSt)) {
        newlyFailed.push({
          testId: id,
          name: String(ct.name || prev.name || id),
          previousStatus: prevSt,
          currentStatus: currSt,
          summary: redactSensitiveText(String(ct.summary || '')),
        });
      } else if (isFailing(prevSt) && PASS_STATUSES.has(currSt)) {
        resolved.push({
          testId: id,
          name: String(ct.name || prev.name || id),
          previousStatus: prevSt,
          currentStatus: currSt,
          summary: redactSensitiveText(String(ct.summary || '')),
        });
      }
    }
  }

  return {
    previousScore: hasPrev ? Math.round(previousScore) : null,
    delta,
    direction,
    newlyFailed,
    resolved,
  };
}

function computeHealthScoreV2({
  tests = [],
  brokenAppsCount = 0,
  appsChecked = false,
  cleanupTasks = [],
  previousScore = null,
  previousTests = [],
  config = null,
} = {}) {
  const cfg = normalizeConfig(config);
  const ded = cfg.deductions;
  const safeTests = Array.isArray(tests) ? tests : [];
  const safeCleanup = Array.isArray(cleanupTasks) ? cleanupTasks : [];

  const categories = {};
  for (const key of Object.keys(cfg.categories)) {
    const def = cfg.categories[key];
    categories[key] = {
      key,
      label: def.label,
      weight: def.weight,
      score: null,
      earnedWeight: 0,
      status: 'unknown',
      evaluatedCount: 0,
      passedCount: 0,
      warnCount: 0,
      failCount: 0,
      criticalCount: 0,
      unknownCount: 0,
      deductionPoints: 0,
    };
  }

  const deductions = [];
  const criticalFindings = [];
  const unknownChecks = [];

  for (const t of safeTests) {
    if (!t || typeof t !== 'object') continue;
    const catKey = resolveCategory(t, cfg);
    const cat = categories[catKey];
    const testId = String(t.id || '').trim() || 'unknown_test';
    const name = String(t.name || testId);
    const status = String(t.status || '').trim().toLowerCase();
    const summary = redactSensitiveText(String(t.summary || ''));
    const messages = Array.isArray(t.messages)
      ? t.messages.map((m) => redactSensitiveText(String(m || ''))).filter(Boolean)
      : [];
    const evidence = summary || messages[0] || status;

    if (UNKNOWN_STATUSES.has(status) || (!PASS_STATUSES.has(status) && !WARN_STATUSES.has(status) && !FAIL_STATUSES.has(status) && status !== 'critical')) {
      cat.unknownCount += 1;
      unknownChecks.push({
        category: catKey,
        testId,
        name,
        status: status || 'unknown',
        summary,
      });
      continue;
    }

    const critMatch = findCriticalMatch(t, status, cfg);
    const isPass = PASS_STATUSES.has(status);
    const isCriticalStatus = status === 'critical';

    cat.evaluatedCount += 1;

    if (isPass) {
      cat.passedCount += 1;
      if (critMatch) {
        criticalFindings.push({
          category: catKey,
          testId,
          name,
          status,
          summary,
          reason: critMatch.reason,
        });
      }
      continue;
    }

    if (isCriticalStatus || critMatch) {
      const pts = ded.critical;
      cat.criticalCount += 1;
      cat.deductionPoints += pts;
      deductions.push({
        category: catKey,
        points: pts,
        testId,
        name,
        status,
        evidence,
      });
      criticalFindings.push({
        category: catKey,
        testId,
        name,
        status,
        summary,
        reason: critMatch ? critMatch.reason : 'Check reported critical status',
      });
      continue;
    }

    if (FAIL_STATUSES.has(status)) {
      const pts = ded.fail;
      cat.failCount += 1;
      cat.deductionPoints += pts;
      deductions.push({
        category: catKey,
        points: pts,
        testId,
        name,
        status,
        evidence,
      });
      continue;
    }

    if (WARN_STATUSES.has(status)) {
      const pts = ded.warn;
      cat.warnCount += 1;
      cat.deductionPoints += pts;
      deductions.push({
        category: catKey,
        points: pts,
        testId,
        name,
        status,
        evidence,
      });
    }
  }

  // Evaluate broken applications cleanly without fabricating a pass when inventory was not checked
  const brokenCount = Math.max(0, Math.floor(Number(brokenAppsCount) || 0));
  if (Object.prototype.hasOwnProperty.call(categories, 'applications') && (brokenCount > 0 || appsChecked)) {
    const appCat = categories.applications;
    appCat.evaluatedCount += 1;
    if (brokenCount > 0) {
      const appPts = Math.min(ded.brokenAppCap, brokenCount * ded.brokenApp);
      appCat.failCount += 1;
      appCat.deductionPoints += appPts;
      deductions.push({
        category: 'applications',
        points: appPts,
        testId: 'apps_health',
        name: 'Broken Applications',
        status: 'fail',
        evidence: `${brokenCount} broken application(s) detected`,
      });
    } else {
      appCat.passedCount += 1;
    }
  }

  // Evaluate persistent lab cleanup policy tasks if provided
  if (Object.prototype.hasOwnProperty.call(categories, 'policy_compliance')) {
    const polCat = categories.policy_compliance;
    for (const task of safeCleanup) {
      if (!task || typeof task !== 'object') continue;
      const uiState = String(task.uiState || '').trim().toUpperCase();
      const taskId = `cleanup_${String(task.id || 'task').trim()}`;
      const taskName = String(task.name || taskId);
      const lastRes = redactSensitiveText(String(task.lastResult || uiState));

      if (uiState === 'APPLIED PERMANENTLY') {
        polCat.evaluatedCount += 1;
        polCat.passedCount += 1;
      } else if (uiState === 'DRIFTED' || uiState === 'APPLIED (TEMPORARY)') {
        const pts = ded.warn;
        polCat.evaluatedCount += 1;
        polCat.warnCount += 1;
        polCat.deductionPoints += pts;
        deductions.push({
          category: 'policy_compliance',
          points: pts,
          testId: taskId,
          name: taskName,
          status: 'warn',
          evidence: lastRes,
        });
      } else if (uiState === 'CANNOT CHECK' || uiState === 'INPUT MISSING') {
        polCat.unknownCount += 1;
        unknownChecks.push({
          category: 'policy_compliance',
          testId: taskId,
          name: taskName,
          status: uiState === 'CANNOT CHECK' ? 'needs_admin' : 'unknown',
          summary: lastRes,
        });
      }
    }
  }

  const unknownCategories = [];
  let evaluatedCategoryCount = 0;
  let evaluatedWeight = 0;
  let earnedWeight = 0;

  const categoryKeys = Object.keys(categories);
  for (const key of categoryKeys) {
    const cat = categories[key];
    if (cat.evaluatedCount === 0) {
      cat.score = null;
      cat.earnedWeight = 0;
      cat.status = 'unknown';
      unknownCategories.push(key);
      continue;
    }

    evaluatedCategoryCount += 1;
    cat.score = Math.max(0, Math.min(100, Math.round(100 - cat.deductionPoints)));
    cat.earnedWeight = Number(((cat.score / 100) * cat.weight).toFixed(2));
    evaluatedWeight += cat.weight;
    earnedWeight += cat.earnedWeight;

    if (cat.criticalCount > 0) cat.status = 'critical';
    else if (cat.failCount > 0) cat.status = 'fail';
    else if (cat.warnCount > 0) cat.status = 'warn';
    else cat.status = 'ok';
  }

  const totalCatCount = categoryKeys.length;
  const completenessPct = totalCatCount > 0
    ? Math.round((evaluatedCategoryCount / totalCatCount) * 100)
    : 0;
  const incomplete = unknownCategories.length > 0 || unknownChecks.length > 0;
  const rawWeightedScore = Number(earnedWeight.toFixed(2));
  const score = evaluatedWeight > 0
    ? Math.max(0, Math.min(100, Math.round((earnedWeight / evaluatedWeight) * 100)))
    : 0;

  let grade = 'UNKNOWN';
  if (evaluatedWeight > 0) {
    if (score >= 85) grade = 'GOOD';
    else if (score >= 60) grade = 'FAIR';
    else grade = 'POOR';
  }

  const trend = computeTrend({
    score,
    hasEvaluated: evaluatedWeight > 0,
    previousScore,
    previousTests,
    currentTests: safeTests,
  });

  return {
    formulaVersion: cfg.formulaVersion,
    score,
    rawWeightedScore,
    earnedWeight: Number(earnedWeight.toFixed(2)),
    evaluatedWeight,
    grade,
    categories,
    deductions,
    criticalFindings,
    unknownChecks,
    unknownCategories,
    completenessPct,
    incomplete,
    trend,
    evaluatedAt: new Date().toISOString(),
  };
}

module.exports = {
  HEALTH_SCORE_V2_VERSION,
  DEFAULT_V2_CONFIG,
  loadHealthScoreV2Config,
  computeHealthScoreV2,
};
