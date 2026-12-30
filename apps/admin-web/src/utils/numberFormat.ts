/**
 * 数字展示收敛：基于 Intl.NumberFormat + currentLocale() 单一 locale 来源，
 * 提供数字/紧凑数字/货币/百分比格式，与 utils/timeFormat.ts 同口径。
 *
 * 为什么另起本文件而不改 utils/number-format.ts：
 * 后者 groupDigits 是「固定半角逗号千分位、不跟随浏览器 locale」的历史契约，
 * 大量计数展示依赖其逐字稳定性；本文件承担需要 locale 感知的金额、紧凑数字与
 * 百分比，二者互不覆盖。
 *
 * 非法/非有限输入与 Intl 构造异常一律 fail-closed 回落 FALLBACK（'—'）。
 */
import { currentLocale } from './locale';

const FALLBACK = '—';

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function formatWith(
  value: unknown,
  buildOptions: () => Intl.NumberFormatOptions,
): string {
  if (!isFiniteNumber(value)) return FALLBACK;
  try {
    return new Intl.NumberFormat(currentLocale(), buildOptions()).format(value);
  } catch {
    return FALLBACK;
  }
}

/** 普通数字（分组/小数位随当前 i18n 语言）。 */
export function formatNumber(
  value: number | null | undefined,
  options: Intl.NumberFormatOptions = {},
): string {
  return formatWith(value, () => options);
}

/** 紧凑数字（如 en-US 1.2M / zh-CN 123.5万）。 */
export function formatCompactNumber(
  value: number | null | undefined,
  options: Intl.NumberFormatOptions = {},
): string {
  return formatWith(value, () => ({
    notation: 'compact',
    maximumFractionDigits: 1,
    ...options,
  }));
}

/** 货币金额（默认 USD，币种可覆盖；非法币种 fail-closed）。 */
export function formatCurrency(
  value: number | null | undefined,
  currency = 'USD',
  options: Intl.NumberFormatOptions = {},
): string {
  return formatWith(value, () => ({
    style: 'currency',
    currency,
    ...options,
  }));
}

/** 百分比：入参为「百分点」（95.5 → 95.50%），默认保留 2 位小数。 */
export function formatPercent(
  value: number | null | undefined,
  maximumFractionDigits = 2,
  minimumFractionDigits = maximumFractionDigits,
): string {
  if (!isFiniteNumber(value)) return FALLBACK;
  if (!Number.isFinite(maximumFractionDigits)) return FALLBACK;
  if (!Number.isFinite(minimumFractionDigits)) return FALLBACK;
  return formatWith(value / 100, () => {
    const safeMax = Math.max(0, Math.min(20, Math.trunc(maximumFractionDigits)));
    const safeMin = Math.max(0, Math.min(safeMax, Math.trunc(minimumFractionDigits)));
    return {
      style: 'percent',
      minimumFractionDigits: safeMin,
      maximumFractionDigits: safeMax,
    };
  });
}
