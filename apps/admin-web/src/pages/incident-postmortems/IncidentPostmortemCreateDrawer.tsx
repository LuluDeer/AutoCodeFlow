/**
 * W16-11 新建事故复盘抽屉：title 必填（≤200）、severity、初始状态（draft/review）与执行摘要。
 */
import { useEffect, useState } from 'react';
import { Button, Drawer, Form, Input, Select, Space } from 'antd';
import { useTranslation } from 'react-i18next';

import { createIncidentPostmortem } from '../../api/incidentPostmortems';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { INCIDENT_POSTMORTEM_SEVERITIES } from './labels';
import type { IncidentPostmortem, IncidentPostmortemSeverity } from './types';

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (row: IncidentPostmortem) => void;
}

interface FormValues {
  title: string;
  severity: IncidentPostmortemSeverity;
  status?: 'draft' | 'review';
  summary?: string;
}

export default function IncidentPostmortemCreateDrawer({ open, onClose, onCreated }: Props) {
  const { t } = useTranslation();
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
  }, [open, form]);

  const handleSubmit = async () => {
    if (submitting) return;
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const payload: {
      title: string;
      severity: IncidentPostmortemSeverity;
      status?: 'draft' | 'review';
      summary?: string;
    } = {
      title: values.title.trim(),
      severity: values.severity,
      status: values.status ?? 'draft',
    };
    const summary = values.summary?.trim();
    if (summary) payload.summary = summary;

    setSubmitting(true);
    try {
      const created = await createIncidentPostmortem(payload);
      message.success(t('incidentPostmortems.actionSuccess'));
      onCreated(created);
    } catch (error: unknown) {
      showApiError(error, t('incidentPostmortems.actionFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      title={t('incidentPostmortems.create.title')}
      size={560}
      open={open}
      onClose={onClose}
      destroyOnHidden
      extra={
        <Space>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            type="primary"
            loading={submitting}
            data-testid="incident-postmortem-create-submit"
            onClick={() => void handleSubmit()}
          >
            {t('incidentPostmortems.action.save')}
          </Button>
        </Space>
      }
    >
      <Form<FormValues>
        form={form}
        layout="vertical"
        initialValues={{ severity: 'sev3', status: 'draft' }}
      >
        <Form.Item
          name="title"
          label={t('incidentPostmortems.create.fieldTitle')}
          rules={[
            {
              required: true,
              whitespace: true,
              message: t('incidentPostmortems.create.titleRequired'),
            },
          ]}
        >
          <Input maxLength={200} />
        </Form.Item>
        <Form.Item name="severity" label={t('incidentPostmortems.create.severity')}>
          <Select
            options={INCIDENT_POSTMORTEM_SEVERITIES.map((value) => ({
              value,
              label: t(`incidentPostmortems.severity.${value}`),
            }))}
          />
        </Form.Item>
        <Form.Item name="status" label={t('incidentPostmortems.create.status')}>
          <Select
            options={(['draft', 'review'] as const).map((value) => ({
              value,
              label: t(`incidentPostmortems.status.${value}`),
            }))}
          />
        </Form.Item>
        <Form.Item
          name="summary"
          label={t('incidentPostmortems.create.summary')}
          extra={t('incidentPostmortems.detail.summaryPrompt')}
        >
          <Input.TextArea
            maxLength={8000}
            autoSize={{ minRows: 3, maxRows: 8 }}
            placeholder={t('incidentPostmortems.create.summaryPlaceholder')}
          />
        </Form.Item>
      </Form>
    </Drawer>
  );
}
