/**
 * R87-A3：待审批表格展开行（过期提示 + 风险高亮卡）——从 PendingApprovalTable 主组件抽出（主函数 < 300 行）。
 */
import { Typography } from 'antd';
import type { TFunction } from 'i18next';
import ApprovalRiskHighlightCard from '../../../components/approvals/ApprovalRiskHighlightCard';
import type { ApprovalItem } from '../types';
import { isApprovalExpired } from '../expiry';
import { buildApprovalRiskInput } from './approval-risk';

export interface PendingApprovalExpandedRowProps {
  row: ApprovalItem;
  t: TFunction;
  acting: boolean;
  onApprove: (row: ApprovalItem) => void;
  onReject: (row: ApprovalItem) => void;
}

export function PendingApprovalExpandedRow({
  row,
  t,
  acting,
  onApprove,
  onReject,
}: PendingApprovalExpandedRowProps) {
  const expired = isApprovalExpired(row);
  return (
    <div title={expired ? t('approvalCenter.expiry.actionDisabled') : undefined}>
      {expired ? (
        <Typography.Text
          type="danger"
          data-testid="approval-expired-hint"
          style={{ display: 'block', marginBottom: 8 }}
        >
          {t('approvalCenter.expiry.actionDisabled')}
        </Typography.Text>
      ) : null}
      <ApprovalRiskHighlightCard
        {...buildApprovalRiskInput(row)}
        pending
        acting={acting}
        disabled={expired}
        confirmMode="auto"
        onConfirmApprove={() => {
          if (isApprovalExpired(row)) return;
          onApprove(row);
        }}
        onReject={() => {
          if (isApprovalExpired(row)) return;
          onReject(row);
        }}
      />
    </div>
  );
}
