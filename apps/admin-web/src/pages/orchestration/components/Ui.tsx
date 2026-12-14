/**
 * P4-C 轻量 UI 原语：刻意不引入 antd。
 * 原因：任何新路由直接/间接引入 antd 都会让构建器把新的 antd 子 chunk 提进
 * 首屏 modulepreload（实测 +3 条，触发 first-paint-no-unused-vendor 守卫）。
 * 这里用原生元素 + --acf-* 令牌，键盘可达且保持既有 data-testid/role 契约。
 */
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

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
  busy = false,
  testId,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  onClose: () => void;
  onConfirm: () => void;
  confirmLabel: string;
  cancelLabel: string;
  busy?: boolean;
  testId?: string;
}) {
  const firstFieldRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    firstFieldRef.current?.querySelector<HTMLElement>('input, button')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="acf-orch-overlay">
      <div className="acf-orch-dialog" role="dialog" aria-modal="true" aria-label={title} data-testid={testId}>
        <div className="acf-orch-dialog__head">
          <h2>{title}</h2>
          <button type="button" className="acf-btn acf-btn--text" aria-label={cancelLabel} onClick={onClose}>
            ×
          </button>
        </div>
        <div ref={firstFieldRef} className="acf-orch-dialog__body">{children}</div>
        <div className="acf-orch-dialog__foot">
          <button type="button" className="acf-btn" onClick={onClose}>{cancelLabel}</button>
          <button type="button" className="acf-btn acf-btn--primary" disabled={busy} onClick={onConfirm}>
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
  testId,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  onClose: () => void;
  testId?: string;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="acf-orch-overlay acf-orch-overlay--drawer">
      <aside className="acf-orch-drawer" role="dialog" aria-modal="true" aria-label={title} data-testid={testId}>
        <div className="acf-orch-drawer__head">
          <h2>{title}</h2>
          <button ref={closeRef} type="button" className="acf-btn acf-btn--text" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="acf-orch-drawer__body">{children}</div>
      </aside>
    </div>
  );
}
