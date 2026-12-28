/**
 * 回调连通性测试（R40-W2）：向指定 URL 发一条 `test.ping`，展示状态码与耗时。
 *
 * 测试不落投递账本；SSRF 闸由后端统一执行，拒绝时错误经 showApiError 渲染。
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Form, Input, Modal, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import { a2aCallbacksApi } from './api';
import type { TestCallbackResult } from './types';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';

interface TestCallbackModalProps {
  open: boolean;
  onCancel: () => void;
}

interface TestFormValues {
  callbackUrl: string;
  secret?: string;
}

export function TestCallbackModal({ open, onCancel }: TestCallbackModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<TestFormValues>();
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<TestCallbackResult | null>(null);

  useEffect(() => {
    if (open) {
      form.resetFields();
      setResult(null);
    }
  }, [open, form]);

  const runTest = async (values: TestFormValues) => {
    setSaving(true);
    setResult(null);
    try {
      const res = await a2aCallbacksApi.testUrl(values);
      setResult(res);
      if (res.ok) {
        message.success(t('a2aCallbacks.test.ok'));
      }
    } catch (err: unknown) {
      showApiError(err, t('a2aCallbacks.test.fail'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={t('a2aCallbacks.form.testTitle')}
      open={open}
      forceRender
      onCancel={onCancel}
      footer={[
        <Button key="cancel" onClick={onCancel}>
          {t('common.cancel')}
        </Button>,
        <Button
          key="submit"
          type="primary"
          loading={saving}
          onClick={() => void form.submit()}
          data-testid="callback-test-submit"
        >
          {t('a2aCallbacks.form.testSubmit')}
        </Button>,
      ]}
    >
      <Form form={form} layout="vertical" onFinish={runTest}>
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
            data-testid="test-url"
            placeholder="https://example.com/hook"
          />
        </Form.Item>
        <Form.Item label={t('a2aCallbacks.form.field.secret')} name="secret">
          <Input.Password
            data-testid="test-secret"
            placeholder={t('a2aCallbacks.form.field.secret.placeholder')}
          />
        </Form.Item>
      </Form>
      {result && (
        <Alert
          type={result.ok ? 'success' : 'warning'}
          showIcon
          data-testid="callback-test-result"
          title={t('a2aCallbacks.test.resultTitle', {
            status: result.statusCode,
            ms: result.durationMs,
          })}
          description={
            <Space orientation="vertical" size={0}>
              <span>
                {t('a2aCallbacks.test.statusCode', {
                  status: result.statusCode,
                })}
              </span>
              <span>
                {t('a2aCallbacks.test.durationMs', { ms: result.durationMs })}
              </span>
            </Space>
          }
        />
      )}
    </Modal>
  );
}
