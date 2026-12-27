// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1175 > 900、FallbackChaosSimulatorPanel@L105 函数体 1146 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * LLM Failover Chaos Simulator & Cost-Latency Pareto Frontier Panel.
 *
 * Pairs with BE-12 (`/api/admin/llm-gateway/fallback-simulator/run` & `/pareto`, read-only):
 * 1. Chaos Simulator Tab:
 *    - Chaos Scenario Builder: multi-select disabled providers checkboxes, rate-limited
 *      models input, latency penalty slider (+ target provider scope), budget mode selector.
 *    - "Run Chaos Simulation" -> Resilience Score (0..100), workload survival table
 *      (`healthy_primary` green / `degraded_failover` amber / `outage_503` red SPOF alert),
 *      latency & cost deltas, and actionable remediation hints.
 * 2. Pareto Frontier Tab:
 *    - Fetches `GET /admin/llm-gateway/fallback-simulator/pareto` and renders a clean
 *      zero-dependency SVG scatter plot (Cost vs Latency) highlighting Pareto-optimal
 *      frontier models vs dominated models, plus interactive model inspector and table.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Descriptions,
  Empty,
  Input,
  Progress,
  Segmented,
  Select,
  Skeleton,
  Slider,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  BulbOutlined,
  CheckCircleOutlined,
  DotChartOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  FireOutlined,
  ReloadOutlined,
  SafetyOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import {
  DEFAULT_CHAOS_PROVIDERS,
  getFallbackParetoFrontier,
  runFallbackChaosSimulation,
  type ChaosBudgetMode,
  type FallbackChaosSimulatorPanelProps,
  type FallbackSimulationResponse,
  type ParetoDimensions,
  type ParetoFrontierResponse,
  type ParetoModelItem,
  type SimulatedWorkloadResult,
  type SimulatedWorkloadStatus,
} from '../../../api/complianceAndChaos';
import {
  computeParetoChartGeometry,
  formatSignedLatencyDeltaMs,
  formatSignedPct,
  formatUsdPer1M,
  parseRateLimitedModelsInput,
  resilienceScoreTone,
} from '../../../components/audit/complianceAndChaosTypes';
import StateError from '../../../components/StateError';
import { showApiError } from '../../../utils/error';
import { useRaceGuard } from '../../../utils/raceGuard';
import { formatDateTime, formatLatencyMs } from '../../../utils/timeFormat';
import '../../../components/audit/compliance-and-chaos.css';

const { Text } = Typography;

type ChaosTabKey = 'simulator' | 'pareto';

interface ProviderCheckboxOption {
  id: string;
  label: string;
  vendor: string;
}

const DEFAULT_PROVIDER_OPTIONS: readonly ProviderCheckboxOption[] =
  DEFAULT_CHAOS_PROVIDERS.map((id) => ({
    id,
    label:
      id === 'openai'
        ? 'OpenAI'
        : id === 'anthropic'
          ? 'Anthropic'
          : id === 'google'
            ? 'Google'
            : 'DeepSeek',
    vendor: id,
  }));

