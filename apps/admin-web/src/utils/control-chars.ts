/**
 * 控制字符判据在 admin-web 包内的单一事实源。
 *
 * C0 / DEL / C1 由 Unicode 属性 `\p{Cc}` 覆盖，双向格式符（U+202E 等可伪造
 * RTL 显示）由 `\p{Cf}` 覆盖。字符类只在这里写一次，与 admin-api
 * `common/utils/control-chars` 同构；两处消费者：
 *   - 写面校验（TaskFormBasicSection 任务名）用不带 g 的 `.test()`；
 *   - 默认名净化（TemplateUseDialog 模板名 → 任务名）用带 g 的 `.replace()`。
 *
 * - {@link CONTROL_CHARS_RE}：不带 `g`，供 `.test()` 使用。带 `g` 会让同一
 *   实例连续 `.test()` 受 `lastIndex` 影响而交替误判。
 * - {@link CONTROL_CHARS_GLOBAL_RE}：同一字符类 + `g`，供 `.replace()` 全局
 *   替换使用；由前者的 `.source` 派生，判据不可能漂移。
 */
export const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}]/u;

export const CONTROL_CHARS_GLOBAL_RE = new RegExp(
  CONTROL_CHARS_RE.source,
  'gu',
);
