/**
 * 控制字符判据的单一事实源。
 *
 * C0 / DEL / C1 由 Unicode 属性 `\p{Cc}` 覆盖，双向格式符（U+202E 等可伪造
 * RTL 显示）由 `\p{Cf}` 覆盖。字符类只在这里写一次：写面
 * （`IsTaskName` / `@IsControlCharFree`）与输出侧（`sanitizeLogText`）共用，
 * 避免同一判据多份副本各自演化。
 *
 * - {@link CONTROL_CHARS_RE}：不带 `g`，供写面 `.test()` 使用。带 `g` 会让
 *   同一实例连续 `.test()` 受 `lastIndex` 影响而交替误判。
 * - {@link CONTROL_CHARS_GLOBAL_RE}：同一字符类 + `g`，供输出侧 `.replace()`
 *   全局转义使用；由前者的 `.source` 派生，判据不可能漂移。
 */
export const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}]/u;

export const CONTROL_CHARS_GLOBAL_RE = new RegExp(
  CONTROL_CHARS_RE.source,
  "gu",
);
