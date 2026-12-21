'use strict';

/**
 * TCP-Pro《属性展现方式》ANSI SGR 流式改写引擎
 * 支持 8 组文字属性组合（无属性 / U / R / R+U / H / H+U / H+R / H+R+U）自定义前景/背景色，
 * 以及 3 个经典兼容开关：
 * - ignoreDim: 忽略 Esc[2m（Hidden / 暗淡）
 * - resetToDefaults: Esc[0m 同时还原前景与背景颜色为默认值
 * - ignoreGridColors: 忽略 Esc[38/39/48/49m（画边框 Grid Line 常用）
 */

const ATTR_COLOR_PRESETS = [
  { code: '00', label: '00 黑色', hex: '#000000' },
  { code: '01', label: '01 暗红', hex: '#800000' },
  { code: '02', label: '02 绿色', hex: '#008000' },
  { code: '03', label: '03 暗黄', hex: '#808000' },
  { code: '04', label: '04 深蓝', hex: '#000080' },
  { code: '05', label: '05 暗紫', hex: '#800080' },
  { code: '06', label: '06 青色', hex: '#008080' },
  { code: '07', label: '07 浅灰', hex: '#c0c0c0' },
  { code: '30', label: '30 亮黑(灰)', hex: '#808080' },
  { code: '31', label: '31 亮红', hex: '#ff0000' },
  { code: '32', label: '32 亮绿', hex: '#00ff00' },
  { code: '33', label: '33 亮黄', hex: '#ffff00' },
  { code: '34', label: '34 亮蓝', hex: '#0000ff' },
  { code: '35', label: '35 亮紫', hex: '#ff00ff' },
  { code: '36', label: '36 亮青', hex: '#00ffff' },
  { code: '37', label: '37 纯白', hex: '#ffffff' },
  { code: '40', label: '40 黑色(背)', hex: '#000000' },
  { code: '41', label: '41 暗红(背)', hex: '#800000' },
  { code: '42', label: '42 绿色(背)', hex: '#008000' },
  { code: '43', label: '43 暗黄(背)', hex: '#808000' },
  { code: '44', label: '44 深蓝(背)', hex: '#000080' },
  { code: '45', label: '45 暗紫(背)', hex: '#800080' },
  { code: '46', label: '46 青色(背)', hex: '#008080' },
  { code: '47', label: '47 浅灰(背)', hex: '#c0c0c0' },
];

const DEFAULT_ATTR_STYLES = {
  enabled: false,
  ignoreDim: false,
  resetToDefaults: false,
  ignoreGridColors: false,
  combos: {
    normal: { useDefault: true, fg: '#00ff00', bg: '#008080' },
    u: { useDefault: true, fg: '#00ff00', bg: '#008080' },
    r: { useDefault: false, fg: '#008080', bg: '#00ff00' },
    ru: { useDefault: false, fg: '#008080', bg: '#00ff00' },
    h: { useDefault: false, fg: '#008000', bg: '#008080' },
    hu: { useDefault: false, fg: '#008000', bg: '#008080' },
    hr: { useDefault: false, fg: '#008080', bg: '#008000' },
    hru: { useDefault: false, fg: '#008080', bg: '#008000' },
  },
};

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function comboKeyFromFlags(h, r, u) {
  if (h && r && u) return 'hru';
  if (h && r) return 'hr';
  if (h && u) return 'hu';
  if (h) return 'h';
  if (r && u) return 'ru';
  if (r) return 'r';
  if (u) return 'u';
  return 'normal';
}

function mergeAttrStyles(partial) {
  const baseCombos = DEFAULT_ATTR_STYLES.combos;
  const inCombos = (partial && partial.combos) || {};
  const mergedCombos = {};
  for (const k of Object.keys(baseCombos)) {
    mergedCombos[k] = {
      ...baseCombos[k],
      ...(inCombos[k] || {}),
    };
  }
  return {
    enabled: Boolean(partial && partial.enabled),
    ignoreDim: Boolean(partial && partial.ignoreDim),
    resetToDefaults: Boolean(partial && partial.resetToDefaults),
    ignoreGridColors: Boolean(partial && partial.ignoreGridColors),
    combos: mergedCombos,
  };
}

class AttrStyleTransformer {
  constructor(getSettings) {
    this.getSettings = typeof getSettings === 'function' ? getSettings : () => getSettings;
    this.resetState();
    this.pendingEsc = '';
  }

  resetState() {
    this.bold = false;
    this.reverse = false;
    this.underline = false;
    this.pendingEsc = '';
  }

