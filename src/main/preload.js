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
  network: {
    run: (actionId, params) => ipcRenderer.invoke('network:run', actionId, params),
    cancel: () => ipcRenderer.invoke('network:cancel'),
    listProfiles: () => ipcRenderer.invoke('network:listProfiles'),
    saveProfile: (profile) => ipcRenderer.invoke('network:saveProfile', profile),
    deleteProfile: (id) => ipcRenderer.invoke('network:deleteProfile', id),
    exportProfiles: () => ipcRenderer.invoke('network:exportProfiles'),
    importProfiles: (rawJson) => ipcRenderer.invoke('network:importProfiles', rawJson),
    runBundle: (opts) => ipcRenderer.invoke('network:runBundle', opts),
  },
  troubleshoot: {
    list: () => ipcRenderer.invoke('troubleshoot:list'),
    sessions: () => ipcRenderer.invoke('troubleshoot:sessions'),
    diagnose: (workflowId, params) => ipcRenderer.invoke('troubleshoot:diagnose', workflowId, params),
    previewAction: (sessionId, actionId, params) => ipcRenderer.invoke('troubleshoot:previewAction', sessionId, actionId, params),
    applyAction: (sessionId, actionId, params, approved) => ipcRenderer.invoke('troubleshoot:applyAction', sessionId, actionId, params, approved),
    undoAction: (sessionId, actionId) => ipcRenderer.invoke('troubleshoot:undoAction', sessionId, actionId),
    verify: (sessionId) => ipcRenderer.invoke('troubleshoot:verify', sessionId),
    exportSession: (sessionId) => ipcRenderer.invoke('troubleshoot:export', sessionId),
  },
  packages: {
    listAdapters: () => ipcRenderer.invoke('packages:adapters'),
    getPolicy: () => ipcRenderer.invoke('packages:policy'),
    setExclusion: (pkgId, excluded) => ipcRenderer.invoke('packages:setExclusion', pkgId, excluded),
    setPin: (pkgId, version) => ipcRenderer.invoke('packages:setPin', pkgId, version),
    setSchedule: (sched) => ipcRenderer.invoke('packages:setSchedule', sched),
    checkUpdates: (opts) => ipcRenderer.invoke('packages:checkUpdates', opts),
    bulkUpdate: (items, opts) => ipcRenderer.invoke('packages:bulkUpdate', items, opts),
    getBaselines: () => ipcRenderer.invoke('packages:baselines'),
    exportList: () => ipcRenderer.invoke('packages:exportList'),
    importList: (rawJson) => ipcRenderer.invoke('packages:importList', rawJson),
    getCacheInfo: () => ipcRenderer.invoke('packages:cacheInfo'),
    clearCache: () => ipcRenderer.invoke('packages:clearCache'),
  },
  hardware: {
    drivers: (op, mode, params) => ipcRenderer.invoke('hardware:drivers', op, mode, params),
    printers: (op, mode, params) => ipcRenderer.invoke('hardware:printers', op, mode, params),
    compareBackup: (cur, bakPath) => ipcRenderer.invoke('hardware:compareBackup', cur, bakPath),
    exportPrinterReport: (inv, diag) => ipcRenderer.invoke('hardware:exportPrinterReport', inv, diag),
  },
  provisioning: {
    listProfiles: () => ipcRenderer.invoke('provisioning:listProfiles'),
    saveCustomProfile: (prof) => ipcRenderer.invoke('provisioning:saveCustomProfile', prof),
    preflight: (profileId, cfg) => ipcRenderer.invoke('provisioning:preflight', profileId, cfg),
    plan: (profileId, cfg) => ipcRenderer.invoke('provisioning:plan', profileId, cfg),
    start: (profileId, cfg) => ipcRenderer.invoke('provisioning:start', profileId, cfg),
    resume: (runId) => ipcRenderer.invoke('provisioning:resume', runId),
    cancel: () => ipcRenderer.invoke('provisioning:cancel'),
    status: () => ipcRenderer.invoke('provisioning:status'),
  },
  assets: {
    list: () => ipcRenderer.invoke('assets:list'),
    get: (machineId) => ipcRenderer.invoke('assets:get', machineId),
    captureLocal: (meta) => ipcRenderer.invoke('assets:captureLocal', meta),
    saveMeta: (machineId, meta) => ipcRenderer.invoke('assets:saveMeta', machineId, meta),
    addMaintenance: (machineId, rec) => ipcRenderer.invoke('assets:addMaintenance', machineId, rec),
    healthV2: (weights) => ipcRenderer.invoke('assets:healthV2', weights),
    export: (machineId) => ipcRenderer.invoke('assets:export', machineId),
  },
  recovery: {
    checkPrereqs: () => ipcRenderer.invoke('recovery:checkPrereqs'),
    buildWorkspace: (workDir, driverPackDir, mode) => ipcRenderer.invoke('recovery:buildWorkspace', workDir, driverPackDir, mode),
    createIso: (workDir, outputIso, mode) => ipcRenderer.invoke('recovery:createIso', workDir, outputIso, mode),
    createUsb: (opts, mode) => ipcRenderer.invoke('recovery:createUsb', opts, mode),
    offlineInspect: (opts) => ipcRenderer.invoke('recovery:offlineInspect', opts),
  },
  fleet: {
    getConfig: () => ipcRenderer.invoke('fleet:getConfig'),
    saveConfig: (partial) => ipcRenderer.invoke('fleet:saveConfig', partial),
    setSecret: (secret) => ipcRenderer.invoke('fleet:setSecret', secret),
    testConnection: () => ipcRenderer.invoke('fleet:testConnection'),
    syncInventory: () => ipcRenderer.invoke('fleet:syncInventory'),
    listDevices: () => ipcRenderer.invoke('fleet:listDevices'),
    runDiagnostic: (opts) => ipcRenderer.invoke('fleet:runDiagnostic', opts),
    runDeployment: (opts) => ipcRenderer.invoke('fleet:runDeployment', opts),
    cancelJob: (jobId) => ipcRenderer.invoke('fleet:cancelJob', jobId),
    listJobs: () => ipcRenderer.invoke('fleet:listJobs'),
    dashboard: () => ipcRenderer.invoke('fleet:dashboard'),
  },
  integrations: {
    list: () => ipcRenderer.invoke('integrations:list'),
    runBuiltin: (toolId, params) => ipcRenderer.invoke('integrations:runBuiltin', toolId, params),
    verifyExternal: (toolId, filePath, expectedSha) => ipcRenderer.invoke('integrations:verifyExternal', toolId, filePath, expectedSha),
    attachToAsset: (machineId, toolId, result) => ipcRenderer.invoke('integrations:attachToAsset', machineId, toolId, result),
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
    onProgress: (cb) => {
      const h = (_e, data) => cb(data);
      ipcRenderer.on('scripts:progress', h);
      return () => ipcRenderer.removeListener('scripts:progress', h);
    },
  },
});
