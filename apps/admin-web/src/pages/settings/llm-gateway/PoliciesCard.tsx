import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  InputNumber,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { DeleteOutlined } from '@ant-design/icons';
import { message } from '../../../utils/toast';
import { showApiError } from '../../../utils/error';
import { gatewayApi } from './api';
import { apiKeysApi } from '../../../api/api-keys';
import type { GatewayPolicyView, SavePolicyPayload } from './types';
import { formatDateTime } from '../../../utils/timeFormat';

interface PolicyDraft {
  allowedModels: string[];
  requestsPerMinute: number | null;
  maxConcurrentRequests: number | null;
  enabled: boolean;
}

function toDraft(row: GatewayPolicyView): PolicyDraft {
  return {
    allowedModels: row.allowedModels ?? [],
    requestsPerMinute: row.requestsPerMinute ?? null,
    maxConcurrentRequests: row.maxConcurrentRequests ?? null,
    enabled: row.enabled,
  };
}

function formatDate(iso: string): string {
  return formatDateTime(iso);
}

function isExpired(iso: string): boolean {
  return new Date(iso).getTime() <= Date.now();
}

/**
 * W4-1：Key 策略编辑卡片。
 * 每行一把 API Key 的模型白名单与每分钟限额；未配置策略的 Key 默认放行。
 */