export function FallbackChaosSimulatorPanel({
  compact = false,
}: FallbackChaosSimulatorPanelProps = {}) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const [activeTab, setActiveTab] = useState<ChaosTabKey>('simulator');

  // ── Chaos Simulator State ────────────────────────────────────────────────
  const [disabledProviders, setDisabledProviders] = useState<string[]>(['openai']);
  const [rateLimitedInput, setRateLimitedInput] = useState('');
  const [latencyPenaltyMs, setLatencyPenaltyMs] = useState<number>(0);
  const [latencyTargetProvider, setLatencyTargetProvider] = useState<string>('all');
  const [budgetMode, setBudgetMode] = useState<ChaosBudgetMode>('balanced');

  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<unknown>(null);
  const [simResult, setSimResult] = useState<FallbackSimulationResponse | null>(null);

  const simGuard = useRaceGuard();
  const simAbortRef = useRef<AbortController | null>(null);

  // ── Pareto Frontier State ────────────────────────────────────────────────
  const [paretoDimensions, setParetoDimensions] = useState<ParetoDimensions>('3d');
  const [paretoVendorFilter, setParetoVendorFilter] = useState<string>('all');
  const [paretoReasoningOnly, setParetoReasoningOnly] = useState(false);
  const [paretoLoading, setParetoLoading] = useState(false);
  const [paretoError, setParetoError] = useState<unknown>(null);
  const [paretoData, setParetoData] = useState<ParetoFrontierResponse | null>(null);
  const [selectedParetoId, setSelectedParetoId] = useState<string | null>(null);

  const paretoGuard = useRaceGuard();
  const paretoAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      simAbortRef.current?.abort();
      paretoAbortRef.current?.abort();
    };
  }, []);

  const providerOptions = useMemo<ProviderCheckboxOption[]>(() => {
    const map = new Map<string, ProviderCheckboxOption>();
    for (const def of DEFAULT_PROVIDER_OPTIONS) {
      map.set(def.id, def);
    }
    if (simResult?.providers) {
      for (const p of simResult.providers) {
        map.set(p.id, { id: p.id, label: p.label || p.id, vendor: p.vendor });
      }
    }
    if (paretoData?.availableProviders) {
      for (const p of paretoData.availableProviders) {
        if (!map.has(p.id)) {
          map.set(p.id, { id: p.id, label: p.label || p.id, vendor: p.vendor });
        }
      }
    }
    return Array.from(map.values());
  }, [paretoData?.availableProviders, simResult?.providers]);

  const parsedRateLimitedModels = useMemo(
    () => parseRateLimitedModelsInput(rateLimitedInput),
    [rateLimitedInput],
  );

  const toggleDisabledProvider = useCallback((providerId: string, checked: boolean) => {
    setDisabledProviders((prev) => {
      if (checked) {
        return prev.includes(providerId) ? prev : [...prev, providerId];
      }
      return prev.filter((id) => id !== providerId);
    });
  }, []);

  const handleRunSimulation = useCallback(async () => {
    simAbortRef.current?.abort();
    const controller = new AbortController();
    simAbortRef.current = controller;
    const seq = simGuard.next();
    setSimLoading(true);
    setSimError(null);

    const latencyPenaltyByProviderMs: Record<string, number> = {};
    if (latencyPenaltyMs > 0) {
      if (latencyTargetProvider === 'all') {
        const targets = providerOptions
          .map((p) => p.id)
          .filter((id) => !disabledProviders.includes(id));
        const fallbackTargets = targets.length > 0 ? targets : providerOptions.map((p) => p.id);
        for (const id of fallbackTargets) {
          latencyPenaltyByProviderMs[id] = latencyPenaltyMs;
        }
      } else {
        latencyPenaltyByProviderMs[latencyTargetProvider] = latencyPenaltyMs;
      }
    }

    try {
      const res = await runFallbackChaosSimulation(
        {
          disabledProviders,
          rateLimitedModels: parsedRateLimitedModels,
          latencyPenaltyByProviderMs,
          budgetMode,
          includeLiveWorkloads: true,
        },
        controller.signal,
      );
      if (!simGuard.isLatest(seq)) return;
      setSimResult(res);
    } catch (err: unknown) {
      if (isCancel(err) || !simGuard.isLatest(seq)) return;
      setSimError(err);
      showApiError(
        err,
        bi('运行故障转移混沌模拟失败', 'Failed to run failover chaos simulation'),
      );
    } finally {
      if (simGuard.isLatest(seq)) {
        setSimLoading(false);
      }
    }
  }, [
    bi,
    budgetMode,
    disabledProviders,
    latencyPenaltyMs,
    latencyTargetProvider,
    parsedRateLimitedModels,
    providerOptions,
    simGuard,
  ]);

  const loadPareto = useCallback(
    async (opts?: {
      dimensions?: ParetoDimensions;
      vendor?: string;
      reasoningOnly?: boolean;
    }) => {
      paretoAbortRef.current?.abort();
      const controller = new AbortController();
      paretoAbortRef.current = controller;
      const seq = paretoGuard.next();
      setParetoLoading(true);
      setParetoError(null);

      const dims = opts?.dimensions ?? paretoDimensions;
      const vendor = opts?.vendor ?? paretoVendorFilter;
      const reasoningOnly = opts?.reasoningOnly ?? paretoReasoningOnly;

      try {
        const res = await getFallbackParetoFrontier(
          {
            dimensions: dims,
            includeBundled: true,
            vendor: vendor === 'all' ? undefined : vendor,
            reasoningOnly,
          },
          controller.signal,
        );
        if (!paretoGuard.isLatest(seq)) return;
        setParetoData(res);
        setSelectedParetoId((prev) => {
          if (prev && res.items.some((item) => item.id === prev)) return prev;
          const firstOptimal = res.items.find((item) => item.paretoOptimal);
          return firstOptimal?.id ?? res.items[0]?.id ?? null;
        });
      } catch (err: unknown) {
        if (isCancel(err) || !paretoGuard.isLatest(seq)) return;
        setParetoError(err);
        showApiError(
          err,
          bi('加载成本-延迟帕累托前沿失败', 'Failed to load Cost vs Latency Pareto frontier'),
        );
      } finally {
        if (paretoGuard.isLatest(seq)) {
          setParetoLoading(false);
        }
      }
    },
    [bi, paretoDimensions, paretoGuard, paretoReasoningOnly, paretoVendorFilter],
  );

  useEffect(() => {
    if (activeTab === 'pareto' && !paretoData && !paretoLoading && !paretoError) {
      void loadPareto();
    }
  }, [activeTab, loadPareto, paretoData, paretoError, paretoLoading]);

  const renderWorkloadStatusTag = useCallback(
    (status: SimulatedWorkloadStatus, isSpof: boolean) => {
      if (status === 'healthy_primary') {
        return (
          <Tag color="success" icon={<CheckCircleOutlined />}>
            {bi('主路健康', 'Healthy Primary')}
          </Tag>
        );
      }
      if (status === 'degraded_failover') {
        return (
          <Tag color="warning" icon={<WarningOutlined />}>
            {bi('降级容灾', 'Degraded Failover')}
          </Tag>
        );
      }
      return (
        <Space size={4} wrap>
          <Tag color="error" icon={<FireOutlined />}>
            {bi('503 中断', 'Outage 503')}
          </Tag>
          {isSpof ? (
            <Tag color="error" icon={<ExclamationCircleOutlined />}>
              SPOF
            </Tag>
          ) : null}
        </Space>
      );
    },
    [bi],
  );

  const workloadColumns = useMemo<TableProps<SimulatedWorkloadResult>['columns']>(
    () => [
      {
        title: bi('工作负载 / 别名', 'Workload / Alias'),
        dataIndex: 'name',
        key: 'name',
        render: (_val, row) => (
          <Space orientation="vertical" size={2}>
            <Space size={6} wrap>
              <Text strong className="acf-cc-mono">
                {row.name}
              </Text>
              <Tag>{row.kind}</Tag>
              {row.critical ? (
                <Tag color="volcano">{bi('核心', 'Critical')}</Tag>
              ) : null}
            </Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi('策略', 'Strategy')}: {row.strategy} · {bi('权重', 'Weight')}:{' '}
              <span className="acf-cc-mono">{row.trafficWeight}</span>
            </Text>
          </Space>
        ),
      },
      {
        title: bi('存活状态', 'Survival Status'),
        dataIndex: 'status',
        key: 'status',
        render: (status: SimulatedWorkloadStatus, row) => (
          <div data-testid={`chaos-workload-status-${row.id}`}>
            {renderWorkloadStatusTag(status, row.isSpof)}
          </div>
        ),
      },
      {
        title: bi('主路由模型', 'Primary Target'),
        key: 'primaryTarget',
        render: (_val, row) =>
          row.primaryTarget ? (
            <Space orientation="vertical" size={0}>
              <Text className="acf-cc-mono">{row.primaryTarget.model}</Text>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {row.primaryTarget.providerId} ({row.primaryTarget.vendor})
              </Text>
            </Space>
          ) : (
            <Text type="secondary">—</Text>
          ),
      },
      {
        title: bi('生效容灾模型', 'Resolved Target'),
        key: 'selectedTarget',
        render: (_val, row) =>
          row.selectedTarget ? (
            <Space orientation="vertical" size={0}>
              <Text className="acf-cc-mono">{row.selectedTarget.model}</Text>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {row.selectedTarget.providerId} ·{' '}
                {formatLatencyMs(row.selectedTarget.effectiveLatencyMs)}
              </Text>
            </Space>
          ) : (
            <Text type="danger">{bi('无可用备用链路 (503)', 'No healthy fallback (503)')}</Text>
          ),
      },
      {
        title: bi('延迟变化', 'Latency Delta'),
        dataIndex: 'latencyDeltaMs',
        key: 'latencyDeltaMs',
        align: 'right',
        render: (delta: number, row) => (
          <Text
            className="acf-cc-mono"
            type={
              row.status === 'outage_503'
                ? 'danger'
                : delta > 300
                  ? 'warning'
                  : delta < 0
                    ? 'success'
                    : undefined
            }
          >
            {row.status === 'outage_503' ? '—' : formatSignedLatencyDeltaMs(delta)}
          </Text>
        ),
      },
      {
        title: bi('成本变化', 'Cost Delta'),
        dataIndex: 'costDeltaPct',
        key: 'costDeltaPct',
        align: 'right',
        render: (pct: number, row) => (
          <Text
            className="acf-cc-mono"
            type={
              row.status === 'outage_503'
                ? 'danger'
                : pct > 25
                  ? 'warning'
                  : pct < 0
                    ? 'success'
                    : undefined
            }
          >
            {row.status === 'outage_503' ? '—' : formatSignedPct(pct)}
          </Text>
        ),
      },
    ],
    [bi, renderWorkloadStatusTag],
  );

  const paretoGeometry = useMemo(
    () => computeParetoChartGeometry(paretoData?.items ?? [], paretoDimensions),
    [paretoData?.items, paretoDimensions],
  );

  const selectedParetoItem = useMemo<ParetoModelItem | null>(() => {
    if (!paretoData?.items?.length) return null;
    if (selectedParetoId) {
      const found = paretoData.items.find((item) => item.id === selectedParetoId);
      if (found) return found;
    }
    return paretoData.items[0] ?? null;
  }, [paretoData?.items, selectedParetoId]);

  const paretoVendors = useMemo<string[]>(() => {
    const set = new Set<string>();
    for (const item of paretoData?.items ?? []) {
      if (item.vendor) set.add(item.vendor);
    }
    for (const p of paretoData?.availableProviders ?? []) {
      if (p.vendor) set.add(p.vendor);
    }
    return Array.from(set).sort();
  }, [paretoData?.availableProviders, paretoData?.items]);

  const paretoColumns = useMemo<TableProps<ParetoModelItem>['columns']>(
    () => [
      {
        title: bi('模型', 'Model'),
        dataIndex: 'model',
        key: 'model',
        render: (_v, row) => (
          <Space size={6} wrap>
            <Text strong className="acf-cc-mono">
              {row.model}
            </Text>
            <Tag>{row.vendor}</Tag>
            {row.source === 'configured' ? (
              <Tag color="blue">{bi('已配置', 'Configured')}</Tag>
            ) : null}
          </Space>
        ),
      },
      {
        title: bi('前沿状态', 'Frontier Status'),
        dataIndex: 'paretoOptimal',
        key: 'paretoOptimal',
        render: (optimal: boolean) =>
          optimal ? (
            <Tag color="success">{bi('帕累托最优', 'Pareto Optimal')}</Tag>
          ) : (
            <Tag>{bi('被支配', 'Dominated')}</Tag>
          ),
      },
      {
        title: bi('综合单价 ($/1M)', 'Blended Cost ($/1M)'),
        dataIndex: 'estimatedCostPer1M',
        key: 'estimatedCostPer1M',
        align: 'right',
        sorter: (a, b) => a.estimatedCostPer1M - b.estimatedCostPer1M,
        render: (cost: number) => <span className="acf-cc-mono">{formatUsdPer1M(cost)}</span>,
      },
      {
        title: bi('预估延迟', 'Est. Latency'),
        dataIndex: 'estimatedLatencyMs',
        key: 'estimatedLatencyMs',
        align: 'right',
        sorter: (a, b) => a.estimatedLatencyMs - b.estimatedLatencyMs,
        render: (ms: number) => <span className="acf-cc-mono">{formatLatencyMs(ms)}</span>,
      },
      {
        title: bi('能力分', 'Capability'),
        dataIndex: 'capabilityTierScore',
        key: 'capabilityTierScore',
        align: 'right',
        sorter: (a, b) => a.capabilityTierScore - b.capabilityTierScore,
        render: (score: number) => <span className="acf-cc-mono">{score}</span>,
      },
    ],
    [bi],
  );

  const scoreTone = simResult ? resilienceScoreTone(simResult.resilienceScore) : 'good';

  return (
    <div
      className={`acf-cc-section${compact ? ' acf-cc-section--compact' : ''}`}
      data-testid="fallback-chaos-simulator-panel"
    >
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as ChaosTabKey)}
        items={[
          {
            key: 'simulator',
            label: (
              <Space size={6}>
                <ExperimentOutlined aria-hidden="true" />
                <span>{bi('容灾混沌演练', 'Failover Chaos Simulator')}</span>
              </Space>
            ),
            children: (
              <div className="acf-cc-section" data-testid="chaos-simulator-tab">
                <div className="acf-chaos-card">
                  <Space
                    style={{ width: '100%', justifyContent: 'space-between' }}
                    wrap
                  >
                    <Space size="small">
                      <ThunderboltOutlined aria-hidden="true" />
                      <Text strong>
                        {bi('混沌故障注入场景构建器', 'Chaos Scenario Builder')}
                      </Text>
                      <Tag color="blue" icon={<SafetyOutlined />}>
                        {bi('只读模拟 · 不影响线上', 'Read-Only Dry Simulation')}
                      </Tag>
                    </Space>
                    <Space size="small" wrap>
                      <Button
                        size="small"
                        onClick={() => {
                          setDisabledProviders(['openai']);
                          setRateLimitedInput('');
                          setLatencyPenaltyMs(0);
                        }}
                      >
                        {bi('预设：OpenAI 中断', 'Preset: OpenAI Outage')}
                      </Button>
                      <Button
                        size="small"
                        onClick={() => {
                          setDisabledProviders(['openai', 'anthropic']);
                          setLatencyPenaltyMs(800);
                        }}
                      >
                        {bi('预设：双厂商中断 + 抖动', 'Preset: Dual Outage + Jitter')}
                      </Button>
                      <Button
                        size="small"
                        onClick={() => {
                          setDisabledProviders([]);
                          setRateLimitedInput('');
                          setLatencyPenaltyMs(0);
                          setBudgetMode('balanced');
                        }}
                      >
                        {bi('重置基线', 'Reset Baseline')}
                      </Button>
                    </Space>
                  </Space>

                  <div className="acf-chaos-builder-grid">
                    <div className="acf-cc-field-group">
                      <span className="acf-cc-field-label">
                        {bi('模拟中断的模型厂商（多选）', 'Simulated Disabled Providers')}
                      </span>
                      <div
                        className="acf-chaos-provider-grid"
                        data-testid="chaos-disabled-providers-group"
                      >
                        {providerOptions.map((opt) => {
                          const checked = disabledProviders.includes(opt.id);
                          return (
                            <label
                              key={opt.id}
                              className={`acf-chaos-provider-pill${checked ? ' acf-chaos-provider-pill--disabled' : ''}`}
                            >
                              <Checkbox
                                checked={checked}
                                data-testid={`chaos-provider-checkbox-${opt.id}`}
                                onChange={(e) =>
                                  toggleDisabledProvider(opt.id, e.target.checked)
                                }
                              >
                                <span className="acf-cc-mono">{opt.label}</span>
                              </Checkbox>
                            </label>
                          );
                        })}
                      </div>

                      <div className="acf-cc-field-group" style={{ marginTop: 8 }}>
                        <span className="acf-cc-field-label">
                          {bi(
                            '模拟限流模型 (429，逗号分隔，支持通配符如 gpt-4o*)',
                            'Rate-Limited Models (429, comma-separated, supports globs like gpt-4o*)',
                          )}
                        </span>
                        <Input
                          value={rateLimitedInput}
                          data-testid="chaos-rate-limited-input"
                          onChange={(e) => setRateLimitedInput(e.target.value)}
                          placeholder="gpt-4o*, claude-3-5-sonnet"
                          allowClear
                        />
                        {parsedRateLimitedModels.length > 0 ? (
                          <Space size={4} wrap style={{ marginTop: 4 }}>
                            {parsedRateLimitedModels.map((model) => (
                              <Tag key={model} color="orange">
                                429: {model}
                              </Tag>
                            ))}
                          </Space>
                        ) : null}
                      </div>
                    </div>

                    <div className="acf-cc-field-group">
                      <Space
                        style={{ width: '100%', justifyContent: 'space-between' }}
                        align="center"
                      >
                        <span className="acf-cc-field-label">
                          {bi('注入延迟惩罚', 'Latency Penalty')}
                        </span>
                        <Text strong className="acf-cc-mono" data-testid="chaos-latency-value">
                          +{latencyPenaltyMs}ms
                        </Text>
                      </Space>
                      <Slider
                        min={0}
                        max={5000}
                        step={100}
                        value={latencyPenaltyMs}
                        onChange={setLatencyPenaltyMs}
                        tooltip={{ formatter: (v) => `+${v ?? 0}ms` }}
                      />

                      <Space wrap size="middle" style={{ marginTop: 4 }}>
                        <div className="acf-cc-field-group" style={{ minWidth: 180 }}>
                          <span className="acf-cc-field-label">
                            {bi('延迟注入目标', 'Latency Target')}
                          </span>
                          <Select
                            size="small"
                            value={latencyTargetProvider}
                            onChange={setLatencyTargetProvider}
                            options={[
                              {
                                value: 'all',
                                label: bi('全部存活厂商', 'All Active Providers'),
                              },
                              ...providerOptions.map((opt) => ({
                                value: opt.id,
                                label: opt.label,
                              })),
                            ]}
                          />
                        </div>

                        <div className="acf-cc-field-group" style={{ minWidth: 180 }}>
                          <span className="acf-cc-field-label">
                            {bi('预算容灾偏好', 'Budget Mode')}
                          </span>
                          <Select
                            size="small"
                            value={budgetMode}
                            onChange={(v) => setBudgetMode(v as ChaosBudgetMode)}
                            options={[
                              { value: 'balanced', label: bi('均衡 (Balanced)', 'Balanced') },
                              { value: 'cost_saver', label: bi('省成本 (Cost Saver)', 'Cost Saver') },
                              { value: 'performance', label: bi('低延迟 (Performance)', 'Performance') },
                              { value: 'resilience_first', label: bi('韧性优先 (Resilience)', 'Resilience First') },
                            ]}
                          />
                        </div>
                      </Space>
                    </div>
                  </div>

                  <div>
                    <Button
                      type="primary"
                      icon={<ExperimentOutlined />}
                      loading={simLoading}
                      data-testid="chaos-run-simulation-btn"
                      onClick={() => void handleRunSimulation()}
                    >
                      {bi('运行混沌故障演练', 'Run Chaos Simulation')}
                    </Button>
                  </div>
                </div>

                {simError ? (
                  <StateError
                    error={simError}
                    title={bi('混沌模拟请求失败', 'Chaos simulation failed')}
                    onRetry={() => void handleRunSimulation()}
                  />
                ) : null}

                {simLoading && !simResult ? <Skeleton active paragraph={{ rows: 5 }} /> : null}

                {simResult ? (
                  <Space
                    orientation="vertical"
                    size="middle"
                    style={{ width: '100%' }}
                    data-testid="chaos-simulation-results"
                  >
                    {simResult.outageCount > 0 ? (
                      <Alert
                        type="error"
                        showIcon
                        icon={<FireOutlined />}
                        data-testid="chaos-spof-alert"
                        title={bi(
                          `检测到 ${simResult.outageCount} 个工作负载出现 503 中断（含 ${simResult.spofCount} 个单点故障 SPOF）`,
                          `Detected ${simResult.outageCount} workload(s) hitting 503 outage (${simResult.spofCount} SPOF risk)`,
                        )}
                        description={bi(
                          '请参考下方加固建议，为高危工作负载补充跨厂商备用链路，消除单点故障。',
                          'Review the remediation hints below and add cross-vendor fallback hops to eliminate single points of failure.',
                        )}
                      />
                    ) : null}

                    <div className="acf-chaos-score-layout">
                      <div
                        className={`acf-chaos-score-box acf-chaos-score-box--${scoreTone}`}
                        data-testid="chaos-resilience-score-box"
                      >
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {bi('网关容灾韧性评分', 'Resilience Score')}
                        </Text>
                        <span
                          className="acf-chaos-score-value"
                          data-testid="chaos-resilience-score"
                        >
                          {simResult.resilienceScore}
                        </span>
                        <Progress
                          percent={Math.max(0, Math.min(100, simResult.resilienceScore))}
                          showInfo={false}
                          size="small"
                          strokeColor={
                            scoreTone === 'good'
                              ? 'var(--acf-color-success)'
                              : scoreTone === 'warn'
                                ? 'var(--acf-color-warning)'
                                : 'var(--acf-color-danger)'
                          }
                          style={{ width: '100%' }}
                        />
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {bi('存活率', 'Survival')}:{' '}
                          <span className="acf-cc-mono">{simResult.survivingPct.toFixed(0)}%</span>{' '}
                          ({simResult.survivingCount}/{simResult.totalWorkloads})
                        </Text>
                      </div>

                      <div className="acf-chaos-kpi-grid">
                        <div className="acf-chaos-kpi-tile">
                          <span className="acf-chaos-kpi-label">
                            {bi('主路健康', 'Healthy Primary')}
                          </span>
                          <span className="acf-chaos-kpi-number acf-chaos-kpi-number--success">
                            {simResult.healthyPrimaryCount}
                          </span>
                        </div>
                        <div className="acf-chaos-kpi-tile">
                          <span className="acf-chaos-kpi-label">
                            {bi('降级容灾', 'Degraded Failover')}
                          </span>
                          <span className="acf-chaos-kpi-number acf-chaos-kpi-number--warning">
                            {simResult.degradedFailoverCount}
                          </span>
                        </div>
                        <div className="acf-chaos-kpi-tile">
                          <span className="acf-chaos-kpi-label">
                            {bi('503 中断 / SPOF', 'Outage 503 / SPOF')}
                          </span>
                          <span className="acf-chaos-kpi-number acf-chaos-kpi-number--danger">
                            {simResult.outageCount} / {simResult.spofCount}
                          </span>
                        </div>
                        <div className="acf-chaos-kpi-tile">
                          <span className="acf-chaos-kpi-label">
                            {bi('综合延迟变化', 'Projected Latency Delta')}
                          </span>
                          <span className="acf-chaos-kpi-number">
                            {formatSignedLatencyDeltaMs(simResult.projectedLatencyDeltaMs)}
                          </span>
                        </div>
                        <div className="acf-chaos-kpi-tile">
                          <span className="acf-chaos-kpi-label">
                            {bi('综合成本变化', 'Projected Cost Delta')}
                          </span>
                          <span className="acf-chaos-kpi-number">
                            {formatSignedPct(simResult.projectedCostDeltaPct)}
                          </span>
                        </div>
                        <div className="acf-chaos-kpi-tile">
                          <span className="acf-chaos-kpi-label">
                            {bi('配置来源 · 演练时间', 'Source & Timestamp')}
                          </span>
                          <Text className="acf-cc-mono" style={{ fontSize: 12 }}>
                            {simResult.configSource}
                          </Text>
                          <Text type="secondary" style={{ fontSize: 11 }}>
                            {formatDateTime(simResult.simulatedAt)}
                          </Text>
                        </div>
                      </div>
                    </div>

                    <Table<SimulatedWorkloadResult>
                      rowKey="id"
                      size="small"
                      pagination={false}
                      columns={workloadColumns}
                      dataSource={simResult.workloads}
                      data-testid="chaos-workload-table"
                      scroll={{ x: 760 }}
                    />

                    {simResult.remediationHints.length > 0 ? (
                      <div className="acf-chaos-card" data-testid="chaos-remediation-hints">
                        <Space size="small">
                          <BulbOutlined aria-hidden="true" />
                          <Text strong>
                            {bi('容灾加固建议', 'Remediation Hints')}
                          </Text>
                        </Space>
                        <ul className="acf-chaos-hint-list">
                          {simResult.remediationHints.map((hint, idx) => (
                            <li key={`${idx}-${hint.slice(0, 24)}`} className="acf-chaos-hint-item">
                              <WarningOutlined className="acf-chaos-hint-icon" aria-hidden="true" />
                              <span>{hint}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </Space>
                ) : !simLoading ? (
                  <Alert
                    type="info"
                    showIcon
                    title={bi('选择故障注入条件并启动演练', 'Select chaos fault conditions and run a simulation')}
                    description={bi(
                      '支持模拟厂商整体宕机、特定模型 429 限流以及跨厂商网络延迟劣化，提前识别 503 单点风险。',
                      'Simulate provider outages, HTTP 429 model rate limits, and network latency spikes to uncover 503 single points of failure before incidents happen.',
                    )}
                  />
                ) : null}
              </div>
            ),
          },
          {
            key: 'pareto',
            label: (
              <Space size={6}>
                <DotChartOutlined aria-hidden="true" />
                <span>{bi('成本-延迟帕累托前沿', 'Pareto Frontier')}</span>
              </Space>
            ),
            children: (
              <div className="acf-cc-section" data-testid="chaos-pareto-tab">
                <div className="acf-cc-toolbar">
                  <Space wrap size="middle">
                    <div className="acf-cc-field-group">
                      <span className="acf-cc-field-label">
                        {bi('优化维度', 'Frontier Dimensions')}
                      </span>
                      <Segmented
                        value={paretoDimensions}
                        data-testid="pareto-dimensions-segmented"
                        onChange={(v) => {
                          const next = v as ParetoDimensions;
                          setParetoDimensions(next);
                          void loadPareto({ dimensions: next });
                        }}
                        options={[
                          { label: bi('2D（成本 × 延迟）', '2D (Cost x Latency)'), value: '2d' },
                          { label: bi('3D（+ 能力分）', '3D (+ Capability)'), value: '3d' },
                        ]}
                      />
                    </div>

                    <div className="acf-cc-field-group" style={{ minWidth: 160 }}>
                      <span className="acf-cc-field-label">
                        {bi('厂商筛选', 'Vendor Filter')}
                      </span>
                      <Select
                        size="small"
                        value={paretoVendorFilter}
                        onChange={(v) => {
                          setParetoVendorFilter(v);
                          void loadPareto({ vendor: v });
                        }}
                        options={[
                          { value: 'all', label: bi('全部厂商', 'All Vendors') },
                          ...paretoVendors.map((v) => ({ value: v, label: v })),
                        ]}
                      />
                    </div>

                    <div className="acf-cc-field-group">
                      <span className="acf-cc-field-label">
                        {bi('仅看推理模型', 'Reasoning Only')}
                      </span>
                      <Switch
                        checked={paretoReasoningOnly}
                        onChange={(checked) => {
                          setParetoReasoningOnly(checked);
                          void loadPareto({ reasoningOnly: checked });
                        }}
                      />
                    </div>
                  </Space>

                  <Button
                    icon={<ReloadOutlined />}
                    loading={paretoLoading}
                    data-testid="pareto-refresh-btn"
                    onClick={() => void loadPareto()}
                  >
                    {bi('刷新前沿', 'Refresh Frontier')}
                  </Button>
                </div>

                {paretoError ? (
                  <StateError
                    error={paretoError}
                    title={bi('加载帕累托前沿失败', 'Failed to load Pareto frontier')}
                    onRetry={() => void loadPareto()}
                  />
                ) : null}

                {paretoLoading && !paretoData ? (
                  <Skeleton active paragraph={{ rows: 6 }} />
                ) : paretoData && paretoData.items.length > 0 ? (
                  <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                    <div className="acf-pareto-layout">
                      <div className="acf-pareto-chart-wrap">
                        <svg
                          className="acf-pareto-svg"
                          viewBox={`0 0 ${paretoGeometry.width} ${paretoGeometry.height}`}
                          role="img"
                          aria-label={bi(
                            '模型成本与延迟帕累托前沿散点图',
                            'Cost vs Latency Pareto frontier scatter plot',
                          )}
                          data-testid="pareto-scatter-svg"
                        >
                          <title>
                            {bi(
                              '成本 vs 延迟帕累托前沿散点图',
                              'Cost vs Latency Pareto Frontier Scatter Plot',
                            )}
                          </title>
                          <desc>
                            {bi(
                              `共 ${paretoData.totalCount} 个模型，其中 ${paretoData.optimalCount} 个位于帕累托最优前沿。`,
                              `${paretoData.totalCount} models plotted with ${paretoData.optimalCount} Pareto-optimal frontier models highlighted.`,
                            )}
                          </desc>

                          {/* Gridlines & Y-axis ticks (Latency ms) */}
                          {paretoGeometry.yTicks.map((tick) => (
                            <g key={`y-${tick.value}`}>
                              <line
                                className="acf-pareto-grid-line"
                                x1={paretoGeometry.padLeft}
                                y1={tick.y}
                                x2={paretoGeometry.width - paretoGeometry.padRight}
                                y2={tick.y}
                              />
                              <text
                                className="acf-pareto-axis-label"
                                x={paretoGeometry.padLeft - 8}
                                y={tick.y + 4}
                                textAnchor="end"
                              >
                                {Math.round(tick.value)}ms
                              </text>
                            </g>
                          ))}

                          {/* Gridlines & X-axis ticks (Cost USD/1M) */}
                          {paretoGeometry.xTicks.map((tick) => (
                            <g key={`x-${tick.value}`}>
                              <line
                                className="acf-pareto-grid-line"
                                x1={tick.x}
                                y1={paretoGeometry.padTop}
                                x2={tick.x}
                                y2={paretoGeometry.height - paretoGeometry.padBottom}
                              />
                              <text
                                className="acf-pareto-axis-label"
                                x={tick.x}
                                y={paretoGeometry.height - paretoGeometry.padBottom + 16}
                                textAnchor="middle"
                              >
                                {formatUsdPer1M(tick.value)}
                              </text>
                            </g>
                          ))}

                          {/* Axes */}
                          <line
                            className="acf-pareto-axis-line"
                            x1={paretoGeometry.padLeft}
                            y1={paretoGeometry.padTop}
                            x2={paretoGeometry.padLeft}
                            y2={paretoGeometry.height - paretoGeometry.padBottom}
                          />
                          <line
                            className="acf-pareto-axis-line"
                            x1={paretoGeometry.padLeft}
                            y1={paretoGeometry.height - paretoGeometry.padBottom}
                            x2={paretoGeometry.width - paretoGeometry.padRight}
                            y2={paretoGeometry.height - paretoGeometry.padBottom}
                          />

                          {/* Axis Titles */}
                          <text
                            className="acf-pareto-axis-title"
                            x={(paretoGeometry.padLeft + paretoGeometry.width - paretoGeometry.padRight) / 2}
                            y={paretoGeometry.height - 6}
                            textAnchor="middle"
                          >
                            {bi('综合单价 ($ / 1M Tokens，越低越优)', 'Blended Cost ($ / 1M Tokens, lower is better)')}
                          </text>
                          <text
                            className="acf-pareto-axis-title"
                            x={14}
                            y={(paretoGeometry.padTop + paretoGeometry.height - paretoGeometry.padBottom) / 2}
                            textAnchor="middle"
                            transform={`rotate(-90 14 ${(paretoGeometry.padTop + paretoGeometry.height - paretoGeometry.padBottom) / 2})`}
                          >
                            {bi('延迟 (ms)', 'Latency (ms)')}
                          </text>

                          {/* Pareto Optimal Frontier Polyline */}
                          {paretoGeometry.frontierPolyline ? (
                            <polyline
                              className="acf-pareto-frontier-line"
                              points={paretoGeometry.frontierPolyline}
                              data-testid="pareto-frontier-polyline"
                            />
                          ) : null}

                          {/* Model Scatter Points */}
                          {paretoGeometry.points.map(({ item, cx, cy, radius }) => {
                            const selected = selectedParetoItem?.id === item.id;
                            return (
                              <g key={item.id}>
                                <circle
                                  cx={cx}
                                  cy={cy}
                                  r={selected ? radius + 2 : radius}
                                  role="button"
                                  tabIndex={0}
                                  aria-label={`${item.model} (${item.paretoOptimal ? 'Pareto optimal' : 'Dominated'}): ${formatUsdPer1M(item.estimatedCostPer1M)}, ${formatLatencyMs(item.estimatedLatencyMs)}`}
                                  data-testid={
                                    item.paretoOptimal
                                      ? `pareto-point-optimal-${item.id}`
                                      : `pareto-point-dominated-${item.id}`
                                  }
                                  className={`acf-pareto-dot ${item.paretoOptimal ? 'acf-pareto-dot--optimal' : 'acf-pareto-dot--dominated'}${selected ? ' acf-pareto-dot--selected' : ''}`}
                                  onClick={() => setSelectedParetoId(item.id)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      setSelectedParetoId(item.id);
                                    }
                                  }}
                                />
                                {item.paretoOptimal || selected ? (
                                  <text
                                    x={cx + radius + 5}
                                    y={cy + 4}
                                    className={`acf-pareto-point-label${item.paretoOptimal ? '' : ' acf-pareto-point-label--dominated'}`}
                                  >
                                    {item.model}
                                  </text>
                                ) : null}
                              </g>
                            );
                          })}
                        </svg>

                        <div className="acf-pareto-legend">
                          <span className="acf-pareto-legend-item">
                            <span className="acf-pareto-legend-swatch acf-pareto-legend-swatch--optimal" />
                            <span>
                              {bi('帕累托最优前沿', 'Pareto-Optimal Frontier')} ({paretoData.optimalCount})
                            </span>
                          </span>
                          <span className="acf-pareto-legend-item">
                            <span className="acf-pareto-legend-swatch acf-pareto-legend-swatch--dominated" />
                            <span>
                              {bi('被支配模型', 'Dominated Models')} ({paretoData.dominatedCount})
                            </span>
                          </span>
                          <span className="acf-cc-mono">
                            {bi('目录版本', 'Catalog')}: {paretoData.catalogVersion}
                          </span>
                        </div>
                      </div>

                      <div className="acf-pareto-inspector" data-testid="pareto-model-inspector">
                        {selectedParetoItem ? (
                          <>
                            <Space style={{ justifyContent: 'space-between', width: '100%' }} wrap>
                              <Text strong className="acf-cc-mono">
                                {selectedParetoItem.model}
                              </Text>
                              {selectedParetoItem.paretoOptimal ? (
                                <Tag color="success">{bi('帕累托最优', 'Pareto Optimal')}</Tag>
                              ) : (
                                <Tag>{bi('被支配', 'Dominated')}</Tag>
                              )}
                            </Space>

                            <Descriptions
                              size="small"
                              column={1}
                              bordered
                              items={[
                                {
                                  key: 'vendor',
                                  label: bi('厂商 / 家族', 'Vendor / Family'),
                                  children: `${selectedParetoItem.vendor} · ${selectedParetoItem.family}`,
                                },
                                {
                                  key: 'cost',
                                  label: bi('综合 / 输入 / 输出', 'Blended / In / Out'),
                                  children: (
                                    <span className="acf-cc-mono">
                                      {formatUsdPer1M(selectedParetoItem.estimatedCostPer1M)} (
                                      {formatUsdPer1M(selectedParetoItem.inputCostPer1M)} /{' '}
                                      {formatUsdPer1M(selectedParetoItem.outputCostPer1M)})
                                    </span>
                                  ),
                                },
                                {
                                  key: 'latency',
                                  label: bi('延迟与来源', 'Latency & Source'),
                                  children: (
                                    <span className="acf-cc-mono">
                                      {formatLatencyMs(selectedParetoItem.estimatedLatencyMs)} (
                                      {selectedParetoItem.latencySource})
                                    </span>
                                  ),
                                },
                                {
                                  key: 'cap',
                                  label: bi('能力分 / 性价比', 'Capability / Value'),
                                  children: (
                                    <span className="acf-cc-mono">
                                      {selectedParetoItem.capabilityTierScore} / 100 ·{' '}
                                      {selectedParetoItem.valueScore}
                                    </span>
                                  ),
                                },
                                {
                                  key: 'dominatedBy',
                                  label: bi('支配者', 'Dominated By'),
                                  children:
                                    selectedParetoItem.dominatedBy.length > 0 ? (
                                      <Space size={4} wrap>
                                        {selectedParetoItem.dominatedBy.map((dom) => (
                                          <Tag key={dom}>{dom}</Tag>
                                        ))}
                                      </Space>
                                    ) : (
                                      <Text type="success">
                                        {bi('无（位于最优前沿）', 'None (on optimal frontier)')}
                                      </Text>
                                    ),
                                },
                              ]}
                            />
                          </>
                        ) : (
                          <Empty description={bi('点击散点查看模型详情', 'Select a model point to inspect')} />
                        )}
                      </div>
                    </div>

                    <Table<ParetoModelItem>
                      rowKey="id"
                      size="small"
                      pagination={{ pageSize: 8, hideOnSinglePage: true }}
                      columns={paretoColumns}
                      dataSource={paretoData.items}
                      onRow={(record) => ({
                        onClick: () => setSelectedParetoId(record.id),
                      })}
                      data-testid="pareto-models-table"
                      scroll={{ x: 640 }}
                    />
                  </Space>
                ) : !paretoLoading ? (
                  <Empty
                    description={bi('暂无符合筛选条件的模型数据', 'No models match the current Pareto filters')}
                  />
                ) : null}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}

export default FallbackChaosSimulatorPanel;
