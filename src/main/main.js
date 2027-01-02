const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ToolkitEngine } = require('./engine');
const { normalizeServerUrl } = require('./engine/fleet/meshctrl');
const { parseCliArgs, runCli } = require('./cli');
const {
  wrapIpcHandler,
  ALLOWED_DIAG_SCRIPTS,
  validateAiArgs,
  ALLOWED_NETWORK_ACTION_IDS,
  ALLOWED_ADV_DIAG_TOOL_IDS,
  ALLOWED_OPEN_FOLDERS,
  ALLOWED_CLEANUP_MODES,
  validateSettingsPartial,
  validateCanonicalPath,
  validateActionParams,
  validateReportBasename,
  validatePositiveInt,
  validateSafeSlug,
  validateSafeHostOrIp,
  validateUninstallAppPayload,
  validateInstallerUninstallArgs,
  validateDiagTestId,
  validateSafePackageId,
  validateSafeInfName,
  validateFleetConfig,
  validateCertFingerprint,
  validateFleetCtrlSignIn,
  validateFleetCtrlActionReq,
  validateWebUiTarget,
  validateMaintenanceRecord,
  validateProvisioningRequest,
  validateWinPeUsbRequest,
  validateBiosFilePath,
  validateBiosActionReq,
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

  // ── M3: Package Management ─────────────────────────────────────────────────
  const VALID_PKG_OPS = new Set(['Install', 'Upgrade', 'Uninstall', 'Rollback']);
  const VALID_PKG_SOURCES = new Set(['winget', 'msstore', 'choco', 'scoop', 'local']);
  const VALID_PKG_SCHEDULE_OPS = new Set(['Status', 'Enable', 'Disable']);
  const VALID_PKG_SCHEDULES = new Set(['Daily', 'Weekly']);
  const SAFE_PKG_VER_RE = /^[A-Za-z0-9.\-_+]{1,64}$/;
  const SAFE_TASK_NAME_RE = /^[A-Za-z0-9_-]{3,64}$/;
  const VALID_HW_FILTERS = new Set(['All', 'Problems', 'ThirdParty', 'Unsigned']);
  const VALID_PRINTER_OPS = new Set([
    'List', 'TestConnectivity', 'ListJobs', 'ClearJob', 'ClearQueue',
    'RestartSpooler', 'AddNetworkPrinter', 'RemovePrinter', 'InstallDriver',
    'SetDefault', 'PrintTestPage',
  ]);
  const VALID_WINPE_OFFLINE_OPS = new Set([
    'InspectDisksAndImages', 'OfflineDriverExport', 'CrashDumpCheck',
    'BootRepairDiag', 'SafeDataCopy',
  ]);
  const VALID_FLEET_DEPLOY_MODES = new Set(['Check', 'Apply', 'Persist', 'Remove', 'Undo']);
  const VALID_FLEET_ROLES = new Set(['viewer', 'operator', 'admin']);
  const CTRL_CHAR_RE = /[\x00-\x1F\x7F]/;
  const TRAVERSAL_RE = /(^|[\\/])\.\.([\\/]|$)/;
  const WINPE_CMD_META_RE = /["&|<>^%!;\`$]/;
  const PROHIBITED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  const validateSafeText = (val, label, maxLen = 220, allowEmpty = false) => {
    if (typeof val !== 'string' || CTRL_CHAR_RE.test(val) || val.length > maxLen) {
      throw new Error(`Invalid ${label}`);
    }
    const trimmed = val.trim();
    if (!allowEmpty && !trimmed) throw new Error(`${label} must be non-empty`);
    return trimmed;
  };

  const validateWinPePath = (val, label, { allowEmpty = false, forCmdExe = false } = {}) => {
    if (val === undefined || val === null || val === '') {
      if (allowEmpty) return '';
      throw new Error(`${label} is required`);
    }
    if (typeof val !== 'string' || CTRL_CHAR_RE.test(val) || val.length > 500) {
      throw new Error(`Invalid ${label}`);
    }
    const trimmed = val.trim();
    if (!allowEmpty && !trimmed) throw new Error(`${label} is required`);
    if (TRAVERSAL_RE.test(trimmed)) throw new Error(`${label} must not contain path traversal segments`);
    if (forCmdExe && WINPE_CMD_META_RE.test(trimmed)) throw new Error(`${label} contains disallowed characters`);
    return trimmed;
  };

  handleIpc('packages:listSources', () => engine.packages.listSources());
  handleIpc('packages:scanUpdates', (_e, opts) => engine.packages.scanUpdates(opts), ([opts]) => {
    if (opts === undefined || opts === null) return [{}];
    if (!isPlainObject(opts)) throw new Error('packages:scanUpdates opts must be a plain object');
    const clean = {};
    for (const k of ['offlineMode', 'includeInstalled', 'inspectSignatures']) {
      if (opts[k] !== undefined && opts[k] !== null) {
        if (typeof opts[k] !== 'boolean') throw new Error(`${k} must be a boolean`);
        clean[k] = opts[k];
      }
    }
    return [clean];
  });
  handleIpc('packages:applyOperation', (_e, req) => engine.packages.applyOperation(req), ([req]) => {
    if (!isPlainObject(req)) throw new Error('packages:applyOperation request must be a plain object');
    const clean = {
      packageId: validateSafePackageId(req.packageId),
    };
    if (typeof req.operation !== 'string' || !VALID_PKG_OPS.has(req.operation)) {
      throw new Error(`Invalid package operation: ${String(req.operation)}`);
    }
    clean.operation = req.operation;
    if (req.version !== undefined && req.version !== null && req.version !== '') {
      if (typeof req.version !== 'string' || !SAFE_PKG_VER_RE.test(req.version)) {
        throw new Error('Invalid package version');
      }
      clean.version = req.version;
    }
    if (req.source !== undefined && req.source !== null && req.source !== '') {
      const src = typeof req.source === 'string' ? req.source.trim().toLowerCase() : '';
      if (!VALID_PKG_SOURCES.has(src)) throw new Error(`Invalid package source: ${String(req.source)}`);
      clean.source = src;
    }
    if (req.mode !== undefined && req.mode !== null && req.mode !== '') {
      if (!VALID_ACTION_MODES.has(req.mode)) throw new Error(`Invalid mode: ${String(req.mode)}`);
      clean.mode = req.mode;
    }
    for (const k of ['silent', 'downloadOnly', 'force']) {
      if (req[k] !== undefined && req[k] !== null) {
        if (typeof req[k] !== 'boolean') throw new Error(`${k} must be a boolean`);
        clean[k] = req[k];
      }
    }
    return [clean];
  });
  handleIpc('packages:bulkUpdate', (_e, items, opts) => engine.packages.bulkUpdate(items, opts), ([items, opts]) => {
    if (!Array.isArray(items) || items.length > 500) {
      throw new Error('packages:bulkUpdate items must be an array (max 500)');
    }
    const cleanItems = items.map((item, idx) => {
      if (!isPlainObject(item)) throw new Error(`items[${idx}] must be a plain object`);
      const pkgId = validateSafePackageId(item.packageId !== undefined ? item.packageId : item.id);
      const out = { packageId: pkgId };
      if (item.operation !== undefined && item.operation !== null && item.operation !== '') {
        if (typeof item.operation !== 'string' || !VALID_PKG_OPS.has(item.operation)) {
          throw new Error(`items[${idx}].operation is invalid`);
        }
        out.operation = item.operation;
      }
      if (item.version !== undefined && item.version !== null && item.version !== '') {
        if (typeof item.version !== 'string' || !SAFE_PKG_VER_RE.test(item.version)) {
          throw new Error(`items[${idx}].version is invalid`);
        }
        out.version = item.version;
      }
      if (item.source !== undefined && item.source !== null && item.source !== '') {
        const src = typeof item.source === 'string' ? item.source.trim().toLowerCase() : '';
        if (!VALID_PKG_SOURCES.has(src)) throw new Error(`items[${idx}].source is invalid`);
        out.source = src;
      }
      if (item.force !== undefined) {
        if (typeof item.force !== 'boolean') throw new Error(`items[${idx}].force must be a boolean`);
        out.force = item.force;
      }
      return out;
    });
    const cleanOpts = {};
    if (opts !== undefined && opts !== null) {
      if (!isPlainObject(opts)) throw new Error('packages:bulkUpdate opts must be a plain object');
      if (opts.operation !== undefined && opts.operation !== null && opts.operation !== '') {
        if (typeof opts.operation !== 'string' || !VALID_PKG_OPS.has(opts.operation)) {
          throw new Error('Invalid bulkUpdate operation');
        }
        cleanOpts.operation = opts.operation;
      }
      if (opts.mode !== undefined && opts.mode !== null && opts.mode !== '') {
        if (!VALID_ACTION_MODES.has(opts.mode)) throw new Error('Invalid bulkUpdate mode');
        cleanOpts.mode = opts.mode;
      }
      for (const k of ['silent', 'downloadOnly', 'force']) {
        if (opts[k] !== undefined && opts[k] !== null) {
          if (typeof opts[k] !== 'boolean') throw new Error(`${k} must be a boolean`);
          cleanOpts[k] = opts[k];
        }
      }
    }
    return [cleanItems, cleanOpts];
  });
  handleIpc('packages:getPolicy', () => engine.packages.getPolicy());
  handleIpc('packages:savePolicy', (_e, partial) => engine.packages.savePolicy(partial), ([partial]) => {
    if (!isPlainObject(partial)) throw new Error('Package policy must be a plain object');
    for (const k of Object.keys(partial)) {
      if (PROHIBITED_KEYS.has(k)) throw new Error(`Disallowed policy key: ${k}`);
    }
    return [partial];
  });
  handleIpc('packages:listBaselines', () => engine.packages.listBaselines());
  handleIpc('packages:exportList', async (_e, opts) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.join(engine.writableRoot, 'reports', 'package_list.json'),
      filters: [{ name: 'JSON Files', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    const payload = engine.packages.exportPackageList(opts || {});
    fs.writeFileSync(res.filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return { ok: true, path: res.filePath, count: payload.packages.length };
  }, ([opts]) => {
    if (opts === undefined || opts === null) return [{}];
    if (!isPlainObject(opts)) throw new Error('packages:exportList opts must be a plain object');
    if (opts.packages !== undefined && opts.packages !== null && !Array.isArray(opts.packages)) {
      throw new Error('packages must be an array');
    }
    return [opts.packages ? { packages: opts.packages } : {}];
  });
  handleIpc('packages:importList', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'JSON Files', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: false, canceled: true };
    const filePath = res.filePaths[0];
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('Selected path is not a file');
    if (stat.size > MAX_IMPORT_BYTES) throw new Error('Package list import file exceeds 2 MB limit');
    const content = fs.readFileSync(filePath, 'utf8');
    return engine.packages.importPackageList(content);
  });
  handleIpc('packages:getCache', () => engine.packages.getCacheSummary());
  handleIpc('packages:getSchedule', (_e, taskName) => engine.packages.getSchedule(taskName), ([taskName]) => {
    if (taskName === undefined || taskName === null || taskName === '') return ['ITToolkit_UpdateCheck'];
    if (typeof taskName !== 'string' || !SAFE_TASK_NAME_RE.test(taskName)) {
      throw new Error('Invalid taskName');
    }
    return [taskName];
  });
  handleIpc('packages:setSchedule', (_e, cfg) => engine.packages.setSchedule(cfg), ([cfg]) => {
    if (!isPlainObject(cfg)) throw new Error('packages:setSchedule cfg must be a plain object');
    const clean = {};
    if (cfg.mode !== undefined && cfg.mode !== null && cfg.mode !== '') {
      if (!VALID_ACTION_MODES.has(cfg.mode)) throw new Error('Invalid schedule mode');
      clean.mode = cfg.mode;
    }
    if (cfg.operation !== undefined && cfg.operation !== null && cfg.operation !== '') {
      if (typeof cfg.operation !== 'string' || !VALID_PKG_SCHEDULE_OPS.has(cfg.operation)) {
        throw new Error('Invalid schedule operation');
      }
      clean.operation = cfg.operation;
    }
    if (cfg.schedule !== undefined && cfg.schedule !== null && cfg.schedule !== '') {
      if (typeof cfg.schedule !== 'string' || !VALID_PKG_SCHEDULES.has(cfg.schedule)) {
        throw new Error('Invalid schedule cadence');
      }
      clean.schedule = cfg.schedule;
    }
    if (cfg.autoInstall !== undefined) {
      if (typeof cfg.autoInstall !== 'boolean') throw new Error('autoInstall must be a boolean');
      clean.autoInstall = cfg.autoInstall;
    }
    if (cfg.enabled !== undefined) {
      if (typeof cfg.enabled !== 'boolean') throw new Error('enabled must be a boolean');
      clean.enabled = cfg.enabled;
    }
    if (cfg.taskName !== undefined && cfg.taskName !== null && cfg.taskName !== '') {
      if (typeof cfg.taskName !== 'string' || !SAFE_TASK_NAME_RE.test(cfg.taskName)) {
        throw new Error('Invalid taskName');
      }
      clean.taskName = cfg.taskName;
    }
    return [clean];
  });
  handleIpc('packages:inspectBios', () => engine.packages.inspectBiosFirmware());
  handleIpc('packages:checkFirmwareUpdates', (_e, opts) => engine.packages.checkWindowsFirmwareUpdates(opts), ([opts]) => {
    if (opts === undefined || opts === null) return [{}];
    if (!isPlainObject(opts)) throw new Error('packages:checkFirmwareUpdates opts must be a plain object');
    const clean = {};
    if (opts.offlineMode !== undefined && opts.offlineMode !== null) {
      if (typeof opts.offlineMode !== 'boolean') throw new Error('offlineMode must be a boolean');
      clean.offlineMode = opts.offlineMode;
    }
    return [clean];
  });
  handleIpc('packages:inspectBiosPackage', (_e, packagePath) => engine.packages.inspectBiosPackage(packagePath), ([packagePath]) => [
    validateBiosFilePath(packagePath, 'packagePath'),
  ]);
  handleIpc('packages:runBiosAction', (_e, req) => engine.packages.runBiosAction(req), ([req]) => [
    validateBiosActionReq(req),
  ]);
  handleIpc('packages:pickBiosFile', async (_e, kind) => {
    const filterMap = {
      cpu: [{ name: 'CPU/System BIOS Files', extensions: ['exe', 'msi', 'cab', 'cap', 'bin', 'rom', 'bio', 'fd'] }],
      gpu: [{ name: 'GPU VBIOS / Firmware Files', extensions: ['exe', 'rom', 'bin'] }],
      flasher: [{ name: 'GPU Flasher Executables', extensions: ['exe'] }],
    };
    const titleMap = {
      cpu: 'Select CPU / System BIOS Package',
      gpu: 'Select GPU BIOS (VBIOS) Updater or ROM',
      flasher: 'Select GPU Flasher Executable (NVFlash / AMDVBFlash)',
    };
    const res = await dialog.showOpenDialog(mainWindow, {
      title: titleMap[kind] || 'Select BIOS File',
      properties: ['openFile'],
      filters: filterMap[kind] || filterMap.cpu,
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return '';
    return res.filePaths[0];
  }, ([kind = 'cpu']) => {
    if (kind !== 'cpu' && kind !== 'gpu' && kind !== 'flasher') {
      throw new Error(`Invalid BIOS picker kind: ${String(kind)}`);
    }
    return [kind];
  });

  // ── M4: Hardware (Drivers & Printers) ──────────────────────────────────────
  handleIpc('hardware:listDrivers', (_e, filter) => engine.hardware.listDrivers(filter), ([filter]) => {
    if (filter === undefined || filter === null || filter === '') return ['All'];
    if (typeof filter !== 'string' || !VALID_HW_FILTERS.has(filter)) {
      throw new Error(`Invalid driver filter: ${String(filter)}`);
    }
    return [filter];
  });
  handleIpc('hardware:exportDrivers', (_e, opts) => engine.hardware.exportDrivers(opts), ([opts]) => {
    if (opts === undefined || opts === null) return [{}];
    if (!isPlainObject(opts)) throw new Error('hardware:exportDrivers opts must be a plain object');
    const clean = {};
    if (opts.packName !== undefined && opts.packName !== null && opts.packName !== '') {
      clean.packName = validateSafeText(opts.packName, 'packName', 64);
    }
    if (opts.packDir !== undefined && opts.packDir !== null && opts.packDir !== '') {
      const pd = validateSafeText(opts.packDir, 'packDir', 500);
      if (/^(\\\\|\/\/)/.test(pd) || TRAVERSAL_RE.test(pd)) throw new Error('Invalid packDir path');
      clean.packDir = pd;
    }
    if (opts.mode !== undefined && opts.mode !== null && opts.mode !== '') {
      if (opts.mode !== 'Preview' && opts.mode !== 'Apply') throw new Error('Invalid exportDrivers mode');
      clean.mode = opts.mode;
    }
    return [clean];
  });
  handleIpc('hardware:listDriverPacks', () => engine.hardware.listDriverPacks());
  handleIpc('hardware:compareDriverPack', (_e, packDir) => engine.hardware.compareDriverPack(packDir), ([packDir]) => {
    const pd = validateSafeText(packDir, 'packDir', 500);
    if (/^(\\\\|\/\/)/.test(pd) || TRAVERSAL_RE.test(pd)) throw new Error('Invalid packDir path');
    return [pd];
  });
  handleIpc('hardware:importDriverPack', (_e, packDir, mode) => engine.hardware.importDriverPack(packDir, mode), ([packDir, mode = 'Preview']) => {
    const pd = validateSafeText(packDir, 'packDir', 500);
    if (/^(\\\\|\/\/)/.test(pd) || TRAVERSAL_RE.test(pd)) throw new Error('Invalid packDir path');
    if (!VALID_ACTION_MODES.has(mode)) throw new Error(`Invalid mode: ${String(mode)}`);
    return [pd, mode];
  });
  handleIpc('hardware:removeDriver', (_e, infName, mode, confirmRemoval) => engine.hardware.removeDriver(infName, mode, confirmRemoval), ([infName, mode = 'Preview', confirmRemoval = false]) => {
    const safeInf = validateSafeInfName(infName);
    if (!VALID_ACTION_MODES.has(mode)) throw new Error(`Invalid mode: ${String(mode)}`);
    if (typeof confirmRemoval !== 'boolean') throw new Error('confirmRemoval must be a boolean');
    return [safeInf, mode, confirmRemoval];
  });
  handleIpc('hardware:listPrinters', () => engine.hardware.listPrinters());
  handleIpc('hardware:testPrinter', (_e, hostAddress, portNumber, printerName) => engine.hardware.testPrinter(hostAddress, portNumber, printerName), ([hostAddress = '', portNumber = 9100, printerName = '']) => {
    const safeHost = (hostAddress === undefined || hostAddress === null || hostAddress === '')
      ? ''
      : validateSafeHostOrIp(hostAddress);
    const safePort = (portNumber === undefined || portNumber === null)
      ? 9100
      : validatePositiveInt(portNumber, 1, 65535);
    const safeName = (printerName === undefined || printerName === null || printerName === '')
      ? ''
      : validateSafeText(printerName, 'printerName', 220);
    return [safeHost, safePort, safeName];
  });
  handleIpc('hardware:listPrintJobs', (_e, printerName) => engine.hardware.listPrintJobs(printerName), ([printerName]) => [
    validateSafeText(printerName, 'printerName', 220),
  ]);
  handleIpc('hardware:managePrinter', (_e, req) => engine.hardware.managePrinter(req), ([req]) => {
    if (!isPlainObject(req)) throw new Error('hardware:managePrinter request must be a plain object');
    const op = String(req.operation !== undefined ? req.operation : (req.Operation || '')).trim();
    if (!VALID_PRINTER_OPS.has(op)) throw new Error(`Unsupported printer operation: ${op}`);
    const clean = { operation: op };
    const mode = req.mode !== undefined ? req.mode : req.Mode;
    if (mode !== undefined && mode !== null && mode !== '') {
      if (!VALID_ACTION_MODES.has(mode)) throw new Error(`Invalid mode: ${String(mode)}`);
      clean.mode = mode;
    }
    const printerName = req.printerName !== undefined ? req.printerName : req.PrinterName;
    if (printerName !== undefined && printerName !== null && printerName !== '') {
      clean.printerName = validateSafeText(printerName, 'printerName', 220);
    }
    const hostAddress = req.hostAddress !== undefined ? req.hostAddress : req.HostAddress;
    if (hostAddress !== undefined && hostAddress !== null && hostAddress !== '') {
      clean.hostAddress = validateSafeHostOrIp(hostAddress);
    }
    const portNumber = req.portNumber !== undefined ? req.portNumber : req.PortNumber;
    if (portNumber !== undefined && portNumber !== null && portNumber !== '') {
      clean.portNumber = validatePositiveInt(portNumber, 1, 65535);
    }
    const driverName = req.driverName !== undefined ? req.driverName : req.DriverName;
    if (driverName !== undefined && driverName !== null && driverName !== '') {
      clean.driverName = validateSafeText(driverName, 'driverName', 220);
    }
    const jobId = req.jobId !== undefined ? req.jobId : req.JobId;
    if (jobId !== undefined && jobId !== null && jobId !== '') {
      clean.jobId = validatePositiveInt(jobId, 0, 2147483647);
    }
    if (req.confirmClearQueue === true || req.ConfirmClearQueue === true) clean.confirmClearQueue = true;
    if (req.confirmSpoolerRestart === true || req.ConfirmSpoolerRestart === true) clean.confirmSpoolerRestart = true;
    return [clean];
  });
  handleIpc('hardware:exportPrinterReport', () => engine.hardware.exportPrinterReport());

  // ── M5: Provisioning ───────────────────────────────────────────────────────
  handleIpc('provisioning:listProfiles', () => engine.provisioning.listProfiles());
  handleIpc('provisioning:saveCustomProfile', (_e, profile) => engine.provisioning.saveCustomProfile(profile), ([profile]) => {
    if (!isPlainObject(profile)) throw new Error('Custom profile must be a plain object');
    for (const k of Object.keys(profile)) {
      if (PROHIBITED_KEYS.has(k)) throw new Error(`Disallowed profile key: ${k}`);
    }
    return [profile];
  });
  handleIpc('provisioning:preflight', (_e, profileId, overrides) => engine.provisioning.preflight(profileId, overrides), ([profileId, overrides]) => {
    const safeId = validateSafeSlug(profileId, 64);
    if (overrides !== undefined && overrides !== null && !isPlainObject(overrides)) {
      throw new Error('overrides must be a plain object');
    }
    return [safeId, overrides || {}];
  });
  handleIpc('provisioning:buildPlan', (_e, profileId, overrides) => engine.provisioning.buildPlan(profileId, overrides), ([profileId, overrides]) => {
    const safeId = validateSafeSlug(profileId, 64);
    if (overrides !== undefined && overrides !== null && !isPlainObject(overrides)) {
      throw new Error('overrides must be a plain object');
    }
    return [safeId, overrides || {}];
  });
  handleIpc('provisioning:startOrResume', (_e, req) => engine.provisioning.startOrResume(req), ([req]) => [
    validateProvisioningRequest(req),
  ]);
  handleIpc('provisioning:listRuns', () => engine.provisioning.listRuns());
  handleIpc('provisioning:exportReport', (_e, runId) => engine.provisioning.exportReport(runId), ([runId]) => [
    validateSafeSlug(runId, 100),
  ]);

  // ── M6: Asset Management & Health Score V2 ─────────────────────────────────
  const validateAssetMeta = (meta) => {
    if (meta === undefined || meta === null) return {};
    if (!isPlainObject(meta)) throw new Error('Asset metadata must be a plain object');
    const limits = { room: 80, lab: 80, group: 80, notes: 1000 };
    const clean = {};
    for (const k of Object.keys(meta)) {
      if (!Object.prototype.hasOwnProperty.call(limits, k)) throw new Error(`Disallowed asset field: ${k}`);
      if (meta[k] !== undefined && meta[k] !== null) {
        if (typeof meta[k] !== 'string' || meta[k].includes('\0') || meta[k].length > limits[k]) {
          throw new Error(`Invalid ${k} field`);
        }
        clean[k] = meta[k];
      }
    }
    return clean;
  };

  handleIpc('assets:collectCurrent', (_e, meta) => engine.assets.collectCurrentAsset(meta), ([meta]) => [
    validateAssetMeta(meta),
  ]);
  handleIpc('assets:listAssets', () => engine.assets.listAssets());
  handleIpc('assets:getAsset', (_e, machineId) => engine.assets.getAsset(machineId), ([machineId]) => [
    validateSafeSlug(machineId, 80),
  ]);
  handleIpc('assets:updateAssignment', (_e, machineId, patch) => engine.assets.updateAssignment(machineId, patch), ([machineId, patch]) => [
    validateSafeSlug(machineId, 80),
    validateAssetMeta(patch),
  ]);
  handleIpc('assets:addMaintenanceRecord', (_e, machineId, record) => engine.assets.addMaintenanceRecord(machineId, record), ([machineId, record]) => [
    validateSafeSlug(machineId, 80),
    validateMaintenanceRecord(record),
  ]);
  handleIpc('assets:evaluateHealthV2', (_e, machineId, opts) => engine.assets.evaluateHealthV2(machineId, opts), ([machineId, opts]) => {
    const safeId = validateSafeSlug(machineId, 80);
    if (opts !== undefined && opts !== null && !isPlainObject(opts)) {
      throw new Error('assets:evaluateHealthV2 opts must be a plain object');
    }
    return [safeId, opts || {}];
  });
  handleIpc('assets:exportAssetReport', (_e, machineId) => engine.assets.exportAssetReport(machineId), ([machineId]) => [
    validateSafeSlug(machineId, 80),
  ]);
  handleIpc('assets:purgeRetention', (_e, retentionDays) => engine.assets.purgeRetention(retentionDays), ([retentionDays]) => [
    validatePositiveInt(retentionDays, 1, 3650),
  ]);

  // ── M7: WinPE Recovery Media & Offline Tools ───────────────────────────────
  handleIpc('winpe:detectEnvironment', () => engine.winpe.detectEnvironment());
  handleIpc('winpe:stageWorkspace', (_e, req) => engine.winpe.stageWorkspace(req), ([req]) => {
    if (!isPlainObject(req)) throw new Error('winpe:stageWorkspace request must be a plain object');
    const clean = {
      workspaceDir: validateWinPePath(req.workspaceDir, 'workspaceDir'),
      driversDir: validateWinPePath(req.driversDir, 'driversDir', { allowEmpty: true }),
    };
    if (req.mode !== undefined && req.mode !== null && req.mode !== '') {
      if (req.mode !== 'Preview' && req.mode !== 'Apply') throw new Error('Invalid stageWorkspace mode');
      clean.mode = req.mode;
    }
    return [clean];
  });
  handleIpc('winpe:buildIso', (_e, req) => engine.winpe.buildIso(req), ([req]) => {
    if (!isPlainObject(req)) throw new Error('winpe:buildIso request must be a plain object');
    const clean = {
      workspaceDir: validateWinPePath(req.workspaceDir, 'workspaceDir', { forCmdExe: true }),
      isoPath: validateWinPePath(req.isoPath, 'isoPath', { forCmdExe: true }),
    };
    if (!clean.isoPath.toLowerCase().endsWith('.iso')) throw new Error('isoPath must end with .iso');
    if (req.mode !== undefined && req.mode !== null && req.mode !== '') {
      if (!VALID_ACTION_MODES.has(req.mode)) throw new Error('Invalid buildIso mode');
      clean.mode = req.mode;
    }
    return [clean];
  });
  handleIpc('winpe:createUsb', (_e, req) => engine.winpe.createUsb(req), ([req]) => [
    validateWinPeUsbRequest(req),
  ]);
  handleIpc('winpe:verifyMedia', (_e, workspaceDir) => engine.winpe.verifyMedia(workspaceDir), ([workspaceDir]) => {
    const ws = validateWinPePath(workspaceDir, 'workspaceDir');
    if (/^(\\\\|\/\/)/.test(ws)) throw new Error('UNC paths are not allowed');
    return [ws];
  });
  handleIpc('winpe:runOfflineTool', (_e, req) => engine.winpe.runOfflineTool(req), ([req]) => {
    if (!isPlainObject(req)) throw new Error('winpe:runOfflineTool request must be a plain object');
    const op = String(req.operation !== undefined ? req.operation : (req.Operation || '')).trim();
    if (!VALID_WINPE_OFFLINE_OPS.has(op)) throw new Error(`Unsupported WinPE offline operation: ${op}`);
    const clean = { operation: op };
    const mode = req.mode !== undefined ? req.mode : req.Mode;
    if (mode !== undefined && mode !== null && mode !== '') {
      if (!VALID_ACTION_MODES.has(mode)) throw new Error('Invalid offline tool mode');
      clean.mode = mode;
    }
    const targetVolume = req.targetVolume !== undefined ? req.targetVolume : req.TargetVolume;
    if (targetVolume !== undefined && targetVolume !== null && targetVolume !== '') {
      if (typeof targetVolume !== 'string' || !/^[A-Za-z]:\\?$/.test(targetVolume.trim())) {
        throw new Error('Invalid targetVolume');
      }
      clean.targetVolume = targetVolume.trim();
    }
    const outputDir = req.outputDir !== undefined ? req.outputDir : req.OutputDir;
    if (outputDir !== undefined && outputDir !== null && outputDir !== '') {
      clean.outputDir = validateWinPePath(outputDir, 'outputDir');
    }
    const sourcePath = req.sourcePath !== undefined ? req.sourcePath : req.SourcePath;
    if (sourcePath !== undefined && sourcePath !== null && sourcePath !== '') {
      clean.sourcePath = validateWinPePath(sourcePath, 'sourcePath');
    }
    const destPath = req.destPath !== undefined ? req.destPath : req.DestPath;
    if (destPath !== undefined && destPath !== null && destPath !== '') {
      clean.destPath = validateWinPePath(destPath, 'destPath');
    }
    return [clean];
  });

  // ── M8: Fleet Management (MeshCentral) ─────────────────────────────────────
  handleIpc('fleet:getConfig', () => engine.fleet.getConfig());
  handleIpc('fleet:saveConfig', (_e, partial) => engine.fleet.saveConfig(partial), ([partial]) => [
    validateFleetConfig(partial),
  ]);
  handleIpc('fleet:saveCredentials', (_e, creds) => engine.fleet.saveCredentials(creds), ([creds]) => {
    if (!isPlainObject(creds)) throw new Error('Fleet credentials payload must be a plain object');
    if (typeof creds.username !== 'string' || !creds.username.trim() || /[\0\r\n]/.test(creds.username) || creds.username.length > 256) {
      throw new Error('Invalid fleet credentials username');
    }
    if (typeof creds.tokenOrPassword !== 'string' || !creds.tokenOrPassword.trim() || creds.tokenOrPassword.includes('\0') || creds.tokenOrPassword.length > 4096) {
      throw new Error('Invalid fleet credentials secret');
    }
    return [{ username: creds.username.trim(), tokenOrPassword: creds.tokenOrPassword }];
  });
  handleIpc('fleet:clearCredentials', () => engine.fleet.clearCredentials());
  handleIpc('fleet:testConnection', () => engine.fleet.testConnection());
  handleIpc('fleet:syncDevices', () => engine.fleet.syncDevices());
  handleIpc('fleet:listDevices', (_e, opts) => engine.fleet.listDevices(opts), ([opts]) => {
    if (opts === undefined || opts === null) return [{}];
    if (!isPlainObject(opts)) throw new Error('fleet:listDevices opts must be a plain object');
    const clean = {};
    if (opts.includeDeleted !== undefined) {
      if (typeof opts.includeDeleted !== 'boolean') throw new Error('includeDeleted must be a boolean');
      clean.includeDeleted = opts.includeDeleted;
    }
    return [clean];
  });
  handleIpc('fleet:runRemoteDiagnostic', (_e, req) => engine.fleet.runRemoteDiagnostic(req), ([req]) => {
    if (!isPlainObject(req)) throw new Error('fleet:runRemoteDiagnostic request must be a plain object');
    const clean = { actionId: validateSafeSlug(req.actionId, 80) };
    if (req.targetNodeIds !== undefined && req.targetNodeIds !== null) {
      if (!Array.isArray(req.targetNodeIds) || req.targetNodeIds.length > 500) {
        throw new Error('targetNodeIds must be an array (max 500)');
      }
      clean.targetNodeIds = validateSafeStringArray(req.targetNodeIds, 'targetNodeIds', 200);
    }
    if (req.groupName !== undefined && req.groupName !== null && req.groupName !== '') {
      clean.groupName = validateSafeText(req.groupName, 'groupName', 120);
    }
    if (req.expiresAt !== undefined && req.expiresAt !== null && req.expiresAt !== '') {
      clean.expiresAt = validateSafeText(req.expiresAt, 'expiresAt', 64);
    }
    return [clean];
  });
  handleIpc('fleet:createDeployment', (_e, req) => engine.fleet.createDeployment(req), ([req]) => {
    if (!isPlainObject(req)) throw new Error('fleet:createDeployment request must be a plain object');
    const clean = {
      actionId: validateSafeSlug(req.actionId, 80),
      targetNodeIds: validateSafeStringArray(req.targetNodeIds, 'targetNodeIds', 200),
    };
    if (clean.targetNodeIds.length === 0 || clean.targetNodeIds.length > 500) {
      throw new Error('targetNodeIds must contain between 1 and 500 entries');
    }
    if (req.mode !== undefined && req.mode !== null && req.mode !== '') {
      if (!VALID_FLEET_DEPLOY_MODES.has(req.mode)) throw new Error('Invalid deployment mode');
      clean.mode = req.mode;
    }
    if (req.params !== undefined && req.params !== null) {
      if (!isPlainObject(req.params)) throw new Error('Deployment params must be a plain object');
      clean.params = req.params;
    }
    if (req.pilotNodeId !== undefined && req.pilotNodeId !== null && req.pilotNodeId !== '') {
      clean.pilotNodeId = validateSafeText(req.pilotNodeId, 'pilotNodeId', 200);
    }
    if (req.allowBulkDestructive !== undefined) {
      if (typeof req.allowBulkDestructive !== 'boolean') throw new Error('allowBulkDestructive must be a boolean');
      clean.allowBulkDestructive = req.allowBulkDestructive;
    }
    return [clean];
  });
  handleIpc('fleet:approveAndRunDeployment', (_e, jobId, approval) => engine.fleet.approveAndRunDeployment(jobId, approval), ([jobId, approval]) => {
    const safeJobId = validateSafeSlug(jobId, 80);
    if (!isPlainObject(approval)) throw new Error('Approval payload must be a plain object');
    const clean = {
      approvedBy: validateSafeText(approval.approvedBy, 'approvedBy', 120),
    };
    if (approval.approvalNote !== undefined && approval.approvalNote !== null) {
      clean.approvalNote = validateSafeText(approval.approvalNote, 'approvalNote', 400, true);
    }
    if (approval.role !== undefined && approval.role !== null && approval.role !== '') {
      const role = typeof approval.role === 'string' ? approval.role.trim().toLowerCase() : '';
      if (!VALID_FLEET_ROLES.has(role)) throw new Error('Invalid fleet role');
      clean.role = role;
    }
    return [safeJobId, clean];
  });
  handleIpc('fleet:cancelJob', (_e, jobId) => engine.fleet.cancelJob(jobId), ([jobId]) => [
    validateSafeSlug(jobId, 80),
  ]);
  handleIpc('fleet:listJobs', () => engine.fleet.listJobs());
  handleIpc('fleet:getDashboard', () => engine.fleet.getDashboard());
  handleIpc('fleet:exportLabComparison', (_e, groupName) => engine.fleet.exportLabComparison(groupName), ([groupName]) => [
    validateSafeText(groupName, 'groupName', 120),
  ]);
  handleIpc('fleet:saveAutomationPolicy', (_e, policy) => engine.fleet.saveAutomationPolicy(policy), ([policy]) => {
    if (!isPlainObject(policy)) throw new Error('Automation policy must be a plain object');
    for (const k of Object.keys(policy)) {
      if (PROHIBITED_KEYS.has(k)) throw new Error(`Disallowed policy key: ${k}`);
    }
    return [policy];
  });

  // ── Fleet MeshCtrl (JARVIS) ────────────────────────────────────────────────
  handleIpc('fleetCtrl:getStatus', () => engine.fleetCtrl.getStatus());
  handleIpc('fleetCtrl:inspectCert', (_e, serverUrl) => engine.fleetCtrl.inspectCert(serverUrl), ([serverUrl]) => [
    normalizeServerUrl(serverUrl),
  ]);
  handleIpc('fleetCtrl:pinCert', (_e, serverUrl, fingerprint) => engine.fleetCtrl.pinCert(serverUrl, fingerprint), ([serverUrl, fingerprint]) => [
    normalizeServerUrl(serverUrl),
    validateCertFingerprint(fingerprint),
  ]);
  handleIpc('fleetCtrl:signIn', (_e, clean) => engine.fleetCtrl.signIn(clean), ([req]) => [
    validateFleetCtrlSignIn(req),
  ]);
  handleIpc('fleetCtrl:lock', (_e, reason) => engine.fleetCtrl.lock(reason), ([reason]) => [
    typeof reason === 'string' ? reason.slice(0, 40) : 'manual',
  ]);
  handleIpc('fleetCtrl:setDryRun', (_e, enabled) => engine.fleetCtrl.setDryRun(Boolean(enabled)), ([enabled]) => [
    Boolean(enabled),
  ]);
  handleIpc('fleetCtrl:getInventory', (_e, opts) => engine.fleetCtrl.getInventory(opts), ([opts]) => [
    isPlainObject(opts) ? opts : {},
  ]);
  handleIpc('fleetCtrl:listActions', () => engine.fleetCtrl.listActions());
  handleIpc('fleetCtrl:previewAction', (_e, clean) => engine.fleetCtrl.previewAction(clean), ([req]) => [
    validateFleetCtrlActionReq(req),
  ]);
  handleIpc('fleetCtrl:executeAction', (_e, clean) => engine.fleetCtrl.executeAction(clean), ([req]) => [
    validateFleetCtrlActionReq(req),
  ]);
  handleIpc('fleetCtrl:cancelBatch', (_e, batchId) => engine.fleetCtrl.cancelBatch(batchId), ([batchId]) => [
    validateSafeSlug(batchId, 80),
  ]);
  handleIpc('fleetCtrl:retryFailed', (_e, batchId) => engine.fleetCtrl.retryFailed(batchId), ([batchId]) => [
    validateSafeSlug(batchId, 80),
  ]);
  handleIpc('fleetCtrl:listBatches', () => engine.fleetCtrl.listBatches());
  handleIpc('fleetCtrl:listAudit', (_e, limit) => engine.fleetCtrl.listAudit(limit), ([limit]) => [
    (limit === undefined || limit === null || limit === '') ? 200 : validatePositiveInt(limit, 1, 2000),
  ]);
  handleIpc('fleetCtrl:startLiveEvents', (_e, filter) => engine.fleetCtrl.startLiveEvents(filter), ([filter]) => [
    typeof filter === 'string' ? filter.slice(0, 120) : '',
  ]);
  handleIpc('fleetCtrl:stopLiveEvents', () => engine.fleetCtrl.stopLiveEvents());
  handleIpc('fleetCtrl:openWebUi', (_e, clean) => {
    const target = engine.fleetCtrl.getWebUiUrl(clean);
    const parsedOrigin = new URL(target.origin);
    const parsedUrl = new URL(target.url);
    if (parsedOrigin.protocol !== 'https:' || parsedUrl.origin !== parsedOrigin.origin) {
      throw new Error('JARVIS Web UI URL must match the pinned https:// origin');
    }
    const pinnedHex = validateCertFingerprint(target.pinnedFingerprint);
    const pinnedBuf = Buffer.from(pinnedHex, 'hex');
    const pinnedHost = parsedOrigin.hostname.toLowerCase();

    const win = new BrowserWindow({
      width: 1280,
      height: 820,
      title: 'JARVIS — MeshCentral Web UI',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        partition: 'jarvis-webui',
      },
    });

    win.webContents.session.setCertificateVerifyProc((request, cb) => {
      try {
        const reqHost = String((request && request.hostname) || '').toLowerCase();
        if (!reqHost || reqHost !== pinnedHost) {
          cb(-2);
          return;
        }
        const cert = request && request.certificate;
        let certFpHex = '';
        if (cert && cert.data) {
          try {
            const x509 = new crypto.X509Certificate(cert.data);
            certFpHex = String(x509.fingerprint256 || '').replace(/[:\s]+/g, '').toUpperCase();
          } catch (_) {
            certFpHex = '';
          }
        }
        if (!certFpHex && cert && typeof cert.fingerprint === 'string' && cert.fingerprint.startsWith('sha256/')) {
          try {
            certFpHex = Buffer.from(cert.fingerprint.slice(7), 'base64').toString('hex').toUpperCase();
          } catch (_) {
            certFpHex = '';
          }
        }
        if (!/^[A-F0-9]{64}$/.test(certFpHex)) {
          cb(-2);
          return;
        }
        const certBuf = Buffer.from(certFpHex, 'hex');
        if (certBuf.length === pinnedBuf.length && crypto.timingSafeEqual(certBuf, pinnedBuf)) {
          cb(0);
          return;
        }
      } catch (_) {
        // Fail closed on any verification error.
      }
      cb(-2);
    });

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, navUrl) => {
      try {
        if (new URL(navUrl).origin !== parsedOrigin.origin) {
          event.preventDefault();
        }
      } catch (_) {
        event.preventDefault();
      }
    });

    win.loadURL(parsedUrl.toString()).catch(() => {});
    return { ok: true, url: parsedUrl.toString() };
  }, ([req]) => [
    validateWebUiTarget(req),
  ]);

  // ── M9: Advanced Diagnostics & Optional Integrations ───────────────────────
  handleIpc('integrations:listTools', () => engine.integrations.listTools());
  handleIpc('integrations:verifyTool', (_e, toolId, customPath) => engine.integrations.verifyTool(toolId, customPath), ([toolId, customPath = '']) => {
    if (typeof toolId !== 'string' || !ALLOWED_ADV_DIAG_TOOL_IDS.has(toolId)) {
      throw new Error(`Disallowed integration tool ID: ${String(toolId)}`);
    }
    const safePath = (customPath === undefined || customPath === null || customPath === '')
      ? ''
      : validateSafeText(customPath, 'customPath', 500);
    return [toolId, safePath];
  });
  handleIpc('integrations:runBuiltin', (_e, toolId, params) => engine.integrations.runBuiltin(toolId, params), ([toolId, params]) => {
    if (typeof toolId !== 'string' || !ALLOWED_ADV_DIAG_TOOL_IDS.has(toolId)) {
      throw new Error(`Disallowed integration tool ID: ${String(toolId)}`);
    }
    if (params !== undefined && params !== null && !isPlainObject(params)) {
      throw new Error('integrations:runBuiltin params must be a plain object');
    }
    return [toolId, params || {}];
  });
  handleIpc('integrations:launchExternal', (_e, toolId, customPath) => engine.integrations.launchExternal(toolId, customPath), ([toolId, customPath = '']) => {
    if (typeof toolId !== 'string' || !ALLOWED_ADV_DIAG_TOOL_IDS.has(toolId)) {
      throw new Error(`Disallowed integration tool ID: ${String(toolId)}`);
    }
    const safePath = (customPath === undefined || customPath === null || customPath === '')
      ? ''
      : validateSafeText(customPath, 'customPath', 500);
    return [toolId, safePath];
  });
  handleIpc('integrations:attachToMachineHistory', (_e, machineId, toolResult) => engine.integrations.attachToMachineHistory(machineId, toolResult), ([machineId, toolResult]) => {
    const safeMachineId = (machineId === undefined || machineId === null || machineId === '')
      ? ''
      : validateSafeSlug(machineId, 80);
    if (!isPlainObject(toolResult)) {
      throw new Error('toolResult must be a plain object');
    }
    return [safeMachineId, toolResult];
  });
}

app.on('before-quit', () => {
  engine?.cancelAllProcesses();
  Promise.resolve(engine?.fleetCtrl?.shutdown?.()).catch(() => {});
});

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
  engine.on('fleetCtrl:liveEvent', (data) => mainWindow?.webContents.send('fleetCtrl:liveEvent', data));
  engine.on('fleetCtrl:statusChanged', (data) => mainWindow?.webContents.send('fleetCtrl:statusChanged', data));

  registerIpc();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
