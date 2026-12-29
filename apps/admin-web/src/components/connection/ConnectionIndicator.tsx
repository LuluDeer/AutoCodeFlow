/**
 * R80-U2 · 中台统一连接指示器（三态：online 不显示 / degraded 原因 + 倒计时 / offline 显式 + 手动重试）。
 * 与旧的 reconnect-reason chip 整合为同一出口，保证会话头至多一条连接提示。
 */
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { ReloadOutlined } from '@ant-design/icons';
import type { ConnectionReason, ConnectionState } from './connection-status';
import './connection-indicator.css';

export interface ConnectionIndicatorProps {
  state: ConnectionState;
  reason?: ConnectionReason | null;
  countdownSeconds?: number | null;
  manualOnly?: boolean;
  onRetry?: () => void;
  retrying?: boolean;
  /** 已重连原因文案：state=online 时展示（整合原 workbench-reconnect-reason chip） */
  recoveredReasonText?: string | null;
}

/** 静态键映射：避免动态 t(key) 触发 i18n-key-check 的动态键新增。 */
function reasonTextOf(t: (key: string) => string, reason: ConnectionReason | null): string {
  switch (reason) {
    case 'browser_offline': return t('workbench.connection.reason.browserOffline');
    case 'stream_lost': return t('workbench.connection.reason.streamLost');
    case 'stream_polling': return t('workbench.connection.reason.streamPolling');
    case 'stream_reconnecting': return t('workbench.connection.reason.streamReconnecting');
    case 'stream_connecting': return t('workbench.connection.reason.streamConnecting');
    case 'stale': return t('workbench.connection.reason.stale');
    default: return t('workbench.connection.reason.unknown');
  }
}

export const ConnectionIndicator = memo(function ConnectionIndicator({
  state,
  reason = null,
  countdownSeconds = null,
  manualOnly = false,
  onRetry,
  retrying = false,
  recoveredReasonText = null,
}: ConnectionIndicatorProps) {
  const { t } = useTranslation();

  if (state === 'online') {
    if (!recoveredReasonText) return null;
    return (
      <span
        className="cx-chip cxwb-meta-chip"
        data-testid="workbench-reconnect-reason"
        role="status"
        title={t('workbench.stream.reconnected', { reason: recoveredReasonText })}
      >
        {t('workbench.stream.reconnected', { reason: recoveredReasonText })}
      </span>
    );
  }

  const headline = state === 'offline'
    ? t('workbench.connection.offline')
    : t('workbench.connection.degraded');
  const hint = manualOnly
    ? t('workbench.connection.manualOnly')
    : countdownSeconds !== null
      ? t('workbench.connection.retryIn', { seconds: countdownSeconds })
      : null;
  const dotClass = state === 'offline' ? 'cx-dot cx-dot--danger' : 'cx-dot cx-dot--warn';
  const reasonText = reasonTextOf(t, reason);
  const summary = `${headline} · ${reasonText}`;
  const fullText = hint ? `${summary} · ${hint}` : summary;
  return (
    <span
      className={`cx-chip cxwb-meta-chip cxwb-connection-indicator`}
      data-testid="workbench-connection-status"
      data-state={state}
      data-reason={reason ?? undefined}
      data-manual={manualOnly ? 'true' : 'false'}
      role="status"
      aria-live="polite"
      aria-label={summary}
      title={fullText}
    >
      <span className={dotClass} aria-hidden="true" />
      <span className="cxwb-connection-text" aria-label={summary}>
        <span className="cxwb-connection-headline">{headline}</span>
        <span className="cxwb-connection-reason">{' · '}{reasonText}</span>
      </span>
      {hint ? (
        <span className="cxwb-connection-hint" data-testid="workbench-connection-status-hint">{hint}</span>
      ) : null}
      {onRetry ? (
        <button
          type="button"
          className="cxwb-connection-retry"
          data-testid="workbench-connection-status-retry"
          aria-label={t('workbench.connection.retryAria')}
          title={t('workbench.connection.retry')}
          onClick={onRetry}
          disabled={retrying}
        >
          <ReloadOutlined className="cxwb-connection-retry-icon" aria-hidden="true" />
          <span className="cxwb-connection-retry-label">{t('workbench.connection.retry')}</span>
        </button>
      ) : null}
    </span>
  );
});

export default ConnectionIndicator;