/**
 * W3-3：派生子代理 Modal。
 *
 * 表单字段对齐后端 SpawnSubagentDto：task（必填，≤4000 字）、label（可选，≤128 字）。
 * 父会话由调用方上下文给出（路由 / 面板 sessionId），不在表单里接受——避免伪造归属。
 */
import { useState } from 'react';
import { Button, Form, Input, Modal, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import { agentAutonomyApi } from './api';
import { showApiError } from '../../utils/error';

interface SpawnSubagentModalProps {
  open: boolean;
  /** 父会话 ID（面板提供时直接使用；空串则不发请求）。 */
  sessionId: string;
  onClose: () => void;
  onSubmitted: () => void;
}

interface SpawnFormValues {
  task: string;
  label?: string;
}

export default function SpawnSubagentModal({
  open,
  sessionId,
  onClose,
  onSubmitted,
}: SpawnSubagentModalProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm<SpawnFormValues>();

  const handleSubmit = async () => {
    const values = await form.validateFields();
    if (!sessionId) return;
    setBusy(true);
    try {
      await agentAutonomyApi.spawnSubagent(sessionId, {
        task: values.task.trim(),
        label: values.label?.trim() || undefined,
      });
      form.resetFields();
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
      title={t('agentAutonomy.subagent.spawnButton')}
      onCancel={() => {
        form.resetFields();
        onClose();
      }}
      footer={
        <Space>
          <Button onClick={onClose}>{t('agentAutonomy.common.cancel')}</Button>
          <Button
            type="primary"
            loading={busy}
            data-testid="spawn-subagent-submit"
            onClick={handleSubmit}
          >
            {t('agentAutonomy.common.submit')}
          </Button>
        </Space>
      }
    >
      <Form form={form} layout="vertical">
        <Form.Item
          name="task"
          label={t('agentAutonomy.subagent.taskLabel')}
          rules={[
            { required: true, message: t('agentAutonomy.subagent.taskPlaceholder') },
            { max: 4000, message: t('agentAutonomy.subagent.taskLabel') },
          ]}
        >
          <Input.TextArea
            rows={5}
            maxLength={4000}
            showCount
            placeholder={t('agentAutonomy.subagent.taskPlaceholder')}
          />
        </Form.Item>
        <Form.Item
          name="label"
          label={t('agentAutonomy.subagent.labelLabel')}
          rules={[{ max: 128, message: t('agentAutonomy.subagent.labelLabel') }]}
        >
          <Input maxLength={128} placeholder={t('agentAutonomy.subagent.labelPlaceholder')} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
