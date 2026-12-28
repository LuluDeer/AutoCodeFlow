/**
 * Wave 57 FE-7 — WorkbenchConnectionBanner (from `R8` + `R10`).
 *
 * Non-jarring SSE stream health banner for the AI Workbench timeline:
 * - Zero layout height when `state === 'live'` (no CLS / layout shift).
 * - Shows reconnecting attempt count + `[Reconnect]` action during
 *   `connecting` / `reconnecting`.
 * - Shows degraded polling indicator + `[Reconnect]` action during `polling`.
 * - Displays an auto-dismissing 2s `"Stream resumed"` confirmation pill
 *   floating above zero layout height when recovering back to `live`.
 */
import {
  memo,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  CheckCircleOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { DotMatrixPhaseIndicator } from './TurnToolGroupCard';
import './workbench-streaming-wave57.css';

export type ConnectionBannerState = 'live' | 'connecting' | 'reconnecting' | 'polling';

export interface WorkbenchConnectionBannerProps {
  /** Current SSE transport state (`live` hides banner with zero layout height). */
  state: ConnectionBannerState;
  /** Reconnection attempt counter (1-based; defaults to 1 in `reconnecting` state). */
  attempt?: number;
  /** Optional polling cadence shown in `polling` degraded state (in milliseconds). */
  pollIntervalMs?: number | null;
  /** Optional short diagnostic detail shown alongside the status text. */
  detail?: string | null;
  /** Disables the `[Reconnect]` button while a manual reconnect is in flight. */
  reconnecting?: boolean;
  /** Invoked when the operator clicks `[Reconnect]`. */
  onReconnect?: () => void;
  /** Auto-dismiss delay for the `"Stream resumed"` confirmation pill (default 2000ms). */
  resumedDurationMs?: number;
  /** Optional explicit locale override (`'zh' | 'en'`). */
  locale?: 'zh' | 'en';
  className?: string;
  style?: CSSProperties;
}

export const DEFAULT_STREAM_RESUMED_MS = 2000;

interface ConnectionBannerCopy {
  readonly connectingTitle: string;
  readonly reconnectingTitle: string;
  readonly pollingTitle: string;
  readonly pollingSub: string;
  readonly pollingInterval: (sec: string) => string;
  readonly attemptLabel: (n: number) => string;
  readonly reconnectBtn: string;
  readonly resumedPill: string;
  readonly regionAria: string;
}

const EN_COPY: ConnectionBannerCopy = {
  connectingTitle: 'Connecting live stream',
  reconnectingTitle: 'Stream interrupted · Reconnecting',
  pollingTitle: 'Degraded polling mode',
  pollingSub: 'Live stream unavailable, syncing via polling',
  pollingInterval: (sec) => `every ${sec}s`,
  attemptLabel: (n) => `Attempt ${n}`,
  reconnectBtn: 'Reconnect',
  resumedPill: 'Stream resumed',
  regionAria: 'Live stream connection status',
};

const ZH_COPY: ConnectionBannerCopy = {
  connectingTitle: '正在连接实时流',
  reconnectingTitle: '实时流中断 · 正在重连',
  pollingTitle: '降级轮询模式',
  pollingSub: '实时流暂不可用，已自动切换为定时轮询',
  pollingInterval: (sec) => `每 ${sec} 秒`,
  attemptLabel: (n) => `第 ${n} 次尝试`,
  reconnectBtn: '立即重连',
  resumedPill: '实时流已恢复',
  regionAria: '实时流连接状态',
};

function formatPollSec(ms: number): string {
  const sec = ms / 1000;
  return Number.isInteger(sec) ? String(sec) : sec.toFixed(1);
}

export const WorkbenchConnectionBanner = memo(function WorkbenchConnectionBanner({
  state,
  attempt,
  pollIntervalMs,
  detail,
  reconnecting = false,
  onReconnect,
  resumedDurationMs = DEFAULT_STREAM_RESUMED_MS,
  locale,
  className,
  style,
}: WorkbenchConnectionBannerProps) {
  const { i18n } = useTranslation();
  const resolvedLocale: 'zh' | 'en' =
    locale ?? (i18n.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en');
  const copy = resolvedLocale === 'zh' ? ZH_COPY : EN_COPY;

  const prevStateRef = useRef<ConnectionBannerState>(state);
  const [showResumed, setShowResumed] = useState(false);

  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = state;
    if (state === 'live' && prev !== 'live') {
      setShowResumed(true);
    } else if (state !== 'live') {
      setShowResumed(false);
    }
  }, [state]);

  useEffect(() => {
    if (!showResumed || state !== 'live') return undefined;
    const timer = window.setTimeout(() => {
      setShowResumed(false);
    }, Math.max(0, resumedDurationMs));
    return () => window.clearTimeout(timer);
  }, [showResumed, state, resumedDurationMs]);

  if (state === 'live') {
    const slotClass = [
      'acf-w57-conn-slot',
      showResumed ? 'acf-w57-conn-slot--resumed' : 'acf-w57-conn-slot--hidden',
      className ?? '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        className={slotClass}
        style={style}
        data-testid="workbench-connection-banner"
        data-state="live"
        data-visible={showResumed ? 'resumed' : 'false'}
        aria-hidden={!showResumed || undefined}
      >
        {showResumed ? (
          <div
            role="status"
            aria-live="polite"
            className="acf-w57-conn-resumed-pill"
            data-testid="workbench-connection-resumed-pill"
          >
            <CheckCircleOutlined aria-hidden="true" />
            <span>{copy.resumedPill}</span>
          </div>
        ) : null}
      </div>
    );
  }

  const normalizedAttempt =
    typeof attempt === 'number' && Number.isFinite(attempt) && attempt > 0
      ? Math.floor(attempt)
      : state === 'reconnecting'
        ? 1
        : 0;

  const title =
    state === 'connecting'
      ? copy.connectingTitle
      : state === 'reconnecting'
        ? copy.reconnectingTitle
        : copy.pollingTitle;

  const phase =
    state === 'connecting'
      ? 'thinking'
      : state === 'reconnecting'
        ? 'degraded'
        : 'waiting';

  const pollHint =
    state === 'polling' &&
    typeof pollIntervalMs === 'number' &&
    Number.isFinite(pollIntervalMs) &&
    pollIntervalMs > 0
      ? copy.pollingInterval(formatPollSec(pollIntervalMs))
      : null;

  return (
    <div
      className={['acf-w57-conn-slot', className ?? ''].filter(Boolean).join(' ')}
      style={style}
      data-testid="workbench-connection-banner"
      data-state={state}
      data-visible="true"
    >
      <div
        role="status"
        aria-live="polite"
        aria-label={copy.regionAria}
        className={`acf-w57-conn-banner acf-w57-conn-banner--${state}`}
      >
        <div className="acf-w57-conn-lead">
          <DotMatrixPhaseIndicator
            phase={phase}
            testId="workbench-connection-indicator"
          />
          <div className="acf-w57-conn-text">
            <span className="acf-w57-conn-title" data-testid="workbench-connection-title">
              {title}
            </span>
            {state === 'polling' ? (
              <span className="acf-w57-conn-meta" data-testid="workbench-connection-polling-meta">
                {copy.pollingSub}
                {pollHint ? ` · ${pollHint}` : ''}
              </span>
            ) : null}
            {normalizedAttempt > 0 ? (
              <span className="acf-w57-conn-attempt" data-testid="workbench-connection-attempt">
                {copy.attemptLabel(normalizedAttempt)}
              </span>
            ) : null}
            {detail ? (
              <span className="acf-w57-conn-meta">{detail}</span>
            ) : null}
          </div>
        </div>

        <button
          type="button"
          className="acf-w57-conn-reconnect-btn"
          data-testid="workbench-connection-reconnect-btn"
          disabled={reconnecting}
          onClick={() => onReconnect?.()}
        >
          <ReloadOutlined aria-hidden="true" />
          <span>{copy.reconnectBtn}</span>
        </button>
      </div>
    </div>
  );
});

export default WorkbenchConnectionBanner;
