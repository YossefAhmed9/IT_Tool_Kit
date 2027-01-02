const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ToolkitEngine, DEFAULT_SETTINGS } = require('./engine');
const { parseCliArgs, runCli } = require('./cli');
const {
  isPlainObject,
  createSecureIpcRegistrar,
  assertSafeId,
  validateOpenPath,
  validateOpenFolder,
  validateDiagRunOne,
  validateAiTabCall,
  validateAiDeleteEnv,
  validateSettingsPartial,
  validateActionRun,
  validateReportFileNames,
  validateWingetUninstallPayload,
} = require('./ipc/security');

const RENDERER_DIR = path.join(__dirname, '..', 'renderer');

let mainWindow = null;
let engine = null;
const cliArgs = parseCliArgs(process.argv, app.isPackaged);

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1100,
    minHeight: 700,
    frame: false,
    backgroundColor: '#14161A',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(RENDERER_DIR, 'index.html'));
}

async function renderHtmlToPdf(htmlPath, pdfPath) {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  try {
    await win.loadFile(htmlPath);
    const pdfBuf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
    fs.writeFileSync(pdfPath, pdfBuf);
  } finally {
    win.close();
  }
}

function assertStringArray(val, label, maxItems = 200) {
  if (!Array.isArray(val) || val.length > maxItems || val.some((x) => typeof x !== 'string')) {
    throw new Error(`Invalid ${label}: expected string array`);
  }
}

