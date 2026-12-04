/**
 * R18-A11Y：antd v6 / rc-dialog 的焦点环兜底。
 *
 * 实测（真 Chromium，1280×800）：任务触发 Modal 打开后，把焦点放到页脚最后一个
 * 按钮「触发」再按 Tab，`document.activeElement` 变成 `<body>`；再按一次 Tab 才
 * 回到弹窗的「关闭」按钮。根因在 rc-component util 的 useLockFocus：它只在
 * `focusin` 时把焦点拉回，而从最后一个可聚焦元素 Tab 到 `<body>` 不触发 focusin，
 * 于是焦点环漏了一拍。该缺陷只在真实浏览器的 Tab 序列里出现，JSDOM 不执行原生
 * 焦点遍历。
 *
 * 这里在 document 捕获阶段补一层与 rc 锁一致的兜底：只在最上层可见 `.ant-modal`
 * 内做首尾循环，不改变正常顺序，也不接管没有弹窗的场景。选择器与 antd 自己的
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

function topVisibleModal(): HTMLElement | null {
  const modals = Array.from(document.querySelectorAll<HTMLElement>('.ant-modal')).filter(isVisible);
  return modals[modals.length - 1] ?? null;
}

export default function ModalFocusTrap(): null {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const modal = topVisibleModal();
      if (!modal) return;
      const items = focusablesIn(modal);
      if (items.length === 0) {
        event.preventDefault();
        modal.focus({ preventScroll: true });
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
