/**
 * P4-C 轻量 UI 原语：刻意不引入 antd。
 * 原因：任何新路由直接/间接引入 antd 都会让构建器把新的 antd 子 chunk 提进
 * 首屏 modulepreload（实测 +3 条，触发 first-paint-no-unused-vendor 守卫）。
 * 这里用原生元素 + --acf-* 令牌，键盘可达且保持既有 data-testid/role 契约。
 */
import { useId } from 'react';
import type { ReactNode } from 'react';
import { useDialogA11y } from './dialogFocus';

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="acf-orch-skeleton" data-testid="page-skeleton" aria-busy="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="acf-orch-skeleton__row" />
      ))}
    </div>
  );
}

export function EmptyHint({ text, testId }: { text: string; testId?: string }) {
  return (
    <div className="acf-orch-empty" data-testid={testId}>
      <span aria-hidden="true" className="acf-orch-empty__mark">◇</span>
      <span>{text}</span>
    </div>
  );
}

export interface ErrorBlockProps {
  title: string;
  description?: string;
  onRetry?: () => void;
  retryLabel?: string;
  status?: 'error' | '403' | '404';
  testId?: string;
}

export function ErrorBlock({
  title,
  description,
  onRetry,
  retryLabel = 'Retry',
  status = 'error',
  testId,
}: ErrorBlockProps) {
  const failure = status !== '404';
  return (
    <div
      className="acf-orch-error"
      data-testid={testId}
      data-result-status={status}
      role={failure ? 'alert' : 'status'}
      aria-live={failure ? 'assertive' : 'polite'}
      tabIndex={-1}
    >
      <h3>{title}</h3>
      {description ? <p>{description}</p> : null}
      {onRetry ? (
        <button type="button" className="acf-btn acf-btn--primary" onClick={onRetry}>
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}

export function ModalDialog({
  open,
  title,
  children,
  onClose,
  onConfirm,
  confirmLabel,
  cancelLabel,
  closeLabel,
  busy = false,
  testId,
  initialFocusSelector = '[data-autofocus]',
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  onClose: () => void;
  onConfirm: () => void;
  confirmLabel: string;
  cancelLabel: string;
  /** 「×」的可访问名：不能与取消按钮同名，否则读屏里两个按钮分不开。 */
  closeLabel: string;
  busy?: boolean;
  testId?: string;
  /** 打开时的首选焦点；作者流表单用它把焦点落到首个输入控件。 */
  initialFocusSelector?: string;
}) {
  const titleId = useId();
  // 默认焦点落在「确认执行」（data-autofocus）；它只在理由填完后才可聚焦，
  // 因此空表单时自动降级到首个输入控件，而不是把焦点留在背景的动作按钮上。
  const { panelRef } = useDialogA11y<HTMLDivElement>(open, onClose, {
    initialFocusSelector,
    fallbackFocusSelector: 'textarea, input, select',
  });
  if (!open) return null;
  return (
    <div
      className="acf-orch-overlay"
      onClick={(event) => {
        if (!busy && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="acf-orch-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid={testId}
      >
        <div className="acf-orch-dialog__head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="acf-btn acf-btn--text" aria-label={closeLabel} onClick={onClose}>
            ×
          </button>
        </div>
        <div className="acf-orch-dialog__body">{children}</div>
        <div className="acf-orch-dialog__foot">
          <button type="button" className="acf-btn" onClick={onClose}>{cancelLabel}</button>
          <button
            type="button"
            className="acf-btn acf-btn--primary"
            data-autofocus=""
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function SideDrawer({
  open,
  title,
  children,
  onClose,
  closeLabel,
  returnFocusSelector,
  fallbackSelector,
  testId,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  onClose: () => void;
  /** 「×」的可访问名（原生按钮的文本是「×」，读屏需要真实语义）。 */
  closeLabel: string;
  /** 关闭后焦点归还的入口选择器（触发按钮被重拉替换时按它找回）。 */
  returnFocusSelector?: string;
  /** 入口再也找不到时的落点（页面容器），避免焦点掉到 BODY。 */
  fallbackSelector?: string;
  testId?: string;
}) {
  const titleId = useId();
  // 被动读面：焦点用标题起手（读屏先播「节点详情 对话框」），Tab 再进第一个动作，
  // 避免首站就是「× 关闭」被 Enter 误关。
  const { panelRef } = useDialogA11y<HTMLElement>(open, onClose, {
    focusPanelFirst: true,
    returnFocusSelector,
    fallbackSelector,
  });
  if (!open) return null;
  return (
    <div
      className="acf-orch-overlay acf-orch-overlay--drawer"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        ref={panelRef}
        tabIndex={-1}
        className="acf-orch-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid={testId}
      >
        <div className="acf-orch-drawer__head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="acf-btn acf-btn--text" aria-label={closeLabel} onClick={onClose}>
            ×
          </button>
        </div>
        <div className="acf-orch-drawer__body">{children}</div>
      </aside>
    </div>
  );
}
