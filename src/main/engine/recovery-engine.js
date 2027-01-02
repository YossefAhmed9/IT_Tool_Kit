'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function validateUsbConfirmation({ diskNumber, busType, isBoot, isSystem, friendlyName, confirmDeviceName } = {}) {
  const num = Number(diskNumber);
  if (!Number.isInteger(num) || num < 1) {
    throw new Error('Refusing disk operation: DiskNumber must be an integer >= 1 (internal disk 0 is protected).');
  }
  if (isBoot || isSystem) {
    throw new Error(`Refusing disk operation: Disk #${num} is a boot/system disk.`);
  }
  if (String(busType || '').toUpperCase() !== 'USB') {
    throw new Error(`Refusing disk operation: Disk #${num} is not a USB device (BusType=${busType}).`);
  }
  const expected = String(friendlyName || '').trim();
  const provided = String(confirmDeviceName || '').trim();
  if (!expected || !provided || expected !== provided) {
    throw new Error('Explicit confirmation mismatch: ConfirmDeviceName must exactly match the target USB device friendly name.');
  }
  return true;
}

class RecoveryEngine {
  constructor(engine) {
    this.engine = engine;
  }

  async checkPrereqs() {
    return this.engine.runAction('winpe_builder', 'Preview', { Operation: 'CheckPrereqs', Mode: 'Preview' });
  }

  generateBuildManifest(workDir, includedScripts = []) {
    fs.mkdirSync(workDir, { recursive: true });
    const scriptsDir = path.join(this.engine.toolkitRoot, 'scripts');
    const files = [];
    for (const rel of includedScripts) {
      const full = path.join(scriptsDir, rel);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex').toLowerCase();
        files.push({ path: rel, sha256: hash });
      }
    }
    const manifest = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      bitlockerPolicy: 'Never bypass BitLocker; recovery credentials required for encrypted volumes.',
      uefiSecureBootNote: 'Use Microsoft-signed Windows ADK WinPE bootloaders to maintain UEFI Secure Boot compatibility.',
      includedFiles: files,
    };
    const outPath = path.join(workDir, 'winpe_build_manifest.json');
    fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    return { manifestPath: outPath, manifest };
  }

  async buildWorkspace(workDir, driverPackDir = '', mode = 'Preview') {
    return this.engine.runAction('winpe_builder', mode === 'Apply' ? 'Apply' : 'Preview', {
      Operation: 'BuildWorkspace',
      Mode: mode,
      WorkDir: workDir,
      DriverPackDir: driverPackDir,
    });
  }

  async createIso(workDir, outputIso, mode = 'Preview') {
    return this.engine.runAction('winpe_builder', mode === 'Apply' ? 'Apply' : 'Preview', {
      Operation: 'CreateIso',
      Mode: mode,
      WorkDir: workDir,
      OutputIso: outputIso,
    });
  }

  async createUsb(opts = {}, mode = 'Preview') {
    if (mode === 'Apply') {
      validateUsbConfirmation(opts);
    }
    return this.engine.runAction('winpe_builder', mode === 'Apply' ? 'Apply' : 'Preview', {
      Operation: 'CreateUsb',
      Mode: mode,
      WorkDir: opts.workDir || '',
      DiskNumber: Number(opts.diskNumber ?? -1),
      ConfirmDeviceName: String(opts.confirmDeviceName || ''),
      TargetFriendlyName: String(opts.friendlyName || ''),
    });
  }

  async offlineInspect({ offlineWindowsDir = '', dumpDir = '' } = {}) {
    return this.engine.runAction('winpe_builder', 'Preview', {
      Operation: 'OfflineDiagnostics',
      Mode: 'Preview',
      OfflineWindowsDir: offlineWindowsDir,
      DumpDir: dumpDir,
    });
  }
}

module.exports = {
  RecoveryEngine,
  validateUsbConfirmation,
};
