'use strict';

const fs = require('fs');
const path = require('path');

const SENSITIVE_KEY_RE = /^(password|privatekey|passphrase|secret|token|masterpassword|newpassword|currentpassword|authorization)$/i;

/**
 * 递归脱敏对象中的敏感字段（密码、私钥、令牌等），避免调试日志泄露凭据
 */
function redactSensitive(value, depth = 0) {
  if (depth > 4) return '[MaxDepth]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > 600 ? `${value.slice(0, 600)}...(已截断，共${value.length}字符)` : value;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactSensitive(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = v ? '***' : '';
    } else {
      out[k] = redactSensitive(v, depth + 1);
    }
  }
  return out;
}

class DebugLogger {
  constructor({ logDir = null, maxEntries = 500, onEntry = null } = {}) {
    this.logDir = logDir;
    this.maxEntries = maxEntries;
    this.onEntry = onEntry;
    this.entries = [];
    this.seq = 1;
    if (this.logDir) {
      try {
        fs.mkdirSync(this.logDir, { recursive: true });
      } catch (_) {}
    }
  }

  getTodayLogPath() {
    if (!this.logDir) return null;
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return path.join(this.logDir, `debug-${yyyy}-${mm}-${dd}.log`);
  }

  log(level, scope, message, meta = null) {
    const entry = {
      id: this.seq++,
      ts: new Date().toISOString(),
      level: String(level || 'INFO').toUpperCase(),
      scope: String(scope || 'app'),
      message: String(message || ''),
      meta: meta !== null && meta !== undefined ? redactSensitive(meta) : null,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    this._writeToDisk(entry);
    if (this.onEntry) {
      try {
        this.onEntry(entry);
      } catch (_) {}
    }
    return entry;
  }

  info(scope, message, meta) {
    return this.log('INFO', scope, message, meta);
  }

  warn(scope, message, meta) {
    return this.log('WARN', scope, message, meta);
  }

  error(scope, message, meta) {
    return this.log('ERROR', scope, message, meta);
  }

  net(scope, message, meta) {
    return this.log('NET', scope, message, meta);
  }

  getEntries() {
    return this.entries.slice();
  }

  clear() {
    this.entries = [];
    return true;
  }

  _writeToDisk(entry) {
    const logPath = this.getTodayLogPath();
    if (!logPath) return;
    try {
      const metaText = entry.meta ? ` | ${JSON.stringify(entry.meta)}` : '';
      const line = `[${entry.ts}] [${entry.level}] [${entry.scope}] ${entry.message}${metaText}\n`;
      fs.appendFileSync(logPath, line, 'utf8');
    } catch (_) {}
  }
}

module.exports = {
  DebugLogger,
  redactSensitive,
};
