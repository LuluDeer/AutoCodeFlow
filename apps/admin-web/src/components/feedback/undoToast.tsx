/* eslint-disable react-refresh/only-export-components -- imperative toast helper rendering content into antd message.open() */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { UndoOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { message } from '../../utils/toast';
import '../../styles/ux-density-undo.css';

export const DEFAULT_UNDO_TOAST_DURATION_MS = 8000;

/** "Where to find it again" entry rendered inside the undo toast (R16 archive-undo-toast). */
export interface UndoToastFindAgain {
  /** Short label for the entry (e.g. "View paused tasks" / "Show archived"). */
  label: string;
  /** Optional in-app path — renders a link when present, a hint otherwise. */
  href?: string;
}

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
  /** Auto-dismiss window in milliseconds (default 8000ms). */
  durationMs?: number;
  /** Explicit antd message key; auto-generated when omitted. */
  key?: string;
  /** Semantic toast icon type (default `'success'`). */
  type?: 'success' | 'info' | 'warning';
  /** Test selector prefix (default `'undo-toast'`). */
  testId?: string;
  /** Optional "where to find it again" entry (link when href is set, hint otherwise). */
  findAgain?: UndoToastFindAgain;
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
  findAgain?: UndoToastFindAgain;
  /** Called once the self-managed countdown reaches zero. */
  onExpire: () => void;
}

function UndoToastContent({
  content,
  undoLabel,
  undoingLabel,
  durationMs,
  testId,
  runUndo,
  findAgain,
  onExpire,
}: UndoToastContentProps) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const [paused, setPaused] = useState(false);

  // Self-managed countdown: antd's own message timer cannot observe keyboard focus,
  // and pausing it on hover is not testable. We run the 8s window ourselves and
  // pass `duration: 0` to message.open so the toast is only dismissed here.
  const remainingRef = useRef(durationMs);
  const startedAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const doneRef = useRef(false);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  useEffect(() => {
    startedAtRef.current = Date.now();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      doneRef.current = true;
      onExpireRef.current();
    }, remainingRef.current);
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const pauseCountdown = () => {
    if (doneRef.current || timerRef.current === null) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
    remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAtRef.current));
    setPaused(true);
  };

  const resumeCountdown = () => {
    if (doneRef.current || timerRef.current !== null) return;
    setPaused(false);
    startedAtRef.current = Date.now();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      doneRef.current = true;
      onExpireRef.current();
    }, remainingRef.current);
  };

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
      data-paused={paused ? 'true' : undefined}
      style={{ '--acf-undo-duration': `${durationMs}ms` } as CSSProperties}
      onMouseEnter={pauseCountdown}
      onMouseLeave={resumeCountdown}
      onFocus={pauseCountdown}
      onBlur={resumeCountdown}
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
      {findAgain ? (
        findAgain.href ? (
          <a
            className="acf-undo-toast__find"
            data-testid={`${testId}-find`}
            href={findAgain.href}
          >
            {findAgain.label}
          </a>
        ) : (
          <span className="acf-undo-toast__find" data-testid={`${testId}-find`}>
            {findAgain.label}
          </span>
        )
      ) : null}
      <span className="acf-undo-toast__track" aria-hidden="true" data-testid={`${testId}-track`}>
        <span className="acf-undo-toast__bar" data-testid={`${testId}-bar`} />
      </span>
    </div>
  );
}

/**
 * Displays an 8-second reversible Undo toast via `utils/toast.ts` (`message.open()`).
 *
 * Features:
 * - High-contrast Undo CTA in both light and dark themes
 * - Bottom 2px `scaleX(1 -> 0)` countdown bar (hidden under reduced motion)
 * - Countdown pauses on hover or keyboard focus (self-managed timer; antd `duration: 0`)
 * - Synchronous single-fire idempotency lock preventing duplicate undo calls on rapid clicks
 * - Optional "where to find it again" entry (`findAgain`)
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
    findAgain,
  } = options;

  const toastKey = options.key ?? `acf-undo-toast-${++nextUndoToastSeq}`;
  const safeDurationMs = Math.max(500, durationMs);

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

  const handleExpire = () => {
    if (undoLocked) return;
    undoLocked = true;
    message.destroy(toastKey);
  };

  message.open({
    key: toastKey,
    type,
    // The countdown is self-managed inside UndoToastContent (pause on hover/focus),
    // so antd must not run its own auto-dismiss timer.
    duration: 0,
    className: 'acf-undo-toast-notice',
    content: (
      <UndoToastContent
        content={content}
        undoLabel={undoLabel}
        undoingLabel={undoingLabel}
        durationMs={safeDurationMs}
        testId={testId}
        runUndo={runUndo}
        findAgain={findAgain}
        onExpire={handleExpire}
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
