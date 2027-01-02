'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const BOOT_CRITICAL_CLASSES = new Set([
  'SCSIAdapter',
  'HDC',
  'DiskDrive',
  'Net',
  'System',
  'Processor',
  'ACPI',
  'Volume',
  'USB',
  'Computer',
  'Display',
  'Keyboard',
  'Mouse',
]);

const VALID_FILTERS = new Set(['All', 'Problems', 'ThirdParty', 'Unsigned']);
const VALID_MODES = new Set(['Preview', 'Apply', 'Undo']);
const ALLOWED_PRINTER_OPS = new Set([
  'List',
  'TestConnectivity',
  'ListJobs',
  'ClearJob',
  'ClearQueue',
  'RestartSpooler',
  'AddNetworkPrinter',
  'RemovePrinter',
  'InstallDriver',
  'SetDefault',
  'PrintTestPage',
]);

const INF_NAME_RE = /^oem\d+\.inf$/i;
const SAFE_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.\-:_]{0,253}$/;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;

function validateInfName(infName) {
  if (typeof infName !== 'string') return false;
  if (CONTROL_CHAR_RE.test(infName)) return false;
  const trimmed = infName.trim();
  if (!trimmed) return false;
  return INF_NAME_RE.test(trimmed);
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideOrEqual(candidate, root) {
  const rel = path.relative(normalizeForCompare(root), normalizeForCompare(candidate));
  return !rel || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !rel.startsWith('../') && !path.isAbsolute(rel));
}

