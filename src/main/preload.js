const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ittoolkit', {
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
  },
  system: {
    getInfo: () => ipcRenderer.invoke('system:info'),
    getStatus: () => ipcRenderer.invoke('system:status'),
    getIdentity: () => ipcRenderer.invoke('system:identity'),
    getMetrics: () => ipcRenderer.invoke('system:metrics'),
    elevate: () => ipcRenderer.invoke('system:elevate'),
    openPath: (p) => ipcRenderer.invoke('system:openPath', p),
    openExternal: (url) => ipcRenderer.invoke('system:openExternal', url),
    openFolder: (kindOrPath) => ipcRenderer.invoke('system:openFolder', kindOrPath),
  },
  catalog: {
    load: () => ipcRenderer.invoke('catalog:load'),
    saveUserPreset: (name, apps) => ipcRenderer.invoke('catalog:saveUserPreset', name, apps),
  },
  actions: {
    list: () => ipcRenderer.invoke('actions:list'),
    run: (id, mode, params) => ipcRenderer.invoke('actions:run', id, mode, params),
    getUndoIds: () => ipcRenderer.invoke('actions:getUndoIds'),
  },
  integrity: {
    status: () => ipcRenderer.invoke('integrity:status'),
    regenerate: () => ipcRenderer.invoke('integrity:regenerate'),
  },
  installer: {
    run: (appIds, env) => ipcRenderer.invoke('installer:run', appIds, env),
    cancel: () => ipcRenderer.invoke('installer:cancel'),
    uninstall: (args) => ipcRenderer.invoke('installer:uninstall', args),
    getInstalledStatus: () => ipcRenderer.invoke('installer:getInstalledStatus'),
    savePending: (appIds, autoStart) => ipcRenderer.invoke('installer:savePending', appIds, autoStart),
    consumePending: () => ipcRenderer.invoke('installer:consumePending'),
    onUpdate: (cb) => {
      const h = (_e, data) => cb(data);
      ipcRenderer.on('install:update', h);
      return () => ipcRenderer.removeListener('install:update', h);
    },
  },
  apps: {
    scan: () => ipcRenderer.invoke('apps:scan'),
    getLast: () => ipcRenderer.invoke('apps:getLast'),
    checkHealth: (app, online) => ipcRenderer.invoke('apps:checkHealth', app, online),
    fix: (app, env) => ipcRenderer.invoke('apps:fix', app, env),
    repair: (app, env) => ipcRenderer.invoke('apps:repair', app, env),
    uninstall: (app) => ipcRenderer.invoke('apps:uninstall', app),
    exportCsv: (apps) => ipcRenderer.invoke('apps:exportCsv', apps),
  },
  diagnose: {
    runAll: () => ipcRenderer.invoke('diagnose:runAll'),
    runOne: (script, testId) => ipcRenderer.invoke('diagnose:runOne', script, testId),
    getLast: () => ipcRenderer.invoke('diagnose:getLast'),
  },
  repair: {
    run: (actionId) => ipcRenderer.invoke('repair:run', actionId),
  },
  cleanup: {
    checkAll: (isAdmin) => ipcRenderer.invoke('cleanup:checkAll', isAdmin),
    runTask: (taskId, mode) => ipcRenderer.invoke('cleanup:runTask', taskId, mode),
    runAll: (mode) => ipcRenderer.invoke('cleanup:runAll', mode),
    getLast: () => ipcRenderer.invoke('cleanup:getLast'),
  },
  ai: {
    runTab: (script, args) => ipcRenderer.invoke('ai:runTab', script, args),
    listEnvs: () => ipcRenderer.invoke('ai:listEnvs'),
    deleteEnv: (template) => ipcRenderer.invoke('ai:deleteEnv', template),
  },
  internals: {
    listProcesses: () => ipcRenderer.invoke('internals:listProcesses'),
    inspectProcess: (pid) => ipcRenderer.invoke('internals:inspectProcess', pid),
    pickPath: (kind) => ipcRenderer.invoke('internals:pickPath', kind),
  },
  storage: {
    analyzeSpace: (rootPath, opts) => ipcRenderer.invoke('storage:analyzeSpace', rootPath, opts),
    getDisksSmart: () => ipcRenderer.invoke('storage:getDisksSmart'),
    openDiskMgmt: () => ipcRenderer.invoke('storage:openDiskMgmt'),
  },
  reports: {
    list: () => ipcRenderer.invoke('reports:list'),
    generate: (opts) => ipcRenderer.invoke('reports:generate', opts),
    mergeCsv: (files) => ipcRenderer.invoke('reports:mergeCsv', files),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (partial) => ipcRenderer.invoke('settings:update', partial),
    onChanged: (cb) => {
      const h = (_e, data) => cb(data);
      ipcRenderer.on('settings:changed', h);
      return () => ipcRenderer.removeListener('settings:changed', h);
    },
  },
  logs: {
    list: () => ipcRenderer.invoke('logs:list'),
    audit: () => ipcRenderer.invoke('logs:audit'),
    getPath: () => ipcRenderer.invoke('logs:path'),
    export: () => ipcRenderer.invoke('logs:export'),
    onEntry: (cb) => {
      const h = (_e, entry) => cb(entry);
      ipcRenderer.on('logs:entry', h);
      return () => ipcRenderer.removeListener('logs:entry', h);
    },
    onAudit: (cb) => {
      const h = (_e, entry) => cb(entry);
      ipcRenderer.on('logs:auditEntry', h);
      return () => ipcRenderer.removeListener('logs:auditEntry', h);
    },
  },
  scripts: {
    cancel: (runId) => ipcRenderer.invoke('scripts:cancel', runId),
    onProgress: (cb) => {
      const h = (_e, data) => cb(data);
      ipcRenderer.on('scripts:progress', h);
      return () => ipcRenderer.removeListener('scripts:progress', h);
    },
  },
  network: {
    runTool: (actionId, params, runId) => ipcRenderer.invoke('network:runTool', actionId, params, runId),
    listProfiles: () => ipcRenderer.invoke('network:listProfiles'),
    saveProfile: (profile) => ipcRenderer.invoke('network:saveProfile', profile),
    deleteProfile: (profileId) => ipcRenderer.invoke('network:deleteProfile', profileId),
    exportProfiles: (profileIds) => ipcRenderer.invoke('network:exportProfiles', profileIds),
    importProfiles: () => ipcRenderer.invoke('network:importProfiles'),
    runBundle: (opts) => ipcRenderer.invoke('network:runBundle', opts),
  },
  troubleshoot: {
    listWorkflows: () => ipcRenderer.invoke('troubleshoot:listWorkflows'),
    runWorkflow: (workflowId, opts) => ipcRenderer.invoke('troubleshoot:runWorkflow', workflowId, opts),
    verifyRemediation: (sessionId, actionId, actionResult) => ipcRenderer.invoke('troubleshoot:verifyRemediation', sessionId, actionId, actionResult),
    listHistory: (limit) => ipcRenderer.invoke('troubleshoot:listHistory', limit),
    exportSession: (sessionId) => ipcRenderer.invoke('troubleshoot:exportSession', sessionId),
  },
  packages: {
    listSources: () => ipcRenderer.invoke('packages:listSources'),
    scanUpdates: (opts) => ipcRenderer.invoke('packages:scanUpdates', opts),
    applyOperation: (req) => ipcRenderer.invoke('packages:applyOperation', req),
    bulkUpdate: (items, opts) => ipcRenderer.invoke('packages:bulkUpdate', items, opts),
    getPolicy: () => ipcRenderer.invoke('packages:getPolicy'),
    savePolicy: (partial) => ipcRenderer.invoke('packages:savePolicy', partial),
    listBaselines: () => ipcRenderer.invoke('packages:listBaselines'),
    exportList: (opts) => ipcRenderer.invoke('packages:exportList', opts),
    importList: () => ipcRenderer.invoke('packages:importList'),
    getCache: () => ipcRenderer.invoke('packages:getCache'),
    getSchedule: (taskName) => ipcRenderer.invoke('packages:getSchedule', taskName),
    setSchedule: (cfg) => ipcRenderer.invoke('packages:setSchedule', cfg),
    inspectBios: () => ipcRenderer.invoke('packages:inspectBios'),
    checkFirmwareUpdates: (opts) => ipcRenderer.invoke('packages:checkFirmwareUpdates', opts),
    inspectBiosPackage: (packagePath) => ipcRenderer.invoke('packages:inspectBiosPackage', packagePath),
    runBiosAction: (req) => ipcRenderer.invoke('packages:runBiosAction', req),
    pickBiosFile: (kind) => ipcRenderer.invoke('packages:pickBiosFile', kind),
  },
  hardware: {
    listDrivers: (filter) => ipcRenderer.invoke('hardware:listDrivers', filter),
    exportDrivers: (opts) => ipcRenderer.invoke('hardware:exportDrivers', opts),
    listDriverPacks: () => ipcRenderer.invoke('hardware:listDriverPacks'),
    compareDriverPack: (packDir) => ipcRenderer.invoke('hardware:compareDriverPack', packDir),
    importDriverPack: (packDir, mode) => ipcRenderer.invoke('hardware:importDriverPack', packDir, mode),
    removeDriver: (infName, mode, confirmRemoval) => ipcRenderer.invoke('hardware:removeDriver', infName, mode, confirmRemoval),
    listPrinters: () => ipcRenderer.invoke('hardware:listPrinters'),
    testPrinter: (hostAddress, portNumber, printerName) => ipcRenderer.invoke('hardware:testPrinter', hostAddress, portNumber, printerName),
    listPrintJobs: (printerName) => ipcRenderer.invoke('hardware:listPrintJobs', printerName),
    managePrinter: (req) => ipcRenderer.invoke('hardware:managePrinter', req),
    exportPrinterReport: () => ipcRenderer.invoke('hardware:exportPrinterReport'),
  },
  provisioning: {
    listProfiles: () => ipcRenderer.invoke('provisioning:listProfiles'),
    saveCustomProfile: (profile) => ipcRenderer.invoke('provisioning:saveCustomProfile', profile),
    preflight: (profileId, overrides) => ipcRenderer.invoke('provisioning:preflight', profileId, overrides),
    buildPlan: (profileId, overrides) => ipcRenderer.invoke('provisioning:buildPlan', profileId, overrides),
    startOrResume: (req) => ipcRenderer.invoke('provisioning:startOrResume', req),
    listRuns: () => ipcRenderer.invoke('provisioning:listRuns'),
    exportReport: (runId) => ipcRenderer.invoke('provisioning:exportReport', runId),
  },
  assets: {
    collectCurrent: (meta) => ipcRenderer.invoke('assets:collectCurrent', meta),
    listAssets: () => ipcRenderer.invoke('assets:listAssets'),
    getAsset: (machineId) => ipcRenderer.invoke('assets:getAsset', machineId),
    updateAssignment: (machineId, patch) => ipcRenderer.invoke('assets:updateAssignment', machineId, patch),
    addMaintenanceRecord: (machineId, record) => ipcRenderer.invoke('assets:addMaintenanceRecord', machineId, record),
    evaluateHealthV2: (machineId, opts) => ipcRenderer.invoke('assets:evaluateHealthV2', machineId, opts),
    exportAssetReport: (machineId) => ipcRenderer.invoke('assets:exportAssetReport', machineId),
    purgeRetention: (retentionDays) => ipcRenderer.invoke('assets:purgeRetention', retentionDays),
  },
  winpe: {
    detectEnvironment: () => ipcRenderer.invoke('winpe:detectEnvironment'),
    stageWorkspace: (req) => ipcRenderer.invoke('winpe:stageWorkspace', req),
    buildIso: (req) => ipcRenderer.invoke('winpe:buildIso', req),
    createUsb: (req) => ipcRenderer.invoke('winpe:createUsb', req),
    verifyMedia: (workspaceDir) => ipcRenderer.invoke('winpe:verifyMedia', workspaceDir),
    runOfflineTool: (req) => ipcRenderer.invoke('winpe:runOfflineTool', req),
  },
  fleet: {
    getConfig: () => ipcRenderer.invoke('fleet:getConfig'),
    saveConfig: (partial) => ipcRenderer.invoke('fleet:saveConfig', partial),
    saveCredentials: (creds) => ipcRenderer.invoke('fleet:saveCredentials', creds),
    clearCredentials: () => ipcRenderer.invoke('fleet:clearCredentials'),
    testConnection: () => ipcRenderer.invoke('fleet:testConnection'),
    syncDevices: () => ipcRenderer.invoke('fleet:syncDevices'),
    listDevices: (opts) => ipcRenderer.invoke('fleet:listDevices', opts),
    runRemoteDiagnostic: (req) => ipcRenderer.invoke('fleet:runRemoteDiagnostic', req),
    createDeployment: (req) => ipcRenderer.invoke('fleet:createDeployment', req),
    approveAndRunDeployment: (jobId, approval) => ipcRenderer.invoke('fleet:approveAndRunDeployment', jobId, approval),
    cancelJob: (jobId) => ipcRenderer.invoke('fleet:cancelJob', jobId),
    listJobs: () => ipcRenderer.invoke('fleet:listJobs'),
    getDashboard: () => ipcRenderer.invoke('fleet:getDashboard'),
    exportLabComparison: (groupName) => ipcRenderer.invoke('fleet:exportLabComparison', groupName),
    saveAutomationPolicy: (policy) => ipcRenderer.invoke('fleet:saveAutomationPolicy', policy),
  },
  fleetCtrl: {
    getStatus: () => ipcRenderer.invoke('fleetCtrl:getStatus'),
    inspectCert: (serverUrl) => ipcRenderer.invoke('fleetCtrl:inspectCert', serverUrl),
    pinCert: (serverUrl, fingerprint) => ipcRenderer.invoke('fleetCtrl:pinCert', serverUrl, fingerprint),
    signIn: (req) => ipcRenderer.invoke('fleetCtrl:signIn', req),
    lock: (reason) => ipcRenderer.invoke('fleetCtrl:lock', reason),
    setDryRun: (enabled) => ipcRenderer.invoke('fleetCtrl:setDryRun', enabled),
    getInventory: (opts) => ipcRenderer.invoke('fleetCtrl:getInventory', opts),
    listActions: () => ipcRenderer.invoke('fleetCtrl:listActions'),
    previewAction: (req) => ipcRenderer.invoke('fleetCtrl:previewAction', req),
    executeAction: (req) => ipcRenderer.invoke('fleetCtrl:executeAction', req),
    cancelBatch: (batchId) => ipcRenderer.invoke('fleetCtrl:cancelBatch', batchId),
    retryFailed: (batchId) => ipcRenderer.invoke('fleetCtrl:retryFailed', batchId),
    listBatches: () => ipcRenderer.invoke('fleetCtrl:listBatches'),
    listAudit: (limit) => ipcRenderer.invoke('fleetCtrl:listAudit', limit),
    startLiveEvents: (filter) => ipcRenderer.invoke('fleetCtrl:startLiveEvents', filter),
    stopLiveEvents: () => ipcRenderer.invoke('fleetCtrl:stopLiveEvents'),
    openWebUi: (req) => ipcRenderer.invoke('fleetCtrl:openWebUi', req),
    onLiveEvent: (cb) => {
      const h = (_e, data) => cb(data);
      ipcRenderer.on('fleetCtrl:liveEvent', h);
      return () => ipcRenderer.removeListener('fleetCtrl:liveEvent', h);
    },
    onStatusChanged: (cb) => {
      const h = (_e, data) => cb(data);
      ipcRenderer.on('fleetCtrl:statusChanged', h);
      return () => ipcRenderer.removeListener('fleetCtrl:statusChanged', h);
    },
  },
  integrations: {
    listTools: () => ipcRenderer.invoke('integrations:listTools'),
    verifyTool: (toolId, customPath) => ipcRenderer.invoke('integrations:verifyTool', toolId, customPath),
    runBuiltin: (toolId, params) => ipcRenderer.invoke('integrations:runBuiltin', toolId, params),
    launchExternal: (toolId, customPath) => ipcRenderer.invoke('integrations:launchExternal', toolId, customPath),
    attachToMachineHistory: (machineId, toolResult) => ipcRenderer.invoke('integrations:attachToMachineHistory', machineId, toolResult),
  },
});
