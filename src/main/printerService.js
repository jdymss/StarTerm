'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const iconv = require('iconv-lite');
const { saveCapturedPrintJob } = require('./printCapture');

/**
 * 统一打印输出服务
 * 支持：
 * 1. 导出到文件（保留原有 PN300 ERP.xls / ~PN????.TMP 透传导出）
 * 2. 本地系统打印机（Windows / macOS / Linux，支持文本排版打印 & RAW 原始指令直通）
 * 3. 网络打印机直连（RAW Socket 9100 / LPR-LPD RFC 1179 515，无需提前安装本机驱动）
 */

function encodePrintBuffer(rawBuffer, sessionEncoding, transcode, appendFormFeed = false) {
  const mode = transcode || 'raw';
  let out;
  if (mode === 'raw') {
    out = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(String(rawBuffer || ''), 'utf8');
  } else {
    const decoded = Buffer.isBuffer(rawBuffer)
      ? sessionEncoding === 'utf8'
        ? rawBuffer.toString('utf8')
        : iconv.decode(rawBuffer, sessionEncoding || 'utf8')
      : String(rawBuffer || '');
    if (mode === 'utf8-bom') {
      out = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(decoded, 'utf8')]);
    } else if (mode === 'big5') {
      out = iconv.encode(decoded, 'big5');
    } else if (mode === 'gbk') {
      out = iconv.encode(decoded, 'gbk');
    } else {
      out = Buffer.from(decoded, 'utf8');
    }
  }
  if (appendFormFeed && (out.length === 0 || out[out.length - 1] !== 0x0c)) {
    out = Buffer.concat([out, Buffer.from([0x0c])]);
  }
  return out;
}

function decodeBufferForTextPrint(rawBuffer, sessionEncoding) {
  if (!Buffer.isBuffer(rawBuffer)) {
    return String(rawBuffer || '');
  }
  if (!sessionEncoding || sessionEncoding === 'utf8') {
    return rawBuffer.toString('utf8');
  }
  return iconv.decode(rawBuffer, sessionEncoding);
}

/**
 * 清理终端 ANSI 转义控制码，保留换行、制表与换页符 (\f)
 */
function stripAnsiForPrint(text) {
  return String(text || '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b[()#][0-9A-Za-z]/g, '')
    .replace(/\x9b[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatPrintableHtml(text, { orientation = 'auto', title = 'StarTerm 打印作业' } = {}) {
  const cleaned = stripAnsiForPrint(text);
  const pages = cleaned.split('\f');
  let maxLineWidth = 0;
  for (const line of cleaned.split('\n')) {
    // 粗略估算东亚宽字符显示列宽
    let w = 0;
    for (const ch of line) {
      w += ch.charCodeAt(0) > 0x7f ? 2 : 1;
    }
    if (w > maxLineWidth) maxLineWidth = w;
  }
  const effectiveOrientation =
    orientation === 'landscape' || (orientation === 'auto' && maxLineWidth > 95)
      ? 'landscape'
      : 'portrait';
  const fontSizePt = maxLineWidth > 120 ? 7.5 : maxLineWidth > 95 ? 8.5 : 10;

  const pageBlocks = pages
    .map((pageText, idx) => {
      const cls = idx > 0 ? 'page page-break' : 'page';
      return `<pre class="${cls}">${escapeHtml(pageText)}</pre>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(title)}</title>
<style>
  @page { size: ${effectiveOrientation}; margin: 10mm; }
  body { margin: 0; padding: 0; background: #fff; color: #000; }
  .page {
    margin: 0;
    padding: 0;
    font-family: Consolas, "NSimSun", "MingLiU", "SimSun", "Courier New", monospace;
    font-size: ${fontSizePt}pt;
    line-height: 1.25;
    white-space: pre;
  }
  .page-break { page-break-before: always; }
</style>
</head>
<body>${pageBlocks}</body>
</html>`;
}

function validateNetworkPrinterConfig(cfg = {}) {
  const host = String(cfg.networkHost || '').trim();
  if (!host) {
    throw new Error('请填写网络打印机 IP 地址或主机名');
  }
  if (/[\s\r\n\x00]/.test(host)) {
    throw new Error('网络打印机地址包含非法字符');
  }
  const protocol = cfg.networkProtocol === 'lpr515' ? 'lpr515' : 'raw9100';
  const defaultPort = protocol === 'lpr515' ? 515 : 9100;
  const port = Number(cfg.networkPort) || defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`网络打印机端口无效：${cfg.networkPort}（需在 1–65535 之间）`);
  }
  const queue = String(cfg.lprQueue || 'lp').trim() || 'lp';
  if (/[\r\n\x00]/.test(queue) || queue.length > 64) {
    throw new Error('LPR 打印队列名包含非法字符或过长');
  }
  const timeoutMs = Math.min(30000, Math.max(2000, Number(cfg.networkTimeoutMs) || 8000));
  return { host, protocol, port, queue, timeoutMs };
}

/**
 * 通过 TCP RAW Socket（经典 JetDirect 9100 端口）直连网络打印机
 */
function sendRawSocketPrint(dataBuffer, cfg) {
  const { host, port, timeoutMs } = validateNetworkPrinterConfig({ ...cfg, networkProtocol: 'raw9100' });
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (err, info) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch (_) {}
      if (err) reject(err);
      else resolve(info);
    };

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => done(new Error(`连接网络打印机 ${host}:${port} 超时（${timeoutMs}ms）`)));
    socket.on('error', (err) => done(new Error(`网络打印机 ${host}:${port} 连接失败：${err.message}`)));
    socket.connect(port, host, () => {
      socket.end(dataBuffer, () => {
        done(null, {
          target: 'network',
          protocol: 'raw9100',
          destination: `${host}:${port}`,
          bytes: dataBuffer.length,
        });
      });
    });
  });
}