export default function PoliciesCard({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const [policies, setPolicies] = useState<GatewayPolicyView[]>([]);
  const [availableKeys, setAvailableKeys] = useState<GatewayPolicyView[]>([]);
  const [drafts, setDrafts] = useState<Record<number, PolicyDraft>>({});
  const [loading, setLoading] = useState(false);
  const [savingId, setSavingId] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [newKeyId, setNewKeyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [policyRows, keyRows] = await Promise.all([
        gatewayApi.listPolicies(),
        apiKeysApi.list(),
      ]);
      setPolicies(policyRows);
      setAvailableKeys(
        keyRows.map((k) => ({
          apiKeyId: k.id,
          name: k.name,
          keyPrefix: k.keyPrefix,
          scope: k.scope,
          allowedModels: null,
          requestsPerMinute: null,
          maxConcurrentRequests: null,
          enabled: true,
          expiresAt: k.expiresAt ?? null,
        })),
      );
      const next: Record<number, PolicyDraft> = {};
      for (const row of policyRows) next[row.apiKeyId] = toDraft(row);
      setDrafts(next);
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

  const coveredIds = useMemo(
    () => new Set(policies.map((p) => p.apiKeyId)),
    [policies],
  );

  const addableOptions = useMemo(
    () =>
      availableKeys
        .filter((k) => !coveredIds.has(k.apiKeyId))
        .map((k) => ({
          value: k.apiKeyId,
          label: `${k.name || k.keyPrefix} · ${k.keyPrefix}`,
        })),
    [availableKeys, coveredIds],
  );

  const emptyRow = (apiKeyId: number): GatewayPolicyView => ({
    apiKeyId,
    name: '',
    keyPrefix: '',
    scope: '',
    allowedModels: null,
    requestsPerMinute: null,
    maxConcurrentRequests: null,
    enabled: true,
    expiresAt: null,
  });

  const updateDraft = (apiKeyId: number, patch: Partial<PolicyDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [apiKeyId]: { ...(prev[apiKeyId] ?? toDraft(emptyRow(apiKeyId))), ...patch },
    }));
  };

  const onSave = async (row: GatewayPolicyView) => {
    const draft = drafts[row.apiKeyId];
    if (!draft) return;
    const payload: SavePolicyPayload = {
      allowedModels: draft.allowedModels.length > 0 ? draft.allowedModels : null,
      requestsPerMinute: draft.requestsPerMinute,
      maxConcurrentRequests: draft.maxConcurrentRequests,
      enabled: draft.enabled,
    };
    setSavingId(row.apiKeyId);
    try {
      await gatewayApi.upsertPolicy(row.apiKeyId, payload);
      message.success(t('llmGateway.policies.saved'));
      await load();
    } catch (err) {
      showApiError(err);
    } finally {
      setSavingId(null);
    }
  };

  const onAdd = async () => {
    if (newKeyId == null) return;
    setSavingId(newKeyId);
    try {
      await gatewayApi.upsertPolicy(newKeyId, {
        allowedModels: null,
        requestsPerMinute: null,
        maxConcurrentRequests: null,
        enabled: true,
      });
      message.success(t('llmGateway.policies.saved'));
      setNewKeyId(null);
      await load();
    } catch (err) {
      showApiError(err);
    } finally {
      setSavingId(null);
    }
  };

  const onDelete = async (apiKeyId: number) => {
    try {
      await gatewayApi.deletePolicy(apiKeyId);
      message.success(t('llmGateway.policies.delete'));
      await load();
    } catch (err) {
      showApiError(err);
    }
  };

  return (
    <Card size={compact ? 'small' : 'default'} title={t('llmGateway.tab.policies')}>
      <Typography.Paragraph type="secondary">
        {t('llmGateway.policies.hint')}
      </Typography.Paragraph>
      {loadError ? (
        <Alert type="error" showIcon title={t('llmGateway.common.loadFailed')} />
      ) : null}
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Space wrap>
          <Select
            style={{ minWidth: 240 }}
            value={newKeyId ?? undefined}
            onChange={(v: number) => setNewKeyId(v)}
            options={addableOptions}
            placeholder={t('llmGateway.policies.col.key')}
            allowClear
          />
          <Button
            type="primary"
            disabled={newKeyId == null}
            loading={savingId != null}
            onClick={() => void onAdd()}
          >
            {t('llmGateway.policies.save')}
          </Button>
        </Space>
        <Table<GatewayPolicyView>
          size="small"
          rowKey={(r) => r.apiKeyId}
          loading={loading}
          pagination={false}
          dataSource={policies}
          locale={{ emptyText: t('llmGateway.policies.empty') }}
          columns={[
            {
              title: t('llmGateway.policies.col.key'),
              render: (_: unknown, row) => (
                <div>
                  <div>{row.name || row.keyPrefix}</div>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {row.keyPrefix} · {row.scope}
                  </Typography.Text>
                  {row.expiresAt ? (
                    <Tag color={isExpired(row.expiresAt) ? 'red' : 'default'}>
                      {t('llmGateway.policies.expiresAt')} {formatDate(row.expiresAt)}
                    </Tag>
                  ) : null}
                </div>
              ),
            },
            {
              title: t('llmGateway.policies.col.allowedModels'),
              render: (_: unknown, row) => (
                <Select
                  mode="tags"
                  style={{ minWidth: 220 }}
                  value={drafts[row.apiKeyId]?.allowedModels ?? []}
                  placeholder={t('llmGateway.policies.modelsPlaceholder')}
                  onChange={(v: string[]) =>
                    updateDraft(row.apiKeyId, { allowedModels: v })
                  }
                />
              ),
            },
            {
              title: t('llmGateway.policies.col.rateLimit'),
              render: (_: unknown, row) => (
                <InputNumber
                  min={1}
                  step={1}
                  value={drafts[row.apiKeyId]?.requestsPerMinute ?? undefined}
                  placeholder={t('llmGateway.policies.rateLimitPlaceholder')}
                  onChange={(v) =>
                    updateDraft(row.apiKeyId, {
                      requestsPerMinute: v == null ? null : Number(v),
                    })
                  }
                />
              ),
            },
            {
              title: t('llmGateway.policies.col.concurrency'),
              render: (_: unknown, row) => (
                <InputNumber
                  min={1}
                  step={1}
                  value={drafts[row.apiKeyId]?.maxConcurrentRequests ?? undefined}
                  placeholder={t('llmGateway.policies.concurrencyPlaceholder')}
                  onChange={(v) =>
                    updateDraft(row.apiKeyId, {
                      maxConcurrentRequests: v == null ? null : Number(v),
                    })
                  }
                />
              ),
            },
            {
              title: t('llmGateway.policies.col.enabled'),
              render: (_: unknown, row) => (
                <Switch
                  checked={drafts[row.apiKeyId]?.enabled ?? true}
                  onChange={(v) => updateDraft(row.apiKeyId, { enabled: v })}
                />
              ),
            },
            {
              title: t('llmGateway.policies.col.actions'),
              render: (_: unknown, row) => (
                <Space size={4}>
                  <Button
                    size="small"
                    loading={/* constant-time-exempt: savingId 是 UI 本地 loading 状态里的策略行 apiKeyId（标识符），不是凭据值 */ savingId === row.apiKeyId}
                    onClick={() => void onSave(row)}
                  >
                    {t('llmGateway.policies.edit')}
                  </Button>
                  <Popconfirm
                    title={t('llmGateway.policies.deleteConfirm')}
                    onConfirm={() => void onDelete(row.apiKeyId)}
                  >
                    <Button size="small" danger icon={<DeleteOutlined />} />
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Space>
    </Card>
  );
}
