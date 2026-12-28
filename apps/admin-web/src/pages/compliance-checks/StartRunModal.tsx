/**
 * W7-9「发起巡检」弹窗：选择启用模板后发起一次合规巡检。
 */
import { useEffect, useState } from 'react';
import { Modal, Select, Space } from 'antd';
import { useTranslation } from 'react-i18next';

import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import {
  listComplianceCheckTemplates,
  startComplianceCheckRun,
} from '../../api/complianceChecks';
import type { ComplianceCheckRunDetail, ComplianceCheckTemplate } from './types';

interface StartRunModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (run: ComplianceCheckRunDetail) => void;
}

export default function StartRunModal({ open, onClose, onCreated }: StartRunModalProps) {
  const { t } = useTranslation();
  const [templates, setTemplates] = useState<ComplianceCheckTemplate[]>([]);
  const [templateId, setTemplateId] = useState<string | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTemplateId(undefined);
    const controller = new AbortController();
    listComplianceCheckTemplates(undefined, controller.signal)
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
    if (!templateId) {
      message.warning(t('complianceChecks.runs.form.templateRequired'));
      return;
    }
    setSubmitting(true);
    try {
      const run = await startComplianceCheckRun({ templateId });
      message.success(t('complianceChecks.runs.created'));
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
      title={t('complianceChecks.runs.createTitle')}
      onCancel={onClose}
      onOk={() => void submit()}
      okText={t('complianceChecks.action.create')}
      cancelText={t('complianceChecks.action.cancel')}
      confirmLoading={submitting}
      destroyOnHidden
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Select
          value={templateId}
          onChange={setTemplateId}
          style={{ width: '100%' }}
          placeholder={t('complianceChecks.runs.form.templatePlaceholder')}
          aria-label={t('complianceChecks.runs.form.template')}
          options={templates.map((tpl) => ({
            value: tpl.id,
            label: tpl.category ? tpl.name + ' · ' + tpl.category : tpl.name,
          }))}
        />
      </Space>
    </Modal>
  );
}
