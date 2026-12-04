/**
 * 数字展示收敛：千分位固定半角逗号，不跟随浏览器 locale。
 * 页面里的计数（执行数、失败数、样本数）都走这里，避免 `toLocaleString`
 * 在不同浏览器/locale 下漂移（见 time-format-source-guard）。
 */
export function groupDigits(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
