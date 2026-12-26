import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Input,
  InputNumber,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { message } from '../../../utils/toast';
import { showApiError } from '../../../utils/error';
import { gatewayApi } from './api';
import type { GatewayCapabilityMap } from './types';

interface CapabilityRow {
  id: string;
  providerId: string;
  model: string;
  contextWindow: number | null;
  visionSupported: boolean;
}

let rowSeq = 0;
function nextRowId(): string {
  rowSeq += 1;
  return `cap-${rowSeq}`;
}

function toRows(map: GatewayCapabilityMap): CapabilityRow[] {
  return Object.entries(map).map(([key, entry]) => {
    const [providerId = '', model = ''] = key.split('/');
    return {
      id: nextRowId(),
      providerId,
      model,
      contextWindow: entry.contextWindow,
      visionSupported: entry.visionSupported,
    };
  });
}

/**
 * W5-1：模型能力元数据编辑卡片。
 * 按 providerId/model 登记上下文窗口与视觉支持；未登记的目标按保守放行处理。
 */
export default function CapabilitiesCard({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<CapabilityRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const map = await gatewayApi.listCapabilities();
      setRows(toRows(map));
    } catch (err) {
      setLoadError(err);
      showApiError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateRow = (id: string, patch: Partial<CapabilityRow>) => {
    setRows((prev) =>
      prev.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    );
  };

  const addRow = () => {
    setRows((prev) => [
      ...prev,
      {
        id: nextRowId(),
        providerId: '',
        model: '',
        contextWindow: null,
        visionSupported: false,
      },
    ]);
  };

  const removeRow = (id: string) => {
    setRows((prev) => prev.filter((r) => r.id !== id));
  };

  const onSave = async () => {
    const payload: GatewayCapabilityMap = {};
    for (const row of rows) {
      const providerId = row.providerId.trim();
      const model = row.model.trim();
      if (!providerId || !model) continue;
      payload[`${providerId}/${model}`] = {
        contextWindow: row.contextWindow,
        visionSupported: row.visionSupported,
      };
    }
    setSaving(true);
    try {
      await gatewayApi.saveCapabilities(payload);
      message.success(t('llmGateway.capabilities.saved'));
      await load();
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const visionCount = rows.filter((r) => r.visionSupported).length;

  return (
    <Card size={compact ? 'small' : 'default'} title={t('llmGateway.tab.capabilities')}>
      <Typography.Paragraph type="secondary">
        {t('llmGateway.capabilities.hint')}
      </Typography.Paragraph>
      <Space
        wrap
        size={8}
        align="center"
        style={{ marginBottom: 12 }}
        aria-label={t('llmGateway.capabilities.chipsLabel')}
      >
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('llmGateway.capabilities.chipsLabel')}
        </Typography.Text>
        <Tag color="blue" style={{ marginInlineEnd: 0 }}>
          {t('llmGateway.capabilities.chip.tools')}
        </Tag>
        <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
          {t('llmGateway.capabilities.chip.embeddings')}
        </Tag>
        <Tag
          color={visionCount > 0 ? 'purple' : 'default'}
          style={{ marginInlineEnd: 0 }}
        >
          {t('llmGateway.capabilities.chip.vision')}
        </Tag>
        <Tag color="green" style={{ marginInlineEnd: 0 }}>
          {t('llmGateway.capabilities.chip.streaming')}
        </Tag>
      </Space>
      {loadError ? (
        <Alert type="error" showIcon title={t('llmGateway.common.loadFailed')} />
      ) : null}
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Table<CapabilityRow>
          size="small"
          rowKey={(r) => r.id}
          loading={loading}
          pagination={false}
          dataSource={rows}
          locale={{ emptyText: t('llmGateway.capabilities.empty') }}
          columns={[
            {
              title: t('llmGateway.capabilities.col.provider'),
              render: (_: unknown, row) => (
                <Space wrap size={8}>
                  <Input
                    style={{ width: 160 }}
                    value={row.providerId}
                    placeholder={t('llmGateway.capabilities.providerPlaceholder')}
                    onChange={(e) => updateRow(row.id, { providerId: e.target.value })}
                  />
                  <Input
                    style={{ width: 160 }}
                    value={row.model}
                    placeholder={t('llmGateway.capabilities.modelPlaceholder')}
                    onChange={(e) => updateRow(row.id, { model: e.target.value })}
                  />
                </Space>
              ),
            },
            {
              title: t('llmGateway.capabilities.col.contextWindow'),
              render: (_: unknown, row) => (
                <InputNumber
                  min={1}
                  step={1}
                  value={row.contextWindow ?? undefined}
                  placeholder={t('llmGateway.capabilities.windowPlaceholder')}
                  onChange={(v) =>
                    updateRow(row.id, {
                      contextWindow: v == null ? null : Number(v),
                    })
                  }
                />
              ),
            },
            {
              title: t('llmGateway.capabilities.col.vision'),
              render: (_: unknown, row) => (
                <Switch
                  checked={row.visionSupported}
                  onChange={(v) => updateRow(row.id, { visionSupported: v })}
                />
              ),
            },
            {
              title: t('llmGateway.capabilities.col.actions'),
              render: (_: unknown, row) => (
                <Button size="small" danger onClick={() => removeRow(row.id)}>
                  {t('llmGateway.capabilities.remove')}
                </Button>
              ),
            },
          ]}
        />
        <Space wrap>
          <Button onClick={addRow}>{t('llmGateway.capabilities.add')}</Button>
          <Button type="primary" loading={saving || loading} onClick={() => void onSave()}>
            {t('llmGateway.capabilities.save')}
          </Button>
        </Space>
      </Space>
    </Card>
  );
}
