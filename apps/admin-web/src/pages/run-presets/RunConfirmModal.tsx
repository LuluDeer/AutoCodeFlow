/**
 * W4-3：触发执行确认弹窗。
 *
 * 展示目标与预设名称；SOP 目标可选填执行器 ID；任务模板目标可选填任务名。
 * 提交后由面板刷新列表并展示新建真实工单 / 任务标识。
 */
import { useEffect, useState } from 'react';
import { Button, Form, Input, Modal, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import type { PresetTargetKind, RunPreset } from './types';

interface RunConfirmModalProps {
  open: boolean;
  preset: RunPreset | null;
  onClose: () => void;
  onConfirm: (payload: { executorId?: string; name?: string }) => Promise<void>;
}

interface RunFormValues {
  executorId?: string;
  name?: string;
}

export default function RunConfirmModal({
  open,
  preset,
  onClose,
  onConfirm,
}: RunConfirmModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<RunFormValues>();
  const [busy, setBusy] = useState(false);

  const targetKind: PresetTargetKind | undefined = preset?.targetKind;

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue({ executorId: undefined, name: undefined });
  }, [open, form]);

  const handleSubmit = async () => {
    const values = await form.validateFields();
    setBusy(true);
    try {
      await onConfirm({
        executorId: values.executorId?.trim() || undefined,
        name: values.name?.trim() || undefined,
      });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t('runPresets.run.title')}
      onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>{t('runPresets.common.cancel')}</Button>
          <Button type="primary" loading={busy} data-testid="run-preset-run-confirm" onClick={handleSubmit}>
            {t('runPresets.run.confirm')}
          </Button>
        </Space>
      }
    >
      <Form form={form} layout="vertical">
        {targetKind === 'sop' && (
          <Form.Item name="executorId" label={t('runPresets.run.executorIdLabel')}>
            <Input maxLength={64} placeholder={t('runPresets.run.executorIdPlaceholder')} />
          </Form.Item>
        )}
        {targetKind === 'task_template' && (
          <Form.Item name="name" label={t('runPresets.run.taskNameLabel')}>
            <Input maxLength={128} placeholder={t('runPresets.run.taskNamePlaceholder')} />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}
