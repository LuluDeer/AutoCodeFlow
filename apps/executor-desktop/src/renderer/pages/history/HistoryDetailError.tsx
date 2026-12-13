import React, { useState } from 'react';
import {
  historyErrorView,
  isLongErrorMessage,
  terminalReasonOf,
  type HistoryRecordLike,
  type TerminalReason,
} from './history-nav';

type Translate = (key: string, ...args: (string | number | boolean)[]) => string;

const REASON_KEY: Record<TerminalReason, string> = {
  canceled: 'historyx.detail.reason.canceled',
  timeout: 'historyx.detail.reason.timeout',
  killed: 'historyx.detail.reason.killed',
  failed: 'historyx.detail.reason.failed',
};

/**
 * HD-01/HD-02/HD-05：结束原因与错误文本。
 *  - 只有真正的 errorMessage 进红框；仅 exitCode 不给红框、不重复事实区；
 *  - 取消/超时/被杀显示结构化原因；
 *  - 长错误默认折叠到约 6 行，动作区保持在首屏。
 */
export default function HistoryDetailError({ record, t }: {
  record: HistoryRecordLike;
  t: Translate;
}) {
  const [expanded, setExpanded] = useState(false);
  const view = historyErrorView(record);
  const reason = view.reason ?? terminalReasonOf(record);
  const errorText = view.errorText ?? '';
  const long = view.kind === 'error' && isLongErrorMessage(errorText);
  const reasonOnly = view.kind === 'reason';

  return (
    <section className="historyx-section" data-testid="history-detail-error">
      <h3 className="historyx-section-title">
        {reasonOnly ? t('historyx.detail.reasonTitle') : t('historyx.detail.error')}
      </h3>
      {view.kind === 'error' && (
        <>
          {reason && reason !== 'failed' && (
            <span className={`historyx-reason-chip historyx-detail-reason is-${reason}`} data-reason={reason}>{t(REASON_KEY[reason])}</span>
          )}
          <div className={`historyx-error-clip${long && !expanded ? ' is-collapsed' : ''}`}>
            <p className="historyx-detail-error">{errorText}</p>
          </div>
          {long && (
            <button
              type="button"
              className="historyx-error-toggle"
              onClick={() => setExpanded((value) => !value)}
              aria-expanded={expanded}
            >
              {t(expanded ? 'historyx.detail.errorCollapse' : 'historyx.detail.errorExpand')}
            </button>
          )}
        </>
      )}
      {view.kind === 'reason' && (
        <p className="historyx-detail-reason" data-reason={view.reason}>
          <span className="badge badge-offline">{t(REASON_KEY[view.reason ?? 'failed'])}</span>
        </p>
      )}
      {view.kind === 'neutral' && (
        <p className="historyx-detail-noerror">
          {record.status === 'failed' ? t('historyx.detail.noErrorDetail') : t('historyx.detail.noError')}
        </p>
      )}
    </section>
  );
}
