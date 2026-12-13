/**
 * DK-03：<1400 应用详情抽屉是覆盖式层（CSS 带遮罩，<900 全宽），此时按模态
 * 对话框收口：aria-modal=true + Tab 圈闭 + Esc 关闭 + 焦点归还触发项。
 * ≥1400 是并排详情面板，保持非模态，列表仍可键盘操作（1440 布局不回归）。
 */
import React from 'react';
import { useDialogFocus } from '../../local-agent/components/shared';

const DETAIL_MODAL_QUERY = '(max-width: 1399px)';

function modalByViewport(): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia(DETAIL_MODAL_QUERY).matches;
  } catch {
    return false;
  }
}

export interface AppsDrawerFocusProps {
  modal: boolean;
  drawerRef: React.RefObject<HTMLDivElement | null>;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
}

export function useAppsDrawerFocus(
  open: boolean,
  onClose: () => void,
  returnFocusRef: React.RefObject<HTMLElement | null>,
): AppsDrawerFocusProps {
  const [isModal, setIsModal] = React.useState(modalByViewport);
  React.useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(DETAIL_MODAL_QUERY);
    const sync = () => setIsModal(media.matches);
    sync();
    media.addEventListener?.('change', sync);
    return () => media.removeEventListener?.('change', sync);
  }, []);
  const drawerRef = React.useRef<HTMLDivElement>(null);
  const focus = useDialogFocus<HTMLDivElement>({
    open: open && isModal,
    onClose,
    containerRef: drawerRef,
    returnFocusRef,
    initialFocusSelector: '.appx-drawer-close',
  });
  return { modal: isModal, drawerRef, onKeyDown: isModal ? focus.onKeyDown : undefined };
}
