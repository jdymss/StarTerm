'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * 安全预加载桥接层：仅暴露最小化白名单 API，禁止渲染层直接访问 Node/FS
 */
contextBridge.exposeInMainWorld('nettermAPI', {
  // 保险箱与安全认证
  getVaultStatus: () => ipcRenderer.invoke('vault:status'),
  unlockVault: (password) => ipcRenderer.invoke('vault:unlock', password),
  lockVault: () => ipcRenderer.invoke('vault:lock'),
  setMasterPassword: (payload) => ipcRenderer.invoke('vault:set-master-password', payload),
  disableMasterPassword: (currentPassword) =>
    ipcRenderer.invoke('vault:disable-master-password', currentPassword),

  // 站点地址簿（电话簿）
  listSites: () => ipcRenderer.invoke('sites:list'),
  saveSite: (site) => ipcRenderer.invoke('sites:save', site),
  deleteSite: (siteId) => ipcRenderer.invoke('sites:delete', siteId),
  revealSitePassword: (siteId) => ipcRenderer.invoke('sites:reveal-password', siteId),

  // 设置与打印（文件 / 本地打印机 / 网络打印机）
  getMacros: () => ipcRenderer.invoke('macros:get'),
  saveMacros: (macros) => ipcRenderer.invoke('macros:save', macros),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  browseSavePrintFile: (defaultPath) => ipcRenderer.invoke('dialog:browse-print-file', defaultPath),
  browseLaunchProgram: () => ipcRenderer.invoke('dialog:browse-program'),
  openPathExternal: (filePath) => ipcRenderer.invoke('shell:open-path', filePath),
  showItemInFolder: (filePath) => ipcRenderer.invoke('shell:show-in-folder', filePath),
  writeClipboard: (text) => ipcRenderer.invoke('clipboard:write', text),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  listPrinters: () => ipcRenderer.invoke('printers:list'),
  printScreenText: (payload) => ipcRenderer.invoke('printers:print-screen', payload),
  sendTestPrint: (printSettings) => ipcRenderer.invoke('printers:test', printSettings),

  // 多窗口与调试诊断
  openNewWindow: () => ipcRenderer.invoke('window:new'),
  toggleDevTools: () => ipcRenderer.invoke('window:toggle-devtools'),
  getDebugLogs: () => ipcRenderer.invoke('debug:list'),
  clearDebugLogs: () => ipcRenderer.invoke('debug:clear'),
  logClientDebug: (entry) => ipcRenderer.send('debug:client-log', entry),
  openDebugLogDir: () => ipcRenderer.invoke('debug:open-dir'),

  // 配色方案
  getThemes: () => ipcRenderer.invoke('themes:list'),
  importColorIni: () => ipcRenderer.invoke('themes:import-ini'),

  // 终端会话控制
  connectSession: (payload) => ipcRenderer.invoke('terminal:connect', payload),
  writeSession: (sessionId, data) => ipcRenderer.send('terminal:write', { sessionId, data }),
  resizeSession: (sessionId, cols, rows) =>
    ipcRenderer.send('terminal:resize', { sessionId, cols, rows }),
  disconnectSession: (sessionId) => ipcRenderer.invoke('terminal:disconnect', sessionId),
  setSessionEncoding: (sessionId, encoding) =>
    ipcRenderer.invoke('terminal:set-encoding', { sessionId, encoding }),
  replaySessionHistory: (sessionId) => ipcRenderer.invoke('terminal:replay-history', sessionId),
  toggleLogging: (sessionId, enable) =>
    ipcRenderer.invoke('terminal:toggle-log', { sessionId, enable }),
  expandMacro: (command) => ipcRenderer.invoke('terminal:expand-macro', command),

  // 事件订阅
  onTerminalData: (cb) => {
    const handler = (_, payload) => cb(payload);
    ipcRenderer.on('terminal:data', handler);
    return () => ipcRenderer.removeListener('terminal:data', handler);
  },
  onTerminalStatus: (cb) => {
    const handler = (_, payload) => cb(payload);
    ipcRenderer.on('terminal:status', handler);
    return () => ipcRenderer.removeListener('terminal:status', handler);
  },
  onTerminalError: (cb) => {
    const handler = (_, payload) => cb(payload);
    ipcRenderer.on('terminal:error', handler);
    return () => ipcRenderer.removeListener('terminal:error', handler);
  },
  onPrintSaved: (cb) => {
    const handler = (_, payload) => cb(payload);
    ipcRenderer.on('terminal:print-saved', handler);
    return () => ipcRenderer.removeListener('terminal:print-saved', handler);
  },
  onDebugLog: (cb) => {
    const handler = (_, entry) => cb(entry);
    ipcRenderer.on('debug:entry', handler);
    return () => ipcRenderer.removeListener('debug:entry', handler);
  },
  onVaultUpdated: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('vault:updated', handler);
    return () => ipcRenderer.removeListener('vault:updated', handler);
  },
  onMenuAction: (cb) => {
    const handler = (_, action) => cb(action);
    ipcRenderer.on('menu:action', handler);
    return () => ipcRenderer.removeListener('menu:action', handler);
  },
});
