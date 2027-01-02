'use strict';

const HEALTH_SCORE_V2_VERSION = '2.0.0';

const DEFAULT_HEALTH_WEIGHTS = Object.freeze({
  hardware_storage: 20,
  windows_stability: 20,
  security: 20,
  network: 15,
  drivers: 10,
  applications: 10,
  policy_compliance: 5,
});

const CATEGORY_LABELS = Object.freeze({
  hardware_storage: 'Hardware & Storage',
  windows_stability: 'Windows Stability',
  security: 'Security',
  network: 'Network',
  drivers: 'Drivers',
  applications: 'Applications',
  policy_compliance: 'Policy Compliance',
});

function mapTestCategoryToBucket(category) {
  const c = String(category || '').toLowerCase();
  if (c.includes('hardware') || c.includes('storage') || c.includes('memory')) return 'hardware_storage';
  if (c.includes('security') || c.includes('domain')) return 'security';
  if (c.includes('network')) return 'network';
  if (c.includes('driver') || c.includes('gpu') || c.includes('peripheral')) return 'drivers';
  if (c.includes('lab') || c.includes('policy')) return 'policy_compliance';
  if (c.includes('app')) return 'applications';
  return 'windows_stability';
}

function normalizeWeights(customWeights) {
  if (!customWeights || typeof customWeights !== 'object') {
    return { ...DEFAULT_HEALTH_WEIGHTS };
  }
  const merged = {};
  for (const key of Object.keys(DEFAULT_HEALTH_WEIGHTS)) {
    const val = Number(customWeights[key]);
    merged[key] = Number.isFinite(val) && val > 0 ? val : DEFAULT_HEALTH_WEIGHTS[key];
  }
  return merged;
}

