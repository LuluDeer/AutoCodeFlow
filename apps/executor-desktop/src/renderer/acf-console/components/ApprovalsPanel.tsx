/** AcfConsole 待审批区：授权/拒绝、拒绝理由输入与逐行重试。 */
import React from 'react';
import { approvalStatusToken } from '../view-model';
import type { ApprovalView } from '../types';
import { ErrorBar, SectionCard, StatusBadge, shortId, t } from './shared';

export interface ApprovalsPanelProps {
  items: ApprovalView[];
  loading: boolean;
  error: string | null;
  rowBusy: string | null;
  rowErrors: Record<string, string | null>;
  denyReasons: Record<string, string>;
  onRefresh: () => void;
  onDecide: (item: ApprovalView, decision: 'grant' | 'deny') => void;
  onDenyReasonChange: (identity: string, reason: string) => void;
  onRetryRow: (key: string) => void;
}

export default function ApprovalsPanel({
  items,
  loading,
  error,
  rowBusy,
  rowErrors,
  denyReasons,
  onRefresh,
  onDecide,
  onDenyReasonChange,
  onRetryRow,
}: ApprovalsPanelProps): React.JSX.Element {
  return (
    <SectionCard
      title={t('acfConsole.approval.title')}
      desc={t('acfConsole.approval.desc')}
      loading={loading}
      error={error}
      onRefresh={onRefresh}
    >
      {items.length === 0 ? (
        <p className="acfc-empty" role="status">{t('acfConsole.approval.empty')}</p>
      ) : (
        <ul className="acfc-list">
          {items.map((item) => {
            const errorKey = `approval:${item.identity}`;
            const busy = rowBusy === errorKey;
            return (
              <li className="acfc-row" key={item.identity}>
                <div className="acfc-row-main">
                  <div className="acfc-row-title">
                    <strong>{shortId(item.sessionId)} · {item.key}</strong>
                    <StatusBadge
                      token={approvalStatusToken(item.status)}
                      label={t(`acfConsole.status.${approvalStatusToken(item.status)}`)}
                    />
                  </div>
                  <div className="acfc-meta">
                    {item.toolName ? `${t('acfConsole.label.tool')}: ${item.toolName}` : ''}
                    {item.createdAt ? ` · ${item.createdAt}` : ''}
                  </div>
                  {item.reason ? <p className="acfc-row-note">{t('acfConsole.label.reason')}: {item.reason}</p> : null}
                </div>
                <div className="acfc-row-actions">
                  <input
                    className="acfc-input"
                    value={denyReasons[item.identity] ?? ''}
                    placeholder={t('acfConsole.approval.reasonPlaceholder')}
                    onChange={(e) => onDenyReasonChange(item.identity, e.target.value)}
                    disabled={Boolean(rowBusy)}
                  />
                  <button
                    type="button"
                    className="acfc-btn acfc-btn-primary"
                    disabled={Boolean(rowBusy)}
                    onClick={() => onDecide(item, 'grant')}
                  >
                    {busy ? t('acfConsole.action.working') : t('acfConsole.action.grant')}
                  </button>
                  <button
                    type="button"
                    className="acfc-btn acfc-btn-danger"
                    disabled={Boolean(rowBusy)}
                    onClick={() => onDecide(item, 'deny')}
                  >
                    {t('acfConsole.action.deny')}
                  </button>
                </div>
                <ErrorBar message={rowErrors[errorKey] ?? null} onRetry={() => onRetryRow(errorKey)} />
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}
