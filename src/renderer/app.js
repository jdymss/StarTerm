'use strict';

(() => {
  const api = window.nettermAPI;

  const VT200_DEFAULT_MACROS = [
    { key: 'F1', label: 'F1', command: '\\e[11~' },
    { key: 'F2', label: 'F2', command: '\\e[12~' },
    { key: 'F3', label: 'F3', command: '\\e[13~' },
    { key: 'F4', label: 'F4', command: '\\e[14~' },
    { key: 'F5', label: 'F5', command: '\\e[15~' },
    { key: 'F6', label: 'F6', command: '\\e[17~' },
    { key: 'F7', label: 'F7', command: '\\e[18~' },
    { key: 'F8', label: 'F8', command: '\\e[19~' },
    { key: 'F9', label: 'F9', command: '\\e[20~' },
    { key: 'F10', label: 'F10', command: '\\e[21~' },
    { key: 'F11', label: 'F11', command: '\\e[23~' },
    { key: 'F12', label: 'F12', command: '\\e[24~' },
    { key: 'F13', label: 'F13', command: '\\e[25~' },
    { key: 'F14', label: 'F14', command: '\\e[26~' },
    { key: 'F15', label: 'F15', command: '\\e[28~' },
    { key: 'F16', label: 'F16', command: '\\e[29~' },
    { key: 'F17', label: 'F17', command: '\\e[31~' },
    { key: 'F18', label: 'F18', command: '\\e[32~' },
    { key: 'F19', label: 'F19', command: '\\e[33~' },
    { key: 'F20', label: 'F20', command: '\\e[34~' },
    { key: 'PF1', label: 'PF1', command: '\\eOP' },
    { key: 'PF2', label: 'PF2', command: '\\eOQ' },
    { key: 'PF3', label: 'PF3', command: '\\eOR' },
    { key: 'PF4', label: 'PF4', command: '\\eOS' },
  ];

  const TIPTOP_ERP_MACROS = VT200_DEFAULT_MACROS.map((m, idx) => {
    if (idx === 0) return { ...m, command: '\\eOP' };
    if (idx === 1) return { ...m, command: '\\eOQ' };
    if (idx === 2) return { ...m, command: '\\eOR' };
    if (idx === 3) return { ...m, command: '\\eOS' };
    return { ...m };
  });

  const windowClientId = Math.random().toString(36).slice(2, 7);

  const state = {
    themes: {},
    settings: {},
    settingsSnapshot: null,
    macros: [],
    sites: [],
    selectedSiteId: null,
    sessions: new Map(),
    activeSessionId: null,
    sessionCounter: 0,
    hasMasterPassword: false,
    lastPrintedFile: '',
    debugEntries: [],
    printers: [],
  };

  const $ = (id) => document.getElementById(id);

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const h = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const s = String(totalSec % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function resolveEffectiveTheme(themeName) {
    const base = { ...(state.themes[themeName] || Object.values(state.themes)[0] || {}) };
    if (state.settings.customFg) {
      base.foreground = state.settings.customFg;
      base.cursor = state.settings.customFg;
    }
    if (state.settings.customBg) {
      base.background = state.settings.customBg;
    }
    return base;
  }

  function updateStatusBar() {
    const session = state.sessions.get(state.activeSessionId);
    if (!session) {
      $('status-message').textContent = '就绪 - 请通过“电话簿”或“快速连接”建立会话';
      $('status-protocol').textContent = '协议: --';
      $('status-encoding').textContent = `编码: ${(state.settings.encoding || 'utf8').toUpperCase()}`;
      $('status-size').textContent = '24×80 · R1 C1';
      $('status-log').textContent = '日志: 关闭';
      $('status-timer').textContent = '00:00:00';
      $('btn-log').classList.remove('active');
      $('encoding-select').value = state.settings.encoding || 'utf8';
      const defaultMode =
        state.settings.resizeMode && state.settings.resizeMode !== 'auto'
          ? state.settings.resizeMode
          : 'fixed80x24';
      $('resize-mode-select').value = defaultMode;
      return;
    }

    $('status-message').textContent = session.statusMessage || session.title;
    $('status-protocol').textContent = `协议: ${session.protocol.toUpperCase()}`;
    $('status-encoding').textContent = `编码: ${(session.encoding || 'utf8').toUpperCase()}`;
    $('encoding-select').value = session.encoding || 'utf8';
    $('resize-mode-select').value = session.resizeMode || 'fit';
    const curRow = (session.term.buffer?.active?.cursorY ?? 0) + 1;
    const curCol = (session.term.buffer?.active?.cursorX ?? 0) + 1;
    $('status-size').textContent = `${session.term.rows}×${session.term.cols} · R${curRow} C${curCol}`;
    $('status-log').textContent = session.logging ? '日志: 录制中' : '日志: 关闭';
    $('btn-log').classList.toggle('active', Boolean(session.logging));

    if (session.connectedAt && session.status === 'connected') {
      $('status-timer').textContent = formatDuration(Date.now() - session.connectedAt);
    } else {
      $('status-timer').textContent = '00:00:00';
    }
  }

  setInterval(updateStatusBar, 1000);

  function showModal(modalId) {
    $('modal-backdrop').classList.remove('hidden');
    document.querySelectorAll('.nt-dialog').forEach((el) => {
      if (el.closest('#lock-overlay')) return;
      el.classList.add('hidden');
    });
    $(modalId).classList.remove('hidden');
  }

  function resetPasswordInputs() {
    document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
      const input = $(btn.dataset.togglePassword);
      if (!input) return;
      input.type = 'password';
      btn.textContent = '👁';
      btn.title = '显示密码';
    });
    const sitePwd = $('site-password');
    if (sitePwd && sitePwd.dataset.revealedSaved === '1') {
      sitePwd.value = '';
      sitePwd.dataset.revealedSaved = '0';
    }
  }

  function closeAllModals() {
    resetPasswordInputs();
    $('modal-backdrop').classList.add('hidden');
    document.querySelectorAll('#modal-backdrop .nt-dialog').forEach((el) => {
      el.classList.add('hidden');
    });
  }

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', closeAllModals);
  });

  function renderThemeSelect() {
    const sel = $('theme-select');
    sel.innerHTML = '';
    for (const name of Object.keys(state.themes)) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      if (name === state.settings.theme) {
        opt.selected = true;
      }
      sel.appendChild(opt);
    }
  }

  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');

  function registerCjkWideUnicode(term) {
    const cjk = window.StarTermCjkWidth;
    if (!cjk || !term.unicode) return;
    const baseProvider = term._core?.unicodeService?._providers?.['6'];
    const fallbackWcwidth = (cp) => {
      if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
      if (cp < 127) return 1;
      if (
        (cp >= 0x1100 && cp <= 0x115f) ||
        (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
        (cp >= 0xac00 && cp <= 0xd7a3) ||
        (cp >= 0xf900 && cp <= 0xfaff) ||
        (cp >= 0xfe10 && cp <= 0xfe19) ||
        (cp >= 0xfe30 && cp <= 0xfe6f) ||
        (cp >= 0xff00 && cp <= 0xff60) ||
        (cp >= 0xffe0 && cp <= 0xffe6) ||
        (cp >= 0x20000 && cp <= 0x3fffd)
      ) {
        return 2;
      }
      return 1;
    };
    const baseWcwidth = (cp) => (baseProvider ? baseProvider.wcwidth(cp) : fallbackWcwidth(cp));
    try {
      term.unicode.register({
        version: 'cjk-wide',
        wcwidth(cp) {
          if (cjk.isEastAsianAmbiguousWide(cp)) return 2;
          return baseWcwidth(cp);
        },
        charProperties(cp, preceding) {
          if (cjk.isEastAsianAmbiguousWide(cp)) {
            return 4;
          }
          if (baseProvider) {
            return baseProvider.charProperties(cp, preceding);
          }
          return fallbackWcwidth(cp) << 1;
        },
      });
    } catch (err) {
      api.logClientDebug({
        level: 'WARN',
        scope: 'xterm',
        message: `注册 cjk-wide Unicode 提供器失败（已回退默认）：${err.message}`,
      });
    }
  }

  function syncSessionUnicodeMode(session) {
    const cjk = window.StarTermCjkWidth;
    if (!cjk || !session?.term?.unicode) return;
    try {
      const boxMode = state.settings.boxWidthMode || 'double';
      const isWide = boxMode === 'double' && cjk.isCjkDoubleByteEncoding(session.encoding);
      session.term.unicode.activeVersion = isWide ? 'cjk-wide' : '6';
    } catch (err) {
      api.logClientDebug({
        level: 'WARN',
        scope: 'xterm',
        message: `切换 Unicode 宽度模式失败：${err.message}`,
      });
    }
  }

  function fitSessionToWindow(session) {
    if (!session || !session.pane || session.pane.clientWidth < 40) return;

    syncSessionUnicodeMode(session);
    const mode = session.resizeMode || 'fit';
    const baseFont = state.settings.fontFamily || 'Consolas, "NSimSun", monospace';
    const boxMode = state.settings.boxWidthMode || 'double';
    const isWide = boxMode === 'double' && window.StarTermCjkWidth?.isCjkDoubleByteEncoding(session.encoding);
    const fontFamily = isWide ? `"StarTerm-CJK-Box", ${baseFont}` : baseFont;
    session.term.options.fontFamily = fontFamily;

    if (mode === 'fixed80x24' || mode === 'fixed80x25') {
      const targetCols = 80;
      const targetRows = mode === 'fixed80x25' ? 25 : 24;
      session.pane.classList.add('fixed-grid-pane');
      const prevXtermEl = session.pane.querySelector('.xterm');
      if (prevXtermEl) {
        prevXtermEl.style.transform = '';
      }

      const availW = Math.max(240, session.pane.clientWidth - 6);
      const availH = Math.max(180, session.pane.clientHeight - 6);

      let bestSize = 14;
      for (let sz = 52; sz >= 9; sz -= 1) {
        measureCtx.font = `${sz}px ${fontFamily}`;
        const charW = measureCtx.measureText('MMMMMMMMMM').width / 10;
        const estW = charW * targetCols;
        const estH = Math.ceil(sz * 1.15) * targetRows;
        if (estW <= availW && estH <= availH) {
          bestSize = sz;
          break;
        }
      }

      session.term.options.lineHeight = 1.0;
      session.term.options.fontSize = bestSize;
      if (session.term.cols !== targetCols || session.term.rows !== targetRows) {
        session.term.resize(targetCols, targetRows);
      }

      session.fitToken = (session.fitToken || 0) + 1;
      const token = session.fitToken;

      const applyScalePass = (attempt = 0) => {
        if (session.fitToken !== token) return;
        const screenEl = session.pane.querySelector('.xterm-screen');
        const curXtermEl = session.pane.querySelector('.xterm');
        if (!screenEl || !curXtermEl) return;

        // 重置缩放以便读取 xterm 实际渲染像素尺寸
        curXtermEl.style.transform = '';
        const curAvailW = Math.max(240, session.pane.clientWidth - 6);
        const curAvailH = Math.max(180, session.pane.clientHeight - 6);
        const sw = screenEl.offsetWidth || 1;
        const sh = screenEl.offsetHeight || 1;

        if ((sw > curAvailW || sh > curAvailH) && session.term.options.fontSize > 9 && attempt < 8) {
          session.term.options.fontSize = session.term.options.fontSize - 1;
          requestAnimationFrame(() => applyScalePass(attempt + 1));
          return;
        }

        let sx = curAvailW / sw;
        let sy = curAvailH / sh;
        // 放宽拉伸比例上限至 2.2，确保 16:9 / 超宽全屏状态下 80x24 100% 铺满整个窗口不留黑边
        const maxRatio = 2.2;
        if (sx > sy * maxRatio) sx = sy * maxRatio;
        if (sy > sx * maxRatio) sy = sx * maxRatio;

        session.scaleX = sx;
        session.scaleY = sy;
        curXtermEl.style.transformOrigin = 'center center';
        curXtermEl.style.transform = `scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;

        api.resizeSession(session.id, targetCols, targetRows);
        updateStatusBar();
      };

      // 双层 rAF 确保 xterm.js 已经完成 fontSize 变更后的 DOM 宽高重排，避免读取旧尺寸
      requestAnimationFrame(() => {
        requestAnimationFrame(() => applyScalePass(0));
      });
      return;
    }

    session.scaleX = 1;
    session.scaleY = 1;
    session.pane.classList.remove('fixed-grid-pane');
    const xtermEl = session.pane.querySelector('.xterm');
    if (xtermEl) {
      xtermEl.style.transform = '';
      xtermEl.style.transformOrigin = '';
    }
    session.term.options.lineHeight = 1.0;
    session.term.options.fontSize = Number(state.settings.fontSize) || 15;
    session.fitAddon.fit();
    api.resizeSession(session.id, session.term.cols, session.term.rows);
    updateStatusBar();
  }

  function applyThemeToSessions(themeName) {
    const effective = resolveEffectiveTheme(themeName || state.settings.theme);
    for (const session of state.sessions.values()) {
      session.term.options.theme = effective;
      fitSessionToWindow(session);
    }
  }

  function renderFnStrip() {
    const strip = $('fn-strip');
    const show = state.settings.showFunctionBar !== false;
    strip.classList.toggle('hidden', !show);
    strip.innerHTML = '';
    if (!show) return;

    state.macros.forEach((m) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fn-key-btn';
      btn.textContent = m.key;
      btn.title = m.label && m.label !== m.key
        ? `${m.key} (${m.label}) -> ${m.command}`
        : `${m.key} -> ${m.command}`;
      btn.addEventListener('click', () => triggerMacro(m));
      strip.appendChild(btn);
    });
  }

  async function triggerMacro(macro) {
    const session = state.sessions.get(state.activeSessionId);
    if (!session) return;
    const expanded = await api.expandMacro(macro.command);
    api.writeSession(session.id, expanded);
    session.term.focus();
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderTabs() {
    const container = $('tabs-container');
    container.innerHTML = '';

    for (const session of state.sessions.values()) {
      const tab = document.createElement('div');
      tab.className = `tab-item${session.id === state.activeSessionId ? ' active' : ''}`;
      tab.innerHTML = `
        <span class="tab-dot ${session.status}"></span>
        <span>${escapeHtml(session.title)}</span>
        <button class="tab-close" title="关闭会话">✕</button>
      `;
      tab.addEventListener('click', (e) => {
        if (e.target.classList.contains('tab-close')) {
          closeSession(session.id);
          return;
        }
        activateSession(session.id);
      });
      container.appendChild(tab);
    }

    $('empty-welcome').classList.toggle('hidden', state.sessions.size > 0);
  }

  function activateSession(sessionId) {
    state.activeSessionId = sessionId;
    document.querySelectorAll('.terminal-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.dataset.sessionId === sessionId);
    });
    const session = state.sessions.get(sessionId);
    if (session) {
      setTimeout(() => {
        fitSessionToWindow(session);
        session.term.focus();
      }, 20);
    }
    renderTabs();
    updateStatusBar();
  }

  async function closeSession(sessionId) {
    const session = state.sessions.get(sessionId);
    if (!session) return;
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
    session.manualDisconnect = true;
    await api.disconnectSession(sessionId);
    session.resizeObserver.disconnect();
    session.term.dispose();
    session.pane.remove();
    state.sessions.delete(sessionId);

    if (state.activeSessionId === sessionId) {
      const next = state.sessions.keys().next().value || null;
      if (next) {
        activateSession(next);
      } else {
        state.activeSessionId = null;
        renderTabs();
        updateStatusBar();
      }
    } else {
      renderTabs();
    }
  }

  async function createAndConnectSession(connectPayload, title) {
    state.sessionCounter += 1;
    const sessionId = `w-${windowClientId}-${Date.now()}-${state.sessionCounter}`;

    const pane = document.createElement('div');
    pane.className = 'terminal-pane';
    pane.dataset.sessionId = sessionId;
    $('terminals-container').appendChild(pane);

    const theme = resolveEffectiveTheme(state.settings.theme);
    const term = new window.Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      fontFamily: state.settings.fontFamily,
      fontSize: Number(state.settings.fontSize) || 15,
      scrollback: Number(state.settings.scrollback) || 5000,
      theme,
    });
    registerCjkWideUnicode(term);
    const fitAddon = new window.FitAddon.FitAddon();
    term.loadAddon(fitAddon);
    term.open(pane);
    fitAddon.fit();

    const encoding = connectPayload.encoding || state.settings.encoding || 'utf8';
    const protocol = connectPayload.protocol || 'ssh';
    const termType = connectPayload.termType || state.settings.termType || (protocol === 'telnet' ? 'vt200' : 'xterm-256color');
    const prefMode = state.settings.resizeMode || 'auto';
    const resizeMode =
      prefMode === 'auto' || prefMode === 'fit'
        ? protocol === 'telnet' || termType === 'vt200' || termType === 'vt100' || termType === 'NetTerm ANSI'
          ? prefMode === 'fit' && protocol === 'ssh'
            ? 'fit'
            : 'fixed80x24'
          : prefMode === 'auto'
            ? 'fit'
            : prefMode
        : prefMode;

    const session = {
      id: sessionId,
      title: title || `${connectPayload.host}:${connectPayload.port}`,
      protocol,
      encoding,
      resizeMode,
      scaleX: 1,
      scaleY: 1,
      connectPayload: { ...connectPayload, encoding, termType },
      term,
      fitAddon,
      pane,
      status: 'connecting',
      statusMessage: '正在发起连接...',
      connectedAt: null,
      logging: false,
      resizeObserver: null,
      autoReconnect: connectPayload.autoReconnect !== false,
      manualDisconnect: false,
      reconnectAttempts: 0,
      reconnectTimer: null,
    };

    // 修正 xterm.js 在 CSS transform: scale(sx, sy) 铺满模式下的鼠标选区坐标偏移
    const mouseService = term._core?._mouseService;
    if (mouseService && typeof mouseService.getCoords === 'function') {
      const origGetCoords = mouseService.getCoords.bind(mouseService);
      mouseService.getCoords = (event, element, colCount, rowCount, isSelection) => {
        const sx = session.scaleX || 1;
        const sy = session.scaleY || 1;
        if ((Math.abs(sx - 1) > 0.001 || Math.abs(sy - 1) > 0.001) && element && event) {
          const rect = element.getBoundingClientRect();
          const scaledEvent = {
            clientX: rect.left + (event.clientX - rect.left) / sx,
            clientY: rect.top + (event.clientY - rect.top) / sy,
          };
          return origGetCoords(scaledEvent, element, colCount, rowCount, isSelection);
        }
        return origGetCoords(event, element, colCount, rowCount, isSelection);
      };
    }

    // 断线回车快速重连 + 有选中文本时 Ctrl+C 自动复制 + BackSpace 模式支持
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type === 'keydown' && session.status === 'disconnected' && ev.key === 'Enter') {
        ev.preventDefault();
        handleAction('reconnect-active');
        return false;
      }
      if (
        ev.type === 'keydown' &&
        (ev.ctrlKey || ev.metaKey) &&
        !ev.altKey &&
        !ev.shiftKey &&
        ev.key.toLowerCase() === 'c'
      ) {
        const sel = term.getSelection();
        if (sel) {
          ev.preventDefault();
          api.writeClipboard(sel);
          session.statusMessage = `已复制 ${sel.length} 个字符到剪贴板`;
          updateStatusBar();
          return false;
        }
      }
      if (ev.type === 'keydown' && ev.key === 'Backspace' && session.status === 'connected') {
        if (state.settings.backspaceMode === 'bs') {
          ev.preventDefault();
          api.writeSession(sessionId, '\x08');
          return false;
        }
      }
      return true;
    });

    // 右键快速复制/粘贴（使用主进程原生剪贴板，100% 稳定兼容 Windows）
    pane.addEventListener('contextmenu', async (ev) => {
      ev.preventDefault();
      const sel = term.getSelection();
      if (sel) {
        await api.writeClipboard(sel);
        session.statusMessage = `已复制 ${sel.length} 个字符到剪贴板`;
        updateStatusBar();
        term.clearSelection();
      } else {
        const text = await api.readClipboard();
        if (text) api.writeSession(sessionId, text);
      }
      term.focus();
    });

    term.onCursorMove(() => {
      if (state.activeSessionId === sessionId) {
        updateStatusBar();
      }
    });

    term.onData((data) => {
      api.writeSession(sessionId, data);
    });

    const ro = new ResizeObserver(() => {
      if (state.activeSessionId === sessionId) {
        fitSessionToWindow(session);
      }
    });
    ro.observe(pane);
    session.resizeObserver = ro;

    state.sessions.set(sessionId, session);
    syncSessionUnicodeMode(session);
    activateSession(sessionId);

    const initCols = resizeMode === 'fit' ? term.cols : 80;
    const initRows = resizeMode === 'fixed80x25' ? 25 : resizeMode === 'fixed80x24' ? 24 : term.rows;
    try {
      await api.connectSession({
        ...connectPayload,
        sessionId,
        cols: initCols,
        rows: initRows,
        encoding,
        termType,
      });
    } catch (err) {
      api.logClientDebug({
        level: 'ERROR',
        scope: 'renderer',
        message: `发起连接异常 [${sessionId}]: ${err.message}`,
      });
      term.writeln(`\r\n\x1b[31m[错误] ${err.message}\x1b[0m`);
      session.status = 'disconnected';
      session.statusMessage = err.message;
      renderTabs();
      updateStatusBar();
    }
  }

  $('resize-mode-select').addEventListener('change', async () => {
    const mode = $('resize-mode-select').value;
    const session = state.sessions.get(state.activeSessionId);
    if (session) {
      session.resizeMode = mode;
      fitSessionToWindow(session);
      session.term.focus();
    } else {
      state.settings = await api.saveSettings({ resizeMode: mode });
      updateStatusBar();
    }
  });

  $('box-width-select').addEventListener('change', async () => {
    const boxWidthMode = $('box-width-select').value;
    state.settings = await api.saveSettings({ boxWidthMode });
    state.sessions.forEach((session) => {
      syncSessionUnicodeMode(session);
      fitSessionToWindow(session);
      if (session.term) {
        session.term.refresh(0, session.term.rows - 1);
      }
    });
    const active = state.sessions.get(state.activeSessionId);
    if (active) active.term.focus();
  });

  $('encoding-select').addEventListener('change', async () => {
    const enc = $('encoding-select').value;
    const session = state.sessions.get(state.activeSessionId);
    if (session) {
      const res = await api.setSessionEncoding(session.id, enc);
      if (res.ok) {
        session.encoding = res.encoding;
        session.connectPayload.encoding = res.encoding;
        syncSessionUnicodeMode(session);
        fitSessionToWindow(session);
        if (res.replayedText) {
          session.term.reset();
          session.term.write(res.replayedText);
        } else {
          session.term.writeln(`\r\n\x1b[36m[StarTerm] 字符编码已切换为：${res.encoding.toUpperCase()}\x1b[0m`);
        }
        session.statusMessage = `已连接 ${session.protocol.toUpperCase()} (${session.connectPayload.host || ''}:${session.connectPayload.port || ''} · ${res.encoding.toUpperCase()})`;
        updateStatusBar();
      }
    } else {
      state.settings = await api.saveSettings({ encoding: enc });
      updateStatusBar();
    }
  });

  // 电话簿逻辑
  async function loadSites() {
    try {
      state.sites = await api.listSites();
      renderSiteList();
    } catch (err) {
      if (String(err.message).includes('VAULT_LOCKED')) {
        showLockOverlay();
      }
    }
  }

  function renderSiteList() {
    const keyword = ($('site-search').value || '').trim().toLowerCase();
    const listEl = $('site-list');
    listEl.innerHTML = '';

    const filtered = state.sites.filter(
      (s) =>
        !keyword ||
        s.name.toLowerCase().includes(keyword) ||
        s.host.toLowerCase().includes(keyword) ||
        s.group.toLowerCase().includes(keyword)
    );

    if (filtered.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'site-item';
      empty.textContent = '暂无站点记录，请点击右上角“＋ 新增”';
      listEl.appendChild(empty);
      return;
    }

    for (const site of filtered) {
      const li = document.createElement('li');
      li.className = `site-item${site.id === state.selectedSiteId ? ' selected' : ''}`;
      li.innerHTML = `
        <div class="site-item-title">[${escapeHtml(site.group)}] ${escapeHtml(site.name)}</div>
        <div class="site-item-sub">${site.protocol.toUpperCase()} · ${(site.encoding || 'utf8').toUpperCase()} · ${escapeHtml(site.host)}:${site.port}</div>
      `;
      li.addEventListener('click', () => fillSiteForm(site));
      li.addEventListener('dblclick', () => {
        closeAllModals();
        createAndConnectSession(
          { siteId: site.id, protocol: site.protocol, encoding: site.encoding || 'utf8' },
          site.name
        );
      });
      listEl.appendChild(li);
    }
  }

  function fillSiteForm(site) {
    state.selectedSiteId = site ? site.id : null;
    $('site-id').value = site ? site.id : '';
    $('site-name').value = site ? site.name : '';
    $('site-group').value = site ? site.group : '默认分组';
    $('site-protocol').value = site ? site.protocol : 'ssh';
    $('site-host').value = site ? site.host : '';
    $('site-port').value = site ? site.port : 22;
    $('site-username').value = site ? site.username : 'root';
    $('site-authtype').value = site ? site.authType : 'password';
    $('site-password').value = '';
    $('site-password').type = 'password';
    $('site-password').dataset.hasSavedPassword = site && site.hasPassword ? '1' : '0';
    $('site-password').dataset.revealedSaved = '0';
    const siteEyeBtn = document.querySelector('[data-toggle-password="site-password"]');
    if (siteEyeBtn) {
      siteEyeBtn.textContent = '👁';
      siteEyeBtn.title = '显示密码';
    }
    $('site-privatekey').value = '';
    $('site-termtype').value = site ? site.termType : 'xterm-256color';
    $('site-encoding').value = site ? (site.encoding || 'utf8') : 'utf8';
    $('site-autologin').value = site ? site.autoLoginScript : '';
    $('site-autologin-enabled').checked = site ? site.autoLogin !== false : true;
    $('site-autoreconnect-enabled').checked = site ? site.autoReconnect !== false : true;
    $('site-save-feedback').classList.add('hidden');
    $('site-password-label').textContent = site && site.hasPassword
      ? '密码（已加密保存，留空则保留原密码）'
      : '密码 / 私钥口令';

    toggleSiteFormFields();
    renderSiteList();
  }

  function showSiteSaveFeedback(msg, isErr = false) {
    const el = $('site-save-feedback');
    el.textContent = msg;
    el.className = isErr ? 'warn-banner' : 'success-banner';
    el.classList.remove('hidden');
  }

  async function saveSiteFromForm() {
    const host = $('site-host').value.trim();
    if (!host) {
      showSiteSaveFeedback('请先填写主机地址 / IP', true);
      return null;
    }
    try {
      const saved = await api.saveSite({
        id: $('site-id').value || undefined,
        name: $('site-name').value.trim() || `${host}:${Number($('site-port').value) || 22}`,
        group: $('site-group').value.trim() || '默认分组',
        protocol: $('site-protocol').value,
        host,
        port: Number($('site-port').value) || ($('site-protocol').value === 'telnet' ? 23 : 22),
        username: $('site-username').value.trim(),
        authType: $('site-authtype').value,
        password: $('site-password').value,
        privateKey: $('site-privatekey').value,
        termType: $('site-termtype').value,
        encoding: $('site-encoding').value,
        autoLogin: $('site-autologin-enabled').checked,
        autoReconnect: $('site-autoreconnect-enabled').checked,
        autoLoginScript: $('site-autologin').value,
      });
      await loadSites();
      fillSiteForm(saved);
      showSiteSaveFeedback(`✅ 站点「${saved.name}」配置已加密保存`);
      return saved;
    } catch (err) {
      showSiteSaveFeedback(`保存失败：${err.message}`, true);
      return null;
    }
  }

  function toggleSiteFormFields() {
    const isTelnet = $('site-protocol').value === 'telnet';
    const isKey = $('site-authtype').value === 'privateKey';
    $('site-telnet-warn').classList.toggle('hidden', !isTelnet);
    $('site-key-row').style.display = isKey && !isTelnet ? 'flex' : 'none';
  }

  $('site-protocol').addEventListener('change', () => {
    const proto = $('site-protocol').value;
    if (!$('site-id').value) {
      $('site-port').value = proto === 'telnet' ? 23 : 22;
      if (proto === 'telnet') {
        $('site-termtype').value = 'vt200';
        if ($('site-encoding').value === 'utf8') {
          $('site-encoding').value = 'big5';
        }
      }
    }
    toggleSiteFormFields();
  });
  $('site-authtype').addEventListener('change', toggleSiteFormFields);
  $('site-search').addEventListener('input', renderSiteList);
  $('btn-add-site').addEventListener('click', () => fillSiteForm(null));

  $('site-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await saveSiteFromForm();
  });

  $('btn-delete-site').addEventListener('click', async () => {
    const id = $('site-id').value;
    if (!id) return;
    await api.deleteSite(id);
    await loadSites();
    fillSiteForm(null);
  });

  $('btn-connect-site').addEventListener('click', async () => {
    const saved = await saveSiteFromForm();
    if (!saved) return;
    closeAllModals();
    createAndConnectSession(
      {
        siteId: saved.id,
        protocol: saved.protocol,
        encoding: saved.encoding || 'utf8',
        autoReconnect: saved.autoReconnect !== false,
      },
      saved.name
    );
  });

  // 快速连接逻辑（记住上次成功连接参数）
  $('quick-protocol').addEventListener('change', () => {
    const isTelnet = $('quick-protocol').value === 'telnet';
    $('quick-port').value = isTelnet ? 23 : 22;
    if (isTelnet) {
      $('quick-termtype').value = 'vt200';
      const last = state.settings.lastQuickConnect;
      if (last && last.protocol === 'telnet' && last.encoding) {
        $('quick-encoding').value = last.encoding;
      } else if ($('quick-encoding').value === 'utf8') {
        $('quick-encoding').value = 'big5';
      }
    }
    $('quick-telnet-warn').classList.toggle('hidden', !isTelnet);
  });

  $('quick-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const host = $('quick-host').value.trim();
    if (!host) return;
    const protocol = $('quick-protocol').value;
    const port = Number($('quick-port').value) || (protocol === 'telnet' ? 23 : 22);
    const username = $('quick-username').value.trim();
    const password = $('quick-password').value;
    const termType = $('quick-termtype').value;
    const encoding = $('quick-encoding').value;
    $('quick-password').value = '';

    state.settings = await api.saveSettings({
      lastQuickConnect: { protocol, host, port, username, termType, encoding },
    });

    closeAllModals();
    createAndConnectSession(
      { protocol, host, port, username, password, termType, encoding },
      `${host}:${port}`
    );
  });

  // 功能键编辑器
  function renderMacroEditorRows(listData) {
    const list = $('macros-editor-list');
    list.innerHTML = '';
    listData.forEach((m, idx) => {
      const row = document.createElement('div');
      row.className = 'macro-edit-row';
      row.innerHTML = `
        <strong>${m.key}</strong>
        <input type="text" class="nt-input macro-edit-label" data-idx="${idx}" value="${escapeHtml(m.label)}" placeholder="备注" />
        <input type="text" class="nt-input macro-edit-cmd" data-idx="${idx}" value="${escapeHtml(m.command)}" placeholder="如 \\eOP 或 ls\\r" />
        <button type="button" class="nt-btn macro-send-btn" data-idx="${idx}" title="立即发送到当前终端">发送</button>
      `;
      row.querySelector('.macro-send-btn').addEventListener('click', () => {
        const cmd = row.querySelector('.macro-edit-cmd').value;
        triggerMacro({ key: m.key, command: cmd });
        closeAllModals();
      });
      list.appendChild(row);
    });
  }

  function openMacrosModal() {
    renderMacroEditorRows(state.macros);
    showModal('modal-macros');
  }

  $('btn-preset-tiptop').addEventListener('click', () => {
    renderMacroEditorRows(TIPTOP_ERP_MACROS);
  });

  $('btn-reset-macros').addEventListener('click', () => {
    renderMacroEditorRows(VT200_DEFAULT_MACROS);
  });

  $('macros-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const labels = document.querySelectorAll('.macro-edit-label');
    const cmds = document.querySelectorAll('.macro-edit-cmd');
    const updated = state.macros.map((m, idx) => ({
      key: m.key,
      label: labels[idx].value.trim() || m.key,
      command: cmds[idx].value,
    }));
    state.macros = await api.saveMacros(updated);
    renderFnStrip();
    closeAllModals();
  });

  // 《字体与颜色设置》逻辑（含实时范例预览、套用、取消回滚）
  function updateFontColorPreview() {
    const preview = $('font-color-preview');
    const baseTheme = state.themes[state.settings.theme] || Object.values(state.themes)[0] || {};
    const fg = $('fg-preset').value || $('set-custom-fg').dataset.active === '1'
      ? ($('fg-preset').value || $('set-custom-fg').value)
      : (baseTheme.foreground || '#c0c0c0');
    const bg = $('bg-preset').value || $('set-custom-bg').dataset.active === '1'
      ? ($('bg-preset').value || $('set-custom-bg').value)
      : (baseTheme.background || '#000000');

    preview.style.fontFamily = $('set-fontfamily').value || 'Consolas, monospace';
    preview.style.fontSize = `${Math.min(24, Math.max(12, Number($('set-fontsize').value) || 16))}px`;
    preview.style.color = fg;
    preview.style.backgroundColor = bg;
  }

  function toggleSizeModeFields() {
    const isAuto = $('size-mode-auto').checked;
    $('set-resize-mode').disabled = !isAuto;
    $('set-fontsize').disabled = isAuto;
  }

  function readSettingsFormValues() {
    const isAuto = $('size-mode-auto').checked;
    const fgVal = $('fg-preset').value || ($('set-custom-fg').dataset.active === '1' ? $('set-custom-fg').value : '');
    const bgVal = $('bg-preset').value || ($('set-custom-bg').dataset.active === '1' ? $('set-custom-bg').value : '');

    return {
      fontFamily: $('set-fontfamily').value,
      fontSize: Number($('set-fontsize').value) || 15,
      scrollback: Number($('set-scrollback').value) || 5000,
      termType: $('set-termtype').value,
      encoding: $('set-encoding').value,
      resizeMode: isAuto ? $('set-resize-mode').value : 'fit',
      customFg: fgVal,
      customBg: bgVal,
      backspaceMode: $('set-backspace').value,
      showFunctionBar: $('set-show-fnbar').checked,
      showLockButton: $('set-show-lockbtn').checked,
    };
  }

  function openSettingsModal() {
    state.settingsSnapshot = JSON.parse(JSON.stringify(state.settings));
    const baseTheme = state.themes[state.settings.theme] || Object.values(state.themes)[0] || {};

    $('set-fontfamily').value = state.settings.fontFamily || '';
    $('font-preset-list').value = state.settings.fontFamily || '';
    $('set-fontsize').value = String(state.settings.fontSize || 15);
    $('set-scrollback').value = state.settings.scrollback || 5000;
    $('set-termtype').value = state.settings.termType || 'vt200';
    $('set-encoding').value = state.settings.encoding || 'utf8';
    $('set-backspace').value = state.settings.backspaceMode || 'del';
    $('set-show-fnbar').checked = state.settings.showFunctionBar !== false;
    $('set-show-lockbtn').checked = state.settings.showLockButton !== false;

    const rMode = state.settings.resizeMode || 'auto';
    if (rMode === 'fit') {
      $('size-mode-fixed').checked = true;
    } else {
      $('size-mode-auto').checked = true;
      $('set-resize-mode').value = rMode;
    }

    const cfgFg = state.settings.customFg || '';
    const cfgBg = state.settings.customBg || '';
    $('fg-preset').value = cfgFg;
    $('bg-preset').value = cfgBg;
    $('set-custom-fg').dataset.active = cfgFg ? '1' : '0';
    $('set-custom-bg').dataset.active = cfgBg ? '1' : '0';
    $('set-custom-fg').value = cfgFg || baseTheme.foreground || '#c0c0c0';
    $('set-custom-bg').value = cfgBg || baseTheme.background || '#000000';

    toggleSizeModeFields();
    updateFontColorPreview();
    showModal('modal-settings');
  }

  $('font-preset-list').addEventListener('change', () => {
    if ($('font-preset-list').value) {
      $('set-fontfamily').value = $('font-preset-list').value;
      updateFontColorPreview();
    }
  });
  $('set-fontfamily').addEventListener('input', updateFontColorPreview);
  $('set-fontsize').addEventListener('change', updateFontColorPreview);
  $('size-mode-auto').addEventListener('change', toggleSizeModeFields);
  $('size-mode-fixed').addEventListener('change', toggleSizeModeFields);

  $('fg-preset').addEventListener('change', () => {
    const val = $('fg-preset').value;
    $('set-custom-fg').dataset.active = val ? '1' : '0';
    if (val) $('set-custom-fg').value = val;
    updateFontColorPreview();
  });
  $('bg-preset').addEventListener('change', () => {
    const val = $('bg-preset').value;
    $('set-custom-bg').dataset.active = val ? '1' : '0';
    if (val) $('set-custom-bg').value = val;
    updateFontColorPreview();
  });
  $('set-custom-fg').addEventListener('input', () => {
    $('fg-preset').value = '';
    $('set-custom-fg').dataset.active = '1';
    updateFontColorPreview();
  });
  $('set-custom-bg').addEventListener('input', () => {
    $('bg-preset').value = '';
    $('set-custom-bg').dataset.active = '1';
    updateFontColorPreview();
  });

  $('btn-reset-custom-colors').addEventListener('click', () => {
    const baseTheme = state.themes[state.settings.theme] || Object.values(state.themes)[0] || {};
    $('fg-preset').value = '';
    $('bg-preset').value = '';
    $('set-custom-fg').dataset.active = '0';
    $('set-custom-bg').dataset.active = '0';
    $('set-custom-fg').value = baseTheme.foreground || '#c0c0c0';
    $('set-custom-bg').value = baseTheme.background || '#000000';
    updateFontColorPreview();
  });

  // 《属性展现方式》弹窗（参考 TCP-Pro）
  const ATTR_COLOR_OPTIONS = [
    { label: '00 黑色', hex: '#000000' },
    { label: '01 暗红', hex: '#800000' },
    { label: '02 绿色', hex: '#008000' },
    { label: '03 暗黄', hex: '#808000' },
    { label: '04 深蓝', hex: '#000080' },
    { label: '05 暗紫', hex: '#800080' },
    { label: '06 青色', hex: '#008080' },
    { label: '07 浅灰', hex: '#c0c0c0' },
    { label: '30 亮黑(灰)', hex: '#808080' },
    { label: '31 亮红', hex: '#ff0000' },
    { label: '32 亮绿', hex: '#00ff00' },
    { label: '33 亮黄', hex: '#ffff00' },
    { label: '34 亮蓝', hex: '#0000ff' },
    { label: '35 亮紫', hex: '#ff00ff' },
    { label: '36 亮青', hex: '#00ffff' },
    { label: '37 纯白', hex: '#ffffff' },
  ];

  const ATTR_COMBO_META = [
    { key: 'normal', label: '无属性', underline: false, bold: false, reverse: false, fixedUseDefault: true },
    { key: 'u', label: 'U', underline: true, bold: false, reverse: false },
    { key: 'r', label: 'R', underline: false, bold: false, reverse: true },
    { key: 'ru', label: 'R+U', underline: true, bold: false, reverse: true },
    { key: 'h', label: 'H', underline: false, bold: true, reverse: false },
    { key: 'hu', label: 'H+U', underline: true, bold: true, reverse: false },
    { key: 'hr', label: 'H+R', underline: false, bold: true, reverse: true },
    { key: 'hru', label: 'H+R+U', underline: true, bold: true, reverse: true },
  ];

  const DEFAULT_ATTR_CONFIG = {
    enabled: false,
    ignoreDim: false,
    resetToDefaults: false,
    ignoreGridColors: false,
    combos: {
      normal: { useDefault: true, fg: '#00ff00', bg: '#008080' },
      u: { useDefault: true, fg: '#00ff00', bg: '#008080' },
      r: { useDefault: false, fg: '#008080', bg: '#00ff00' },
      ru: { useDefault: false, fg: '#008080', bg: '#00ff00' },
      h: { useDefault: false, fg: '#008000', bg: '#008080' },
      hu: { useDefault: false, fg: '#008000', bg: '#008080' },
      hr: { useDefault: false, fg: '#008080', bg: '#008000' },
      hru: { useDefault: false, fg: '#008080', bg: '#008000' },
    },
  };

  function buildAttrColorSelect(cls, key, selectedHex) {
    const sel = document.createElement('select');
    sel.className = `nt-select ${cls}`;
    sel.dataset.attrKey = key;
    ATTR_COLOR_OPTIONS.forEach((opt) => {
      const o = document.createElement('option');
      o.value = opt.hex;
      o.textContent = opt.label;
      sel.appendChild(o);
    });
    const norm = String(selectedHex || '').toLowerCase();
    if (ATTR_COLOR_OPTIONS.some((o) => o.hex === norm)) {
      sel.value = norm;
    }
    return sel;
  }

  function updateAttrRowSample(row, meta) {
    const fg = row.querySelector('.attr-fg-picker').value;
    const bg = row.querySelector('.attr-bg-picker').value;
    const sample = row.querySelector('.attr-sample-box');
    sample.style.color = fg;
    sample.style.backgroundColor = bg;
    sample.style.textDecoration = meta.underline ? 'underline' : 'none';
    sample.style.fontWeight = meta.bold ? 'bold' : 'normal';
  }

  function renderAttrStyleRows(cfg) {
    const container = $('attr-rows-container');
    container.innerHTML = '';
    $('attr-enabled').checked = Boolean(cfg.enabled);
    $('attr-ignore-dim').checked = Boolean(cfg.ignoreDim);
    $('attr-reset-defaults').checked = Boolean(cfg.resetToDefaults);
    $('attr-ignore-grid').checked = Boolean(cfg.ignoreGridColors);

    ATTR_COMBO_META.forEach((meta) => {
      const c = (cfg.combos && cfg.combos[meta.key]) || DEFAULT_ATTR_CONFIG.combos[meta.key];
      const row = document.createElement('div');
      row.className = 'attr-row';
      row.dataset.attrKey = meta.key;

      const labelEl = document.createElement('span');
      labelEl.className = 'attr-row-label';
      labelEl.textContent = meta.label;
      row.appendChild(labelEl);

      const useWrap = document.createElement('label');
      useWrap.className = 'checkbox-label';
      if (meta.fixedUseDefault) {
        useWrap.innerHTML = '<span style="color:#666;">默认</span>';
      } else {
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.className = 'attr-use-default';
        chk.checked = Boolean(c.useDefault);
        useWrap.appendChild(chk);
        const txt = document.createElement('span');
        txt.textContent = '一般用法';
        useWrap.appendChild(txt);
      }
      row.appendChild(useWrap);

      const fgWrap = document.createElement('div');
      fgWrap.className = 'attr-color-select-wrap';
      const fgSel = buildAttrColorSelect('attr-fg-select', meta.key, c.fg);
      const fgPick = document.createElement('input');
      fgPick.type = 'color';
      fgPick.className = 'attr-color-swatch attr-fg-picker';
      fgPick.value = c.fg || '#00ff00';
      fgWrap.appendChild(fgSel);
      fgWrap.appendChild(fgPick);
      row.appendChild(fgWrap);

      const bgWrap = document.createElement('div');
      bgWrap.className = 'attr-color-select-wrap';
      const bgSel = buildAttrColorSelect('attr-bg-select', meta.key, c.bg);
      const bgPick = document.createElement('input');
      bgPick.type = 'color';
      bgPick.className = 'attr-color-swatch attr-bg-picker';
      bgPick.value = c.bg || '#008080';
      bgWrap.appendChild(bgSel);
      bgWrap.appendChild(bgPick);
      row.appendChild(bgWrap);

      const sample = document.createElement('div');
      sample.className = 'attr-sample-box';
      sample.textContent = '范例 Sample';
      row.appendChild(sample);

      fgSel.addEventListener('change', () => {
        fgPick.value = fgSel.value;
        updateAttrRowSample(row, meta);
      });
      fgPick.addEventListener('input', () => {
        updateAttrRowSample(row, meta);
      });
      bgSel.addEventListener('change', () => {
        bgPick.value = bgSel.value;
        updateAttrRowSample(row, meta);
      });
      bgPick.addEventListener('input', () => {
        updateAttrRowSample(row, meta);
      });

      updateAttrRowSample(row, meta);
      container.appendChild(row);
    });
  }

  function collectAttrStylesFromForm() {
    const combos = {};
    document.querySelectorAll('#attr-rows-container .attr-row').forEach((row) => {
      const key = row.dataset.attrKey;
      const chk = row.querySelector('.attr-use-default');
      combos[key] = {
        useDefault: chk ? chk.checked : true,
        fg: row.querySelector('.attr-fg-picker').value,
        bg: row.querySelector('.attr-bg-picker').value,
      };
    });
    return {
      enabled: $('attr-enabled').checked,
      ignoreDim: $('attr-ignore-dim').checked,
      resetToDefaults: $('attr-reset-defaults').checked,
      ignoreGridColors: $('attr-ignore-grid').checked,
      combos,
    };
  }

  $('btn-open-attr-styles').addEventListener('click', () => {
    renderAttrStyleRows(state.settings.attrStyles || DEFAULT_ATTR_CONFIG);
    showModal('modal-attr-styles');
  });

  $('btn-attr-reset-default').addEventListener('click', () => {
    renderAttrStyleRows(DEFAULT_ATTR_CONFIG);
  });

  $('attr-styles-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.settings = await api.saveSettings({
      attrStyles: collectAttrStylesFromForm(),
    });
    // 实时重绘所有当前已连接的会话，无需重连
    for (const session of state.sessions.values()) {
      const res = await api.replaySessionHistory(session.id);
      if (res && res.ok && res.replayedText) {
        session.term.reset();
        session.term.write(res.replayedText);
      }
    }
    closeAllModals();
  });

  async function applySettingsPatch(patch) {
    state.settings = await api.saveSettings(patch);
    renderFnStrip();
    $('btn-lock')?.classList.toggle('hidden', state.settings.showLockButton === false);
    if (patch.resizeMode && patch.resizeMode !== 'auto') {
      for (const s of state.sessions.values()) {
        s.resizeMode = patch.resizeMode;
      }
    }
    applyThemeToSessions(state.settings.theme);
    updateStatusBar();
  }

  $('btn-settings-apply').addEventListener('click', async () => {
    await applySettingsPatch(readSettingsFormValues());
  });

  $('btn-settings-cancel').addEventListener('click', async () => {
    if (state.settingsSnapshot) {
      await applySettingsPatch(state.settingsSnapshot);
    }
    closeAllModals();
  });

  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await applySettingsPatch(readSettingsFormValues());
    closeAllModals();
  });

  $('theme-select').addEventListener('change', async () => {
    const theme = $('theme-select').value;
    state.settings = await api.saveSettings({ theme, customFg: '', customBg: '' });
    applyThemeToSessions(theme);
  });

  $('btn-import-ini').addEventListener('click', async () => {
    const res = await api.importColorIni();
    if (!res.canceled && res.themes) {
      state.themes = res.themes;
      renderThemeSelect();
      alert(`成功从 COLOR.INI 导入 ${res.importedCount} 套配色方案！`);
    }
  });

  // 《打印与打印机设置》逻辑（文件 / 本地打印机 / 网络打印机）
  function syncPrintModeSections() {
    const mode = document.querySelector('input[name="print-mode"]:checked')?.value || 'file';
    $('print-section-file').classList.toggle('hidden', mode !== 'file');
    $('print-section-local').classList.toggle('hidden', mode !== 'local');
    $('print-section-network').classList.toggle('hidden', mode !== 'network');
    const netProto = $('print-net-protocol').value;
    $('print-net-queue-wrap').classList.toggle('hidden', netProto !== 'lpr515');
  }

  function collectPrintFormSettings() {
    return {
      enabled: $('print-enabled').checked,
      mode: document.querySelector('input[name="print-mode"]:checked')?.value || 'file',
      transcode: document.querySelector('input[name="print-transcode"]:checked')?.value || 'raw',
      targetMode: document.querySelector('input[name="print-target"]:checked')?.value || 'temp',
      filePath: $('print-filepath').value.trim(),
      afterSave: document.querySelector('input[name="print-after"]:checked')?.value || 'notify',
      launchProgram: $('print-launch-prog').value.trim(),
      localPrinter: $('print-local-printer').value,
      localMode: $('print-local-mode').value,
      orientation: $('print-local-orientation').value,
      silent: $('print-local-silent').checked,
      networkProtocol: $('print-net-protocol').value,
      networkPort: Number($('print-net-port').value) || ($('print-net-protocol').value === 'lpr515' ? 515 : 9100),
      networkHost: $('print-net-host').value.trim(),
      lprQueue: $('print-net-queue').value.trim() || 'lp',
      appendFormFeed: $('print-append-ff').checked,
    };
  }

  function showPrintFeedback(msg, isErr = false) {
    const el = $('print-test-feedback');
    el.textContent = msg;
    el.className = isErr ? 'warn-banner' : 'success-banner';
    el.classList.remove('hidden');
  }

  async function refreshPrinterDropdown(selectedName = '') {
    const sel = $('print-local-printer');
    sel.innerHTML = '<option value="">正在读取系统打印机...</option>';
    try {
      const list = await api.listPrinters();
      state.printers = list;
      sel.innerHTML = '';
      if (!list.length) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '（未检测到本地打印机，可使用网络直连或导出文件）';
        sel.appendChild(opt);
        return;
      }
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = '（使用系统默认打印机）';
      sel.appendChild(defOpt);
      list.forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p.name;
        opt.textContent = p.isDefault ? `${p.displayName}（默认）` : p.displayName;
        sel.appendChild(opt);
      });
      if (selectedName && list.some((p) => p.name === selectedName)) {
        sel.value = selectedName;
      }
    } catch (err) {
      sel.innerHTML = `<option value="">读取打印机失败：${escapeHtml(err.message)}</option>`;
    }
  }

  async function openPrintModal() {
    const p = state.settings.printToFile || {};
    $('print-enabled').checked = p.enabled !== false;

    const mode = p.mode || 'file';
    const modeEl = document.querySelector(`input[name="print-mode"][value="${mode}"]`);
    if (modeEl) modeEl.checked = true;

    const tr = p.transcode || 'raw';
    const trEl = document.querySelector(`input[name="print-transcode"][value="${tr}"]`);
    if (trEl) trEl.checked = true;

    const tg = p.targetMode || 'temp';
    const tgEl = document.querySelector(`input[name="print-target"][value="${tg}"]`);
    if (tgEl) tgEl.checked = true;
    $('print-filepath').value = p.filePath || 'D:\\ERP.xls';

    const af = p.afterSave || 'notify';
    const afEl = document.querySelector(`input[name="print-after"][value="${af}"]`);
    if (afEl) afEl.checked = true;
    $('print-launch-prog').value = p.launchProgram || '';

    $('print-local-mode').value = p.localMode || 'text';
    $('print-local-orientation').value = p.orientation || 'auto';
    $('print-local-silent').checked = p.silent !== false;

    $('print-net-protocol').value = p.networkProtocol || 'raw9100';
    $('print-net-port').value = p.networkPort || (p.networkProtocol === 'lpr515' ? 515 : 9100);
    $('print-net-host').value = p.networkHost || '';
    $('print-net-queue').value = p.lprQueue || 'lp';
    $('print-append-ff').checked = p.appendFormFeed !== false;

    $('print-test-feedback').classList.add('hidden');
    syncPrintModeSections();
    showModal('modal-print');
    await refreshPrinterDropdown(p.localPrinter || '');
  }

  document.querySelectorAll('input[name="print-mode"]').forEach((el) => {
    el.addEventListener('change', syncPrintModeSections);
  });

  $('print-net-protocol').addEventListener('change', () => {
    const isLpr = $('print-net-protocol').value === 'lpr515';
    $('print-net-port').value = isLpr ? 515 : 9100;
    syncPrintModeSections();
  });

  $('btn-refresh-printers').addEventListener('click', () => {
    refreshPrinterDropdown($('print-local-printer').value);
  });

  $('btn-test-print').addEventListener('click', async () => {
    const cfg = collectPrintFormSettings();
    showPrintFeedback('正在发送测试页，请稍候...');
    try {
      const res = await api.sendTestPrint(cfg);
      showPrintFeedback(`✅ 测试页已发送至：${res.destination || res.filePath}（${res.bytes} 字节）`);
    } catch (err) {
      showPrintFeedback(`❌ 测试打印失败：${err.message}`, true);
    }
  });

  $('btn-browse-print-file').addEventListener('click', async () => {
    const picked = await api.browseSavePrintFile($('print-filepath').value);
    if (picked) {
      $('print-filepath').value = picked;
      document.querySelector('input[name="print-target"][value="file"]').checked = true;
    }
  });

  $('btn-browse-program').addEventListener('click', async () => {
    const picked = await api.browseLaunchProgram();
    if (picked) {
      $('print-launch-prog').value = picked;
      document.querySelector('input[name="print-after"][value="launch"]').checked = true;
    }
  });

  $('print-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.settings = await api.saveSettings({
      printToFile: collectPrintFormSettings(),
    });
    closeAllModals();
  });

  function extractSessionScreenText(session) {
    if (!session || !session.term) return '';
    const sel = session.term.getSelection();
    if (sel && sel.trim()) return sel;
    const buf = session.term.buffer.active;
    const start = buf.viewportY;
    const end = Math.min(buf.length, start + session.term.rows);
    const lines = [];
    for (let i = start; i < end; i++) {
      const line = buf.getLine(i);
      lines.push(line ? line.translateToString(true) : '');
    }
    return lines.join('\r\n');
  }

  async function printActiveScreen() {
    const session = state.sessions.get(state.activeSessionId);
    if (!session) {
      openPrintModal();
      return;
    }
    const text = extractSessionScreenText(session);
    if (!text.trim()) {
      session.term.writeln('\r\n\x1b[33m[StarTerm] 当前屏幕为空，无可打印内容\x1b[0m');
      return;
    }
    try {
      const res = await api.printScreenText({ text, encoding: session.encoding });
      session.statusMessage = `打印完成：${res.destination || res.filePath} (${res.bytes} 字节)`;
      updateStatusBar();
      session.term.writeln(`\r\n\x1b[36m[StarTerm] 已发送打印任务至 ${res.destination || res.filePath}（${res.bytes} 字节）\x1b[0m`);
    } catch (err) {
      session.term.writeln(`\r\n\x1b[31m[打印失败] ${err.message}\x1b[0m`);
    }
  }

  // 密码框明文/密文切换按钮（电话簿已保存密码支持按需向主进程解密查看）
  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetId = btn.dataset.togglePassword;
      const input = $(targetId);
      if (!input) return;
      const showing = input.type === 'text';
      if (showing) {
        input.type = 'password';
        btn.textContent = '👁';
        btn.title = '显示密码';
        input.focus();
        return;
      }

      if (
        targetId === 'site-password' &&
        !input.value &&
        input.dataset.hasSavedPassword === '1' &&
        $('site-id').value
      ) {
        try {
          const res = await api.revealSitePassword($('site-id').value);
          input.value = res.password || '';
          input.dataset.revealedSaved = '1';
        } catch (err) {
          showSiteSaveFeedback(`读取已保存密码失败：${err.message}`, true);
          return;
        }
      }

      input.type = 'text';
      btn.textContent = '🙈';
      btn.title = '隐藏密码';
      input.focus();
    });
  });

  // 实时 Debug 调试面板
  function appendDebugEntry(entry) {
    if (!entry) return;
    state.debugEntries.push(entry);
    if (state.debugEntries.length > 500) {
      state.debugEntries.shift();
    }
    $('debug-count').textContent = `${state.debugEntries.length} 条`;
    const list = $('debug-log-list');
    const div = document.createElement('div');
    div.className = `debug-entry level-${entry.level || 'INFO'}`;
    const timeStr = (entry.ts || '').slice(11, 23);
    const metaStr = entry.meta ? ` | ${JSON.stringify(entry.meta)}` : '';
    div.textContent = `[${timeStr}] [${entry.level}] [${entry.scope}] ${entry.message}${metaStr}`;
    list.appendChild(div);
    while (list.childElementCount > 500) {
      list.removeChild(list.firstChild);
    }
    list.scrollTop = list.scrollHeight;
  }

  function toggleDebugPanel(forceState = null) {
    const panel = $('debug-panel');
    const willShow = forceState === null ? panel.classList.contains('hidden') : Boolean(forceState);
    panel.classList.toggle('hidden', !willShow);
    $('btn-debug').classList.toggle('active', willShow);
    const active = state.sessions.get(state.activeSessionId);
    if (active) {
      setTimeout(() => fitSessionToWindow(active), 20);
    }
  }

  $('btn-debug-devtools').addEventListener('click', () => api.toggleDevTools());
  $('btn-debug-clear').addEventListener('click', async () => {
    await api.clearDebugLogs();
    state.debugEntries = [];
    $('debug-log-list').innerHTML = '';
    $('debug-count').textContent = '0 条';
  });
  $('btn-debug-open-dir').addEventListener('click', () => api.openDebugLogDir());
  $('btn-debug-close').addEventListener('click', () => toggleDebugPanel(false));
  $('btn-debug-copy').addEventListener('click', async () => {
    const text = state.debugEntries
      .map((e) => `[${e.ts}] [${e.level}] [${e.scope}] ${e.message}${e.meta ? ` | ${JSON.stringify(e.meta)}` : ''}`)
      .join('\n');
    await navigator.clipboard.writeText(text || '（暂无调试日志）');
    $('btn-debug-copy').textContent = '已复制';
    setTimeout(() => { $('btn-debug-copy').textContent = '复制全部'; }, 1200);
  });

  window.addEventListener('error', (ev) => {
    api.logClientDebug({
      level: 'ERROR',
      scope: 'renderer-error',
      message: `${ev.message || '未知脚本错误'} (${ev.filename || ''}:${ev.lineno || 0})`,
    });
  });

  window.addEventListener('unhandledrejection', (ev) => {
    api.logClientDebug({
      level: 'ERROR',
      scope: 'renderer-promise',
      message: String(ev.reason?.message || ev.reason || '未处理的 Promise 拒绝'),
    });
  });

  $('btn-print-open-file').addEventListener('click', async () => {
    if (state.lastPrintedFile) {
      await api.openPathExternal(state.lastPrintedFile);
    }
  });

  $('btn-print-open-dir').addEventListener('click', async () => {
    if (state.lastPrintedFile) {
      await api.showItemInFolder(state.lastPrintedFile);
    }
  });

  // 主密码与锁屏
  function showLockOverlay() {
    $('unlock-error').classList.add('hidden');
    $('unlock-password').value = '';
    $('lock-overlay').classList.remove('hidden');
    setTimeout(() => $('unlock-password').focus(), 30);
  }

  $('unlock-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await api.unlockVault($('unlock-password').value);
    if (res.ok) {
      $('lock-overlay').classList.add('hidden');
      await loadSites();
    } else {
      $('unlock-error').textContent = '主密码错误，请重试';
      $('unlock-error').classList.remove('hidden');
    }
  });

  function openMasterPasswordModal() {
    $('old-pw-row').style.display = state.hasMasterPassword ? 'flex' : 'none';
    $('btn-disable-master-pw').style.display = state.hasMasterPassword ? 'inline-flex' : 'none';
    $('mp-old').value = '';
    $('mp-new').value = '';
    $('mp-confirm').value = '';
    showModal('modal-master-password');
  }

  $('btn-disable-master-pw').addEventListener('click', async () => {
    const oldPw = $('mp-old').value;
    if (!oldPw) {
      alert('请先在“当前主密码”输入框中填写当前主密码，验证通过后才能关闭安全锁！');
      $('mp-old').focus();
      return;
    }
    try {
      await api.disableMasterPassword(oldPw);
      state.hasMasterPassword = false;
      closeAllModals();
      alert('已关闭主密码安全锁（站点凭据仍使用本机加密密钥保护，不会明文落盘）。');
    } catch (err) {
      alert(err.message);
    }
  });

  $('master-pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const np = $('mp-new').value;
    const cp = $('mp-confirm').value;
    if (np !== cp) {
      alert('两次输入的新主密码不一致！');
      return;
    }
    try {
      await api.setMasterPassword({
        newPassword: np,
        currentPassword: $('mp-old').value,
      });
      state.hasMasterPassword = true;
      closeAllModals();
      alert('主密码设置成功！站点凭据已重新加密保护。');
    } catch (err) {
      alert(err.message);
    }
  });

  // 工具栏与菜单动作分发
  async function handleAction(action) {
    const active = state.sessions.get(state.activeSessionId);
    switch (action) {
      case 'open-directory':
        await loadSites();
        showModal('modal-directory');
        break;
      case 'quick-connect': {
        const last = state.settings.lastQuickConnect || {};
        if (last.protocol) $('quick-protocol').value = last.protocol;
        if (last.host) $('quick-host').value = last.host;
        if (last.port) $('quick-port').value = last.port;
        if (last.username) $('quick-username').value = last.username;
        if (last.termType) $('quick-termtype').value = last.termType;
        $('quick-encoding').value = last.encoding || state.settings.encoding || 'utf8';
        $('quick-telnet-warn').classList.toggle('hidden', $('quick-protocol').value !== 'telnet');
        showModal('modal-quick');
        setTimeout(() => $('quick-host').focus(), 30);
        break;
      }
      case 'reconnect-active':
        if (active) {
          if (active.reconnectTimer) {
            clearTimeout(active.reconnectTimer);
            active.reconnectTimer = null;
          }
          const payload = { ...active.connectPayload };
          const title = active.title;
          await closeSession(active.id);
          await createAndConnectSession(payload, title);
        }
        break;
      case 'disconnect-active':
        if (active) {
          if (active.reconnectTimer) {
            clearTimeout(active.reconnectTimer);
            active.reconnectTimer = null;
          }
          active.manualDisconnect = true;
          await api.disconnectSession(active.id);
        }
        break;
      case 'copy':
        if (active) {
          const sel = active.term.getSelection();
          if (sel) {
            await api.writeClipboard(sel);
            active.statusMessage = `已复制 ${sel.length} 个字符到剪贴板`;
            updateStatusBar();
          }
        }
        break;
      case 'paste':
        if (active) {
          const text = await api.readClipboard();
          if (text) api.writeSession(active.id, text);
        }
        break;
      case 'clear-screen':
        if (active) active.term.clear();
        break;
      case 'toggle-log':
        if (active) {
          const res = await api.toggleLogging(active.id, !active.logging);
          active.logging = res.logging;
          if (res.logging && res.filePath) {
            active.term.writeln(`\r\n\x1b[36m[StarTerm] 已开启会话日志：${res.filePath}\x1b[0m`);
          } else {
            active.term.writeln('\r\n\x1b[36m[StarTerm] 已停止会话日志录制\x1b[0m');
          }
          updateStatusBar();
        }
        break;
      case 'print-screen':
        await printActiveScreen();
        break;
      case 'open-print-settings':
        openPrintModal();
        break;
      case 'toggle-debug':
        toggleDebugPanel();
        break;
      case 'import-color-ini':
        $('btn-import-ini').click();
        break;
      case 'open-macros':
        openMacrosModal();
        break;
      case 'toggle-function-bar':
        state.settings = await api.saveSettings({
          showFunctionBar: !(state.settings.showFunctionBar !== false),
        });
        renderFnStrip();
        if (active) {
          setTimeout(() => fitSessionToWindow(active), 20);
        }
        break;
      case 'toggle-toolbar': {
        const showTb = !(state.settings.showToolbar !== false);
        state.settings = await api.saveSettings({ showToolbar: showTb });
        document.querySelector('.toolbar')?.classList.toggle('hidden', !showTb);
        if (active) {
          setTimeout(() => fitSessionToWindow(active), 20);
        }
        break;
      }
      case 'toggle-resize-mode':
        if (active) {
          active.resizeMode = active.resizeMode === 'fit' ? 'fixed80x24' : 'fit';
          fitSessionToWindow(active);
          active.term.focus();
        }
        break;
      case 'open-settings':
        openSettingsModal();
        break;
      case 'open-master-password':
        openMasterPasswordModal();
        break;
      case 'lock-vault':
        if (!state.hasMasterPassword) {
          openMasterPasswordModal();
        } else {
          await api.lockVault();
          showLockOverlay();
        }
        break;
      case 'open-help':
        showModal('modal-help');
        break;
      default:
        break;
    }
  }

  $('btn-directory').addEventListener('click', () => handleAction('open-directory'));
  $('welcome-btn-dir').addEventListener('click', () => handleAction('open-directory'));
  $('btn-quick-connect').addEventListener('click', () => handleAction('quick-connect'));
  $('welcome-btn-quick').addEventListener('click', () => handleAction('quick-connect'));
  $('btn-new-tab').addEventListener('click', () => handleAction('quick-connect'));
  $('btn-reconnect').addEventListener('click', () => handleAction('reconnect-active'));
  $('btn-disconnect').addEventListener('click', () => handleAction('disconnect-active'));
  $('btn-copy').addEventListener('click', () => handleAction('copy'));
  $('btn-paste').addEventListener('click', () => handleAction('paste'));
  $('btn-clear').addEventListener('click', () => handleAction('clear-screen'));
  $('btn-log').addEventListener('click', () => handleAction('toggle-log'));
  $('btn-print-screen').addEventListener('click', () => handleAction('print-screen'));
  $('btn-print-settings').addEventListener('click', () => handleAction('open-print-settings'));
  $('btn-macros').addEventListener('click', () => handleAction('open-macros'));
  $('btn-settings').addEventListener('click', () => handleAction('open-settings'));
  $('btn-debug').addEventListener('click', () => handleAction('toggle-debug'));
  $('btn-lock').addEventListener('click', () => handleAction('lock-vault'));

  window.addEventListener('resize', () => {
    const active = state.sessions.get(state.activeSessionId);
    if (active) {
      fitSessionToWindow(active);
    }
  });

  window.addEventListener('keydown', (e) => {
    if (!$('lock-overlay').classList.contains('hidden')) return;
    // Alt+X 复制 / Alt+V 粘贴（兼容 PN300 习惯）
    if (e.altKey && !e.ctrlKey && !e.shiftKey) {
      const k = e.key.toLowerCase();
      if (k === 'x') {
        e.preventDefault();
        handleAction('copy');
        return;
      }
      if (k === 'v') {
        e.preventDefault();
        handleAction('paste');
        return;
      }
    }
    if (e.key.startsWith('F') && /^F([1-9]|1[0-9]|20)$/.test(e.key)) {
      const idx = Number(e.key.slice(1)) - 1;
      if (state.macros[idx] && state.activeSessionId && $('modal-backdrop').classList.contains('hidden')) {
        e.preventDefault();
        triggerMacro(state.macros[idx]);
      }
    }
  });

  api.onTerminalData(({ sessionId, data }) => {
    const session = state.sessions.get(sessionId);
    if (session) session.term.write(data);
  });

  api.onTerminalStatus(({ sessionId, status, message }) => {
    const session = state.sessions.get(sessionId);
    if (!session) return;
    session.status = status;
    session.statusMessage = message;
    if (status === 'connected' && !session.connectedAt) {
      session.connectedAt = Date.now();
    }
    if (status === 'connected') {
      session.reconnectAttempts = 0;
      session.manualDisconnect = false;
      if (session.reconnectTimer) {
        clearTimeout(session.reconnectTimer);
        session.reconnectTimer = null;
      }
    }
    if (status === 'disconnected') {
      const canAutoReconnect =
        session.autoReconnect &&
        !session.manualDisconnect &&
        session.reconnectAttempts < 5;
      if (canAutoReconnect) {
        session.reconnectAttempts += 1;
        const attempt = session.reconnectAttempts;
        const delayMs = 2000 * attempt;
        session.statusMessage = `${message}，${Math.round(delayMs / 1000)} 秒后自动重连（第 ${attempt}/5 次）`;
        session.term.writeln(`\r\n\x1b[33m[StarTerm] ${session.statusMessage}...\x1b[0m`);
        if (session.reconnectTimer) clearTimeout(session.reconnectTimer);
        session.reconnectTimer = setTimeout(async () => {
          session.reconnectTimer = null;
          if (!state.sessions.has(sessionId) || session.manualDisconnect) return;
          session.status = 'connecting';
          session.statusMessage = `正在自动重连（第 ${attempt}/5 次）...`;
          renderTabs();
          updateStatusBar();
          try {
            await api.connectSession({
              ...session.connectPayload,
              sessionId: session.id,
              cols: session.resizeMode === 'fit' ? session.term.cols : 80,
              rows: session.resizeMode === 'fixed80x25' ? 25 : session.resizeMode === 'fixed80x24' ? 24 : session.term.rows,
            });
          } catch (err) {
            session.term.writeln(`\r\n\x1b[31m[自动重连失败] ${err.message}\x1b[0m`);
          }
        }, delayMs);
      } else {
        session.term.writeln(`\r\n\x1b[33m[StarTerm] ${message}（按 Enter 可快速重新连接）\x1b[0m`);
      }
    }
    renderTabs();
    updateStatusBar();
  });

  api.onTerminalError(({ sessionId, message }) => {
    const session = state.sessions.get(sessionId);
    if (session) {
      session.term.writeln(`\r\n\x1b[31m[错误] ${message}\x1b[0m`);
    }
  });

  api.onPrintSaved(({ sessionId, target, destination, filePath, bytes, afterSave }) => {
    const dest = destination || filePath || '';
    if (target === 'file' || !target) {
      state.lastPrintedFile = filePath || dest;
    }
    const session = state.sessions.get(sessionId);
    if (session) {
      session.statusMessage = target === 'file' || !target
        ? `打印报表已保存：${dest} (${bytes} 字节)`
        : `透传打印已发送至：${dest} (${bytes} 字节)`;
      updateStatusBar();
    }
    if ((target === 'file' || !target) && afterSave === 'notify') {
      $('print-done-info').innerHTML = `报表数据已成功写入以下文件：<br/><strong>${escapeHtml(dest)}</strong><br/>文件大小：${bytes} 字节`;
      showModal('modal-print-done');
    }
  });

  api.onDebugLog((entry) => appendDebugEntry(entry));
  api.onVaultUpdated(() => {
    if ($('lock-overlay').classList.contains('hidden')) {
      loadSites();
    }
  });

  api.onMenuAction((action) => handleAction(action));

  async function init() {
    const vaultStatus = await api.getVaultStatus();
    state.hasMasterPassword = vaultStatus.hasMasterPassword;
    state.themes = await api.getThemes();
    state.settings = await api.getSettings();
    state.macros = await api.getMacros();

    const logs = await api.getDebugLogs();
    logs.forEach((e) => appendDebugEntry(e));

    renderThemeSelect();
    $('box-width-select').value = state.settings.boxWidthMode || 'double';
    renderFnStrip();
    document.querySelector('.toolbar')?.classList.toggle('hidden', state.settings.showToolbar === false);
    $('btn-lock')?.classList.toggle('hidden', state.settings.showLockButton === false);
    updateStatusBar();

    if (vaultStatus.isLocked) {
      showLockOverlay();
    } else {
      await loadSites();
    }
  }

  init();
})();
