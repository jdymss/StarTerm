'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const iconv = require('iconv-lite');

const { parseColorIni, rgbToHex, DEFAULT_SCHEMES } = require('../src/main/colorParser');
const { VaultManager } = require('../src/main/vault');
const {
  TerminalManager,
  parseTelnetStream,
  expandMacroCommand,
  normalizeEncoding,
  TELNET,
} = require('../src/main/terminalManager');

test('COLOR.INI 解析器应正确转换 RGB 与 NetTerm 经典配色', () => {
  assert.equal(rgbToHex('0,128,255'), '#0080ff');
  assert.equal(rgbToHex('invalid'), null);
  assert.ok(DEFAULT_SCHEMES['NetTerm Ansi (经典黑底)']);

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
