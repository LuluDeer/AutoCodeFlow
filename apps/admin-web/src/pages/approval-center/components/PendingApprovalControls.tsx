import {
  Button,
  Input,
  Modal,
  Popconfirm,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

export function PendingBatchBar({
  selectedCount,
  submitting,
  onApprove,
  onOpenDeny,
}: {
  selectedCount: number;
  submitting: boolean;
  onApprove: () => void;
  onOpenDeny: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="acf-ac-batch-bar">
      <Typography.Text type="secondary">
        {t('approvalCenter.batch.selected', { count: selectedCount })}
      </Typography.Text>
      <Popconfirm
        disabled={selectedCount === 0 || submitting}
        title={t('approvalCenter.batch.approveConfirm', {
          count: selectedCount,
        })}
        onConfirm={onApprove}
      >
        <Button
          type="primary"
          disabled={selectedCount === 0}
          loading={submitting}
        >
          {t('approvalCenter.batch.approve')}
        </Button>
      </Popconfirm>
      <Button
        danger
        disabled={selectedCount === 0}
        loading={submitting}
        onClick={onOpenDeny}
      >
        {t('approvalCenter.batch.deny')}
      </Button>
    </div>
  );
}

export function PendingDenyModal({
  open,
  reason,
  submitting,
  onChangeReason,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  reason: string;
  submitting: boolean;
  onChangeReason: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      title={t('approvalCenter.batch.denyTitle')}
      open={open}
      onCancel={onCancel}
      onOk={onConfirm}
      okText={t('approvalCenter.batch.deny')}
      confirmLoading={submitting}
    >
      <Input.TextArea
        rows={3}
        aria-label={t('approvalCenter.batch.denyReasonPlaceholder')}
        value={reason}
        onChange={(e) => onChangeReason(e.target.value)}
        placeholder={t('approvalCenter.batch.denyReasonPlaceholder')}
        maxLength={500}
      />
    </Modal>
  );
}
