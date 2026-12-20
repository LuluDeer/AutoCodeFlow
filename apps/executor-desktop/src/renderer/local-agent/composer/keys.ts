/** S3 Composer 键盘：IME / 组合态守卫 + 面板导航优先级。 */
export type ComposerPanel = 'slash' | 'mention' | null;

export interface ComposerKeyResult {
  handled: boolean;
  panel: ComposerPanel;
  move?: number;
  confirm?: boolean;
  history?: 'up' | 'down';
  submit?: boolean;
}

export function isComposingEvent(event: {
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
  isComposing?: boolean;
  keyCode?: number;
}): boolean {
  return Boolean(
    event.nativeEvent?.isComposing || event.isComposing ||
    event.nativeEvent?.keyCode === 229 || event.keyCode === 229,
  );
}

/**
 * 统一角色：调用方拿到结果负责 preventDefault / 改 activeIndex / dismiss。
 * 组合态一律放行给输入法；面板优先于空输入历史与发送。
 */
export function composerKey(
  key: string,
  options: {
    composing: boolean;
    shiftKey?: boolean;
    panel: ComposerPanel;
    itemCount: number;
    emptyText: boolean;
  },
): ComposerKeyResult {
  if (options.composing) return { handled: false, panel: options.panel };
  if (options.panel && options.itemCount > 0) {
    if (key === 'ArrowDown') return { handled: true, panel: options.panel, move: 1 };
    if (key === 'ArrowUp') return { handled: true, panel: options.panel, move: -1 };
    if ((key === 'Enter' || key === 'Tab') && !options.shiftKey) {
      return { handled: true, panel: options.panel, confirm: true };
    }
  }
  if (key === 'Escape' && options.panel) return { handled: true, panel: null };
  if (options.emptyText && (key === 'ArrowUp' || key === 'ArrowDown')) {
    return { handled: true, panel: null, history: key === 'ArrowUp' ? 'up' : 'down' };
  }
  if (key === 'Enter' && !options.shiftKey) return { handled: true, panel: null, submit: true };
  return { handled: false, panel: options.panel };
}
