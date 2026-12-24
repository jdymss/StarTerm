'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const iconv = require('iconv-lite');

const { parseColorIni, rgbToHex, DEFAULT_SCHEMES } = require('../src/main/colorParser');
const { VaultManager, TIPTOP_MACROS } = require('../src/main/vault');
const {
  TerminalManager,
  parseTelnetStream,
  expandMacroCommand,
  normalizeEncoding,
  TELNET,
} = require('../src/main/terminalManager');
const { PrintCaptureStream, saveCapturedPrintJob } = require('../src/main/printCapture');
const { isEastAsianAmbiguousWide, isCjkDoubleByteEncoding, expandCjkBoxDrawing, repairErpBrokenBoxChars } = require('../src/main/cjkWidth');
const { DebugLogger, redactSensitive } = require('../src/main/debugLogger');
const {
  stripAnsiForPrint,
  formatPrintableHtml,
  validateNetworkPrinterConfig,
  sendRawSocketPrint,
  sendLprPrint,
  dispatchPrintJob,
} = require('../src/main/printerService');
const { AttrStyleTransformer, DEFAULT_ATTR_STYLES, comboKeyFromFlags } = require('../src/main/attrStyle');

test('COLOR.INI 解析器应正确转换 RGB 与 NetTerm 经典配色', () => {
  assert.equal(rgbToHex('0,128,255'), '#0080ff');
  assert.equal(rgbToHex('invalid'), null);
  assert.ok(DEFAULT_SCHEMES['NetTerm Ansi (经典黑底)']);
  assert.ok(DEFAULT_SCHEMES['TCP-Pro 青底绿字 (ERP)']);
  assert.equal(DEFAULT_SCHEMES['TCP-Pro 青底绿字 (ERP)'].background, '#008080');
  assert.equal(DEFAULT_SCHEMES['TCP-Pro 青底绿字 (ERP)'].foreground, '#00ff00');

  const refIni = '/root/Antigravity/Temp/NetTerm5.4.0.2/COLOR.INI';
  if (fs.existsSync(refIni)) {
    const content = fs.readFileSync(refIni, 'utf8');
    const parsed = parseColorIni(content);
    assert.ok(parsed['NetTerm Ansi']);
    assert.equal(parsed['NetTerm Ansi'].background, '#000000');
    assert.equal(parsed['NetTerm Ansi'].foreground, '#c0c0c0');
    assert.ok(parsed['AQUARIUM']);
  }
});

test('VaultManager 应加密存储站点凭据、支持编码字段与主密码锁定/解锁', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'netterm-vault-test-'));
  try {
    const vault = new VaultManager(tmpDir);
    assert.equal(vault.hasMasterPassword(), false);
    assert.equal(vault.isLocked(), false);

    const saved = vault.saveSite({
      name: 'ERP 服务器',
      group: '生产环境',
      protocol: 'telnet',
      host: '192.168.10.20',
      port: 23,
      username: 'ops',
      password: 'SuperSecretPassword!123',
      termType: 'vt200',
      encoding: 'big5',
    });

    assert.equal(saved.encoding, 'big5');
    assert.equal(saved.termType, 'vt200');
    assert.equal(saved.autoLogin, true);
    assert.equal(vault.getMacros().length, 24);

    // 落盘文件不得出现明文密码
    const rawJson = fs.readFileSync(path.join(tmpDir, 'starterm-vault.json'), 'utf8');
    assert.equal(rawJson.includes('SuperSecretPassword!123'), false);

    const sites = vault.listSites(false);
    assert.equal(sites.length, 1);
    assert.equal(sites[0].hasPassword, true);
    assert.equal(sites[0].password, undefined);

    vault.setMasterPassword('MasterPass#2026');
    assert.equal(vault.hasMasterPassword(), true);
    vault.lock();
    assert.equal(vault.isLocked(), true);
    assert.throws(() => vault.listSites(false), /VAULT_LOCKED/);

    assert.equal(vault.unlock('wrong-pass'), false);
    assert.equal(vault.unlock('MasterPass#2026'), true);
    const decrypted = vault.getSiteWithSecrets(saved.id);
    assert.equal(decrypted.password, 'SuperSecretPassword!123');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Telnet IAC 协商应正确响应 OPT_BINARY、NAWS 与 TERMINAL-TYPE 并过滤控制字节', () => {
  const input = Buffer.from([
    TELNET.IAC, TELNET.WILL, TELNET.OPT_BINARY,
    TELNET.IAC, TELNET.DO, TELNET.OPT_BINARY,
    TELNET.IAC, TELNET.DO, TELNET.OPT_NAWS,
    TELNET.IAC, TELNET.SB, TELNET.OPT_TTYPE, 1, TELNET.IAC, TELNET.SE,
    ...Buffer.from('login: ', 'ascii'),
  ]);

  const { output, replies } = parseTelnetStream(input, {
    termType: 'vt200',
    cols: 120,
    rows: 40,
  });

  assert.equal(output.toString('ascii'), 'login: ');
  assert.equal(replies.length, 5);
  assert.deepEqual(replies[0], Buffer.from([TELNET.IAC, TELNET.DO, TELNET.OPT_BINARY]));
  assert.deepEqual(replies[1], Buffer.from([TELNET.IAC, TELNET.WILL, TELNET.OPT_BINARY]));
  assert.deepEqual(replies[2], Buffer.from([TELNET.IAC, TELNET.WILL, TELNET.OPT_NAWS]));
  assert.equal(replies[3].readUInt16BE(3), 120);
  assert.equal(replies[3].readUInt16BE(5), 40);
  assert.ok(replies[4].toString('ascii').includes('VT200'));
});

