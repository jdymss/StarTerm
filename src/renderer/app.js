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

  const state = {
    themes: {},
    settings: {},
    macros: [],
    sites: [],
    selectedSiteId: null,
    sessions: new Map(),
    activeSessionId: null,
    sessionCounter: 0,
    hasMasterPassword: false,
  };

  const $ = (id) => document.getElementById(id);

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const h = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const s = String(totalSec % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function updateStatusBar() {
    const session = state.sessions.get(state.activeSessionId);
    if (!session) {
      $('status-message').textContent = '就绪 - 请通过“电话簿”或“快速连接”建立会话';
      $('status-protocol').textContent = '协议: --';
      $('status-encoding').textContent = `编码: ${(state.settings.encoding || 'utf8').toUpperCase()}`;
      $('status-size').textContent = '80 × 24';
      $('status-log').textContent = '日志: 关闭';
      $('status-timer').textContent = '00:00:00';
      $('btn-log').classList.remove('active');
      $('encoding-select').value = state.settings.encoding || 'utf8';
      const defaultMode = state.settings.resizeMode && state.settings.resizeMode !== 'auto'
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
    $('status-size').textContent = `${session.term.cols} × ${session.term.rows}`;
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

  function closeAllModals() {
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

  /**
   * 终端画面自适应引擎：
   * - fixed80x24 / fixed80x25：固定逻辑行列（80x24 / 80x25），根据桌面窗口实时尺寸动态缩放字体大小与行高铺满工作区
   * - fit：自由行列模式，随窗口宽高动态增减终端行列数
   */
  function fitSessionToWindow(session) {
    if (!session || !session.pane || session.pane.clientWidth < 40) return;

    const mode = session.resizeMode || 'fit';
    const fontFamily = state.settings.fontFamily || 'Consolas, monospace';
    session.term.options.fontFamily = fontFamily;

    if (mode === 'fixed80x24' || mode === 'fixed80x25') {
      const targetCols = 80;
      const targetRows = mode === 'fixed80x25' ? 25 : 24;
      session.pane.classList.add('fixed-grid-pane');

      const availW = Math.max(240, session.pane.clientWidth - 10);
      const availH = Math.max(180, session.pane.clientHeight - 10);

      // 寻找能使 80 列不溢出宽度的最大整数字号
      let bestSize = 14;
      for (let sz = 36; sz >= 9; sz -= 1) {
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

      // 测量真实 DOM .xterm-screen 宽高，确保绝不超出且垂直方向舒适铺满
      requestAnimationFrame(() => {
        const screenEl = session.pane.querySelector('.xterm-screen');
        if (!screenEl) return;
        let currentSize = bestSize;
        while (
          currentSize > 9 &&
          (screenEl.offsetWidth > availW || screenEl.offsetHeight > availH)
        ) {
          currentSize -= 1;
          session.term.options.fontSize = currentSize;
        }
        const curH = screenEl.offsetHeight || currentSize * 1.15 * targetRows;
        if (curH > 0 && curH < availH) {
          const idealLineHeight = Math.min(1.55, Math.max(1.0, (availH / curH) * 1.0));
          session.term.options.lineHeight = Number(idealLineHeight.toFixed(2));
        }
        api.resizeSession(session.id, targetCols, targetRows);
        updateStatusBar();
      });
      return;
    }

    // 自由行列模式
    session.pane.classList.remove('fixed-grid-pane');
    session.term.options.lineHeight = 1.0;
    session.term.options.fontSize = Number(state.settings.fontSize) || 15;
    session.fitAddon.fit();
    api.resizeSession(session.id, session.term.cols, session.term.rows);
    updateStatusBar();
  }

  function applyThemeToSessions(themeName) {
    const theme = state.themes[themeName];
    if (!theme) return;
    for (const session of state.sessions.values()) {
      session.term.options.theme = theme;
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
      // 按钮保持简洁键名（如 F1..F20, PF1..PF4），避免中文长文本撑爆窗口宽度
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
    const sessionId = `sess-${Date.now()}-${state.sessionCounter}`;

    const pane = document.createElement('div');
    pane.className = 'terminal-pane';
    pane.dataset.sessionId = sessionId;
    $('terminals-container').appendChild(pane);

    const theme = state.themes[state.settings.theme] || Object.values(state.themes)[0];
    const term = new window.Terminal({
      cursorBlink: true,
      fontFamily: state.settings.fontFamily,
      fontSize: Number(state.settings.fontSize) || 15,
      scrollback: Number(state.settings.scrollback) || 5000,
      theme,
    });
    const fitAddon = new window.FitAddon.FitAddon();
    term.loadAddon(fitAddon);
    term.open(pane);
    fitAddon.fit();

    const encoding = connectPayload.encoding || state.settings.encoding || 'utf8';
    const protocol = connectPayload.protocol || 'ssh';
    const termType = connectPayload.termType || state.settings.termType || (protocol === 'telnet' ? 'vt200' : 'xterm-256color');
    const prefMode = state.settings.resizeMode || 'auto';
    const resizeMode =
      prefMode === 'auto'
        ? protocol === 'telnet' || termType === 'vt200' || termType === 'vt100'
          ? 'fixed80x24'
          : 'fit'
        : prefMode;

    const session = {
      id: sessionId,
      title: title || `${connectPayload.host}:${connectPayload.port}`,
      protocol,
      encoding,
      resizeMode,
      connectPayload: { ...connectPayload, encoding, termType },
      term,
      fitAddon,
      pane,
      status: 'connecting',
      statusMessage: '正在发起连接...',
      connectedAt: null,
      logging: false,
      resizeObserver: null,
    };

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
      term.writeln(`\r\n\x1b[31m[错误] ${err.message}\x1b[0m`);
      session.status = 'disconnected';
      session.statusMessage = err.message;
      renderTabs();
      updateStatusBar();
    }
  }

  // 工具栏画面适配模式切换
  $('resize-mode-select').addEventListener('change', () => {
    const mode = $('resize-mode-select').value;
    const session = state.sessions.get(state.activeSessionId);
    if (session) {
      session.resizeMode = mode;
      fitSessionToWindow(session);
      session.term.focus();
    }
  });

  // 工具栏编码实时切换
  $('encoding-select').addEventListener('change', async () => {
    const enc = $('encoding-select').value;
    const session = state.sessions.get(state.activeSessionId);
    if (session) {
      const res = await api.setSessionEncoding(session.id, enc);
      if (res.ok) {
        session.encoding = res.encoding;
        session.connectPayload.encoding = res.encoding;
        session.term.writeln(`\r\n\x1b[36m[StarTerm] 字符编码已切换为：${res.encoding.toUpperCase()}\x1b[0m`);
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
    $('site-privatekey').value = '';
    $('site-termtype').value = site ? site.termType : 'xterm-256color';
    $('site-encoding').value = site ? (site.encoding || 'utf8') : 'utf8';
    $('site-autologin').value = site ? site.autoLoginScript : '';
    $('site-password-label').textContent = site && site.hasPassword
      ? '密码（已加密保存，留空则保留原密码）'
      : '密码 / 私钥口令';

    toggleSiteFormFields();
    renderSiteList();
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
      }
    }
    toggleSiteFormFields();
  });
  $('site-authtype').addEventListener('change', toggleSiteFormFields);
  $('site-search').addEventListener('input', renderSiteList);
  $('btn-add-site').addEventListener('click', () => fillSiteForm(null));

  $('site-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const saved = await api.saveSite({
      id: $('site-id').value || undefined,
      name: $('site-name').value,
      group: $('site-group').value,
      protocol: $('site-protocol').value,
      host: $('site-host').value,
      port: Number($('site-port').value),
      username: $('site-username').value,
      authType: $('site-authtype').value,
      password: $('site-password').value,
      privateKey: $('site-privatekey').value,
      termType: $('site-termtype').value,
      encoding: $('site-encoding').value,
      autoLoginScript: $('site-autologin').value,
    });
    await loadSites();
    fillSiteForm(saved);
  });

  $('btn-delete-site').addEventListener('click', async () => {
    const id = $('site-id').value;
    if (!id) return;
    await api.deleteSite(id);
    await loadSites();
    fillSiteForm(null);
  });

  $('btn-connect-site').addEventListener('click', async () => {
    const id = $('site-id').value;
    if (id) {
      const site = state.sites.find((s) => s.id === id);
      closeAllModals();
      createAndConnectSession(
        {
          siteId: id,
          protocol: site ? site.protocol : $('site-protocol').value,
          encoding: site ? (site.encoding || 'utf8') : $('site-encoding').value,
        },
        site ? site.name : $('site-host').value
      );
      return;
    }
    const host = $('site-host').value.trim();
    if (!host) return;
    closeAllModals();
    createAndConnectSession(
      {
        protocol: $('site-protocol').value,
        host,
        port: Number($('site-port').value),
        username: $('site-username').value.trim(),
        authType: $('site-authtype').value,
        password: $('site-password').value,
        privateKey: $('site-privatekey').value,
        termType: $('site-termtype').value,
        encoding: $('site-encoding').value,
        autoLoginScript: $('site-autologin').value,
      },
      $('site-name').value.trim() || host
    );
  });

  // 快速连接逻辑
  $('quick-protocol').addEventListener('change', () => {
    const isTelnet = $('quick-protocol').value === 'telnet';
    $('quick-port').value = isTelnet ? 23 : 22;
    if (isTelnet) {
      $('quick-termtype').value = 'vt200';
    }
    $('quick-telnet-warn').classList.toggle('hidden', !isTelnet);
  });

  $('quick-form').addEventListener('submit', (e) => {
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

  // 设置弹窗
  function openSettingsModal() {
    $('set-fontfamily').value = state.settings.fontFamily || '';
    $('set-fontsize').value = state.settings.fontSize || 15;
    $('set-scrollback').value = state.settings.scrollback || 5000;
    $('set-termtype').value = state.settings.termType || 'vt200';
    $('set-encoding').value = state.settings.encoding || 'utf8';
    $('set-resize-mode').value = state.settings.resizeMode || 'auto';
    $('set-show-fnbar').checked = state.settings.showFunctionBar !== false;
    showModal('modal-settings');
  }

  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.settings = await api.saveSettings({
      fontFamily: $('set-fontfamily').value,
      fontSize: Number($('set-fontsize').value) || 15,
      scrollback: Number($('set-scrollback').value) || 5000,
      termType: $('set-termtype').value,
      encoding: $('set-encoding').value,
      resizeMode: $('set-resize-mode').value,
      showFunctionBar: $('set-show-fnbar').checked,
    });
    renderFnStrip();
    applyThemeToSessions(state.settings.theme);
    updateStatusBar();
    closeAllModals();
  });

  $('theme-select').addEventListener('change', async () => {
    const theme = $('theme-select').value;
    state.settings = await api.saveSettings({ theme });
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
    $('mp-old').value = '';
    $('mp-new').value = '';
    $('mp-confirm').value = '';
    showModal('modal-master-password');
  }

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
      case 'quick-connect':
        $('quick-encoding').value = state.settings.encoding || 'utf8';
        showModal('modal-quick');
        setTimeout(() => $('quick-host').focus(), 30);
        break;
      case 'reconnect-active':
        if (active) {
          const payload = { ...active.connectPayload };
          const title = active.title;
          await closeSession(active.id);
          await createAndConnectSession(payload, title);
        }
        break;
      case 'disconnect-active':
        if (active) {
          await api.disconnectSession(active.id);
        }
        break;
      case 'copy':
        if (active) {
          const sel = active.term.getSelection();
          if (sel) await navigator.clipboard.writeText(sel);
        }
        break;
      case 'paste':
        if (active) {
          const text = await navigator.clipboard.readText();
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
  $('btn-macros').addEventListener('click', () => handleAction('open-macros'));
  $('btn-settings').addEventListener('click', () => handleAction('open-settings'));
  $('btn-lock').addEventListener('click', () => handleAction('lock-vault'));

  window.addEventListener('keydown', (e) => {
    if (!$('lock-overlay').classList.contains('hidden')) return;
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
    if (status === 'disconnected') {
      session.term.writeln(`\r\n\x1b[33m[StarTerm] ${message}\x1b[0m`);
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

  api.onMenuAction((action) => handleAction(action));

  async function init() {
    const vaultStatus = await api.getVaultStatus();
    state.hasMasterPassword = vaultStatus.hasMasterPassword;
    state.themes = await api.getThemes();
    state.settings = await api.getSettings();
    state.macros = await api.getMacros();

    renderThemeSelect();
    renderFnStrip();
    updateStatusBar();

    if (vaultStatus.isLocked) {
      showLockOverlay();
    } else {
      await loadSites();
    }
  }

  init();
})();
