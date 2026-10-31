/**
 * 数值解析工具
 *
 * Temu 的销量字段格式多样：
 *   "184"     → 184
 *   "30K+"    → 30000
 *   "1.2K"    → 1200
 *   "100K+"   → 100000
 *   "1M+"     → 1000000
 *   "已售216件" → 216
 */

/**
 * 解析销量
 * @param {string|number} v
 * @returns {number}
 */
export function parseSales(v) {
  if (v == null) return 0;
  if (typeof v === 'number') return Math.max(0, Math.round(v));

  const s = String(v).trim().replace(/,/g, '');
  if (!s) return 0;

  // 直接数字
  const direct = Number(s);
  if (!Number.isNaN(direct)) return Math.max(0, Math.round(direct));

  // 带单位：30K+ / 1.2K / 3M
  const m = s.match(/([\d.]+)\s*([KkMm千万]?)\+?/);
  if (!m) return 0;

  const num = parseFloat(m[1]);
  if (Number.isNaN(num)) return 0;

  const unit = m[2].toUpperCase();
  const mult = unit === 'K' || unit === '千' ? 1000
    : unit === 'M' || unit === '万' ? 1000000
    : 1;

  return Math.round(num * mult);
}

/**
 * 解析价格
 *
 * 规则：
 *   - 整数 → 视为「分」，直接返回（Temu 原生格式）
 *   - 带小数 → 视为「元」，乘以 100 转成分
 */
export function parsePrice(v) {
  if (v == null) return null;
  if (typeof v === 'number') {
    if (v <= 0) return null;
    return Number.isInteger(v) ? v : Math.round(v * 100);
  }

  const s = String(v).replace(/[^\d.]/g, '');
  if (!s) return null;
  const n = parseFloat(s);
  if (Number.isNaN(n) || n <= 0) return null;

  // 有小数点 → 元；无小数点 → 分
  return s.includes('.') ? Math.round(n * 100) : Math.round(n);
}
