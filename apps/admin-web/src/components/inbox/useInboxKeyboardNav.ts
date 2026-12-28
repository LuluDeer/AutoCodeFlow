/**
 * UX-OPT-6 · 收件箱 `J / K` 键盘快速巡检 Hook。
 *
 * 交互口径：
 *  - 仅在非输入态（input/textarea/select/contentEditable）、非弹层态
 *    （Modal/Drawer/Popover/Dropdown/dialog）且无 Ctrl/⌘/Alt 组合键时生效；
 *  - 与全站 `g` 前缀序列跳转（`useGlobalHotkeys`）互不冲突：检测到 `g` 起手后在
 *    `G_SEQUENCE_TIMEOUT_MS` 宽限窗内让渡下一键，不误触发行移动；
 *  - `j` / `k` 在当前可见 `[data-inbox-row="true"]` 行之间平滑移动并聚焦，滚动
 *    行为遵循 `prefersReducedMotion()`（减弱动效降级为 `'auto'`）；
 *  - `Enter` 在聚焦行上优先聚焦主操作按钮（避免误批），若无可用主按钮则跳转详情链；
 *    焦点已在按钮或链接上时放行浏览器原生回车激活；
 *  - `Escape` 清除当前键盘聚焦高亮；
 *  - 返回顶部精简 `J / K` + `Enter` 键帽提示节点，供 `InboxPage` 工具条一行接入。
 */
import { createElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import type { InputRef } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  G_SEQUENCE_TIMEOUT_MS,
  isEditableTarget,
  isInsideOverlay,
} from '../../hooks/useGlobalHotkeys';
import { prefersReducedMotion } from '../../utils/scroll-reduced';

const ROW_SELECTOR = '[data-inbox-row="true"]';
const ACTIVE_ATTR = 'data-kb-active';

export interface UseInboxKeyboardNavOptions {
  /** 是否启用键盘巡检（例如加载中 / 全清零 / 弹窗打开时为 false）。 */
  enabled?: boolean;
  /** 可选：自定义 `/` 聚焦搜索框回调（未传时自动聚焦并全选 `searchInputRef`）。 */
  onFocusSearch?: () => void;
}

export interface UseInboxKeyboardNavResult {
  /** 挂载到收件箱根容器，用于限定行查询范围。 */
  containerRef: RefObject<HTMLDivElement | null>;
  /** 挂载到收件箱搜索框，按 `/` 时自动聚焦并全选。 */
  searchInputRef: RefObject<InputRef | null>;
  /** 当前键盘激活行的下标（无选中为 -1）。 */
  activeIndex: number;
  /** 顶部精简 `J / K` + `Enter` 键帽提示。 */
  kbdHint: ReactNode;
}

function getVisibleRows(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(ROW_SELECTOR)).filter(
    (el) => el.closest('[hidden]') === null,
  );
}

function hasOpenOverlay(): boolean {
  if (typeof document === 'undefined') return false;
  const overlays = document.querySelectorAll(
    '.ant-modal-wrap, .ant-drawer-open, [role="dialog"][aria-modal="true"]',
  );
  for (const el of overlays) {
    if (!(el instanceof HTMLElement)) continue;
    if (el.hidden || el.style.display === 'none' || el.getAttribute('aria-hidden') === 'true') {
      continue;
    }
    return true;
  }
  return false;
}

function clearActiveMarks(container: HTMLElement | null): void {
  if (!container) return;
  const marked = container.querySelectorAll<HTMLElement>(`[${ACTIVE_ATTR}="true"]`);
  for (const el of marked) {
    el.removeAttribute(ACTIVE_ATTR);
    el.removeAttribute('aria-current');
  }
}

function resolveEnterTarget(row: HTMLElement): { kind: 'focus' | 'click'; el: HTMLElement } | null {
  const primaryBtn = row.querySelector<HTMLButtonElement>(
    'button.ant-btn-primary:not(:disabled)',
  );
  if (primaryBtn) return { kind: 'focus', el: primaryBtn };

  const detailLink = row.querySelector<HTMLAnchorElement>(
    'a.qp-act-link[href], a[data-testid="inbox-publish-review"][href], a[href]',
  );
  if (detailLink) return { kind: 'click', el: detailLink };

  const fallbackBtn = row.querySelector<HTMLButtonElement>('button:not(:disabled)');
  if (fallbackBtn) return { kind: 'focus', el: fallbackBtn };

  return null;
}

