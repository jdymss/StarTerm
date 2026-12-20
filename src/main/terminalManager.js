'use strict';

const net = require('net');
const fs = require('fs');
const path = require('path');
const { Client: SSHClient } = require('ssh2');

/**
 * 终端会话管理与协议引擎（支持 SSH2 与 Telnet）
 * - SSH2：基于 ssh2 建立交互式 PTY Shell，支持窗口尺寸动态调整
 * - Telnet：基于原生 net.Socket，完整处理 IAC 选项协商（NAWS 窗口尺寸、TERMINAL-TYPE、ECHO/SGA）
 */

const TELNET = {
  IAC: 255,
  DONT: 254,
  DO: 253,
  WONT: 252,
  WILL: 251,
  SB: 250,
  SE: 240,
  OPT_ECHO: 1,
  OPT_SGA: 3,
  OPT_TTYPE: 24,
  OPT_NAWS: 31,
};

/**
 * 将用户配置的功能键指令（如 "ls -la\\r" 或 "^C"）转换为真实终端字节
 */
function expandMacroCommand(command) {
  if (!command) return '';
  let out = String(command)
    .replace(/\\r\\n/g, '\r')
    .replace(/\\r/g, '\r')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\e/g, '\x1b');
  // 支持 ^A - ^Z 控制符
  out = out.replace(/\^([A-Za-z])/g, (_, ch) => {
    const code = ch.toUpperCase().charCodeAt(0) - 64;
    return String.fromCharCode(code);
  });
  return out;
}

/**
 * 解析 Telnet 字节流中的 IAC 控制指令并返回纯终端显示数据 + 应答包
 */
function parseTelnetStream(chunk, options = {}) {
  const termType = options.termType || 'xterm-256color';
  const cols = options.cols || 80;
  const rows = options.rows || 24;

  const cleanBytes = [];
  const replies = [];
  let i = 0;

  while (i < chunk.length) {
    const b = chunk[i];
    if (b !== TELNET.IAC) {
      cleanBytes.push(b);
      i += 1;
      continue;
    }

    if (i + 1 >= chunk.length) break;
    const cmd = chunk[i + 1];

    // 转义的 255
    if (cmd === TELNET.IAC) {
      cleanBytes.push(255);
      i += 2;
      continue;
    }

    // 子协商 SB ... IAC SE
    if (cmd === TELNET.SB) {
      let end = i + 2;
      while (end < chunk.length - 1) {
        if (chunk[end] === TELNET.IAC && chunk[end + 1] === TELNET.SE) {
          break;
        }
        end += 1;
      }
      const opt = chunk[i + 2];
      // 服务器请求 TERMINAL-TYPE (SEND = 1)
      if (opt === TELNET.OPT_TTYPE && chunk[i + 3] === 1) {
        const ttBuf = Buffer.from(termType, 'ascii');
        replies.push(
          Buffer.concat([
            Buffer.from([TELNET.IAC, TELNET.SB, TELNET.OPT_TTYPE, 0]),
            ttBuf,
            Buffer.from([TELNET.IAC, TELNET.SE]),
          ])
        );
      }
      i = end + 2;
      continue;
    }

    if (cmd === TELNET.DO || cmd === TELNET.DONT || cmd === TELNET.WILL || cmd === TELNET.WONT) {
      if (i + 2 >= chunk.length) break;
      const opt = chunk[i + 2];

      if (cmd === TELNET.DO) {
        if (opt === TELNET.OPT_TTYPE || opt === TELNET.OPT_NAWS || opt === TELNET.OPT_SGA) {
          replies.push(Buffer.from([TELNET.IAC, TELNET.WILL, opt]));
          if (opt === TELNET.OPT_NAWS) {
            const naws = Buffer.alloc(9);
            naws[0] = TELNET.IAC;
            naws[1] = TELNET.SB;
            naws[2] = TELNET.OPT_NAWS;
            naws.writeUInt16BE(cols, 3);
            naws.writeUInt16BE(rows, 5);
            naws[7] = TELNET.IAC;
            naws[8] = TELNET.SE;
            replies.push(naws);
          }
        } else {
          replies.push(Buffer.from([TELNET.IAC, TELNET.WONT, opt]));
        }
      } else if (cmd === TELNET.WILL) {
        if (opt === TELNET.OPT_ECHO || opt === TELNET.OPT_SGA) {
          replies.push(Buffer.from([TELNET.IAC, TELNET.DO, opt]));
        } else {
          replies.push(Buffer.from([TELNET.IAC, TELNET.DONT, opt]));
        }
      }
      i += 3;
      continue;
    }

    i += 2;
  }

  return {
    output: Buffer.from(cleanBytes),
    replies,
  };
}

