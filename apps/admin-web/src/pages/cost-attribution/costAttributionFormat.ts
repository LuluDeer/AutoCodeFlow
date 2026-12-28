import { groupDigits } from '../../utils/number-format';

/**
 * 金额展示纯函数：微美元 bigint 字符串 → USD 文本（不编造、不四舍五入掩盖小额）。
 *
 * 用 BigInt 拆分整数与小数部分再格式化，避免浮点误差；精度保留到 1 微美元并
 * 去掉末尾多余的 0。
 */
export function formatMicroUsd(microUsd: string | undefined | null): string {
  if (!microUsd || !/^-?\d+$/.test(microUsd)) return '$0';
  const value = BigInt(microUsd);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 1_000_000n;
  const frac = String(abs % 1_000_000n).padStart(6, '0').replace(/0+$/, '');
  const formattedWhole = groupDigits(Number(whole));
  return `${negative ? '-' : ''}$${formattedWhole}${frac ? `.${frac}` : ''}`;
}

/** 带符号微美元差额展示（正值加 `+`，零显示 `$0`），用于网关 vs Agent 步骤对账。 */
export function formatSignedMicroUsd(microUsd: string | undefined | null): string {
  if (!microUsd || !/^-?\d+$/.test(microUsd)) return '$0';
  const value = BigInt(microUsd);
  if (value === 0n) return '$0';
  const formatted = formatMicroUsd(microUsd);
  return value > 0n ? `+${formatted}` : formatted;
}

/** 覆盖率 0..1 → 百分比文本（保留 1 位小数）。 */
export function formatCoverage(ratio: number): string {
  const safe = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  return `${(safe * 100).toFixed(1)}%`;
}
