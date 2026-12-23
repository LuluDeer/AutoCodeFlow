/**
 * R40-S6：轮换凭据弹窗。
 *
 * 对齐后端 `RotateUserCredentialDto`：整份替换 payload（不做逐键合并），可选改有效期；
 * 后端无条件 version+1，DTO 不带 expectedVersion，因此前端不传版本期望、只展示当前版本。
 * 已撤销的凭据不能轮换（后端按不存在同形返回 422/404）。
 */
import type { NamePath } from 'antd/es/form/interface';
import { useEffect, useState } from 'react';
import { Alert, DatePicker, Form, Modal } from 'antd';
import type { Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';
import { myCredentialsApi } from './api';
import { KIND_PAYLOAD_FIELDS, mergePayload } from './helpers';
import { CredentialPayloadFields } from './CredentialPayloadFields';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type { RotateCredentialBody, UserCredential } from './types';

interface RotateFormValues {
  expiresAt?: Dayjs | null;
  payloadJson?: string;
}

interface CredentialRotateModalProps {
  credential: UserCredential | null;
  onClose: () => void;
  onRotated: () => void;
}

export function CredentialRotateModal({
  credential,
  onClose,
  onRotated,
}: CredentialRotateModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<RotateFormValues>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (credential) form.resetFields();
  }, [credential, form]);

  const handleSubmit = async () => {
    if (!credential) return;
    let values: RotateFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    const fields = KIND_PAYLOAD_FIELDS[credential.kind];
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

    const body: RotateCredentialBody = { payload };
    if (values.expiresAt) body.expiresAt = values.expiresAt.toISOString();

    setSubmitting(true);
    try {
      await myCredentialsApi.rotate(credential.id, body);
      message.success(t('myCredentials.rotateSuccess'));
      onRotated();
      onClose();
    } catch (err: unknown) {
      showApiError(err, t('myCredentials.rotateFail'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={t('myCredentials.rotateTitle')}
      open={credential !== null}
      onOk={handleSubmit}
      onCancel={onClose}
      confirmLoading={submitting}
      okText={t('myCredentials.rotateSubmit')}
      cancelText={t('common.cancel')}
      destroyOnHidden
      width={560}
    >
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 16 }}
        title={t('myCredentials.rotateHint')}
        description={t('myCredentials.currentVersion', {
          version: credential?.version ?? '-',
        })}
      />
      <Form form={form} layout="vertical" preserve={false}>
        {credential && <CredentialPayloadFields kind={credential.kind} />}
        <Form.Item
          name="expiresAt"
          label={t('myCredentials.fieldExpiresAt')}
          extra={t('myCredentials.expiresAtRotateHint')}
        >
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