class TerminalManager {
  constructor({ onData, onStatus, onError, logDir }) {
    this.sessions = new Map();
    this.onData = onData;
    this.onStatus = onStatus;
    this.onError = onError;
    this.logDir = logDir;
    if (this.logDir) {
      fs.mkdirSync(this.logDir, { recursive: true });
    }
  }

  connect(sessionId, config) {
    this.disconnect(sessionId);
    const protocol = config.protocol === 'telnet' ? 'telnet' : 'ssh';
    const cols = Number.parseInt(config.cols, 10) || 80;
    const rows = Number.parseInt(config.rows, 10) || 24;
    const termType = config.termType || 'xterm-256color';

    if (protocol === 'telnet') {
      return this._connectTelnet(sessionId, { ...config, cols, rows, termType });
    }
    return this._connectSsh(sessionId, { ...config, cols, rows, termType });
  }

  _connectSsh(sessionId, cfg) {
    const conn = new SSHClient();
    const session = {
      id: sessionId,
      protocol: 'ssh',
      host: cfg.host,
      port: cfg.port || 22,
      cols: cfg.cols,
      rows: cfg.rows,
      termType: cfg.termType,
      conn,
      stream: null,
      logStream: null,
      closed: false,
    };
    this.sessions.set(sessionId, session);
    this.onStatus(sessionId, 'connecting', `正在连接 SSH ${cfg.host}:${session.port}...`);

    conn.on('ready', () => {
      conn.shell(
        { term: cfg.termType, cols: cfg.cols, rows: cfg.rows },
        (err, stream) => {
          if (err) {
            this.onError(sessionId, `打开远程 Shell 失败：${err.message}`);
            this.disconnect(sessionId);
            return;
          }
          session.stream = stream;
          this.onStatus(sessionId, 'connected', `已连接 SSH (${cfg.username || ''}@${cfg.host})`);

          stream.on('data', (chunk) => {
            const text = chunk.toString('utf8');
            this._writeLog(session, text);
            this.onData(sessionId, text);
          });

          stream.stderr.on('data', (chunk) => {
            const text = chunk.toString('utf8');
            this._writeLog(session, text);
            this.onData(sessionId, text);
          });

          stream.on('close', () => {
            this.onStatus(sessionId, 'disconnected', 'SSH 会话已关闭');
            this.disconnect(sessionId);
          });
        }
      );
    });

    conn.on('error', (err) => {
      this.onError(sessionId, `SSH 连接错误：${err.message}`);
      this.onStatus(sessionId, 'disconnected', `连接失败：${err.message}`);
      this.disconnect(sessionId);
    });

    conn.on('close', () => {
      if (!session.closed) {
        this.onStatus(sessionId, 'disconnected', 'SSH 连接已断开');
        this.disconnect(sessionId);
      }
    });

    const connectOpts = {
      host: cfg.host,
      port: session.port,
      username: cfg.username || 'root',
      readyTimeout: 15000,
      keepaliveInterval: 15000,
    };

    if (cfg.authType === 'privateKey' && cfg.privateKey) {
      connectOpts.privateKey = cfg.privateKey;
      if (cfg.password) {
        connectOpts.passphrase = cfg.password;
      }
    } else {
      connectOpts.password = cfg.password || '';
    }

    conn.connect(connectOpts);
  }

