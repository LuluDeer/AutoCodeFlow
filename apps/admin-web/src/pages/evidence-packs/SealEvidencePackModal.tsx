import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Form,
  InputNumber,
  Modal,
  Space,
  Tag,
  Typography,
} from 'antd';
import { LockOutlined } from '@ant-design/icons';

import { sealEvidencePack } from '../../api/evidencePacks';
import { FONT_STACKS } from '../../theme/tokens';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import type { EvidencePacksCopy } from './locales';
import type { EvidencePackDetail, EvidencePackListItem } from './types';
import {
  DAY_MS,
  DEFAULT_RETENTION_DAYS,
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  minSealRetentionDays,
  shortSha256,
} from './utils';

const { Text } = Typography;

interface SealFormValues {
  retentionDays?: number | null;
}

interface SealEvidencePackModalProps {
  pack: EvidencePackListItem | null;
  copy: EvidencePacksCopy;
  onCancel: () => void;
  onSealed: (updated: EvidencePackDetail) => void;
}

const SEAL_RETENTION_PRESETS = [180, 365, 1095, 1825] as const;

export default function SealEvidencePackModal({
  pack,
  copy,
  onCancel,
  onSealed,
}: SealEvidencePackModalProps) {
  const [form] = Form.useForm<SealFormValues>();
  const [sealing, setSealing] = useState(false);

  const minAllowedDays = useMemo(
    () => (pack ? minSealRetentionDays(pack.retentionUntil) : null),
    [pack],
  );

  const retentionDays = Form.useWatch('retentionDays', form);

  useEffect(() => {
    if (!pack) return;
    form.setFieldsValue({
      retentionDays: minAllowedDays ? null : DEFAULT_RETENTION_DAYS,
    });
  }, [pack, minAllowedDays, form]);

  const projectedRetentionUntil = useMemo(() => {
    if (!pack) return null;
    if (typeof retentionDays === 'number' && Number.isInteger(retentionDays) && retentionDays > 0) {
      return new Date(Date.now() + retentionDays * DAY_MS).toISOString();
    }
    if (pack.retentionUntil && new Date(pack.retentionUntil).getTime() > Date.now()) {
      return pack.retentionUntil;
    }
    return new Date(Date.now() + DEFAULT_RETENTION_DAYS * DAY_MS).toISOString();
  }, [pack, retentionDays]);

  const handleConfirm = async () => {
    if (!pack) return;
    let values: SealFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    const payload =
      typeof values.retentionDays === 'number' && Number.isInteger(values.retentionDays)
        ? { retentionDays: values.retentionDays }
        : {};

    setSealing(true);
    try {
      const updated = await sealEvidencePack(pack.id, payload);
      message.success(copy.sealModal.sealSuccess);
      onSealed(updated);
    } catch (err: unknown) {
      showApiError(err, copy.sealModal.sealFailed);
    } finally {
      setSealing(false);
    }
  };

  return (
    <Modal
      open={!!pack}
      title={
        <Space size={8}>
          <LockOutlined />
          <span>{copy.sealModal.title}</span>
        </Space>
      }
      okText={copy.sealModal.confirm}
      cancelText={copy.actions.cancel}
      okButtonProps={{ icon: <LockOutlined /> }}
      confirmLoading={sealing}
      onOk={() => void handleConfirm()}
      onCancel={() => {
        if (!sealing) onCancel();
      }}
      width={560}
      destroyOnHidden
      mask={{ closable: !sealing }}
    >
      {pack ? (
        <Space orientation="vertical" size="middle" style={{ width: '100%', marginTop: 8 }}>
          <Alert
            type="warning"
            showIcon
            title={copy.sealModal.warningTitle}
            description={copy.sealModal.warningDesc}
          />

          <Descriptions
            size="small"
            bordered
            column={1}
            items={[
              {
                key: 'title',
                label: copy.sealModal.packTitleLabel,
                children: <Text strong>{pack.title}</Text>,
              },
              {
                key: 'scope',
                label: copy.sealModal.scopeLabel,
                children: (
                  <Space size={6} wrap>
                    <Tag>{copy.scope[pack.scopeType]}</Tag>
                    <Text code style={{ fontFamily: FONT_STACKS.mono }}>
                      {pack.scopeId}
                    </Text>
                  </Space>
                ),
              },
              {
                key: 'sha256',
                label: copy.sealModal.fingerprintLabel,
                children: (
                  <Text code style={{ fontFamily: FONT_STACKS.mono }}>
                    {shortSha256(pack.sha256)}
                  </Text>
                ),
              },
              {
                key: 'currentRetention',
                label: copy.sealModal.currentRetentionLabel,
                children: pack.retentionUntil
                  ? formatDateTime(pack.retentionUntil)
                  : copy.table.retentionUnset,
              },
            ]}
          />

          <Form<SealFormValues> form={form} layout="vertical">
            <Form.Item
              name="retentionDays"
              label={copy.sealModal.retentionDaysLabel}
              extra={
                <Space orientation="vertical" size={6} style={{ width: '100%', marginTop: 6 }}>
                  <Space wrap size={6}>
                    {SEAL_RETENTION_PRESETS.map((days) => {
                      const disabled = minAllowedDays !== null && days < minAllowedDays;
                      return (
                        <Button
                          key={days}
                          size="small"
                          disabled={disabled}
                          type={retentionDays === days ? 'primary' : 'default'}
                          onClick={() => form.setFieldValue('retentionDays', days)}
                        >
                          {copy.createModal.daysUnit(days)}
                        </Button>
                      );
                    })}
                  </Space>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {minAllowedDays && pack.retentionUntil
                      ? copy.sealModal.retentionKeepExistingHint(
                          formatDateTime(pack.retentionUntil),
                          minAllowedDays,
                        )
                      : copy.sealModal.retentionDaysHint}
                  </Text>
                  {projectedRetentionUntil ? (
                    <Text style={{ fontSize: 12 }}>
                      {copy.sealModal.previewDeadlineLabel}:{' '}
                      <Text strong>{formatDateTime(projectedRetentionUntil)}</Text>
                    </Text>
                  ) : null}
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
                    if (minAllowedDays !== null && val < minAllowedDays) {
                      throw new Error(copy.sealModal.retentionShortenError(minAllowedDays));
                    }
                  },
                },
              ]}
            >
              <InputNumber
                style={{ width: '100%' }}
                min={minAllowedDays ?? MIN_RETENTION_DAYS}
                max={MAX_RETENTION_DAYS}
                precision={0}
                placeholder={copy.sealModal.retentionDaysPlaceholder}
                data-testid="seal-pack-retention-days-input"
              />
            </Form.Item>
          </Form>
        </Space>
      ) : null}
    </Modal>
  );
}
