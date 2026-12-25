/**
 * W15-3「申请风险接受」弹窗：对未通过的巡检结果提交理由与未来有效期。
 *
 * 权限（运行发起人或 ADMIN）、结果必须 passed=false、有效期必须未来、同一结果
 * 已有 active 单时 409 —— 均由后端强制；前端只做表单必填与未来时间校验。
 */
import { useEffect, useState } from 'react';
import { DatePicker, Form, Input, Modal, Space } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';

import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { createComplianceWaiver } from '../../api/complianceChecks';
import type { ComplianceWaiver } from './types';

interface WaiverFormValues {
  reason: string;
  expiresAt: Dayjs | null;
}

interface RequestWaiverModalProps {
  open: boolean;
  resultId: string | null;
  onClose: () => void;
  onCreated: (waiver: ComplianceWaiver) => void;
}

export default function RequestWaiverModal({
  open,
  resultId,
  onClose,
  onCreated,
}: RequestWaiverModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<WaiverFormValues>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
  }, [open, form]);

  const submit = async () => {
    if (!resultId) return;
    let values: WaiverFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const reason = (values.reason ?? '').trim();
    if (!reason) {
      message.warning(t('complianceChecks.waiver.reasonRequired'));
      return;
    }
    const expiresAt = values.expiresAt;
    if (!expiresAt) {
      message.warning(t('complianceChecks.waiver.expiresAtRequired'));
      return;
    }
    if (!expiresAt.isAfter(dayjs())) {
      message.warning(t('complianceChecks.waiver.expiresAtFuture'));
      return;
    }
    setSubmitting(true);
    try {
      const created = await createComplianceWaiver({
        resultId,
        reason,
        expiresAt: expiresAt.toISOString(),
      });
      message.success(t('complianceChecks.waiver.created'));
      onCreated(created);
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t('complianceChecks.waiver.createTitle')}
      onCancel={onClose}
      onOk={() => void submit()}
      okText={t('complianceChecks.waiver.submit')}
      cancelText={t('complianceChecks.action.cancel')}
      confirmLoading={submitting}
      destroyOnHidden
    >
      <Form form={form} layout="vertical">
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Form.Item
            label={t('complianceChecks.waiver.reason')}
            name="reason"
            rules={[
              {
                required: true,
                whitespace: true,
                message: t('complianceChecks.waiver.reasonRequired'),
              },
              { max: 2000, message: t('complianceChecks.waiver.reasonRequired') },
            ]}
          >
            <Input.TextArea
              rows={4}
              maxLength={2000}
              showCount
              placeholder={t('complianceChecks.waiver.reasonPlaceholder')}
              aria-label={t('complianceChecks.waiver.reason')}
              data-testid="waiver-reason"
            />
          </Form.Item>
          <Form.Item
            label={t('complianceChecks.waiver.expiresAt')}
            name="expiresAt"
            rules={[
              {
                required: true,
                message: t('complianceChecks.waiver.expiresAtRequired'),
              },
            ]}
          >
            <DatePicker
              showTime
              style={{ width: '100%' }}
              placeholder={t('complianceChecks.waiver.expiresAtPlaceholder')}
              disabledDate={(current) => current.isBefore(dayjs().startOf('day'))}
              data-testid="waiver-expires-at"
            />
          </Form.Item>
        </Space>
      </Form>
    </Modal>
  );
}
