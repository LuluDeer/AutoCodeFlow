/**
 * R87-A3：收件箱「拒绝并说明理由」弹窗（从 InboxPage 主组件抽出，主函数 < 300 行）。
 */
import { Input, Modal, Typography } from 'antd';
import type { TFunction } from 'i18next';

const { Paragraph } = Typography;

export interface InboxRejectModalProps {
  t: TFunction;
  open: boolean;
  title: string;
  confirmLoading: boolean;
  reason: string;
  onReasonChange: (value: string) => void;
  onCancel: () => void;
  onOk: () => void;
}

export function InboxRejectModal({
  t,
  open,
  title,
  confirmLoading,
  reason,
  onReasonChange,
  onCancel,
  onOk,
}: InboxRejectModalProps) {
  return (
    <Modal
      open={open}
      title={t('inbox.rejectConfirm.title')}
      okText={t('inbox.rejectConfirm.okText')}
      okButtonProps={{ danger: true }}
      cancelText={t('inbox.action.cancel')}
      confirmLoading={confirmLoading}
      onCancel={onCancel}
      onOk={onOk}
    >
      <Paragraph style={{ marginTop: 8, wordBreak: 'break-word' }}>{title}</Paragraph>
      <Input.TextArea
        rows={3}
        aria-label={t('inbox.rejectConfirm.reasonPlaceholder')}
        value={reason}
        onChange={(e) => onReasonChange(e.target.value)}
        placeholder={t('inbox.rejectConfirm.reasonPlaceholder')}
      />
    </Modal>
  );
}
