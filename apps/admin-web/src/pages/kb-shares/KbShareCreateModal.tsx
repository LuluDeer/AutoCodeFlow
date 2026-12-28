import { useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { createKbShare } from '../../api/kbShares';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type { KbShareCreateResponse } from './types';

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
  onPreview: (token: string) => void;
}

interface FormValues {
  docId: string;
  ttlDays: number;
}

export default function KbShareCreateModal({ open, onClose, onCreated, onPreview }: Props) {
  const { t } = useTranslation();
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<KbShareCreateResponse | null>(null);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    setResult(null);
  }, [open, form]);

  const submit = async () => {
    if (submitting) return;
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSubmitting(true);
    try {
      const created = await createKbShare({
        docId: values.docId.trim(),
        ttlDays: values.ttlDays ?? 7,
      });
      setResult(created);
      message.success(t('kbShares.actionSuccess'));
      onCreated();
    } catch (error: unknown) {
      showApiError(error, t('kbShares.actionFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const doCopy = async (text: string) => {
    const ok = await copyText(text);
    message[ok ? 'success' : 'error'](
      t(ok ? 'kbShares.copied' : 'kbShares.copyFailed'),
    );
  };

  if (result) {
    return (
      <Modal
        title={t('kbShares.create.resultTitle')}
        open={open}
        onCancel={onClose}
        width={680}
        footer={
          <Space>
            <Button onClick={onClose}>{t('kbShares.action.close')}</Button>
            <Button type="primary" onClick={() => onPreview(result.token)}>
              {t('kbShares.create.previewNow')}
            </Button>
          </Space>
        }
      >
        <Typography.Paragraph type="warning">
          {t('kbShares.create.resultHint')}
        </Typography.Paragraph>
        <Form layout="vertical">
          <Form.Item label={t('kbShares.create.urlLabel')}>
            <Space.Compact style={{ width: '100%' }}>
              <Input readOnly value={result.url} data-testid="kb-share-created-url" />
              <Button onClick={() => void doCopy(result.url)}>
                {t('kbShares.action.copy')}
              </Button>
            </Space.Compact>
          </Form.Item>
          <Form.Item label={t('kbShares.create.tokenLabel')}>
            <Space.Compact style={{ width: '100%' }}>
              <Input readOnly value={result.token} />
              <Button onClick={() => void doCopy(result.token)}>
                {t('kbShares.action.copy')}
              </Button>
            </Space.Compact>
          </Form.Item>
        </Form>
      </Modal>
    );
  }

  return (
    <Modal
      title={t('kbShares.create.title')}
      open={open}
      onCancel={onClose}
      onOk={() => void submit()}
      confirmLoading={submitting}
      okText={t('kbShares.action.submit')}
      cancelText={t('kbShares.action.cancel')}
      destroyOnHidden
    >
      <Form<FormValues> form={form} layout="vertical" initialValues={{ ttlDays: 7 }}>
        <Form.Item
          name="docId"
          label={t('kbShares.create.docId')}
          rules={[
            { required: true, whitespace: true, message: t('kbShares.create.docIdRequired') },
          ]}
        >
          <Input
            maxLength={64}
            placeholder={t('kbShares.create.docIdPlaceholder')}
            data-testid="kb-share-create-doc-id"
          />
        </Form.Item>
        <Form.Item
          name="ttlDays"
          label={t('kbShares.create.ttlDays')}
          rules={[
            {
              required: true,
              type: 'integer',
              min: 1,
              max: 90,
              message: t('kbShares.create.ttlInvalid'),
            },
          ]}
        >
          <InputNumber min={1} max={90} precision={0} style={{ width: '100%' }} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