function registerIpc() {
  const ipc = createSecureIpcRegistrar(ipcMain, () => mainWindow, RENDERER_DIR);

  ipc.handle('window:minimize', () => mainWindow?.minimize());
  ipc.handle('window:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipc.handle('window:close', () => mainWindow?.close());

  const noAutoElevate = process.argv.includes('--no-auto-elevate') || process.env.ITTOOLKIT_NO_AUTO_ELEVATE === '1';

  ipc.handle('system:info', () => ({
    version: app.getVersion(),
    toolkitRoot: engine.toolkitRoot,
    writableRoot: engine.writableRoot,
    isReadOnlyUsb: engine.isReadOnlyUsb,
    isPackaged: app.isPackaged,
    noAutoElevate,
  }));
  ipc.handle('system:status', () => engine.runScript('sys_status.ps1'));
  ipc.handle('system:identity', async () => {
    const res = await engine.runScript('sys_identity.ps1');
    if (res.status === 'ok') engine.lastIdentity = res.data || {};
    return res;
  });
  ipc.handle('system:metrics', async () => {
    const res = await engine.runScript('sys_metrics.ps1', [], 120000, null, { silent: true });
    if (res.status === 'ok') engine.lastMetrics = res.data || {};
    return res;
  });
  ipc.handle('system:elevate', async () => {
    const ok = await engine.elevate();
    if (ok) app.quit();
    return ok;
  });
  ipc.handle('system:openPath', (args) => {
    validateOpenPath(args[0]);
  }, (_e, targetPath) => {
    const canonical = validateOpenPath(targetPath);
    return shell.openPath(canonical);
  });
  ipc.handle('system:openExternal', (_e, rawUrl) => {
    const url = String(rawUrl || '').trim();
    if (!/^https?:\/\//i.test(url)) return false;
    return shell.openExternal(url).then(() => true).catch(() => false);
  });
  ipc.handle('system:openFolder', (args) => {
    validateOpenFolder(args[0], { writableRoot: engine.writableRoot, externalRoot: engine.externalRoot });
  }, (_e, kindOrPath) => {
    const target = validateOpenFolder(kindOrPath, { writableRoot: engine.writableRoot, externalRoot: engine.externalRoot });
    return shell.openPath(target);
  });

  ipc.handle('catalog:load', () => engine.loadCatalog());
  ipc.handle('catalog:saveUserPreset', (args) => {
    if (typeof args[0] !== 'string' || !args[0].trim() || args[0].length > 100) {
      throw new Error('Invalid preset name');
    }
    assertStringArray(args[1], 'preset apps', 200);
  }, (_e, name, apps) => engine.saveUserPreset(name.trim(), apps));

  ipc.handle('actions:list', () => engine.loadActions());
  ipc.handle('actions:run', (args) => {
    validateActionRun(args[0], args[1], args[2]);
  }, (_e, id, mode, params) => engine.runAction(id, mode, params));
  ipc.handle('actions:getUndoIds', () => engine.getUndoIds());

  ipc.handle('integrity:status', () => engine.integrityStatus);
  ipc.handle('integrity:regenerate', () => engine.regenerateIntegrity());

  ipc.handle('installer:run', (args) => {
    assertStringArray(args[0], 'appIds', 200);
    if (args[1] !== undefined && !isPlainObject(args[1])) {
      throw new Error('Invalid installer env payload');
    }
  }, (_e, appIds, env) => engine.installApps(appIds, env || {}));
  ipc.handle('installer:cancel', () => engine.cancelInstall());
  ipc.handle('installer:uninstall', (args) => {
    validateWingetUninstallPayload(args[0]);
  }, (_e, payload) => {
    const psArgs = validateWingetUninstallPayload(payload);
    return engine.runScript('uninstall_run.ps1', psArgs);
  });
  ipc.handle('installer:getInstalledStatus', () => engine.detectInstalledCatalogApps());
  ipc.handle('installer:savePending', (args) => {
    assertStringArray(args[0], 'pending appIds', 200);
    if (args[1] !== undefined && typeof args[1] !== 'boolean') {
      throw new Error('Invalid autoStart flag');
    }
  }, (_e, appIds, autoStart) => engine.savePendingInstall(appIds, autoStart));
  ipc.handle('installer:consumePending', () => engine.consumePendingInstall());

  ipc.handle('apps:scan', () => engine.scanInventory());
  ipc.handle('apps:getLast', () => engine.lastInventory || []);
  ipc.handle('apps:checkHealth', (args) => {
    if (!isPlainObject(args[0])) throw new Error('Invalid app object');
    if (args[1] !== undefined && typeof args[1] !== 'boolean') throw new Error('Invalid online flag');
  }, (_e, appObj, online) => engine.checkAppHealth(appObj, online));
  ipc.handle('apps:fix', (args) => {
    if (!isPlainObject(args[0])) throw new Error('Invalid app object');
    if (args[1] !== undefined && !isPlainObject(args[1])) throw new Error('Invalid env object');
  }, (_e, appObj, env) => engine.fixApp(appObj, env || {}));
  ipc.handle('apps:repair', (args) => {
    if (!isPlainObject(args[0])) throw new Error('Invalid app object');
    if (args[1] !== undefined && !isPlainObject(args[1])) throw new Error('Invalid env object');
  }, (_e, appObj, env) => engine.repairApp(appObj, env || {}));
  ipc.handle('apps:uninstall', (args) => {
    if (!isPlainObject(args[0])) throw new Error('Invalid app object');
  }, (_e, appObj) => engine.uninstallApp(appObj));
  ipc.handle('apps:exportCsv', (args) => {
    if (!Array.isArray(args[0])) throw new Error('Invalid apps array');
  }, (_e, apps) => engine.exportInventoryCsv(apps));

  ipc.handle('diagnose:runAll', () => engine.runDiagnosticsAll());
  ipc.handle('diagnose:runOne', (args) => {
    validateDiagRunOne(args[0], args[1]);
  }, (_e, script, testId) => {
    const psArgs = testId ? ['-Test', testId] : [];
    if (script === 'diag_drivers.ps1') {
      psArgs.push('-DriversRoot', engine.externalRoot);
      if (engine.settings.driverSourcePath) {
        psArgs.push('-DriverSource', engine.settings.driverSourcePath);
      }
    }
    return engine.runScript(script, psArgs);
  });
  ipc.handle('diagnose:getLast', () => engine.loadLastScan());

  ipc.handle('repair:run', (args) => {
    assertSafeId(args[0], 'repair actionId');
  }, (_e, actionId) => engine.runRepair(actionId));

  ipc.handle('cleanup:checkAll', (args) => {
    if (args[0] !== undefined && typeof args[0] !== 'boolean') throw new Error('Invalid isAdmin flag');
  }, (_e, isAdmin) => engine.checkCleanupAll(Boolean(isAdmin)));
  ipc.handle('cleanup:runTask', (args) => {
    assertSafeId(args[0], 'cleanup taskId');
    if (!['Check', 'Apply', 'Persist', 'Remove'].includes(args[1])) {
      throw new Error(`Invalid cleanup mode: ${String(args[1])}`);
    }
  }, (_e, taskId, mode) => engine.runCleanupTask(taskId, mode));
  ipc.handle('cleanup:runAll', (args) => {
    if (!['Check', 'Apply', 'Persist', 'Remove'].includes(args[0])) {
      throw new Error(`Invalid cleanup mode: ${String(args[0])}`);
    }
  }, (_e, mode) => engine.runCleanupAll(mode));
  ipc.handle('cleanup:getLast', () => engine.loadLastCleanup());

  ipc.handle('ai:runTab', (args) => {
    validateAiTabCall(args[0], args[1]);
  }, (_e, script, scriptArgs) => engine.runScript(script, Array.isArray(scriptArgs) ? scriptArgs : [], 600000));
  ipc.handle('ai:listEnvs', () => engine.runScript('ai_env_list.ps1'));
  ipc.handle('ai:deleteEnv', (args) => {
    validateAiDeleteEnv(args[0]);
  }, (_e, template) => engine.runScript('ai_env_delete.ps1', ['-Template', template]));

  ipc.handle('internals:listProcesses', () => engine.runScript('sys_processes.ps1', [], 60000, null, { silent: true }));
  ipc.handle('internals:inspectProcess', (args) => {
    const pid = Number(args[0]);
    if (!Number.isInteger(pid) || pid < 0 || pid > 4194304) {
      throw new Error('Invalid PID');
    }
  }, (_e, pid) => engine.runScript('sys_processes.ps1', ['-InspectPid', String(Number(pid))], 30000, null, { silent: true }));
  ipc.handle('internals:pickPath', async (_e, kind) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: [kind === 'folder' ? 'openDirectory' : 'openFile'],
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return '';
    return res.filePaths[0];
  });

  ipc.handle('storage:analyzeSpace', (args) => {
    if (args[0] !== undefined && args[0] !== null && typeof args[0] !== 'string') {
      throw new Error('Invalid rootPath');
    }
    if (args[1] !== undefined && args[1] !== null && !isPlainObject(args[1])) {
      throw new Error('Invalid analyzeSpace options');
    }
  }, (_e, rootPath, opts = {}) => {
    const psArgs = ['-RootPath', String(rootPath || 'C:\\')];
    if (opts.topFolders) {
      const n = Math.max(1, Math.min(200, Math.round(Number(opts.topFolders) || 25)));
      psArgs.push('-TopFolders', String(n));
    }
    if (opts.topFiles) {
      const n = Math.max(1, Math.min(500, Math.round(Number(opts.topFiles) || 50)));
      psArgs.push('-TopFiles', String(n));
    }
    if (opts.maxSeconds) {
      const n = Math.max(5, Math.min(300, Math.round(Number(opts.maxSeconds) || 25)));
      psArgs.push('-MaxSeconds', String(n));
    }
    return engine.runScript('storage_space_analyzer.ps1', psArgs, 90000, null, { silent: true });
  });
  ipc.handle('storage:getDisksSmart', () => engine.runScript('storage_disks_smart.ps1', [], 30000, null, { silent: true }));
  ipc.handle('storage:openDiskMgmt', () => {
    try {
      const child = spawn('mmc.exe', ['diskmgmt.msc'], { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      return true;
    } catch (_) {
      return false;
    }
  });

  // Network Toolbox (M1)
  ipc.handle('network:run', (args) => {
    assertSafeId(args[0], 'network actionId');
    if (args[1] !== undefined && args[1] !== null && !isPlainObject(args[1])) {
      throw new Error('Invalid network params');
    }
  }, (_e, actionId, params) => engine.network.runNetworkAction(actionId, params || {}));
  ipc.handle('network:cancel', () => engine.network.cancelActiveTask());
  ipc.handle('network:listProfiles', () => engine.network.listProfiles());
  ipc.handle('network:saveProfile', (args) => {
    if (!isPlainObject(args[0])) throw new Error('Invalid network profile');
  }, (_e, profile) => engine.network.saveProfile(profile));
  ipc.handle('network:deleteProfile', (args) => {
    assertSafeId(args[0], 'profileId');
  }, (_e, id) => engine.network.deleteProfile(id));
  ipc.handle('network:exportProfiles', () => engine.network.exportProfiles());
  ipc.handle('network:importProfiles', (args) => {
    if (typeof args[0] !== 'string' || args[0].length > 256000) {
      throw new Error('Invalid profiles import payload');
    }
  }, (_e, rawJson) => engine.network.importProfiles(rawJson));
  ipc.handle('network:runBundle', (args) => {
    if (args[0] !== undefined && args[0] !== null && !isPlainObject(args[0])) {
      throw new Error('Invalid bundle options');
    }
  }, (_e, opts) => engine.network.runDiagnosticBundle(opts || {}));

  // M2 — Guided Troubleshooting
  ipc.handle('troubleshoot:list', () => engine.troubleshoot.listWorkflows());
  ipc.handle('troubleshoot:sessions', () => engine.troubleshoot.listSessions());
  ipc.handle('troubleshoot:diagnose', (args) => {
    assertSafeId(args[0], 'workflowId');
    if (args[1] !== undefined && args[1] !== null && !isPlainObject(args[1])) throw new Error('Invalid params');
  }, (_e, workflowId, params) => engine.troubleshoot.runDiagnosis(workflowId, params || {}));
  ipc.handle('troubleshoot:previewAction', (args) => {
    assertSafeId(args[0], 'sessionId');
    assertSafeId(args[1], 'actionId');
  }, (_e, sessionId, actionId, params) => engine.troubleshoot.previewAction(sessionId, actionId, isPlainObject(params) ? params : {}));
  ipc.handle('troubleshoot:applyAction', (args) => {
    assertSafeId(args[0], 'sessionId');
    assertSafeId(args[1], 'actionId');
    if (typeof args[3] !== 'boolean') throw new Error('Explicit boolean approved flag required');
  }, (_e, sessionId, actionId, params, approved) => engine.troubleshoot.applyAction(sessionId, actionId, isPlainObject(params) ? params : {}, { approved }));
  ipc.handle('troubleshoot:undoAction', (args) => {
    assertSafeId(args[0], 'sessionId');
    assertSafeId(args[1], 'actionId');
  }, (_e, sessionId, actionId) => engine.troubleshoot.undoAction(sessionId, actionId));
  ipc.handle('troubleshoot:verify', (args) => {
    assertSafeId(args[0], 'sessionId');
  }, (_e, sessionId) => engine.troubleshoot.verifySession(sessionId));
  ipc.handle('troubleshoot:export', (args) => {
    assertSafeId(args[0], 'sessionId');
  }, (_e, sessionId) => engine.troubleshoot.exportSession(sessionId));

  // M3 — Packages & Update Center
  ipc.handle('packages:adapters', () => engine.packages.listAdapters());
  ipc.handle('packages:policy', () => engine.packages.getPolicy());
  ipc.handle('packages:setExclusion', (args) => {
    assertSafeId(args[0], 'packageId', 128);
    if (typeof args[1] !== 'boolean') throw new Error('Invalid excluded flag');
  }, (_e, pkgId, excluded) => engine.packages.setExclusion(pkgId, excluded));
  ipc.handle('packages:setPin', (args) => {
    assertSafeId(args[0], 'packageId', 128);
  }, (_e, pkgId, version) => engine.packages.setPin(pkgId, String(version || '')));
  ipc.handle('packages:setSchedule', (args) => {
    if (!isPlainObject(args[0])) throw new Error('Invalid schedule');
  }, (_e, sched) => engine.packages.setSchedule(sched));
  ipc.handle('packages:checkUpdates', (_e, opts) => engine.packages.checkUpdates(isPlainObject(opts) ? opts : {}));
  ipc.handle('packages:bulkUpdate', (args) => {
    if (!Array.isArray(args[0])) throw new Error('Invalid updates array');
  }, (_e, items, opts) => engine.packages.bulkUpdate(items, isPlainObject(opts) ? opts : {}));
  ipc.handle('packages:baselines', () => engine.packages.getBaselines());
  ipc.handle('packages:exportList', () => engine.packages.exportPackageList());
  ipc.handle('packages:importList', (args) => {
    if (typeof args[0] !== 'string' || args[0].length > 512000) throw new Error('Invalid import JSON');
  }, (_e, rawJson) => engine.packages.importPackageList(rawJson));
  ipc.handle('packages:cacheInfo', () => engine.packages.getCacheInfo());
  ipc.handle('packages:clearCache', () => engine.packages.clearCache());

  // M4 — Hardware (Drivers & Printers)
  ipc.handle('hardware:drivers', (args) => {
    assertSafeId(args[0], 'operation');
    if (args[1] !== undefined && !['Preview', 'Apply'].includes(args[1])) throw new Error('Invalid mode');
  }, (_e, op, mode, params) => engine.hardware.runDriverOp(op, mode || 'Preview', isPlainObject(params) ? params : {}));
  ipc.handle('hardware:printers', (args) => {
    assertSafeId(args[0], 'operation');
    if (args[1] !== undefined && !['Preview', 'Apply'].includes(args[1])) throw new Error('Invalid mode');
  }, (_e, op, mode, params) => engine.hardware.runPrinterOp(op, mode || 'Preview', isPlainObject(params) ? params : {}));
  ipc.handle('hardware:compareBackup', (args) => {
    if (!Array.isArray(args[0])) throw new Error('Invalid currentDrivers array');
    if (typeof args[1] !== 'string' || !args[1]) throw new Error('Invalid backupJsonPath');
  }, (_e, cur, bakPath) => engine.hardware.compareBackup(cur, bakPath));
  ipc.handle('hardware:exportPrinterReport', (_e, inv, diag) => engine.hardware.exportPrinterReport(inv, diag));

  // M5 — Provisioning Wizard
  ipc.handle('provisioning:listProfiles', () => engine.provisioning.listProfiles());
  ipc.handle('provisioning:saveCustomProfile', (args) => {
    if (!isPlainObject(args[0])) throw new Error('Invalid custom profile');
  }, (_e, prof) => engine.provisioning.saveCustomProfile(prof));
  ipc.handle('provisioning:preflight', (args) => {
    assertSafeId(args[0], 'profileId');
  }, (_e, profileId, cfg) => engine.provisioning.runPreflight(profileId, isPlainObject(cfg) ? cfg : {}));
  ipc.handle('provisioning:plan', (args) => {
    assertSafeId(args[0], 'profileId');
  }, (_e, profileId, cfg) => engine.provisioning.buildPlan(profileId, isPlainObject(cfg) ? cfg : {}));
  ipc.handle('provisioning:start', (args) => {
    assertSafeId(args[0], 'profileId');
  }, (_e, profileId, cfg) => engine.provisioning.startRun(profileId, isPlainObject(cfg) ? cfg : {}));
  ipc.handle('provisioning:resume', (_e, runId) => engine.provisioning.resumeRun(runId || null));
  ipc.handle('provisioning:cancel', () => engine.provisioning.cancelRun());
  ipc.handle('provisioning:status', () => engine.provisioning.getActiveRun());

  // M6 — Assets & Health Score V2
  ipc.handle('assets:list', () => engine.assets.listAssets());
  ipc.handle('assets:get', (args) => {
    assertSafeId(args[0], 'machineId');
  }, (_e, machineId) => engine.assets.getAsset(machineId));
  ipc.handle('assets:captureLocal', (_e, meta) => engine.assets.captureLocalAsset(isPlainObject(meta) ? meta : {}));
  ipc.handle('assets:saveMeta', (args) => {
    assertSafeId(args[0], 'machineId');
    if (!isPlainObject(args[1])) throw new Error('Invalid metadata');
  }, (_e, machineId, meta) => engine.assets.saveAssetMeta(machineId, meta));
  ipc.handle('assets:addMaintenance', (args) => {
    assertSafeId(args[0], 'machineId');
    if (!isPlainObject(args[1])) throw new Error('Invalid maintenance record');
  }, (_e, machineId, rec) => engine.assets.addMaintenanceRecord(machineId, rec));
  ipc.handle('assets:healthV2', (_e, weights) => engine.assets.getHealthV2(isPlainObject(weights) ? weights : null));
  ipc.handle('assets:export', (_e, machineId) => engine.assets.exportAssets(machineId || null));

  // M7 — Recovery (WinPE)
  ipc.handle('recovery:checkPrereqs', () => engine.recovery.checkPrereqs());
  ipc.handle('recovery:buildWorkspace', (args) => {
    if (typeof args[0] !== 'string') throw new Error('Invalid workDir');
  }, (_e, workDir, driverPackDir, mode) => engine.recovery.buildWorkspace(workDir, driverPackDir || '', mode || 'Preview'));
  ipc.handle('recovery:createIso', (args) => {
    if (typeof args[0] !== 'string' || typeof args[1] !== 'string') throw new Error('Invalid ISO paths');
  }, (_e, workDir, outputIso, mode) => engine.recovery.createIso(workDir, outputIso, mode || 'Preview'));
  ipc.handle('recovery:createUsb', (args) => {
    if (!isPlainObject(args[0])) throw new Error('Invalid USB options');
  }, (_e, opts, mode) => engine.recovery.createUsb(opts, mode || 'Preview'));
  ipc.handle('recovery:offlineInspect', (_e, opts) => engine.recovery.offlineInspect(isPlainObject(opts) ? opts : {}));

  // M8 — Fleet & MeshCentral
  ipc.handle('fleet:getConfig', () => engine.fleet.getConfig());
  ipc.handle('fleet:saveConfig', (args) => {
    if (!isPlainObject(args[0])) throw new Error('Invalid fleet config');
  }, (_e, partial) => engine.fleet.saveConfig(partial));
  ipc.handle('fleet:setSecret', (args) => {
    if (typeof args[0] !== 'string' || !args[0].trim()) throw new Error('Invalid secret');
  }, (_e, secret) => engine.fleet.setSecret(secret));
  ipc.handle('fleet:testConnection', () => engine.fleet.testConnection());
  ipc.handle('fleet:syncInventory', () => engine.fleet.syncInventory());
  ipc.handle('fleet:listDevices', () => engine.fleet.listDevices());
  ipc.handle('fleet:runDiagnostic', (args) => {
    if (!isPlainObject(args[0])) throw new Error('Invalid diagnostic payload');
  }, (_e, opts) => engine.fleet.runRemoteDiagnostic(opts));
  ipc.handle('fleet:runDeployment', (args) => {
    if (!isPlainObject(args[0])) throw new Error('Invalid deployment payload');
  }, (_e, opts) => engine.fleet.runRemoteDeployment(opts));
  ipc.handle('fleet:cancelJob', (args) => {
    assertSafeId(args[0], 'jobId');
  }, (_e, jobId) => engine.fleet.cancelJob(jobId));
  ipc.handle('fleet:listJobs', () => engine.fleet.listJobs());
  ipc.handle('fleet:dashboard', () => engine.fleet.getDashboard());

  // M9 — Advanced Diagnostics & Integrations
  ipc.handle('integrations:list', () => engine.integrations.listIntegrations());
  ipc.handle('integrations:runBuiltin', (args) => {
    assertSafeId(args[0], 'toolId');
  }, (_e, toolId, params) => engine.integrations.runBuiltinTool(toolId, isPlainObject(params) ? params : {}));
  ipc.handle('integrations:verifyExternal', (args) => {
    assertSafeId(args[0], 'toolId');
    if (typeof args[1] !== 'string') throw new Error('Invalid binary path');
  }, (_e, toolId, filePath, expectedSha) => engine.integrations.verifyExternalBinary(toolId, filePath, expectedSha || ''));
  ipc.handle('integrations:attachToAsset', (args) => {
    assertSafeId(args[1], 'toolId');
  }, (_e, machineId, toolId, result) => engine.integrations.attachOutputToAsset(machineId || null, toolId, result));

  ipc.handle('reports:list', () => engine.listReports());
  ipc.handle('reports:generate', (args) => {
    if (args[0] !== undefined && args[0] !== null && !isPlainObject(args[0])) {
      throw new Error('Invalid report options');
    }
  }, (_e, opts) => engine.generateReport({ ...(opts || {}), renderPdfFn: renderHtmlToPdf }));
  ipc.handle('reports:mergeCsv', (args) => {
    validateReportFileNames(args[0]);
  }, (_e, files) => engine.mergeReportsCsv(files));

  ipc.handle('settings:get', () => engine.settings);
  ipc.handle('settings:update', (args) => {
    validateSettingsPartial(args[0], DEFAULT_SETTINGS);
  }, (_e, partial) => engine.saveSettings(partial));

  ipc.handle('logs:list', () => engine.logEntries);
  ipc.handle('logs:audit', () => engine.readAuditJournal());
  ipc.handle('logs:path', () => engine.logFilePath);
  ipc.handle('logs:export', () => engine.exportSessionLog());
}

app.whenReady().then(async () => {
  engine = new ToolkitEngine({
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    resourcesPath: process.resourcesPath,
  });

  if (cliArgs.isCli) {
    const exitCode = await runCli(engine, cliArgs, { renderPdfFn: renderHtmlToPdf });
    process.stdout.write('', () => app.exit(exitCode));
    setTimeout(() => app.exit(exitCode), 150);
    return;
  }

  engine.on('log', (entry) => mainWindow?.webContents.send('logs:entry', entry));
  engine.on('audit', (entry) => mainWindow?.webContents.send('logs:auditEntry', entry));
  engine.on('progress', (data) => mainWindow?.webContents.send('scripts:progress', data));
  engine.on('settings', (settings) => mainWindow?.webContents.send('settings:changed', settings));
  engine.on('install:update', (data) => mainWindow?.webContents.send('install:update', data));

  registerIpc();
  createWindow();
});

app.on('before-quit', () => {
  if (engine) engine.cancelAllOperations();
});

app.on('window-all-closed', () => app.quit());
