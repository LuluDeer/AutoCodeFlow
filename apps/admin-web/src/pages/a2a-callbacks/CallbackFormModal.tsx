/**
 * 新建/绑定回调配置表单（R40-W2）。
 *
 * secret 留空时由平台生成随机密钥；明文只在创建响应中一次性回显，表单不回显既有密钥。
 */
import { useEffect } from 'react';
import { Form, Input, Modal, Select, Switch } from 'antd';
import { useTranslation } from 'react-i18next';
import { A2A_CALLBACK_EVENT_OPTIONS } from './types';

export interface CallbackFormValues {
  taskId: string;
  callbackUrl: string;
  secret?: string;
  events?: string[];
  enabled: boolean;
}

interface CallbackFormModalProps {
  open: boolean;
  saving: boolean;
  onCancel: () => void;
  onSubmit: (values: CallbackFormValues) => void;
}

export function CallbackFormModal({
  open,
  saving,
  onCancel,
  onSubmit,
}: CallbackFormModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<CallbackFormValues>();

  useEffect(() => {
    if (open) {
      form.resetFields();
      form.setFieldsValue({
        enabled: true,
        events: [...A2A_CALLBACK_EVENT_OPTIONS],
      });
    }
  }, [open, form]);

  return (
    <Modal
      title={t('a2aCallbacks.form.createTitle')}
      open={open}
      forceRender
      okText={t('a2aCallbacks.form.submit')}
      cancelText={t('common.cancel')}
      confirmLoading={saving}
      onCancel={onCancel}
      onOk={() => void form.submit()}
      data-testid="a2a-callback-form-modal"
    >
      <Form
        form={form}
        layout="vertical"
        onFinish={onSubmit}
        initialValues={{ enabled: true }}
      >
        <Form.Item
          label={t('a2aCallbacks.form.field.taskId')}
          name="taskId"
          rules={[
            {
              required: true,
              message: t('a2aCallbacks.form.field.taskId.required'),
            },
          ]}
        >
          <Input
            data-testid="callback-task-id"
            placeholder={t('a2aCallbacks.form.field.taskId.placeholder')}
          />
        </Form.Item>
        <Form.Item
          label={t('a2aCallbacks.form.field.callbackUrl')}
          name="callbackUrl"
          rules={[
            {
              required: true,
              message: t('a2aCallbacks.form.field.callbackUrl.required'),
            },
            {
              type: 'url',
              message: t('a2aCallbacks.form.field.callbackUrl.invalid'),
            },
          ]}
        >
          <Input
            data-testid="callback-url"
            placeholder="https://example.com/hook"
          />
        </Form.Item>
        <Form.Item
          label={t('a2aCallbacks.form.field.secret')}
          name="secret"
          tooltip={t('a2aCallbacks.form.field.secret.hint')}
        >
          <Input.Password
            data-testid="callback-secret"
            placeholder={t('a2aCallbacks.form.field.secret.placeholder')}
          />
        </Form.Item>
        <Form.Item label={t('a2aCallbacks.form.field.events')} name="events">
          <Select
            mode="multiple"
            data-testid="callback-events"
            options={A2A_CALLBACK_EVENT_OPTIONS.map((event) => ({
              value: event,
              label: event,
            }))}
          />
        </Form.Item>
        <Form.Item
          label={t('a2aCallbacks.form.field.enabled')}
          name="enabled"
          valuePropName="checked"
        >
          <Switch />
        </Form.Item>
      </Form>
    </Modal>
  );
}
