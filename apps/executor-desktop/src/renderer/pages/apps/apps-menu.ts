/**
 * AP-01：行内 ⋯ 菜单的 Esc 闭环。
 *
 * 原生 <details> 不会响应 Escape：键盘用户 Enter 展开后焦点落在菜单项上，
 * 按 Esc 浮层仍开着且焦点不归还 trigger。这里把「Esc → 关浮层 → 还焦点」
 * 收成一个不依赖页面状态的纯 DOM helper，供 AppsPage 的 onKeyDown 直接消费。
 * 之所以外提：AppsPage 的非注释行 / 函数体已顶满基线棘轮，不能再往里塞分支。
 */
import type { KeyboardEvent } from 'react';

export function closeAppxMenuOnEscape(event: KeyboardEvent<HTMLDetailsElement>): void {
  if (event.key !== 'Escape' || !event.currentTarget.open) return;
  // 阻止冒泡到页面级 Esc（抽屉 / 二次确认另有自己的闭环），避免一次按键
  // 同时触发两处状态变化。
  event.preventDefault();
  event.stopPropagation();
  const menu = event.currentTarget;
  menu.removeAttribute('open');
  menu.querySelector<HTMLElement>('.appx-menu-trigger')?.focus();
}
