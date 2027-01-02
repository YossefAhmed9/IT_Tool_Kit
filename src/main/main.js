const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ToolkitEngine } = require('./engine');
const { parseCliArgs, runCli } = require('./cli');
const {
  wrapIpcHandler,
  ALLOWED_DIAG_SCRIPTS,
  validateAiArgs,
  ALLOWED_NETWORK_ACTION_IDS,
  ALLOWED_OPEN_FOLDERS,
  ALLOWED_CLEANUP_MODES,
  validateSettingsPartial,
  validateCanonicalPath,
  validateActionParams,
  validateReportBasename,
  validatePositiveInt,
  validateSafeSlug,
  validateUninstallAppPayload,
  validateInstallerUninstallArgs,
  validateDiagTestId,
} = require('./ipc/validators');

const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const VALID_ACTION_MODES = new Set(['Preview', 'Apply', 'Undo']);

function isPlainObject(val) {
  if (val === null || typeof val !== 'object') return false;
  if (Object.prototype.toString.call(val) !== '[object Object]') return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function validateSafeStringArray(arr, label, maxItemLen = 128) {
  if (!Array.isArray(arr)) {
    throw new Error(`${label} must be an array`);
  }
  return arr.map((item) => {
    if (typeof item !== 'string' || item.trim().length === 0 || item.includes('\0') || item.length > maxItemLen) {
      throw new Error(`Invalid entry in ${label}`);
    }
    return item;
  });
}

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
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!/^file:\/\//i.test(url) || !url.replace(/\\/g, '/').toLowerCase().includes('/src/renderer/index.html')) {
      event.preventDefault();
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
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

function registerIpc() {
  const handleIpc = (channel, handler, validateArgs) => {
    ipcMain.handle(channel, wrapIpcHandler(channel, {
      getMainWindow: () => mainWindow,
      validateArgs,
      handler,
    }));
  };

  handleIpc('window:minimize', () => mainWindow?.minimize());
  handleIpc('window:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  handleIpc('window:close', () => mainWindow?.close());

  const noAutoElevate = process.argv.includes('--no-auto-elevate') || process.env.ITTOOLKIT_NO_AUTO_ELEVATE === '1';

  handleIpc('system:info', () => ({
    version: app.getVersion(),
    toolkitRoot: engine.toolkitRoot,
    writableRoot: engine.writableRoot,
    isReadOnlyUsb: engine.isReadOnlyUsb,
    isPackaged: app.isPackaged,
    noAutoElevate,
  }));
  handleIpc('system:status', () => engine.runScript('sys_status.ps1'));
  handleIpc('system:identity', async () => {
    const res = await engine.runScript('sys_identity.ps1');
    if (res.status === 'ok') engine.lastIdentity = res.data || {};
    return res;
  });
  handleIpc('system:metrics', async () => {
    const res = await engine.runScript('sys_metrics.ps1', [], 120000, null, { silent: true });
    if (res.status === 'ok') engine.lastMetrics = res.data || {};
    return res;
  });
  handleIpc('system:elevate', async () => {
    const ok = await engine.elevate();
    if (ok) app.quit();
    return ok;
  });
  handleIpc('system:openPath', (_e, targetPath) => shell.openPath(targetPath), ([targetPath]) => [
    validateCanonicalPath(targetPath, { forOpenPath: true }),
  ]);
  handleIpc('system:openExternal', (_e, rawUrl) => {
    const url = String(rawUrl || '').trim();
    if (!/^https?:\/\//i.test(url) || /[\s\x00-\x1f\x7f]/.test(url)) return false;
    return shell.openExternal(url).then(() => true).catch(() => false);
  });
  handleIpc('system:openFolder', (_e, kind) => {
    const known = {
      logs: path.join(engine.writableRoot, 'logs'),
      reports: path.join(engine.writableRoot, 'reports'),
      config: path.join(engine.writableRoot, 'config'),
      root: engine.externalRoot,
    };
    return shell.openPath(known[kind]);
  }, ([kind]) => {
    if (typeof kind !== 'string' || !ALLOWED_OPEN_FOLDERS.has(kind)) {
      throw new Error(`Disallowed folder kind: ${String(kind)}`);
    }
    return [kind];
  });

  handleIpc('catalog:load', () => engine.loadCatalog());
  handleIpc('catalog:saveUserPreset', (_e, name, apps) => engine.saveUserPreset(name, apps), ([name, apps]) => {
    if (typeof name !== 'string' || name.trim().length === 0 || name.includes('\0') || name.trim().length > 80) {
      throw new Error('Preset name must be a non-empty string up to 80 characters');
    }
    return [name.trim(), validateSafeStringArray(apps, 'apps', 128)];
  });

  handleIpc('actions:list', () => engine.loadActions());
  handleIpc('actions:run', (_e, id, mode, params) => engine.runAction(id, mode, params), ([id, mode = 'Apply', params]) => {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error('Invalid action id');
    }
    if (!VALID_ACTION_MODES.has(mode)) {
      throw new Error(`Invalid action mode: ${String(mode)}`);
    }
    const action = engine.loadActions().actions.find((a) => a.id === id);
    if (!action) {
      throw new Error(`Unknown action: ${id}`);
    }
    const safeParams = validateActionParams(action, params);
    return [id, mode, safeParams];
  });
  handleIpc('actions:getUndoIds', () => engine.getUndoIds());

  handleIpc('integrity:status', () => engine.integrityStatus);
  handleIpc('integrity:regenerate', () => engine.regenerateIntegrity());

  handleIpc('installer:run', (_e, appIds, env) => engine.installApps(appIds, env), ([appIds, env]) => {
    const safeIds = validateSafeStringArray(appIds, 'appIds', 128);
    if (env !== undefined && env !== null && !isPlainObject(env)) {
      throw new Error('Installer env must be a plain object');
    }
    return [safeIds, env ? {
      isAdmin: Boolean(env.isAdmin),
      internetUp: Boolean(env.internetUp),
      wingetAvailable: Boolean(env.wingetAvailable),
    } : {}];
  });
  handleIpc('installer:cancel', () => engine.cancelInstall());
  handleIpc('installer:uninstall', (_e, args) => engine.runScript('uninstall_run.ps1', args), ([args]) => [
    validateInstallerUninstallArgs(args),
  ]);
  handleIpc('installer:getInstalledStatus', () => engine.detectInstalledCatalogApps());
  handleIpc('installer:savePending', (_e, appIds, autoStart) => engine.savePendingInstall(appIds, autoStart), ([appIds, autoStart = true]) => {
    const safeIds = Array.isArray(appIds) && appIds.length === 0 ? [] : validateSafeStringArray(appIds, 'appIds', 128);
    if (typeof autoStart !== 'boolean') {
      throw new Error('autoStart must be a boolean');
    }
    return [safeIds, autoStart];
  });
  handleIpc('installer:consumePending', () => engine.consumePendingInstall());

  handleIpc('apps:scan', () => engine.scanInventory());
  handleIpc('apps:getLast', () => engine.lastInventory || []);
  handleIpc('apps:checkHealth', (_e, appObj, online) => engine.checkAppHealth(appObj, online), ([appObj, online = false]) => {
    if (!isPlainObject(appObj)) {
      throw new Error('App payload must be a plain object');
    }
    for (const field of ['id', 'catalogId', 'name', 'wingetId', 'exePath', 'installLocation', 'displayIcon', 'version']) {
      if (appObj[field] !== undefined && appObj[field] !== null) {
        if (typeof appObj[field] !== 'string' || appObj[field].includes('\0')) {
          throw new Error(`Invalid ${field} field in app health payload`);
        }
      }
    }
    if (online !== undefined && typeof online !== 'boolean') {
      throw new Error('online flag must be a boolean');
    }
    return [{ ...appObj }, Boolean(online)];
  });
  handleIpc('apps:fix', (_e, appObj, env) => engine.fixApp(appObj, env), ([appObj, env]) => {
    const safeApp = validateUninstallAppPayload(appObj, engine.lastInventory);
    if (env !== undefined && env !== null && !isPlainObject(env)) {
      throw new Error('env must be a plain object');
    }
    return [safeApp, env || {}];
  });
  handleIpc('apps:repair', (_e, appObj, env) => engine.repairApp(appObj, env), ([appObj, env]) => {
    const safeApp = validateUninstallAppPayload(appObj, engine.lastInventory);
    if (env !== undefined && env !== null && !isPlainObject(env)) {
      throw new Error('env must be a plain object');
    }
    return [safeApp, env || {}];
  });
  handleIpc('apps:uninstall', (_e, appObj) => engine.uninstallApp(appObj), ([appObj]) => [
    validateUninstallAppPayload(appObj, engine.lastInventory),
  ]);
  handleIpc('apps:exportCsv', (_e, apps) => engine.exportInventoryCsv(apps), ([apps]) => {
    if (!Array.isArray(apps)) {
      throw new Error('apps must be an array');
    }
    return [apps];
  });

  handleIpc('diagnose:runAll', () => engine.runDiagnosticsAll());
  handleIpc('diagnose:runOne', (_e, script, testId) => {
    const args = testId ? ['-Test', testId] : [];
    if (script === 'diag_drivers.ps1') {
      args.push('-DriversRoot', engine.externalRoot);
      if (engine.settings.driverSourcePath) {
        args.push('-DriverSource', engine.settings.driverSourcePath);
      }
    }
    return engine.runScript(script, args);
  }, ([script, testId]) => {
    if (typeof script !== 'string' || !ALLOWED_DIAG_SCRIPTS.has(script)) {
      throw new Error(`Disallowed diagnostic script: ${String(script)}`);
    }
    return [script, validateDiagTestId(testId)];
  });
  handleIpc('diagnose:getLast', () => engine.loadLastScan());

  handleIpc('repair:run', (_e, actionId) => engine.runRepair(actionId), ([actionId]) => [
    validateSafeSlug(actionId, 80),
  ]);

  handleIpc('cleanup:checkAll', (_e, isAdmin) => engine.checkCleanupAll(isAdmin), ([isAdmin = false]) => [
    Boolean(isAdmin),
  ]);
  handleIpc('cleanup:runTask', (_e, taskId, mode) => engine.runCleanupTask(taskId, mode), ([taskId, mode]) => {
    if (typeof mode !== 'string' || !ALLOWED_CLEANUP_MODES.has(mode)) {
      throw new Error(`Disallowed cleanup mode: ${String(mode)}`);
    }
    return [validateSafeSlug(taskId, 80), mode];
  });
  handleIpc('cleanup:runAll', (_e, mode) => engine.runCleanupAll(mode), ([mode]) => {
    if (typeof mode !== 'string' || !ALLOWED_CLEANUP_MODES.has(mode)) {
      throw new Error(`Disallowed cleanup mode: ${String(mode)}`);
    }
    return [mode];
  });
  handleIpc('cleanup:getLast', () => engine.loadLastCleanup());

  handleIpc('ai:runTab', (_e, script, args) => engine.runScript(script, args || [], 600000), ([script, args]) => {
    const safeArgs = validateAiArgs(script, args);
    return [script, safeArgs];
  });
  handleIpc('ai:listEnvs', () => engine.runScript('ai_env_list.ps1'));
  handleIpc('ai:deleteEnv', (_e, template) => engine.runScript('ai_env_delete.ps1', ['-Template', template]), ([template]) => [
    validateSafeSlug(template),
  ]);

  handleIpc('internals:listProcesses', () => engine.runScript('sys_processes.ps1', [], 60000, null, { silent: true }));
  handleIpc('internals:inspectProcess', (_e, pid) => engine.runScript('sys_processes.ps1', ['-InspectPid', String(pid)], 30000, null, { silent: true }), ([pid]) => [
    validatePositiveInt(pid, 1, 4194304),
  ]);
  handleIpc('internals:pickPath', async (_e, kind) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: [kind === 'folder' ? 'openDirectory' : 'openFile'],
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return '';
    return res.filePaths[0];
  }, ([kind = 'file']) => {
    if (kind !== 'folder' && kind !== 'file') {
      throw new Error(`Invalid pickPath kind: ${String(kind)}`);
    }
    return [kind];
  });

  handleIpc('storage:analyzeSpace', (_e, rootPath, opts = {}) => {
    const args = ['-RootPath', String(rootPath || 'C:\\')];
    if (opts.topFolders) args.push('-TopFolders', String(opts.topFolders));
    if (opts.topFiles) args.push('-TopFiles', String(opts.topFiles));
    if (opts.maxSeconds) args.push('-MaxSeconds', String(opts.maxSeconds));
    return engine.runScript('storage_space_analyzer.ps1', args, 90000, null, { silent: true });
  }, ([rootPath, opts]) => {
    const safeRoot = validateCanonicalPath(rootPath || 'C:\\', { mustExist: false });
    const safeOpts = {};
    if (opts !== undefined && opts !== null) {
      if (!isPlainObject(opts)) {
        throw new Error('storage:analyzeSpace opts must be a plain object');
      }
      if (opts.topFolders !== undefined && opts.topFolders !== null) {
        safeOpts.topFolders = validatePositiveInt(opts.topFolders, 1, 1000);
      }
      if (opts.topFiles !== undefined && opts.topFiles !== null) {
        safeOpts.topFiles = validatePositiveInt(opts.topFiles, 1, 5000);
      }
      if (opts.maxSeconds !== undefined && opts.maxSeconds !== null) {
        safeOpts.maxSeconds = validatePositiveInt(opts.maxSeconds, 1, 300);
      }
    }
    return [safeRoot, safeOpts];
  });
  handleIpc('storage:getDisksSmart', () => engine.runScript('storage_disks_smart.ps1', [], 30000, null, { silent: true }));
  handleIpc('storage:openDiskMgmt', () => {
    try {
      const child = spawn('mmc.exe', ['diskmgmt.msc'], { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      return true;
    } catch (_) {
      return false;
    }
  });

  handleIpc('reports:list', () => engine.listReports());
  handleIpc('reports:generate', (_e, opts) => engine.generateReport({ ...opts, renderPdfFn: renderHtmlToPdf }), ([opts]) => {
    if (opts === undefined || opts === null) return [{}];
    if (!isPlainObject(opts)) {
      throw new Error('reports:generate opts must be a plain object');
    }
    const safe = {};
    for (const field of ['lab', 'room', 'technician']) {
      if (opts[field] !== undefined && opts[field] !== null) {
        if (typeof opts[field] !== 'string' || opts[field].includes('\0') || opts[field].length > 160) {
          throw new Error(`Invalid ${field} field`);
        }
        safe[field] = opts[field];
      }
    }
    return [safe];
  });
  handleIpc('reports:mergeCsv', (_e, files) => engine.mergeReportsCsv(files), ([files]) => {
    if (!Array.isArray(files)) {
      throw new Error('files must be an array');
    }
    const reportsDir = path.join(engine.writableRoot, 'reports');
    return [files.map((f) => validateReportBasename(f, reportsDir))];
  });

  handleIpc('settings:get', () => engine.settings);
  handleIpc('settings:update', (_e, partial) => engine.saveSettings(partial), ([partial]) => [
    validateSettingsPartial(partial),
  ]);

  handleIpc('logs:list', () => engine.logEntries);
  handleIpc('logs:audit', () => engine.readAuditJournal());
  handleIpc('logs:path', () => engine.logFilePath);
  handleIpc('logs:export', () => engine.exportSessionLog());

  handleIpc('scripts:cancel', (_e, runId) => engine.cancelProcess(runId), ([runId]) => [
    validateSafeSlug(runId, 80),
  ]);

  handleIpc('network:runTool', (_e, actionId, params, runId) => {
    const callParams = runId ? { ...params, _runId: runId } : params;
    return engine.runAction(actionId, 'Apply', callParams);
  }, ([actionId, params, runId]) => {
    if (typeof actionId !== 'string' || !ALLOWED_NETWORK_ACTION_IDS.has(actionId)) {
      throw new Error(`Disallowed network action: ${String(actionId)}`);
    }
    const action = engine.loadActions().actions.find((a) => a.id === actionId);
    if (!action) {
      throw new Error(`Unknown network action: ${actionId}`);
    }
    const safeParams = validateActionParams(action, params);
    const safeRunId = (runId !== undefined && runId !== null && runId !== '')
      ? validateSafeSlug(runId, 80)
      : null;
    return [actionId, safeParams, safeRunId];
  });
  handleIpc('network:listProfiles', () => engine.network.listProfiles());
  handleIpc('network:saveProfile', (_e, profile) => engine.network.saveProfile(profile), ([profile]) => {
    if (!isPlainObject(profile)) {
      throw new Error('Network profile must be a plain object');
    }
    return [profile];
  });
  handleIpc('network:deleteProfile', (_e, profileId) => engine.network.deleteProfile(profileId), ([profileId]) => [
    validateSafeSlug(profileId, 64),
  ]);
  handleIpc('network:exportProfiles', async (_e, profileIds) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.join(engine.writableRoot, 'reports', 'network_profiles.json'),
      filters: [{ name: 'JSON Files', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    return engine.network.exportProfilesToJson(profileIds, res.filePath);
  }, ([profileIds]) => {
    if (profileIds === undefined || profileIds === null) return [undefined];
    if (!Array.isArray(profileIds)) {
      throw new Error('profileIds must be an array');
    }
    return [profileIds.map((id) => validateSafeSlug(id, 64))];
  });
  handleIpc('network:importProfiles', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'JSON Files', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: false, canceled: true };
    const filePath = res.filePaths[0];
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      throw new Error('Selected path is not a file');
    }
    if (stat.size > MAX_IMPORT_BYTES) {
      throw new Error('Profile import file exceeds 2 MB limit');
    }
    const content = fs.readFileSync(filePath, 'utf8');
    return engine.network.importProfilesFromJson(content);
  });
  handleIpc('network:runBundle', (_e, opts) => engine.network.runDiagnosticBundle(opts || {}), ([opts]) => {
    if (opts === undefined || opts === null) return [{}];
    if (!isPlainObject(opts)) {
      throw new Error('network:runBundle opts must be a plain object');
    }
    const safeOpts = { ...opts };
    if (safeOpts.profileId !== undefined && safeOpts.profileId !== null && safeOpts.profileId !== '') {
      safeOpts.profileId = validateSafeSlug(safeOpts.profileId, 64);
    }
    if (safeOpts.runId !== undefined && safeOpts.runId !== null && safeOpts.runId !== '') {
      safeOpts.runId = validateSafeSlug(safeOpts.runId, 80);
    }
    if (safeOpts.checks !== undefined && safeOpts.checks !== null) {
      if (!Array.isArray(safeOpts.checks)) {
        throw new Error('checks must be an array');
      }
      safeOpts.checks = safeOpts.checks.map((c) => {
        if (typeof c !== 'string' || !ALLOWED_NETWORK_ACTION_IDS.has(c)) {
          throw new Error(`Disallowed network bundle check: ${String(c)}`);
        }
        return c;
      });
    }
    return [safeOpts];
  });

  handleIpc('troubleshoot:listWorkflows', () => engine.troubleshoot.loadWorkflows());
  handleIpc('troubleshoot:runWorkflow', (_e, workflowId, opts) => engine.troubleshoot.runWorkflow(workflowId, opts || {}), ([workflowId, opts]) => {
    const safeWfId = validateSafeSlug(workflowId);
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new Error('troubleshoot:runWorkflow opts must be a plain object');
    }
    return [safeWfId, opts || {}];
  });
  handleIpc('troubleshoot:verifyRemediation', (_e, sessionId, actionId, actionResult) => engine.troubleshoot.verifyRemediation(sessionId, actionId, actionResult), ([sessionId, actionId, actionResult]) => {
    const safeSessionId = validateSafeSlug(sessionId, 80);
    const safeActionId = validateSafeSlug(actionId, 80);
    if (actionResult !== undefined && actionResult !== null && !isPlainObject(actionResult)) {
      throw new Error('actionResult must be a plain object');
    }
    return [safeSessionId, safeActionId, actionResult || {}];
  });
  handleIpc('troubleshoot:listHistory', (_e, limit) => engine.troubleshoot.listHistory(limit), ([limit]) => [
    limit !== undefined && limit !== null ? validatePositiveInt(limit, 1, 200) : 50,
  ]);
  handleIpc('troubleshoot:exportSession', (_e, sessionId) => engine.troubleshoot.exportSession(sessionId), ([sessionId]) => [
    validateSafeSlug(sessionId, 80),
  ]);
}

app.on('before-quit', () => engine?.cancelAllProcesses());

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

app.on('window-all-closed', () => app.quit());