function computeHealthScoreV2({ tests = [], apps = [], cleanup = [], weights = null } = {}) {
  const w = normalizeWeights(weights);
  const categories = {};
  for (const key of Object.keys(DEFAULT_HEALTH_WEIGHTS)) {
    categories[key] = {
      id: key,
      label: CATEGORY_LABELS[key],
      weight: w[key],
      score: w[key],
      deducted: 0,
      checkCount: 0,
      unknownCount: 0,
      failCount: 0,
      warnCount: 0,
      covered: false,
      status: 'unknown',
    };
  }

  const deductions = [];
  const criticalIssues = [];

  for (const t of Array.isArray(tests) ? tests : []) {
    if (!t || typeof t !== 'object') continue;
    const bucket = mapTestCategoryToBucket(t.category);
    const cat = categories[bucket];
    const st = String(t.status || 'unknown').toLowerCase();
    cat.checkCount++;

    if (st === 'ok') {
      cat.covered = true;
    } else if (st === 'warn') {
      cat.covered = true;
      cat.warnCount++;
      const pts = Math.min(cat.score, Math.max(1, Math.round(cat.weight * 0.25)));
      cat.score -= pts;
      cat.deducted += pts;
      deductions.push({
        category: bucket,
        testId: t.id || 'unknown',
        points: pts,
        reason: `${t.name || t.id}: warning`,
        evidence: String(t.summary || ''),
      });
    } else if (st === 'fail' || st === 'error') {
      cat.covered = true;
      cat.failCount++;
      const pts = Math.min(cat.score, Math.max(2, Math.round(cat.weight * 0.6)));
      cat.score -= pts;
      cat.deducted += pts;
      const issue = {
        category: bucket,
        testId: t.id || 'unknown',
        points: pts,
        reason: `${t.name || t.id}: failed`,
        evidence: String(t.summary || ''),
      };
      deductions.push(issue);
      criticalIssues.push({ severity: 'critical', ...issue });
    } else {
      // unknown, unsupported, needs_admin NEVER count as passes
      cat.unknownCount++;
    }
  }

  if (Array.isArray(apps) && apps.length > 0) {
    const cat = categories.applications;
    cat.covered = true;
    cat.checkCount += apps.length;
    const broken = apps.filter((a) => a && a.health === 'BROKEN');
    const warning = apps.filter((a) => a && a.health === 'WARNING');
    for (const a of broken) {
      cat.failCount++;
      const pts = Math.min(cat.score, Math.max(2, Math.round(cat.weight * 0.35)));
      cat.score -= pts;
      cat.deducted += pts;
      const issue = {
        category: 'applications',
        testId: `app:${a.name || 'unknown'}`,
        points: pts,
        reason: `Broken application: ${a.name || 'unknown'}`,
        evidence: `Health=BROKEN (${a.version || 'unknown version'})`,
      };
      deductions.push(issue);
      criticalIssues.push({ severity: 'critical', ...issue });
    }
    for (const a of warning) {
      cat.warnCount++;
      const pts = Math.min(cat.score, 1);
      cat.score -= pts;
      cat.deducted += pts;
      deductions.push({
        category: 'applications',
        testId: `app:${a.name || 'unknown'}`,
        points: pts,
        reason: `Warning application: ${a.name || 'unknown'}`,
        evidence: `Health=WARNING`,
      });
    }
  }

  if (Array.isArray(cleanup) && cleanup.length > 0) {
    const cat = categories.policy_compliance;
    cat.covered = true;
    cat.checkCount += cleanup.length;
    const drifted = cleanup.filter((c) => c && (c.uiState === 'DRIFTED' || c.uiState === 'NOT APPLIED'));
    for (const d of drifted) {
      cat.warnCount++;
      const pts = Math.min(cat.score, 1);
      cat.score -= pts;
      cat.deducted += pts;
      deductions.push({
        category: 'policy_compliance',
        testId: `policy:${d.id || d.name || 'task'}`,
        points: pts,
        reason: `Policy drift: ${d.name || d.id}`,
        evidence: `State=${d.uiState}`,
      });
    }
  }

  const allKeys = Object.keys(categories);
  const coveredCategories = [];
  const missingCategories = [];
  let coveredWeight = 0;
  let totalWeight = 0;
  let earnedScore = 0;

  for (const key of allKeys) {
    const c = categories[key];
    totalWeight += c.weight;
    if (c.covered) {
      coveredCategories.push(key);
      coveredWeight += c.weight;
      earnedScore += c.score;
      c.status = c.failCount > 0 ? 'fail' : (c.warnCount > 0 ? 'warn' : 'ok');
    } else {
      missingCategories.push(key);
      c.status = 'unknown';
    }
  }

  const coveragePct = totalWeight > 0 ? Math.round((coveredWeight / totalWeight) * 100) : 0;
  const incomplete = missingCategories.length > 0 || Object.values(categories).some((c) => c.unknownCount > 0);
  const overallScore = coveredWeight > 0 ? Math.max(0, Math.min(100, Math.round((earnedScore / coveredWeight) * 100))) : null;

  return {
    formulaVersion: HEALTH_SCORE_V2_VERSION,
    score: overallScore,
    weights: w,
    categories,
    coveredCategories,
    missingCategories,
    coveragePct,
    incomplete,
    criticalIssues,
    deductions,
    computedAt: new Date().toISOString(),
  };
}

function compareHealthScans(current, previous) {
  if (!current || !previous) {
    return { delta: null, categoryDeltas: {}, newIssues: [], resolvedIssues: [] };
  }
  const delta = (typeof current.score === 'number' && typeof previous.score === 'number')
    ? current.score - previous.score
    : null;
  const categoryDeltas = {};
  for (const key of Object.keys(DEFAULT_HEALTH_WEIGHTS)) {
    const curS = current.categories && current.categories[key] ? current.categories[key].score : null;
    const prevS = previous.categories && previous.categories[key] ? previous.categories[key].score : null;
    categoryDeltas[key] = (typeof curS === 'number' && typeof prevS === 'number') ? curS - prevS : null;
  }
  const curIds = new Set((current.deductions || []).map((d) => d.testId));
  const prevIds = new Set((previous.deductions || []).map((d) => d.testId));
  const newIssues = (current.deductions || []).filter((d) => !prevIds.has(d.testId));
  const resolvedIssues = (previous.deductions || []).filter((d) => !curIds.has(d.testId));

  return { delta, categoryDeltas, newIssues, resolvedIssues };
}

module.exports = {
  HEALTH_SCORE_V2_VERSION,
  DEFAULT_HEALTH_WEIGHTS,
  CATEGORY_LABELS,
  computeHealthScoreV2,
  compareHealthScans,
};
