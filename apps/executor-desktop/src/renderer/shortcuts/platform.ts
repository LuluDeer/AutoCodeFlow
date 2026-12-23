/**
 * 快捷键展示口径：macOS 用 ⌘，其它平台用 Ctrl。
 * 只负责「怎么显示」，按键注册仍由 App.tsx 等宿主负责，避免两处抢全局监听。
 */

function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = typeof nav.platform === 'string' ? nav.platform : '';
  const ua = typeof nav.userAgent === 'string' ? nav.userAgent : '';
  const hint = typeof nav.userAgentData?.platform === 'string' ? nav.userAgentData.platform : '';
  return /mac|iphone|ipad|ipod/i.test(`${platform} ${hint} ${ua}`);
}

export function primaryModifier(): '⌘' | 'Ctrl' {
  return isApplePlatform() ? '⌘' : 'Ctrl';
}

export function shortcutLabel(key: string): string {
  const clean = String(key ?? '').trim();
  return clean ? `${primaryModifier()}${clean}` : primaryModifier();
}
