/**
 * R16 — 审批「只读回执行」行（净室实现）。
 *
 * 裁决后紧跟审批卡追加一条只读行：写明「允许 / 始终允许 / 拒绝 + 附言 + 范围 / 策略指纹」。
 * 不重复审批卡已展示的 reason 文案；无任何按钮、不遮挡正文。
 * 数据来源见 approvalReceiptProjection：server=服务端终态事实，local=本地已提交待确认。
 */
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkbenchApprovalItem } from '../../../pages/workbench/types';
import {
  buildApprovalReceipts,
  type ApprovalReceiptEntry,
  type ApprovalReceiptProjection,
} from './approvalReceiptProjection';
import './approval-receipt.css';

function decisionLabel(t: (key: string) => string, decision: ApprovalReceiptEntry['decision']): string {
  switch (decision) {
    case 'grant':
      return t('workbench.approval.receipt.allowOnce');
    case 'grant-session':
      return t('workbench.approval.receipt.allowSession');
    case 'deny':
      return t('workbench.approval.receipt.deny');
    default:
      return t('workbench.approval.receipt.withdraw');
  }
}

export interface ApprovalDecisionReceiptsProps {
  items: readonly WorkbenchApprovalItem[];
  projections: Readonly<Record<string, ApprovalReceiptProjection>>;
}

function ApprovalDecisionReceiptsImpl({ items, projections }: ApprovalDecisionReceiptsProps) {
  const { t } = useTranslation();
  const receipts = buildApprovalReceipts(items, projections);
  if (receipts.length === 0) return null;
  return (
    <ol
      className="wb-r16-approval-receipts"
      data-testid="workbench-approval-receipts"
      aria-label={t('workbench.approval.receipt.aria')}
    >
      {receipts.map((entry) => (
        <li
          key={entry.approvalKey}
          className="wb-r16-approval-receipt"
          data-testid="workbench-approval-receipt"
          data-approval-key={entry.approvalKey}
          data-decision={entry.decision}
          data-source={entry.source}
        >
          <span className="wb-r16-approval-receipt-title">
            {t('workbench.approval.receipt.title')}
            {' · '}
            {entry.toolName}
            {' · '}
            {decisionLabel(t, entry.decision)}
          </span>
          {entry.scope === 'session' ? (
            <span className="wb-r16-approval-receipt-scope">
              {t('workbench.approval.receipt.scopeSession')}
            </span>
          ) : entry.scope === 'once' ? (
            <span className="wb-r16-approval-receipt-scope">
              {t('workbench.approval.receipt.scopeOnce')}
            </span>
          ) : null}
          {entry.fingerprint ? (
            <span className="wb-r16-approval-receipt-fingerprint">
              {t('workbench.approval.receipt.fingerprint', { fingerprint: entry.fingerprint })}
            </span>
          ) : null}
          {entry.note ? (
            <span className="wb-r16-approval-receipt-note">
              {t('workbench.approval.receipt.note', { note: entry.note })}
            </span>
          ) : null}
          <span className="wb-r16-approval-receipt-state" aria-live="polite">
            {entry.source === 'local'
              ? t('workbench.approval.receipt.pendingSync')
              : t('workbench.approval.receipt.confirmed')}
          </span>
        </li>
      ))}
    </ol>
  );
}

const ApprovalDecisionReceipts = memo(ApprovalDecisionReceiptsImpl);
ApprovalDecisionReceipts.displayName = 'ApprovalDecisionReceipts';

export default ApprovalDecisionReceipts;
