/**
 * ALLOW: Wave 39–43 该管理面板的读面/编辑表单/抽屉交互编排集中在单组件，纯判据已外提、余下为最小接线成本，拆分属独立重构。
 * W16-2 / R3、R8 结构思路：LLM 网关花费上限 / 预算熔断管理面板。
 *
 * 三块内容：
 *  1. 模型单价表（`GET|POST /ai/llm-gateway/prices`，微美元 / 1k token）；
 *  2. Key 预算上限编辑（复用 `GET|PUT /ai/llm-gateway/policies[/:id]`，保留原策略字段）；
 *  3. 窗口花费汇总（`GET /ai/llm-gateway/spend?period=...`）。
 *
 * 路由 `/llm-gateway/spend` 由 lead 收口时注册，并把 `llmGatewaySpend` 词条组接入
 * locale barrel / `units.generated.ts`。
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { groupDigits } from '../../utils/number-format';
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';

import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { llmGatewaySpendApi } from '../../api/llmGatewaySpend';

export type LlmBudgetPeriod = 'day' | 'month' | 'total';

/** 长上下文阶梯价档（对应后端 `ModelPriceTierDto`）。 */
export interface ModelPriceTier {
  minInputTokens: number;
  inputMicroUsdPer1k: number;
  outputMicroUsdPer1k: number;
  cacheReadMicroUsdPer1k?: number | null;
  cacheWriteMicroUsdPer1k?: number | null;
}

/** 模型单价视图（对应后端 `ModelPriceViewDto`）。 */
export interface ModelPriceView {
  id: string;
  provider: string;
  model: string;
  inputMicroUsdPer1k: number;
  outputMicroUsdPer1k: number;
  cacheReadMicroUsdPer1k?: number | null;
  cacheWriteMicroUsdPer1k?: number | null;
  tieredPricing?: ModelPriceTier[] | null;
  effectiveFrom: string;
}

/** 模型单价写载荷（对应后端 `UpsertModelPriceDto`）。 */
export interface UpsertModelPricePayload {
  provider: string;
  model: string;
  inputMicroUsdPer1k: number;
  outputMicroUsdPer1k: number;
  cacheReadMicroUsdPer1k?: number | null;
  cacheWriteMicroUsdPer1k?: number | null;
  tieredPricing?: ModelPriceTier[] | null;
}

interface PriceFormTier {
  minInputTokens?: number | null;
  inputMicroUsdPer1k?: number | null;
  outputMicroUsdPer1k?: number | null;
  cacheReadMicroUsdPer1k?: number | null;
  cacheWriteMicroUsdPer1k?: number | null;
}

interface PriceFormValues {
  provider: string;
  model: string;
  inputMicroUsdPer1k: number;
  outputMicroUsdPer1k: number;
  cacheReadMicroUsdPer1k?: number | null;
  cacheWriteMicroUsdPer1k?: number | null;
  tieredPricing?: PriceFormTier[];
}

/** 按 Key 汇总的窗口花费视图（对应后端 `SpendSummaryRowDto`）。 */
export interface SpendSummaryRow {
  apiKeyId: number;
  name: string;
  keyPrefix: string;
  period: LlmBudgetPeriod | null;
  capMicroUsd: number | null;
  spendMicroUsd: number;
  callCount: number;
}

/** Key 网关策略视图（只声明预算面板关心的字段 + 原策略字段透传）。 */
export interface GatewayPolicyView {
  apiKeyId: number;
  name: string;
  keyPrefix: string;
  scope: string;
  allowedModels: string[] | null;
  requestsPerMinute: number | null;
  maxConcurrentRequests: number | null;
  enabled: boolean;
  spendCapPeriod?: LlmBudgetPeriod | null;
  spendCapMicroUsd?: number | null;
}

/** PUT `/policies/:apiKeyId` 载荷（保留原策略字段，只改预算字段）。 */
export interface GatewayPolicyCapPayload {
  allowedModels: string[] | null;
  requestsPerMinute: number | null;
  maxConcurrentRequests: number | null;
  enabled: boolean;
  spendCapPeriod: LlmBudgetPeriod | null;
  spendCapMicroUsd: number | null;
}

