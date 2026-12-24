'use strict';

const net = require('net');
const fs = require('fs');
const path = require('path');
const iconv = require('iconv-lite');
const { Client: SSHClient } = require('ssh2');
const { PrintCaptureStream, saveCapturedPrintJob } = require('./printCapture');
const { isCjkDoubleByteEncoding, expandCjkBoxDrawing, repairErpBrokenBoxChars } = require('./cjkWidth');
const { AttrStyleTransformer } = require('./attrStyle');

/**
 * 终端会话管理与协议引擎（支持 SSH2 与 Telnet，支持多字符集流式转码）
 * - SSH2：基于 ssh2 建立交互式 PTY Shell，支持窗口尺寸动态调整与字符编码转换
 * - Telnet：基于原生 net.Socket，完整处理 IAC 选项协商（BINARY、ECHO、SGA、NAWS、TERMINAL-TYPE）
 * - 编码支持：UTF-8、BIG5（繁体大五码）、GBK、GB18030、ISO-8859-1（支持跨 TCP 分片流式解码）
 */

const TELNET = {
  IAC: 255,
  DONT: 254,
  DO: 253,
  WONT: 252,
  WILL: 251,
  SB: 250,
  AYT: 246,
  NOP: 241,
  SE: 240,
  OPT_BINARY: 0,
  OPT_ECHO: 1,
  OPT_SGA: 3,
  OPT_TTYPE: 24,
  OPT_NAWS: 31,
};

const SUPPORTED_ENCODINGS = [
  { value: 'utf8', label: 'UTF-8' },
  { value: 'big5', label: 'BIG5 (繁体中文)' },
  { value: 'gbk', label: 'GBK (简体中文)' },
  { value: 'gb18030', label: 'GB18030' },
  { value: 'latin1', label: 'ISO-8859-1' },
];

function normalizeEncoding(encoding) {
  const raw = String(encoding || 'utf8').trim().toLowerCase();
  if (raw === 'utf-8' || raw === 'utf8') return 'utf8';
  if (raw === 'big5' || raw === 'big5-hkscs' || raw === 'cp950') return 'big5';
  if (raw === 'gbk' || raw === 'gb2312' || raw === 'cp936') return 'gbk';
  if (raw === 'gb18030') return 'gb18030';
  if (raw === 'latin1' || raw === 'iso-8859-1' || raw === 'ascii') return 'latin1';
  return iconv.encodingExists(raw) ? raw : 'utf8';
}

/**
 * 将用户配置的功能键指令（如 "\\eOP"、"ls -la\\r" 或 "^C"）转换为真实终端字节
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
 * 解析 Telnet 字节流中的 IAC 控制指令并返回纯终端显示字节流 + 应答包
 */
