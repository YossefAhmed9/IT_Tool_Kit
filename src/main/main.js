const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ToolkitEngine } = require('./engine');
const { parseCliArgs, runCli } = require('./cli');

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
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle('window:close', () => mainWindow?.close());

  const noAutoElevate = process.argv.includes('--no-auto-elevate') || process.env.ITTOOLKIT_NO_AUTO_ELEVATE === '1';

  ipcMain.handle('system:info', () => ({
    version: app.getVersion(),
    toolkitRoot: engine.toolkitRoot,
    writableRoot: engine.writableRoot,
    isReadOnlyUsb: engine.isReadOnlyUsb,
    isPackaged: app.isPackaged,
    noAutoElevate,
  }));
  ipcMain.handle('system:status', () => engine.runScript('sys_status.ps1'));
  ipcMain.handle('system:identity', async () => {
    const res = await engine.runScript('sys_identity.ps1');
    if (res.status === 'ok') engine.lastIdentity = res.data || {};
    return res;
  });
  ipcMain.handle('system:metrics', async () => {
    const res = await engine.runScript('sys_metrics.ps1', [], 120000, null, { silent: true });
    if (res.status === 'ok') engine.lastMetrics = res.data || {};
    return res;
  });
  ipcMain.handle('system:elevate', async () => {
    const ok = await engine.elevate();
    if (ok) app.quit();
    return ok;
  });
  ipcMain.handle('system:openPath', (_e, targetPath) => shell.openPath(targetPath));
  ipcMain.handle('system:openExternal', (_e, rawUrl) => {
    const url = String(rawUrl || '').trim();
    if (!/^https?:\/\//i.test(url)) return false;
    return shell.openExternal(url).then(() => true).catch(() => false);
  });
  ipcMain.handle('system:openFolder', (_e, kindOrPath) => {
    const known = {
      logs: path.join(engine.writableRoot, 'logs'),
      reports: path.join(engine.writableRoot, 'reports'),
      config: path.join(engine.writableRoot, 'config'),
      root: engine.externalRoot,
    };
    const target = known[kindOrPath] || kindOrPath;
    if (!target) return '';
    return shell.openPath(target);
  });

  ipcMain.handle('catalog:load', () => engine.loadCatalog());
  ipcMain.handle('catalog:saveUserPreset', (_e, name, apps) => engine.saveUserPreset(name, apps));

  ipcMain.handle('actions:list', () => engine.loadActions());
  ipcMain.handle('actions:run', (_e, id, mode, params) => engine.runAction(id, mode, params));
  ipcMain.handle('actions:getUndoIds', () => engine.getUndoIds());

  ipcMain.handle('integrity:status', () => engine.integrityStatus);
  ipcMain.handle('integrity:regenerate', () => engine.regenerateIntegrity());

  ipcMain.handle('installer:run', (_e, appIds, env) => engine.installApps(appIds, env));
  ipcMain.handle('installer:cancel', () => engine.cancelInstall());
  ipcMain.handle('installer:uninstall', (_e, args) => engine.runScript('uninstall_run.ps1', args));
  ipcMain.handle('installer:getInstalledStatus', () => engine.detectInstalledCatalogApps());
  ipcMain.handle('installer:savePending', (_e, appIds, autoStart) => engine.savePendingInstall(appIds, autoStart));
  ipcMain.handle('installer:consumePending', () => engine.consumePendingInstall());

  ipcMain.handle('apps:scan', () => engine.scanInventory());
  ipcMain.handle('apps:getLast', () => engine.lastInventory || []);
  ipcMain.handle('apps:checkHealth', (_e, appObj, online) => engine.checkAppHealth(appObj, online));
  ipcMain.handle('apps:fix', (_e, appObj, env) => engine.fixApp(appObj, env));
  ipcMain.handle('apps:repair', (_e, appObj, env) => engine.repairApp(appObj, env));
  ipcMain.handle('apps:uninstall', (_e, appObj) => engine.uninstallApp(appObj));
  ipcMain.handle('apps:exportCsv', (_e, apps) => engine.exportInventoryCsv(apps));

  ipcMain.handle('diagnose:runAll', () => engine.runDiagnosticsAll());
  ipcMain.handle('diagnose:runOne', (_e, script, testId) => {
    const args = testId ? ['-Test', testId] : [];
    if (script === 'diag_drivers.ps1') {
      args.push('-DriversRoot', engine.externalRoot);
      if (engine.settings.driverSourcePath) {
        args.push('-DriverSource', engine.settings.driverSourcePath);
      }
    }
    return engine.runScript(script, args);
  });
  ipcMain.handle('diagnose:getLast', () => engine.loadLastScan());

  ipcMain.handle('repair:run', (_e, actionId) => engine.runRepair(actionId));

  ipcMain.handle('cleanup:checkAll', (_e, isAdmin) => engine.checkCleanupAll(isAdmin));
  ipcMain.handle('cleanup:runTask', (_e, taskId, mode) => engine.runCleanupTask(taskId, mode));
  ipcMain.handle('cleanup:runAll', (_e, mode) => engine.runCleanupAll(mode));
  ipcMain.handle('cleanup:getLast', () => engine.loadLastCleanup());

  ipcMain.handle('ai:runTab', (_e, script, args) => engine.runScript(script, args || [], 600000));
  ipcMain.handle('ai:listEnvs', () => engine.runScript('ai_env_list.ps1'));
  ipcMain.handle('ai:deleteEnv', (_e, template) => engine.runScript('ai_env_delete.ps1', ['-Template', template]));

  ipcMain.handle('internals:listProcesses', () => engine.runScript('sys_processes.ps1', [], 60000, null, { silent: true }));
  ipcMain.handle('internals:inspectProcess', (_e, pid) => engine.runScript('sys_processes.ps1', ['-InspectPid', String(pid)], 30000, null, { silent: true }));
  ipcMain.handle('internals:pickPath', async (_e, kind) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: [kind === 'folder' ? 'openDirectory' : 'openFile'],
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return '';
    return res.filePaths[0];
  });

  ipcMain.handle('storage:analyzeSpace', (_e, rootPath, opts = {}) => {
    const args = ['-RootPath', String(rootPath || 'C:\\')];
    if (opts.topFolders) args.push('-TopFolders', String(opts.topFolders));
    if (opts.topFiles) args.push('-TopFiles', String(opts.topFiles));
    if (opts.maxSeconds) args.push('-MaxSeconds', String(opts.maxSeconds));
    return engine.runScript('storage_space_analyzer.ps1', args, 90000, null, { silent: true });
  });
  ipcMain.handle('storage:getDisksSmart', () => engine.runScript('storage_disks_smart.ps1', [], 30000, null, { silent: true }));
  ipcMain.handle('storage:openDiskMgmt', () => {
    try {
      const child = spawn('mmc.exe', ['diskmgmt.msc'], { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      return true;
    } catch (_) {
      return false;
    }
  });

  ipcMain.handle('reports:list', () => engine.listReports());
  ipcMain.handle('reports:generate', (_e, opts) => engine.generateReport({ ...opts, renderPdfFn: renderHtmlToPdf }));
  ipcMain.handle('reports:mergeCsv', (_e, files) => engine.mergeReportsCsv(files));

  ipcMain.handle('settings:get', () => engine.settings);
  ipcMain.handle('settings:update', (_e, partial) => engine.saveSettings(partial));

  ipcMain.handle('logs:list', () => engine.logEntries);
  ipcMain.handle('logs:audit', () => engine.readAuditJournal());
  ipcMain.handle('logs:path', () => engine.logFilePath);
  ipcMain.handle('logs:export', () => engine.exportSessionLog());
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

app.on('window-all-closed', () => app.quit());
