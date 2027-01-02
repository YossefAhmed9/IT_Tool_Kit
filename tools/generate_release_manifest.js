'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_MANIFEST_TARGETS = Object.freeze({
  rootFiles: Object.freeze(['package.json', 'integrity.json']),
  dirs: Object.freeze(['src', 'scripts', 'catalog']),
  artifactDir: 'dist',
  artifactExts: Object.freeze(['.exe', '.msi', '.zip']),
});

const SUPPORTED_ARCHITECTURES = Object.freeze(['x64']);
const UNSUPPORTED_ARCHITECTURES = Object.freeze([
  'ia32 (32-bit x86)',
  'arm64 (unverified)',
]);

const HASH_CHUNK_BYTES = 1024 * 1024;

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function hashFileStreamedSync(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
  let bytes = 0;
  try {
    while (true) {
      const read = fs.readSync(fd, buf, 0, HASH_CHUNK_BYTES, null);
      if (read === 0) break;
      hash.update(read === HASH_CHUNK_BYTES ? buf : buf.subarray(0, read));
      bytes += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  return {
    sha256: hash.digest('hex').toLowerCase(),
    bytes,
  };
}

function walkTrackedFiles(rootDir, relDir, out) {
  const fullDir = path.join(rootDir, relDir);
  if (!fs.existsSync(fullDir)) return;
  let stat;
  try {
    stat = fs.statSync(fullDir);
  } catch (_) {
    return;
  }
  if (!stat.isDirectory()) return;

  const entries = fs.readdirSync(fullDir, { withFileTypes: true });
  entries.sort((a, b) => compareCodeUnits(a.name, b.name));

  for (const entry of entries) {
    const nextRel = `${relDir}/${entry.name}`;
    const nextFull = path.join(fullDir, entry.name);
    if (entry.isDirectory()) {
      walkTrackedFiles(rootDir, nextRel, out);
    } else if (entry.isFile()) {
      out.push({ rel: nextRel.replace(/\\/g, '/'), full: nextFull });
    }
  }
}

function readPackageVersion(rootDir) {
  const pkgPath = path.join(rootDir, 'package.json');
  try {
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
        return pkg.version.trim();
      }
    }
  } catch (_) {}
  return '0.0.0';
}

function collectReleaseArtifacts(rootDir, targets) {
  const artifactDirName = targets.artifactDir;
  const fullDir = path.join(rootDir, artifactDirName);
  if (!fs.existsSync(fullDir)) return [];

  let stat;
  try {
    stat = fs.statSync(fullDir);
  } catch (_) {
    return [];
  }
  if (!stat.isDirectory()) return [];

  const extSet = new Set(targets.artifactExts.map((ext) => String(ext).toLowerCase()));
  const entries = fs.readdirSync(fullDir, { withFileTypes: true });
  const matched = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!extSet.has(ext)) continue;
    matched.push({
      name: entry.name,
      rel: `${artifactDirName}/${entry.name}`.replace(/\\/g, '/'),
      full: path.join(fullDir, entry.name),
    });
  }

  matched.sort((a, b) => compareCodeUnits(a.rel, b.rel));
  return matched.map((item) => {
    const { sha256, bytes } = hashFileStreamedSync(item.full);
    return {
      name: item.name,
      path: item.rel,
      sha256,
      bytes,
    };
  });
}

function buildReleaseManifest(rootDir = path.resolve(__dirname, '..'), options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const targets = options.targets || DEFAULT_MANIFEST_TARGETS;
  const tracked = [];

  for (const relFile of targets.rootFiles) {
    const fullPath = path.join(resolvedRoot, relFile);
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      tracked.push({ rel: relFile.replace(/\\/g, '/'), full: fullPath });
    }
  }

  for (const dirName of targets.dirs) {
    walkTrackedFiles(resolvedRoot, dirName, tracked);
  }

  tracked.sort((a, b) => compareCodeUnits(a.rel, b.rel));

  const seen = new Set();
  const files = {};
  for (const item of tracked) {
    if (seen.has(item.rel)) continue;
    seen.add(item.rel);
    files[item.rel] = hashFileStreamedSync(item.full);
  }

  const artifacts = collectReleaseArtifacts(resolvedRoot, targets);
  const fileCount = Object.keys(files).length;

  return {
    schemaVersion: 1,
    product: 'IT Toolkit',
    version: readPackageVersion(resolvedRoot),
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    supportedArchitectures: [...SUPPORTED_ARCHITECTURES],
    unsupportedArchitectures: [...UNSUPPORTED_ARCHITECTURES],
    fileCount,
    files,
    artifacts,
  };
}

function writeReleaseManifest(rootDir = path.resolve(__dirname, '..'), outPath = null, options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const targetPath = outPath
    ? path.resolve(outPath)
    : path.join(resolvedRoot, DEFAULT_MANIFEST_TARGETS.artifactDir, 'release_manifest.json');
  const manifest = buildReleaseManifest(resolvedRoot, options);

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return {
    outPath: targetPath,
    manifest,
    fileCount: manifest.fileCount,
    artifactCount: manifest.artifacts.length,
  };
}

function parseCliArgs(argv) {
  const opts = {
    rootDir: path.resolve(__dirname, '..'),
    outPath: null,
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--out') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --out');
      }
      opts.outPath = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('--out=')) {
      const value = arg.slice('--out='.length);
      if (!value) throw new Error('Missing value for --out');
      opts.outPath = path.resolve(value);
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --root');
      }
      opts.rootDir = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length);
      if (!value) throw new Error('Missing value for --root');
      opts.rootDir = path.resolve(value);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      opts.rootDir = path.resolve(arg);
    }
  }

  return opts;
}

if (require.main === module) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const targetPath = opts.outPath
      || path.join(opts.rootDir, DEFAULT_MANIFEST_TARGETS.artifactDir, 'release_manifest.json');

    if (opts.dryRun) {
      const manifest = buildReleaseManifest(opts.rootDir);
      let totalFileBytes = 0;
      for (const entry of Object.values(manifest.files)) {
        totalFileBytes += entry.bytes;
      }
      const summary = {
        dryRun: true,
        schemaVersion: manifest.schemaVersion,
        product: manifest.product,
        version: manifest.version,
        generatedAt: manifest.generatedAt,
        nodeVersion: manifest.nodeVersion,
        supportedArchitectures: manifest.supportedArchitectures,
        unsupportedArchitectures: manifest.unsupportedArchitectures,
        fileCount: manifest.fileCount,
        totalFileBytes,
        artifactCount: manifest.artifacts.length,
        artifacts: manifest.artifacts,
        outPath: targetPath,
      };
      console.log(JSON.stringify(summary, null, 2));
    } else {
      const result = writeReleaseManifest(opts.rootDir, targetPath);
      console.log(
        `Generated ${result.outPath} (${result.fileCount} files, ${result.artifactCount} artifacts)`
      );
    }
  } catch (err) {
    console.error(`generate_release_manifest error: ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  buildReleaseManifest,
  writeReleaseManifest,
  DEFAULT_MANIFEST_TARGETS,
};
