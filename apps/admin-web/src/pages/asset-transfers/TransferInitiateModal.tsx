import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Form, Input, Modal, Select, Space, Typography } from 'antd';
import { assetTransfersApi, type AssetTransferItem } from '../../api/assetTransfers';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import ItemDetailList from './ItemDetailList';

const { Paragraph, Text } = Typography;

interface TransferInitiateModalProps {
  open: boolean;
  currentUserId: number | undefined;
  userNames: Record<number, string>;
  onClose: () => void;
  onCreated: () => void;
}

/**
 * W4-4：发起移交弹窗。选择原持有人（本人默认，管理员可改）与接收人，
 * 先预览资产明细，填写原因后发起。提交成功后回调父级刷新列表。
 */
export default function TransferInitiateModal({
  open,
  currentUserId,
  userNames,
  onClose,
  onCreated,
}: TransferInitiateModalProps) {
  const { t } = useTranslation();
  const [fromUserId, setFromUserId] = useState<number | undefined>(currentUserId);
  const [toUserId, setToUserId] = useState<number | undefined>();
  const [reason, setReason] = useState('');
  const [previewItems, setPreviewItems] = useState<AssetTransferItem[]>([]);
  const [previewing, setPreviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const options = Object.entries(userNames).map(([id, username]) => ({
    value: Number(id),
    label: username,
  }));

  const reset = () => {
    setFromUserId(currentUserId);
    setToUserId(undefined);
    setReason('');
    setPreviewItems([]);
  };

  const handlePreview = async () => {
    if (!fromUserId) return;
    setPreviewing(true);
    try {
      const result = await assetTransfersApi.preview(fromUserId);
      setPreviewItems(result.items);
    } catch (err) {
      showApiError(err);
    } finally {
      setPreviewing(false);
    }
  };

  const handleCreate = async () => {
    if (!fromUserId || !toUserId) return;
    setSubmitting(true);
    try {
      await assetTransfersApi.create({
        fromUserId,
        toUserId,
        reason: reason.trim() || undefined,
      });
      message.success(t('assetTransfers.success.created'));
      reset();
      onClose();
      onCreated();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t('assetTransfers.modal.createTitle')}
      okText={t('assetTransfers.modal.confirmSubmit')}
      cancelText={t('assetTransfers.modal.cancel')}
      confirmLoading={submitting}
      destroyOnHidden
      onCancel={onClose}
      footer={
        <Space orientation="vertical">
          <Space>
            <Button onClick={onClose}>{t('assetTransfers.modal.cancel')}</Button>
            <Button loading={previewing} onClick={() => void handlePreview()}>
              {t('assetTransfers.action.preview')}
            </Button>
            <Button
              type="primary"
              loading={submitting}
              disabled={!fromUserId || !toUserId}
              onClick={() => void handleCreate()}
            >
              {t('assetTransfers.modal.confirmSubmit')}
            </Button>
          </Space>
        </Space>
      }
    >
      <Form layout="vertical">
        <Form.Item label={t('assetTransfers.field.from')}>
          <Select
            value={fromUserId}
            onChange={setFromUserId}
            options={options}
            placeholder={t('assetTransfers.placeholder.from')}
            showSearch
            optionFilterProp="label"
          />
        </Form.Item>
        <Form.Item label={t('assetTransfers.field.to')}>
          <Select
            value={toUserId}
            onChange={setToUserId}
            options={options}
            placeholder={t('assetTransfers.placeholder.to')}
            showSearch
            optionFilterProp="label"
          />
        </Form.Item>
        <Form.Item label={t('assetTransfers.field.reason')}>
          <Input.TextArea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={200}
            showCount
            placeholder={t('assetTransfers.placeholder.reason')}
          />
        </Form.Item>
        {previewItems.length > 0 && (
          <Paragraph>
            <Text type="secondary">
              {t('assetTransfers.preview.summary', {
                count: previewItems.length,
                total: previewItems.reduce((sum, i) => sum + i.count, 0),
              })}
            </Text>
            <ItemDetailList items={previewItems} />
          </Paragraph>
        )}
      </Form>
    </Modal>
  );
}
