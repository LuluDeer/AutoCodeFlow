import { prefersReducedMotion } from '../../../utils/scroll-reduced';

export function focusTimelineDom(root: HTMLElement | Document = document): void {
  const node = root instanceof HTMLElement && root.id === 'wb-ux-center-timeline'
    ? root : root.querySelector<HTMLElement>('#wb-ux-center-timeline');
  if (!node) return;
  node.scrollIntoView({ block: 'nearest' });
  node.focus({ preventScroll: true });
}

/** 会话头与检查面板共用定位逻辑；在分屏中只定位请求方自己的时间线。 */
export function focusApprovalDom(approvalKey: string, root: HTMLElement | Document = document): void {
  const node = Array.from(root.querySelectorAll<HTMLElement>('[data-testid="workbench-approval-card"]'))
    .find(card => card.dataset.approvalKey === approvalKey);
  if (!node) return focusTimelineDom(root);
  const group = node.closest('details');
  if (group) group.open = true;
  node.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  node.focus({ preventScroll: true });
}
