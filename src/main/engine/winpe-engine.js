'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const VALID_MODES = new Set(['Preview', 'Apply', 'Undo']);
const VALID_STAGE_MODES = new Set(['Preview', 'Apply']);
const VALID_OFFLINE_OPS = new Set([
  'InspectDisksAndImages',
  'OfflineDriverExport',
  'CrashDumpCheck',
  'BootRepairDiag',
  'SafeDataCopy',
]);

const VOLUME_RE = /^[A-Za-z]:$/;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
const CMD_META_RE = /["&|<>^%!;\`$]/;
const TRAVERSAL_RE = /(^|[\\/])\.\.([\\/]|$)/;

function normalizeForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isStrictlyInside(candidate, root) {
  const rel = path.relative(normalizeForCompare(root), normalizeForCompare(candidate));
  return Boolean(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !rel.startsWith('../') && !path.isAbsolute(rel);
}

function computeSha256(filePath) {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex').toLowerCase();
}

function validatePathString(rawPath, fieldName, { forCmdExe = false } = {}) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error(`${fieldName} is required`);
  }
  if (rawPath.includes('\0') || CONTROL_CHAR_RE.test(rawPath)) {
    throw new Error(`${fieldName} contains invalid control characters`);
  }
  const trimmed = rawPath.trim();
  if (TRAVERSAL_RE.test(trimmed)) {
    throw new Error(`${fieldName} must not contain path traversal segments (..)`);
  }
  if (forCmdExe && CMD_META_RE.test(trimmed)) {
    throw new Error(`${fieldName} contains characters disallowed for command execution`);
  }
  return trimmed;
}

function verifyWinPeManifest(workspaceDir) {
  if (typeof workspaceDir !== 'string' || !workspaceDir.trim() || workspaceDir.includes('\0')) {
    return {
      ok: false,
      buildVersion: '',
      architecture: '',
      checkedCount: 0,
      mismatches: [],
      missing: [],
      manifest: null,
      error: 'Invalid workspaceDir',
    };
  }

  const wsRoot = path.resolve(workspaceDir.trim());
  const manifestPath = path.join(wsRoot, 'winpe_manifest.json');
  if (!fs.existsSync(wsRoot) || !fs.existsSync(manifestPath)) {
    return {
      ok: false,
      buildVersion: '',
      architecture: '',
      checkedCount: 0,
      mismatches: [],
      missing: [],
      manifest: null,
      error: 'winpe_manifest.json not found',
    };
  }

  let manifest;
  try {
    const raw = fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '');
    manifest = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      buildVersion: '',
      architecture: '',
      checkedCount: 0,
      mismatches: [],
      missing: [],
      manifest: null,
      error: `Invalid winpe_manifest.json: ${err.message}`,
    };
  }

  if (!manifest || typeof manifest !== 'object' || manifest.schemaVersion !== 1 || !Array.isArray(manifest.files)) {
    return {
      ok: false,
      buildVersion: manifest && manifest.buildVersion ? String(manifest.buildVersion) : '',
      architecture: manifest && manifest.architecture ? String(manifest.architecture) : '',
      checkedCount: 0,
      mismatches: [],
      missing: [],
      manifest: manifest || null,
      error: 'Unsupported manifest schema (expected schemaVersion 1 and files array)',
    };
  }

  let realRoot = wsRoot;
  try {
    realRoot = fs.realpathSync(wsRoot);
  } catch (_) {
    // Fall back to resolved path when realpath is unavailable
  }

  const mismatches = [];
  const missing = [];
  let checkedCount = 0;

  for (const entry of manifest.files) {
    const rel = entry && typeof entry.rel === 'string' ? entry.rel.trim() : '';
    const expectedSha256 = entry && typeof entry.sha256 === 'string' ? entry.sha256.trim().toLowerCase() : '';

    if (!rel || rel.includes('\0') || CONTROL_CHAR_RE.test(rel) || path.isAbsolute(rel) || /^(\\\\|\/\/)/.test(rel) || TRAVERSAL_RE.test(rel)) {
      mismatches.push({
        rel: rel || '<empty>',
        expectedSha256,
        actualSha256: '',
        reason: 'path_traversal_blocked',
      });
      continue;
    }

    const candidate = path.resolve(wsRoot, rel);
    if (!isStrictlyInside(candidate, wsRoot)) {
      mismatches.push({
        rel,
        expectedSha256,
        actualSha256: '',
        reason: 'path_traversal_blocked',
      });
      continue;
    }

    if (!fs.existsSync(candidate)) {
      missing.push(rel);
      continue;
    }

    try {
      const realCandidate = fs.realpathSync(candidate);
      if (!isStrictlyInside(realCandidate, realRoot)) {
        mismatches.push({
          rel,
          expectedSha256,
          actualSha256: '',
          reason: 'symlink_traversal_blocked',
        });
        continue;
      }
    } catch (err) {
      mismatches.push({
        rel,
        expectedSha256,
        actualSha256: '',
        reason: `realpath_failed:${err.code || 'ERR'}`,
      });
      continue;
    }

    const stat = fs.lstatSync(candidate);
    if (!stat.isFile()) {
      mismatches.push({
        rel,
        expectedSha256,
        actualSha256: '',
        reason: 'not_a_file',
      });
      continue;
    }

    let actualSha256 = '';
    try {
      actualSha256 = computeSha256(candidate);
    } catch (err) {
      mismatches.push({
        rel,
        expectedSha256,
        actualSha256: '',
        reason: `read_failed:${err.code || 'ERR'}`,
      });
      continue;
    }

    checkedCount += 1;
    if (!expectedSha256 || actualSha256 !== expectedSha256) {
      mismatches.push({
        rel,
        expectedSha256,
        actualSha256,
        reason: expectedSha256 ? 'sha256_mismatch' : 'missing_expected_hash',
      });
    }
  }

  return {
    ok: missing.length === 0 && mismatches.length === 0 && checkedCount === manifest.files.length,
    buildVersion: String(manifest.buildVersion || ''),
    architecture: String(manifest.architecture || ''),
    checkedCount,
    mismatches,
    missing,
    manifest,
  };
}