  _connectTelnet(sessionId, cfg) {
    const socket = new net.Socket();
    const session = {
      id: sessionId,
      protocol: 'telnet',
      host: cfg.host,
      port: cfg.port || 23,
      cols: cfg.cols,
      rows: cfg.rows,
      termType: cfg.termType,
      socket,
      logStream: null,
      closed: false,
    };
    this.sessions.set(sessionId, session);
    this.onStatus(sessionId, 'connecting', `正在连接 Telnet ${cfg.host}:${session.port}...`);

    socket.setTimeout(15000);

    socket.connect(session.port, cfg.host, () => {
      socket.setTimeout(0);
      this.onStatus(
        sessionId,
        'connected',
        `已连接 Telnet (${cfg.host}:${session.port}，注意：Telnet 为明文协议)`
      );
      if (cfg.autoLoginScript) {
        const scriptData = expandMacroCommand(cfg.autoLoginScript);
        setTimeout(() => {
          if (!session.closed) {
            socket.write(scriptData);
          }
        }, 400);
      }
    });

    socket.on('data', (chunk) => {
      const { output, replies } = parseTelnetStream(chunk, {
        termType: session.termType,
        cols: session.cols,
        rows: session.rows,
      });
      for (const reply of replies) {
        socket.write(reply);
      }
      if (output.length > 0) {
        const text = output.toString('utf8');
        this._writeLog(session, text);
        this.onData(sessionId, text);
      }
    });

    socket.on('timeout', () => {
      this.onError(sessionId, 'Telnet 连接超时（15 秒无响应）');
      this.disconnect(sessionId);
    });

    socket.on('error', (err) => {
      this.onError(sessionId, `Telnet 连接错误：${err.message}`);
      this.onStatus(sessionId, 'disconnected', `连接失败：${err.message}`);
      this.disconnect(sessionId);
    });

    socket.on('close', () => {
      if (!session.closed) {
        this.onStatus(sessionId, 'disconnected', 'Telnet 连接已断开');
        this.disconnect(sessionId);
      }
    });
  }

  write(sessionId, data) {
    const session = this.sessions.get(sessionId);
    if (!session || session.closed) return false;
    if (session.protocol === 'ssh' && session.stream) {
      session.stream.write(data);
      return true;
    }
    if (session.protocol === 'telnet' && session.socket && !session.socket.destroyed) {
      session.socket.write(data);
      return true;
    }
    return false;
  }

  resize(sessionId, cols, rows) {
    const session = this.sessions.get(sessionId);
    if (!session || session.closed) return;
    session.cols = cols;
    session.rows = rows;
    if (session.protocol === 'ssh' && session.stream) {
      session.stream.setWindow(rows, cols, 0, 0);
    } else if (session.protocol === 'telnet' && session.socket && !session.socket.destroyed) {
      const naws = Buffer.alloc(9);
      naws[0] = TELNET.IAC;
      naws[1] = TELNET.SB;
      naws[2] = TELNET.OPT_NAWS;
      naws.writeUInt16BE(cols, 3);
      naws.writeUInt16BE(rows, 5);
      naws[7] = TELNET.IAC;
      naws[8] = TELNET.SE;
      session.socket.write(naws);
    }
  }

  toggleLogging(sessionId, enable, customFilePath) {
    const session = this.sessions.get(sessionId);
    if (!session) return { logging: false, filePath: null };

    if (!enable) {
      if (session.logStream) {
        session.logStream.end();
        session.logStream = null;
      }
      return { logging: false, filePath: null };
    }

    if (session.logStream) {
      return { logging: true, filePath: session.logFilePath };
    }

    const safeHost = String(session.host || 'session').replace(/[^a-zA-Z0-9._-]/g, '_');
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const targetPath =
      customFilePath ||
      path.join(this.logDir || process.cwd(), `starterm_${safeHost}_${ts}.log`);
    session.logFilePath = targetPath;
    session.logStream = fs.createWriteStream(targetPath, { flags: 'a', encoding: 'utf8' });
    return { logging: true, filePath: targetPath };
  }

  _writeLog(session, text) {
    if (session.logStream) {
      session.logStream.write(text);
    }
  }

  disconnect(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.closed = true;
    if (session.logStream) {
      session.logStream.end();
      session.logStream = null;
    }
    if (session.stream) {
      try {
        session.stream.end();
      } catch (_) {}
    }
    if (session.conn) {
      try {
        session.conn.end();
      } catch (_) {}
    }
    if (session.socket) {
      try {
        session.socket.destroy();
      } catch (_) {}
    }
    this.sessions.delete(sessionId);
  }

  disconnectAll() {
    for (const sessionId of Array.from(this.sessions.keys())) {
      this.disconnect(sessionId);
    }
  }
}

module.exports = {
  TerminalManager,
  parseTelnetStream,
  expandMacroCommand,
  TELNET,
};