const PERIODS: LlmBudgetPeriod[] = ['day', 'month', 'total'];

const PERIOD_TEXT_KEYS: Record<LlmBudgetPeriod, string> = {
  day: 'llmGatewaySpend.period.day',
  month: 'llmGatewaySpend.period.month',
  total: 'llmGatewaySpend.period.total',
};

const MAX_PRICING_TIERS = 32;
const TIER_THRESHOLD_PRESETS = [128_000, 200_000] as const;

function formatMicroRate(v: number | null | undefined): string {
  return v == null ? '—' : groupDigits(v);
}

function sortPriceTiers(tiers: ModelPriceTier[] | null | undefined): ModelPriceTier[] {
  if (!Array.isArray(tiers) || tiers.length === 0) return [];
  return [...tiers].sort((a, b) => a.minInputTokens - b.minInputTokens);
}

function normalizePriceTiers(
  rawTiers: PriceFormTier[] | undefined,
  isEn: boolean,
): { ok: true; tiers: ModelPriceTier[] } | { ok: false; error: string } {
  if (!Array.isArray(rawTiers) || rawTiers.length === 0) {
    return { ok: true, tiers: [] };
  }
  if (rawTiers.length > MAX_PRICING_TIERS) {
    return {
      ok: false,
      error: isEn
        ? `At most ${MAX_PRICING_TIERS} pricing tiers are allowed`
        : `最多允许配置 ${MAX_PRICING_TIERS} 个阶梯档位`,
    };
  }
  const seen = new Set<number>();
  const normalized: ModelPriceTier[] = [];
  for (const item of rawTiers) {
    if (
      typeof item?.minInputTokens !== 'number' ||
      typeof item?.inputMicroUsdPer1k !== 'number' ||
      typeof item?.outputMicroUsdPer1k !== 'number'
    ) {
      return {
        ok: false,
        error: isEn
          ? 'Please complete threshold, input price, and output price for each tier'
          : '请完整填写每个阶梯档位的输入阈值、输入单价和输出单价',
      };
    }
    if (seen.has(item.minInputTokens)) {
      return {
        ok: false,
        error: isEn
          ? `Duplicate tier threshold: ${groupDigits(item.minInputTokens)} tokens`
          : `阶梯输入阈值重复：${groupDigits(item.minInputTokens)} tokens`,
      };
    }
    seen.add(item.minInputTokens);
    const tier: ModelPriceTier = {
      minInputTokens: item.minInputTokens,
      inputMicroUsdPer1k: item.inputMicroUsdPer1k,
      outputMicroUsdPer1k: item.outputMicroUsdPer1k,
    };
    if (typeof item.cacheReadMicroUsdPer1k === 'number') {
      tier.cacheReadMicroUsdPer1k = item.cacheReadMicroUsdPer1k;
    }
    if (typeof item.cacheWriteMicroUsdPer1k === 'number') {
      tier.cacheWriteMicroUsdPer1k = item.cacheWriteMicroUsdPer1k;
    }
    normalized.push(tier);
  }
  normalized.sort((a, b) => a.minInputTokens - b.minInputTokens);
  return { ok: true, tiers: normalized };
}

function toPayload(row: GatewayPolicyView): GatewayPolicyCapPayload {
  return {
    allowedModels: row.allowedModels,
    requestsPerMinute: row.requestsPerMinute,
    maxConcurrentRequests: row.maxConcurrentRequests,
    enabled: row.enabled,
    spendCapPeriod: row.spendCapPeriod ?? null,
    spendCapMicroUsd: row.spendCapMicroUsd ?? null,
  };
}

