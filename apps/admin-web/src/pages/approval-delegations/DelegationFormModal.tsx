/**
 * W6-1 新建 / 编辑外出委托弹窗。
 *
 * 字段与后端 `CreateApprovalDelegationDto` / `UpdateApprovalDelegationDto` 对齐：
 * 受托人用户 ID、来源范围、生效时间窗、事由、启停。提交前做本地校验（必填、
 * 数字 ID、非空时间窗），其余口径（账号存在性、重叠判定、是否本人）由后端权威判定。
 */
import { useEffect, useState } from 'react';
import { DatePicker, Form, Input, Modal, Select, Switch } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';

import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  createDelegation,
  updateDelegation,
  type ApprovalDelegationSource,
  type ApprovalDelegationView,
} from '../../api/approval-delegations';

const SOURCE_OPTIONS: ApprovalDelegationSource[] = [
  'all',
  'agent_approval',
  'employee_grant_request',
];

interface FormValues {
  delegateUserId: string;
  sourceScope: ApprovalDelegationSource;
  window: [Dayjs, Dayjs];
  reason?: string;
  enabled: boolean;
}

interface DelegationFormModalProps {
  open: boolean;
  /** 传入则为编辑，否则为新建。 */
  delegation?: ApprovalDelegationView | null;
  onClose: () => void;
  onDone: () => void;
}

export default function DelegationFormModal({
  open,
  delegation,
  onClose,
  onDone,
}: DelegationFormModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);
  const editing = Boolean(delegation);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (delegation) {
      form.setFieldsValue({
        delegateUserId: delegation.delegateUserId,
        sourceScope: delegation.sourceScope,
        window: [dayjsOf(delegation.startsAt), dayjsOf(delegation.endsAt)],
        reason: delegation.reason ?? undefined,
        enabled: delegation.enabled,
      });
    } else {
      form.setFieldsValue({
        sourceScope: 'all',
        enabled: true,
      });
    }
  }, [open, delegation, form]);

  const handleSubmit = async () => {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const [start, end] = values.window;
    if (!start || !end) return;

    setSubmitting(true);
    try {
      const body = {
        delegateUserId: values.delegateUserId.trim(),
        sourceScope: values.sourceScope,
        startsAt: start.toISOString(),
        endsAt: end.toISOString(),
        reason: values.reason?.trim() || undefined,
        enabled: values.enabled,
      };
      if (delegation) {
        await updateDelegation(delegation.id, body);
        message.success(t('approvalDelegations.updateSuccess'));
      } else {
        await createDelegation(body);
        message.success(t('approvalDelegations.createSuccess'));
      }
      onDone();
      onClose();
    } catch (err: unknown) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={
        editing
          ? t('approvalDelegations.editTitle')
          : t('approvalDelegations.createTitle')
      }
      open={open}
      onOk={() => void handleSubmit()}
      onCancel={onClose}
      confirmLoading={submitting}
      okText={t('approvalDelegations.submit')}
      cancelText={t('approvalDelegations.cancel')}
      width={560}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item
          label={t('approvalDelegations.fieldDelegate')}
          name="delegateUserId"
          extra={t('approvalDelegations.fieldDelegateHint')}
          rules={[
            { required: true, message: t('approvalDelegations.fieldRequired') },
            { pattern: /^[1-9]\d*$/, message: t('approvalDelegations.fieldDelegateHint') },
          ]}
        >
          <Input maxLength={64} placeholder="42" />
        </Form.Item>

        <Form.Item
          label={t('approvalDelegations.fieldSource')}
          name="sourceScope"
          rules={[
            { required: true, message: t('approvalDelegations.fieldRequired') },
          ]}
        >
          <Select
            options={SOURCE_OPTIONS.map((source) => ({
              value: source,
              label: t(`approvalDelegations.source.${source}`),
            }))}
          />
        </Form.Item>

        <Form.Item
          label={t('approvalDelegations.fieldWindow')}
          name="window"
          extra={t('approvalDelegations.fieldWindowHint')}
          rules={[
            { required: true, message: t('approvalDelegations.fieldRequired') },
          ]}
        >
          <DatePicker.RangePicker showTime style={{ width: '100%' }} />
        </Form.Item>

        <Form.Item label={t('approvalDelegations.fieldReason')} name="reason">
          <Input.TextArea
            rows={3}
            maxLength={500}
            showCount
            placeholder={t('approvalDelegations.reasonPlaceholder')}
          />
        </Form.Item>

        <Form.Item
          label={t('approvalDelegations.fieldEnabled')}
          name="enabled"
          valuePropName="checked"
        >
          <Switch />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** 后端返回的是 ISO 字符串；DatePicker 需要 dayjs 对象。 */
function dayjsOf(value: string): Dayjs {
  return dayjs(value);
}
