import React, { useEffect, useRef } from 'react';
import { AlertCircle, AlertTriangle } from 'lucide-react';
import { createCfgTexts, resolveRendererLocale } from '../i18n';
import { Button, cn } from '../ui';

/** V4 后续优化（6）：缺省取消钮文案入双语表。 */
const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

/**
 * 尝试把焦点交给 el；只有「仍然挂载、未禁用、可 Tab 到、渲染出来」的控件才算
 * 成功。CF-11：确认条卸载时触发钮可能刚被父组件禁用，直接 focus 会静默失败
 * 并把焦点留给 body/titlebar。
 */
function focusIfPossible(el: HTMLElement | null | undefined): boolean {
  if (!el || !el.isConnected) return false;
  if ((el as HTMLButtonElement).disabled === true) return false;
  if (el.tabIndex < 0 || el.getClientRects().length === 0) return false;
  el.focus();
  return document.activeElement === el;
}

/**
 * 页内二次确认条（V4-4 X-01 终结项）。
 * 统一清历史/停机/卸载/删版本/保存影响的确认形态：
 *  - role="alertdialog" + aria-labelledby
 *  - 主钮（确认）统一 autoFocus、Esc=取消、关闭时焦点归还触发钮
 *  - danger=红（破坏性）；impact=琥珀（高影响非破坏）
 */
interface ConfirmBarProps {
  titleId: string;
  title: string;
  description?: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  /** danger=红（破坏性，默认）；impact=琥珀（高影响非破坏） */
  variant?: 'danger' | 'impact';
  /** 默认 true：主钮统一默认焦点（X-01 规范收口） */
  autoFocusConfirm?: boolean;
  confirmDisabled?: boolean;
  cancelDisabled?: boolean;
  /**
   * 关闭后优先归还的触发控件（可选）。不传时退回「挂载时捕获的 activeElement」。
   */
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  /** 触发控件不可聚焦（禁用/已卸载/不可见）时的兜底选择器；取第一个可聚焦匹配。 */
  fallbackFocusSelector?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmBar({
  titleId,
  title,
  description,
  confirmLabel,
  cancelLabel = t('ui.cancel'),
  variant = 'danger',
  autoFocusConfirm = true,
  confirmDisabled = false,
  cancelDisabled = false,
  returnFocusRef,
  fallbackFocusSelector,
  onConfirm,
  onCancel,
}: ConfirmBarProps) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const capturedFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    capturedFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (autoFocusConfirm) confirmRef.current?.focus();
    return () => {
      window.setTimeout(() => {
        const fallback = fallbackFocusSelector
          ? document.querySelector<HTMLElement>(fallbackFocusSelector)
          : null;
        for (const candidate of [returnFocusRef?.current ?? null, capturedFocusRef.current, fallback]) {
          if (focusIfPossible(candidate)) return;
        }
      }, 0);
    };
    // 仅挂载时执行（确认/取消回调不重挂）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onCancel();
    };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, [onCancel]);

  const isDanger = variant === 'danger';
  const IconComp = isDanger ? AlertCircle : AlertTriangle;

  return (
    <div
      role="alertdialog"
      aria-labelledby={titleId}
      className={cn(
        'confirm-bar flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs shadow-xs',
        isDanger
          ? 'confirm-bar-danger border-danger/25 bg-danger-soft/70 text-fg-primary'
          : 'confirm-bar-impact border-warning/30 bg-warning-soft/70 text-fg-primary',
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <IconComp
          className={cn('mt-0.5 size-4 shrink-0', isDanger ? 'text-danger' : 'text-warning')}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <strong id={titleId} className="block font-semibold text-fg-primary">
            {title}
          </strong>
          {description != null && (
            <div className="text-fg-secondary leading-relaxed">{description}</div>
          )}
        </div>
      </div>

      <div className="confirm-bar-actions flex shrink-0 flex-wrap items-center gap-1.5">
        <Button
          ref={confirmRef}
          type="button"
          variant={isDanger ? 'danger' : 'primary'}
          size="sm"
          disabled={confirmDisabled}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={cancelDisabled}
          onClick={onCancel}
        >
          {cancelLabel}
        </Button>
      </div>
    </div>
  );
}
