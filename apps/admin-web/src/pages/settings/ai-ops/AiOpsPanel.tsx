import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import {
  DeleteOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { message } from '../../../utils/toast';
import { showApiError } from '../../../utils/error';
import { formatDateTime } from '../../../utils/timeFormat';
import PageSkeleton from '../../../components/PageSkeleton';
import { opsApi } from './api';
import type {
  Dashboard,
  KeyView,
  LedgerRecord,
  ProviderCard,
  ProbeResult,
  QuotaRuleView,
  SaveQuotaRulePayload,
} from './types';

const PURPOSES = ['analysis', 'agent', 'video'] as const;
const TARGET_TYPES = ['purpose', 'user', 'provider'] as const;
const PERIODS = ['day', 'month'] as const;

const PURPOSE_LABEL: Record<string, string> = {
  analysis: 'aiOps.purposes.analysis',
  agent: 'aiOps.purposes.agent',
  video: 'aiOps.purposes.video',
};

interface RuleFormState {
  purpose: (typeof PURPOSES)[number];
  targetType: (typeof TARGET_TYPES)[number];
  targetId: string;
  period: (typeof PERIODS)[number];
  tokenBudget: number;
  callBudget: number | null;
  enabled: boolean;
}

const emptyRuleForm: RuleFormState = {
  purpose: 'agent',
  targetType: 'purpose',
  targetId: '',
  period: 'day',
  tokenBudget: 1000,
  callBudget: null,
  enabled: true,
};

const FallbackPolicyPanel = lazy(() => import('./FallbackPolicyPanel'));
const KeyPoolAndBudgetsPanel = lazy(() => import('./KeyPoolAndBudgetsPanel'));
const DoctorReportCard = lazy(() => import('./DoctorReportCard'));
const CognitiveProfilesPanel = lazy(() => import('./CognitiveProfilesPanel'));
const ProviderHealthBoardPanel = lazy(() => import('./ProviderHealthBoardPanel'));

/**
 * W3-2：AI Ops 自包含面板。
 *
 * 六个 Tab：① Provider 健康看板（冷却 / Key 池 / 近窗口用量聚合 + 主动探测）；
 * ② 多 Key 池管理（指纹 / 掩码 / 冷却状态，明文不落管理面）；
 * ③ 配额规则与消耗台账（规则 CRUD + 用量余量 + 最近台账）；
 * ④ 模型回退策略与模拟（FallbackPolicyPanel）；
 * ⑤ 多 Key 池熔断与供应商预算（KeyPoolAndBudgetsPanel）；
 * ⑥ 控制面零消耗体检（DoctorReportCard）。
 *
 * 数据全部由本面板自行拉取，不依赖父级注入；路由与守卫由 lead 接线。
 */
export default function AiOpsPanel() {
  const { t, i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en');

  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [probeResults, setProbeResults] = useState<ProbeResult[] | null>(null);
  const [probing, setProbing] = useState(false);

  const [rules, setRules] = useState<QuotaRuleView[]>([]);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [ledger, setLedger] = useState<LedgerRecord[]>([]);
  const [ledgerLoading, setLedgerLoading] = useState(false);

  const [providerId, setProviderId] = useState<string>('');
  const [keys, setKeys] = useState<KeyView[]>([]);
  const [keysDraft, setKeysDraft] = useState('');
  const [keysLoading, setKeysLoading] = useState(false);
  const [keysSaving, setKeysSaving] = useState(false);

  const [ruleFormOpen, setRuleFormOpen] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleForm, setRuleForm] = useState<RuleFormState>(emptyRuleForm);
  const [ruleSaving, setRuleSaving] = useState(false);

  const providerOptions = useMemo(
    () =>
      (dashboard?.providers ?? []).map((p) => ({
        value: p.id,
        label: `${p.label || p.id} · ${p.id}`,
      })),
    [dashboard],
  );

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const view = await opsApi.dashboard(1);
      setDashboard(view);
      if (!providerId && view.providers.length > 0) {
        setProviderId(view.providers[0].id);
      }
    } catch (err) {
      setLoadError(err);
      showApiError(err);
    } finally {
      setLoading(false);
    }
  }, [providerId]);

  const loadRules = useCallback(async () => {
    setRulesLoading(true);
    try {
      setRules(await opsApi.listRules());
    } catch (err) {
      showApiError(err);
    } finally {
      setRulesLoading(false);
    }
  }, []);

  const loadLedger = useCallback(async () => {
    setLedgerLoading(true);
    try {
      setLedger(await opsApi.ledger(50, providerId || undefined));
    } catch (err) {
      showApiError(err);
    } finally {
      setLedgerLoading(false);
    }
  }, [providerId]);

  const loadKeys = useCallback(async (id: string) => {
    if (!id) {
      setKeys([]);
      return;
    }
    setKeysLoading(true);
    try {
      setKeys(await opsApi.listKeys(id));
    } catch (err) {
      showApiError(err);
    } finally {
      setKeysLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);
  useEffect(() => {
    void loadRules();
  }, [loadRules]);
  useEffect(() => {
    void loadLedger();
  }, [loadLedger]);
  useEffect(() => {
    void loadKeys(providerId);
  }, [loadKeys, providerId]);

  const onProbe = async () => {
    setProbing(true);
    try {
      const results = await opsApi.probe();
      setProbeResults(results);
      message.success(t('aiOps.probeDone'));
      await loadDashboard();
    } catch (err) {
      showApiError(err);
    } finally {
      setProbing(false);
    }
  };

  // ── 多 Key 池 ──────────────────────────────────────────────────────────

  const parseDraftKeys = (): string[] =>
    keysDraft
      .split(/[\n,，]/)
      .map((k) => k.trim())
      .filter(Boolean);

  const onSaveKeys = async () => {
    if (!providerId) return;
    setKeysSaving(true);
    try {
      const next = await opsApi.saveKeys(providerId, parseDraftKeys());
      setKeys(next);
      setKeysDraft('');
      message.success(t('aiOps.keys.saved'));
      await loadDashboard();
    } catch (err) {
      showApiError(err);
    } finally {
      setKeysSaving(false);
    }
  };

  const onRemoveKey = async (fingerprint: string) => {
    if (!providerId) return;
    try {
      await opsApi.removeKey(providerId, fingerprint);
      setKeys(await opsApi.listKeys(providerId));
      await loadDashboard();
    } catch (err) {
      showApiError(err);
    }
  };

  const onResetKeys = async (fingerprint?: string) => {
    if (!providerId) return;
    try {
      setKeys(await opsApi.resetKeys(providerId, fingerprint));
      await loadDashboard();
    } catch (err) {
      showApiError(err);
    }
  };

  // ── 配额规则 ────────────────────────────────────────────────────────────

  const openCreateRule = () => {
    setEditingRuleId(null);
    setRuleForm(emptyRuleForm);
    setRuleFormOpen(true);
  };

  const openEditRule = (rule: QuotaRuleView) => {
    setEditingRuleId(rule.id);
    setRuleForm({
      purpose: rule.purpose,
      targetType: rule.targetType,
      targetId: rule.targetId ?? '',
      period: rule.period,
      tokenBudget: Number(rule.tokenBudget),
      callBudget: rule.callBudget == null ? null : Number(rule.callBudget),
      enabled: rule.enabled,
    });
    setRuleFormOpen(true);
  };

  const onSaveRule = async () => {
    const payload: SaveQuotaRulePayload = {
      purpose: ruleForm.purpose,
      targetType: ruleForm.targetType,
      targetId: ruleForm.targetType === 'purpose' ? null : ruleForm.targetId.trim() || null,
      period: ruleForm.period,
      tokenBudget: Math.floor(ruleForm.tokenBudget),
      callBudget: ruleForm.callBudget == null ? null : Math.floor(ruleForm.callBudget),
      enabled: ruleForm.enabled,
    };
    setRuleSaving(true);
    try {
      if (editingRuleId) {
        await opsApi.updateRule(editingRuleId, payload);
      } else {
        await opsApi.createRule(payload);
      }
      setRuleFormOpen(false);
      message.success(t('aiOps.quota.ruleSaved'));
      await loadRules();
    } catch (err) {
      showApiError(err);
    } finally {
      setRuleSaving(false);
    }
  };

  const onDeleteRule = async (id: string) => {
    try {
      await opsApi.deleteRule(id);
      message.success(t('aiOps.quota.ruleDeleted'));
      await loadRules();
    } catch (err) {
      showApiError(err);
    }
  };

  // ── 渲染：健康看板 ──────────────────────────────────────────────────────

  const renderHealthTab = () => (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Button icon={<ReloadOutlined />} onClick={() => void loadDashboard()}>
          {t('aiOps.refresh')}
        </Button>
        <Button
          type="primary"
          icon={<SafetyCertificateOutlined />}
          loading={probing}
          onClick={() => void onProbe()}
        >
          {t('aiOps.probe')}
        </Button>
      </Space>

      {loadError ? (
        <Alert type="error" showIcon title={t('aiOps.loadFailed')} />
      ) : (
        <>
          <Table<ProviderCard>
            size="small"
            rowKey={(r) => r.id}
            loading={loading}
            pagination={false}
            dataSource={dashboard?.providers ?? []}
            locale={{ emptyText: t('aiOps.empty') }}
            columns={[
              {
                title: t('aiOps.health.col.provider'),
                dataIndex: 'label',
                render: (_: string, row) => (
                  <div>
                    <div>{row.label || row.id}</div>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {row.id} · {row.transport}
                    </Typography.Text>
                  </div>
                ),
              },
              {
                title: t('aiOps.health.col.health'),
                render: (_: unknown, row) =>
                  row.health ? (
                    <Tag color={row.health.inCooldown ? 'red' : 'green'}>
                      {row.health.inCooldown
                        ? t('aiOps.keys.status.cooled')
                        : t('aiOps.keys.status.healthy')}
                      {row.health.lastErrorKind ? ` · ${row.health.lastErrorKind}` : ''}
                    </Tag>
                  ) : (
                    <Typography.Text type="secondary">—</Typography.Text>
                  ),
              },
              {
                title: t('aiOps.health.col.keyPool'),
                render: (_: unknown, row) =>
                  `${row.keyPool.healthy}/${row.keyPool.total} ${t('aiOps.health.cooled')} ${row.keyPool.cooled}`,
              },
              {
                title: t('aiOps.health.col.usage'),
                render: (_: unknown, row) =>
                  row.usage ? (
                    <div style={{ fontSize: 12 }}>
                      <div>
                        {t('aiOps.health.calls')}: {row.usage.totalCalls}
                      </div>
                      <div>
                        {t('aiOps.health.successRate')}: {row.usage.succeeded}/
                        {row.usage.totalCalls}
                      </div>
                      <div>
                        {t('aiOps.health.avgTokens')}: {row.usage.avgTokens}
                      </div>
                      <div>
                        {t('aiOps.health.avgLatency')}: {row.usage.avgLatencyMs}ms
                      </div>
                    </div>
                  ) : (
                    <Typography.Text type="secondary">—</Typography.Text>
                  ),
              },
            ]}
          />

          {probeResults && (
            <div style={{ marginTop: 16 }}>
              <Typography.Title level={5}>{t('aiOps.probe.title')}</Typography.Title>
              <Table<ProbeResult>
                size="small"
                rowKey={(r) => r.providerId}
                pagination={false}
                dataSource={probeResults}
                columns={[
                  { title: t('aiOps.probe.col.provider'), dataIndex: 'providerId' },
                  {
                    title: t('aiOps.probe.col.ok'),
                    render: (_: unknown, row) => (
                      <Tag color={row.ok ? 'green' : 'red'}>{row.ok ? 'OK' : 'FAIL'}</Tag>
                    ),
                  },
                  { title: t('aiOps.probe.col.message'), dataIndex: 'message' },
                  {
                    title: t('aiOps.probe.col.latency'),
                    render: (_: unknown, row) => `${row.latencyMs}ms`,
                  },
                ]}
              />
            </div>
          )}
        </>
      )}
    </>
  );

  // ── 渲染：多 Key 池 ──────────────────────────────────────────────────────

  const renderKeysTab = () => (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        <Select
          style={{ minWidth: 220 }}
          value={providerId || undefined}
          onChange={(v: string) => setProviderId(v)}
          options={providerOptions}
          placeholder={t('aiOps.keys.selectProvider')}
        />
        <Button onClick={() => void loadKeys(providerId)}>
          {t('aiOps.refresh')}
        </Button>
      </Space>

      <Table<KeyView>
        size="small"
        rowKey={(r) => r.fingerprint}
        loading={keysLoading}
        pagination={false}
        dataSource={keys}
        locale={{ emptyText: t('aiOps.keys.empty') }}
        columns={[
          { title: t('aiOps.keys.col.fingerprint'), dataIndex: 'fingerprint' },
          {
            title: t('aiOps.keys.col.mask'),
            render: (_: unknown, row) => row.maskedPreview || '—',
          },
          {
            title: t('aiOps.keys.col.status'),
            render: (_: unknown, row) => (
              <Tag color={row.inCooldown ? 'red' : 'green'}>
                {row.inCooldown
                  ? t('aiOps.keys.status.cooled')
                  : t('aiOps.keys.status.healthy')}
              </Tag>
            ),
          },
          {
            title: t('aiOps.keys.col.calls'),
            render: (_: unknown, row) => `${row.totalCalls} / ${row.totalFailures}`,
          },
          {
            title: t('aiOps.keys.col.lastSuccess'),
            render: (_: unknown, row) =>
              row.lastSuccessAt ? formatDateTime(row.lastSuccessAt) : '—',
          },
          {
            title: t('aiOps.keys.col.actions'),
            render: (_: unknown, row) => (
              <Space size={4}>
                <Button size="small" onClick={() => void onResetKeys(row.fingerprint)}>
                  {t('aiOps.keys.reset')}
                </Button>
                <Popconfirm
                  title={t('aiOps.keys.removeConfirm')}
                  onConfirm={() => void onRemoveKey(row.fingerprint)}
                >
                  <Button size="small" danger icon={<DeleteOutlined />} />
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <div>
        <Typography.Text type="secondary">
          {t('aiOps.keys.addDraft')}
        </Typography.Text>
        <Input.TextArea
          rows={3}
          value={keysDraft}
          onChange={(e) => setKeysDraft(e.target.value)}
          placeholder={t('aiOps.keys.addDraft')}
        />
        <Space style={{ marginTop: 8 }}>
          <Button type="primary" loading={keysSaving} onClick={() => void onSaveKeys()}>
            {t('aiOps.keys.save')}
          </Button>
          <Button onClick={() => void onResetKeys()}>
            {t('aiOps.keys.resetAll')}
          </Button>
        </Space>
      </div>
    </Space>
  );

  // ── 渲染：配额规则 + 台账 ────────────────────────────────────────────────

  const renderQuotaTab = () => (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={openCreateRule}
        >
          {t('aiOps.quota.add')}
        </Button>
        <Button onClick={() => void loadRules()}>{t('aiOps.refresh')}</Button>
      </Space>

      <Table<QuotaRuleView>
        size="small"
        rowKey={(r) => r.id}
        loading={rulesLoading}
        pagination={false}
        dataSource={rules}
        locale={{ emptyText: t('aiOps.empty') }}
        columns={[
          {
            title: t('aiOps.quota.col.purpose'),
            render: (_: unknown, row) => t(PURPOSE_LABEL[row.purpose] ?? row.purpose),
          },
          {
            title: t('aiOps.quota.col.scope'),
            render: (_: unknown, row) =>
              `${t(`aiOps.quota.scope.${row.targetType}`)}${row.targetId ? ` · ${row.targetId}` : ''}`,
          },
          {
            title: t('aiOps.quota.col.period'),
            render: (_: unknown, row) => t(`aiOps.quota.period.${row.period}`),
          },
          {
            title: t('aiOps.quota.col.tokenBudget'),
            render: (_: unknown, row) =>
              `${row.usedTokens} / ${row.tokenBudget}`,
          },
          {
            title: t('aiOps.quota.col.remaining'),
            render: (_: unknown, row) =>
              row.remainingTokens == null ? '—' : String(row.remainingTokens),
          },
          {
            title: t('aiOps.quota.col.enabled'),
            render: (_: unknown, row) => <Switch checked={row.enabled} disabled />,
          },
          {
            title: t('aiOps.quota.col.actions'),
            render: (_: unknown, row) => (
              <Space size={4}>
                <Button size="small" onClick={() => openEditRule(row)}>
                  {t('aiOps.quota.edit')}
                </Button>
                <Popconfirm
                  title={t('aiOps.quota.deleteConfirm')}
                  onConfirm={() => void onDeleteRule(row.id)}
                >
                  <Button size="small" danger icon={<DeleteOutlined />} />
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <Typography.Title level={5}>{t('aiOps.ledger.title')}</Typography.Title>
      <Table<LedgerRecord>
        size="small"
        rowKey={(r) => r.id}
        loading={ledgerLoading}
        pagination={{ pageSize: 10 }}
        dataSource={ledger}
        locale={{ emptyText: t('aiOps.empty') }}
        columns={[
          {
            title: t('aiOps.ledger.col.time'),
            render: (_: unknown, row) => formatDateTime(row.createdAt),
          },
          {
            title: t('aiOps.ledger.col.purpose'),
            render: (_: unknown, row) => t(PURPOSE_LABEL[row.purpose] ?? row.purpose),
          },
          { title: t('aiOps.ledger.col.provider'), dataIndex: 'providerId' },
          { title: t('aiOps.ledger.col.model'), dataIndex: 'model' },
          {
            title: t('aiOps.ledger.col.status'),
            render: (_: unknown, row) => (
              <Tag color={row.status === 'succeeded' ? 'green' : row.status === 'failed' ? 'red' : 'orange'}>
                {t(`aiOps.ledger.status.${row.status}`)}
              </Tag>
            ),
          },
          {
            title: t('aiOps.ledger.col.tokens'),
            render: (_: unknown, row) =>
              `${row.tokensIn}+${row.tokensOut}${row.cachedTokens !== '0' ? ` (${row.cachedTokens})` : ''}`,
          },
          {
            title: t('aiOps.ledger.col.latency'),
            render: (_: unknown, row) => `${row.latencyMs}ms`,
          },
          { title: t('aiOps.ledger.col.errorKind'), dataIndex: 'errorKind' },
        ]}
      />
    </Space>
  );

  return (
    <Card size="small" style={{ marginTop: 16 }} title={t('aiOps.title')}>
      <Typography.Paragraph type="secondary">
        {t('aiOps.description')}
      </Typography.Paragraph>

      <Tabs
        defaultActiveKey="health"
        items={[
          { key: 'health', label: t('aiOps.tab.health'), children: renderHealthTab() },
          { key: 'keys', label: t('aiOps.tab.keys'), children: renderKeysTab() },
          { key: 'quota', label: t('aiOps.tab.quota'), children: renderQuotaTab() },
          {
            key: 'fallback-policy',
            label: isEn ? 'Fallback Policy & Simulator' : '模型回退策略与模拟',
            children: (
              <Suspense fallback={<PageSkeleton />}>
                <FallbackPolicyPanel />
              </Suspense>
            ),
          },
          {
            key: 'key-pool-budgets',
            label: isEn ? 'Key Pool & Budgets' : '多 Key 池熔断与预算',
            children: (
              <Suspense fallback={<PageSkeleton />}>
                <KeyPoolAndBudgetsPanel defaultProviderId={providerId || undefined} />
              </Suspense>
            ),
          },
          {
            key: 'doctor',
            label: isEn ? 'Doctor Diagnostics' : '控制面体检 (Doctor)',
            children: (
              <Suspense fallback={<PageSkeleton />}>
                <DoctorReportCard />
              </Suspense>
            ),
          },
          {
            key: 'cognitive-profiles',
            label: isEn ? 'Cognitive Role Profiles' : '认知角色模型路由',
            children: (
              <Suspense fallback={<PageSkeleton />}>
                <CognitiveProfilesPanel />
              </Suspense>
            ),
          },
          {
            key: 'provider-health-board',
            label: isEn ? 'Live Health & Quota Burn' : '实时健康与配额消耗',
            children: (
              <Suspense fallback={<PageSkeleton />}>
                <ProviderHealthBoardPanel />
              </Suspense>
            ),
          },
        ]}
      />

      <Modal
        open={ruleFormOpen}
        title={t('aiOps.quota.form.title')}
        onCancel={() => setRuleFormOpen(false)}
        onOk={() => void onSaveRule()}
        confirmLoading={ruleSaving}
        okText={t('aiOps.quota.form.ok')}
        cancelText={t('aiOps.quota.form.cancel')}
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Select
            style={{ width: '100%' }}
            value={ruleForm.purpose}
            onChange={(v: (typeof PURPOSES)[number]) =>
              setRuleForm((f) => ({ ...f, purpose: v }))
            }
            options={PURPOSES.map((p) => ({
              value: p,
              label: t(PURPOSE_LABEL[p]),
            }))}
          />
          <Select
            style={{ width: '100%' }}
            value={ruleForm.targetType}
            onChange={(v: (typeof TARGET_TYPES)[number]) =>
              setRuleForm((f) => ({ ...f, targetType: v }))
            }
            options={TARGET_TYPES.map((p) => ({
              value: p,
              label: t(`aiOps.quota.scope.${p}`),
            }))}
          />
          {ruleForm.targetType !== 'purpose' && (
            <Input
              placeholder={t('aiOps.quota.form.targetId')}
              value={ruleForm.targetId}
              onChange={(e) =>
                setRuleForm((f) => ({ ...f, targetId: e.target.value }))
              }
            />
          )}
          <Select
            style={{ width: '100%' }}
            value={ruleForm.period}
            onChange={(v: (typeof PERIODS)[number]) =>
              setRuleForm((f) => ({ ...f, period: v }))
            }
            options={PERIODS.map((p) => ({
              value: p,
              label: t(`aiOps.quota.period.${p}`),
            }))}
          />
          <InputNumber
            style={{ width: '100%' }}
            min={1}
            step={100}
            value={ruleForm.tokenBudget}
            onChange={(v) =>
              setRuleForm((f) => ({ ...f, tokenBudget: Number(v ?? 0) }))
            }
            placeholder={t('aiOps.quota.form.tokenBudget')}
          />
          <InputNumber
            style={{ width: '100%' }}
            min={1}
            step={1}
            value={ruleForm.callBudget ?? undefined}
            onChange={(v) =>
              setRuleForm((f) => ({
                ...f,
                callBudget: v == null ? null : Number(v),
              }))
            }
            placeholder={t('aiOps.quota.form.callBudgetOptional')}
          />
          <Space>
            <Typography.Text>{t('aiOps.quota.form.enabled')}</Typography.Text>
            <Switch
              checked={ruleForm.enabled}
              onChange={(v) => setRuleForm((f) => ({ ...f, enabled: v }))}
            />
          </Space>
        </Space>
      </Modal>
    </Card>
  );
}
