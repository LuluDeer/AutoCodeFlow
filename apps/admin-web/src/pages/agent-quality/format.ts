/**
 * W6-4：回答质量分析页面的纯展示格式化（无 React 依赖，便于单测与复用）。
 */

/** 百分比展示：后端已保留两位小数；非有限数按 0 处理，避免 NaN 上屏。 */
export function formatRate(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return safe.toFixed(2) + '%';
}
