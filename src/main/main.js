'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { app, BrowserWindow, Menu, ipcMain, dialog, screen, shell, clipboard } = require('electron');
const { VaultManager } = require('./vault');
const { TerminalManager, expandMacroCommand } = require('./terminalManager');
const { DEFAULT_SCHEMES, parseColorIni } = require('./colorParser');
const { DebugLogger } = require('./debugLogger');
const { dispatchPrintJob, formatPrintableHtml } = require('./printerService');

const windows = new Set();
const sessionOwners = new Map();
let vault = null;
let terminalManager = null;
let debugLogger = null;
let customThemes = {};
let windowSeq = 0;

function getUserDataDir() {
  return path.join(app.getPath('userData'), 'starterm-data');
}

function getTargetWindow(senderWindow) {
  if (senderWindow && !senderWindow.isDestroyed()) return senderWindow;
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed()) return focused;
  for (const win of windows) {
    if (!win.isDestroyed()) return win;
  }
  return null;
}

function sendToWindow(win, channel, payload) {
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, payload);
  }
}

function sendToSessionOwner(sessionId, channel, payload) {
  const win = sessionOwners.get(sessionId);
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, payload);
    return;
  }
  // 兜底：若找不到映射则仅忽略，防止误发送到其他窗口
}

function broadcastToWindows(channel, payload) {
  for (const win of windows) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

/**
 * 使用隐藏无边框 BrowserWindow 按等宽字体排版并调用系统打印机输出文本报表
 */
function printTextWithHiddenWindow({ text, deviceName = '', orientation = 'auto', silent = true, title = 'StarTerm 打印作业' }) {
  return new Promise((resolve, reject) => {
    const html = formatPrintableHtml(text, { orientation, title });
    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
    const printWin = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    let finished = false;
    const done = (err, info) => {
      if (finished) return;
      finished = true;
      try {
        if (!printWin.isDestroyed()) printWin.close();
      } catch (_) {}
      if (err) reject(err);
      else resolve(info);
    };

    const timer = setTimeout(() => done(new Error('系统打印准备超时（15 秒）')), 15000);
    printWin.webContents.on('did-fail-load', (_, errorCode, errorDesc) => {
      clearTimeout(timer);
      done(new Error(`加载打印页面失败：${errorDesc} (${errorCode})`));
    });
    printWin.webContents.on('did-finish-load', () => {
      const opts = {
        silent: Boolean(silent),
        printBackground: false,
      };
      if (deviceName) {
        opts.deviceName = deviceName;
      }
      printWin.webContents.print(opts, (success, failureReason) => {
        clearTimeout(timer);
        if (!success) {
          done(new Error(`系统打印未完成：${failureReason || '用户取消或打印机异常'}`));
        } else {
          done(null, {
            target: 'local',
            protocol: 'os-print',
            destination: deviceName || '系统默认打印机',
            bytes: Buffer.byteLength(text || '', 'utf8'),
          });
        }
      });
    });

    printWin.loadURL(dataUrl);
  });
}

function buildChineseMenu() {
  const sendAction = (action) => sendToWindow(getTargetWindow(), 'menu:action', action);

  const template = [
    {
      label: '文件(&F)',
      submenu: [
        { label: '新建 StarTerm 窗口', accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow() },
        { type: 'separator' },
        { label: '快速连接...', accelerator: 'CmdOrCtrl+N', click: () => sendAction('quick-connect') },
        { label: '打开电话簿...', accelerator: 'CmdOrCtrl+D', click: () => sendAction('open-directory') },
        { type: 'separator' },
        { label: '打印当前屏幕...', accelerator: 'CmdOrCtrl+P', click: () => sendAction('print-screen') },
        { label: '打印与打印机设置...', click: () => sendAction('open-print-settings') },
        { label: '开启/停止会话日志', accelerator: 'CmdOrCtrl+L', click: () => sendAction('toggle-log') },
        { label: '导入 COLOR.INI 配色...', click: () => sendAction('import-color-ini') },
        { type: 'separator' },
        { label: '断开当前连接', accelerator: 'CmdOrCtrl+W', click: () => sendAction('disconnect-active') },
        { label: '退出 StarTerm', accelerator: 'Alt+F4', role: 'quit' },
      ],
    },
    {
      label: '编辑(&E)',
      submenu: [
        { label: '复制选中文本', accelerator: 'CmdOrCtrl+Shift+C', click: () => sendAction('copy') },
        { label: '粘贴到终端', accelerator: 'CmdOrCtrl+Shift+V', click: () => sendAction('paste') },
        { type: 'separator' },
        { label: '清除当前屏幕', accelerator: 'CmdOrCtrl+K', click: () => sendAction('clear-screen') },
      ],
    },
    {
      label: '连接(&C)',
      submenu: [
        { label: '重新连接当前会话', accelerator: 'CmdOrCtrl+R', click: () => sendAction('reconnect-active') },
        { label: '电话簿管理', click: () => sendAction('open-directory') },
        { label: '快速连接弹窗', click: () => sendAction('quick-connect') },
      ],
    },
    {
      label: '选项(&O)',
      submenu: [
        { label: '字体与颜色设置...', click: () => sendAction('open-settings') },
        { label: '编辑功能键 (F1-F20 / PF1-PF4)', click: () => sendAction('open-macros') },
        { label: '显示/隐藏功能键栏', click: () => sendAction('toggle-function-bar') },
        { label: '显示/隐藏图标工具栏', click: () => sendAction('toggle-toolbar') },
        { label: '切换画面适配模式 (自动调整铺满 / 自由行列)', click: () => sendAction('toggle-resize-mode') },
        { type: 'separator' },
        { label: '设置 / 修改主密码', click: () => sendAction('open-master-password') },
        { label: '立即锁定客户端', accelerator: 'CmdOrCtrl+Alt+L', click: () => sendAction('lock-vault') },
      ],
    },
    {
      label: '帮助(&H)',
      submenu: [
        { label: '显示/隐藏调试日志面板 (Debug)', accelerator: 'CmdOrCtrl+Shift+D', click: () => sendAction('toggle-debug') },
        {
          label: '打开开发者工具 (DevTools)',
          accelerator: 'F12',
          click: () => {
            const win = getTargetWindow();
            if (win && !win.isDestroyed()) {
              win.webContents.toggleDevTools();
            }
          },
        },
        { type: 'separator' },
        { label: '快捷键与宏语法说明', click: () => sendAction('open-help') },
        {
          label: '关于 StarTerm',
          click: () => {
            dialog.showMessageBox(getTargetWindow(), {
              type: 'info',
              title: '关于 StarTerm',
              message: `StarTerm v${app.getVersion()}`,
              detail: 'StarTerm',
            });
          },
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

function registerIpcHandlers() {
  ipcMain.handle('vault:status', () => ({
    hasMasterPassword: vault.hasMasterPassword(),
    isLocked: vault.isLocked(),
  }));

  ipcMain.handle('vault:unlock', (_, password) => {
    const ok = vault.unlock(password);
    debugLogger.info('vault', ok ? '主密码解锁成功' : '主密码解锁失败');
    return { ok, isLocked: vault.isLocked() };
  });

  ipcMain.handle('vault:lock', () => {
    vault.lock();
    debugLogger.info('vault', '客户端已锁定');
    broadcastToWindows('vault:updated');
    return { isLocked: vault.isLocked() };
  });

  ipcMain.handle('vault:set-master-password', (_, { newPassword, currentPassword }) => {
    vault.setMasterPassword(newPassword, currentPassword);
    debugLogger.info('vault', '主密码已更新');
    return { ok: true, hasMasterPassword: true };
  });

  ipcMain.handle('vault:disable-master-password', (_, currentPassword) => {
    vault.disableMasterPassword(currentPassword);
    debugLogger.info('vault', '主密码安全锁已关闭');
    broadcastToWindows('vault:updated');
    return { ok: true, hasMasterPassword: false };
  });

  ipcMain.handle('sites:list', () => vault.listSites(false));
  ipcMain.handle('sites:save', (_, site) => {
    const saved = vault.saveSite(site);
    debugLogger.info('vault', `已保存站点：${saved.name}`, {
      protocol: saved.protocol,
      host: saved.host,
      port: saved.port,
      encoding: saved.encoding,
      autoLogin: saved.autoLogin,
    });
    broadcastToWindows('vault:updated');
    return saved;
  });
  ipcMain.handle('sites:delete', (_, siteId) => {
    const ok = vault.deleteSite(siteId);
    broadcastToWindows('vault:updated');
    return ok;
  });

  ipcMain.handle('sites:reveal-password', (_, siteId) => {
    if (vault.isLocked()) {
      throw new Error('客户端处于锁定状态，请先解锁主密码');
    }
    const site = vault.getSiteWithSecrets(siteId);
    if (!site) {
      throw new Error('未找到对应的站点配置');
    }
    debugLogger.info('vault', `用户主动查看站点密码：${site.name}`);
    return { password: site.password || '' };
  });

  ipcMain.handle('macros:get', () => vault.getMacros());
  ipcMain.handle('macros:save', (_, macros) => vault.saveMacros(macros));

  ipcMain.handle('settings:get', () => vault.getSettings());
  ipcMain.handle('settings:save', (_, partial) => vault.saveSettings(partial));

  ipcMain.handle('window:new', () => {
    createWindow();
    return { ok: true, count: windows.size };
  });

  ipcMain.handle('window:toggle-devtools', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) {
      win.webContents.toggleDevTools();
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('debug:list', () => debugLogger.getEntries());
  ipcMain.handle('debug:clear', () => {
    debugLogger.clear();
    return true;
  });
  ipcMain.on('debug:client-log', (_, entry) => {
    if (!entry) return;
    debugLogger.log(entry.level || 'INFO', entry.scope || 'renderer', entry.message || '', entry.meta || null);
  });
  ipcMain.handle('debug:open-dir', () => {
    const dir = path.join(getUserDataDir(), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });

  ipcMain.handle('dialog:browse-print-file', async (event, defaultPath) => {
    const res = await dialog.showSaveDialog(getTargetWindow(BrowserWindow.fromWebContents(event.sender)), {
      title: '选择打印输出档案路径',
      defaultPath: defaultPath || 'ERP.xls',
      filters: [
        { name: 'Excel / 表格文件', extensions: ['xls', 'csv', 'txt'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    return res.canceled ? null : res.filePath;
  });

  ipcMain.handle('dialog:browse-program', async (event) => {
    const res = await dialog.showOpenDialog(getTargetWindow(BrowserWindow.fromWebContents(event.sender)), {
      title: '选择存档后要启动的程序',
      properties: ['openFile'],
      filters: [
        { name: '可执行程序', extensions: ['exe', 'bat', 'cmd', 'app', '*'] },
      ],
    });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle('shell:open-path', async (_, filePath) => {
    if (!filePath) return '';
    return shell.openPath(filePath);
  });

  ipcMain.handle('shell:show-in-folder', (_, filePath) => {
    if (filePath) shell.showItemInFolder(filePath);
    return true;
  });

  ipcMain.handle('clipboard:write', (_, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('clipboard:read', () => {
    return clipboard.readText() || '';
  });

  ipcMain.handle('printers:list', async (event) => {
    const win = getTargetWindow(BrowserWindow.fromWebContents(event.sender));
    if (!win) return [];
    try {
      const list = await win.webContents.getPrintersAsync();
      debugLogger.info('printer', `已枚举系统打印机 ${list.length} 台`);
      return list.map((p) => ({
        name: p.name,
        displayName: p.displayName || p.name,
        description: p.description || '',
        status: p.status,
        isDefault: Boolean(p.isDefault),
      }));
    } catch (err) {
      debugLogger.error('printer', `枚举系统打印机失败：${err.message}`);
      throw err;
    }
  });

  ipcMain.handle('printers:print-screen', async (_, { text, encoding = 'utf8', overrideSettings = null }) => {
    const cfg = overrideSettings ? { ...vault.getSettings().printToFile, ...overrideSettings } : vault.getSettings().printToFile;
    const rawBuffer = Buffer.from(String(text || ''), 'utf8');
    debugLogger.info('printer', '发起手动打印屏幕', { mode: cfg.mode, bytes: rawBuffer.length });
    const res = await dispatchPrintJob(rawBuffer, 'utf8', cfg, {
      printTextFn: printTextWithHiddenWindow,
    });
    debugLogger.info('printer', `打印屏幕完成：${res.destination || res.filePath}`, res);
    return res;
  });

  ipcMain.handle('printers:test', async (_, overrideSettings = null) => {
    const cfg = overrideSettings ? { ...vault.getSettings().printToFile, ...overrideSettings } : vault.getSettings().printToFile;
    const nowStr = new Date().toLocaleString('zh-CN');
    const sample = [
      '========================================',
      '        StarTerm 打印机测试页           ',
      '========================================',
      `时间: ${nowStr}`,
      `模式: ${cfg.mode || 'file'}`,
      `版本: StarTerm v${app.getVersion()}`,
      '中文对齐测试: 甲乙丙丁 1234567890 ABCD',
      '----------------------------------------',
      '如果您看到本页内容，说明打印机配置正常！',
      '\f',
    ].join('\r\n');
    const rawBuffer = Buffer.from(sample, 'utf8');
    debugLogger.info('printer', '发送测试打印页', {
      mode: cfg.mode,
      localPrinter: cfg.localPrinter,
      networkHost: cfg.networkHost,
      networkProtocol: cfg.networkProtocol,
      networkPort: cfg.networkPort,
      lprQueue: cfg.lprQueue,
    });
    const res = await dispatchPrintJob(rawBuffer, 'utf8', cfg, {
      printTextFn: printTextWithHiddenWindow,
    });
    debugLogger.info('printer', `测试打印成功：${res.destination || res.filePath}`, res);
    return res;
  });

  ipcMain.handle('themes:list', () => ({
    ...DEFAULT_SCHEMES,
    ...customThemes,
  }));

  ipcMain.handle('themes:import-ini', async (event) => {
    const res = await dialog.showOpenDialog(getTargetWindow(BrowserWindow.fromWebContents(event.sender)), {
      title: '选择 NetTerm COLOR.INI 配色文件',
      filters: [
        { name: 'INI 配置文件', extensions: ['ini', 'INI'] },
        { name: '所有文件', extensions: ['*'] },
      ],
      properties: ['openFile'],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true };
    }
    const content = fs.readFileSync(res.filePaths[0], 'utf8');
    const parsed = parseColorIni(content);
    customThemes = { ...customThemes, ...parsed };
    return {
      canceled: false,
      importedCount: Object.keys(parsed).length,
      themes: { ...DEFAULT_SCHEMES, ...customThemes },
    };
  });

  ipcMain.handle('terminal:connect', (event, payload) => {
    if (vault.isLocked()) {
      throw new Error('客户端处于锁定状态，请先解锁主密码');
    }
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    if (senderWin && payload.sessionId) {
      sessionOwners.set(payload.sessionId, senderWin);
    }

    let connectCfg = { ...payload };
    // 如果从电话簿连接，主进程直接解密凭据，不经过渲染层暴露密码
    if (payload.siteId) {
      const site = vault.getSiteWithSecrets(payload.siteId);
      if (!site) {
        throw new Error('未找到对应的站点配置');
      }
      connectCfg = {
        ...connectCfg,
        protocol: site.protocol,
        host: site.host,
        port: site.port,
        username: site.username,
        authType: site.authType,
        password: site.password,
        privateKey: site.privateKey,
        termType: site.termType || payload.termType,
        encoding: site.encoding || payload.encoding,
        autoLogin: site.autoLogin !== false,
        autoReconnect: site.autoReconnect !== false,
        autoLoginScript: site.autoLoginScript,
      };
    }
    debugLogger.net('ipc', `收到连接请求 [${payload.sessionId}]`, {
      protocol: connectCfg.protocol,
      host: connectCfg.host,
      port: connectCfg.port,
      username: connectCfg.username,
      encoding: connectCfg.encoding,
      termType: connectCfg.termType,
      cols: connectCfg.cols,
      rows: connectCfg.rows,
      hasPassword: Boolean(connectCfg.password),
      autoLogin: connectCfg.autoLogin !== false,
    });
    terminalManager.connect(payload.sessionId, connectCfg);
    return { ok: true };
  });

  ipcMain.on('terminal:write', (_, { sessionId, data }) => {
    terminalManager.write(sessionId, data);
  });

  ipcMain.on('terminal:resize', (_, { sessionId, cols, rows }) => {
    terminalManager.resize(sessionId, cols, rows);
  });

  ipcMain.handle('terminal:disconnect', (_, sessionId) => {
    terminalManager.disconnect(sessionId);
    sessionOwners.delete(sessionId);
    return { ok: true };
  });

  ipcMain.handle('terminal:set-encoding', (_, { sessionId, encoding }) => {
    const res = terminalManager.setEncoding(sessionId, encoding);
    if (!res) return { ok: false };
    debugLogger.info('terminal', `会话 [${sessionId}] 切换编码为 ${res.encoding}`);
    return { ok: true, encoding: res.encoding, replayedText: res.replayedText };
  });

  ipcMain.handle('terminal:replay-history', (_, sessionId) => {
    const replayedText = terminalManager.replayHistory(sessionId);
    return { ok: true, replayedText };
  });

  ipcMain.handle('terminal:toggle-log', (_, { sessionId, enable }) => {
    return terminalManager.toggleLogging(sessionId, enable);
  });

  ipcMain.handle('terminal:expand-macro', (_, command) => expandMacroCommand(command));
}

function createWindow() {
  windowSeq += 1;
  const iconPath = path.join(__dirname, '../../assets/icon.png');
  const { workArea } = screen.getPrimaryDisplay();
  const winWidth = Math.min(1180, Math.max(760, Math.floor(workArea.width * 0.92)));
  const winHeight = Math.min(780, Math.max(540, Math.floor(workArea.height * 0.92)));
  const offset = ((windows.size) % 6) * 28;
  const x = Math.max(workArea.x, Math.floor(workArea.x + (workArea.width - winWidth) / 2) + offset);
  const y = Math.max(workArea.y, Math.floor(workArea.y + (workArea.height - winHeight) / 2) + offset);

  const win = new BrowserWindow({
    x,
    y,
    width: winWidth,
    height: winHeight,
    minWidth: 720,
    minHeight: 500,
    title: windows.size > 0 ? `StarTerm (窗口 ${windowSeq})` : 'StarTerm',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: '#d4d0c8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  windows.add(win);
  win.maximize();
  debugLogger?.info('window', `已创建新窗口 #${windowSeq}（当前窗口数：${windows.size}，已最大化全屏）`);

  win.loadFile(path.join(__dirname, '../renderer/index.html'));
  win.webContents.on('render-process-gone', (_, details) => {
    debugLogger?.error('window', `窗口渲染进程异常退出：${details.reason}`, details);
  });

  win.on('closed', () => {
    // 仅断开属于已关闭窗口的会话，不影响其他已打开窗口
    for (const [sid, owner] of Array.from(sessionOwners.entries())) {
      if (owner === win) {
        terminalManager?.disconnect(sid);
        sessionOwners.delete(sid);
      }
    }
    windows.delete(win);
    debugLogger?.info('window', `窗口已关闭（剩余窗口数：${windows.size}）`);
  });

  return win;
}

// 启用单实例锁，并在再次点击软件启动时弹出全新独立窗口（实现安全多开，同时共享同一套本地保险箱防止文件竞争损坏）
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    debugLogger?.info('app', '检测到再次启动软件，已自动新开独立 StarTerm 窗口');
    const win = createWindow();
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(() => {
    const dataDir = getUserDataDir();
    const logDir = path.join(dataDir, 'logs');
    debugLogger = new DebugLogger({
      logDir,
      onEntry: (entry) => broadcastToWindows('debug:entry', entry),
    });
    debugLogger.info('app', `StarTerm v${app.getVersion()} 启动`, {
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      node: process.versions.node,
      dataDir,
    });

    vault = new VaultManager(dataDir);
    terminalManager = new TerminalManager({
      logDir,
      getPrintSettings: () => vault.getSettings().printToFile,
      getAttrSettings: () => vault.getSettings().attrStyles,
      onDebug: (level, scope, message, meta) => debugLogger.log(level, scope, message, meta),
      printJobHandler: (rawBuffer, sessionEncoding, printCfg) =>
        dispatchPrintJob(rawBuffer, sessionEncoding, printCfg, {
          printTextFn: printTextWithHiddenWindow,
        }),
      onData: (sessionId, data) => sendToSessionOwner(sessionId, 'terminal:data', { sessionId, data }),
      onStatus: (sessionId, status, message) => {
        debugLogger.net('terminal', `[${sessionId}] 状态 -> ${status}: ${message}`);
        sendToSessionOwner(sessionId, 'terminal:status', { sessionId, status, message });
      },
      onError: (sessionId, message) => {
        debugLogger.error('terminal', `[${sessionId}] ${message}`);
        sendToSessionOwner(sessionId, 'terminal:error', { sessionId, message });
      },
      onPrintSaved: (sessionId, result) => {
        debugLogger.info('printer', `[${sessionId}] 透传打印任务已完成`, result);
        sendToSessionOwner(sessionId, 'terminal:print-saved', { sessionId, ...result });
        if (result.target === 'file' && result.afterSave === 'launch' && result.launchProgram) {
          try {
            execFile(result.launchProgram, [result.filePath], { shell: false }, (err) => {
              if (err) {
                debugLogger.error('printer', `启动指定程序失败：${err.message}`);
                sendToSessionOwner(sessionId, 'terminal:error', {
                  sessionId,
                  message: `启动指定程序失败：${err.message}`,
                });
              }
            });
          } catch (err) {
            debugLogger.error('printer', `启动指定程序失败：${err.message}`);
            sendToSessionOwner(sessionId, 'terminal:error', {
              sessionId,
              message: `启动指定程序失败：${err.message}`,
            });
          }
        }
      },
    });

    const customIniPath = path.join(dataDir, 'COLOR.INI');
    if (fs.existsSync(customIniPath)) {
      customThemes = parseColorIni(fs.readFileSync(customIniPath, 'utf8'));
    }

    buildChineseMenu();
    registerIpcHandlers();
    createWindow();

    app.on('activate', () => {
      if (windows.size === 0) {
        createWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (terminalManager) {
      terminalManager.disconnectAll();
    }
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
