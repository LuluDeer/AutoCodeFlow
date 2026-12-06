/**
 * R18-A11Y / A11Y-DRAWER-TRAP：antd v6 / rc 的焦点环兜底（Modal + Drawer）。
 *
 * 实测（真 Chromium，1280×800）：任务触发 Modal 打开后，把焦点放到页脚最后一个
 * 按钮「触发」再按 Tab，`document.activeElement` 变成 `<body>`；再按一次 Tab 才
 * 回到弹窗的「关闭」按钮。根因在 rc-component util 的 useLockFocus：它只在
 * `focusin` 时把焦点拉回，而从最后一个可聚焦元素 Tab 到 `<body>` 不触发 focusin，
 * 于是焦点环漏了一拍。该缺陷只在真实浏览器的 Tab 序列里出现，JSDOM 不执行原生
 * 焦点遍历。
 *
 * 同一 useLockFocus 也用于 @rc-component/drawer（Drawer 的 useFocusable），故
 * Drawer 存在同款「Tab 到末尾漏一拍落到 body」缺陷。rc-drawer 自身没有像本组件
 * 这样的捕获层兜底，而 useDrawerA11y 只负责进入/归还焦点、不管 Tab 循环——
 * 因此这里把兜底同时覆盖 `.ant-drawer`，避免 Modal 合规而 Drawer 漏网。
 *
 * 这里在 document 捕获阶段补一层与 rc 锁一致的兜底：只在最上层可见浮层
 * （`.ant-modal` / `.ant-drawer`，同页叠加时取 DOM 序最后一个 = z 序最上）内做
 * 首尾循环，不改变正常顺序，也不接管没有浮层的场景。选择器与 antd 自己的
 * `getFocusNodeList` 口径对齐（原生可聚焦元素 + tabindex≥0，排除 disabled）。
 */
import { useEffect } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * 与 rc 焦点锁同款、且同页可叠加的浮层根。二者共享 @rc-component/util 的
 * useLockFocus，Tab 到末尾落到 body 的缺陷形态完全一致，兜底必须一并覆盖。
 * 不含 `.ant-drawer` 时 Drawer 会成为焦点环漏洞（背景可经一次 Tab 逸出）。
 */
const OVERLAY_SELECTOR = '.ant-modal, .ant-drawer';

function isVisible(el: HTMLElement): boolean {
  const style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0;
}

function focusablesIn(modal: HTMLElement): HTMLElement[] {
  return Array.from(modal.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => isVisible(el)
      && !el.hasAttribute('disabled')
      && !el.closest('[aria-hidden="true"]')
      && el.tabIndex >= 0,
  );
}

function topVisibleOverlay(): HTMLElement | null {
  const overlays = Array.from(document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)).filter(isVisible);
  return overlays[overlays.length - 1] ?? null;
}

export default function ModalFocusTrap(): null {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const overlay = topVisibleOverlay();
      if (!overlay) return;
      const items = focusablesIn(overlay);
      if (items.length === 0) {
        event.preventDefault();
        overlay.focus({ preventScroll: true });
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      // 只处理「到达首/尾」和「焦点已落到 body」两种漏网形态；焦点若在弹窗内的
      // Popover/Dropdown 等 portal 子节点（合法外部浮层），不抢回，避免破坏其
      // 自己的 Tab 序列。
      const lost = active === null || active === document.body;
      if (!event.shiftKey && (active === last || lost)) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      } else if (event.shiftKey && (active === first || lost)) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, []);
  return null;
}