export default function SpendCapPanel() {
  const { t, i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const bi = (zhText: string, enText: string) => (isEn ? enText : zhText);
  const { token } = theme.useToken();
  const admin = isAdminUser(useAuthStore((s) => s.user));

  const [prices, setPrices] = useState<ModelPriceView[]>([]);
  const [policies, setPolicies] = useState<GatewayPolicyView[]>([]);
  const [spendRows, setSpendRows] = useState<SpendSummaryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [spendPeriod, setSpendPeriod] = useState<LlmBudgetPeriod | undefined>();
  const [editingPrice, setEditingPrice] = useState<ModelPriceView | null>(null);
  const [editing, setEditing] = useState<GatewayPolicyView | null>(null);
  const [editPeriod, setEditPeriod] = useState<LlmBudgetPeriod>('day');
  const [editCap, setEditCap] = useState<number | null>(null);

  const [priceForm] = Form.useForm<PriceFormValues>();

  const loadSpend = useCallback(
    async (period: LlmBudgetPeriod | undefined, signal?: AbortSignal) => {
      const rows = await llmGatewaySpendApi.getSpend(period, signal);
      setSpendRows(Array.isArray(rows) ? rows : []);
    },
    [],
  );

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!admin) return;
      setLoading(true);
      setError(null);
      try {
        const [priceList, policyList] = await Promise.all([
          llmGatewaySpendApi.listPrices(signal),
          llmGatewaySpendApi.listPolicies(signal),
        ]);
        setPrices(Array.isArray(priceList) ? priceList : []);
        setPolicies(Array.isArray(policyList) ? policyList : []);
        await loadSpend(spendPeriod, signal);
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [admin, loadSpend, spendPeriod],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const startEditPrice = (row: ModelPriceView) => {
    setEditingPrice(row);
    priceForm.setFieldsValue({
      provider: row.provider,
      model: row.model,
      inputMicroUsdPer1k: row.inputMicroUsdPer1k,
      outputMicroUsdPer1k: row.outputMicroUsdPer1k,
      cacheReadMicroUsdPer1k: row.cacheReadMicroUsdPer1k ?? undefined,
      cacheWriteMicroUsdPer1k: row.cacheWriteMicroUsdPer1k ?? undefined,
      tieredPricing: sortPriceTiers(row.tieredPricing).map((tier) => ({
        minInputTokens: tier.minInputTokens,
        inputMicroUsdPer1k: tier.inputMicroUsdPer1k,
        outputMicroUsdPer1k: tier.outputMicroUsdPer1k,
        cacheReadMicroUsdPer1k: tier.cacheReadMicroUsdPer1k ?? undefined,
        cacheWriteMicroUsdPer1k: tier.cacheWriteMicroUsdPer1k ?? undefined,
      })),
    });
  };

  const cancelEditPrice = () => {
    setEditingPrice(null);
    priceForm.resetFields();
  };

  const savePrice = async (values: PriceFormValues) => {
    const tierCheck = normalizePriceTiers(values.tieredPricing, isEn);
    if (!tierCheck.ok) {
      message.error(tierCheck.error);
      return;
    }

    const sameEditingTarget =
      editingPrice != null &&
      editingPrice.provider === values.provider &&
      editingPrice.model === values.model;

    const payload: UpsertModelPricePayload = {
      provider: values.provider,
      model: values.model,
      inputMicroUsdPer1k: values.inputMicroUsdPer1k,
      outputMicroUsdPer1k: values.outputMicroUsdPer1k,
    };

    if (typeof values.cacheReadMicroUsdPer1k === 'number') {
      payload.cacheReadMicroUsdPer1k = values.cacheReadMicroUsdPer1k;
    } else if (sameEditingTarget && editingPrice.cacheReadMicroUsdPer1k != null) {
      payload.cacheReadMicroUsdPer1k = null;
    }

    if (typeof values.cacheWriteMicroUsdPer1k === 'number') {
      payload.cacheWriteMicroUsdPer1k = values.cacheWriteMicroUsdPer1k;
    } else if (sameEditingTarget && editingPrice.cacheWriteMicroUsdPer1k != null) {
      payload.cacheWriteMicroUsdPer1k = null;
    }

    if (tierCheck.tiers.length > 0) {
      payload.tieredPricing = tierCheck.tiers;
    } else if (sameEditingTarget && (editingPrice.tieredPricing?.length ?? 0) > 0) {
      payload.tieredPricing = null;
    }

    setSaving(true);
    try {
      await llmGatewaySpendApi.upsertPrice(payload);
      message.success(t('llmGatewaySpend.msg.priceSaved'));
      priceForm.resetFields();
      setEditingPrice(null);
      await load();
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const saveCap = async (row: GatewayPolicyView, nextCap: Partial<GatewayPolicyCapPayload>) => {
    setSaving(true);
    try {
      await llmGatewaySpendApi.savePolicyCap(row.apiKeyId, {
        ...toPayload(row),
        ...nextCap,
      });
      message.success(t('llmGatewaySpend.msg.capSaved'));
      setEditing(null);
      await load();
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const periodLabel = (p: LlmBudgetPeriod | null | undefined): string =>
    p ? t(PERIOD_TEXT_KEYS[p]) : t('llmGatewaySpend.period.none');

  const priceColumns: ColumnsType<ModelPriceView> = [
    { title: t('llmGatewaySpend.col.provider'), dataIndex: 'provider', key: 'provider' },
    { title: t('llmGatewaySpend.col.model'), dataIndex: 'model', key: 'model' },
    {
      title: t('llmGatewaySpend.col.inputPrice'),
      dataIndex: 'inputMicroUsdPer1k',
      key: 'inputMicroUsdPer1k',
      render: (v: number) => groupDigits(v),
    },
    {
      title: t('llmGatewaySpend.col.outputPrice'),
      dataIndex: 'outputMicroUsdPer1k',
      key: 'outputMicroUsdPer1k',
      render: (v: number) => groupDigits(v),
    },
    {
      title: bi('缓存读/写单价', 'Cache Read / Write'),
      key: 'cacheRates',
      render: (_, row) => {
        if (row.cacheReadMicroUsdPer1k == null && row.cacheWriteMicroUsdPer1k == null) {
          return '—';
        }
        return (
          <Tooltip
            title={bi(
              `Prompt Cache 读：${formatMicroRate(row.cacheReadMicroUsdPer1k)} / 写：${formatMicroRate(row.cacheWriteMicroUsdPer1k)}（微美元 / 1k token；未配回落输入单价）`,
              `Prompt Cache read: ${formatMicroRate(row.cacheReadMicroUsdPer1k)} / write: ${formatMicroRate(row.cacheWriteMicroUsdPer1k)} (micro USD / 1k tokens; unset falls back to input price)`,
            )}
          >
            <Space size={4} wrap>
              <Tag
                color={row.cacheReadMicroUsdPer1k != null ? 'green' : 'default'}
                style={{ marginInlineEnd: 0 }}
              >
                {bi('读', 'R')}: {formatMicroRate(row.cacheReadMicroUsdPer1k)}
              </Tag>
              <Tag
                color={row.cacheWriteMicroUsdPer1k != null ? 'geekblue' : 'default'}
                style={{ marginInlineEnd: 0 }}
              >
                {bi('写', 'W')}: {formatMicroRate(row.cacheWriteMicroUsdPer1k)}
              </Tag>
            </Space>
          </Tooltip>
        );
      },
    },
    {
      title: bi('阶梯档位', 'Tiers'),
      key: 'tieredPricing',
      render: (_, row) => {
        const tiers = sortPriceTiers(row.tieredPricing);
        if (tiers.length === 0) return '—';
        return (
          <Tooltip
            title={
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontWeight: 500 }}>
                  {bi(
                    '长上下文阶梯定价（微美元 / 1k token）',
                    'Long-context tiers (micro USD / 1k tokens)',
                  )}
                </div>
                {tiers.map((tier) => {
                  const cacheParts: string[] = [];
                  if (tier.cacheReadMicroUsdPer1k != null) {
                    cacheParts.push(
                      bi(
                        `缓存读 ${groupDigits(tier.cacheReadMicroUsdPer1k)}`,
                        `Cache R ${groupDigits(tier.cacheReadMicroUsdPer1k)}`,
                      ),
                    );
                  }
                  if (tier.cacheWriteMicroUsdPer1k != null) {
                    cacheParts.push(
                      bi(
                        `缓存写 ${groupDigits(tier.cacheWriteMicroUsdPer1k)}`,
                        `Cache W ${groupDigits(tier.cacheWriteMicroUsdPer1k)}`,
                      ),
                    );
                  }
                  return (
                    <div key={tier.minInputTokens}>
                      {`≥ ${groupDigits(tier.minInputTokens)} tokens: `}
                      {bi(
                        `输入 ${groupDigits(tier.inputMicroUsdPer1k)} / 输出 ${groupDigits(tier.outputMicroUsdPer1k)}`,
                        `In ${groupDigits(tier.inputMicroUsdPer1k)} / Out ${groupDigits(tier.outputMicroUsdPer1k)}`,
                      )}
                      {cacheParts.length > 0 ? ` (${cacheParts.join(' / ')})` : ''}
                    </div>
                  );
                })}
              </div>
            }
          >
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {bi(
                `${tiers.length} 档`,
                `${tiers.length} ${tiers.length === 1 ? 'tier' : 'tiers'}`,
              )}
            </Tag>
          </Tooltip>
        );
      },
    },
    {
      title: t('llmGatewaySpend.col.effectiveFrom'),
      dataIndex: 'effectiveFrom',
      key: 'effectiveFrom',
      render: (v: string) => (v ? formatDateTime(v) : '—'),
    },
    {
      title: t('llmGatewaySpend.col.actions'),
      key: 'actions',
      render: (_, row) => (
        <Button
          size="small"
          icon={<EditOutlined />}
          onClick={() => startEditPrice(row)}
        >
          {bi('编辑', 'Edit')}
        </Button>
      ),
    },
  ];

  const policyColumns: ColumnsType<GatewayPolicyView> = [
    { title: t('llmGatewaySpend.col.keyName'), dataIndex: 'name', key: 'name' },
    { title: t('llmGatewaySpend.col.keyPrefix'), dataIndex: 'keyPrefix', key: 'keyPrefix' },
    {
      title: t('llmGatewaySpend.col.period'),
      dataIndex: 'spendCapPeriod',
      key: 'spendCapPeriod',
      render: (v: LlmBudgetPeriod | null | undefined) => (
        <Tag color={v ? 'blue' : 'default'}>{periodLabel(v)}</Tag>
      ),
    },
    {
      title: t('llmGatewaySpend.col.capMicroUsd'),
      dataIndex: 'spendCapMicroUsd',
      key: 'spendCapMicroUsd',
      render: (v: number | null | undefined) => (v == null ? '—' : groupDigits(v)),
    },
    {
      title: t('llmGatewaySpend.col.actions'),
      key: 'actions',
      render: (_, row) => (
        <Space>
          <Button
            size="small"
            onClick={() => {
              setEditing(row);
              setEditPeriod(row.spendCapPeriod ?? 'day');
              setEditCap(row.spendCapMicroUsd ?? null);
            }}
          >
            {t('llmGatewaySpend.action.editCap')}
          </Button>
          {row.spendCapMicroUsd != null || row.spendCapPeriod != null ? (
            <Button
              size="small"
              danger
              loading={saving}
              onClick={() =>
                void saveCap(row, { spendCapPeriod: null, spendCapMicroUsd: null })
              }
            >
              {t('llmGatewaySpend.action.clearCap')}
            </Button>
          ) : null}
        </Space>
      ),
    },
  ];

  const spendColumns: ColumnsType<SpendSummaryRow> = [
    { title: t('llmGatewaySpend.col.keyName'), dataIndex: 'name', key: 'name' },
    { title: t('llmGatewaySpend.col.keyPrefix'), dataIndex: 'keyPrefix', key: 'keyPrefix' },
    {
      title: t('llmGatewaySpend.col.period'),
      dataIndex: 'period',
      key: 'period',
      render: (v: LlmBudgetPeriod | null) => periodLabel(v),
    },
    {
      title: t('llmGatewaySpend.col.capMicroUsd'),
      dataIndex: 'capMicroUsd',
      key: 'capMicroUsd',
      render: (v: number | null) => (v == null ? '—' : groupDigits(v)),
    },
    {
      title: t('llmGatewaySpend.col.spendMicroUsd'),
      dataIndex: 'spendMicroUsd',
      key: 'spendMicroUsd',
      render: (v: number) => groupDigits(v),
    },
    {
      title: t('llmGatewaySpend.col.callCount'),
      dataIndex: 'callCount',
      key: 'callCount',
    },
  ];

  if (!admin) {
    return <Alert type="warning" showIcon title={t('llmGatewaySpend.msg.noPermission')} />;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <PageHeader
        title={t('llmGatewaySpend.title')}
        description={t('llmGatewaySpend.description')}
        extra={
          <Button
            icon={<ReloadOutlined />}
            onClick={() => void load()}
            loading={loading}
          >
            {t('llmGatewaySpend.action.refresh')}
          </Button>
        }
      />
      {error ? (
        <StateError
          error={error}
          title={t('llmGatewaySpend.msg.loadFailed')}
          onRetry={() => void load()}
        />
      ) : null}

      <Card title={t('llmGatewaySpend.pricesTitle')}>
        <Typography.Paragraph type="secondary">
          {t('llmGatewaySpend.pricesDesc')} {t('llmGatewaySpend.hint.microUsd')}
        </Typography.Paragraph>
        <Form
          form={priceForm}
          layout="vertical"
          onFinish={(v) => void savePrice(v)}
          style={{ marginBottom: 16 }}
        >
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 12,
              alignItems: 'flex-end',
            }}
          >
            <Form.Item
              name="provider"
              label={t('llmGatewaySpend.field.provider')}
              rules={[{ required: true, max: 64 }]}
              style={{ marginBottom: 12 }}
            >
              <Input style={{ width: 140 }} />
            </Form.Item>
            <Form.Item
              name="model"
              label={t('llmGatewaySpend.field.model')}
              rules={[{ required: true, max: 128 }]}
              style={{ marginBottom: 12 }}
            >
              <Input style={{ width: 180 }} />
            </Form.Item>
            <Form.Item
              name="inputMicroUsdPer1k"
              label={t('llmGatewaySpend.field.inputPrice')}
              rules={[{ required: true }]}
              style={{ marginBottom: 12 }}
            >
              <InputNumber min={0} precision={0} style={{ width: 150 }} />
            </Form.Item>
            <Form.Item
              name="outputMicroUsdPer1k"
              label={t('llmGatewaySpend.field.outputPrice')}
              rules={[{ required: true }]}
              style={{ marginBottom: 12 }}
            >
              <InputNumber min={0} precision={0} style={{ width: 150 }} />
            </Form.Item>
            <Form.Item
              name="cacheReadMicroUsdPer1k"
              label={bi('缓存读单价（选填）', 'Cache Read (optional)')}
              tooltip={bi(
                'Prompt Cache 读命中单价（微美元 / 1k token），留空时计费回落输入单价',
                'Prompt Cache read hit price (micro USD / 1k tokens); falls back to input price when empty',
              )}
              style={{ marginBottom: 12 }}
            >
              <InputNumber
                min={0}
                precision={0}
                placeholder={bi('微美元 / 1k', 'micro USD / 1k')}
                style={{ width: 150 }}
              />
            </Form.Item>
            <Form.Item
              name="cacheWriteMicroUsdPer1k"
              label={bi('缓存写单价（选填）', 'Cache Write (optional)')}
              tooltip={bi(
                'Prompt Cache 写入单价（微美元 / 1k token），留空时计费回落输入单价',
                'Prompt Cache write price (micro USD / 1k tokens); falls back to input price when empty',
              )}
              style={{ marginBottom: 12 }}
            >
              <InputNumber
                min={0}
                precision={0}
                placeholder={bi('微美元 / 1k', 'micro USD / 1k')}
                style={{ width: 150 }}
              />
            </Form.Item>
          </div>

          <Form.List name="tieredPricing">
            {(fields, { add, remove }) => (
              <div
                style={{
                  marginBottom: 12,
                  padding: '8px 12px',
                  borderRadius: token.borderRadius,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorFillAlter,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    marginBottom: fields.length > 0 ? 8 : 0,
                  }}
                >
                  <Space size={8} wrap>
                    <Typography.Text strong style={{ fontSize: 13 }}>
                      {bi('长上下文阶梯价档（选填）', 'Long-Context Pricing Tiers (optional)')}
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {bi(
                        '按总输入 token 下界匹配最高满足档位（如 128,000 / 200,000），留空不启用阶梯',
                        'Matches highest tier where total input tokens ≥ threshold (e.g. 128,000 / 200,000); leave empty for flat rate',
                      )}
                    </Typography.Text>
                  </Space>
                  <Space size={6} wrap>
                    {TIER_THRESHOLD_PRESETS.map((threshold) => (
                      <Button
                        key={threshold}
                        size="small"
                        type="dashed"
                        disabled={fields.length >= MAX_PRICING_TIERS}
                        onClick={() => add({ minInputTokens: threshold })}
                      >
                        {`+ ${threshold / 1000}K`}
                      </Button>
                    ))}
                    <Button
                      size="small"
                      icon={<PlusOutlined />}
                      disabled={fields.length >= MAX_PRICING_TIERS}
                      onClick={() => add({})}
                    >
                      {bi('添加档位', 'Add Tier')}
                    </Button>
                  </Space>
                </div>
                {fields.map((field) => (
                  <div
                    key={field.key}
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 8,
                      alignItems: 'flex-end',
                      paddingTop: 8,
                      borderTop: `1px dashed ${token.colorBorderSecondary}`,
                    }}
                  >
                    <Form.Item
                      name={[field.name, 'minInputTokens']}
                      label={bi('输入阈值 (tokens)', 'Min Input (tokens)')}
                      rules={[{ required: true }]}
                      style={{ marginBottom: 4 }}
                    >
                      <InputNumber
                        min={0}
                        precision={0}
                        placeholder="128000"
                        style={{ width: 140 }}
                      />
                    </Form.Item>
                    <Form.Item
                      name={[field.name, 'inputMicroUsdPer1k']}
                      label={bi('阶梯输入', 'Tier Input')}
                      rules={[{ required: true }]}
                      style={{ marginBottom: 4 }}
                    >
                      <InputNumber
                        min={0}
                        precision={0}
                        placeholder={bi('微美元 / 1k', 'micro USD / 1k')}
                        style={{ width: 130 }}
                      />
                    </Form.Item>
                    <Form.Item
                      name={[field.name, 'outputMicroUsdPer1k']}
                      label={bi('阶梯输出', 'Tier Output')}
                      rules={[{ required: true }]}
                      style={{ marginBottom: 4 }}
                    >
                      <InputNumber
                        min={0}
                        precision={0}
                        placeholder={bi('微美元 / 1k', 'micro USD / 1k')}
                        style={{ width: 130 }}
                      />
                    </Form.Item>
                    <Form.Item
                      name={[field.name, 'cacheReadMicroUsdPer1k']}
                      label={bi('阶梯缓存读', 'Tier Cache Read')}
                      style={{ marginBottom: 4 }}
                    >
                      <InputNumber
                        min={0}
                        precision={0}
                        placeholder={bi('选填', 'Optional')}
                        style={{ width: 120 }}
                      />
                    </Form.Item>
                    <Form.Item
                      name={[field.name, 'cacheWriteMicroUsdPer1k']}
                      label={bi('阶梯缓存写', 'Tier Cache Write')}
                      style={{ marginBottom: 4 }}
                    >
                      <InputNumber
                        min={0}
                        precision={0}
                        placeholder={bi('选填', 'Optional')}
                        style={{ width: 120 }}
                      />
                    </Form.Item>
                    <Form.Item style={{ marginBottom: 4 }}>
                      <Button
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        aria-label={bi('删除档位', 'Remove tier')}
                        onClick={() => remove(field.name)}
                      />
                    </Form.Item>
                  </div>
                ))}
              </div>
            )}
          </Form.List>

          <Space wrap align="center">
            <Button type="primary" htmlType="submit" loading={saving}>
              {t('llmGatewaySpend.action.savePrice')}
            </Button>
            {editingPrice ? (
              <>
                <Button onClick={cancelEditPrice} disabled={saving}>
                  {bi('取消编辑', 'Cancel Edit')}
                </Button>
                <Tag color="blue">
                  {bi(
                    `正在编辑：${editingPrice.provider} / ${editingPrice.model}`,
                    `Editing: ${editingPrice.provider} / ${editingPrice.model}`,
                  )}
                </Tag>
              </>
            ) : null}
          </Space>
        </Form>
        <Table<ModelPriceView>
          rowKey="id"
          loading={loading}
          dataSource={prices}
          columns={priceColumns}
          size="small"
          pagination={false}
          locale={{ emptyText: t('llmGatewaySpend.msg.noPrice') }}
        />
      </Card>

      <Card title={t('llmGatewaySpend.capsTitle')}>
        <Typography.Paragraph type="secondary">
          {t('llmGatewaySpend.capsDesc')}
        </Typography.Paragraph>
        <Table<GatewayPolicyView>
          rowKey="apiKeyId"
          loading={loading}
          dataSource={policies}
          columns={policyColumns}
          size="small"
          pagination={false}
        />
      </Card>

      <Card
        title={t('llmGatewaySpend.spendTitle')}
        extra={
          <Select<LlmBudgetPeriod | 'all'>
            style={{ width: 180 }}
            value={spendPeriod ?? 'all'}
            onChange={(v) => {
              const next = v === 'all' ? undefined : v;
              setSpendPeriod(next);
            }}
            options={[
              { value: 'all', label: t('llmGatewaySpend.period.none') },
              ...PERIODS.map((p) => ({
                value: p,
                label: t(PERIOD_TEXT_KEYS[p]),
              })),
            ]}
          />
        }
      >
        <Typography.Paragraph type="secondary">
          {t('llmGatewaySpend.spendDesc')}
        </Typography.Paragraph>
        <Table<SpendSummaryRow>
          rowKey="apiKeyId"
          loading={loading}
          dataSource={spendRows}
          columns={spendColumns}
          size="small"
          pagination={false}
        />
      </Card>

      <Modal
        open={editing != null}
        title={t('llmGatewaySpend.capsTitle')}
        okText={t('llmGatewaySpend.action.saveCap')}
        confirmLoading={saving}
        onCancel={() => setEditing(null)}
        onOk={() => {
          if (!editing) return;
          void saveCap(editing, {
            spendCapPeriod: editPeriod,
            spendCapMicroUsd: editCap,
          });
        }}
      >
        <Space orientation="vertical" style={{ width: '100%' }} size="middle">
          <div>
            <div>{t('llmGatewaySpend.field.period')}</div>
            <Select<LlmBudgetPeriod>
              style={{ width: '100%' }}
              value={editPeriod}
              onChange={setEditPeriod}
              options={PERIODS.map((p) => ({
                value: p,
                label: t(PERIOD_TEXT_KEYS[p]),
              }))}
            />
          </div>
          <div>
            <div>{t('llmGatewaySpend.field.capMicroUsd')}</div>
            <InputNumber
              style={{ width: '100%' }}
              min={0}
              precision={0}
              value={editCap}
              onChange={(v) => setEditCap(typeof v === 'number' ? v : null)}
            />
          </div>
          <Typography.Text type="secondary">
            {t('llmGatewaySpend.hint.budgetWindow')}
          </Typography.Text>
        </Space>
      </Modal>
    </div>
  );
}
