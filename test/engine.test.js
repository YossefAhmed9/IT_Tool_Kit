const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  ToolkitEngine,
  computeHealthScore,
  computeCleanupUiState,
  matchCatalogApp,
  escapeHtml,
  buildReportHtml,
} = require('../src/main/engine');
const { writeIntegrityManifest } = require('../tools/generate_integrity');

function createTempToolkit() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-test-'));
  fs.mkdirSync(path.join(dir, 'catalog'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'config', 'state'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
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

test('computeCleanupUiState covers all 6 states from spec', () => {
  assert.equal(computeCleanupUiState({ scriptMissing: true }), 'INPUT MISSING');
  assert.equal(computeCleanupUiState({ status: 'needs_admin' }), 'CANNOT CHECK');
  assert.equal(computeCleanupUiState({ status: 'ok', data: { appliedNow: false, persistence: { registered: false, intact: false } } }), 'NOT APPLIED');
  assert.equal(computeCleanupUiState({ status: 'ok', data: { appliedNow: true, persistence: { registered: false, intact: false } } }), 'APPLIED (TEMPORARY)');
  assert.equal(computeCleanupUiState({ status: 'ok', data: { appliedNow: true, persistence: { registered: true, intact: true } } }), 'APPLIED PERMANENTLY');
  assert.equal(computeCleanupUiState({ status: 'ok', data: { appliedNow: false, persistence: { registered: true, intact: true } } }), 'DRIFTED');
  assert.equal(computeCleanupUiState({ status: 'ok', data: { appliedNow: true, persistence: { registered: true, intact: false } } }), 'DRIFTED');
});

test('matchCatalogApp matches by wingetId, registry glob, and exe path', () => {
  const catalog = [
    { id: 'sevenzip', detect: { wingetId: '7zip.7zip', registryDisplayName: '7-Zip*', exePaths: ['C:\\Program Files\\7-Zip\\7z.exe'] } },
    { id: 'vscode', detect: { wingetId: 'Microsoft.VisualStudioCode', registryDisplayName: 'Microsoft Visual Studio Code*', exePaths: ['%LOCALAPPDATA%\\Programs\\Microsoft VS Code\\Code.exe'] } },
    { id: 'git', detect: { wingetId: 'Git.Git', registryDisplayName: 'Git', exePaths: ['C:\\Program Files\\Git\\cmd\\git.exe'] } },
  ];

  assert.equal(matchCatalogApp({ name: 'Some 7z', wingetId: '7zip.7zip' }, catalog)?.id, 'sevenzip');
  assert.equal(matchCatalogApp({ name: 'Microsoft Visual Studio Code (User)', wingetId: '' }, catalog)?.id, 'vscode');
  assert.equal(matchCatalogApp({ name: 'Git SCM', displayIcon: 'C:\\Program Files\\Git\\cmd\\git.exe,0' }, catalog)?.id, 'git');
  assert.equal(matchCatalogApp({ name: 'Unrelated App', wingetId: 'Foo.Bar' }, catalog), null);
});

test('loadCatalog validates valid, malformed, duplicate ids, and unknown preset refs', () => {
  const dir = createTempToolkit();
  try {
    fs.writeFileSync(path.join(dir, 'catalog', 'apps.json'), JSON.stringify({
      schemaVersion: 1,
      apps: [{ id: 'app_one', name: 'App One', category: 'Utilities', description: 'Test app', needsAdmin: false, requires: [], installers: [] }],
    }));
    fs.writeFileSync(path.join(dir, 'catalog', 'presets.json'), JSON.stringify({
      presets: [{ id: 'p1', name: 'Preset 1', apps: ['app_one'] }],
    }));
    fs.writeFileSync(path.join(dir, 'catalog', 'actions.json'), JSON.stringify({
      schemaVersion: 1,
      actions: [],
    }));

    const engine = makeEngine(dir);
    let cat = engine.loadCatalog();
    assert.deepEqual(cat.errors, {});
    assert.equal(cat.apps.length, 1);
    assert.equal(cat.presets.length, 1);

    // Unknown preset ref
    fs.writeFileSync(path.join(dir, 'catalog', 'presets.json'), JSON.stringify({
      presets: [{ id: 'p_bad', name: 'Bad Preset', apps: ['does_not_exist'] }],
    }));
    cat = engine.loadCatalog();
    assert.ok(cat.errors['presets.json'].includes('does_not_exist'));

    // Duplicate app ID
    fs.writeFileSync(path.join(dir, 'catalog', 'apps.json'), JSON.stringify({
      schemaVersion: 1,
      apps: [
        { id: 'dup', name: 'A', category: 'Utilities' },
        { id: 'dup', name: 'B', category: 'Utilities' },
      ],
    }));
    cat = engine.loadCatalog();
    assert.ok(cat.errors['apps.json'].includes('Duplicate app id'));

    // Malformed JSON
    fs.writeFileSync(path.join(dir, 'catalog', 'apps.json'), '{not valid json');
    cat = engine.loadCatalog();
    assert.ok(cat.errors['apps.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('saveUserPreset persists and sha256File matches Node crypto', () => {
  const dir = createTempToolkit();
  try {
    const engine = makeEngine(dir);
    const saved = engine.saveUserPreset('Lab Room 101', ['sevenzip', 'vscode']);
    assert.equal(saved.name, 'Lab Room 101');
    assert.deepEqual(saved.apps, ['sevenzip', 'vscode']);

    const reloaded = JSON.parse(fs.readFileSync(path.join(dir, 'config', 'user_presets.json'), 'utf8'));
    assert.equal(reloaded.presets.length, 1);
    assert.equal(reloaded.presets[0].name, 'Lab Room 101');

    const samplePath = path.join(dir, 'sample.bin');
    const content = Buffer.from('it-toolkit-hash-test');
    fs.writeFileSync(samplePath, content);
    const expected = crypto.createHash('sha256').update(content).digest('hex');
    assert.equal(engine.sha256File(samplePath), expected);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('escapeHtml and buildReportHtml include all 8 sections and escape HTML safely', () => {
  assert.equal(escapeHtml('<script>"a&b\'</script>'), '&lt;script&gt;&quot;a&amp;b&#39;&lt;/script&gt;');
  const html = buildReportHtml({
    toolkitVersion: '1.0.0',
    scanDate: '2026-12-20T12:00:00Z',
    lab: 'AI <Lab>',
    room: 'B204',
    technician: 'Alice & Bob',
    identity: { pcName: 'LAB-PC-01', osCaption: 'Windows 11 Pro', osBuild: '26100', partOfDomain: false, domainOrWorkgroup: 'WORKGROUP' },
    healthScore: 80,
    tests: [{ id: 'st_space', category: 'Storage', name: 'Disk Space', status: 'warn', summary: 'C: 12% free' }],
    apps: [{ name: 'Bad<App>', version: '1.0', publisher: 'Pub', source: 'REGISTRY', health: 'BROKEN' }],
    cleanup: [{ name: 'Campus wallpaper', uiState: 'APPLIED PERMANENTLY', managedBy: 'ITToolkit', lastResult: 'ok' }],
    actionsTaken: ['Installed 7-Zip'],
  }, 'LAB-PC-01');

  for (const heading of [
    'IT TOOLKIT REPORT',
    'Health Score',
    'System Identity',
    'Failed &amp; Warned Diagnostics',
    'Broken &amp; Warning Apps',
    'Lab Cleanup States',
    'Installed Apps',
    'Actions Taken',
  ]) {
    assert.ok(html.includes(heading), `Missing report section: ${heading}`);
  }
  assert.ok(html.includes('AI &lt;Lab&gt;'));
  assert.ok(html.includes('Alice &amp; Bob'));
  assert.ok(html.includes('Bad&lt;App&gt;'));
  assert.ok(!html.includes('Bad<App>'));
});

test('mergeReportsCsv merges 3 reports with exact spec columns', () => {
  const dir = createTempToolkit();
  try {
    const engine = makeEngine(dir);
    const reportsDir = path.join(dir, 'reports');
    const makeReport = (name, pc, score, fails, warns, broken, perm) => {
      const obj = {
        scanDate: '2026-12-20T12:00:00Z',
        lab: 'AI Lab',
        room: '101',
        identity: { pcName: pc, osBuild: '19045' },
        metrics: { diskCFreePct: 25, ramTotalGb: 16 },
        healthScore: score,
        tests: [
          ...Array.from({ length: fails }, () => ({ status: 'fail' })),
          ...Array.from({ length: warns }, () => ({ status: 'warn' })),
        ],
        apps: Array.from({ length: broken }, () => ({ health: 'BROKEN' })),
        cleanup: [
          ...Array.from({ length: perm }, () => ({ uiState: 'APPLIED PERMANENTLY' })),
          { uiState: 'NOT APPLIED' },
        ],
      };
      fs.writeFileSync(path.join(reportsDir, name), JSON.stringify(obj));
    };

    makeReport('r1.json', 'PC-1', computeHealthScore([{ status: 'fail' }], 1), 1, 0, 1, 5);
    makeReport('r2.json', 'PC-2', 95, 0, 1, 0, 6);
    makeReport('r3.json', 'PC-3', 70, 1, 2, 2, 3);

    const csvPath = engine.mergeReportsCsv(['r1.json', 'r2.json', 'r3.json']);
    const lines = fs.readFileSync(csvPath, 'utf8').trim().split(/\r?\n/);
    assert.equal(lines.length, 4);
    assert.equal(
      lines[0],
      'pc_name,scan_date,lab,room,os_build,health_score,disk_c_free_pct,ram_gb,failed_tests,warned_tests,broken_apps,cleanup_permanent,cleanup_total'
    );
    assert.ok(lines[1].startsWith('"PC-1"'));
    assert.ok(lines[2].startsWith('"PC-2"'));
    assert.ok(lines[3].startsWith('"PC-3"'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('installApps skips winget when offlineMode is true', async () => {
  const dir = createTempToolkit();
  try {
    fs.writeFileSync(path.join(dir, 'catalog', 'apps.json'), JSON.stringify({
      schemaVersion: 1,
      apps: [{
        id: 'testapp',
        name: 'Test App',
        category: 'Utilities',
        needsAdmin: false,
        requires: [],
        installers: [{ method: 'winget', wingetId: 'Test.App', scope: 'user' }],
        detect: { exePaths: [], registryDisplayName: null, wingetId: 'Test.App' },
      }],
    }));
    fs.writeFileSync(path.join(dir, 'catalog', 'presets.json'), JSON.stringify({ presets: [] }));
    writeIntegrityManifest(dir);

    const engine = makeEngine(dir);
    engine.saveSettings({ offlineMode: true });
    const sum = await engine.installApps(['testapp'], { isAdmin: false, internetUp: true, wingetAvailable: true });
    assert.equal(sum.done, 0);
    assert.equal(sum.failed, 1);
    assert.equal(sum.items[0].message, 'OFFLINE MODE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
