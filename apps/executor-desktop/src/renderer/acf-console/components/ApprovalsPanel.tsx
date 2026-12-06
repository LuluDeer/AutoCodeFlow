/** AcfConsole 待审批区：授权/拒绝、拒绝理由输入与逐行重试。 */
import React from 'react';
import { approvalStatusToken } from '../view-model';
import type { ApprovalView } from '../types';
import { tGate } from '../texts-gate';
import { ErrorBar, SectionCard, StatusBadge, shortId, t } from './shared';

export interface ApprovalsPanelProps {
  /** 审批端点类级 ADMIN-only；false 时整区只读并隐藏所有决策按钮。 */
  admin: boolean;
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
  admin,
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
      refreshHidden={!admin}
    >
      {!admin ? (
        <p className="acfc-hint" role="status" data-testid="acfc-gate-approvals">
          <strong>{tGate('gate.adminRequired')}</strong> · {tGate('gate.approvals')}
        </p>
      ) : items.length === 0 ? (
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
                    aria-label={t('acfConsole.approval.reasonPlaceholder')}
                    onChange={(e) => onDenyReasonChange(item.identity, e.target.value)}
                    disabled={Boolean(rowBusy)}
                  />
                  <button
                    type="button"
                    className="acfc-btn acfc-btn-primary"
                    data-testid={`acfc-approval-grant-${item.identity}`}
                    disabled={Boolean(rowBusy)}
                    onClick={() => onDecide(item, 'grant')}
                  >
                    {busy ? t('acfConsole.action.working') : t('acfConsole.action.grant')}
                  </button>
                  <button
                    type="button"
                    className="acfc-btn acfc-btn-danger"
                    data-testid={`acfc-approval-deny-${item.identity}`}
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