function parseTelnetStream(chunk, options = {}) {
  const termType = options.termType || 'vt200';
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
        const ttBuf = Buffer.from(termType.toUpperCase(), 'ascii');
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
        if (
          opt === TELNET.OPT_BINARY ||
          opt === TELNET.OPT_TTYPE ||
          opt === TELNET.OPT_NAWS ||
          opt === TELNET.OPT_SGA
        ) {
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
        if (opt === TELNET.OPT_BINARY || opt === TELNET.OPT_ECHO || opt === TELNET.OPT_SGA) {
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
  constructor({ onData, onStatus, onError, onPrintSaved, getPrintSettings, getAttrSettings, printJobHandler, onDebug, logDir }) {
    this.sessions = new Map();
    this.onData = onData;
    this.onStatus = onStatus;
    this.onError = onError;
    this.onPrintSaved = onPrintSaved;
    this.getPrintSettings = getPrintSettings || (() => ({ enabled: true }));
    this.getAttrSettings = getAttrSettings || (() => null);
    this.printJobHandler = printJobHandler || null;
    this.onDebug = onDebug || null;
    this.logDir = logDir;
    if (this.logDir) {
      fs.mkdirSync(this.logDir, { recursive: true });
    }
  }

  _debug(level, scope, message, meta) {
    if (this.onDebug) {
      try {
        this.onDebug(level, scope, message, meta);
      } catch (_) {}
    }
  }

  connect(sessionId, config) {
    this.disconnect(sessionId);
    const protocol = config.protocol === 'telnet' ? 'telnet' : 'ssh';
    const cols = Number.parseInt(config.cols, 10) || 80;
    const rows = Number.parseInt(config.rows, 10) || 24;
    const termType = config.termType || (protocol === 'telnet' ? 'vt200' : 'xterm-256color');
    const encoding = normalizeEncoding(config.encoding || 'utf8');

    this._debug('NET', protocol, `[${sessionId}] 开始连接 ${config.host}:${config.port || (protocol === 'telnet' ? 23 : 22)}`, {
      cols,
      rows,
      termType,
      encoding,
      autoLogin: config.autoLogin !== false,
    });

    if (protocol === 'telnet') {
      return this._connectTelnet(sessionId, { ...config, cols, rows, termType, encoding });
    }
    return this._connectSsh(sessionId, { ...config, cols, rows, termType, encoding });
  }

  _decodeChunk(session, buf) {
    if (!buf || buf.length === 0) return '';
    let decoded = session.decoder.write(buf);
    if (isCjkDoubleByteEncoding(session.encoding)) {
      decoded = repairErpBrokenBoxChars(expandCjkBoxDrawing(decoded));
    }
    if (!session.attrTransformer) {
      session.attrTransformer = new AttrStyleTransformer(() => this.getAttrSettings());
    }
    return session.attrTransformer.transform(decoded);
  }

  replayHistory(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session || !session.rawHistory || session.rawHistory.length === 0) return '';
    const freshDecoder = iconv.getDecoder(session.encoding);
    let rawText = freshDecoder.write(Buffer.concat(session.rawHistory));
    if (isCjkDoubleByteEncoding(session.encoding)) {
      rawText = repairErpBrokenBoxChars(expandCjkBoxDrawing(rawText));
    }
    session.decoder = freshDecoder;
    session.attrTransformer = new AttrStyleTransformer(() => this.getAttrSettings());
    return session.attrTransformer.transform(rawText);
  }

  _encodeInput(session, text) {
    if (!text) return Buffer.alloc(0);
    if (session.encoding === 'utf8') {
      return Buffer.from(text, 'utf8');
    }
    return iconv.encode(text, session.encoding);
  }

  setEncoding(sessionId, encoding) {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    session.encoding = normalizeEncoding(encoding);
    session.decoder = iconv.getDecoder(session.encoding);
    if (session.printStream) {
      session.printStream.setEncoding(session.encoding);
    }
    let replayedText = '';
    if (session.rawHistory && session.rawHistory.length > 0) {
      replayedText = this.replayHistory(sessionId);
    }
    return { encoding: session.encoding, replayedText };
  }

  _appendRawHistory(session, buf) {
    if (!buf || buf.length === 0) return;
    if (!session.rawHistory) {
      session.rawHistory = [];
      session.rawHistoryBytes = 0;
    }
    session.rawHistory.push(Buffer.from(buf));
    session.rawHistoryBytes += buf.length;
    const MAX_HISTORY = 256 * 1024;
    while (session.rawHistoryBytes > MAX_HISTORY && session.rawHistory.length > 1) {
      const removed = session.rawHistory.shift();
      session.rawHistoryBytes -= removed.length;
    }
  }

  _createPrintStream(sessionId, getSession) {
    return new PrintCaptureStream({
      encoding: getSession().encoding,
      onDisplayBytes: (buf) => {
        const s = getSession();
        this._appendRawHistory(s, buf);
        const text = this._decodeChunk(s, buf);
        if (text) {
          this._writeLog(s, text);
          this.onData(sessionId, text);
          this._handleTelnetAutoLogin(s, text);
        }
      },
      onPrintComplete: (rawBuffer) => {
        const s = getSession();
        const printCfg = this.getPrintSettings();
        this._debug('INFO', 'print', `[${sessionId}] 捕获到透传打印任务`, {
          mode: printCfg?.mode || 'file',
          bytes: rawBuffer.length,
        });
        Promise.resolve()
          .then(() => {
            if (this.printJobHandler) {
              return this.printJobHandler(rawBuffer, s.encoding, printCfg);
            }
            return saveCapturedPrintJob(rawBuffer, s.encoding, printCfg);
          })
          .then((result) => {
            if (this.onPrintSaved) {
              this.onPrintSaved(sessionId, result);
            }
          })
          .catch((err) => {
            this._debug('ERROR', 'print', `[${sessionId}] 打印输出失败：${err.message}`);
            this.onError(sessionId, `打印输出失败：${err.message}`);
          });
      },
    });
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
      encoding: cfg.encoding,
      decoder: iconv.getDecoder(cfg.encoding),
      rawHistory: [],
      rawHistoryBytes: 0,
      printStream: null,
      conn,
      stream: null,
      logStream: null,
      closed: false,
    };
    session.printStream = this._createPrintStream(sessionId, () => session);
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
            const printCfg = this.getPrintSettings();
            if (printCfg && printCfg.enabled === false) {
              this._appendRawHistory(session, chunk);
              const text = this._decodeChunk(session, chunk);
              if (text) {
                this._writeLog(session, text);
                this.onData(sessionId, text);
              }
            } else {
              session.printStream.push(chunk);
            }
          });

          stream.stderr.on('data', (chunk) => {
            const text = this._decodeChunk(session, chunk);
            if (text) {
              this._writeLog(session, text);
              this.onData(sessionId, text);
            }
          });

          stream.on('close', () => {
            session.printStream.flush();
            const tail = session.decoder.end();
            if (tail) {
              this._writeLog(session, tail);
              this.onData(sessionId, tail);
            }
            this.onStatus(sessionId, 'disconnected', 'SSH 会话已关闭');
            this.disconnect(sessionId);
          });
        }
      );
    });

    conn.on('error', (err) => {
      this._debug('ERROR', 'ssh', `[${sessionId}] SSH 错误 (${err.level || err.code || 'unknown'}): ${err.message}`);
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

  _handleTelnetAutoLogin(session, chunkText) {
    const al = session.autoLoginState;
    if (!al || al.stage === 'done' || session.closed) return;
    if (Date.now() > al.expiresAt) {
      al.stage = 'done';
      return;
    }

    // 剥离 ANSI 转义序列以便准确识别 login: / Password: 提示
    const plain = String(chunkText).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
    al.tail = (al.tail + plain).slice(-300);

    if (al.stage === 'wait-user') {
      if (/(?:login|username|user\s*name|user|帳號|賬號|用戶名)\s*[:：]\s*$/i.test(al.tail)) {
        al.tail = '';
        this._debug('NET', 'telnet', `[${session.id}] 自动登录检测到账号提示符`);
        if (al.username) {
          al.stage = al.password ? 'wait-pass' : 'wait-script';
          setTimeout(() => {
            if (!session.closed && session.socket && !session.socket.destroyed) {
              session.socket.write(this._encodeInput(session, `${al.username}\r`));
            }
          }, 80);
          if (!al.password && al.script) {
            this._scheduleAutoLoginScript(session);
          } else if (!al.password) {
            al.stage = 'done';
          }
          return;
        }
        al.stage = al.password ? 'wait-pass' : 'done';
      }
    }

    if (al.stage === 'wait-pass') {
      if (/(?:password|pass\s*word|passwd|密碼)\s*[:：]\s*$/i.test(al.tail)) {
        al.tail = '';
        this._debug('NET', 'telnet', `[${session.id}] 自动登录检测到密码提示符`);
        al.stage = al.script ? 'wait-script' : 'done';
        setTimeout(() => {
          if (!session.closed && session.socket && !session.socket.destroyed) {
            session.socket.write(this._encodeInput(session, `${al.password}\r`));
            if (al.script) {
              this._scheduleAutoLoginScript(session);
            }
          }
        }, 80);
      }
    }
  }

  _scheduleAutoLoginScript(session) {
    const al = session.autoLoginState;
    if (!al || !al.script || al.scriptScheduled) return;
    al.scriptScheduled = true;
    setTimeout(() => {
      al.stage = 'done';
      if (!session.closed && session.socket && !session.socket.destroyed) {
        session.socket.write(this._encodeInput(session, expandMacroCommand(al.script)));
      }
    }, 800);
  }

  _connectTelnet(sessionId, cfg) {
    const socket = new net.Socket();
    const enableAutoLogin = cfg.autoLogin !== false && Boolean(cfg.username || cfg.password || cfg.autoLoginScript);
    const initialStage = cfg.username ? 'wait-user' : cfg.password ? 'wait-pass' : cfg.autoLoginScript ? 'wait-script' : 'done';
    const session = {
      id: sessionId,
      protocol: 'telnet',
      host: cfg.host,
      port: cfg.port || 23,
      cols: cfg.cols,
      rows: cfg.rows,
      termType: cfg.termType,
      encoding: cfg.encoding,
      decoder: iconv.getDecoder(cfg.encoding),
      rawHistory: [],
      rawHistoryBytes: 0,
      printStream: null,
      autoLoginState: enableAutoLogin
        ? {
            stage: initialStage,
            username: cfg.username || '',
            password: cfg.password || '',
            script: cfg.autoLoginScript || '',
            tail: '',
            scriptScheduled: false,
            expiresAt: Date.now() + 30000,
          }
        : null,
      socket,
      keepaliveTimer: null,
      keepaliveTicks: 0,
      connectedAt: null,
      logStream: null,
      closed: false,
      manualDisconnect: false,
    };
    session.printStream = this._createPrintStream(sessionId, () => session);
    this.sessions.set(sessionId, session);
    this.onStatus(sessionId, 'connecting', `正在连接 Telnet ${cfg.host}:${session.port}...`);

    socket.setTimeout(15000);
    socket.setKeepAlive(true, 30000);

    socket.connect(session.port, cfg.host, () => {
      socket.setTimeout(0);
      session.connectedAt = Date.now();
      const keepaliveMs = Math.max(50, Number(cfg.keepaliveMs) || 30000);
      session.keepaliveTimer = setInterval(() => {
        if (!session.closed && session.socket && !session.socket.destroyed) {
          session.keepaliveTicks += 1;
          // 发送 RFC 854 标准 Telnet IAC NOP (0xFF 0xF1) 心跳保活，防止防火墙/路由器回收空闲连接
          session.socket.write(Buffer.from([TELNET.IAC, TELNET.NOP]));
          // 若显式启用 AYT（每 4 个周期发送一次 IAC AYT 探测 telnetd，避免干扰部分旧主机画面）
          if (cfg.keepaliveAyt && session.keepaliveTicks % 4 === 0) {
            session.socket.write(Buffer.from([TELNET.IAC, TELNET.AYT]));
          }
        }
      }, keepaliveMs);
      if (typeof session.keepaliveTimer.unref === 'function') {
        session.keepaliveTimer.unref();
      }
      this._debug('NET', 'telnet', `[${sessionId}] TCP 连接已建立 ${cfg.host}:${session.port}（已开启 30s KeepAlive + IAC NOP 心跳保活）`);
      this.onStatus(
        sessionId,
        'connected',
        `已连接 Telnet (${cfg.host}:${session.port} · ${session.encoding.toUpperCase()} · 明文协议)`
      );
      if (session.autoLoginState && session.autoLoginState.stage === 'wait-script') {
        this._scheduleAutoLoginScript(session);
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
        const printCfg = this.getPrintSettings();
        if (printCfg && printCfg.enabled === false) {
          this._appendRawHistory(session, output);
          const text = this._decodeChunk(session, output);
          if (text) {
            this._writeLog(session, text);
            this.onData(sessionId, text);
            this._handleTelnetAutoLogin(session, text);
          }
        } else {
          session.printStream.push(output);
        }
      }
    });

    socket.on('timeout', () => {
      this._debug('ERROR', 'telnet', `[${sessionId}] Telnet 连接超时（15 秒无响应）`);
      this.onError(sessionId, 'Telnet 连接超时（15 秒无响应）');
      this.disconnect(sessionId);
    });

    socket.on('error', (err) => {
      this._debug('ERROR', 'telnet', `[${sessionId}] Telnet 错误 (${err.code || 'unknown'}): ${err.message}`);
      this.onError(sessionId, `Telnet 连接错误：${err.message}`);
      this.onStatus(sessionId, 'disconnected', `连接失败：${err.message}`);
      this.disconnect(sessionId);
    });

    socket.on('close', (hadError) => {
      if (!session.closed) {
        const elapsedSec = session.connectedAt
          ? Math.round((Date.now() - session.connectedAt) / 1000)
          : 0;
        this._debug('WARN', 'telnet', `[${sessionId}] 连接已关闭（hadError=${Boolean(hadError)}，持续 ${elapsedSec}s）`);
        session.printStream.flush();
        const tail = session.decoder.end();
        if (tail) {
          this._writeLog(session, tail);
          this.onData(sessionId, tail);
        }
        this.onStatus(sessionId, 'disconnected', 'Telnet 连接已断开');
        this.disconnect(sessionId);
      }
    });
  }

  write(sessionId, data) {
    const session = this.sessions.get(sessionId);
    if (!session || session.closed) return false;
    const buf = this._encodeInput(session, data);
    if (session.protocol === 'ssh' && session.stream) {
      session.stream.write(buf);
      return true;
    }
    if (session.protocol === 'telnet' && session.socket && !session.socket.destroyed) {
      session.socket.write(buf);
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
    if (session.keepaliveTimer) {
      clearInterval(session.keepaliveTimer);
      session.keepaliveTimer = null;
    }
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
  normalizeEncoding,
  SUPPORTED_ENCODINGS,
  TELNET,
};