  transform(text) {
    if (!text) return '';
    const cfg = mergeAttrStyles(this.getSettings ? this.getSettings() : null);
    if (!cfg.enabled && !cfg.ignoreDim && !cfg.resetToDefaults && !cfg.ignoreGridColors) {
      return text;
    }

    const input = this.pendingEsc + String(text);
    this.pendingEsc = '';

    let out = '';
    let i = 0;
    while (i < input.length) {
      const escIdx = input.indexOf('\x1b[', i);
      if (escIdx === -1) {
        // 如果结尾恰好是未完成的 \x1b，暂存到下一分片
        if (input.endsWith('\x1b')) {
          out += input.slice(i, input.length - 1);
          this.pendingEsc = '\x1b';
        } else {
          out += input.slice(i);
        }
        break;
      }

      out += input.slice(i, escIdx);
      let j = escIdx + 2;
      while (j < input.length && input.charCodeAt(j) >= 0x30 && input.charCodeAt(j) <= 0x3f) {
        j += 1;
      }
      if (j >= input.length) {
        this.pendingEsc = input.slice(escIdx);
        break;
      }

      const finalChar = input[j];
      if (finalChar === 'm') {
        const paramStr = input.slice(escIdx + 2, j);
        out += this._rewriteSgr(paramStr, cfg);
      } else {
        out += input.slice(escIdx, j + 1);
      }
      i = j + 1;
    }
    return out;
  }

  _rewriteSgr(paramStr, cfg) {
    const rawParams = paramStr === '' ? [0] : paramStr.split(';').map((p) => (p === '' ? 0 : Number.parseInt(p, 10)));
    const kept = [];
    let stateChanged = false;
    let sawReset = false;

    for (let i = 0; i < rawParams.length; i += 1) {
      const code = Number.isFinite(rawParams[i]) ? rawParams[i] : 0;

      // 跳过 38;5;n / 38;2;r;g;b / 48;5;n / 48;2;r;g;b 完整子序列
      if (code === 38 || code === 48) {
        const sub = rawParams[i + 1];
        const seqLen = sub === 5 ? 3 : sub === 2 ? 5 : 1;
        if (cfg.ignoreGridColors) {
          i += seqLen - 1;
          continue;
        }
        for (let k = 0; k < seqLen && i + k < rawParams.length; k += 1) {
          kept.push(rawParams[i + k]);
        }
        i += seqLen - 1;
        continue;
      }

      if (cfg.ignoreGridColors && (code === 39 || code === 49)) {
        continue;
      }

      if (cfg.ignoreDim && code === 2) {
        continue;
      }

      if (code === 0) {
        this.bold = false;
        this.reverse = false;
        this.underline = false;
        stateChanged = true;
        sawReset = true;
        kept.push(0);
        continue;
      }
      if (code === 1) {
        this.bold = true;
        stateChanged = true;
        kept.push(1);
        continue;
      }
      if (code === 4) {
        this.underline = true;
        stateChanged = true;
        kept.push(4);
        continue;
      }
      if (code === 7) {
        this.reverse = true;
        stateChanged = true;
        kept.push(7);
        continue;
      }
      if (code === 22) {
        this.bold = false;
        stateChanged = true;
        kept.push(22);
        continue;
      }
      if (code === 24) {
        this.underline = false;
        stateChanged = true;
        kept.push(24);
        continue;
      }
      if (code === 27) {
        this.reverse = false;
        stateChanged = true;
        kept.push(27);
        continue;
      }

      kept.push(code);
    }

    if (sawReset && cfg.resetToDefaults) {
      if (!kept.includes(39)) kept.push(39);
      if (!kept.includes(49)) kept.push(49);
    }

    let result = kept.length > 0 ? `\x1b[${kept.join(';')}m` : '';

    if (cfg.enabled && stateChanged) {
      const key = comboKeyFromFlags(this.bold, this.reverse, this.underline);
      const combo = cfg.combos && cfg.combos[key];
      const shouldOverride =
        key === 'normal'
          ? sawReset && cfg.resetToDefaults && combo && !combo.useDefault
          : combo && !combo.useDefault;

      if (shouldOverride) {
        const extra = [];
        // 如果由我们接管该组合的精确前景/背景色，先取消反白位，避免 xterm 再次把 fg/bg 对调
        if (this.reverse) extra.push(27);
        const fgRgb = hexToRgb(combo.fg);
        const bgRgb = hexToRgb(combo.bg);
        if (fgRgb) extra.push(38, 2, fgRgb[0], fgRgb[1], fgRgb[2]);
        if (bgRgb) extra.push(48, 2, bgRgb[0], bgRgb[1], bgRgb[2]);
        if (extra.length > 0) {
          result += `\x1b[${extra.join(';')}m`;
        }
      }
    }

    return result;
  }
}

module.exports = {
  ATTR_COLOR_PRESETS,
  DEFAULT_ATTR_STYLES,
  mergeAttrStyles,
  comboKeyFromFlags,
  AttrStyleTransformer,
};
