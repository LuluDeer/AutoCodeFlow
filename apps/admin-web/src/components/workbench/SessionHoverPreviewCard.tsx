/**
 * Lightweight delayed-hover & keyboard-focus preview popover for workbench
 * sidebar session rows.
 *
 * - 260ms intent delay on hover (immediately cancelled on mouseleave so fast
 *   cursor movement across the session rail never triggers popover flicker).
 * - Accessible via keyboard focus (`focus-visible` / non-pointer focus) with
 *   instant `Escape` dismissal.
 * - Displays session title, digital employee badge, last user/assistant
 *   exchange snippets (2-line clamped), status/unread badges, step count, and
 *   localized relative timestamp via `utils/timeFormat`.
 */
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ClockCircleOutlined,
  CopyOutlined,
  OrderedListOutlined,
  RobotOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import { copyText } from '../../utils/clipboard';
import { sessionStatusLabel } from './statusLabel';
import {
  formatIdentityCopy,
  truncateHeadKeepTail,
} from './rail/path-truncate';
import './workbench-delight-wave55.css';
import './rail/rail-w59.css';

export type SessionPreviewStatusTone =
  | 'running'
  | 'success'
  | 'warning'
  | 'danger'
  | 'idle';

export interface SessionPreviewExchange {
  lastUserMessage?: string | null;
  lastAssistantMessage?: string | null;
}

export interface SessionHoverPreviewData {
  sessionId: string;
  title: string;
  status: string;
  /** Optional pre-localized status label (falls back to `sessionStatusLabel`). */
  statusLabel?: string;
  /** Optional explicit semantic tone (auto-inferred from `status` when omitted). */
  statusTone?: SessionPreviewStatusTone;
  /** Optional assigned digital employee display name. */
  employeeName?: string | null;
  /** Optional concise employee role suffix (e.g., "SRE On-Call"). */
  employeeRole?: string | null;
  /** Whether the session has unread activity. */
  unread?: boolean;
  /** Optional unread message/event count. */
  unreadCount?: number;
  /** Total steps executed in this session. */
  stepCount?: number | null;
  /** Last activity timestamp (formatted via `utils/timeFormat`). */
  updatedAt?: string | number | Date | null;
  /** Last user/assistant message snippets (2-line clamped). */
  exchange?: SessionPreviewExchange | null;
  /** Convenience shorthand aliases when not nesting under `exchange`. */
  lastUserMessage?: string | null;
  lastAssistantMessage?: string | null;
  /** Optional execution node shown in the identity info block. */
  executionNode?: string | null;
  /** Optional working directory shown in the identity info block (tail preserved). */
  workingDir?: string | null;
}

export interface SessionHoverPreviewCardProps {
  session: SessionHoverPreviewData;
  children: ReactNode;
  /** Intent delay in ms before revealing the preview. Defaults to `260`. */
  intentDelayMs?: number;
  /** Grace delay in ms when leaving trigger so pointer can enter popover. Defaults to `90`. */
  closeDelayMs?: number;
  /** Preferred popover side relative to the session row. Defaults to `'right'`. */
  placement?: 'right' | 'left' | 'top' | 'bottom';
  /** Disables the preview popover entirely. */
  disabled?: boolean;
  /** Render popover into `document.body` to avoid sidebar overflow clipping. Defaults to `true`. */
  portal?: boolean;
  className?: string;
}

export const SESSION_PREVIEW_DEFAULT_DELAY_MS = 260;

interface PreviewCopy {
  userRole: string;
  assistantRole: string;
  emptyExchange: string;
  unreadLabel: (count?: number) => string;
  stepsLabel: (count: number) => string;
  previewAria: (title: string) => string;
}

const EN_COPY: PreviewCopy = {
  userRole: 'User',
  assistantRole: 'Assistant',
  emptyExchange: 'No messages yet in this session.',
  unreadLabel: (count) => (count && count > 0 ? `${count} unread` : 'Unread'),
  stepsLabel: (count) => (count === 1 ? '1 step' : `${count} steps`),
  previewAria: (title) => `Session preview: ${title}`,
};

