'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/**
 * 本地安全保险箱（Vault）
 * - 使用 scrypt + 随机盐进行主密码密钥派生（不存储明文密码）
 * - 使用 AES-256-GCM 加密存储站点凭据（密码、私钥）
 * - 管理站点地址簿、功能键宏（F1-F12）与桌面端偏好设置
 */

const DEFAULT_MACROS = [
  { key: 'F1', label: '清屏', command: 'clear\\r' },
  { key: 'F2', label: '目录列表', command: 'ls -la\\r' },
  { key: 'F3', label: '系统负载', command: 'top -b -n 1 | head -n 20\\r' },
  { key: 'F4', label: '磁盘空间', command: 'df -h\\r' },
  { key: 'F5', label: '内存状态', command: 'free -h\\r' },
  { key: 'F6', label: '网络端口', command: 'ss -tulnp\\r' },
  { key: 'F7', label: '当前路径', command: 'pwd\\r' },
  { key: 'F8', label: '系统版本', command: 'uname -a\\r' },
  { key: 'F9', label: '中断 ^C', command: '^C' },
  { key: 'F10', label: '退出会话', command: 'exit\\r' },
  { key: 'F11', label: '历史命令', command: 'history | tail -n 25\\r' },
  { key: 'F12', label: 'whoami', command: 'whoami && id\\r' },
];

const DEFAULT_SETTINGS = {
  theme: 'NetTerm Ansi (经典黑底)',
  fontFamily: 'Consolas, "Courier New", "Microsoft YaHei Mono", monospace',
  fontSize: 15,
  scrollback: 5000,
  termType: 'xterm-256color',
  bellSound: false,
  autoLockMinutes: 0,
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
    if (!Array.isArray(this.state.macros) || this.state.macros.length === 0) {
      this.state.macros = DEFAULT_MACROS;
    }
    this.state.settings = { ...DEFAULT_SETTINGS, ...(this.state.settings || {}) };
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
      termType: String(site.termType || 'xterm-256color').trim(),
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
    this.state.macros = macros.slice(0, 12).map((m, idx) => ({
      key: `F${idx + 1}`,
      label: String(m.label || `F${idx + 1}`).slice(0, 20),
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
    };
    this._saveRaw();
    return this.state.settings;
  }
}

module.exports = {
  VaultManager,
  DEFAULT_MACROS,
  DEFAULT_SETTINGS,
};
