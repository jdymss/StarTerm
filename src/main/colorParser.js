'use strict';

/**
 * NetTerm COLOR.INI 配色解析与内置经典配色模块
 * 参考原版 NetTerm 5.4.0.2 的 COLOR.INI 16 色 ANSI 调色板格式
 */

const DEFAULT_SCHEMES = {
  'NetTerm Ansi (经典黑底)': {
    name: 'NetTerm Ansi (经典黑底)',
    background: '#000000',
    foreground: '#c0c0c0',
    cursor: '#ffffff',
    selectionBackground: '#000080',
    black: '#000000',
    red: '#800000',
    green: '#008000',
    yellow: '#808000',
    blue: '#000080',
    magenta: '#800080',
    cyan: '#008080',
    white: '#c0c0c0',
    brightBlack: '#808080',
    brightRed: '#ff0000',
    brightGreen: '#00ff00',
    brightYellow: '#ffff00',
    brightBlue: '#0000ff',
    brightMagenta: '#ff00ff',
    brightCyan: '#00ffff',
    brightWhite: '#ffffff',
  },
  'TCP-Pro 青底绿字 (ERP)': {
    name: 'TCP-Pro 青底绿字 (ERP)',
    background: '#008080',
    foreground: '#00ff00',
    cursor: '#ffffff',
    selectionBackground: '#000080',
    black: '#000000',
    red: '#800000',
    green: '#00ff00',
    yellow: '#ffff00',
    blue: '#000080',
    magenta: '#800080',
    cyan: '#00ffff',
    white: '#c0c0c0',
    brightBlack: '#808080',
    brightRed: '#ff4444',
    brightGreen: '#00ff00',
    brightYellow: '#ffff00',
    brightBlue: '#5599ff',
    brightMagenta: '#ff55ff',
    brightCyan: '#00ffff',
    brightWhite: '#ffffff',
  },
  'AQUARIUM (水族馆蓝)': {
    name: 'AQUARIUM (水族馆蓝)',
    background: '#002838',
    foreground: '#efefef',
    cursor: '#00ffff',
    selectionBackground: '#005580',
    black: '#282828',
    red: '#ff0000',
    green: '#00be78',
    yellow: '#ffff55',
    blue: '#0000a6',
    magenta: '#be66ff',
    cyan: '#00bebe',
    white: '#efefef',
    brightBlack: '#557788',
    brightRed: '#ff5555',
    brightGreen: '#55ff99',
    brightYellow: '#ffff99',
    brightBlue: '#55c2fb',
    brightMagenta: '#ff88ff',
    brightCyan: '#66ffff',
    brightWhite: '#ffffff',
  },
  'ANSI 复古灰黑': {
    name: 'ANSI 复古灰黑',
    background: '#282828',
    foreground: '#cad2aa',
    cursor: '#fbfb55',
    selectionBackground: '#618282',
    black: '#282828',
    red: '#aa0000',
    green: '#187565',
    yellow: '#c6dfa2',
    blue: '#61518e',
    magenta: '#8669b2',
    cyan: '#618282',
    white: '#cad2aa',
    brightBlack: '#757d82',
    brightRed: '#ff4444',
    brightGreen: '#a2e7a2',
    brightYellow: '#fbfb55',
    brightBlue: '#79aaba',
    brightMagenta: '#d099ff',
    brightCyan: '#a6d2d2',
    brightWhite: '#ebefeb',
  },
  '现代深邃暗夜': {
    name: '现代深邃暗夜',
    background: '#0f172a',
    foreground: '#e2e8f0',
    cursor: '#38bdf8',
    selectionBackground: '#1e3a5f',
    black: '#1e293b',
    red: '#ef4444',
    green: '#22c55e',
    yellow: '#eab308',
    blue: '#3b82f6',
    magenta: '#a855f7',
    cyan: '#06b6d4',
    white: '#cbd5e1',
    brightBlack: '#64748b',
    brightRed: '#f87171',
    brightGreen: '#4ade80',
    brightYellow: '#facc15',
    brightBlue: '#60a5fa',
    brightMagenta: '#c084fc',
    brightCyan: '#22d3ee',
    brightWhite: '#f8fafc',
  },
};

function rgbToHex(rgbText) {
  const parts = String(rgbText)
    .split(',')
    .map((v) => Number.parseInt(v.trim(), 10));
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return null;
  }
  return (
    '#' +
    parts
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  );
}

/**
 * 解析 NetTerm COLOR.INI 文件文本为 xterm.js 主题字典
 * @param {string} iniContent
 * @returns {Record<string, object>}
 */
function parseColorIni(iniContent) {
  const result = {};
  if (!iniContent || typeof iniContent !== 'string') {
    return result;
  }

  let currentSection = null;
  const rawSections = {};

  for (const rawLine of iniContent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) {
      continue;
    }
    const sectionMatch = line.match(/^\[(.+)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      if (!rawSections[currentSection]) {
        rawSections[currentSection] = {};
      }
      continue;
    }
    if (!currentSection) {
      continue;
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx > 0) {
      const key = line.slice(0, eqIdx).trim();
      const val = line.slice(eqIdx + 1).trim();
      rawSections[currentSection][key] = val;
    }
  }

  for (const [sectionName, kv] of Object.entries(rawSections)) {
    if (sectionName === 'LABELS' || sectionName === 'MAPPING') {
      continue;
    }
    const colors = [];
    for (let i = 0; i < 16; i += 1) {
      const hex = rgbToHex(kv[`AnsiColor${i}`]);
      if (hex) {
        colors[i] = hex;
      }
    }
    if (colors.filter(Boolean).length >= 8) {
      const c = (idx, fallback) => colors[idx] || fallback;
      // NetTerm ANSI 顺序：0黑 1蓝 2绿 3青 4红 5洋红 6棕/黄 7浅灰；8-15为高亮
      result[sectionName] = {
        name: sectionName,
        background: c(0, '#000000'),
        foreground: c(7, '#c0c0c0'),
        cursor: c(15, '#ffffff'),
        selectionBackground: c(1, '#000080'),
        black: c(0, '#000000'),
        blue: c(1, '#000080'),
        green: c(2, '#008000'),
        cyan: c(3, '#008080'),
        red: c(4, '#800000'),
        magenta: c(5, '#800080'),
        yellow: c(6, '#808000'),
        white: c(7, '#c0c0c0'),
        brightBlack: c(8, '#808080'),
        brightBlue: c(9, '#0000ff'),
        brightGreen: c(10, '#00ff00'),
        brightCyan: c(11, '#00ffff'),
        brightRed: c(12, '#ff0000'),
        brightMagenta: c(13, '#ff00ff'),
        brightYellow: c(14, '#ffff00'),
        brightWhite: c(15, '#ffffff'),
      };
    }
  }

  return result;
}

module.exports = {
  DEFAULT_SCHEMES,
  parseColorIni,
  rgbToHex,
};