export function useInboxKeyboardNav(
  options: UseInboxKeyboardNavOptions = {},
): UseInboxKeyboardNavResult {
  const { enabled = true, onFocusSearch } = options;
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<InputRef | null>(null);
  const activeRowIdRef = useRef<string | null>(null);
  const gPendingRef = useRef(false);
  const gTimerRef = useRef<number | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);

  const resetGPending = useCallback(() => {
    gPendingRef.current = false;
    if (gTimerRef.current !== null) {
      window.clearTimeout(gTimerRef.current);
      gTimerRef.current = null;
    }
  }, []);

  const activateRow = useCallback((rows: HTMLElement[], nextIdx: number) => {
    const container = containerRef.current;
    const target = rows[nextIdx];
    if (!container || !target) return;

    clearActiveMarks(container);
    target.setAttribute(ACTIVE_ATTR, 'true');
    target.setAttribute('aria-current', 'true');
    activeRowIdRef.current = target.dataset.inboxRowId ?? null;
    setActiveIndex(nextIdx);

    if (typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
    }
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'nearest',
      });
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      clearActiveMarks(containerRef.current);
      activeRowIdRef.current = null;
      setActiveIndex(-1);
      resetGPending();
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableTarget(e.target) || isInsideOverlay(e.target) || hasOpenOverlay()) return;

      const lower = e.key.toLowerCase();

      // 让渡全站 `g` 前缀跳转序列：不抢占 `g` 及随后宽限窗内的第二键。
      if (lower === 'g' && !e.shiftKey) {
        gPendingRef.current = true;
        if (gTimerRef.current !== null) window.clearTimeout(gTimerRef.current);
        gTimerRef.current = window.setTimeout(resetGPending, G_SEQUENCE_TIMEOUT_MS);
        return;
      }
      if (gPendingRef.current) {
        resetGPending();
        return;
      }

      // `/` 快捷聚焦并全选收件箱搜索框（置于 rows.length === 0 之前：即使搜索筛到 0 行失焦仍可一键回搜）。
      if (e.key === '/' && !e.shiftKey) {
        if (onFocusSearch) {
          e.preventDefault();
          onFocusSearch();
          return;
        }
        const inputEl = searchInputRef.current?.input;
        if (inputEl) {
          e.preventDefault();
          inputEl.focus();
          inputEl.select();
          return;
        }
        if (searchInputRef.current) {
          e.preventDefault();
          searchInputRef.current.focus();
          return;
        }
      }

      const container = containerRef.current;
      const rows = getVisibleRows(container);
      if (rows.length === 0) return;

      const currentIdx = rows.findIndex(
        (el) =>
          el.getAttribute(ACTIVE_ATTR) === 'true' ||
          (activeRowIdRef.current !== null && el.dataset.inboxRowId === activeRowIdRef.current),
      );

      if ((lower === 'j' || lower === 'k') && !e.shiftKey) {
        e.preventDefault();
        const nextIdx =
          lower === 'j'
            ? currentIdx < 0
              ? 0
              : Math.min(rows.length - 1, currentIdx + 1)
            : currentIdx < 0
              ? 0
              : Math.max(0, currentIdx - 1);
        activateRow(rows, nextIdx);
        return;
      }

      if (e.key === 'Enter' && currentIdx >= 0) {
        // 焦点已在按钮或链接上时交还浏览器原生 Enter，不二次拦截。
        if (e.target instanceof HTMLElement && e.target.closest('button, a[href]') !== null) {
          return;
        }
        const action = resolveEnterTarget(rows[currentIdx]);
        if (!action) return;
        e.preventDefault();
        if (action.kind === 'focus') {
          action.el.focus();
        } else {
          action.el.focus();
          action.el.click();
        }
        return;
      }

      if (e.key === 'Escape' && currentIdx >= 0) {
        clearActiveMarks(container);
        activeRowIdRef.current = null;
        setActiveIndex(-1);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      resetGPending();
    };
  }, [enabled, activateRow, resetGPending, onFocusSearch]);

  const navigateLabel = t('inbox.hotkey.navigate');
  const openLabel = t('inbox.hotkey.open');
  const ariaLabel = t('inbox.hotkey.hintAria');

  const kbdHint = useMemo<ReactNode>(
    () =>
      createElement(
        'div',
        {
          className: 'acf-inbox-kbd-hint',
          'data-testid': 'inbox-kbd-hint',
          'aria-label': ariaLabel,
        },
        createElement(
          'span',
          { className: 'acf-inbox-kbd-group' },
          createElement('kbd', { className: 'acf-kbd' }, 'J'),
          createElement('kbd', { className: 'acf-kbd' }, 'K'),
          createElement('span', null, navigateLabel),
        ),
        createElement('span', { className: 'acf-inbox-kbd-sep', 'aria-hidden': 'true' }, '·'),
        createElement(
          'span',
          { className: 'acf-inbox-kbd-group' },
          createElement('kbd', { className: 'acf-kbd' }, 'Enter'),
          createElement('span', null, openLabel),
        ),
      ),
    [ariaLabel, navigateLabel, openLabel],
  );

  return { containerRef, searchInputRef, activeIndex, kbdHint };
}

export default useInboxKeyboardNav;
