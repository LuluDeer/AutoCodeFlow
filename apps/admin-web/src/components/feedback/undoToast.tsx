/* eslint-disable react-refresh/only-export-components -- imperative toast helper rendering content into antd message.open() */
import { useState, type CSSProperties, type ReactNode } from 'react';
import { UndoOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { message } from '../../utils/toast';
import '../../styles/ux-density-undo.css';

export const DEFAULT_UNDO_TOAST_DURATION_MS = 6000;

export interface ShowUndoToastOptions {
  /** Action feedback copy shown alongside the Undo button. */
  content: ReactNode;
  /** Undo handler (sync or async); guarded by an idempotent single-fire lock. */
  onUndo: () => void | Promise<void>;
  /** Custom Undo button label; defaults to i18n `common.undo`. */
  undoLabel?: string;
  /** Custom label while async undo is in flight; defaults to i18n `common.undoing`. */
  undoingLabel?: string;
  /** Optional success feedback after undo resolves (message string or callback). */
  onUndoSuccess?: string | (() => void);
  /** Optional error callback when undo throws/rejects. */
  onUndoError?: (err: unknown) => void;
  /** Auto-dismiss window in milliseconds (default 6000ms). */
  durationMs?: number;
  /** Explicit antd message key; auto-generated when omitted. */
  key?: string;
  /** Semantic toast icon type (default `'success'`). */
  type?: 'success' | 'info' | 'warning';
  /** Test selector prefix (default `'undo-toast'`). */
  testId?: string;
}

export interface UndoToastHandle {
  key: string;
  close: () => void;
}

let nextUndoToastSeq = 0;

interface UndoToastContentProps {
  content: ReactNode;
  undoLabel?: string;
  undoingLabel?: string;
  durationMs: number;
  testId: string;
  runUndo: () => Promise<void>;
}

function UndoToastContent({
  content,
  undoLabel,
  undoingLabel,
  durationMs,
  testId,
  runUndo,
}: UndoToastContentProps) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);

  const label = pending
    ? (undoingLabel ?? t('common.undoing'))
    : (undoLabel ?? t('common.undo'));

  const handleClick = () => {
    if (pending) return;
    setPending(true);
    void runUndo();
  };

  return (
    <div
      className="acf-undo-toast"
      data-testid={testId}
      style={{ '--acf-undo-duration': `${durationMs}ms` } as CSSProperties}
    >
      <div className="acf-undo-toast__row">
        <span className="acf-undo-toast__text" data-testid={`${testId}-text`}>
          {content}
        </span>
        <button
          type="button"
          className="acf-undo-toast__btn"
          data-testid={`${testId}-btn`}
          disabled={pending}
          aria-busy={pending || undefined}
          onClick={handleClick}
        >
          <UndoOutlined aria-hidden="true" />
          <span>{label}</span>
        </button>
      </div>
      <span className="acf-undo-toast__track" aria-hidden="true" data-testid={`${testId}-track`}>
        <span className="acf-undo-toast__bar" data-testid={`${testId}-bar`} />
      </span>
    </div>
  );
}

/**
 * Displays a 6-second reversible Undo toast via `utils/toast.ts` (`message.open()`).
 *
 * Features:
 * - High-contrast Undo CTA in both light and dark themes
 * - Bottom 6s `scaleX(1 -> 0)` countdown bar (pauses on hover/focus; hidden under reduced motion)
 * - Synchronous single-fire idempotency lock preventing duplicate undo calls on rapid clicks
 */
export function showUndoToast(options: ShowUndoToastOptions): UndoToastHandle {
  const {
    content,
    onUndo,
    undoLabel,
    undoingLabel,
    onUndoSuccess,
    onUndoError,
    durationMs = DEFAULT_UNDO_TOAST_DURATION_MS,
    type = 'success',
    testId = 'undo-toast',
  } = options;

  const toastKey = options.key ?? `acf-undo-toast-${++nextUndoToastSeq}`;
  const safeDurationMs = Math.max(500, durationMs);
  const durationSec = safeDurationMs / 1000;

  // Synchronous closure lock: blocks rapid double/triple clicks even before React commits `pending`.
  let undoLocked = false;

  const runUndo = async (): Promise<void> => {
    if (undoLocked) return;
    undoLocked = true;
    try {
      await onUndo();
      message.destroy(toastKey);
      if (typeof onUndoSuccess === 'string') {
        message.success(onUndoSuccess);
      } else if (typeof onUndoSuccess === 'function') {
        onUndoSuccess();
      }
    } catch (err: unknown) {
      message.destroy(toastKey);
      onUndoError?.(err);
    }
  };

  message.open({
    key: toastKey,
    type,
    duration: durationSec,
    className: 'acf-undo-toast-notice',
    content: (
      <UndoToastContent
        content={content}
        undoLabel={undoLabel}
        undoingLabel={undoingLabel}
        durationMs={safeDurationMs}
        testId={testId}
        runUndo={runUndo}
      />
    ),
  });

  return {
    key: toastKey,
    close: () => {
      undoLocked = true;
      message.destroy(toastKey);
    },
  };
}
