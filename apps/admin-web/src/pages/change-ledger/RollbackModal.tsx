import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Input, Modal, Typography } from 'antd';
import { changeLedgerApi, type LedgerEntry } from './api';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';

interface RollbackModalProps {
  open: boolean;
  entry: LedgerEntry | null;
  onClose: () => void;
  onSubmitted: () => void;
}

/**
 * 回滚确认弹窗：填写原因、展示漂移风险。
 * 后端返回 409 状态漂移冲突时，弹窗内给出二次确认入口，重试携带
 * `allowDiverged: true`。
 */
export default function RollbackModal({
  open,
  entry,
  onClose,
  onSubmitted,
}: RollbackModalProps) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [diverged, setDiverged] = useState(false);

  const handleClose = () => {
    if (submitting) return;
    setReason('');
    setDiverged(false);
    onClose();
  };

  const handleSubmit = async () => {
    if (!entry) return;
    setSubmitting(true);
    try {
      await changeLedgerApi.rollback(entry.id, {
        reason: reason.trim() || undefined,
        allowDiverged: diverged,
      });
      message.success(t('changeLedger.rollback.success'));
      onSubmitted();
      handleClose();
    } catch (err) {
      const errorCode =
        (err as { response?: { data?: { errorCode?: string } } })?.response?.data
          ?.errorCode;
      if (errorCode === 'change_ledger.state_diverged') {
        setDiverged(true);
      } else {
        showApiError(err);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={t('changeLedger.modal.title')}
      open={open}
      onCancel={handleClose}
      onOk={handleSubmit}
      okText={
        diverged
          ? t('changeLedger.modal.divergedConfirm')
          : t('changeLedger.modal.submit')
      }
      cancelText={t('changeLedger.modal.cancel')}
      confirmLoading={submitting}
      okButtonProps={{ danger: true }}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        {t('changeLedger.modal.risk')}
      </Typography.Paragraph>
      {diverged && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          title={t('changeLedger.modal.diverged')}
        />
      )}
      <Input.TextArea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder={t('changeLedger.modal.reason')}
        rows={3}
        maxLength={500}
        showCount
      />
    </Modal>
  );
}
