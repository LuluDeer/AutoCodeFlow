/**
 * ALLOW: Wave 39–43 该管理面板的读面/编辑表单/抽屉交互编排集中在单组件，纯判据已外提、余下为最小接线成本，拆分属独立重构。
 * W17-4：LLM 网关模型路由 A/B 变体管理面板。
 *
 * - `GET|PUT /ai/llm-gateway/routing-variants/:alias`：按 alias 读 / 整组替换
 *   变体（model / weight / enabled，权重和 ≤ 100，非法 400）；
 * - `GET /ai/llm-gateway/routing-stats?alias=`：按 routingVariant 聚合调用数 /
 *   错误率，查看流量分布。
 *
 * 路由 `/llm-gateway/routing-variants` 与 `modelRouting` 词条单元由 lead 收口时
 * 接线（见 artifacts/wave17/routing.json 的 wiredSnippets）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Table,
  Typography,
} from 'antd';
import { DeleteOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';

import { client } from '../../api/client';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';

/** 单条路由变体视图（对应后端 RoutingVariantViewDto）。 */
export interface RoutingVariantView {
  id: string;
  alias: string;
  model: string;
  weight: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 一个 alias 的整组路由变体（对应后端 RoutingVariantGroupDto）。 */
export interface RoutingVariantGroup {
  alias: string;
  totalWeight: number;
  variants: RoutingVariantView[];
}

/** 按变体聚合的调用统计（对应后端 RoutingStatRowDto）。 */
export interface RoutingStatRow {
  variant: string;
  calls: number;
  errors: number;
  errorRate: number;
  avgLatencyMs: number;
  promptTokens: number;
  completionTokens: number;
  costMicroUsd: number;
  lastCalledAt: string | null;
}

interface AliasTarget {
  providerId: string;
  model: string;
}

interface EditableVariant {
  key: string;
  model: string;
  weight: number;
  enabled: boolean;
}

let nextRowKey = 1;
const newRowKey = (): string => `variant-row-${nextRowKey++}`;

const FALLBACK_ALIASES = ['fast', 'balanced', 'reasoning'];

const getGroup = (alias: string, signal?: AbortSignal): Promise<RoutingVariantGroup> =>
  client.get<RoutingVariantGroup>(
    `/ai/llm-gateway/routing-variants/${encodeURIComponent(alias)}`,
    { signal },
  );

const getStats = (alias: string, signal?: AbortSignal): Promise<RoutingStatRow[]> =>
  client.get<RoutingStatRow[]>('/ai/llm-gateway/routing-stats', {
    params: alias ? { alias } : undefined,
    signal,
  });

export default function RoutingVariantsPanel() {
  const { t } = useTranslation();
  const admin = isAdminUser(useAuthStore((s) => s.user));

  const [aliasOptions, setAliasOptions] = useState<string[]>(FALLBACK_ALIASES);
  const [alias, setAlias] = useState('');
  const [variants, setVariants] = useState<EditableVariant[]>([]);
  const [stats, setStats] = useState<RoutingStatRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!admin) return;
    let cancelled = false;
    void (async () => {
      try {
        const map = await client.get<Record<string, AliasTarget>>('/ai/llm-gateway/aliases');
        const keys = Object.keys(map ?? {});
        if (!cancelled) {
          setAliasOptions(keys.length > 0 ? keys : FALLBACK_ALIASES);
          setAlias((current) =>
            current && keys.includes(current) ? current : (keys[0] ?? FALLBACK_ALIASES[0]),
          );
        }
      } catch {
        if (!cancelled) setAliasOptions(FALLBACK_ALIASES);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [admin]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!admin || !alias) return;
      setLoading(true);
      setError(null);
      try {
        const [group, statRows] = await Promise.all([
          getGroup(alias, signal),
          getStats(alias, signal),
        ]);
        setVariants(
          (group?.variants ?? []).map((v) => ({
            key: v.id || newRowKey(),
            model: v.model,
            weight: v.weight,
            enabled: v.enabled,
          })),
        );
        setStats(Array.isArray(statRows) ? statRows : []);
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [admin, alias],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const totalWeight = useMemo(
    () => variants.reduce((sum, v) => sum + (Number.isFinite(v.weight) ? v.weight : 0), 0),
    [variants],
  );
  const totalCalls = useMemo(
    () => stats.reduce((sum, row) => sum + (row.calls ?? 0), 0),
    [stats],
  );

  const patchVariant = (key: string, patch: Partial<EditableVariant>) => {
    setVariants((prev) => prev.map((v) => (v.key === key ? { ...v, ...patch } : v)));
  };

  const handleSave = async () => {
    const payload = variants.map((v) => ({
      model: v.model.trim(),
      weight: v.weight,
      enabled: v.enabled,
    }));
    if (payload.some((v) => !v.model)) {
      message.error(t('modelRouting.msg.modelRequired'));
      return;
    }
    if (
      payload.some(
        (v) => !Number.isInteger(v.weight) || v.weight < 0 || v.weight > 100,
      )
    ) {
      message.error(t('modelRouting.msg.weightInvalid'));
      return;
    }
    if (new Set(payload.map((v) => v.model)).size !== payload.length) {
      message.error(t('modelRouting.msg.duplicateModel'));
      return;
    }
    if (payload.reduce((sum, v) => sum + v.weight, 0) > 100) {
      message.error(t('modelRouting.msg.weightOverflow'));
      return;
    }

    setSaving(true);
    try {
      const saved = await client.put<RoutingVariantGroup>(
        `/ai/llm-gateway/routing-variants/${encodeURIComponent(alias)}`,
        { variants: payload },
      );
      setVariants(
        (saved?.variants ?? []).map((v) => ({
          key: v.id || newRowKey(),
          model: v.model,
          weight: v.weight,
          enabled: v.enabled,
        })),
      );
      message.success(t('modelRouting.msg.saved'));
      await load();
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const editorColumns: ColumnsType<EditableVariant> = [
    {
      title: t('modelRouting.col.model'),
      dataIndex: 'model',
      key: 'model',
      render: (_, row) => (
        <Input
          value={row.model}
          maxLength={128}
          placeholder={t('modelRouting.placeholder.model')}
          onChange={(e) => patchVariant(row.key, { model: e.target.value })}
        />
      ),
    },
    {
      title: t('modelRouting.col.weight'),
      dataIndex: 'weight',
      key: 'weight',
      width: 150,
      render: (_, row) => (
        <InputNumber
          min={0}
          max={100}
          precision={0}
          value={row.weight}
          onChange={(value) => patchVariant(row.key, { weight: typeof value === 'number' ? value : 0 })}
        />
      ),
    },
    {
      title: t('modelRouting.col.enabled'),
      dataIndex: 'enabled',
      key: 'enabled',
      width: 90,
      render: (_, row) => (
        <Switch checked={row.enabled} onChange={(checked) => patchVariant(row.key, { enabled: checked })} />
      ),
    },
    {
      title: t('modelRouting.col.actions'),
      key: 'actions',
      width: 90,
      render: (_, row) => (
        <Button
          size="small"
          danger
          icon={<DeleteOutlined />}
          onClick={() => setVariants((prev) => prev.filter((v) => v.key !== row.key))}
        >
          {t('modelRouting.action.remove')}
        </Button>
      ),
    },
  ];

  const statColumns: ColumnsType<RoutingStatRow> = [
    {
      title: t('modelRouting.col.variant'),
      dataIndex: 'variant',
      key: 'variant',
      render: (value: string) => value || t('modelRouting.stats.fallbackVariant'),
    },
    { title: t('modelRouting.col.calls'), dataIndex: 'calls', key: 'calls' },
    { title: t('modelRouting.col.errors'), dataIndex: 'errors', key: 'errors' },
    {
      title: t('modelRouting.col.errorRate'),
      dataIndex: 'errorRate',
      key: 'errorRate',
      render: (value: number) => `${((value ?? 0) * 100).toFixed(2)}%`,
    },
    { title: t('modelRouting.col.avgLatencyMs'), dataIndex: 'avgLatencyMs', key: 'avgLatencyMs' },
    {
      title: t('modelRouting.col.lastCalledAt'),
      dataIndex: 'lastCalledAt',
      key: 'lastCalledAt',
      render: (value: string | null) => (value ? formatDateTime(value) : '—'),
    },
  ];

  if (!admin) {
    return <Alert type="warning" showIcon title={t('modelRouting.msg.noPermission')} />;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <PageHeader
        title={t('modelRouting.title')}
        description={t('modelRouting.description')}
        extra={
          <Button
            icon={<ReloadOutlined />}
            onClick={() => void load()}
            loading={loading}
          >
            {t('modelRouting.action.refresh')}
          </Button>
        }
      />
      {error ? (
        <StateError
          error={error}
          title={t('modelRouting.msg.loadFailed')}
          onRetry={() => void load()}
        />
      ) : null}

      <Card title={t('modelRouting.aliasTitle')}>
        <Space orientation="vertical" style={{ width: '100%' }} size="small">
          <Typography.Text type="secondary">{t('modelRouting.aliasDesc')}</Typography.Text>
          <Space>
            <Select<string>
              style={{ width: 240 }}
              value={alias || undefined}
              onChange={setAlias}
              options={aliasOptions.map((a) => ({ value: a, label: a }))}
              placeholder={t('modelRouting.field.alias')}
            />
            <Button onClick={() => void load()} loading={loading}>
              {t('modelRouting.action.load')}
            </Button>
          </Space>
        </Space>
      </Card>

      <Card
        title={t('modelRouting.variantsTitle')}
        extra={
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() =>
              setVariants((prev) => [
                ...prev,
                { key: newRowKey(), model: '', weight: 0, enabled: true },
              ])
            }
          >
            {t('modelRouting.action.addVariant')}
          </Button>
        }
      >
        <Typography.Paragraph type="secondary">
          {t('modelRouting.weightHint')}
        </Typography.Paragraph>
        <Typography.Paragraph
          strong
          type={totalWeight > 100 ? 'danger' : undefined}
        >
          {t('modelRouting.weightSum', { total: totalWeight })}
        </Typography.Paragraph>
        <Table<EditableVariant>
          rowKey="key"
          loading={loading}
          dataSource={variants}
          columns={editorColumns}
          size="small"
          pagination={false}
          locale={{ emptyText: t('modelRouting.msg.emptyVariants') }}
        />
        <Space style={{ marginTop: 16 }}>
          <Button type="primary" loading={saving} onClick={() => void handleSave()}>
            {t('modelRouting.action.save')}
          </Button>
        </Space>
      </Card>

      <Card title={t('modelRouting.statsTitle')}>
        <Typography.Paragraph type="secondary">
          {t('modelRouting.statsDesc')}
        </Typography.Paragraph>
        <Typography.Paragraph>
          {t('modelRouting.stats.total', { total: totalCalls })}
        </Typography.Paragraph>
        <Table<RoutingStatRow>
          rowKey="variant"
          loading={loading}
          dataSource={stats}
          columns={statColumns}
          size="small"
          pagination={false}
          locale={{ emptyText: t('modelRouting.msg.noStats') }}
        />
      </Card>
    </div>
  );
}
