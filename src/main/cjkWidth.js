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
   * 用于在 BIG5 / GBK / GB18030 传统终端模式下，将制表符、箭头、几何符号等设为全角宽度 2，
   * 确保如 39 个 BIG5 制表符占满 78 列并与左右框线严格对齐。
   */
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
    if (cp >= 0x2500 && cp <= 0x26ff) {
      return true;
    }
    return false;
  }

  function isCjkDoubleByteEncoding(encoding) {
    const enc = String(encoding || '').toLowerCase();
    return enc === 'big5' || enc === 'gbk' || enc === 'gb18030';
  }

  return {
    isEastAsianAmbiguousWide,
    isCjkDoubleByteEncoding,
  };
});
