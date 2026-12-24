(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.StarTermCjkWidth = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * 东亚模糊宽度字符（East Asian Ambiguous Width）判定工具
   * 注意：U+2500-U+257F 制表符不强制设为 width=2，避免 VT100/VT200 的 ESC(0 单列画框
   * （如 ERP 工厂编号弹窗）被拉宽一倍导致溢出折行；
   * 真正的 BIG5/GBK 双字节制表符通过 expandCjkBoxDrawing 在解码阶段展开为等宽 2 列单宽线条。
   */
  const CJK_BOX_EXPAND_MAP = {
    '\u2500': '\u2500\u2500', // ─ -> ──
    '\u2501': '\u2501\u2501', // ━ -> ━━
    '\u2502': '\u2502 ',      // │ -> │ 
    '\u2503': '\u2503 ',      // ┃ -> ┃ 
    '\u250c': '\u250c\u2500', // ┌ -> ┌─
    '\u2510': '\u2510 ',      // ┐ -> ┐ （竖线保持在首列，与右侧 │ 严格对齐）
    '\u2514': '\u2514\u2500', // └ -> └─
    '\u2518': '\u2518 ',      // ┘ -> ┘ （竖线保持在首列，与右侧 │ 严格对齐）
    '\u251c': '\u251c\u2500', // ├ -> ├─
    '\u2524': '\u2524 ',      // ┤ -> ┤ 
    '\u252c': '\u252c\u2500', // ┬ -> ┬─
    '\u2534': '\u2534\u2500', // ┴ -> ┴─
    '\u253c': '\u253c\u2500', // ┼ -> ┼─
    '\u2550': '\u2550\u2550', // ═ -> ══
    '\u2551': '\u2551 ',      // ║ -> ║ 
    '\u2554': '\u2554\u2550', // ╔ -> ╔═
    '\u2557': '\u2557 ',      // ╗ -> ╗ 
    '\u255a': '\u255a\u2550', // ╚ -> ╚═
    '\u255d': '\u255d ',      // ╝ -> ╝ 
    '\u2560': '\u2560\u2550', // ╠ -> ╠═
    '\u2563': '\u2563 ',      // ╣ -> ╣ 
    '\u2566': '\u2566\u2550', // ╦ -> ╦═
    '\u2569': '\u2569\u2550', // ╩ -> ╩═
    '\u256c': '\u256c\u2550', // ╬ -> ╬═
  };

  function isEastAsianAmbiguousWide(cp) {
    if (
      cp === 0x00a4 ||
      cp === 0x00a7 ||
      cp === 0x00a8 ||
      cp === 0x00b0 ||
      cp === 0x00b1 ||
      cp === 0x00b7 ||
      cp === 0x00d7 ||
      cp === 0x00f7
    ) {
      return true;
    }
    if ((cp >= 0x0391 && cp <= 0x03c9) || (cp >= 0x0410 && cp <= 0x044f)) {
      return true;
    }
    if (
      (cp >= 0x2010 && cp <= 0x203e) ||
      (cp >= 0x2103 && cp <= 0x217f) ||
      (cp >= 0x2190 && cp <= 0x21ff) ||
      (cp >= 0x2200 && cp <= 0x22ff) ||
      (cp >= 0x2460 && cp <= 0x24ff)
    ) {
      return true;
    }
    // 排除 U+2500-U+257F，保留其单列宽度给 VT100 ESC(0 图形字符集
    if (cp >= 0x2580 && cp <= 0x26ff) {
      return true;
    }
    return false;
  }

  function isCjkDoubleByteEncoding(encoding) {
    const enc = String(encoding || '').toLowerCase();
    return enc === 'big5' || enc === 'gbk' || enc === 'gb18030';
  }

  /**
   * 将 iconv 从 BIG5/GBK 双字节流解码出来的制表符展开为 2 个单宽连续线条字符，
   * 与 VT100 ESC(0 单列线条完美共存（互不干扰）。
   */
  function expandCjkBoxDrawing(text) {
    if (!text) return '';
    return String(text).replace(/[\u2500-\u257f]/g, (ch) => CJK_BOX_EXPAND_MAP[ch] || ch);
  }

  /**
   * 兼容修复部分 TipTop ERP 主机（如旧版 termcap/curses）的边框显示问题：
   * - 仅匹配明确光标定位到第 1 列（ESC[行;1H）且紧跟控制序列/横线/换行的单个 l / x / m，还原为 ┌ / │ / └
   * - 移除菜单内部多余的分隔横线（连续 >= 20 个 ASCII 连字符，或 │ ... │ 内部长 ─ 线），保留上下外框
   * - 补绘因行尾擦除（ESC[K）被误抹掉的第 17 行右边框竖线（20.使用者基本信息查詢）
   * 不影响正常英文单词、提示符、短横线单号（如 RN1-QC0004）或命令参数。
   */
  const ERP_COL1_BOX_MAP = {
    l: '\u250c', // ┌
    x: '\u2502', // │
    m: '\u2514', // └
  };

  function repairErpBrokenBoxChars(text) {
    if (!text) return '';
    return String(text)
      .replace(
        /(\x1b\[\d+;1H(?:\x1b\[[0-9;]*m)* *)([lxm])(?=\x1b[\[(]|\r|\n|[\u2500-]{2}| {2})/g,
        (_, prefix, ch) => `${prefix}${ERP_COL1_BOX_MAP[ch]}`
      )
      .replace(/-{20,}/g, (run) => ' '.repeat(run.length))
      .replace(/(\u2502 *)(\u2500{20,})( *\u2502)/g, (_, l, mid, r) => `${l}${' '.repeat(mid.length)}${r}`)
      .replace(
        /(\x1b\[17;42H20\.使用者基本信息查詢\x1b\[m\x1b\[39m\x1b\[K)/g,
        '$1\x1b[17;75H\x1b[33m\u2502\x1b[m\x1b[39m'
      );
  }

  return {
    isEastAsianAmbiguousWide,
    isCjkDoubleByteEncoding,
    expandCjkBoxDrawing,
    repairErpBrokenBoxChars,
  };
});