function buildLprControlFile(hostName, userName, dataFileName, jobName) {
  const safeHost = String(hostName || 'starterm').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 31) || 'starterm';
  const safeUser = String(userName || 'starterm').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 31) || 'starterm';
  const safeJob = String(jobName || 'StarTerm Job').replace(/[\r\n]/g, ' ').slice(0, 99);
  return Buffer.from(
    `H${safeHost}\nP${safeUser}\nJ${safeJob}\nl${dataFileName}\nU${dataFileName}\nN${safeJob}\n`,
    'ascii'
  );
}

/**
 * 通过 RFC 1179 LPR/LPD（515 端口）直连网络打印服务器
 */
function sendLprPrint(dataBuffer, cfg) {
  const { host, port, queue, timeoutMs } = validateNetworkPrinterConfig({ ...cfg, networkProtocol: 'lpr515' });
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    const jobNum = String(Math.floor(Math.random() * 900) + 100);
    const localHost = os.hostname().slice(0, 31) || 'starterm';
    const controlName = `cfA${jobNum}${localHost}`;
    const dataName = `dfA${jobNum}${localHost}`;
    const controlBuf = buildLprControlFile(localHost, 'starterm', dataName, cfg.jobName || 'StarTerm');

    // step: 0=wait queue ACK, 1=wait cf hdr ACK, 2=wait cf body ACK, 3=wait df hdr ACK, 4=wait df body ACK
    let step = 0;
    let settled = false;
    const finish = (err, info) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch (_) {}
      if (err) reject(err);
      else resolve(info);
    };

    const advance = () => {
      if (step === 0) {
        step = 1;
        socket.write(Buffer.from(`\x02${controlBuf.length} ${controlName}\n`, 'ascii'));
      } else if (step === 1) {
        step = 2;
        socket.write(Buffer.concat([controlBuf, Buffer.from([0x00])]));
      } else if (step === 2) {
        step = 3;
        socket.write(Buffer.from(`\x03${dataBuffer.length} ${dataName}\n`, 'ascii'));
      } else if (step === 3) {
        step = 4;
        socket.write(Buffer.concat([dataBuffer, Buffer.from([0x00])]));
      } else if (step === 4) {
        finish(null, {
          target: 'network',
          protocol: 'lpr515',
          destination: `${host}:${port}/${queue}`,
          bytes: dataBuffer.length,
        });
      }
    };

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish(new Error(`LPR 打印机 ${host}:${port} 响应超时（${timeoutMs}ms）`)));
    socket.on('error', (err) => finish(new Error(`LPR 打印机 ${host}:${port} 连接失败：${err.message}`)));
    socket.on('data', (chunk) => {
      for (const byte of chunk) {
        if (byte !== 0x00) {
          finish(new Error(`LPR 打印机拒绝任务（队列 ${queue}，响应码 0x${byte.toString(16)}）`));
          return;
        }
        advance();
        if (settled) return;
      }
    });

    socket.connect(port, host, () => {
      socket.write(Buffer.from(`\x02${queue}\n`, 'ascii'));
    });
  });
}

/**
 * 将原始字节直接投递到本地或共享打印机队列（RAW Spool）
 * Windows 使用内置 winspool.drv P/Invoke（无需第三方 native 模块）
 * Linux / macOS 使用 lp -o raw
 */
