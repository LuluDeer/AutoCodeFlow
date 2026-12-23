/**
 * R40-S6：新建凭据弹窗。
 *
 * 按后端 `CreateUserCredentialDto` 采集：providerKey / label / kind / payload /
 * scopes / expiresAt。payload 是扁平字符串对象（受控字段 + 高级 JSON 合并）。
 *
 * 安全边界：后端响应只回掩码元数据（无明文），本弹窗不展示、不 console 任何 secret；
 * 提交成功后只提示已创建，不编造「一次性明文请保存」。
 */
import type { NamePath } from 'antd/es/form/interface';
import { useEffect, useState } from 'react';
import { Form, Input, Modal, Select, DatePicker, Alert, Space } from 'antd';
import type { Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';
import { myCredentialsApi } from './api';
import {
  KIND_OPTIONS,
  KIND_PAYLOAD_FIELDS,
  mergePayload,
  normalizeHosts,
} from './helpers';
import {
  CredentialPayloadFields,
  ScopeTagsSelect,
} from './CredentialPayloadFields';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type { CreateCredentialBody, CredentialKind } from './types';

interface CreateFormValues {
  providerKey: string;
  label: string;
  kind: CredentialKind;
  scopes?: string[];
  expiresAt?: Dayjs | null;
  payloadJson?: string;
}

interface CredentialCreateModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}

export function CredentialCreateModal({
  open,
  onClose,
  onCreated,
}: CredentialCreateModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<CreateFormValues>();
  const [submitting, setSubmitting] = useState(false);
  const kind = Form.useWatch('kind', form) ?? 'basic';

  useEffect(() => {
    if (open) {
      form.resetFields();
      form.setFieldsValue({ kind: 'basic' });
    }
  }, [open, form]);

  const handleSubmit = async () => {
    let values: CreateFormValues;
    try {
      values = await form.validateFields();
    } catch {
      // 就地校验错误已在 Form.Item 展示，不冒泡成全局异常。
      return;
    }

    const fields = KIND_PAYLOAD_FIELDS[kind];
    const entries = fields.map((fieldKey) => ({
      key: fieldKey,
      value: String(
        form.getFieldValue(`payload_${fieldKey}` as NamePath) ?? '',
      ),
    }));
    let payload: Record<string, string>;
    try {
      payload = mergePayload(entries, values.payloadJson ?? '');
    } catch {
      form.setFields([
        { name: 'payloadJson', errors: [t('myCredentials.jsonInvalid')] },
      ]);
      return;
    }
    if (Object.keys(payload).length === 0) {
      form.setFields([
        {
          name: `payload_${fields[0]}` as NamePath,
          errors: [t('myCredentials.payloadRequired')],
        },
      ]);
      return;
    }

    const body: CreateCredentialBody = {
      providerKey: values.providerKey.trim(),
      label: values.label.trim(),
      kind,
      payload,
    };
    const scopes = normalizeHosts(values.scopes ?? []);
    if (scopes.length > 0) body.scopes = scopes;
    if (values.expiresAt) body.expiresAt = values.expiresAt.toISOString();

    setSubmitting(true);
    try {
      await myCredentialsApi.create(body);
      message.success(t('myCredentials.createSuccess'));
      onCreated();
      onClose();
    } catch (err: unknown) {
      showApiError(err, t('myCredentials.createFail'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={t('myCredentials.createTitle')}
      open={open}
      onOk={handleSubmit}
      onCancel={onClose}
      confirmLoading={submitting}
      okText={t('myCredentials.createSubmit')}
      cancelText={t('common.cancel')}
      destroyOnHidden
      width={560}
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        title={t('myCredentials.createSubtitle')}
      />
      <Form form={form} layout="vertical" preserve={false}>
        <Space orientation="horizontal" size={16} wrap>
          <Form.Item
            name="providerKey"
            label={t('myCredentials.fieldProviderKey')}
            rules={[
              { required: true, message: t('myCredentials.fieldRequired') },
              { max: 64, message: t('myCredentials.fieldTooLong') },
            ]}
            style={{ flex: 1, minWidth: 180 }}
          >
            <Input placeholder={t('myCredentials.providerKeyPlaceholder')} />
          </Form.Item>
          <Form.Item
            name="label"
            label={t('myCredentials.fieldLabel')}
            rules={[
              { required: true, message: t('myCredentials.fieldRequired') },
              { max: 64, message: t('myCredentials.fieldTooLong') },
            ]}
            style={{ flex: 1, minWidth: 180 }}
          >
            <Input placeholder={t('myCredentials.labelPlaceholder')} />
          </Form.Item>
        </Space>

        <Form.Item
          name="kind"
          label={t('myCredentials.fieldKind')}
          rules={[{ required: true }]}
        >
          <Select
            options={KIND_OPTIONS.map((k) => ({
              value: k,
              label: t(`myCredentials.kind.${k}`),
            }))}
          />
        </Form.Item>

        <CredentialPayloadFields kind={kind} />

        <ScopeTagsSelect name="scopes" />

        <Form.Item name="expiresAt" label={t('myCredentials.fieldExpiresAt')}>
          <DatePicker
            showTime
            style={{ width: '100%' }}
            placeholder={t('myCredentials.expiresAtPlaceholder')}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}