test('Telnet 端到端连接应正确处理 BIG5 / GBK 跨分片流式解码与双向转码', async () => {
  assert.equal(normalizeEncoding('BIG5-HKSCS'), 'big5');
  assert.equal(normalizeEncoding('CP936'), 'gbk');

  const big5Text = '歡迎登入企業資源系統';
  const big5Bytes = iconv.encode(big5Text, 'big5');
  const receivedFromServer = [];
  let serverReceivedBytes = Buffer.alloc(0);

  const server = net.createServer((socket) => {
    // 模拟老式 ERP 主机发送 IAC WILL BINARY 并把一个汉字劈成两个 TCP 分包发送
    socket.write(Buffer.from([TELNET.IAC, TELNET.WILL, TELNET.OPT_BINARY]));
    const splitAt = 3; // 正好落在第 2 个 BIG5 双字节汉字中间
    socket.write(big5Bytes.subarray(0, splitAt));
    setTimeout(() => {
      socket.write(big5Bytes.subarray(splitAt));
    }, 30);

    socket.on('data', (chunk) => {
      const { output } = parseTelnetStream(chunk);
      if (output.length > 0) {
        serverReceivedBytes = Buffer.concat([serverReceivedBytes, output]);
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    let connectedResolve;
    const connectedPromise = new Promise((r) => {
      connectedResolve = r;
    });

    const mgr = new TerminalManager({
      onData: (_, data) => receivedFromServer.push(data),
      onStatus: (_, status) => {
        if (status === 'connected') connectedResolve();
      },
      onError: (_, msg) => assert.fail(`Unexpected error: ${msg}`),
    });

    mgr.connect('test-big5', {
      protocol: 'telnet',
      host: '127.0.0.1',
      port,
      encoding: 'big5',
      termType: 'vt200',
    });

    await connectedPromise;
    await new Promise((r) => setTimeout(r, 150));

    assert.equal(receivedFromServer.join(''), big5Text);

    // 验证客户端中文输入会被编码为 BIG5 发送给服务端
    mgr.write('test-big5', '查詢\r');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(iconv.decode(serverReceivedBytes, 'big5'), '查詢\r');

    mgr.disconnectAll();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('功能键宏指令展开应正确处理 VT200 转义序列、回车与 ^C 控制符', () => {
  assert.equal(expandMacroCommand('\\e[11~'), '\x1b[11~');
  assert.equal(expandMacroCommand('\\eOP'), '\x1bOP');
  assert.equal(expandMacroCommand('ls -la\\r'), 'ls -la\r');
  assert.equal(expandMacroCommand('^C'), '\x03');
  assert.equal(expandMacroCommand('clear\\n'), 'clear\n');
});

test('VaultManager 应自动将 v1.0.0 旧版默认宏迁移为 VT200 标准键码并保留自定义宏', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'netterm-migrate-test-'));
  try {
    const legacyVault = {
      version: 1,
      hasMasterPassword: false,
      localDeviceSalt: '00112233445566778899aabbccddeeff',
      sites: [],
      macros: [
        { key: 'F1', label: '清屏', command: 'clear\\r' },
        { key: 'F2', label: '目录列表', command: 'ls -la\\r' },
        { key: 'F3', label: '系统负载', command: 'top\\r' },
        { key: 'F4', label: '磁盘空间', command: 'df -h\\r' },
        { key: 'F5', label: '内存状态', command: 'free -h\\r' },
        { key: 'F6', label: '网络端口', command: 'ss -tulnp\\r' },
        { key: 'F7', label: '当前路径', command: 'pwd\\r' },
        { key: 'F8', label: '系统版本', command: 'uname -a\\r' },
        { key: 'F9', label: '中断 ^C', command: '^C' },
        { key: 'F10', label: '退出会话', command: 'exit\\r' },
        { key: 'F11', label: '历史命令', command: 'history\\r' },
        { key: 'F12', label: 'whoami', command: 'whoami\\r' },
      ],
      settings: {},
    };
    fs.writeFileSync(path.join(tmpDir, 'starterm-vault.json'), JSON.stringify(legacyVault), 'utf8');

    const migrated = new VaultManager(tmpDir);
    const macros = migrated.getMacros();
    assert.equal(macros.length, 24);
    assert.equal(macros[0].label, 'F1');
    assert.equal(macros[0].command, '\\e[11~');
    assert.equal(macros[20].key, 'PF1');
    assert.equal(macros[20].command, '\\eOP');
    assert.equal(TIPTOP_MACROS[2].command, '\\eOR');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PrintCaptureStream 应精确拦截 7-bit/8-bit 透传打印序列、支持跨分片且不误伤 BIG5 汉字', () => {
  const displayed = [];
  const printed = [];
  const stream = new PrintCaptureStream({
    encoding: 'big5',
    onDisplayBytes: (b) => displayed.push(b),
    onPrintComplete: (b) => printed.push(b),
  });

  // 正常屏幕文字 + 被跨包截断的 \x1b[5i + BIG5报表 + \x1b[4i + 后续正常文字
  const reportBytes = iconv.encode('料號\t品名\r\nA001\t螺絲\r\n', 'big5');
  stream.push(Buffer.concat([iconv.encode('螢幕提示', 'big5'), Buffer.from('\x1b[5', 'ascii')]));
  stream.push(Buffer.concat([Buffer.from('i', 'ascii'), reportBytes, Buffer.from('\x1b[4', 'ascii')]));
  stream.push(Buffer.concat([Buffer.from('i', 'ascii'), iconv.encode('完成匯出', 'big5')]));

  assert.equal(iconv.decode(Buffer.concat(displayed), 'big5'), '螢幕提示完成匯出');
  assert.equal(printed.length, 1);
  assert.equal(iconv.decode(printed[0], 'big5'), '料號\t品名\r\nA001\t螺絲\r\n');

  // 8-bit \x9b5i ... \x9b4i 拦截测试，以及前面带 BIG5 双字节含 0x9b 时不误触发
  const displayed2 = [];
  const printed2 = [];
  const stream2 = new PrintCaptureStream({
    encoding: 'big5',
    onDisplayBytes: (b) => displayed2.push(b),
    onPrintComplete: (b) => printed2.push(b),
  });
  // 假汉字首字节 0xA4 + 尾字节 0x9B + '5i' 不应被误判为打印指令
  stream2.push(Buffer.from([0xa4, 0x9b, 0x35, 0x69]));
  // 真正的 8-bit \x9b5i ... \x9b4i
  stream2.push(Buffer.from('\x9b5iPRINT_OK\x9b4i', 'latin1'));
  assert.deepEqual(Buffer.concat(displayed2), Buffer.from([0xa4, 0x9b, 0x35, 0x69]));
  assert.equal(printed2.length, 1);
  assert.equal(printed2[0].toString('ascii'), 'PRINT_OK');
});

test('saveCapturedPrintJob 与 Telnet 端到端透传打印应正确导出 UTF-8 BOM / BIG5 报表', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'netterm-print-test-'));
  const targetXls = path.join(tmpDir, 'ERP.xls');
  const rawBig5 = iconv.encode('部門\t金額\r\nTOL007\t1000\r\n', 'big5');

  const savedBom = saveCapturedPrintJob(rawBig5, 'big5', {
    transcode: 'utf8-bom',
    targetMode: 'file',
    filePath: targetXls,
    afterSave: 'notify',
  });
  const fileBytes = fs.readFileSync(savedBom.filePath);
  assert.deepEqual(fileBytes.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
  assert.equal(fileBytes.subarray(3).toString('utf8'), '部門\t金額\r\nTOL007\t1000\r\n');

  // 端到端 Telnet 捕获测试
  const screenText = [];
  let printResult = null;
  const server = net.createServer((socket) => {
    socket.write(Buffer.concat([
      Buffer.from('READY\r\n\x1b[5i', 'ascii'),
      rawBig5,
      Buffer.from('\x1b[4iDONE\r\n', 'ascii'),
    ]));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    let printedResolve;
    const printedPromise = new Promise((r) => {
      printedResolve = r;
    });
    const outPath = path.join(tmpDir, 'auto.xls');
    const mgr = new TerminalManager({
      getPrintSettings: () => ({
        enabled: true,
        transcode: 'raw',
        targetMode: 'file',
        filePath: outPath,
        afterSave: 'silent',
      }),
      onData: (_, d) => screenText.push(d),
      onStatus: () => {},
      onError: (_, msg) => assert.fail(`Unexpected error: ${msg}`),
      onPrintSaved: (_, res) => {
        printResult = res;
        printedResolve();
      },
    });

    mgr.connect('p-test', {
      protocol: 'telnet',
      host: '127.0.0.1',
      port,
      encoding: 'big5',
    });

    await printedPromise;
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(screenText.join(''), 'READY\r\nDONE\r\n');
    assert.equal(printResult.filePath, outPath);
    assert.deepEqual(fs.readFileSync(outPath), rawBig5);

    // 验证当初始编码为 utf8 导致历史显示乱码后，通过 setEncoding('big5') 可无损重解码历史登录页
    const replayRes = mgr.setEncoding('p-test', 'big5');
    assert.equal(replayRes.encoding, 'big5');
    assert.equal(replayRes.replayedText, 'READY\r\nDONE\r\n');

    mgr.disconnectAll();
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TerminalManager setEncoding 应支持从乱码 UTF-8 即时重解码回 BIG5 中文登录页', async () => {
  const loginBanner = '系統公告：請輸入帳號密碼\r\nlogin: ';
  const big5Banner = iconv.encode(loginBanner, 'big5');
  const received = [];

  const server = net.createServer((socket) => {
    socket.write(big5Banner);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    let connectedResolve;
    const connectedPromise = new Promise((r) => {
      connectedResolve = r;
    });
    const mgr = new TerminalManager({
      onData: (_, d) => received.push(d),
      onStatus: (_, s) => {
        if (s === 'connected') connectedResolve();
      },
      onError: (_, msg) => assert.fail(`Unexpected error: ${msg}`),
    });

    // 先故意以错误编码 utf8 连接，模拟登录页初屏乱码
    mgr.connect('replay-test', {
      protocol: 'telnet',
      host: '127.0.0.1',
      port,
      encoding: 'utf8',
    });

    await connectedPromise;
    await new Promise((r) => setTimeout(r, 100));
    assert.notEqual(received.join(''), loginBanner);

    // 运行中切换为 big5，应返回完整无乱码的原始登录页文本
    const replay = mgr.setEncoding('replay-test', 'big5');
    assert.equal(replay.encoding, 'big5');
    assert.equal(replay.replayedText, loginBanner);
    mgr.disconnectAll();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('cjkWidth 应正确区分 BIG5 双字节制表符展开与 VT100 单列制表符', () => {
  assert.equal(isCjkDoubleByteEncoding('big5'), true);
  assert.equal(isCjkDoubleByteEncoding('GBK'), true);
  assert.equal(isCjkDoubleByteEncoding('utf8'), false);
  // U+2500-U+257F 保持单列宽度，避免 VT100 ESC(0 弹出框溢出折行
  assert.equal(isEastAsianAmbiguousWide(0x2500), false);
  assert.equal(isEastAsianAmbiguousWide(0x2502), false);
  assert.equal(isEastAsianAmbiguousWide(0x250c), false);
  // 箭头等其他模糊宽度字符仍为 2 列
  assert.equal(isEastAsianAmbiguousWide(0x2191), true);
  assert.equal(isEastAsianAmbiguousWide(0x0041), false);
  // BIG5/GBK 解码出的双字节制表符展开为 2 个连续单列字符，右角竖线保持首列与右侧 │ 严格对齐
  assert.equal(expandCjkBoxDrawing('┌──┐'), '┌─────┐ ');
  assert.equal(expandCjkBoxDrawing('│'), '│ ');
  assert.equal(expandCjkBoxDrawing('└──┘'), '└─────┘ ');
  // 兼容修复 TipTop ERP 漏发 ESC(0 导致的第 1 列孤立 l/x/m、移除多余内部分隔横线并补绘第 17 行右边框
  const repaired = repairErpBrokenBoxChars(
    '\x1b[2;1H\x1b[m\x1b[33m l\x1b(0qqq\x1b(B\x1b[3;1H\x1b[m\x1b[33m x\x1b[m\x1b[39m' +
      '\x1b[4;1H x\x1b[m\x1b[39m  RN1-QC0004\x1b[16;3H\x1b[m\x1b[33m' +
      '-'.repeat(71) +
      '\x1b[17;42H20.使用者基本信息查詢\x1b[m\x1b[39m\x1b[K\x00' +
      '\x1b[18;1H\x1b[m\x1b[33m│ ' + '─'.repeat(70) + '│ ' +
      '\x1b[20;1H\x1b[m\x1b[33m m\x1b(0qqq\x1b(B\x1b[24;1Hlogin: \x1b[24;1Hls'
  );
  assert.ok(repaired.includes('\x1b[2;1H\x1b[m\x1b[33m ┌\x1b(0qqq'));
  assert.ok(repaired.includes('\x1b[3;1H\x1b[m\x1b[33m │\x1b[m'));
  assert.ok(repaired.includes('\x1b[4;1H │\x1b[m'));
  assert.ok(repaired.includes('\x1b[20;1H\x1b[m\x1b[33m └\x1b(0qqq'));
  assert.ok(!repaired.includes('-'.repeat(20)));
  assert.ok(!repaired.includes('─'.repeat(20)));
  assert.ok(repaired.includes('\x1b[17;75H\x1b[33m│\x1b[m\x1b[39m'));
  assert.ok(repaired.includes('RN1-QC0004'));
  assert.ok(repaired.includes('login: '));
  assert.ok(repaired.includes('\x1b[24;1Hls'));
});

test('Telnet 状态机应在收到 login: 与 Password: 时自动填入账号密码并执行后续脚本', async () => {
  const clientInputs = [];
  let stage = 0;

  const server = net.createServer((socket) => {
    socket.write(iconv.encode('歡迎使用系統\r\n', 'big5'));
    setTimeout(() => {
      socket.write(Buffer.from('fiiap01 login: ', 'ascii'));
    }, 50);

    socket.on('data', (chunk) => {
      const { output } = parseTelnetStream(chunk);
      if (output.length === 0) return;
      const text = output.toString('ascii');
      clientInputs.push(text);
      if (stage === 0 && text.includes('liping')) {
        stage = 1;
        socket.write(Buffer.from('Password: ', 'ascii'));
      } else if (stage === 1 && text.includes('Pass#2026')) {
        stage = 2;
        socket.write(Buffer.from('\r\nWELCOME_TO_ERP\r\n', 'ascii'));
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const mgr = new TerminalManager({
      onData: () => {},
      onStatus: () => {},
      onError: (_, msg) => assert.fail(`Unexpected error: ${msg}`),
    });

    mgr.connect('autologin-test', {
      protocol: 'telnet',
      host: '127.0.0.1',
      port,
      encoding: 'big5',
      username: 'liping',
      password: 'Pass#2026',
      autoLogin: true,
      autoLoginScript: 'ctbsmenu\\r',
    });

    await new Promise((r) => setTimeout(r, 1200));
    const fullSent = clientInputs.join('');
    assert.ok(fullSent.includes('liping\r'));
    assert.ok(fullSent.includes('Pass#2026\r'));
    assert.ok(fullSent.includes('ctbsmenu\r'));
    mgr.disconnectAll();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('DebugLogger 应自动脱敏密码与私钥并写入每日日志文件', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starterm-debug-'));
  try {
    const logger = new DebugLogger({ logDir: tmpDir });
    const entry = logger.net('ipc', '连接参数', {
      host: '10.0.0.8',
      password: 'SuperSecretPassword',
      privateKey: '-----BEGIN KEY-----',
    });
    assert.equal(entry.meta.password, '***');
    assert.equal(entry.meta.privateKey, '***');
    assert.equal(entry.meta.host, '10.0.0.8');
    assert.equal(redactSensitive({ token: 'abc', ok: true }).token, '***');

    const logFile = logger.getTodayLogPath();
    const content = fs.readFileSync(logFile, 'utf8');
    assert.ok(content.includes('10.0.0.8'));
    assert.ok(!content.includes('SuperSecretPassword'));
    assert.ok(!content.includes('BEGIN KEY'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('printerService 应正确清理 ANSI 控制码、自适应横纵向并校验网络打印机参数', () => {
  const cleaned = stripAnsiForPrint('\x1b[32mERP报表\x1b[0m\r\n第二行\r\n');
  assert.equal(cleaned, 'ERP报表\n第二行\n');

  const portraitHtml = formatPrintableHtml('短行内容');
  assert.ok(portraitHtml.includes('size: portrait'));

  const landscapeHtml = formatPrintableHtml('X'.repeat(125));
  assert.ok(landscapeHtml.includes('size: landscape'));

  assert.throws(() => validateNetworkPrinterConfig({ networkHost: '' }), /IP 地址/);
  assert.throws(() => validateNetworkPrinterConfig({ networkHost: '192.168.1.10', networkPort: 99999 }), /端口无效/);
  const cfg = validateNetworkPrinterConfig({ networkHost: '192.168.1.20', networkProtocol: 'lpr515' });
  assert.equal(cfg.port, 515);
  assert.equal(cfg.queue, 'lp');
});

test('网络打印机 RAW 9100 与 LPR 515 端到端协议握手应正常投递数据', async () => {
  // 1) Mock RAW Socket 9100
  const rawChunks = [];
  const rawServer = net.createServer((socket) => {
    socket.on('data', (c) => rawChunks.push(c));
  });
  await new Promise((r) => rawServer.listen(0, '127.0.0.1', r));
  const rawPort = rawServer.address().port;

  try {
    const res = await dispatchPrintJob(Buffer.from('測試報表\r\n', 'utf8'), 'utf8', {
      mode: 'network',
      networkProtocol: 'raw9100',
      networkHost: '127.0.0.1',
      networkPort: rawPort,
      transcode: 'big5',
      appendFormFeed: true,
    });
    assert.equal(res.protocol, 'raw9100');
    await new Promise((r) => setTimeout(r, 80));
    const received = Buffer.concat(rawChunks);
    assert.equal(received[received.length - 1], 0x0c);
    assert.ok(iconv.decode(received, 'big5').includes('測試報表'));
  } finally {
    await new Promise((r) => rawServer.close(r));
  }

  // 2) Mock RFC 1179 LPR 515
  let step = 0;
  const lprFrames = [];
  const lprServer = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      lprFrames.push(chunk);
      step += 1;
      // 每个 LPR 步骤回 ACK 0x00
      socket.write(Buffer.from([0x00]));
    });
  });
  await new Promise((r) => lprServer.listen(0, '127.0.0.1', r));
  const lprPort = lprServer.address().port;

  try {
    const res = await sendLprPrint(Buffer.from('LPR_TEST_BODY\f', 'ascii'), {
      networkHost: '127.0.0.1',
      networkPort: lprPort,
      lprQueue: 'RAW',
    });
    assert.equal(res.protocol, 'lpr515');
    assert.ok(res.destination.endsWith('/RAW'));
    assert.ok(step >= 5);
    const joined = Buffer.concat(lprFrames).toString('latin1');
    assert.ok(joined.includes('\x02RAW\n'));
    assert.ok(joined.includes('LPR_TEST_BODY\f'));
  } finally {
    await new Promise((r) => lprServer.close(r));
  }
});

test('dispatchPrintJob 在本地文本模式下应正确解码并调用系统打印回调', async () => {
  let captured = null;
  const res = await dispatchPrintJob(
    iconv.encode('本地印表機測試', 'big5'),
    'big5',
    { mode: 'local', localMode: 'text', localPrinter: 'ERP-Printer', orientation: 'landscape', silent: true },
    {
      printTextFn: async (payload) => {
        captured = payload;
        return { target: 'local', protocol: 'os-print', destination: payload.deviceName, bytes: payload.text.length };
      },
    }
  );
  assert.equal(res.destination, 'ERP-Printer');
  assert.equal(captured.text, '本地印表機測試');
  assert.equal(captured.orientation, 'landscape');
  assert.equal(captured.silent, true);
});

test('AttrStyleTransformer 应支持自定义 R/H/U 颜色映射及 3 个 TCP-Pro 兼容开关', () => {
  assert.equal(comboKeyFromFlags(true, true, true), 'hru');
  assert.equal(comboKeyFromFlags(false, true, false), 'r');

  const transformer = new AttrStyleTransformer({
    ...DEFAULT_ATTR_STYLES,
    enabled: true,
    ignoreDim: true,
    resetToDefaults: true,
    ignoreGridColors: true,
    combos: {
      ...DEFAULT_ATTR_STYLES.combos,
      r: { useDefault: false, fg: '#008080', bg: '#00ff00' },
    },
  });

  // Esc[2m 应被忽略，Esc[39m 应被忽略，Esc[7m 应注入 27 + 24-bit 前/背景色
  const out = transformer.transform('\x1b[2m隐藏\x1b[39m\x1b[7m  1\x1b[0m');
  assert.ok(!out.includes('[2m'));
  assert.ok(!out.includes('[39m\x1b'));
  assert.ok(out.includes('27;38;2;0;128;128;48;2;0;255;0m'));
  // Esc[0m 且 resetToDefaults=true 应附带 39;49
  assert.ok(out.includes('\x1b[0;39;49m'));

  // 跨分片转义序列应无缝拼接
  const t2 = new AttrStyleTransformer({ ...DEFAULT_ATTR_STYLES, enabled: true });
  const p1 = t2.transform('ABC\x1b[');
  const p2 = t2.transform('7m  2');
  assert.equal(p1, 'ABC');
  assert.ok(p2.includes('38;2;0;128;128;48;2;0;255;0m  2'));
});

test('VaultManager 关闭主密码时应验证原密码并将凭据回切为本机加密', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starterm-vault-disable-'));
  try {
    const vault = new VaultManager(tmpDir);
    const saved = vault.saveSite({
      name: 'ERP测试',
      protocol: 'telnet',
      host: '127.0.0.1',
      port: 23,
      username: 'user1',
      password: 'SecretValue#1',
    });
    vault.setMasterPassword('MyMaster#2026');
    assert.equal(vault.hasMasterPassword(), true);
    assert.throws(() => vault.disableMasterPassword('WrongPass'), /验证失败/);
    assert.equal(vault.hasMasterPassword(), true);
    assert.equal(vault.disableMasterPassword('MyMaster#2026'), true);
    assert.equal(vault.hasMasterPassword(), false);
    assert.equal(vault.isLocked(), false);
    assert.equal(vault.getSiteWithSecrets(saved.id).password, 'SecretValue#1');
    // 落盘文件依然不得包含明文密码
    const rawDisk = fs.readFileSync(path.join(tmpDir, 'starterm-vault.json'), 'utf8');
    assert.ok(!rawDisk.includes('SecretValue#1'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Telnet 会话应定期发送 IAC NOP 心跳包以防止空闲掉线', async () => {
  let nopCount = 0;
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      for (let i = 0; i < chunk.length - 1; i += 1) {
        if (chunk[i] === 0xff && chunk[i + 1] === 0xf1) {
          nopCount += 1;
        }
      }
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    const mgr = new TerminalManager({
      onData: () => {},
      onStatus: () => {},
      onError: (_, msg) => assert.fail(`Unexpected error: ${msg}`),
    });
    mgr.connect('keepalive-test', {
      protocol: 'telnet',
      host: '127.0.0.1',
      port,
      encoding: 'big5',
      keepaliveMs: 60,
    });
    await new Promise((r) => setTimeout(r, 220));
    assert.ok(nopCount >= 2, `期望至少收到 2 次 IAC NOP 心跳，实际 ${nopCount}`);
    mgr.disconnectAll();
  } finally {
    await new Promise((r) => server.close(r));
  }
});
