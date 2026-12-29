/**
 * R16 — 消息旁四态发送反馈（发送中虚线环 → 待接收三点 → 已送达无标记 → 失败单行原因 + 原地重发）。
 * 不叠层遮挡正文：渲染在消息头部行内；状态与失败原因用 aria-live 表达；重发按钮 ≥24×24。
 */
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { RedoOutlined } from '@ant-design/icons';
import type { MessageDeliveryState } from './messageDelivery';
import './message-delivery.css';

export interface MessageDeliveryStatusProps {
  state: MessageDeliveryState | null;
  onRetry?: () => void;
}

function MessageDeliveryStatusImpl({ state, onRetry }: MessageDeliveryStatusProps) {
  const { t } = useTranslation();
  if (!state || state.phase === 'delivered') return null;

  if (state.phase === 'failed') {
    return (
      <span
        className="wb-r16-delivery wb-r16-delivery--failed"
        data-testid="workbench-delivery-status"
        data-phase="failed"
        role="status"
        aria-live="polite"
      >
        <span className="wb-r16-delivery-reason" title={state.reason}>
          {t('workbench.delivery.failed')}
          {state.reason ? ` · ${state.reason}` : ''}
        </span>
        {onRetry ? (
          <button
            type="button"
            className="wb-r16-delivery-retry"
            data-testid="workbench-delivery-retry"
            aria-label={t('workbench.delivery.retry')}
            title={t('workbench.delivery.retry')}
            onClick={onRetry}
          >
            <RedoOutlined aria-hidden="true" />
          </button>
        ) : null}
      </span>
    );
  }

  const sending = state.phase === 'sending';
  return (
    <span
      className={`wb-r16-delivery wb-r16-delivery--${state.phase}`}
      data-testid="workbench-delivery-status"
      data-phase={state.phase}
      role="status"
      aria-live="polite"
    >
      {sending ? (
        <span className="wb-r16-delivery-ring" aria-hidden="true" />
      ) : (
        <span className="wb-r16-delivery-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
      <span>{sending ? t('workbench.delivery.sending') : t('workbench.delivery.awaiting')}</span>
    </span>
  );
}

const MessageDeliveryStatus = memo(MessageDeliveryStatusImpl);
MessageDeliveryStatus.displayName = 'MessageDeliveryStatus';

export default MessageDeliveryStatus;
