'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const iconv = require('iconv-lite');

/**
 * VT100/VT200 旁路打印（Media Copy / Pass-Through Printing）流式解析与写盘模块
 * 参考 TCP-Pro PN300：
 * - 开启控制码：ESC [ 5 i (\x1b[5i) 或 8-bit CSI \x9b 5 i（避开双字节汉字内部）
 * - 结束控制码：ESC [ 4 i (\x1b[4i) 或 8-bit CSI \x9b 4 i
 */

const SEQ_ON_7 = Buffer.from('\x1b[5i', 'ascii');
const SEQ_OFF_7 = Buffer.from('\x1b[4i', 'ascii');
const SEQ_ON_8 = Buffer.from('\x9b5i', 'latin1');
const SEQ_OFF_8 = Buffer.from('\x9b4i', 'latin1');

class PrintCaptureStream {
  constructor({ encoding = 'utf8', onDisplayBytes, onPrintComplete }) {
    this.encoding = encoding;
    this.onDisplayBytes = onDisplayBytes;
    this.onPrintComplete = onPrintComplete;
    this.capturing = false;
    this.pending = Buffer.alloc(0);
    this.printChunks = [];
  }

  setEncoding(encoding) {
    this.encoding = encoding;
  }

  /**
   * 判断一个双字节编码（big5/gbk/gb18030）流中指定索引是否处于独立单字节边界（非前导汉字的第二字节）
   */
  _isDoubleByteCharBoundary(buf, idx) {
    const enc = String(this.encoding || 'utf8').toLowerCase();
    if (enc !== 'big5' && enc !== 'gbk' && enc !== 'gb18030') {
      return true;
    }
    let i = 0;
    while (i < idx) {
      const b = buf[i];
      if (b >= 0x81 && b <= 0xfe) {
        i += 2;
      } else {
        i += 1;
      }
    }
    return i === idx;
  }

  _findNextControl(buf, startIdx) {
    const candidates = [
      { seq: SEQ_ON_7, type: 'on' },
      { seq: SEQ_OFF_7, type: 'off' },
      { seq: SEQ_ON_8, type: 'on', check8: true },
      { seq: SEQ_OFF_8, type: 'off', check8: true },
    ];

    let best = null;
    for (const c of candidates) {
      let searchFrom = startIdx;
      while (searchFrom < buf.length) {
        const pos = buf.indexOf(c.seq, searchFrom);
        if (pos === -1) break;
        if (c.check8 && !this._isDoubleByteCharBoundary(buf, pos)) {
          searchFrom = pos + 1;
          continue;
        }
        if (!best || pos < best.pos) {
          best = { pos, len: c.seq.length, type: c.type };
        }
        break;
      }
    }
    return best;
  }

  _tailOverlapLength(buf) {
    const prefixes = [
      Buffer.from('\x1b[5', 'ascii'),
      Buffer.from('\x1b[4', 'ascii'),
      Buffer.from('\x1b[', 'ascii'),
      Buffer.from('\x1b', 'ascii'),
      Buffer.from('\x9b5', 'latin1'),
      Buffer.from('\x9b4', 'latin1'),
      Buffer.from('\x9b', 'latin1'),
    ];
    for (const pre of prefixes) {
      if (buf.length >= pre.length && buf.subarray(buf.length - pre.length).equals(pre)) {
        if (pre[0] === 0x9b && !this._isDoubleByteCharBoundary(buf, buf.length - pre.length)) {
          continue;
        }
        return pre.length;
      }
    }
    return 0;
  }

  push(chunk) {
    if (!chunk || chunk.length === 0) return;
    const data = this.pending.length > 0 ? Buffer.concat([this.pending, chunk]) : chunk;
    this.pending = Buffer.alloc(0);

    let cursor = 0;
    while (cursor < data.length) {
      const hit = this._findNextControl(data, cursor);
      if (!hit) {
        const tailLen = this._tailOverlapLength(data.subarray(cursor));
        const safeEnd = data.length - tailLen;
        if (safeEnd > cursor) {
          this._emitSegment(data.subarray(cursor, safeEnd));
        }
        if (tailLen > 0) {
          this.pending = Buffer.from(data.subarray(safeEnd));
        }
        break;
      }

      if (hit.pos > cursor) {
        this._emitSegment(data.subarray(cursor, hit.pos));
      }

      if (hit.type === 'on' && !this.capturing) {
        this.capturing = true;
        this.printChunks = [];
      } else if (hit.type === 'off' && this.capturing) {
        this.capturing = false;
        const payload = Buffer.concat(this.printChunks);
        this.printChunks = [];
        if (this.onPrintComplete) {
          this.onPrintComplete(payload);
        }
      }

      cursor = hit.pos + hit.len;
    }
  }

  _emitSegment(buf) {
    if (!buf || buf.length === 0) return;
    if (this.capturing) {
      this.printChunks.push(Buffer.from(buf));
    } else if (this.onDisplayBytes) {
      this.onDisplayBytes(buf);
    }
  }

  flush() {
    if (this.pending.length > 0) {
      this._emitSegment(this.pending);
      this.pending = Buffer.alloc(0);
    }
    if (this.capturing && this.printChunks.length > 0) {
      const payload = Buffer.concat(this.printChunks);
      this.printChunks = [];
      this.capturing = false;
      if (this.onPrintComplete) {
        this.onPrintComplete(payload);
      }
    }
  }
}

/**
 * 将捕获到的打印原始字节按照 PN300《设定打印到文件》配置转码并写入磁盘
 */
function saveCapturedPrintJob(rawBuffer, sessionEncoding, printSettings) {
  const cfg = printSettings || {};
  const transcode = cfg.transcode || 'raw';
  const targetMode = cfg.targetMode || 'file';

  let outBuffer;
  if (transcode === 'raw') {
    outBuffer = rawBuffer;
  } else {
    const decoded =
      sessionEncoding === 'utf8'
        ? rawBuffer.toString('utf8')
        : iconv.decode(rawBuffer, sessionEncoding || 'utf8');
    if (transcode === 'utf8-bom') {
      outBuffer = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(decoded, 'utf8')]);
    } else if (transcode === 'big5') {
      outBuffer = iconv.encode(decoded, 'big5');
    } else if (transcode === 'gbk') {
      outBuffer = iconv.encode(decoded, 'gbk');
    } else {
      outBuffer = Buffer.from(decoded, 'utf8');
    }
  }

  let filePath;
  if (targetMode === 'temp' || !cfg.filePath || !String(cfg.filePath).trim()) {
    const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
    filePath = path.join(os.tmpdir(), `~PN${rand}.TMP`);
  } else {
    filePath = String(cfg.filePath).trim();
    const dir = path.dirname(filePath);
    if (dir && !fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  fs.writeFileSync(filePath, outBuffer);
  return {
    filePath,
    bytes: outBuffer.length,
    afterSave: cfg.afterSave || 'notify',
    launchProgram: cfg.launchProgram || '',
  };
}

module.exports = {
  PrintCaptureStream,
  saveCapturedPrintJob,
};
