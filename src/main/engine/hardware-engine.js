'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { redactSensitiveObject } = require('../services/redaction');

const BOOT_CRITICAL_CLASSES = new Set([
  'diskdrive',
  'scsiadapter',
  'hdc',
  'system',
  'net',
  'usb',
  'volume',
  'processor',
]);

function isBootCriticalDriver(driver) {
  if (!driver || typeof driver !== 'object') return false;
  if (driver.bootCritical === true) return true;
  const cls = String(driver.deviceClass || driver.className || '').trim().toLowerCase();
  return BOOT_CRITICAL_CLASSES.has(cls);
}

function validateInfName(infName) {
  return typeof infName === 'string' && /^oem\d+\.inf$/i.test(infName.trim());
}

function validatePrinterName(name) {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= 128 && !/[\r\n\0;|&$`]/.test(trimmed);
}

function compareDriverManifests(currentDrivers = [], backupDrivers = []) {
  const curByInf = new Map();
  const bakByInf = new Map();
  for (const d of currentDrivers) {
    const key = String(d.infName || d.file || d.device || '').toLowerCase();
    if (key) curByInf.set(key, d);
  }
  for (const d of backupDrivers) {
    const key = String(d.infName || d.file || d.device || '').toLowerCase();
    if (key) bakByInf.set(key, d);
  }

  const missingInCurrent = [];
  const addedInCurrent = [];
  const versionChanged = [];

  for (const [key, bak] of bakByInf.entries()) {
    if (!curByInf.has(key)) {
      missingInCurrent.push(bak);
    } else {
      const cur = curByInf.get(key);
      if ((bak.version && cur.version && bak.version !== cur.version) || (bak.sha256 && cur.sha256 && bak.sha256 !== cur.sha256)) {
        versionChanged.push({ key, current: cur, backup: bak });
      }
    }
  }
  for (const [key, cur] of curByInf.entries()) {
    if (!bakByInf.has(key)) addedInCurrent.push(cur);
  }

  return { missingInCurrent, addedInCurrent, versionChanged };
}

class HardwareEngine {
  constructor(engine) {
    this.engine = engine;
  }

  async runDriverOp(operation, mode = 'Preview', params = {}) {
    if (operation === 'Remove') {
      if (!validateInfName(params.InfName)) {
        return {
          id: 'hw_drivers',
          status: 'error',
          summary: `Invalid INF name (expected oemN.inf): ${String(params.InfName || '')}`,
          data: { badArgs: true },
          messages: [],
        };
      }
      if (params.driverInfo && isBootCriticalDriver(params.driverInfo)) {
        return {
          id: 'hw_drivers',
          status: 'fail',
          summary: `BLOCKED: ${params.InfName} is a boot-critical/network/storage driver`,
          data: { blocked: true },
          messages: ['Boot-critical, storage, and network driver removal is guarded.'],
        };
      }
      if (mode === 'Apply' && params.reviewed !== true) {
        return {
          id: 'hw_drivers',
          status: 'error',
          summary: 'Driver removal requires an explicit Preview review step first.',
          data: { reviewRequired: true },
          messages: [],
        };
      }
    }
    return this.engine.runAction('hw_drivers', mode === 'Apply' ? 'Apply' : 'Preview', {
      Operation: operation,
      Mode: mode,
      ExportDir: params.ExportDir || '',
      PackDir: params.PackDir || '',
      InfName: params.InfName || '',
    });
  }

  async runPrinterOp(operation, mode = 'Preview', params = {}) {
    if (['ListJobs', 'ClearJob', 'ClearQueue', 'SetDefault', 'TestPage', 'RemovePrinter'].includes(operation)) {
      if (!validatePrinterName(params.PrinterName)) {
        return {
          id: 'hw_printers',
          status: 'error',
          summary: 'Invalid printer name',
          data: { badArgs: true },
          messages: [],
        };
      }
    }
    if (operation === 'ClearQueue' && mode === 'Apply' && params.ConfirmQueueClear !== true && String(params.ConfirmQueueClear) !== 'true') {
      return {
        id: 'hw_printers',
        status: 'error',
        summary: 'Explicit confirmation is required before clearing an entire print queue.',
        data: { confirmationRequired: true },
        messages: [],
      };
    }
    return this.engine.runAction('hw_printers', mode === 'Apply' ? 'Apply' : 'Preview', {
      Operation: operation,
      Mode: mode,
      PrinterName: params.PrinterName || '',
      HostName: params.HostName || '',
      DriverName: params.DriverName || '',
      PortNumber: params.PortNumber || 9100,
      JobId: params.JobId || 0,
      ConfirmQueueClear: params.ConfirmQueueClear ? 'true' : 'false',
    });
  }

  compareBackup(currentDrivers, backupJsonPath) {
    if (!backupJsonPath || !fs.existsSync(backupJsonPath)) {
      throw new Error('Backup driver manifest file not found');
    }
    const raw = JSON.parse(fs.readFileSync(backupJsonPath, 'utf8'));
    const backupList = Array.isArray(raw) ? raw : (Array.isArray(raw.files) ? raw.files : (Array.isArray(raw.rows) ? raw.rows : []));
    return compareDriverManifests(Array.isArray(currentDrivers) ? currentDrivers : [], backupList);
  }

  exportPrinterReport(inventory, diagnostics) {
    const reportsDir = path.join(this.engine.writableRoot, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const pcName = (process.env.COMPUTERNAME || os.hostname() || 'PC').replace(/[^A-Za-z0-9_-]/g, '_');
    const outPath = path.join(reportsDir, `printers_${pcName}_${Date.now()}.json`);
    const payload = redactSensitiveObject({
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      pcName,
      inventory: inventory || {},
      diagnostics: diagnostics || {},
    });
    fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return outPath;
  }
}

module.exports = {
  BOOT_CRITICAL_CLASSES,
  isBootCriticalDriver,
  validateInfName,
  validatePrinterName,
  compareDriverManifests,
  HardwareEngine,
};
