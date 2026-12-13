/**
 * DK-01：审批/取消等操作会卸载触发按钮——操作成功后在下一帧把焦点还给工作台
 * 输入区；输入区不可用（禁用/已卸载/不可见）时回退到可聚焦的会话区容器。
 * 目标都不存在时保持现状，绝不把焦点主动丢给 BODY。
 */
export function focusWorkbenchConversation(): void {
  const apply = (): void => {
    const input = document.querySelector<HTMLTextAreaElement>('.wb-composer-input');
    if (input && input.isConnected && !input.disabled && input.getClientRects().length > 0) {
      input.focus();
      return;
    }
    const conversation = document.querySelector<HTMLElement>('[data-testid="wb-conversation"]');
    if (conversation?.isConnected && conversation.getClientRects().length > 0) conversation.focus();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply);
  else setTimeout(apply, 0);
}
