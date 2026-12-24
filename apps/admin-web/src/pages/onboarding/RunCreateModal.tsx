/**
 * W6-3「给新员工开入职清单」弹窗。
 *
 * 员工 / 主管按用户 id 填写：`GET /users` 是 ADMIN-only 且最多分页 100，
 * 非管理员场景下拿不到完整候选清单，因此这里不做「选人」下拉，直接收 id 字符串
 * （后端校验账号存在且启用，不存在即 400 ONBOARDING_USER_INVALID）。
 */
import { useEffect, useState } from 'react';
import { Input, Modal, Select, Space } from 'antd';
import { useTranslation } from 'react-i18next';

import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { createOnboardingRun, listOnboardingTemplates } from '../../api/onboarding';
import type { OnboardingRunView, OnboardingTemplateView } from './types';

interface RunCreateModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (run: OnboardingRunView) => void;
}

export default function RunCreateModal({ open, onClose, onCreated }: RunCreateModalProps) {
  const { t } = useTranslation();
  const [templates, setTemplates] = useState<OnboardingTemplateView[]>([]);
  const [templateId, setTemplateId] = useState<string | undefined>(undefined);
  const [employeeUserId, setEmployeeUserId] = useState('');
  const [managerUserId, setManagerUserId] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTemplateId(undefined);
    setEmployeeUserId('');
    setManagerUserId('');
    const controller = new AbortController();
    listOnboardingTemplates(undefined, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setTemplates(data.items);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        showApiError(err);
      });
    return () => controller.abort();
  }, [open]);

  const submit = async () => {
    const employee = employeeUserId.trim();
    if (!templateId) {
      message.warning(t('onboarding.runs.form.template'));
      return;
    }
    if (!employee) {
      message.warning(t('onboarding.runs.form.employeeUserId'));
      return;
    }
    setSubmitting(true);
    try {
      const run = await createOnboardingRun({
        templateId,
        employeeUserId: employee,
        managerUserId: managerUserId.trim() || null,
      });
      message.success(t('onboarding.runs.created'));
      onCreated(run);
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t('onboarding.runs.createTitle')}
      onCancel={onClose}
      onOk={() => void submit()}
      okText={t('onboarding.action.create')}
      cancelText={t('onboarding.action.cancel')}
      confirmLoading={submitting}
      destroyOnHidden
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Select
          value={templateId}
          onChange={setTemplateId}
          style={{ width: '100%' }}
          placeholder={t('onboarding.runs.form.template')}
          aria-label={t('onboarding.runs.form.template')}
          options={templates.map((tpl) => ({
            value: tpl.id,
            label: tpl.department ? tpl.name + ' · ' + tpl.department : tpl.name,
          }))}
        />
        <Input
          value={employeeUserId}
          onChange={(e) => setEmployeeUserId(e.target.value)}
          placeholder={t('onboarding.runs.form.employeeUserIdPlaceholder')}
          aria-label={t('onboarding.runs.form.employeeUserId')}
          maxLength={19}
        />
        <Input
          value={managerUserId}
          onChange={(e) => setManagerUserId(e.target.value)}
          placeholder={t('onboarding.runs.form.managerUserIdPlaceholder')}
          aria-label={t('onboarding.runs.form.managerUserId')}
          maxLength={19}
        />
      </Space>
    </Modal>
  );
}
