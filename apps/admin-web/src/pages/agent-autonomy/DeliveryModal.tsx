/**
 * W3-3：新建 / 编辑定时投递任务 Modal。
 *
 * 字段对齐后端 CreateDeliveryDto / UpdateDeliveryDto：prompt（必填）、scheduleType
 * （once/cron）、once 用 runAt、cron 用 cronExpression、timezone 可选。前端只做形状
 * 闸门，非法 cron 表达式由后端解析拒建。
 */
import { useEffect, useState } from 'react';
import { Button, Form, Input, Modal, Select, Space, DatePicker } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';
import {
  agentAutonomyApi,
  type DeliveryScheduleType,
  type ScheduledDelivery,
} from './api';
import { showApiError } from '../../utils/error';

interface DeliveryModalProps {
  open: boolean;
  /** 目标会话 ID；编辑已有任务时由后端保留，本字段可为空。 */
  sessionId: string;
  /** 传入则为编辑，否则为新建。 */
  editing: ScheduledDelivery | null;
  onClose: () => void;
  onSubmitted: () => void;
}

interface DeliveryFormValues {
  prompt: string;
  scheduleType: DeliveryScheduleType;
  runAt: Dayjs | null;
  cronExpression?: string;
  timezone?: string;
}

export default function DeliveryModal({
  open,
  sessionId,
  editing,
  onClose,
  onSubmitted,
}: DeliveryModalProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm<DeliveryFormValues>();
  const scheduleType = Form.useWatch('scheduleType', form);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      form.setFieldsValue({
        prompt: editing.prompt,
        scheduleType: editing.scheduleType,
        runAt: editing.runAt ? dayjs(editing.runAt) : null,
        cronExpression: editing.cronExpression ?? undefined,
        timezone: editing.timezone ?? undefined,
      });
    } else {
      form.setFieldsValue({
        prompt: '',
        scheduleType: 'once',
        runAt: null,
        cronExpression: undefined,
        timezone: undefined,
      });
    }
  }, [open, editing, form]);

  const handleSubmit = async () => {
    const values = await form.validateFields();
    setBusy(true);
    try {
      const payload =
        values.scheduleType === 'once'
          ? {
              prompt: values.prompt.trim(),
              scheduleType: 'once' as const,
              runAt: values.runAt ? values.runAt.toISOString() : undefined,
            }
          : {
              prompt: values.prompt.trim(),
              scheduleType: 'cron' as const,
              cronExpression: values.cronExpression?.trim() || undefined,
              timezone: values.timezone?.trim() || undefined,
            };
      if (editing) {
        await agentAutonomyApi.updateDelivery(editing.id, payload);
      } else {
        await agentAutonomyApi.createDelivery(sessionId, payload);
      }
      onSubmitted();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t('agentAutonomy.delivery.createButton')}
      onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>{t('agentAutonomy.common.cancel')}</Button>
          <Button type="primary" loading={busy} onClick={handleSubmit}>
            {t(editing ? 'agentAutonomy.common.save' : 'agentAutonomy.common.submit')}
          </Button>
        </Space>
      }
    >
      <Form form={form} layout="vertical">
        <Form.Item
          name="prompt"
          label={t('agentAutonomy.delivery.promptLabel')}
          rules={[
            { required: true, message: t('agentAutonomy.delivery.promptPlaceholder') },
            { max: 4000, message: t('agentAutonomy.delivery.promptLabel') },
          ]}
        >
          <Input.TextArea
            rows={4}
            maxLength={4000}
            showCount
            placeholder={t('agentAutonomy.delivery.promptPlaceholder')}
          />
        </Form.Item>
        <Form.Item
          name="scheduleType"
          label={t('agentAutonomy.delivery.scheduleType')}
        >
          <Select
            options={[
              { value: 'once', label: t('agentAutonomy.delivery.typeOnce') },
              { value: 'cron', label: t('agentAutonomy.delivery.typeCron') },
            ]}
          />
        </Form.Item>
        {scheduleType === 'once' ? (
          <Form.Item
            name="runAt"
            label={t('agentAutonomy.delivery.runAtLabel')}
            rules={[{ required: true, message: t('agentAutonomy.delivery.runAtPlaceholder') }]}
          >
            <DatePicker showTime style={{ width: '100%' }} placeholder={t('agentAutonomy.delivery.runAtPlaceholder')} />
          </Form.Item>
        ) : (
          <>
            <Form.Item
              name="cronExpression"
              label={t('agentAutonomy.delivery.cronLabel')}
              rules={[
                { required: true, message: t('agentAutonomy.delivery.cronPlaceholder') },
                { max: 128, message: t('agentAutonomy.delivery.cronLabel') },
              ]}
              extra={t('agentAutonomy.delivery.cronHint')}
            >
              <Input maxLength={128} placeholder={t('agentAutonomy.delivery.cronPlaceholder')} />
            </Form.Item>
            <Form.Item name="timezone" label={t('agentAutonomy.delivery.timezoneLabel')}>
              <Input maxLength={64} placeholder={t('agentAutonomy.delivery.timezonePlaceholder')} />
            </Form.Item>
          </>
        )}
      </Form>
    </Modal>
  );
}
