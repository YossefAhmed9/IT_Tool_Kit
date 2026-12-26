const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TARGET_DIRS = ['scripts', 'catalog'];

function walkFiles(baseDir, relDir, out) {
  const fullDir = path.join(baseDir, relDir);
  if (!fs.existsSync(fullDir)) return;
  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    const nextRel = `${relDir}/${entry.name}`;
    const nextFull = path.join(fullDir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(baseDir, nextRel, out);
    } else if (entry.isFile()) {
      out.push({ rel: nextRel.replace(/\\/g, '/'), full: nextFull });
    }
  }
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toLowerCase();
}

function listTrackedFiles(rootDir) {
  const items = [];
  for (const dir of TARGET_DIRS) {
    walkFiles(rootDir, dir, items);
  }
  items.sort((a, b) => a.rel.localeCompare(b.rel));
  return items;
}

function computeIntegrityManifest(rootDir) {
  const items = listTrackedFiles(rootDir);
  const files = {};
  for (const it of items) {
    files[it.rel] = sha256File(it.full);
  }
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    files,
  };
}

function writeIntegrityManifest(rootDir) {
  const manifest = computeIntegrityManifest(rootDir);
  const outPath = path.join(rootDir, 'integrity.json');
  fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { outPath, manifest, count: Object.keys(manifest.files).length };
}

if (require.main === module) {
  const rootDir = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..');
  const { outPath, count } = writeIntegrityManifest(rootDir);
  console.log(`Generated ${outPath} (${count} files)`);
}

module.exports = {
  TARGET_DIRS,
  listTrackedFiles,
  computeIntegrityManifest,
  writeIntegrityManifest,
  sha256File,
};
