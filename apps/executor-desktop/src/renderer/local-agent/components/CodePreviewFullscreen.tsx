/**
 * 文件预览全屏层：portal 到 body 覆盖视口、Esc 关闭并回焦触发按钮、Tab 焦点环、锁 body 滚动。
 * 使用 createPortal + shared.useDialogFocus：Esc 在覆盖层内 stopPropagation，
 * 不触发 docked Inspector 的 Esc 逻辑，也不切换 Inspector tab。
 */
import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { tCodePreview } from '../code-preview-texts';
import { useDialogFocus } from './shared';

export interface CodePreviewFullscreenProps {
  open: boolean;
  onClose: () => void;
  returnFocusRef: { current: HTMLButtonElement | null };
  children: React.ReactNode;
}

export function CodePreviewFullscreen({
  open,
  onClose,
  returnFocusRef,
  children,
}: CodePreviewFullscreenProps): React.JSX.Element | null {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dialogFocus = useDialogFocus<HTMLDivElement>({
    open,
    onClose,
    containerRef,
    returnFocusRef,
    initialFocusSelector: '[data-testid="code-preview-fullscreen-exit"]',
  });

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const body = document.body;
    const previousOverflow = body.style.overflow;
    body.style.overflow = 'hidden';
    return () => {
      body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={tCodePreview('codePreview.fullscreen.label')}
      tabIndex={-1}
      className="fixed inset-0 z-[120] flex min-h-0 flex-col overflow-hidden bg-panel text-fg-primary shadow-2xl"
      data-testid="code-preview-fullscreen"
      onKeyDown={dialogFocus.onKeyDown}
    >
      {children}
    </div>,
    document.body,
  );
}

export default CodePreviewFullscreen;