function sanitizePackSegment(name) {
  const clean = String(name || '')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return clean;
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

function normKeyPart(value) {
  return String(value === null || value === undefined ? '' : value).trim().toLowerCase();
}

function getFallbackKey(drv) {
  if (!drv || typeof drv !== 'object') return '';
  const inf = normKeyPart(drv.infName);
  const provider = normKeyPart(drv.provider);
  const deviceName = normKeyPart(drv.deviceName);
  if (!inf && !provider && !deviceName) return '';
  return `${inf}|${provider}|${deviceName}`;
}

function compareVersions(versionA, versionB) {
  const aStr = String(versionA === null || versionA === undefined ? '' : versionA).trim();
  const bStr = String(versionB === null || versionB === undefined ? '' : versionB).trim();
  if (aStr === bStr) return 0;
  if (!aStr) return -1;
  if (!bStr) return 1;

  const aParts = aStr.split(/[.\-+]/);
  const bParts = bStr.split(/[.\-+]/);
  const maxLen = Math.max(aParts.length, bParts.length);

  for (let i = 0; i < maxLen; i++) {
    const aRaw = aParts[i] !== undefined ? aParts[i] : '0';
    const bRaw = bParts[i] !== undefined ? bParts[i] : '0';
    const aNum = /^\d+$/.test(aRaw) ? Number(aRaw) : NaN;
    const bNum = /^\d+$/.test(bRaw) ? Number(bRaw) : NaN;

    if (!Number.isNaN(aNum) && !Number.isNaN(bNum)) {
      if (aNum > bNum) return 1;
      if (aNum < bNum) return -1;
      continue;
    }

    const aLow = aRaw.toLowerCase();
    const bLow = bRaw.toLowerCase();
    if (aLow > bLow) return 1;
    if (aLow < bLow) return -1;
  }
  return 0;
}

function compareDriverLists(currentDrivers = [], packDrivers = []) {
  const locals = Array.isArray(currentDrivers) ? currentDrivers : [];
  const backups = Array.isArray(packDrivers) ? packDrivers : [];

  const localByHwId = new Map();
  const localByFallback = new Map();

  for (let i = 0; i < locals.length; i++) {
    const drv = locals[i];
    if (!drv || typeof drv !== 'object') continue;
    const hw = normKeyPart(drv.hardwareId);
    if (hw) {
      if (!localByHwId.has(hw)) localByHwId.set(hw, []);
      localByHwId.get(hw).push(i);
    }
    const fb = getFallbackKey(drv);
    if (fb) {
      if (!localByFallback.has(fb)) localByFallback.set(fb, []);
      localByFallback.get(fb).push(i);
    }
  }

  const matchedLocalIndices = new Set();
  const matched = [];
  const newerLocal = [];
  const olderLocal = [];
  const onlyInBackup = [];

  const pickUnmatchedIndex = (indices) => {
    if (!indices || indices.length === 0) return -1;
    for (const idx of indices) {
      if (!matchedLocalIndices.has(idx)) return idx;
    }
    return indices[0];
  };

  for (const backup of backups) {
    if (!backup || typeof backup !== 'object') continue;
    const hw = normKeyPart(backup.hardwareId);
    const fb = getFallbackKey(backup);

    let localIdx = -1;
    let matchKey = '';
    if (hw && localByHwId.has(hw)) {
      localIdx = pickUnmatchedIndex(localByHwId.get(hw));
      matchKey = hw;
    } else if (fb && localByFallback.has(fb)) {
      localIdx = pickUnmatchedIndex(localByFallback.get(fb));
      matchKey = fb;
    }

    if (localIdx < 0) {
      onlyInBackup.push({
        key: hw || fb || '',
        deviceName: backup.deviceName || '',
        deviceClass: backup.deviceClass || '',
        hardwareId: backup.hardwareId || '',
        provider: backup.provider || '',
        infName: backup.infName || '',
        backupVersion: backup.version || '',
        backup,
      });
      continue;
    }

    matchedLocalIndices.add(localIdx);
    const local = locals[localIdx];
    const cmp = compareVersions(local.version, backup.version);
    const entry = {
      key: matchKey,
      deviceName: local.deviceName || backup.deviceName || '',
      deviceClass: local.deviceClass || backup.deviceClass || '',
      hardwareId: local.hardwareId || backup.hardwareId || '',
      provider: local.provider || backup.provider || '',
      infName: local.infName || backup.infName || '',
      localVersion: local.version || '',
      backupVersion: backup.version || '',
      local,
      backup,
    };

    if (cmp === 0) matched.push(entry);
    else if (cmp > 0) newerLocal.push(entry);
    else olderLocal.push(entry);
  }

  const onlyLocal = [];
  for (let i = 0; i < locals.length; i++) {
    if (matchedLocalIndices.has(i)) continue;
    const local = locals[i];
    if (!local || typeof local !== 'object') continue;
    onlyLocal.push({
      key: normKeyPart(local.hardwareId) || getFallbackKey(local),
      deviceName: local.deviceName || '',
      deviceClass: local.deviceClass || '',
      hardwareId: local.hardwareId || '',
      provider: local.provider || '',
      infName: local.infName || '',
      localVersion: local.version || '',
      local,
    });
  }

  return {
    matched,
    newerLocal,
    olderLocal,
    onlyInBackup,
    onlyLocal,
  };
}

function buildPrinterReportHtml(report) {
  const printers = Array.isArray(report.printers) ? report.printers : [];
  const spoolerStatus = report.spoolerStatus || 'Unknown';
  const spoolerClass = report.spoolerRunning ? 'st-ok' : 'st-fail';

  const rowsHtml = printers.length
    ? printers.map((p) => {
      const defLabel = p.isDefault ? 'YES' : 'NO';
      const netLabel = p.isNetwork ? 'NET' : 'LOCAL';
      const stLower = String(p.status || '').toLowerCase();
      const stCls = (stLower === 'normal' || stLower === 'ok' || stLower === 'printing')
        ? 'st-ok'
        : (stLower.includes('offline') || stLower.includes('error') ? 'st-fail' : 'st-warn');
      return `<tr>
        <td>${escapeHtml(p.name || '')}</td>
        <td>${escapeHtml(p.driverName || '')}</td>
        <td>${escapeHtml(p.portName || '')}</td>
        <td>${escapeHtml(p.hostAddress || '-')}</td>
        <td class="${stCls}">${escapeHtml(p.status || 'Unknown')}</td>
        <td>${escapeHtml(p.jobCount !== undefined ? p.jobCount : 0)}</td>
        <td>${escapeHtml(defLabel)}</td>
        <td>${escapeHtml(netLabel)}</td>
      </tr>`;
    }).join('')
    : '<tr><td colspan="8">No printers detected.</td></tr>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>IT Toolkit Printer Report - ${escapeHtml(report.pcName || 'PC')}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; border-radius: 0; }
    body { font-family: Consolas, 'Courier New', monospace; background: #F2EBDD; color: #1B1B1B; margin: 0; padding: 14px; font-size: 11px; line-height: 1.4; }
    h1 { font-size: 18px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 6px; margin: 0 0 10px 0; }
    h2 { font-size: 13px; text-transform: uppercase; border-bottom: 2px solid #1B1B1B; padding-bottom: 3px; margin: 14px 0 6px 0; break-after: avoid; }
    .box { background: #FBF6EA; border: 2px solid #1B1B1B; padding: 10px 12px; margin-bottom: 10px; break-inside: avoid; }
    .meta-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    .label { font-size: 9px; color: #5C574D; text-transform: uppercase; }
    .val { font-size: 12px; font-weight: 700; word-break: break-word; }
    table { width: 100%; border-collapse: collapse; background: #FBF6EA; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th, td { border: 1px solid #1B1B1B; padding: 5px 6px; text-align: left; vertical-align: top; word-break: break-word; }
    th { background: #E8DFCB; font-size: 10px; text-transform: uppercase; }
    .st-ok { color: #0B7A43; font-weight: 700; }
    .st-warn { color: #8A6100; font-weight: 700; }
    .st-fail { color: #B3261E; font-weight: 700; }
    .footer { font-size: 9px; color: #5C574D; margin-top: 12px; }
  </style>
</head>
<body>
  <h1>IT TOOLKIT &mdash; PRINTER INVENTORY REPORT</h1>
  <div class="box">
    <div class="meta-grid">
      <div><div class="label">PC Name</div><div class="val">${escapeHtml(report.pcName || 'PC')}</div></div>
      <div><div class="label">Spooler Service</div><div class="val ${spoolerClass}">${escapeHtml(spoolerStatus)}</div></div>
      <div><div class="label">Printers</div><div class="val">${escapeHtml(printers.length)}</div></div>
      <div><div class="label">Generated</div><div class="val">${escapeHtml(report.generatedAt || '-')}</div></div>
    </div>
  </div>
  <h2>Installed Printers (${printers.length})</h2>
  <table>
    <thead>
      <tr>
        <th>Name</th>
        <th>Driver</th>
        <th>Port</th>
        <th>Host / IP</th>
        <th>Status</th>
        <th>Jobs</th>
        <th>Default</th>
        <th>Type</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
  <div class="footer">Generated by IT Toolkit Hardware Management &middot; Report ID: ${escapeHtml(report.id || '-')}</div>
</body>
</html>`;
}

function validateSafeText(value, fieldName, maxLen = 220) {
  if (typeof value !== 'string') {
    throw new Error(`${fieldName} must be a string`);
  }
  if (CONTROL_CHAR_RE.test(value)) {
    throw new Error(`Invalid ${fieldName}`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) {
    throw new Error(`Invalid ${fieldName}`);
  }
  return trimmed;
}

class HardwareEngine {
  constructor(engine) {
    this.engine = engine;
    this.packsRoot = path.join(this.engine.writableRoot, 'drivers');
  }

  _log(level, message) {
    if (this.engine && typeof this.engine.log === 'function') {
      this.engine.log(level, 'Hardware', message);
    }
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

  async _invoke(actionId, scriptFile, mode, paramsObj, scriptArgs, timeoutMs = 180000) {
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

  _resolvePackDir(rawPackDir, { allowRoot = false } = {}) {
    if (typeof rawPackDir !== 'string' || !rawPackDir.trim() || rawPackDir.includes('\0')) {
      throw new Error('Invalid driver pack directory path');
    }
    const trimmed = rawPackDir.trim();
    if (/^(\\\\|\/\/)/.test(trimmed)) {
      throw new Error('UNC driver pack paths are not allowed');
    }
    if (/(^|[\\/])\.\.([\\/]|$)/.test(trimmed)) {
      throw new Error('Driver pack path traversal blocked');
    }

    const rootResolved = path.resolve(this.packsRoot);
    const targetResolved = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(rootResolved, trimmed);

    if (!isInsideOrEqual(targetResolved, rootResolved)) {
      throw new Error('Driver pack directory must reside inside toolkit drivers folder');
    }
    if (!allowRoot && normalizeForCompare(targetResolved) === normalizeForCompare(rootResolved)) {
      throw new Error('Driver pack directory must point to a specific pack folder');
    }

    if (fs.existsSync(targetResolved) && fs.existsSync(rootResolved)) {
      try {
        const realRoot = fs.realpathSync(rootResolved);
        const realTarget = fs.realpathSync(targetResolved);
        if (!isInsideOrEqual(realTarget, realRoot)) {
          throw new Error('Driver pack symlink traversal blocked');
        }
      } catch (err) {
        if (err && err.message === 'Driver pack symlink traversal blocked') throw err;
        if (!err || (err.code !== 'EPERM' && err.code !== 'EACCES' && err.code !== 'ENOENT')) {
          throw err;
        }
      }
    }

    return targetResolved;
  }

  async listDrivers(filter = 'All') {
    const safeFilter = VALID_FILTERS.has(filter) ? filter : 'All';
    return this._invoke(
      'drv_inventory',
      'drv_inventory.ps1',
      'Apply',
      { Filter: safeFilter },
      ['-Filter', safeFilter],
      120000
    );
  }

  async exportDrivers({ packName, packDir, mode = 'Apply' } = {}) {
    const safeMode = (mode === 'Preview' || mode === 'Apply') ? mode : 'Apply';
    let targetDir = path.resolve(this.packsRoot);

    if (packName !== undefined && packName !== null && String(packName).trim() !== '') {
      const safeName = sanitizePackSegment(packName);
      if (!safeName) {
        throw new Error('Invalid packName');
      }
      targetDir = this._resolvePackDir(path.join(this.packsRoot, safeName), { allowRoot: false });
    } else if (packDir !== undefined && packDir !== null && String(packDir).trim() !== '') {
      targetDir = this._resolvePackDir(packDir, { allowRoot: true });
    }

    fs.mkdirSync(targetDir, { recursive: true });
    this._log('INFO', `Exporting drivers (${safeMode}) under ${targetDir}`);

    return this._invoke(
      'drv_manage',
      'drv_manage.ps1',
      safeMode,
      { Operation: 'Export', PackDir: targetDir },
      ['-Mode', safeMode, '-Operation', 'Export', '-PackDir', targetDir],
      300000
    );
  }

  listDriverPacks() {
    const root = path.resolve(this.packsRoot);
    if (!fs.existsSync(root)) return [];

    const packs = [];
    const seen = new Set();

    const inspectDir = (dirPath, depth) => {
      if (depth > 3) return;
      let entries;
      try {
        entries = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch (_) {
        return;
      }

      const manifestPath = path.join(dirPath, 'driver_pack_manifest.json');
      const hasManifest = entries.some((e) => e.isFile() && e.name.toLowerCase() === 'driver_pack_manifest.json');
      const directInfs = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.inf'));

      if (depth > 0 && (hasManifest || directInfs.length > 0)) {
        const key = normalizeForCompare(dirPath);
        if (seen.has(key)) return;
        seen.add(key);

        let manufacturer = '';
        let model = '';
        let exportedAt = '';
        let driverCount = 0;
        let infCount = directInfs.length;
        let fileCount = 0;
        let totalBytes = 0;
        let integrityState = hasManifest ? 'Present' : 'Unknown';

        if (hasManifest) {
          try {
            const meta = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            manufacturer = String(meta.manufacturer || '');
            model = String(meta.model || '');
            exportedAt = String(meta.exportedAt || '');
            driverCount = Array.isArray(meta.drivers) ? meta.drivers.length : Number(meta.driverCount || 0);
            infCount = Number.isFinite(Number(meta.infCount)) ? Number(meta.infCount) : infCount;
            fileCount = Array.isArray(meta.files) ? meta.files.length : Number(meta.fileCount || 0);
            totalBytes = Number(meta.totalBytes || 0);
          } catch (_) {
            integrityState = 'Invalid';
          }
        }

        packs.push({
          name: path.basename(dirPath),
          path: dirPath,
          hasManifest,
          integrityState,
          manufacturer,
          model,
          exportedAt,
          driverCount,
          infCount,
          fileCount,
          totalBytes,
        });
        return;
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        inspectDir(path.join(dirPath, entry.name), depth + 1);
      }
    };

    inspectDir(root, 0);
    packs.sort((a, b) => String(b.exportedAt || b.name).localeCompare(String(a.exportedAt || a.name)));
    return packs;
  }

  async compareDriverPack(packDir) {
    const resolvedDir = this._resolvePackDir(packDir, { allowRoot: false });
    const manifestPath = path.join(resolvedDir, 'driver_pack_manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`driver_pack_manifest.json not found in ${resolvedDir}`);
    }

    const realRoot = fs.realpathSync(this.packsRoot);
    const realManifest = fs.realpathSync(manifestPath);
    if (!isInsideOrEqual(realManifest, realRoot)) {
      throw new Error('Manifest path traversal blocked');
    }

    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(realManifest, 'utf8'));
    } catch (err) {
      throw new Error(`Invalid driver_pack_manifest.json: ${err.message}`);
    }

    const packDrivers = Array.isArray(manifest.drivers) ? manifest.drivers : [];
    const currentRes = await this.listDrivers('All');
    const currentDrivers = (currentRes && currentRes.data && Array.isArray(currentRes.data.drivers))
      ? currentRes.data.drivers
      : [];

    const comparison = compareDriverLists(currentDrivers, packDrivers);
    return {
      ok: true,
      packDir: resolvedDir,
      manufacturer: manifest.manufacturer || '',
      model: manifest.model || '',
      exportedAt: manifest.exportedAt || '',
      counts: {
        matched: comparison.matched.length,
        newerLocal: comparison.newerLocal.length,
        olderLocal: comparison.olderLocal.length,
        onlyInBackup: comparison.onlyInBackup.length,
        onlyLocal: comparison.onlyLocal.length,
      },
      ...comparison,
    };
  }

  async importDriverPack(packDir, mode = 'Preview') {
    const safeMode = VALID_MODES.has(mode) ? mode : 'Preview';
    const resolvedDir = this._resolvePackDir(packDir, { allowRoot: false });
    return this._invoke(
      'drv_manage',
      'drv_manage.ps1',
      safeMode,
      { Operation: 'Import', PackDir: resolvedDir },
      ['-Mode', safeMode, '-Operation', 'Import', '-PackDir', resolvedDir],
      300000
    );
  }

  async removeDriver(infName, mode = 'Preview', confirmRemoval = false) {
    if (!validateInfName(infName)) {
      throw new Error(`Invalid INF name "${infName}". Only oem<N>.inf third-party packages are permitted.`);
    }
    const cleanInf = infName.trim().toLowerCase();
    const safeMode = VALID_MODES.has(mode) ? mode : 'Preview';
    const confirmed = confirmRemoval === true;

    const params = {
      Operation: 'Remove',
      InfName: cleanInf,
      ...(confirmed ? { ConfirmRemoval: true } : {}),
    };
    const args = ['-Mode', safeMode, '-Operation', 'Remove', '-InfName', cleanInf];
    if (confirmed) args.push('-ConfirmRemoval');

    return this._invoke('drv_manage', 'drv_manage.ps1', safeMode, params, args, 120000);
  }

  async listPrinters() {
    return this._invoke(
      'prn_manage',
      'prn_manage.ps1',
      'Apply',
      { Operation: 'List' },
      ['-Mode', 'Apply', '-Operation', 'List'],
      60000
    );
  }

  async testPrinter(hostAddress, portNumber = 9100, printerName = '') {
    const params = { Operation: 'TestConnectivity' };
    const args = ['-Mode', 'Apply', '-Operation', 'TestConnectivity'];

    if (hostAddress !== undefined && hostAddress !== null && String(hostAddress).trim() !== '') {
      const safeHost = String(hostAddress).trim();
      if (!SAFE_HOST_RE.test(safeHost)) {
        throw new Error(`Invalid host/IP address: "${safeHost}"`);
      }
      params.HostAddress = safeHost;
      args.push('-HostAddress', safeHost);
    }

    const port = Number(portNumber);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('portNumber must be an integer between 1 and 65535');
    }
    params.PortNumber = port;
    args.push('-PortNumber', String(port));

    if (printerName !== undefined && printerName !== null && String(printerName).trim() !== '') {
      const safeName = validateSafeText(String(printerName), 'printerName');
      params.PrinterName = safeName;
      args.push('-PrinterName', safeName);
    }

    return this._invoke('prn_manage', 'prn_manage.ps1', 'Apply', params, args, 60000);
  }

  async listPrintJobs(printerName) {
    const safeName = validateSafeText(printerName, 'printerName');
    return this._invoke(
      'prn_manage',
      'prn_manage.ps1',
      'Apply',
      { Operation: 'ListJobs', PrinterName: safeName },
      ['-Mode', 'Apply', '-Operation', 'ListJobs', '-PrinterName', safeName],
      60000
    );
  }

  async managePrinter(req = {}) {
    if (!req || typeof req !== 'object' || Array.isArray(req)) {
      throw new Error('Printer management request must be an object');
    }
    const operation = String(req.operation || req.Operation || '').trim();
    if (!ALLOWED_PRINTER_OPS.has(operation)) {
      throw new Error(`Unsupported printer operation: "${operation}"`);
    }

    const modeRaw = String(req.mode || req.Mode || 'Preview').trim();
    const mode = VALID_MODES.has(modeRaw) ? modeRaw : 'Preview';

    const params = { Operation: operation };
    const args = ['-Mode', mode, '-Operation', operation];

    const printerName = req.printerName !== undefined ? req.printerName : req.PrinterName;
    if (printerName !== undefined && printerName !== null && String(printerName).trim() !== '') {
      const safeName = validateSafeText(String(printerName), 'printerName');
      params.PrinterName = safeName;
      args.push('-PrinterName', safeName);
    }

    const hostAddress = req.hostAddress !== undefined ? req.hostAddress : req.HostAddress;
    if (hostAddress !== undefined && hostAddress !== null && String(hostAddress).trim() !== '') {
      const safeHost = String(hostAddress).trim();
      if (!SAFE_HOST_RE.test(safeHost)) {
        throw new Error(`Invalid hostAddress: "${safeHost}"`);
      }
      params.HostAddress = safeHost;
      args.push('-HostAddress', safeHost);
    }

    const portRaw = req.portNumber !== undefined ? req.portNumber : req.PortNumber;
    if (portRaw !== undefined && portRaw !== null && String(portRaw).trim() !== '') {
      const port = Number(portRaw);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('portNumber must be an integer between 1 and 65535');
      }
      params.PortNumber = port;
      args.push('-PortNumber', String(port));
    }

    const driverName = req.driverName !== undefined ? req.driverName : req.DriverName;
    if (driverName !== undefined && driverName !== null && String(driverName).trim() !== '') {
      const safeDriver = validateSafeText(String(driverName), 'driverName');
      params.DriverName = safeDriver;
      args.push('-DriverName', safeDriver);
    }

    const jobRaw = req.jobId !== undefined ? req.jobId : req.JobId;
    if (jobRaw !== undefined && jobRaw !== null && String(jobRaw).trim() !== '') {
      const jobId = Number(jobRaw);
      if (!Number.isInteger(jobId) || jobId < 0) {
        throw new Error('jobId must be a non-negative integer');
      }
      if (jobId > 0) {
        params.JobId = jobId;
        args.push('-JobId', String(jobId));
      }
    }

    if (req.confirmClearQueue === true || req.ConfirmClearQueue === true) {
      params.ConfirmClearQueue = true;
      args.push('-ConfirmClearQueue');
    }
    if (req.confirmSpoolerRestart === true || req.ConfirmSpoolerRestart === true) {
      params.ConfirmSpoolerRestart = true;
      args.push('-ConfirmSpoolerRestart');
    }

    return this._invoke('prn_manage', 'prn_manage.ps1', mode, params, args, 120000);
  }

  async exportPrinterReport() {
    const res = await this.listPrinters();
    const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
    const printers = Array.isArray(data.printers) ? data.printers : [];
    const spoolerRunning = Boolean(data.spoolerRunning);
    const spoolerStatus = String(data.spoolerStatus || (spoolerRunning ? 'Running' : 'Unknown'));

    const now = new Date();
    const generatedAt = now.toISOString();
    const rawPc = (this.engine && this.engine.lastIdentity && this.engine.lastIdentity.pcName)
      || process.env.COMPUTERNAME
      || os.hostname()
      || 'PC';
    const safePc = String(rawPc).replace(/[^A-Za-z0-9_-]/g, '_') || 'PC';
    const stamp = formatFileTimestamp(now);
    const reportId = `printer_report_${safePc}_${stamp}`;

    const reportsDir = path.join(this.engine.writableRoot, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const jsonPath = path.join(reportsDir, `${reportId}.json`);
    const htmlPath = path.join(reportsDir, `${reportId}.html`);

    const summary = `Printer inventory: ${printers.length} printer(s), Spooler=${spoolerStatus}`;
    const payload = {
      ok: true,
      id: reportId,
      pcName: rawPc,
      generatedAt,
      summary,
      spoolerRunning,
      spoolerStatus,
      printerCount: printers.length,
      printers,
    };

    fs.writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    fs.writeFileSync(htmlPath, buildPrinterReportHtml(payload), 'utf8');
    this._log('INFO', `Exported printer report ${reportId}.{json,html}`);

    return {
      ok: true,
      id: reportId,
      summary,
      printerCount: printers.length,
      spoolerRunning,
      spoolerStatus,
      jsonPath,
      htmlPath,
      generatedAt,
    };
  }
}

module.exports = {
  HardwareEngine,
  BOOT_CRITICAL_CLASSES,
  compareDriverLists,
  validateInfName,
};
