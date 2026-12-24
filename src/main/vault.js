'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DEFAULT_ATTR_STYLES, mergeAttrStyles } = require('./attrStyle');

/**
 * 本地安全保险箱（Vault）
 * - 使用 scrypt + 随机盐进行主密码密钥派生（不存储明文密码）
 * - 使用 AES-256-GCM 加密存储站点凭据（密码、私钥）
 * - 管理站点地址簿、功能键宏（F1-F12）与桌面端偏好设置
 */

const DEFAULT_MACROS = [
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

const TIPTOP_MACROS = [
  { key: 'F1', label: 'F1', command: '\\eOP' },
  { key: 'F2', label: 'F2', command: '\\eOQ' },
  { key: 'F3', label: 'F3', command: '\\eOR' },
  { key: 'F4', label: 'F4', command: '\\eOS' },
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

const DEFAULT_SETTINGS = {
  theme: 'NetTerm Ansi (经典黑底)',
  fontFamily: 'Consolas, "NSimSun", "MingLiU", "Microsoft YaHei Mono", monospace',
  fontSize: 15,
  scrollback: 5000,
  termType: 'vt200',
  encoding: 'utf8',
  resizeMode: 'auto',
  boxWidthMode: 'double',
  customFg: '',
  customBg: '',
  backspaceMode: 'del',
  showFunctionBar: true,
  showToolbar: true,
  showLockButton: true,
  bellSound: false,
  autoLockMinutes: 0,
  lastQuickConnect: {
    protocol: 'ssh',
    host: '',
    port: 22,
    username: '',
    termType: 'xterm-256color',
    encoding: 'utf8',
  },
  printToFile: {
    enabled: true,
    mode: 'file',
    transcode: 'raw',
    targetMode: 'temp',
    filePath: 'D:\\ERP.xls',
    afterSave: 'notify',
    launchProgram: '',
    localPrinter: '',
    localMode: 'text',
    orientation: 'auto',
    silent: true,
    networkHost: '',
    networkProtocol: 'raw9100',
    networkPort: 9100,
    lprQueue: 'lp',
    appendFormFeed: true,
  },
  attrStyles: DEFAULT_ATTR_STYLES,
};

class VaultManager {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.vaultPath = path.join(dataDir, 'starterm-vault.json');
    this.masterKey = null;
    this.state = null;
    fs.mkdirSync(dataDir, { recursive: true });
    this._loadRaw();
  }

  _loadRaw() {
    if (!fs.existsSync(this.vaultPath)) {
      this.state = {
        version: 1,
        hasMasterPassword: false,
        passwordSalt: null,
        passwordVerifier: null,
        // 未设置主密码时使用本地随机设备密钥加密凭据，避免明文落盘
        localDeviceSalt: crypto.randomBytes(16).toString('hex'),
        sites: [],
        macros: DEFAULT_MACROS,
        settings: { ...DEFAULT_SETTINGS },
      };
      this._saveRaw();
      return;
    }

    const raw = fs.readFileSync(this.vaultPath, 'utf8');
    this.state = JSON.parse(raw);
    // 兼容迁移：若检测到 v1.0.0 旧版默认 shell 宏（F1 清屏 / F2 目录列表），自动升级为标准 VT200 键码
    const isLegacyV100Defaults =
      Array.isArray(this.state.macros) &&
      this.state.macros.length === 12 &&
      this.state.macros[0]?.key === 'F1' &&
      this.state.macros[0]?.label === '清屏' &&
      this.state.macros[0]?.command === 'clear\\r' &&
      this.state.macros[1]?.label === '目录列表';

    if (isLegacyV100Defaults || !Array.isArray(this.state.macros) || this.state.macros.length === 0) {
      this.state.macros = DEFAULT_MACROS.map((m) => ({ ...m }));
      this._saveRaw();
    } else if (this.state.macros.length < DEFAULT_MACROS.length) {
      const byKey = new Map(this.state.macros.map((m) => [m.key, m]));
      this.state.macros = DEFAULT_MACROS.map((def) => byKey.get(def.key) || def);
      this._saveRaw();
    }
    const loadedSettings = this.state.settings || {};
    this.state.settings = {
      ...DEFAULT_SETTINGS,
      ...loadedSettings,
      printToFile: {
        ...DEFAULT_SETTINGS.printToFile,
        ...(loadedSettings.printToFile || {}),
      },
      attrStyles: mergeAttrStyles(loadedSettings.attrStyles),
    };
  }

  _saveRaw() {
    fs.writeFileSync(this.vaultPath, JSON.stringify(this.state, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  _deriveKey(secret, saltHex) {
    return crypto.scryptSync(secret, Buffer.from(saltHex, 'hex'), 32, {
      N: 16384,
      r: 8,
      p: 1,
    });
  }

  _getActiveKey() {
    if (this.state.hasMasterPassword) {
      if (!this.masterKey) {
        throw new Error('VAULT_LOCKED');
      }
      return this.masterKey;
    }
    // 未启用主密码时，使用本机盐派生的本地保护密钥（不以明文存站点密码）
    const machineSeed = `${this.dataDir}:${this.state.localDeviceSalt}:starterm-local-key`;
    return this._deriveKey(machineSeed, this.state.localDeviceSalt);
  }

  isLocked() {
    return Boolean(this.state.hasMasterPassword && !this.masterKey);
  }

  hasMasterPassword() {
    return Boolean(this.state.hasMasterPassword);
  }

  /**
   * 设置或更新主密码；已存在的加密站点会使用新密钥重新加密
   */
  setMasterPassword(newPassword, currentPassword = '') {
    if (!newPassword || newPassword.length < 6) {
      throw new Error('主密码长度不能少于 6 位');
    }

    if (this.state.hasMasterPassword) {
      if (!this.unlock(currentPassword)) {
        throw new Error('当前主密码验证失败');
      }
    }

    const oldSites = this.listSites(true);
    const newSalt = crypto.randomBytes(16).toString('hex');
    const newKey = this._deriveKey(newPassword, newSalt);
    // 存储校验摘要（独立盐派生），不存明文主密码
    const verifier = crypto
      .scryptSync(newPassword, Buffer.from(`verify:${newSalt}`, 'utf8'), 32)
      .toString('hex');

    this.state.hasMasterPassword = true;
    this.state.passwordSalt = newSalt;
    this.state.passwordVerifier = verifier;
    this.masterKey = newKey;

    // 用新密钥重加密所有站点凭据
    this.state.sites = oldSites.map((site) => this._encodeSiteRecord(site));
    this._saveRaw();
    return true;
  }

  /**
   * 关闭主密码保护：验证当前主密码后，将站点凭据回切为本机随机盐密钥 AES-256-GCM 加密（不明文落盘）
   */
  disableMasterPassword(currentPassword = '') {
    if (!this.state.hasMasterPassword) {
      return true;
    }
    if (!this.unlock(currentPassword)) {
      throw new Error('当前主密码验证失败，无法关闭安全锁');
    }
    const oldSites = this.listSites(true);
    this.state.hasMasterPassword = false;
    this.state.passwordSalt = null;
    this.state.passwordVerifier = null;
    this.masterKey = null;
    if (!this.state.localDeviceSalt) {
      this.state.localDeviceSalt = crypto.randomBytes(16).toString('hex');
    }
    this.state.sites = oldSites.map((site) => this._encodeSiteRecord(site));
    this._saveRaw();
    return true;
  }

  unlock(password) {
    if (!this.state.hasMasterPassword) {
      return true;
    }
    if (!password) {
      return false;
    }
    const candidateVerifier = crypto
      .scryptSync(password, Buffer.from(`verify:${this.state.passwordSalt}`, 'utf8'), 32);
    const storedBuf = Buffer.from(this.state.passwordVerifier, 'hex');
    if (
      candidateVerifier.length !== storedBuf.length ||
      !crypto.timingSafeEqual(candidateVerifier, storedBuf)
    ) {
      return false;
    }
    this.masterKey = this._deriveKey(password, this.state.passwordSalt);
    return true;
  }

  lock() {
    if (this.state.hasMasterPassword) {
      this.masterKey = null;
    }
  }

  _encryptText(plainText) {
    if (!plainText) {
      return null;
    }
    const key = this._getActiveKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([
      cipher.update(String(plainText), 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return {
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      data: encrypted.toString('hex'),
    };
  }

  _decryptText(payload) {
    if (!payload || !payload.data) {
      return '';
    }
    const key = this._getActiveKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(payload.iv, 'hex')
    );
    decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(payload.data, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }

  _encodeSiteRecord(site) {
    return {
      id: site.id || crypto.randomUUID(),
      name: String(site.name || '').trim() || `${site.host}:${site.port}`,
      group: String(site.group || '默认分组').trim(),
      protocol: site.protocol === 'telnet' ? 'telnet' : 'ssh',
      host: String(site.host || '').trim(),
      port: Number.parseInt(site.port, 10) || (site.protocol === 'telnet' ? 23 : 22),
      username: String(site.username || '').trim(),
      authType: site.authType === 'privateKey' ? 'privateKey' : 'password',
      termType: String(site.termType || (site.protocol === 'telnet' ? 'vt200' : 'xterm-256color')).trim(),
      encoding: String(site.encoding || 'utf8').trim().toLowerCase(),
      autoLogin: site.autoLogin !== false,
      autoReconnect: site.autoReconnect !== false,
      autoLoginScript: String(site.autoLoginScript || ''),
      encryptedPassword: site.password ? this._encryptText(site.password) : null,
      encryptedPrivateKey: site.privateKey ? this._encryptText(site.privateKey) : null,
      updatedAt: new Date().toISOString(),
    };
  }

  listSites(includeSecrets = false) {
    if (this.isLocked()) {
      throw new Error('VAULT_LOCKED');
    }
    return this.state.sites.map((item) => {
      const base = {
        id: item.id,
        name: item.name,
        group: item.group,
        protocol: item.protocol,
        host: item.host,
        port: item.port,
        username: item.username,
        authType: item.authType,
        termType: item.termType || 'xterm-256color',
        encoding: item.encoding || 'utf8',
        autoLogin: item.autoLogin !== false,
        autoReconnect: item.autoReconnect !== false,
        autoLoginScript: item.autoLoginScript || '',
        hasPassword: Boolean(item.encryptedPassword),
        hasPrivateKey: Boolean(item.encryptedPrivateKey),
        updatedAt: item.updatedAt,
      };
      if (includeSecrets) {
        base.password = item.encryptedPassword ? this._decryptText(item.encryptedPassword) : '';
        base.privateKey = item.encryptedPrivateKey ? this._decryptText(item.encryptedPrivateKey) : '';
      }
      return base;
    });
  }

  getSiteWithSecrets(siteId) {
    if (this.isLocked()) {
      throw new Error('VAULT_LOCKED');
    }
    const found = this.state.sites.find((s) => s.id === siteId);
    if (!found) {
      return null;
    }
    return {
      ...found,
      password: found.encryptedPassword ? this._decryptText(found.encryptedPassword) : '',
      privateKey: found.encryptedPrivateKey ? this._decryptText(found.encryptedPrivateKey) : '',
    };
  }

  saveSite(siteInput) {
    if (this.isLocked()) {
      throw new Error('VAULT_LOCKED');
    }
    if (!siteInput.host || !String(siteInput.host).trim()) {
      throw new Error('主机地址不能为空');
    }

    const existingIdx = siteInput.id
      ? this.state.sites.findIndex((s) => s.id === siteInput.id)
      : -1;

    // 编辑时如果密码留空，保留原有加密凭据
    const merged = { ...siteInput };
    if (existingIdx >= 0) {
      const old = this.state.sites[existingIdx];
      if (!merged.password && old.encryptedPassword && !merged.clearPassword) {
        merged.password = this._decryptText(old.encryptedPassword);
      }
      if (!merged.privateKey && old.encryptedPrivateKey && !merged.clearPrivateKey) {
        merged.privateKey = this._decryptText(old.encryptedPrivateKey);
      }
    }

    const record = this._encodeSiteRecord(merged);
    if (existingIdx >= 0) {
      this.state.sites[existingIdx] = record;
    } else {
      this.state.sites.push(record);
    }
    this._saveRaw();
    return {
      id: record.id,
      name: record.name,
      group: record.group,
      protocol: record.protocol,
      host: record.host,
      port: record.port,
      username: record.username,
      authType: record.authType,
      termType: record.termType,
      encoding: record.encoding,
      autoLogin: record.autoLogin,
      autoReconnect: record.autoReconnect,
      autoLoginScript: record.autoLoginScript,
      hasPassword: Boolean(record.encryptedPassword),
      hasPrivateKey: Boolean(record.encryptedPrivateKey),
      updatedAt: record.updatedAt,
    };
  }

  deleteSite(siteId) {
    if (this.isLocked()) {
      throw new Error('VAULT_LOCKED');
    }
    const before = this.state.sites.length;
    this.state.sites = this.state.sites.filter((s) => s.id !== siteId);
    if (this.state.sites.length !== before) {
      this._saveRaw();
      return true;
    }
    return false;
  }

  getMacros() {
    return this.state.macros;
  }

  saveMacros(macros) {
    if (!Array.isArray(macros)) {
      throw new Error('功能键配置格式无效');
    }
    this.state.macros = macros.slice(0, DEFAULT_MACROS.length).map((m, idx) => ({
      key: DEFAULT_MACROS[idx] ? DEFAULT_MACROS[idx].key : `F${idx + 1}`,
      label: String(m.label || (DEFAULT_MACROS[idx] ? DEFAULT_MACROS[idx].key : `F${idx + 1}`)).slice(0, 20),
      command: String(m.command || ''),
    }));
    this._saveRaw();
    return this.state.macros;
  }

  getSettings() {
    return this.state.settings;
  }

  saveSettings(partial) {
    this.state.settings = {
      ...this.state.settings,
      ...partial,
      printToFile: partial.printToFile
        ? { ...this.state.settings.printToFile, ...partial.printToFile }
        : this.state.settings.printToFile,
      attrStyles: partial.attrStyles
        ? mergeAttrStyles(partial.attrStyles)
        : mergeAttrStyles(this.state.settings.attrStyles),
    };
    this._saveRaw();
    return this.state.settings;
  }
}

module.exports = {
  VaultManager,
  DEFAULT_MACROS,
  TIPTOP_MACROS,
  DEFAULT_SETTINGS,
};