function sendRawLocalSpool(dataBuffer, printerName) {
  const safeName = String(printerName || '').trim();
  if (!safeName) {
    return Promise.reject(new Error('请先选择目标本地打印机'));
  }
  const tmpFile = path.join(os.tmpdir(), `starterm_raw_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.prn`);
  fs.writeFileSync(tmpFile, dataBuffer);

  const cleanup = () => {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch (_) {}
  };

  if (process.platform === 'win32') {
    const psScript = [
      '$ErrorActionPreference = "Stop"',
      '$code = @"',
      'using System;',
      'using System.IO;',
      'using System.Runtime.InteropServices;',
      'public class StarTermRawPrint {',
      '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
      '  public class DOCINFOA {',
      '    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;',
      '    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;',
      '    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;',
      '  }',
      '  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]',
      '  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);',
      '  [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true)]',
      '  public static extern bool ClosePrinter(IntPtr hPrinter);',
      '  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]',
      '  public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);',
      '  [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true)]',
      '  public static extern bool EndDocPrinter(IntPtr hPrinter);',
      '  [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true)]',
      '  public static extern bool StartPagePrinter(IntPtr hPrinter);',
      '  [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true)]',
      '  public static extern bool EndPagePrinter(IntPtr hPrinter);',
      '  [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true)]',
      '  public static extern bool WritePrinter(IntPtr hPrinter, byte[] pBytes, Int32 dwCount, out Int32 dwWritten);',
      '  public static void SendFile(string printer, string filePath) {',
      '    byte[] bytes = File.ReadAllBytes(filePath);',
      '    IntPtr hPrinter;',
      '    if (!OpenPrinter(printer, out hPrinter, IntPtr.Zero)) throw new Exception("无法打开打印机：" + printer);',
      '    try {',
      '      DOCINFOA di = new DOCINFOA { pDocName = "StarTerm RAW", pDataType = "RAW" };',
      '      if (!StartDocPrinter(hPrinter, 1, di)) throw new Exception("StartDocPrinter 失败");',
      '      try {',
      '        StartPagePrinter(hPrinter);',
      '        int written;',
      '        if (!WritePrinter(hPrinter, bytes, bytes.Length, out written)) throw new Exception("WritePrinter 失败");',
      '        EndPagePrinter(hPrinter);',
      '      } finally { EndDocPrinter(hPrinter); }',
      '    } finally { ClosePrinter(hPrinter); }',
      '  }',
      '}',
      '"@',
      'Add-Type -TypeDefinition $code',
      '[StarTermRawPrint]::SendFile($env:STARTERM_PRINTER, $env:STARTERM_FILE)',
    ].join('\n');

    return new Promise((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        {
          shell: false,
          env: { ...process.env, STARTERM_PRINTER: safeName, STARTERM_FILE: tmpFile },
          timeout: 20000,
        },
        (err, stdout, stderr) => {
          cleanup();
          if (err) {
            reject(new Error(`Windows RAW 打印失败：${(stderr || err.message || '').trim()}`));
          } else {
            resolve({
              target: 'local',
              protocol: 'raw-spool',
              destination: safeName,
              bytes: dataBuffer.length,
            });
          }
        }
      );
    });
  }

  return new Promise((resolve, reject) => {
    execFile('lp', ['-d', safeName, '-o', 'raw', tmpFile], { shell: false, timeout: 15000 }, (err, stdout, stderr) => {
      cleanup();
      if (err) {
        reject(new Error(`系统 RAW 打印失败：${(stderr || err.message || '').trim()}`));
      } else {
        resolve({
          target: 'local',
          protocol: 'raw-spool',
          destination: safeName,
          bytes: dataBuffer.length,
        });
      }
    });
  });
}

async function dispatchPrintJob(rawBuffer, sessionEncoding, printSettings = {}, context = {}) {
  const mode = printSettings.mode || 'file';
  if (mode === 'file') {
    const fileRes = saveCapturedPrintJob(rawBuffer, sessionEncoding, printSettings);
    return { target: 'file', destination: fileRes.filePath, ...fileRes };
  }

  if (mode === 'network') {
    const encoded = encodePrintBuffer(
      rawBuffer,
      sessionEncoding,
      printSettings.transcode || 'raw',
      printSettings.appendFormFeed !== false
    );
    if (printSettings.networkProtocol === 'lpr515') {
      return sendLprPrint(encoded, printSettings);
    }
    return sendRawSocketPrint(encoded, printSettings);
  }

  if (mode === 'local') {
    const localMode = printSettings.localMode === 'raw' ? 'raw' : 'text';
    if (localMode === 'raw') {
      const encoded = encodePrintBuffer(
        rawBuffer,
        sessionEncoding,
        printSettings.transcode || 'raw',
        Boolean(printSettings.appendFormFeed)
      );
      return sendRawLocalSpool(encoded, printSettings.localPrinter);
    }

    if (typeof context.printTextFn !== 'function') {
      throw new Error('当前环境不支持系统文本排版打印');
    }
    const text = decodeBufferForTextPrint(rawBuffer, sessionEncoding);
    return context.printTextFn({
      text,
      deviceName: printSettings.localPrinter || '',
      orientation: printSettings.orientation || 'auto',
      silent: printSettings.silent !== false,
      title: printSettings.jobName || 'StarTerm 打印作业',
    });
  }

  throw new Error(`未知打印目标模式：${mode}`);
}

module.exports = {
  encodePrintBuffer,
  decodeBufferForTextPrint,
  stripAnsiForPrint,
  formatPrintableHtml,
  validateNetworkPrinterConfig,
  sendRawSocketPrint,
  sendLprPrint,
  sendRawLocalSpool,
  buildLprControlFile,
  dispatchPrintJob,
};
