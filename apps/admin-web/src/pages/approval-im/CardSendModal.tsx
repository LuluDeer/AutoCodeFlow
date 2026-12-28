import { useEffect, useState } from 'react';
import { Input, Modal, Select, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import { sendCard } from './api';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type { ApprovalSource, CardChannel } from './types';

const SOURCES: ApprovalSource[] = ['agent_approval', 'employee_grant_request'];
const CHANNELS: CardChannel[] = ['dingtalk', 'feishu', 'webhook'];

/**
 * 推送审批卡片弹窗。字段口径对齐后端 SendCardDto：
 * source / approvalId 必填；channel 缺省由后端取首个已配置渠道；recipient 可空。
 * 可由外部 `source` / `sourceId` 预填（嵌入审批中心列表时使用）。
 */
export function CardSendModal({
  open,
  source: presetSource,
  sourceId,
  onClose,
  onSent,
}: {
  open: boolean;
  source?: ApprovalSource;
  sourceId?: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const { t } = useTranslation();
  const [source, setSource] = useState<ApprovalSource | undefined>(presetSource);
  const [approvalId, setApprovalId] = useState(sourceId ?? '');
  const [channel, setChannel] = useState<CardChannel | undefined>();
  const [recipient, setRecipient] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSource(presetSource);
    setApprovalId(sourceId ?? '');
    setChannel(undefined);
    setRecipient('');
  }, [open, presetSource, sourceId]);

  const sourceOptions = SOURCES.map((v) => ({
    value: v,
    label: t(`approvalIm.source.${v}`),
  }));
  const channelOptions = CHANNELS.map((c) => ({
    value: c,
    label: t(`approvalIm.channel.${c}`),
  }));

  const submit = async () => {
    if (!source || !approvalId.trim()) {
      message.warning(t('approvalIm.form.approvalId'));
      return;
    }
    setSubmitting(true);
    try {
      await sendCard({
        source,
        id: approvalId.trim(),
        channel,
        recipient: recipient.trim() || undefined,
      });
      message.success(t('approvalIm.button.success'));
      onSent();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const sourceDisabled = presetSource != null;

  return (
    <Modal
      title={t('approvalIm.panel.send')}
      open={open}
      onCancel={onClose}
      onOk={() => void submit()}
      okText={t('approvalIm.form.submit')}
      confirmLoading={submitting}
      destroyOnHidden
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <div>
          <div>{t('approvalIm.form.source')}</div>
          <Select
            value={source}
            disabled={sourceDisabled}
            style={{ width: '100%' }}
            onChange={(v) => setSource(v)}
            options={sourceOptions}
          />
        </div>
        <div>
          <div>{t('approvalIm.form.approvalId')}</div>
          <Input
            value={approvalId}
            disabled={sourceId != null}
            onChange={(e) => setApprovalId(e.target.value)}
            maxLength={64}
          />
        </div>
        <div>
          <div>{t('approvalIm.form.channel')}</div>
          <Select
            allowClear
            value={channel}
            style={{ width: '100%' }}
            onChange={(v) => setChannel(v)}
            options={channelOptions}
          />
        </div>
        <div>
          <div>{t('approvalIm.form.recipient')}</div>
          <Input
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            maxLength={128}
          />
        </div>
      </Space>
    </Modal>
  );
}
