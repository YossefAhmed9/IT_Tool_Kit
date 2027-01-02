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
});
