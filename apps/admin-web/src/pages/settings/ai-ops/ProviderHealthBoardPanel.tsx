// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1256 > 900、ProviderHealthBoardPanel@L194 函数体 1122 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Live Model Provider Health & Quota Burn Board Panel (`/api/ai/provider-health`).
 *
 * Embedded inside AI Operations Settings (`AiOpsPanel`) to give operators:
 * - Real-time KPI rollups (total / healthy / degraded / critical / open circuits)
 * - Per-provider health cards with `<LiveStatusPulse />`, circuit-breaker state pill,
 *   5m/1h error rates, p50/p95 TTFT, avg TPS, and Quota Pace Bar with exhaustion ETA
 * - Admin 1-click Trip / Half-Open / Reset circuit actions with reason & bounded TTL
 * - Rolling Burn-Spike Alerts table (`GET /ai/provider-health/quota-burn`)
 * - Screenshot-Safe Blur mode to redact provider hostnames before sharing tickets
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Input,
  InputNumber,
  Modal,
  Progress,
  Row,
  Segmented,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  FireOutlined,
  KeyOutlined,
  PauseCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  DEFAULT_CIRCUIT_TTL_SECONDS,
  DEFAULT_HALF_OPEN_TTL_SECONDS,
  MAX_CIRCUIT_REASON_LENGTH,
  MAX_CIRCUIT_TTL_SECONDS,
  MIN_CIRCUIT_TTL_SECONDS,
  QUOTA_BURN_WINDOW_PRESETS,
  getProviderHealthBoard,
  getProviderQuotaBurn,
  updateProviderCircuit,
  type CircuitAction,
  type CircuitState,
  type ProviderHealthBoardItem,
  type ProviderHealthBoardResponse,
  type ProviderQuotaBurnItem,
  type ProviderStatusLevel,
  type QuotaBurnBoardResponse,
  type QuotaBurnSpikeAlert,
  type QuotaBurnWindowHours,
} from '../../../api/providerHealth';
import StateError from '../../../components/StateError';
import { useReducedMotion } from '../../../components/feedback/useReducedMotion';
import {
  LiveStatusPulse,
  type LiveStatusTone,
} from '../../../components/ux/LiveStatusPulse';
import { isAdminUser, useAuthStore } from '../../../store/auth';
import { FONT_STACKS } from '../../../theme/tokens';
import { showApiError } from '../../../utils/error';
import { useRaceGuard } from '../../../utils/raceGuard';
import { formatDateTime } from '../../../utils/timeFormat';
import { message } from '../../../utils/toast';
import {
  circuitActionLabel,
  circuitStateLabel,
  computeBudgetUsagePct,
  formatCompactNumber,
  formatErrorRatePct,
  formatExhaustionEta,
  formatMicroUsd,
  formatTps,
  formatTtftMs,
  providerStatusLabel,
  type ProviderHealthBiFn,
} from './providerHealthTypes';

const { Text } = Typography;

export interface ProviderHealthBoardPanelProps {
  /** Initial rolling lookback window in hours for quota-burn analytics (default 24). */
  defaultWindowHours?: QuotaBurnWindowHours;
}

interface CircuitModalDraft {
  provider: ProviderHealthBoardItem;
  action: CircuitAction;
  reason: string;
  ttlSeconds: number;
}

function mapProviderToPulseTone(
  status: ProviderStatusLevel,
  circuitState: CircuitState,
): LiveStatusTone {
  if (circuitState === 'open' || status === 'critical') return 'error';
  if (circuitState === 'half_open' || status === 'degraded') return 'warning';
  return 'online';
}

function mapBoardPostureTone(
  board: ProviderHealthBoardResponse | null,
): LiveStatusTone {
  if (!board || board.totalProviders === 0) return 'idle';
  if (board.criticalCount > 0 || board.openCircuitCount > 0) return 'error';
  if (board.degradedCount > 0) return 'warning';
  return 'online';
}

function circuitPillTokens(state: CircuitState): {
  bg: string;
  border: string;
  text: string;
} {
  switch (state) {
    case 'closed':
      return {
        bg: 'var(--acf-color-success-bg)',
        border: 'var(--acf-color-success-border)',
        text: 'var(--acf-color-success-text)',
      };
    case 'half_open':
      return {
        bg: 'var(--acf-color-warning-bg)',
        border: 'var(--acf-color-warning-border)',
        text: 'var(--acf-color-warning-text)',
      };
    case 'open':
      return {
        bg: 'var(--acf-color-danger-bg)',
        border: 'var(--acf-color-danger-border)',
        text: 'var(--acf-color-danger-text)',
      };
  }
}

function errorRateColor(ratio: number): string {
  if (ratio >= 0.25) return 'var(--acf-color-danger)';
  if (ratio >= 0.05) return 'var(--acf-color-warning)';
  return 'var(--acf-color-text)';
}