class WinPeEngine {
  constructor(engine) {
    this.engine = engine || {};
  }

  _hasAction(actionId) {
    if (!this.engine || typeof this.engine.loadActions !== 'function') return false;
    try {
      const manifest = this.engine.loadActions();
      return Boolean(manifest && Array.isArray(manifest.actions) && manifest.actions.some((a) => a.id === actionId));
    } catch (_) {
      return false;
    }
  }

  async _invoke(actionId, scriptFile, mode, paramsObj, scriptArgs, timeoutMs = 300000) {
    if (this.engine && typeof this.engine.runAction === 'function') {
      if (this._hasAction(actionId) || typeof this.engine.runScript !== 'function') {
        return this.engine.runAction(actionId, mode, paramsObj);
      }
    }
    if (this.engine && typeof this.engine.runScript === 'function') {
      return this.engine.runScript(scriptFile, scriptArgs, timeoutMs);
    }
    throw new Error(`Engine cannot execute ${actionId} (${scriptFile})`);
  }

  async detectEnvironment() {
    return this._invoke(
      'winpe_builder',
      'winpe_builder.ps1',
      'Preview',
      { Operation: 'Detect' },
      ['-Mode', 'Preview', '-Operation', 'Detect'],
      60000
    );
  }

  async stageWorkspace({ workspaceDir, driversDir = '', mode = 'Apply' } = {}) {
    const safeMode = VALID_STAGE_MODES.has(mode) ? mode : 'Apply';
    const ws = validatePathString(workspaceDir, 'workspaceDir');
    const params = { Operation: 'StageWorkspace', WorkspaceDir: ws };
    const args = ['-Mode', safeMode, '-Operation', 'StageWorkspace', '-WorkspaceDir', ws];

    if (driversDir !== undefined && driversDir !== null && String(driversDir).trim() !== '') {
      const drv = validatePathString(String(driversDir), 'driversDir');
      params.DriversDir = drv;
      args.push('-DriversDir', drv);
    }

    return this._invoke('winpe_builder', 'winpe_builder.ps1', safeMode, params, args, 180000);
  }

  verifyMedia(workspaceDir) {
    return verifyWinPeManifest(workspaceDir);
  }

  async buildIso({ workspaceDir, isoPath, mode = 'Preview' } = {}) {
    const safeMode = VALID_MODES.has(mode) ? mode : 'Preview';
    const ws = validatePathString(workspaceDir, 'workspaceDir', { forCmdExe: true });
    const iso = validatePathString(isoPath, 'isoPath', { forCmdExe: true });
    if (!iso.toLowerCase().endsWith('.iso')) {
      throw new Error('isoPath must end with .iso');
    }

    return this._invoke(
      'winpe_builder',
      'winpe_builder.ps1',
      safeMode,
      { Operation: 'BuildIso', WorkspaceDir: ws, IsoPath: iso },
      ['-Mode', safeMode, '-Operation', 'BuildIso', '-WorkspaceDir', ws, '-IsoPath', iso],
      600000
    );
  }

