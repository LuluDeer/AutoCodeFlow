/**
 * R40-S4 发起委派弹窗：选择源员工、目标员工、标题、交接说明、期望产出、截止时间。
 */
import { useEffect, useState } from 'react';
import { DatePicker, Form, Input, Modal, Select, Space } from 'antd';
import type { Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';

import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { createDelegation, listEmployeeOptions } from './api';
import type { EmployeeOption } from './types';

interface ProposeFormValues {
  fromEmployeeId: string;
  toEmployeeId: string;
  title: string;
  handoffNote: string;
  expectedOutcome?: string;
  dueAt: Dayjs | null;
}

interface ProposeDelegationModalProps {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}

export default function ProposeDelegationModal({
  open,
  onClose,
  onDone,
}: ProposeDelegationModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<ProposeFormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [loadingEmployees, setLoadingEmployees] = useState(false);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    setLoadingEmployees(true);
    const controller = new AbortController();
    listEmployeeOptions(controller.signal)
      .then(setEmployees)
      .catch((err: unknown) => {
        if (!controller.signal.aborted)
          showApiError(err, t('delegations.loadEmployeesFail'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingEmployees(false);
      });
    return () => controller.abort();
  }, [open, form, t]);

  const employeeOptions = employees.map((e) => ({
    value: e.id,
    label: e.name,
  }));

  const handleSubmit = async () => {
    let values: ProposeFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    if (values.fromEmployeeId === values.toEmployeeId) {
      form.setFields([
        { name: 'toEmployeeId', errors: [t('delegations.sameEmployee')] },
      ]);
      return;
    }

    setSubmitting(true);
    try {
      await createDelegation({
        fromEmployeeId: values.fromEmployeeId,
        toEmployeeId: values.toEmployeeId,
        title: values.title.trim(),
        handoffNote: values.handoffNote.trim(),
        expectedOutcome: values.expectedOutcome?.trim() ?? null,
        dueAt: values.dueAt ? values.dueAt.toISOString() : null,
      });
      message.success(t('delegations.proposeSuccess'));
      onDone();
      onClose();
    } catch (err: unknown) {
      showApiError(err, t('delegations.proposeFail'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={t('delegations.proposeTitle')}
      open={open}
      onOk={handleSubmit}
      onCancel={onClose}
      confirmLoading={submitting}
      okText={t('delegations.proposeSubmit')}
      cancelText={t('common.cancel')}
      width={560}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" preserve={false}>
        <Space wrap size={12} style={{ display: 'flex' }}>
          <Form.Item
            label={t('delegations.fieldFromEmployee')}
            name="fromEmployeeId"
            className="delegation-half"
            rules={[
              { required: true, message: t('delegations.fieldRequired') },
            ]}
          >
            <Select
              allowClear
              showSearch
              options={employeeOptions}
              loading={loadingEmployees}
              placeholder={t('delegations.pickEmployee')}
            />
          </Form.Item>
          <Form.Item
            label={t('delegations.fieldToEmployee')}
            name="toEmployeeId"
            className="delegation-half"
            rules={[
              { required: true, message: t('delegations.fieldRequired') },
            ]}
          >
            <Select
              allowClear
              showSearch
              options={employeeOptions}
              loading={loadingEmployees}
              placeholder={t('delegations.pickEmployee')}
            />
          </Form.Item>
        </Space>

        <Form.Item
          label={t('delegations.fieldTitle')}
          name="title"
          rules={[
            { required: true, message: t('delegations.fieldRequired') },
            { max: 200, message: t('delegations.titleTooLong') },
          ]}
        >
          <Input
            maxLength={200}
            showCount
            placeholder={t('delegations.titlePlaceholder')}
          />
        </Form.Item>

        <Form.Item
          label={t('delegations.fieldHandoffNote')}
          name="handoffNote"
          rules={[
            { required: true, message: t('delegations.fieldRequired') },
            { max: 4000, message: t('delegations.noteTooLong') },
          ]}
        >
          <Input.TextArea
            rows={4}
            maxLength={4000}
            showCount
            placeholder={t('delegations.notePlaceholder')}
          />
        </Form.Item>

        <Form.Item
          label={t('delegations.fieldExpectedOutcome')}
          name="expectedOutcome"
        >
          <Input.TextArea
            rows={2}
            maxLength={2000}
            placeholder={t('delegations.expectedOutcomePlaceholder')}
          />
        </Form.Item>

        <Form.Item label={t('delegations.fieldDueAt')} name="dueAt">
          <DatePicker
            showTime
            style={{ width: '100%' }}
            placeholder={t('delegations.dueAtPlaceholder')}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}
