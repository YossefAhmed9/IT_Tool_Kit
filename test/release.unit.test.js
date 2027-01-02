'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ToolkitEngine } = require('../src/main/engine');
const { buildReleaseManifest, writeReleaseManifest } = require('../tools/generate_release_manifest');

const REPO_ROOT = path.resolve(__dirname, '..');

function walkPs1(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkPs1(full, out);
    else if (entry.isFile() && entry.name.endsWith('.ps1')) out.push(full);
  }
  return out;
}

test('all scripts/**/*.ps1 use LF line endings and avoid PS 7+-only syntax', () => {
  const files = walkPs1(path.join(REPO_ROOT, 'scripts'));
  assert.ok(files.length >= 90, `Expected >= 90 .ps1 scripts, got ${files.length}`);
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    const rel = path.relative(REPO_ROOT, f);
    assert.ok(!text.includes('\r\n'), `${rel} must use LF line endings`);
    const psOnly = text.replace(/@'[\s\S]*?'@/g, '');
    assert.ok(!/\bForEach-Object\s+-Parallel\b/i.test(psOnly), `${rel} uses PS7-only -Parallel`);
    assert.ok(!/\?\?/.test(psOnly), `${rel} uses PS7-only null-coalescing ??`);
  }
});

test('all catalog/*.json files parse cleanly and manifests pass validation', () => {
  const catalogDir = path.join(REPO_ROOT, 'catalog');
  for (const name of fs.readdirSync(catalogDir)) {
    if (!name.endsWith('.json')) continue;
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(catalogDir, name), 'utf8')), `${name} invalid JSON`);
  }

  const prevCwd = process.cwd();
  process.chdir(REPO_ROOT);
  try {
    const engine = new ToolkitEngine({ isPackaged: false, execPath: process.execPath, resourcesPath: REPO_ROOT });
    assert.deepEqual(engine.loadActions().errors, []);
    assert.deepEqual(engine.loadCatalog().errors, {});
    assert.deepEqual(engine.troubleshoot.loadWorkflows().errors, []);
    assert.equal(engine.provisioning.listProfiles().length, 6);
    assert.ok(engine.integrations.listIntegrations().length >= 10);
    assert.equal(engine.verifyIntegrity().ok, true);
  } finally {
    process.chdir(prevCwd);
  }
});

test('generate_release_manifest produces deterministic SHA-256 sums and required M10 docs exist', () => {
  const m1 = buildReleaseManifest(REPO_ROOT);
  const m2 = buildReleaseManifest(REPO_ROOT);
  assert.deepEqual(m1, m2);
  assert.ok(m1.integritySha256);
  assert.ok(Object.keys(m1.catalogHashes).length >= 8);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ittoolkit-rel-'));
  try {
    fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(tmp, 'package.json'));
    fs.copyFileSync(path.join(REPO_ROOT, 'integrity.json'), path.join(tmp, 'integrity.json'));
    fs.mkdirSync(path.join(tmp, 'catalog'), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, 'catalog', 'actions.json'), path.join(tmp, 'catalog', 'actions.json'));
    const out = writeReleaseManifest(tmp);
    assert.ok(fs.existsSync(out.manifestPath));
    assert.ok(fs.existsSync(out.sumsPath));
    assert.ok(fs.readFileSync(out.sumsPath, 'utf8').includes('integrity.json'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  for (const doc of [
    'BASELINE_AUDIT.md',
    'PRIVILEGE_MATRIX.md',
    'ROADMAP.md',
    'WINDOWS_SUPPORT_MATRIX.md',
    'STANDALONE_VS_FLEET.md',
    'RECOVERY_GUIDE.md',
    'DATA_AND_PRIVACY.md',
    'THIRD_PARTY_LICENSES.md',
    'RELEASE_NOTES.md',
  ]) {
    const p = path.join(REPO_ROOT, 'docs', doc);
    assert.ok(fs.existsSync(p), `Missing docs/${doc}`);
    assert.ok(fs.statSync(p).size > 200, `docs/${doc} appears empty`);
  }
});
