import type { FocusEvent } from 'react';

/** Tab 聚焦时浏览器只检查视口，不扣除吸底操作条。尤其是多行输入，
 * 只要首行露出就不会自动滚动。只在焦点确实落入遮挡区时修正。 */
export function revealTaskField({ target, currentTarget }: FocusEvent<HTMLDivElement>): void {
  if (!currentTarget.contains(target) || !target.matches(':focus-visible')) return;
  const bar = currentTarget.querySelector('.cdp-submit-bar');
  if (!bar || bar.contains(target)) return;
  requestAnimationFrame(() => {
    if (document.activeElement !== target || !bar.isConnected) return;
    const field = target.closest('.ant-select, .ant-radio-wrapper') ?? target;
    const rect = field.getBoundingClientRect();
    const header = document.querySelector('.ant-layout-header');
    if (rect.bottom > bar.getBoundingClientRect().top || rect.top < (header?.getBoundingClientRect().bottom ?? 0)) {
      field.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
    }
  });
}
