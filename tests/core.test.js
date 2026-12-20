'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseColorIni, rgbToHex, DEFAULT_SCHEMES } = require('../src/main/colorParser');
const { VaultManager } = require('../src/main/vault');
const { parseTelnetStream, expandMacroCommand, TELNET } = require('../src/main/terminalManager');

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

test('VaultManager 应加密存储站点凭据并支持主密码锁定/解锁', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'netterm-vault-test-'));
  try {
    const vault = new VaultManager(tmpDir);
    assert.equal(vault.hasMasterPassword(), false);
    assert.equal(vault.isLocked(), false);

    const saved = vault.saveSite({
      name: '测试主机',
      group: '生产环境',
      protocol: 'ssh',
      host: '192.168.10.20',
      port: 22,
      username: 'ops',
      password: 'SuperSecretPassword!123',
    });

    // 落盘文件不得出现明文密码
    const rawJson = fs.readFileSync(path.join(tmpDir, 'starterm-vault.json'), 'utf8');
    assert.equal(rawJson.includes('SuperSecretPassword!123'), false);

    // 列表接口不返回明文密码
    const sites = vault.listSites(false);
    assert.equal(sites.length, 1);
    assert.equal(sites[0].hasPassword, true);
    assert.equal(sites[0].password, undefined);

    // 设置主密码并锁定
    vault.setMasterPassword('MasterPass#2026');
    assert.equal(vault.hasMasterPassword(), true);
    vault.lock();
    assert.equal(vault.isLocked(), true);
    assert.throws(() => vault.listSites(false), /VAULT_LOCKED/);

    // 错误主密码无法解锁，正确主密码可恢复解密站点
    assert.equal(vault.unlock('wrong-pass'), false);
    assert.equal(vault.unlock('MasterPass#2026'), true);
    const decrypted = vault.getSiteWithSecrets(saved.id);
    assert.equal(decrypted.password, 'SuperSecretPassword!123');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Telnet IAC 协商应正确响应 NAWS 与 TERMINAL-TYPE 并过滤控制字节', () => {
  const input = Buffer.from([
    TELNET.IAC, TELNET.DO, TELNET.OPT_NAWS,
    TELNET.IAC, TELNET.SB, TELNET.OPT_TTYPE, 1, TELNET.IAC, TELNET.SE,
    ...Buffer.from('login: ', 'ascii'),
  ]);

  const { output, replies } = parseTelnetStream(input, {
    termType: 'vt100',
    cols: 120,
    rows: 40,
  });

  assert.equal(output.toString('ascii'), 'login: ');
  assert.equal(replies.length, 3);
  // WILL NAWS + SB NAWS (120x40) + SB TTYPE IS vt100
  assert.deepEqual(replies[0], Buffer.from([TELNET.IAC, TELNET.WILL, TELNET.OPT_NAWS]));
  assert.equal(replies[1].readUInt16BE(3), 120);
  assert.equal(replies[1].readUInt16BE(5), 40);
  assert.ok(replies[2].toString('ascii').includes('vt100'));
});

test('功能键宏指令展开应正确处理回车与 ^C 控制符', () => {
  assert.equal(expandMacroCommand('ls -la\\r'), 'ls -la\r');
  assert.equal(expandMacroCommand('^C'), '\x03');
  assert.equal(expandMacroCommand('clear\\n'), 'clear\n');
});
