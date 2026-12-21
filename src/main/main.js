'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { app, BrowserWindow, Menu, ipcMain, dialog, screen, shell } = require('electron');
const { VaultManager } = require('./vault');
const { TerminalManager, expandMacroCommand } = require('./terminalManager');
const { DEFAULT_SCHEMES, parseColorIni } = require('./colorParser');

let mainWindow = null;
let vault = null;
let terminalManager = null;
let customThemes = {};

function getUserDataDir() {
  return path.join(app.getPath('userData'), 'starterm-data');
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function buildChineseMenu() {
  const sendAction = (action) => sendToRenderer('menu:action', action);

  const template = [
    {
      label: '文件(&F)',
      submenu: [
        { label: '快速连接...', accelerator: 'CmdOrCtrl+N', click: () => sendAction('quick-connect') },
        { label: '打开电话簿...', accelerator: 'CmdOrCtrl+D', click: () => sendAction('open-directory') },
        { type: 'separator' },
        { label: '开启/停止会话日志', accelerator: 'CmdOrCtrl+L', click: () => sendAction('toggle-log') },
        { label: '打印到文件设置...', click: () => sendAction('open-print-settings') },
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
        { label: '快捷键与宏语法说明', click: () => sendAction('open-help') },
        {
          label: '关于 StarTerm',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '关于 StarTerm',
              message: 'StarTerm v1.0.0',
              detail:
                '致敬经典终端工具 NetTerm 5.4.0.2。\n支持 SSH2 / Telnet 多标签终端、电话簿加密存储、COLOR.INI 配色方案与 F1-F12 快捷功能键。',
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
    return { ok, isLocked: vault.isLocked() };
  });

  ipcMain.handle('vault:lock', () => {
    vault.lock();
    return { isLocked: vault.isLocked() };
  });

  ipcMain.handle('vault:set-master-password', (_, { newPassword, currentPassword }) => {
    vault.setMasterPassword(newPassword, currentPassword);
    return { ok: true, hasMasterPassword: true };
  });

  ipcMain.handle('sites:list', () => vault.listSites(false));
  ipcMain.handle('sites:save', (_, site) => vault.saveSite(site));
  ipcMain.handle('sites:delete', (_, siteId) => vault.deleteSite(siteId));

  ipcMain.handle('macros:get', () => vault.getMacros());
  ipcMain.handle('macros:save', (_, macros) => vault.saveMacros(macros));

  ipcMain.handle('settings:get', () => vault.getSettings());
  ipcMain.handle('settings:save', (_, partial) => vault.saveSettings(partial));

  ipcMain.handle('dialog:browse-print-file', async (_, defaultPath) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '选择打印输出档案路径',
      defaultPath: defaultPath || 'ERP.xls',
      filters: [
        { name: 'Excel / 表格文件', extensions: ['xls', 'csv', 'txt'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    return res.canceled ? null : res.filePath;
  });

  ipcMain.handle('dialog:browse-program', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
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

  ipcMain.handle('themes:list', () => ({
    ...DEFAULT_SCHEMES,
    ...customThemes,
  }));

  ipcMain.handle('themes:import-ini', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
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

  ipcMain.handle('terminal:connect', (_, payload) => {
    if (vault.isLocked()) {
      throw new Error('客户端处于锁定状态，请先解锁主密码');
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
        autoLoginScript: site.autoLoginScript,
      };
    }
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
    return { ok: true };
  });

  ipcMain.handle('terminal:set-encoding', (_, { sessionId, encoding }) => {
    const res = terminalManager.setEncoding(sessionId, encoding);
    if (!res) return { ok: false };
    return { ok: true, encoding: res.encoding, replayedText: res.replayedText };
  });

  ipcMain.handle('terminal:toggle-log', (_, { sessionId, enable }) => {
    return terminalManager.toggleLogging(sessionId, enable);
  });

  ipcMain.handle('terminal:expand-macro', (_, command) => expandMacroCommand(command));
}

function createWindow() {
  const iconPath = path.join(__dirname, '../../assets/icon.png');
  const { workArea } = screen.getPrimaryDisplay();
  const winWidth = Math.min(1180, Math.max(760, Math.floor(workArea.width * 0.92)));
  const winHeight = Math.min(780, Math.max(540, Math.floor(workArea.height * 0.92)));

  mainWindow = new BrowserWindow({
    width: winWidth,
    height: winHeight,
    minWidth: 720,
    minHeight: 500,
    center: true,
    title: 'StarTerm',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: '#d4d0c8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  const dataDir = getUserDataDir();
  vault = new VaultManager(dataDir);
  terminalManager = new TerminalManager({
    logDir: path.join(dataDir, 'logs'),
    getPrintSettings: () => vault.getSettings().printToFile,
    onData: (sessionId, data) => sendToRenderer('terminal:data', { sessionId, data }),
    onStatus: (sessionId, status, message) =>
      sendToRenderer('terminal:status', { sessionId, status, message }),
    onError: (sessionId, message) =>
      sendToRenderer('terminal:error', { sessionId, message }),
    onPrintSaved: (sessionId, result) => {
      sendToRenderer('terminal:print-saved', { sessionId, ...result });
      if (result.afterSave === 'launch' && result.launchProgram) {
        try {
          execFile(result.launchProgram, [result.filePath], { shell: false }, (err) => {
            if (err) {
              sendToRenderer('terminal:error', {
                sessionId,
                message: `启动指定程序失败：${err.message}`,
              });
            }
          });
        } catch (err) {
          sendToRenderer('terminal:error', {
            sessionId,
            message: `启动指定程序失败：${err.message}`,
          });
        }
      }
    },
  });

  // 尝试加载内置参考目录里的 COLOR.INI（如果存在）
  const customIniPath = path.join(dataDir, 'COLOR.INI');
  if (fs.existsSync(customIniPath)) {
    customThemes = parseColorIni(fs.readFileSync(customIniPath, 'utf8'));
  }

  buildChineseMenu();
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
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
