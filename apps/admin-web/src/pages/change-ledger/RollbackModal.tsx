import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Input, Modal, Typography } from 'antd';
import { changeLedgerApi, type LedgerEntry } from './api';
import { resolveRollbackTarget } from './rollbackTarget';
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
  // 单飞锁：同一弹窗一次只允许一个在途回滚（连点/程序化重复触发只发一次请求）。
  const inFlightRef = useRef(false);
  const target = resolveRollbackTarget(entry);

  const handleClose = () => {
    if (submitting) return;
    setReason('');
    setDiverged(false);
    onClose();
  };

  const handleSubmit = async () => {
    if (!entry || inFlightRef.current) return;
    inFlightRef.current = true;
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
      if (errorCode === 'CHANGE_LEDGER_STATE_DIVERGED') {
        setDiverged(true);
      } else {
        showApiError(err);
      }
    } finally {
      inFlightRef.current = false;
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
      {target && (
        <Typography.Paragraph
          strong
          data-testid="change-ledger-rollback-target"
          style={{ marginBottom: 12 }}
        >
          {target.kind === 'asset-version'
            ? t('changeLedger.modal.targetAssetVersion', { version: target.version })
            : t('changeLedger.modal.targetLedgerVersion', { version: target.version })}
        </Typography.Paragraph>
      )}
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
