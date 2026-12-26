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
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';

import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { llmGatewaySpendApi } from '../../api/llmGatewaySpend';

export type LlmBudgetPeriod = 'day' | 'month' | 'total';

/** 模型单价视图（对应后端 `ModelPriceViewDto`）。 */
export interface ModelPriceView {
  id: string;
  provider: string;
  model: string;
  inputMicroUsdPer1k: number;
  outputMicroUsdPer1k: number;
  effectiveFrom: string;
}

/** 模型单价写载荷（对应后端 `UpsertModelPriceDto`）。 */
export interface UpsertModelPricePayload {
  provider: string;
  model: string;
  inputMicroUsdPer1k: number;
  outputMicroUsdPer1k: number;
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
  const { t } = useTranslation();
  const admin = isAdminUser(useAuthStore((s) => s.user));

  const [prices, setPrices] = useState<ModelPriceView[]>([]);
  const [policies, setPolicies] = useState<GatewayPolicyView[]>([]);
  const [spendRows, setSpendRows] = useState<SpendSummaryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [spendPeriod, setSpendPeriod] = useState<LlmBudgetPeriod | undefined>();
  const [editing, setEditing] = useState<GatewayPolicyView | null>(null);
  const [editPeriod, setEditPeriod] = useState<LlmBudgetPeriod>('day');
  const [editCap, setEditCap] = useState<number | null>(null);

  const [priceForm] = Form.useForm<UpsertModelPricePayload>();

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

  const savePrice = async (values: UpsertModelPricePayload) => {
    setSaving(true);
    try {
      await llmGatewaySpendApi.upsertPrice(values);
      message.success(t('llmGatewaySpend.msg.priceSaved'));
      priceForm.resetFields();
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
    },
    {
      title: t('llmGatewaySpend.col.outputPrice'),
      dataIndex: 'outputMicroUsdPer1k',
      key: 'outputMicroUsdPer1k',
    },
    {
      title: t('llmGatewaySpend.col.effectiveFrom'),
      dataIndex: 'effectiveFrom',
      key: 'effectiveFrom',
      render: (v: string) => (v ? formatDateTime(v) : '—'),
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
          layout="inline"
          onFinish={(v) => void savePrice(v)}
          style={{ marginBottom: 16, rowGap: 8 }}
        >
          <Form.Item
            name="provider"
            label={t('llmGatewaySpend.field.provider')}
            rules={[{ required: true, max: 64 }]}
          >
            <Input style={{ width: 140 }} />
          </Form.Item>
          <Form.Item
            name="model"
            label={t('llmGatewaySpend.field.model')}
            rules={[{ required: true, max: 128 }]}
          >
            <Input style={{ width: 180 }} />
          </Form.Item>
          <Form.Item
            name="inputMicroUsdPer1k"
            label={t('llmGatewaySpend.field.inputPrice')}
            rules={[{ required: true }]}
          >
            <InputNumber min={0} precision={0} style={{ width: 140 }} />
          </Form.Item>
          <Form.Item
            name="outputMicroUsdPer1k"
            label={t('llmGatewaySpend.field.outputPrice')}
            rules={[{ required: true }]}
          >
            <InputNumber min={0} precision={0} style={{ width: 140 }} />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" loading={saving}>
              {t('llmGatewaySpend.action.savePrice')}
            </Button>
          </Form.Item>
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
