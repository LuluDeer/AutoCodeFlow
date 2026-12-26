import { useEffect, useState } from 'react';
import {
  Button,
  DatePicker,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Typography,
} from 'antd';
import dayjs, { type Dayjs } from 'dayjs';

import { createEvidencePack } from '../../api/evidencePacks';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type { EvidencePacksCopy } from './locales';
import {
  EVIDENCE_PACK_SCOPE_TYPES,
  type EvidencePackDetail,
  type EvidencePackScopeType,
} from './types';
import {
  DAY_MS,
  DEFAULT_RETENTION_DAYS,
  MAX_PERIOD_DAYS,
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  isValidScopeId,
} from './utils';

const { RangePicker } = DatePicker;
const { Text } = Typography;

interface CreateFormValues {
  title: string;
  scopeType: EvidencePackScopeType;
  scopeId: string;
  period: [Dayjs, Dayjs];
  retentionDays?: number | null;
}

interface CreateEvidencePackModalProps {
  open: boolean;
  copy: EvidencePacksCopy;
  onCancel: () => void;
  onCreated: (created: EvidencePackDetail) => void;
}

const RETENTION_PRESETS = [90, 180, 365, 1095] as const;

export default function CreateEvidencePackModal({
  open,
  copy,
  onCancel,
  onCreated,
}: CreateEvidencePackModalProps) {
  const [form] = Form.useForm<CreateFormValues>();
  const [submitting, setSubmitting] = useState(false);

  const scopeType = Form.useWatch('scopeType', form) ?? 'employee';
  const retentionDays = Form.useWatch('retentionDays', form);

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue({
      title: '',
      scopeType: 'employee',
      scopeId: '',
      period: [dayjs().subtract(30, 'day').startOf('day'), dayjs().endOf('day')],
      retentionDays: DEFAULT_RETENTION_DAYS,
    });
  }, [open, form]);

  const rangePresets: Array<{ label: string; value: [Dayjs, Dayjs] }> = [
    {
      label: copy.createModal.presets.last7d,
      value: [dayjs().subtract(7, 'day').startOf('day'), dayjs().endOf('day')],
    },
    {
      label: copy.createModal.presets.last30d,
      value: [dayjs().subtract(30, 'day').startOf('day'), dayjs().endOf('day')],
    },
    {
      label: copy.createModal.presets.last90d,
      value: [dayjs().subtract(90, 'day').startOf('day'), dayjs().endOf('day')],
    },
    {
      label: copy.createModal.presets.last365d,
      value: [dayjs().subtract(365, 'day').startOf('day'), dayjs().endOf('day')],
    },
  ];

  const handleOk = async () => {
    let values: CreateFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    const [start, end] = values.period;
    const payload = {
      title: values.title.trim(),
      scopeType: values.scopeType,
      scopeId: values.scopeId.trim(),
      periodStart: start.toISOString(),
      periodEnd: end.toISOString(),
      ...(typeof values.retentionDays === 'number' && Number.isInteger(values.retentionDays)
        ? { retentionDays: values.retentionDays }
        : {}),
    };

    setSubmitting(true);
    try {
      const created = await createEvidencePack(payload);
      message.success(copy.createModal.createdSuccess);
      form.resetFields();
      onCreated(created);
    } catch (err: unknown) {
      showApiError(err, copy.createModal.createFailed);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={copy.createModal.title}
      okText={copy.createModal.submit}
      cancelText={copy.actions.cancel}
      confirmLoading={submitting}
      onOk={() => void handleOk()}
      onCancel={() => {
        if (!submitting) onCancel();
      }}
      width={600}
      destroyOnHidden
      mask={{ closable: !submitting }}
    >
      <Form<CreateFormValues>
        form={form}
        layout="vertical"
        style={{ marginTop: 12 }}
        data-testid="create-evidence-pack-form"
      >
        <Form.Item
          name="title"
          label={copy.createModal.titleLabel}
          rules={[
            { required: true, whitespace: true, message: copy.createModal.titleRequired },
            { max: 160 },
          ]}
        >
          <Input
            maxLength={160}
            showCount
            placeholder={copy.createModal.titlePlaceholder}
            data-testid="create-pack-title-input"
          />
        </Form.Item>

        <Form.Item
          name="scopeType"
          label={copy.createModal.scopeTypeLabel}
          rules={[{ required: true }]}
        >
          <Select<EvidencePackScopeType>
            data-testid="create-pack-scope-type-select"
            options={EVIDENCE_PACK_SCOPE_TYPES.map((value) => ({
              value,
              label: copy.scope[value],
            }))}
            onChange={() => {
              if (form.getFieldValue('scopeId')) {
                void form.validateFields(['scopeId']).catch(() => undefined);
              }
            }}
          />
        </Form.Item>

        <Form.Item
          name="scopeId"
          label={copy.createModal.scopeIdLabel}
          rules={[
            { required: true, whitespace: true, message: copy.createModal.scopeIdRequired },
            {
              validator: async (_, value?: string) => {
                const trimmed = (value ?? '').trim();
                if (!trimmed) return;
                const currentType: EvidencePackScopeType =
                  form.getFieldValue('scopeType') ?? 'employee';
                if (!isValidScopeId(currentType, trimmed)) {
                  throw new Error(
                    currentType === 'user'
                      ? copy.createModal.scopeIdInvalidUser
                      : copy.createModal.scopeIdInvalidUuid,
                  );
                }
              },
            },
          ]}
        >
          <Input
            maxLength={128}
            placeholder={
              scopeType === 'user'
                ? copy.createModal.scopeIdPlaceholderUser
                : copy.createModal.scopeIdPlaceholderUuid
            }
            data-testid="create-pack-scope-id-input"
          />
        </Form.Item>

        <Form.Item
          name="period"
          label={copy.createModal.periodLabel}
          rules={[
            { required: true, message: copy.createModal.periodRequired },
            {
              validator: async (_, range?: [Dayjs, Dayjs]) => {
                if (!range || !range[0] || !range[1]) return;
                const diffMs = range[1].valueOf() - range[0].valueOf();
                if (diffMs > MAX_PERIOD_DAYS * DAY_MS) {
                  throw new Error(copy.createModal.periodTooLong);
                }
              },
            },
          ]}
        >
          <RangePicker
            showTime
            style={{ width: '100%' }}
            presets={rangePresets}
            data-testid="create-pack-period-picker"
          />
        </Form.Item>

        <Form.Item
          name="retentionDays"
          label={copy.createModal.retentionDaysLabel}
          extra={
            <Space orientation="vertical" size={6} style={{ width: '100%', marginTop: 6 }}>
              <Space wrap size={6}>
                {RETENTION_PRESETS.map((days) => (
                  <Button
                    key={days}
                    size="small"
                    type={retentionDays === days ? 'primary' : 'default'}
                    onClick={() => form.setFieldValue('retentionDays', days)}
                  >
                    {copy.createModal.daysUnit(days)}
                  </Button>
                ))}
                <Button
                  size="small"
                  type={retentionDays == null ? 'primary' : 'default'}
                  onClick={() => form.setFieldValue('retentionDays', null)}
                >
                  {copy.createModal.retentionNoLimit}
                </Button>
              </Space>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.createModal.retentionDaysExtra}
              </Text>
            </Space>
          }
          rules={[
            {
              validator: async (_, val?: number | null) => {
                if (val == null) return;
                if (
                  !Number.isInteger(val) ||
                  val < MIN_RETENTION_DAYS ||
                  val > MAX_RETENTION_DAYS
                ) {
                  throw new Error(copy.createModal.retentionDaysRangeError);
                }
              },
            },
          ]}
        >
          <InputNumber
            style={{ width: '100%' }}
            min={MIN_RETENTION_DAYS}
            max={MAX_RETENTION_DAYS}
            precision={0}
            placeholder={copy.createModal.retentionDaysPlaceholder}
            data-testid="create-pack-retention-days-input"
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}