const ZH_COPY: PreviewCopy = {
  userRole: '用户',
  assistantRole: '助手',
  emptyExchange: '该会话暂无消息记录。',
  unreadLabel: (count) => (count && count > 0 ? `${count} 条未读` : '未读'),
  stepsLabel: (count) => `${count} 步`,
  previewAria: (title) => `会话预览：${title}`,
};

function inferStatusTone(status: string): SessionPreviewStatusTone {
  switch (status.toLowerCase()) {
    case 'running':
    case 'pending':
    case 'queued':
      return 'running';
    case 'succeeded':
    case 'completed':
      return 'success';
    case 'waiting_approval':
    case 'waiting_input':
      return 'warning';
    case 'failed':
    case 'error':
    case 'aborted':
    case 'budget_exceeded':
      return 'danger';
    default:
      return 'idle';
  }
}

function computePopoverPosition(
  anchor: HTMLElement | null,
  placement: 'right' | 'left' | 'top' | 'bottom',
): CSSProperties {
  if (!anchor || typeof window === 'undefined') {
    return { top: 12, left: 12 };
  }
  const rect = anchor.getBoundingClientRect();
  const cardWidth = 316;
  const approxHeight = 280;
  const gap = 10;
  const margin = 12;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;

  let left = rect.right + gap;
  let top = rect.top;

  if (placement === 'left') {
    left = rect.left - cardWidth - gap;
  } else if (placement === 'top') {
    left = rect.left;
    top = rect.top - approxHeight - gap;
  } else if (placement === 'bottom') {
    left = rect.left;
    top = rect.bottom + gap;
  } else if (left + cardWidth > vw - margin && rect.left - cardWidth - gap >= margin) {
    left = rect.left - cardWidth - gap;
  }

  const clampedLeft = Math.max(margin, Math.min(left, Math.max(margin, vw - cardWidth - margin)));
  const clampedTop = Math.max(margin, Math.min(top, Math.max(margin, vh - approxHeight - margin)));

  return { top: clampedTop, left: clampedLeft };
}

