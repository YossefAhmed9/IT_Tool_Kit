'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toLowerCase();
}

function buildReleaseManifest(rootDir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const integrityPath = path.join(rootDir, 'integrity.json');
  const integritySha256 = fs.existsSync(integrityPath) ? sha256File(integrityPath) : null;

  const catalogDir = path.join(rootDir, 'catalog');
  const catalogHashes = {};
  if (fs.existsSync(catalogDir)) {
    for (const name of fs.readdirSync(catalogDir).sort()) {
      const full = path.join(catalogDir, name);
      if (fs.statSync(full).isFile() && name.endsWith('.json')) {
        catalogHashes[`catalog/${name}`] = sha256File(full);
      }
    }
  }

  const exePath = path.join(rootDir, 'dist', 'ITToolkit.exe');
  const artifacts = [];
  if (fs.existsSync(exePath)) {
    artifacts.push({
      file: 'dist/ITToolkit.exe',
      sha256: sha256File(exePath),
      bytes: fs.statSync(exePath).size,
    });
  }

  return {
    schemaVersion: 1,
    name: pkg.name,
    version: pkg.version,
    integritySha256,
    catalogHashes,
    artifacts,
  };
}

function writeReleaseManifest(rootDir) {
  const manifest = buildReleaseManifest(rootDir);
  const manifestPath = path.join(rootDir, 'release-manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const sumsLines = [];
  if (manifest.integritySha256) {
    sumsLines.push(`${manifest.integritySha256}  integrity.json`);
  }
  for (const [rel, hash] of Object.entries(manifest.catalogHashes).sort()) {
    sumsLines.push(`${hash}  ${rel}`);
  }
  for (const art of manifest.artifacts) {
    sumsLines.push(`${art.sha256}  ${art.file}`);
  }
  const sumsPath = path.join(rootDir, 'SHA256SUMS.txt');
  fs.writeFileSync(sumsPath, `${sumsLines.join('\n')}\n`, 'utf8');

  return { manifestPath, sumsPath, manifest };
}

if (require.main === module) {
  const rootDir = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..');
  const { manifestPath, sumsPath } = writeReleaseManifest(rootDir);
  console.log(`Generated ${manifestPath} and ${sumsPath}`);
}

module.exports = {
  buildReleaseManifest,
  writeReleaseManifest,
};