  async createUsb({ workspaceDir = '', diskNumber, confirmDeviceName, targetFriendlyName = '', mode = 'Preview' } = {}) {
    const safeMode = VALID_MODES.has(mode) ? mode : 'Preview';

    // Strict JS pre-flight safety gate BEFORE calling PowerShell
    const confirmStr = typeof confirmDeviceName === 'string' ? confirmDeviceName.trim() : '';
    const expectedStr = typeof targetFriendlyName === 'string' ? targetFriendlyName.trim() : '';
    const diskValid = Number.isInteger(diskNumber) && diskNumber >= 0;
    const confirmPresent = confirmStr.length > 0;
    const matchesTarget = !expectedStr || confirmStr === expectedStr;

    if (!diskValid || !confirmPresent || !matchesTarget) {
      let reason = 'BLOCKED: USB creation safety gate failed.';
      if (!diskValid) {
        reason = 'BLOCKED: diskNumber must be a non-negative integer.';
      } else if (!confirmPresent) {
        reason = 'BLOCKED: confirmDeviceName is required and must match the exact target USB disk FriendlyName.';
      } else if (!matchesTarget) {
        reason = `BLOCKED: confirmDeviceName does not exactly match target USB disk FriendlyName '${expectedStr}'.`;
      }
      return {
        id: 'winpe_builder',
        status: 'fail',
        summary: reason,
        data: {
          blocked: true,
          badArgs: true,
          diskNumber,
          ...(expectedStr ? { expectedDeviceName: expectedStr } : {}),
        },
        messages: ['No disk command was executed.'],
      };
    }

    const params = {
      Operation: 'CreateUsb',
      DiskNumber: diskNumber,
      ConfirmDeviceName: confirmStr,
    };
    const args = [
      '-Mode', safeMode,
      '-Operation', 'CreateUsb',
      '-DiskNumber', String(diskNumber),
      '-ConfirmDeviceName', confirmStr,
    ];

    if (workspaceDir !== undefined && workspaceDir !== null && String(workspaceDir).trim() !== '') {
      const ws = validatePathString(String(workspaceDir), 'workspaceDir', { forCmdExe: true });
      params.WorkspaceDir = ws;
      args.push('-WorkspaceDir', ws);
    } else if (safeMode === 'Apply') {
      return {
        id: 'winpe_builder',
        status: 'fail',
        summary: 'workspaceDir is required to create a bootable WinPE USB drive.',
        data: { blocked: true, badArgs: true },
        messages: [],
      };
    }

    return this._invoke('winpe_builder', 'winpe_builder.ps1', safeMode, params, args, 600000);
  }

  async runOfflineTool(req = {}) {
    if (!req || typeof req !== 'object' || Array.isArray(req)) {
      throw new Error('Offline tool request must be an object');
    }
    const operation = String(req.operation || req.Operation || '').trim();
    if (!VALID_OFFLINE_OPS.has(operation)) {
      throw new Error(`Unsupported WinPE offline operation: "${operation}"`);
    }

    const modeRaw = String(req.mode || req.Mode || 'Preview').trim();
    const mode = VALID_MODES.has(modeRaw) ? modeRaw : 'Preview';

    const params = { Operation: operation };
    const args = ['-Mode', mode, '-Operation', operation];

    const targetVolume = req.targetVolume !== undefined ? req.targetVolume : req.TargetVolume;
    if (targetVolume !== undefined && targetVolume !== null && String(targetVolume).trim() !== '') {
      const vol = String(targetVolume).trim().replace(/\\+$/, '').toUpperCase();
      if (!VOLUME_RE.test(vol)) {
        throw new Error(`Invalid targetVolume "${targetVolume}" (expected e.g. C:)`);
      }
      params.TargetVolume = vol;
      args.push('-TargetVolume', vol);
    }

    const outputDir = req.outputDir !== undefined ? req.outputDir : req.OutputDir;
    if (outputDir !== undefined && outputDir !== null && String(outputDir).trim() !== '') {
      const out = validatePathString(String(outputDir), 'outputDir');
      params.OutputDir = out;
      args.push('-OutputDir', out);
    }

    const sourcePath = req.sourcePath !== undefined ? req.sourcePath : req.SourcePath;
    if (sourcePath !== undefined && sourcePath !== null && String(sourcePath).trim() !== '') {
      const src = validatePathString(String(sourcePath), 'sourcePath');
      params.SourcePath = src;
      args.push('-SourcePath', src);
    }

    const destPath = req.destPath !== undefined ? req.destPath : req.DestPath;
    if (destPath !== undefined && destPath !== null && String(destPath).trim() !== '') {
      const dst = validatePathString(String(destPath), 'destPath');
      params.DestPath = dst;
      args.push('-DestPath', dst);
    }

    return this._invoke('winpe_offline_tools', 'winpe_offline_tools.ps1', mode, params, args, 300000);
  }
}

module.exports = {
  WinPeEngine,
  verifyWinPeManifest,
};