function budgetStrokeColor(pct: number): string {
  if (pct >= 90) return 'var(--acf-color-danger)';
  if (pct >= 75) return 'var(--acf-color-warning)';
  return 'var(--acf-color-primary)';
}

function reasonPresetsForAction(
  action: CircuitAction,
  bi: ProviderHealthBiFn,
): string[] {
  switch (action) {
    case 'trip':
      return [
        bi('上游 5xx 错误率飙升，紧急熔断止血', 'Upstream 5xx spike, emergency trip'),
        bi('配额临近耗尽，人工摘流保护预算', 'Near budget cap, manual traffic drain'),
        bi('上游计划维护，临时切换备用池', 'Upstream maintenance window, draining traffic'),
      ];
    case 'half_open':
      return [
        bi('放量少量探测请求验证上游恢复', 'Entering half-open probe to verify recovery'),
        bi('冷却期后灰度探活', 'Post-cooldown canary probe'),
      ];
    case 'reset':
      return [
        bi('上游恢复稳定，人工重置闭合熔断器', 'Upstream stabilized, manual circuit reset'),
        bi('已补充新 Key 与预算额度', 'Key pool replenished and budget raised'),
      ];
  }
}

export function ProviderHealthBoardPanel({
  defaultWindowHours = 24,
}: ProviderHealthBoardPanelProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const reducedMotion = useReducedMotion();
  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  const [windowHours, setWindowHours] =
    useState<QuotaBurnWindowHours>(defaultWindowHours);
  const [screenshotBlur, setScreenshotBlur] = useState(false);

  const [board, setBoard] = useState<ProviderHealthBoardResponse | null>(null);
  const [quotaBurn, setQuotaBurn] = useState<QuotaBurnBoardResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [circuitDraft, setCircuitDraft] = useState<CircuitModalDraft | null>(
    null,
  );
  const [submittingCircuit, setSubmittingCircuit] = useState(false);

  const guard = useRaceGuard();
  const abortRef = useRef<AbortController | null>(null);

  const loadAll = useCallback(
    async (targetWindowHours: QuotaBurnWindowHours) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = guard.next();

      setLoading(true);
      setLoadError(null);
      try {
        const [boardRes, burnRes] = await Promise.all([
          getProviderHealthBoard(controller.signal),
          getProviderQuotaBurn(targetWindowHours, controller.signal),
        ]);
        if (!guard.isLatest(seq)) return;
        setBoard(boardRes);
        setQuotaBurn(burnRes);
      } catch (err) {
        if (controller.signal.aborted || !guard.isLatest(seq)) return;
        setLoadError(err);
      } finally {
        if (guard.isLatest(seq)) {
          setLoading(false);
        }
      }
    },
    [guard],
  );

  useEffect(() => {
    void loadAll(windowHours);
    return () => {
      abortRef.current?.abort();
    };
  }, [loadAll, windowHours]);

  const burnByProviderId = useMemo(() => {
    const map = new Map<string, ProviderQuotaBurnItem>();
    for (const item of quotaBurn?.providers ?? []) {
      map.set(item.providerId, item);
    }
    return map;
  }, [quotaBurn]);

  const handleOpenCircuitModal = useCallback(
    (provider: ProviderHealthBoardItem, action: CircuitAction) => {
      setCircuitDraft({
        provider,
        action,
        reason: '',
        ttlSeconds:
          action === 'half_open'
            ? DEFAULT_HALF_OPEN_TTL_SECONDS
            : DEFAULT_CIRCUIT_TTL_SECONDS,
      });
    },
    [],
  );

  const handleConfirmCircuit = useCallback(async () => {
    if (!circuitDraft) return;
    setSubmittingCircuit(true);
    try {
      const trimmedReason = circuitDraft.reason.trim();
      const payload = {
        action: circuitDraft.action,
        reason: trimmedReason.length > 0 ? trimmedReason : undefined,
        ttlSeconds:
          circuitDraft.action === 'reset'
            ? undefined
            : circuitDraft.ttlSeconds,
      };
      const res = await updateProviderCircuit(
        circuitDraft.provider.providerId,
        payload,
      );
      message.success(
        bi(
          `已对 ${circuitDraft.provider.providerName} 执行「${circuitActionLabel(res.action, bi)}」 (当前状态 ${circuitStateLabel(res.circuitState, bi)}, 影响 ${res.affectedKeys} 把 Key)`,
          `Executed ${circuitActionLabel(res.action, bi)} on ${circuitDraft.provider.providerName} (now ${circuitStateLabel(res.circuitState, bi)}, ${res.affectedKeys} keys affected)`,
        ),
      );
      setCircuitDraft(null);
      await loadAll(windowHours);
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmittingCircuit(false);
    }
  }, [bi, circuitDraft, loadAll, windowHours]);

  const blurHostStyle = useMemo(
    () => ({
      fontFamily: FONT_STACKS.mono,
      fontSize: 12,
      display: 'inline-block',
      filter: screenshotBlur ? 'blur(5px)' : 'none',
      userSelect: (screenshotBlur ? 'none' : 'text') as 'none' | 'text',
      transition: reducedMotion ? 'none' : 'filter 180ms ease',
    }),
    [reducedMotion, screenshotBlur],
  );

  const alertColumns: TableProps<QuotaBurnSpikeAlert>['columns'] = useMemo(
    () => [
      {
        title: bi('模型 Provider', 'Provider'),
        key: 'provider',
        width: 210,
        render: (_: unknown, record) => (
          <Space orientation="vertical" size={0}>
            <Text strong>{record.providerName}</Text>
            <Text
              type="secondary"
              style={{ fontFamily: FONT_STACKS.mono, fontSize: 11 }}
            >
              {record.providerId}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('严重度', 'Severity'),
        dataIndex: 'severity',
        key: 'severity',
        width: 110,
        render: (sev: QuotaBurnSpikeAlert['severity']) => (
          <Tag
            color={sev === 'critical' ? 'error' : 'warning'}
            icon={
              sev === 'critical' ? (
                <FireOutlined />
              ) : (
                <WarningOutlined />
              )
            }
            style={{ margin: 0 }}
          >
            {sev === 'critical'
              ? bi('严重', 'Critical')
              : bi('预警', 'Warning')}
          </Tag>
        ),
      },
      {
        title: bi('消耗倍率', 'Burn Spike'),
        dataIndex: 'burnMultiplier',
        key: 'burnMultiplier',
        width: 120,
        render: (mult: number) => (
          <Tag
            color={mult >= 4 ? 'error' : 'volcano'}
            style={{
              margin: 0,
              fontFamily: FONT_STACKS.mono,
              fontWeight: 600,
            }}
          >
            {mult.toFixed(2)}x
          </Tag>
        ),
      },
      {
        title: bi('近 1h 速率 vs 基线', 'Recent vs Baseline / hr'),
        key: 'rates',
        width: 220,
        render: (_: unknown, record) => (
          <Space orientation="vertical" size={2}>
            <Text style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
              {formatMicroUsd(record.recentHourlyBurnMicroUsd)} /{' '}
              <Text type="secondary">
                {formatMicroUsd(record.baselineHourlyBurnMicroUsd)}
              </Text>
            </Text>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {formatCompactNumber(record.recentHourlyTokens)} vs{' '}
              {formatCompactNumber(record.baselineHourlyTokens)}{' '}
              {bi('tok/h', 'tok/h')}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('预计耗尽时间', 'Exhaustion ETA'),
        dataIndex: 'projectedExhaustionHours',
        key: 'eta',
        width: 130,
        render: (hrs: number | null) => (
          <Text
            strong={hrs != null && hrs < 6}
            style={{
              color:
                hrs != null && hrs < 6
                  ? 'var(--acf-color-danger)'
                  : 'var(--acf-color-text)',
              fontSize: 12,
            }}
          >
            {formatExhaustionEta(hrs, bi)}
          </Text>
        ),
      },
      {
        title: bi('告警摘要', 'Alert Summary'),
        dataIndex: 'message',
        key: 'message',
        render: (msg: string) => <Text style={{ fontSize: 12 }}>{msg}</Text>,
      },
    ],
    [bi],
  );

  const windowOptions = useMemo(
    () =>
      QUOTA_BURN_WINDOW_PRESETS.map((hrs) => ({
        value: hrs,
        label: hrs === 168 ? '7d' : `${hrs}h`,
      })),
    [],
  );

  const boardPostureTone = mapBoardPostureTone(board);
  const boardPostureLabel = useMemo(() => {
    if (!board || board.totalProviders === 0) {
      return bi('暂无 Provider', 'No Providers');
    }
    if (board.criticalCount > 0 || board.openCircuitCount > 0) {
      return bi('存在熔断或严重异常', 'Critical / Circuit Open');
    }
    if (board.degradedCount > 0) {
      return bi('部分 Provider 降级', 'Degraded Posture');
    }
    return bi('全部 Provider 健康', 'All Providers Healthy');
  }, [bi, board]);

  const kpiCards = useMemo(
    () => [
      {
        key: 'total',
        testId: 'ph-kpi-total',
        label: bi('纳管 Provider', 'Total Providers'),
        value: board?.totalProviders ?? 0,
        accent: 'var(--acf-color-text)',
        icon: <ThunderboltOutlined />,
      },
      {
        key: 'healthy',
        testId: 'ph-kpi-healthy',
        label: bi('健康', 'Healthy'),
        value: board?.healthyCount ?? 0,
        accent: 'var(--acf-color-success)',
        icon: <CheckCircleOutlined />,
      },
      {
        key: 'degraded',
        testId: 'ph-kpi-degraded',
        label: bi('降级预警', 'Degraded'),
        value: board?.degradedCount ?? 0,
        accent: 'var(--acf-color-warning)',
        icon: <WarningOutlined />,
      },
      {
        key: 'critical',
        testId: 'ph-kpi-critical',
        label: bi('严重异常', 'Critical'),
        value: board?.criticalCount ?? 0,
        accent: 'var(--acf-color-danger)',
        icon: <ExclamationCircleOutlined />,
      },
      {
        key: 'open',
        testId: 'ph-kpi-open-circuits',
        label: bi('熔断打开', 'Open Circuits'),
        value: board?.openCircuitCount ?? 0,
        accent:
          (board?.openCircuitCount ?? 0) > 0
            ? 'var(--acf-color-danger)'
            : 'var(--acf-color-text-secondary)',
        icon: <StopOutlined />,
      },
    ],
    [bi, board],
  );

  return (
    <Space
      orientation="vertical"
      size={16}
      style={{ width: '100%' }}
      data-testid="provider-health-board-panel"
    >
      {/* Top Toolbar: Live Posture + Window Selector + Screenshot-Safe Blur + Refresh */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '12px 14px',
          borderRadius: 'var(--acf-radius-md)',
          background: 'var(--acf-color-surface-raised)',
          border: '1px solid var(--acf-color-border)',
        }}
      >
        <Space size={10} wrap>
          <LiveStatusPulse
            status={boardPostureTone}
            variant="pill"
            live
            label={boardPostureLabel}
            testId="provider-health-board-pulse"
          />
          {board?.generatedAt && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi('更新于', 'Updated')} {formatDateTime(board.generatedAt)}
            </Text>
          )}
          {quotaBurn && (
            <Tag
              color={quotaBurn.spikeAlertCount > 0 ? 'volcano' : 'blue'}
              style={{ margin: 0, fontFamily: FONT_STACKS.mono }}
              data-testid="provider-health-global-burn-tag"
            >
              {formatMicroUsd(quotaBurn.totalHourlyBurnMicroUsd)}/h ·{' '}
              {formatCompactNumber(quotaBurn.totalHourlyTokens)} tok/h
            </Tag>
          )}
        </Space>

        <Space size={12} wrap>
          <Space size={6}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi('消耗窗口', 'Burn Window')}
            </Text>
            <Segmented
              size="small"
              value={windowHours}
              onChange={(val) => setWindowHours(val as QuotaBurnWindowHours)}
              options={windowOptions}
              data-testid="provider-health-window-selector"
            />
          </Space>

          <Tooltip
            title={bi(
              '开启后自动模糊所有 Provider 主机域名，便于安全截图提交工单或外部排查',
              'Blurs provider hostnames across cards so screenshots are safe for tickets',
            )}
          >
            <Space
              size={6}
              style={{
                padding: '3px 10px',
                borderRadius: 'var(--acf-radius-sm)',
                background: screenshotBlur
                  ? 'var(--acf-color-info-bg)'
                  : 'var(--acf-color-surface)',
                border: screenshotBlur
                  ? '1px solid var(--acf-color-info-border)'
                  : '1px solid var(--acf-color-border)',
              }}
            >
              {screenshotBlur ? (
                <EyeInvisibleOutlined
                  style={{ color: 'var(--acf-color-info-text)' }}
                />
              ) : (
                <EyeOutlined
                  style={{ color: 'var(--acf-color-text-secondary)' }}
                />
              )}
              <Text style={{ fontSize: 12 }}>
                {bi('脱敏截图模式', 'Screenshot-Safe Blur')}
              </Text>
              <Switch
                size="small"
                checked={screenshotBlur}
                onChange={setScreenshotBlur}
                aria-label={bi('脱敏截图模式', 'Screenshot-Safe Blur')}
                data-testid="provider-health-blur-toggle"
              />
            </Space>
          </Tooltip>

          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void loadAll(windowHours)}
            data-testid="provider-health-refresh-btn"
          >
            {bi('刷新', 'Refresh')}
          </Button>
        </Space>
      </div>

      {loadError ? (
        <StateError
          error={loadError}
          onRetry={() => void loadAll(windowHours)}
        />
      ) : loading && !board ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : (
        <>
          {/* Live KPI Rollups */}
          <Row gutter={[12, 12]}>
            {kpiCards.map((kpi) => (
              <Col key={kpi.key} xs={12} sm={8} md={4} lg={4} xl={4} style={{ flex: '1 1 160px' }}>
                <div
                  data-testid={kpi.testId}
                  style={{
                    padding: '12px 14px',
                    borderRadius: 'var(--acf-radius-md)',
                    background: 'var(--acf-color-surface)',
                    border: '1px solid var(--acf-color-border)',
                    height: '100%',
                  }}
                >
                  <Space
                    size={6}
                    style={{
                      color: 'var(--acf-color-text-secondary)',
                      fontSize: 12,
                      marginBottom: 4,
                    }}
                  >
                    <span aria-hidden="true" style={{ color: kpi.accent }}>
                      {kpi.icon}
                    </span>
                    <span>{kpi.label}</span>
                  </Space>
                  <div
                    style={{
                      fontSize: 22,
                      fontWeight: 700,
                      lineHeight: 1.2,
                      color: kpi.accent,
                      fontFamily: FONT_STACKS.mono,
                    }}
                  >
                    {kpi.value}
                  </div>
                </div>
              </Col>
            ))}
          </Row>

          {/* Provider Health Cards Grid */}
          {!board || board.providers.length === 0 ? (
            <Card size="small">
              <Empty
                description={bi(
                  '暂未配置模型 Provider，请先在上方添加供应商',
                  'No configured AI providers yet',
                )}
              />
            </Card>
          ) : (
            <Row gutter={[14, 14]}>
              {board.providers.map((provider) => {
                const pill = circuitPillTokens(provider.circuitState);
                const pulseTone = mapProviderToPulseTone(
                  provider.statusLevel,
                  provider.circuitState,
                );
                const burnItem = burnByProviderId.get(provider.providerId);
                const budgetPct = computeBudgetUsagePct(
                  provider.spendTodayMicroUsd,
                  provider.dailyBudgetMicroUsd,
                );
                const etaHours =
                  provider.projectedExhaustionHours ??
                  burnItem?.projectedExhaustionHours ??
                  null;

                return (
                  <Col key={provider.providerId} xs={24} lg={12} xl={8}>
                    <Card
                      size="small"
                      data-testid={`provider-health-card-${provider.providerId}`}
                      style={{
                        height: '100%',
                        borderColor:
                          provider.circuitState === 'open' ||
                          provider.statusLevel === 'critical'
                            ? 'var(--acf-color-danger-border)'
                            : provider.statusLevel === 'degraded'
                              ? 'var(--acf-color-warning-border)'
                              : 'var(--acf-color-border)',
                        background: 'var(--acf-color-surface)',
                      }}
                      styles={{ body: { padding: 14 } }}
                    >
                      <Space
                        orientation="vertical"
                        size={12}
                        style={{ width: '100%' }}
                      >
                        {/* Card Header: Status Pulse + Name + Circuit State Pill */}
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            justifyContent: 'space-between',
                            gap: 8,
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <Space size={8} align="center" wrap>
                              <LiveStatusPulse
                                status={pulseTone}
                                size="sm"
                                label={providerStatusLabel(
                                  provider.statusLevel,
                                  bi,
                                )}
                                testId={`provider-pulse-${provider.providerId}`}
                              />
                              <Text strong style={{ fontSize: 15 }}>
                                {provider.providerName}
                              </Text>
                            </Space>
                            <div
                              style={{
                                marginTop: 4,
                                display: 'flex',
                                alignItems: 'center',
                                gap: 6,
                                flexWrap: 'wrap',
                              }}
                            >
                              <Text
                                type="secondary"
                                style={{
                                  fontFamily: FONT_STACKS.mono,
                                  fontSize: 11,
                                }}
                              >
                                {provider.providerId}
                              </Text>
                              <Text type="secondary" style={{ fontSize: 11 }}>
                                ·
                              </Text>
                              <span
                                data-testid={`provider-host-${provider.providerId}`}
                                data-blurred={screenshotBlur ? 'true' : 'false'}
                                aria-label={
                                  screenshotBlur
                                    ? bi('已脱敏隐藏主机名', 'Redacted host')
                                    : provider.baseUrlHost
                                }
                                style={{
                                  ...blurHostStyle,
                                  color: 'var(--acf-color-text-secondary)',
                                }}
                              >
                                {provider.baseUrlHost || '—'}
                              </span>
                            </div>
                          </div>

                          <span
                            data-testid={`circuit-pill-${provider.providerId}`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '2px 8px',
                              borderRadius: 999,
                              fontSize: 11,
                              fontWeight: 600,
                              whiteSpace: 'nowrap',
                              background: pill.bg,
                              border: `1px solid ${pill.border}`,
                              color: pill.text,
                            }}
                          >
                            {circuitStateLabel(provider.circuitState, bi)}
                          </span>
                        </div>

                        {/* Key Pool Strip */}
                        <Space size={6} wrap>
                          <Tag
                            icon={<KeyOutlined />}
                            color={provider.activeKeys > 0 ? 'success' : 'error'}
                            style={{ margin: 0 }}
                          >
                            {bi('活跃 Key', 'Active')} {provider.activeKeys}
                          </Tag>
                          <Tag
                            color={
                              provider.cooledDownKeys > 0 ? 'warning' : 'default'
                            }
                            style={{ margin: 0 }}
                          >
                            {bi('冷却', 'Cooldown')} {provider.cooledDownKeys}
                          </Tag>
                          <Tag style={{ margin: 0 }}>
                            {bi('禁用', 'Disabled')} {provider.disabledKeys}
                          </Tag>
                          {burnItem?.isBurnSpike && (
                            <Tag
                              color="volcano"
                              icon={<FireOutlined />}
                              style={{ margin: 0, fontFamily: FONT_STACKS.mono }}
                            >
                              {burnItem.burnMultiplier.toFixed(1)}x
                            </Tag>
                          )}
                        </Space>

                        {/* Telemetry Grid: Error Rates / TTFT / TPS / Hourly Burn */}
                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                            gap: 8,
                          }}
                        >
                          <div
                            style={{
                              padding: '8px 10px',
                              borderRadius: 'var(--acf-radius-sm)',
                              background: 'var(--acf-color-surface-raised)',
                              border: '1px solid var(--acf-color-border)',
                            }}
                          >
                            <Text type="secondary" style={{ fontSize: 11 }}>
                              {bi('5m / 1h 错误率', '5m / 1h Error Rate')}
                            </Text>
                            <div
                              style={{
                                fontFamily: FONT_STACKS.mono,
                                fontWeight: 600,
                                fontSize: 13,
                                marginTop: 2,
                              }}
                            >
                              <span
                                style={{
                                  color: errorRateColor(provider.errorRate5m),
                                }}
                              >
                                {formatErrorRatePct(provider.errorRate5m)}
                              </span>
                              <span
                                style={{
                                  color: 'var(--acf-color-text-tertiary)',
                                  margin: '0 4px',
                                }}
                              >
                                /
                              </span>
                              <span
                                style={{
                                  color: errorRateColor(provider.errorRate1h),
                                }}
                              >
                                {formatErrorRatePct(provider.errorRate1h)}
                              </span>
                            </div>
                          </div>

                          <div
                            style={{
                              padding: '8px 10px',
                              borderRadius: 'var(--acf-radius-sm)',
                              background: 'var(--acf-color-surface-raised)',
                              border: '1px solid var(--acf-color-border)',
                            }}
                          >
                            <Text type="secondary" style={{ fontSize: 11 }}>
                              {bi('p50 / p95 首字延迟 (TTFT)', 'p50 / p95 TTFT')}
                            </Text>
                            <div
                              style={{
                                fontFamily: FONT_STACKS.mono,
                                fontWeight: 600,
                                fontSize: 13,
                                marginTop: 2,
                              }}
                            >
                              {formatTtftMs(provider.p50TtftMs)} /{' '}
                              {formatTtftMs(provider.p95TtftMs)}
                            </div>
                          </div>

                          <div
                            style={{
                              padding: '8px 10px',
                              borderRadius: 'var(--acf-radius-sm)',
                              background: 'var(--acf-color-surface-raised)',
                              border: '1px solid var(--acf-color-border)',
                            }}
                          >
                            <Text type="secondary" style={{ fontSize: 11 }}>
                              {bi('平均吐字速率 (Avg TPS)', 'Avg TPS')}
                            </Text>
                            <div
                              style={{
                                fontFamily: FONT_STACKS.mono,
                                fontWeight: 600,
                                fontSize: 13,
                                marginTop: 2,
                              }}
                            >
                              {formatTps(provider.avgTps)}
                            </div>
                          </div>

                          <div
                            style={{
                              padding: '8px 10px',
                              borderRadius: 'var(--acf-radius-sm)',
                              background: 'var(--acf-color-surface-raised)',
                              border: '1px solid var(--acf-color-border)',
                            }}
                          >
                            <Text type="secondary" style={{ fontSize: 11 }}>
                              {bi('每小时消耗速率', 'Hourly Burn Rate')}
                            </Text>
                            <div
                              style={{
                                fontFamily: FONT_STACKS.mono,
                                fontWeight: 600,
                                fontSize: 13,
                                marginTop: 2,
                              }}
                            >
                              {burnItem
                                ? `${formatMicroUsd(burnItem.hourlyBurnMicroUsd)}/h`
                                : '—'}
                            </div>
                          </div>
                        </div>

                        {/* Quota Pace Bar & Exhaustion ETA */}
                        <div
                          style={{
                            padding: '8px 10px',
                            borderRadius: 'var(--acf-radius-sm)',
                            background: 'var(--acf-color-surface-raised)',
                            border: '1px solid var(--acf-color-border)',
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 8,
                              marginBottom: 4,
                            }}
                          >
                            <Text style={{ fontSize: 12 }}>
                              {bi('今日额度消耗', 'Today Quota Pace')}
                            </Text>
                            <Text
                              style={{
                                fontFamily: FONT_STACKS.mono,
                                fontSize: 12,
                              }}
                            >
                              {formatMicroUsd(provider.spendTodayMicroUsd)} /{' '}
                              {provider.dailyBudgetMicroUsd != null
                                ? formatMicroUsd(provider.dailyBudgetMicroUsd)
                                : bi('无上限', 'Unlimited')}
                            </Text>
                          </div>

                          <Progress
                            size="small"
                            percent={budgetPct ?? 0}
                            showInfo={budgetPct != null}
                            strokeColor={
                              budgetPct != null
                                ? budgetStrokeColor(budgetPct)
                                : 'var(--acf-color-border-strong)'
                            }
                            style={{ marginBottom: 4 }}
                          />

                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              fontSize: 11,
                            }}
                          >
                            <Space size={4}>
                              <ClockCircleOutlined
                                style={{
                                  color:
                                    etaHours != null && etaHours < 6
                                      ? 'var(--acf-color-danger)'
                                      : 'var(--acf-color-text-secondary)',
                                }}
                              />
                              <Text type="secondary" style={{ fontSize: 11 }}>
                                {bi('预计耗尽 ETA', 'Exhaustion ETA')}
                              </Text>
                            </Space>
                            <Text
                              strong={etaHours != null && etaHours < 6}
                              data-testid={`provider-eta-${provider.providerId}`}
                              style={{
                                fontFamily: FONT_STACKS.mono,
                                fontSize: 11,
                                color:
                                  etaHours != null && etaHours < 6
                                    ? 'var(--acf-color-danger)'
                                    : 'var(--acf-color-text)',
                              }}
                            >
                              {formatExhaustionEta(etaHours, bi)}
                            </Text>
                          </div>
                        </div>

                        {/* Admin 1-Click Circuit Actions */}
                        {isAdmin && (
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 6,
                              paddingTop: 4,
                              borderTop: '1px dashed var(--acf-color-border)',
                            }}
                          >
                            <Text type="secondary" style={{ fontSize: 11 }}>
                              {bi('熔断控制', 'Circuit')}
                            </Text>
                            <Space size={6} wrap>
                              <Button
                                size="small"
                                danger
                                icon={<StopOutlined />}
                                onClick={() =>
                                  handleOpenCircuitModal(provider, 'trip')
                                }
                                data-testid={`circuit-action-trip-${provider.providerId}`}
                              >
                                {bi('熔断', 'Trip')}
                              </Button>
                              <Button
                                size="small"
                                icon={<PauseCircleOutlined />}
                                disabled={provider.circuitState === 'half_open'}
                                onClick={() =>
                                  handleOpenCircuitModal(provider, 'half_open')
                                }
                                data-testid={`circuit-action-half-open-${provider.providerId}`}
                              >
                                {bi('半开探测', 'Half-Open')}
                              </Button>
                              <Button
                                size="small"
                                type="primary"
                                ghost
                                icon={<SafetyCertificateOutlined />}
                                disabled={provider.circuitState === 'closed'}
                                onClick={() =>
                                  handleOpenCircuitModal(provider, 'reset')
                                }
                                data-testid={`circuit-action-reset-${provider.providerId}`}
                              >
                                {bi('恢复闭合', 'Reset')}
                              </Button>
                            </Space>
                          </div>
                        )}
                      </Space>
                    </Card>
                  </Col>
                );
              })}
            </Row>
          )}

          {/* Burn-Spike Alerts Table */}
          <Card
            size="small"
            data-testid="provider-burn-alerts-section"
            title={
              <Space size={8}>
                <FireOutlined style={{ color: 'var(--acf-color-warning)' }} />
                <span>
                  {bi(
                    `配额消耗突增告警 (${windowHours === 168 ? '7d' : `${windowHours}h`} 窗口)`,
                    `Quota Burn-Spike Alerts (${windowHours === 168 ? '7d' : `${windowHours}h`} Window)`,
                  )}
                </span>
                <Tag
                  color={
                    (quotaBurn?.alerts.length ?? 0) > 0 ? 'volcano' : 'success'
                  }
                  style={{ margin: 0 }}
                >
                  {quotaBurn?.alerts.length ?? 0}
                </Tag>
              </Space>
            }
          >
            <Table<QuotaBurnSpikeAlert>
              rowKey={(row) => `${row.providerId}-${row.severity}`}
              size="small"
              columns={alertColumns}
              dataSource={quotaBurn?.alerts ?? []}
              pagination={false}
              scroll={{ x: 860 }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={bi(
                      '当前统计窗口内无消耗突增告警 (倍率 < 2.0x)',
                      'No burn-spike alerts in the selected window (all < 2.0x baseline)',
                    )}
                  />
                ),
              }}
            />
          </Card>
        </>
      )}

      {/* Admin Circuit Breaker Action Modal (Reason + Bounded TTL) */}
      <Modal
        open={circuitDraft !== null}
        destroyOnHidden
        confirmLoading={submittingCircuit}
        onCancel={() => setCircuitDraft(null)}
        onOk={() => void handleConfirmCircuit()}
        okText={
          circuitDraft
            ? circuitActionLabel(circuitDraft.action, bi)
            : bi('确认', 'Confirm')
        }
        okButtonProps={{
          danger: circuitDraft?.action === 'trip',
        }}
        cancelText={bi('取消', 'Cancel')}
        title={
          circuitDraft ? (
            <Space size={8}>
              <span>
                {bi('熔断器操作确认', 'Confirm Circuit Action')}
              </span>
              <Tag
                color={
                  circuitDraft.action === 'trip'
                    ? 'error'
                    : circuitDraft.action === 'half_open'
                      ? 'warning'
                      : 'success'
                }
                style={{ margin: 0 }}
              >
                {circuitActionLabel(circuitDraft.action, bi)}
              </Tag>
            </Space>
          ) : null
        }
        data-testid="provider-circuit-action-modal"
      >
        {circuitDraft && (
          <Space orientation="vertical" size={14} style={{ width: '100%' }}>
            <Alert
              type={
                circuitDraft.action === 'trip'
                  ? 'warning'
                  : circuitDraft.action === 'half_open'
                    ? 'info'
                    : 'success'
              }
              showIcon
              title={
                circuitDraft.action === 'trip'
                  ? bi(
                      `将打开 ${circuitDraft.provider.providerName} 的熔断器并暂停路由至该 Provider`,
                      `Opening circuit for ${circuitDraft.provider.providerName} will pause traffic to this provider`,
                    )
                  : circuitDraft.action === 'half_open'
                    ? bi(
                        `将 ${circuitDraft.provider.providerName} 置为半开探测态以小流量验证恢复`,
                        `Moving ${circuitDraft.provider.providerName} to half-open probe state`,
                      )
                    : bi(
                        `将重置 ${circuitDraft.provider.providerName} 熔断器为闭合态并恢复冷却中的 Key`,
                        `Resetting ${circuitDraft.provider.providerName} circuit to closed and recovering cooled-down keys`,
                      )
              }
            />

            <div>
              <Text strong style={{ display: 'block', marginBottom: 6 }}>
                {bi('操作原因 (写入审计日志)', 'Operator Reason (Recorded in Audit Log)')}
              </Text>
              <Input.TextArea
                rows={3}
                maxLength={MAX_CIRCUIT_REASON_LENGTH}
                showCount
                value={circuitDraft.reason}
                onChange={(e) =>
                  setCircuitDraft((prev) =>
                    prev ? { ...prev, reason: e.target.value } : null,
                  )
                }
                placeholder={bi(
                  '可选: 说明本次人工干预原因',
                  'Optional reason for audit trail',
                )}
                data-testid="circuit-modal-reason-input"
              />
              <Space size={[6, 6]} wrap style={{ marginTop: 8 }}>
                {reasonPresetsForAction(circuitDraft.action, bi).map(
                  (preset) => (
                    <Tag
                      key={preset}
                      style={{ cursor: 'pointer', margin: 0 }}
                      onClick={() =>
                        setCircuitDraft((prev) =>
                          prev ? { ...prev, reason: preset } : null,
                        )
                      }
                    >
                      {preset}
                    </Tag>
                  ),
                )}
              </Space>
            </div>

            {circuitDraft.action !== 'reset' && (
              <div>
                <Text strong style={{ display: 'block', marginBottom: 6 }}>
                  {bi(
                    `生效时长 TTL (秒, ${MIN_CIRCUIT_TTL_SECONDS}-${MAX_CIRCUIT_TTL_SECONDS})`,
                    `Bounded TTL (seconds, ${MIN_CIRCUIT_TTL_SECONDS}-${MAX_CIRCUIT_TTL_SECONDS})`,
                  )}
                </Text>
                <Space size={8} wrap>
                  <InputNumber
                    min={MIN_CIRCUIT_TTL_SECONDS}
                    max={MAX_CIRCUIT_TTL_SECONDS}
                    value={circuitDraft.ttlSeconds}
                    onChange={(val) =>
                      setCircuitDraft((prev) =>
                        prev
                          ? {
                              ...prev,
                              ttlSeconds:
                                typeof val === 'number'
                                  ? val
                                  : DEFAULT_CIRCUIT_TTL_SECONDS,
                            }
                          : null,
                      )
                    }
                    data-testid="circuit-modal-ttl-input"
                  />
                  {[60, 120, 300, 900, 3600].map((sec) => (
                    <Button
                      key={sec}
                      size="small"
                      type={
                        circuitDraft.ttlSeconds === sec ? 'primary' : 'default'
                      }
                      onClick={() =>
                        setCircuitDraft((prev) =>
                          prev ? { ...prev, ttlSeconds: sec } : null,
                        )
                      }
                    >
                      {sec >= 3600 ? `${sec / 3600}h` : `${sec / 60}m`}
                    </Button>
                  ))}
                </Space>
              </div>
            )}
          </Space>
        )}
      </Modal>
    </Space>
  );
}

export default ProviderHealthBoardPanel;