export const SessionHoverPreviewCard = memo(function SessionHoverPreviewCard({
  session,
  children,
  intentDelayMs = SESSION_PREVIEW_DEFAULT_DELAY_MS,
  closeDelayMs = 90,
  placement = 'right',
  disabled = false,
  portal = true,
  className,
}: SessionHoverPreviewCardProps) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.language?.toLowerCase().startsWith('zh') ?? false;
  const copy = isZh ? ZH_COPY : EN_COPY;

  const popoverId = useId();
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const pointerDownRef = useRef(false);

  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<CSSProperties>({ top: 12, left: 12 });
  const [copyFeedback, setCopyFeedback] = useState<{ key: string; ok: boolean } | null>(null);
  const copyFeedbackTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  useEffect(() => () => {
    if (copyFeedbackTimerRef.current !== null) {
      window.clearTimeout(copyFeedbackTimerRef.current);
    }
  }, []);

  useEffect(() => {
    if (disabled && open) {
      clearTimers();
      setOpen(false);
    }
  }, [clearTimers, disabled, open]);

  const scheduleOpen = useCallback(() => {
    if (disabled) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (open) return;
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
    }
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      if (portal) {
        setCoords(computePopoverPosition(anchorRef.current, placement));
      }
      setOpen(true);
    }, Math.max(0, intentDelayMs));
  }, [disabled, intentDelayMs, open, placement, portal]);

  const cancelOpenAndScheduleClose = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (!open) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, Math.max(0, closeDelayMs));
  }, [closeDelayMs, open]);

  const closeImmediately = useCallback(() => {
    clearTimers();
    setOpen(false);
  }, [clearTimers]);

  const handlePointerDown = useCallback(() => {
    pointerDownRef.current = true;
    closeImmediately();
  }, [closeImmediately]);

  const handleFocus = useCallback(() => {
    if (disabled) return;
    if (pointerDownRef.current) {
      pointerDownRef.current = false;
      return;
    }
    scheduleOpen();
  }, [disabled, scheduleOpen]);

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      pointerDownRef.current = false;
      const next = event.relatedTarget as Node | null;
      if (next && anchorRef.current?.contains(next)) return;
      closeImmediately();
    },
    [closeImmediately],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape' && open) {
        event.stopPropagation();
        closeImmediately();
      }
    },
    [closeImmediately, open],
  );

  const tone = session.statusTone ?? inferStatusTone(session.status);
  const resolvedStatusLabel = useMemo(
    () => session.statusLabel ?? sessionStatusLabel(t, session.status),
    [session.status, session.statusLabel, t],
  );

  const lastUser = (session.exchange?.lastUserMessage ?? session.lastUserMessage ?? '').trim();
  const lastAssistant = (
    session.exchange?.lastAssistantMessage ??
    session.lastAssistantMessage ??
    ''
  ).trim();
  const hasExchangeContent = Boolean(lastUser || lastAssistant);
  const hasExplicitEmptyExchange =
    (session.exchange !== undefined && session.exchange !== null) ||
    typeof session.lastUserMessage === 'string' ||
    typeof session.lastAssistantMessage === 'string' ||
    session.stepCount === 0;
  const showExchangeSection = hasExchangeContent || hasExplicitEmptyExchange;
  const hasUnread = Boolean(session.unread || (session.unreadCount && session.unreadCount > 0));
  const relativeTime = session.updatedAt ? formatRelativeTime(session.updatedAt, t) : null;
  const exactTime = session.updatedAt ? formatDateTime(session.updatedAt) : undefined;
  const hasSteps = typeof session.stepCount === 'number' && Number.isFinite(session.stepCount);
  const identityRows = [
    { key: 'session', label: t('workbench.rail.preview.sessionName'), value: session.title },
    { key: 'node', label: t('workbench.rail.preview.executionNode'), value: session.executionNode },
    { key: 'workdir', label: t('workbench.rail.preview.workingDir'), value: session.workingDir },
  ].filter((row): row is { key: string; label: string; value: string } =>
    typeof row.value === 'string' && row.value.trim().length > 0,
  );

  const handleCopyIdentity = (key: string, label: string, value: string) => {
    void copyText(formatIdentityCopy(label, value)).then((ok) => {
      setCopyFeedback({ key, ok });
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
      copyFeedbackTimerRef.current = window.setTimeout(() => {
        copyFeedbackTimerRef.current = null;
        setCopyFeedback(null);
      }, 1800);
    });
  };

  const popoverNode = open ? (
    <div
      id={popoverId}
      role="tooltip"
      aria-label={copy.previewAria(session.title)}
      data-testid={`session-hover-preview-${session.sessionId}`}
      className={`acf-w55-preview-popover${portal ? '' : ' acf-w55-preview-popover--inline'}`}
      style={portal ? coords : undefined}
      onMouseEnter={() => {
        if (closeTimerRef.current !== null) {
          window.clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
      }}
      onMouseLeave={cancelOpenAndScheduleClose}
    >
      <div className="acf-w55-preview-head">
        <p className="acf-w55-preview-title" data-testid="session-hover-preview-title">
          {session.title}
        </p>
        {hasUnread ? (
          <span className="acf-w55-preview-unread" data-testid="session-hover-preview-unread">
            <span className="acf-w55-preview-unread-dot" aria-hidden="true" />
            <span>{copy.unreadLabel(session.unreadCount)}</span>
          </span>
        ) : null}
      </div>

      <div className="acf-w55-preview-badges">
        {session.employeeName ? (
          <span
            className="acf-w55-preview-employee"
            data-testid="session-hover-preview-employee"
          >
            <RobotOutlined aria-hidden="true" />
            <span>
              {session.employeeRole
                ? `${session.employeeName} · ${session.employeeRole}`
                : session.employeeName}
            </span>
          </span>
        ) : null}

        <span
          className={`acf-w55-preview-status acf-w55-preview-status--${tone}`}
          data-testid="session-hover-preview-status"
        >
          <span className="acf-w55-preview-status-dot" aria-hidden="true" />
          <span>{resolvedStatusLabel}</span>
        </span>
      </div>

      {identityRows.length > 0 ? (
        <div className="acf-w55-preview-identity" data-testid="session-hover-preview-identity">
          {identityRows.map((row) => {
            const displayValue =
              row.key === 'workdir' ? truncateHeadKeepTail(row.value) : row.value;
            const isCopied = copyFeedback?.key === row.key && copyFeedback.ok;
            return (
              <div
                key={row.key}
                className="acf-w55-preview-identity-row"
                data-testid={`session-hover-preview-identity-${row.key}`}
              >
                <span className="acf-w55-preview-identity-label">{row.label}</span>
                <span
                  className="acf-w55-preview-identity-value"
                  title={row.value}
                  data-testid={`session-hover-preview-identity-value-${row.key}`}
                >
                  {displayValue}
                </span>
                <button
                  type="button"
                  className="acf-w55-preview-identity-copy"
                  data-testid={`session-hover-preview-copy-${row.key}`}
                  aria-label={t('workbench.rail.preview.copyLabel', { label: row.label })}
                  title={isCopied ? t('workbench.rail.preview.copied') : row.label}
                  onClick={() => handleCopyIdentity(row.key, row.label, row.value)}
                >
                  <CopyOutlined aria-hidden="true" />
                </button>
              </div>
            );
          })}
          <span role="status" aria-live="polite" className="acf-w55-preview-identity-feedback">
            {copyFeedback
              ? copyFeedback.ok
                ? t('workbench.rail.preview.copied')
                : t('workbench.rail.preview.copyFailed')
              : ''}
          </span>
        </div>
      ) : null}

      {showExchangeSection ? (
        <div className="acf-w55-preview-exchanges" data-testid="session-hover-preview-exchange">
          {hasExchangeContent ? (
            <>
              {lastUser ? (
                <div className="acf-w55-preview-turn">
                  <span className="acf-w55-preview-turn-role">{copy.userRole}</span>
                  <p className="acf-w55-preview-snippet" data-testid="session-hover-preview-user">
                    {lastUser}
                  </p>
                </div>
              ) : null}
              {lastAssistant ? (
                <div className="acf-w55-preview-turn">
                  <span className="acf-w55-preview-turn-role acf-w55-preview-turn-role--assistant">
                    {copy.assistantRole}
                  </span>
                  <p
                    className="acf-w55-preview-snippet"
                    data-testid="session-hover-preview-assistant"
                  >
                    {lastAssistant}
                  </p>
                </div>
              ) : null}
            </>
          ) : (
            <p className="acf-w55-preview-empty">{copy.emptyExchange}</p>
          )}
        </div>
      ) : null}

      <div className="acf-w55-preview-meta">
        {hasSteps ? (
          <span className="acf-w55-preview-meta-item" data-testid="session-hover-preview-steps">
            <OrderedListOutlined aria-hidden="true" />
            <span>{copy.stepsLabel(session.stepCount as number)}</span>
          </span>
        ) : (
          <span />
        )}

        {relativeTime ? (
          <span
            className="acf-w55-preview-meta-item"
            title={exactTime}
            data-testid="session-hover-preview-time"
          >
            <ClockCircleOutlined aria-hidden="true" />
            <span>{relativeTime}</span>
          </span>
        ) : null}
      </div>
    </div>
  ) : null;

  return (
    <div
      ref={anchorRef}
      className={`acf-w55-preview-anchor${className ? ` ${className}` : ''}`}
      data-testid={`session-hover-anchor-${session.sessionId}`}
      aria-describedby={open ? popoverId : undefined}
      onMouseEnter={scheduleOpen}
      onMouseLeave={cancelOpenAndScheduleClose}
      onPointerDown={handlePointerDown}
      onMouseDown={handlePointerDown}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    >
      {children}
      {popoverNode
        ? portal && typeof document !== 'undefined'
          ? createPortal(popoverNode, document.body)
          : popoverNode
        : null}
    </div>
  );
});

export default SessionHoverPreviewCard;
