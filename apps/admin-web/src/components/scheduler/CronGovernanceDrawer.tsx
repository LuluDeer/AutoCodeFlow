// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1422 > 900、CronGovernanceDrawer@L126 函数体 1376 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Cron Governance Drawer (Wave 55 FE-10, pairs with BE-10 `/api/scheduler/cron-governance`).
 *
 * Anti-thundering-herd & active-hours scheduling governance workspace:
 * 1. Interactive Cron Stagger Calculator (`POST /scheduler/cron-governance/simulate`):
 *    - Deterministic SHA-256 jitter offset (`staggerOffsetMs`) per `jobId` within `staggerWindowSec`
 *    - Visual spike flattening comparison from fleet clash report (`GET /scheduler/cron-governance/fleet-clashes`)
 *    - Next N staggered fire timestamps preview (`baseFireAt` -> `effectiveFireAt`)
 * 2. Active-Hours Window Editor & Live "Evaluate Timestamp" Tester:
 *    - IANA timezone selector, allowed days of week (synced to 5th cron field),
 *      `HH:mm` start/end window (supports overnight wrap e.g. `22:00 -> 06:00`),
 *      quiet-hours overflow policy (`skip` vs `defer_to_next_open`),
 *      and live timestamp evaluation showing `fromWithinActiveHours` & `nextActiveWindowStartAt`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Col,
  Divider,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Progress,
  Row,
  Segmented,
  Select,
  Slider,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  DashboardOutlined,
  FieldTimeOutlined,
  FireOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  COMMON_CRON_TIMEZONES,
  CRON_SIMULATE_DEFAULT_COUNT,
  CRON_SIMULATE_MAX_COUNT,
  CRON_SIMULATE_MIN_COUNT,
  CRON_STAGGER_MAX_SEC,
  CRON_STAGGER_MIN_SEC,
  CRON_STAGGER_PRESET_SECS,
  CRON_WEEKDAY_OPTIONS,
  FLEET_CLASH_DEFAULT_WINDOW_HOURS,
  getCronFleetClashes,
  simulateCronGovernance,
  type ActiveHoursWindow,
  type CronGovernancePolicyDraft,
  type FleetClashReportResponse,
  type JobStaggerRecommendation,
  type PeakMinuteCluster,
  type QuietHoursOverflowPolicy,
  type SimulateCronGovernanceResponse,
  type SimulatedFirePoint,
} from '../../api/cronGovernance';
import StateError from '../StateError';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime, formatDuration } from '../../utils/timeFormat';
import {
  applyDaysOfWeekToCron,
  clusterCategoryLabel,
  clusterCategoryTagColor,
  isValidActiveHourTime,
  jobSourceLabel,
  overflowPolicyLabel,
  parseCronDaysOfWeek,
} from './cronGovernanceTypes';

const { Text } = Typography;

export interface CronGovernanceDrawerProps {
  open: boolean;
  onClose: () => void;
  /** Optional initial schedule/job ID for deterministic stagger hashing. */
  initialJobId?: string;
  /** Optional initial 5-field cron expression. */
  initialCronExpr?: string;
  /** Optional initial IANA timezone. */
  initialTimezone?: string;
  /** Optional initial stagger window in seconds (0..3600). */
  initialStaggerWindowSec?: number;
  /** Optional initial active hours window. */
  initialActiveHours?: ActiveHoursWindow | null;
  /** Optional initial quiet-hours overflow policy. */
  initialOverflowPolicy?: QuietHoursOverflowPolicy;
  /** Optional callback when operator clicks "Apply Governance Policy". */
  onApplyPolicy?: (draft: CronGovernancePolicyDraft) => void;
}

const CRON_QUICK_PRESETS = [
  { expr: '0 * * * *', labelZh: '每小时整点 (:00)', labelEn: 'Hourly (:00)' },
  { expr: '*/30 * * * *', labelZh: '每 30 分钟', labelEn: 'Every 30m' },
  { expr: '0 9 * * 1-5', labelZh: '工作日 09:00', labelEn: 'Weekdays 09:00' },
  { expr: '0 2 * * *', labelZh: '每日 02:00', labelEn: 'Daily 02:00' },
] as const;

export function CronGovernanceDrawer({
  open,
  onClose,
  initialJobId = 'schedule-ops-hourly-audit',
  initialCronExpr = '0 * * * *',
  initialTimezone = 'Asia/Shanghai',
  initialStaggerWindowSec = 300,
  initialActiveHours = null,
  initialOverflowPolicy = 'skip',
  onApplyPolicy,
}: CronGovernanceDrawerProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const [activeTab, setActiveTab] = useState<'stagger' | 'activeHours' | 'fleet'>(
    'stagger',
  );

  // Stagger & Cron Calculator state
  const [jobId, setJobId] = useState(initialJobId);
  const [cronExpr, setCronExpr] = useState(initialCronExpr);
  const [timezone, setTimezone] = useState(initialTimezone);
  const [staggerWindowSec, setStaggerWindowSec] = useState(
    initialStaggerWindowSec,
  );
  const [previewCount, setPreviewCount] = useState(CRON_SIMULATE_DEFAULT_COUNT);

  // Active-Hours Window Editor state
  const [activeHoursEnabled, setActiveHoursEnabled] = useState(
    Boolean(initialActiveHours),
  );
  const [windowStart, setWindowStart] = useState(
    initialActiveHours?.start ?? '09:00',
  );
  const [windowEnd, setWindowEnd] = useState(
    initialActiveHours?.end ?? '18:00',
  );
  const [allowedDays, setAllowedDays] = useState<number[]>(() =>
    parseCronDaysOfWeek(initialCronExpr),
  );
  const [overflowPolicy, setOverflowPolicy] =
    useState<QuietHoursOverflowPolicy>(initialOverflowPolicy);
  const [evaluateFromIso, setEvaluateFromIso] = useState<string>(() =>
    new Date().toISOString(),
  );

  // Simulation API state
  const [simResult, setSimResult] =
    useState<SimulateCronGovernanceResponse | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<unknown>(null);

  // Fleet clashes API state
  const [fleetWindowHours, setFleetWindowHours] = useState(
    FLEET_CLASH_DEFAULT_WINDOW_HOURS,
  );
  const [fleetReport, setFleetReport] =
    useState<FleetClashReportResponse | null>(null);
  const [fleetLoading, setFleetLoading] = useState(false);
  const [fleetError, setFleetError] = useState<unknown>(null);

  const simGuard = useRaceGuard();
  const fleetGuard = useRaceGuard();
  const simAbortRef = useRef<AbortController | null>(null);
  const fleetAbortRef = useRef<AbortController | null>(null);

  const validationError = useMemo(() => {
    if (!jobId.trim()) {
      return bi('请输入调度 ID (jobId)', 'Schedule ID (jobId) is required');
    }
    if (cronExpr.trim().split(/\s+/).length !== 5) {
      return bi(
        'Cron 表达式需为标准 5 段格式（分 时 日 月 周）',
        'Cron expression must have 5 whitespace-separated fields',
      );
    }
    if (activeHoursEnabled) {
      if (!isValidActiveHourTime(windowStart, false)) {
        return bi(
          '开始时间需为 HH:MM（00:00..23:59）',
          'Start time must be HH:MM (00:00..23:59)',
        );
      }
      if (!isValidActiveHourTime(windowEnd, true)) {
        return bi(
          '结束时间需为 HH:MM（00:00..24:00）',
          'End time must be HH:MM (00:00..24:00)',
        );
      }
      if (windowStart.trim() === windowEnd.trim()) {
        return bi(
          '活跃窗口的开始与结束时间不能相同',
          'Active-hours start and end cannot be identical',
        );
      }
    }
    return null;
  }, [activeHoursEnabled, bi, cronExpr, jobId, windowEnd, windowStart]);

  const runSimulation = useCallback(
    async (overrides?: {
      jobId?: string;
      cronExpr?: string;
      timezone?: string;
      staggerWindowSec?: number;
      activeHoursEnabled?: boolean;
      windowStart?: string;
      windowEnd?: string;
      count?: number;
      from?: string;
    }) => {
      const targetJobId = (overrides?.jobId ?? jobId).trim();
      const targetCron = (overrides?.cronExpr ?? cronExpr).trim();
      const targetTz = (overrides?.timezone ?? timezone).trim() || 'UTC';
      const targetStaggerSec = overrides?.staggerWindowSec ?? staggerWindowSec;
      const useActiveHours =
        overrides?.activeHoursEnabled ?? activeHoursEnabled;
      const start = (overrides?.windowStart ?? windowStart).trim();
      const end = (overrides?.windowEnd ?? windowEnd).trim();
      const targetCount = overrides?.count ?? previewCount;
      const targetFrom = (overrides?.from ?? evaluateFromIso).trim();

      if (!targetJobId || targetCron.split(/\s+/).length !== 5) return;
      if (
        useActiveHours &&
        (!isValidActiveHourTime(start, false) ||
          !isValidActiveHourTime(end, true) ||
          start === end)
      ) {
        return;
      }

      simAbortRef.current?.abort();
      const controller = new AbortController();
      simAbortRef.current = controller;
      const seq = simGuard.next();

      setSimLoading(true);
      setSimError(null);
      try {
        const res = await simulateCronGovernance(
          {
            jobId: targetJobId,
            cronExpr: targetCron,
            timezone: targetTz,
            staggerMs: Math.max(
              0,
              Math.min(CRON_STAGGER_MAX_SEC * 1000, Math.round(targetStaggerSec * 1000)),
            ),
            activeHours: useActiveHours
              ? { start, end, timezone: targetTz }
              : undefined,
            count: targetCount,
            from: targetFrom || undefined,
          },
          controller.signal,
        );
        if (!simGuard.isLatest(seq)) return;
        setSimResult(res);
      } catch (err) {
        if (controller.signal.aborted || !simGuard.isLatest(seq)) return;
        setSimError(err);
      } finally {
        if (simGuard.isLatest(seq)) {
          setSimLoading(false);
        }
      }
    },
    [
      activeHoursEnabled,
      cronExpr,
      evaluateFromIso,
      jobId,
      previewCount,
      simGuard,
      staggerWindowSec,
      timezone,
      windowEnd,
      windowStart,
    ],
  );

  const loadFleetClashes = useCallback(
    async (hours: number = fleetWindowHours) => {
      fleetAbortRef.current?.abort();
      const controller = new AbortController();
      fleetAbortRef.current = controller;
      const seq = fleetGuard.next();

      setFleetLoading(true);
      setFleetError(null);
      try {
        const res = await getCronFleetClashes(hours, controller.signal);
        if (!fleetGuard.isLatest(seq)) return;
        setFleetReport(res);
      } catch (err) {
        if (controller.signal.aborted || !fleetGuard.isLatest(seq)) return;
        setFleetError(err);
      } finally {
        if (fleetGuard.isLatest(seq)) {
          setFleetLoading(false);
        }
      }
    },
    [fleetGuard, fleetWindowHours],
  );

  useEffect(() => {
    if (!open) {
      simAbortRef.current?.abort();
      fleetAbortRef.current?.abort();
      return;
    }

    setJobId(initialJobId);
    setCronExpr(initialCronExpr);
    setTimezone(initialTimezone);
    setStaggerWindowSec(initialStaggerWindowSec);
    setActiveHoursEnabled(Boolean(initialActiveHours));
    setWindowStart(initialActiveHours?.start ?? '09:00');
    setWindowEnd(initialActiveHours?.end ?? '18:00');
    setAllowedDays(parseCronDaysOfWeek(initialCronExpr));
    setOverflowPolicy(initialOverflowPolicy);

    const nowIso = new Date().toISOString();
    setEvaluateFromIso(nowIso);

    void runSimulation({
      jobId: initialJobId,
      cronExpr: initialCronExpr,
      timezone: initialTimezone,
      staggerWindowSec: initialStaggerWindowSec,
      activeHoursEnabled: Boolean(initialActiveHours),
      windowStart: initialActiveHours?.start ?? '09:00',
      windowEnd: initialActiveHours?.end ?? '18:00',
      from: nowIso,
    });
    void loadFleetClashes(fleetWindowHours);

    return () => {
      simAbortRef.current?.abort();
      fleetAbortRef.current?.abort();
    };
    // Intentionally re-sync when drawer opens or initial props change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    open,
    initialJobId,
    initialCronExpr,
    initialTimezone,
    initialStaggerWindowSec,
    initialActiveHours,
    initialOverflowPolicy,
  ]);

  const handleCronChange = useCallback((next: string) => {
    setCronExpr(next);
    if (next.trim().split(/\s+/).length === 5) {
      setAllowedDays(parseCronDaysOfWeek(next));
    }
  }, []);

  const handleAllowedDaysChange = useCallback(
    (checkedValues: number[]) => {
      setAllowedDays(checkedValues);
      setCronExpr((prev) => applyDaysOfWeekToCron(prev, checkedValues));
    },
    [],
  );

  const handleLoadRecommendation = useCallback(
    (rec: JobStaggerRecommendation) => {
      const nextStaggerSec = Math.round(rec.recommendedStaggerWindowMs / 1000);
      setJobId(rec.jobId);
      setCronExpr(rec.cronExpr);
      setTimezone(rec.timezone || 'UTC');
      setStaggerWindowSec(nextStaggerSec);
      setAllowedDays(parseCronDaysOfWeek(rec.cronExpr));
      setActiveTab('stagger');
      void runSimulation({
        jobId: rec.jobId,
        cronExpr: rec.cronExpr,
        timezone: rec.timezone || 'UTC',
        staggerWindowSec: nextStaggerSec,
      });
    },
    [runSimulation],
  );

  const handleApply = useCallback(() => {
    if (validationError || !onApplyPolicy) return;
    try {
      onApplyPolicy({
        jobId: jobId.trim(),
        cronExpr: cronExpr.trim(),
        timezone: timezone.trim() || 'UTC',
        staggerWindowSec,
        activeHoursEnabled,
        activeHours: activeHoursEnabled
          ? {
              start: windowStart.trim(),
              end: windowEnd.trim(),
              timezone: timezone.trim() || 'UTC',
            }
          : null,
        allowedDaysOfWeek: allowedDays,
        overflowPolicy,
      });
    } catch (err) {
      showApiError(
        err,
        bi('应用 Cron 治理配置失败', 'Failed to apply cron governance policy'),
      );
    }
  }, [
    activeHoursEnabled,
    allowedDays,
    bi,
    cronExpr,
    jobId,
    onApplyPolicy,
    overflowPolicy,
    staggerWindowSec,
    timezone,
    validationError,
    windowEnd,
    windowStart,
  ]);

  const fireColumns: TableProps<SimulatedFirePoint>['columns'] = useMemo(
    () => [
      {
        title: '#',
        dataIndex: 'index',
        key: 'index',
        width: 48,
      },
      {
        title: bi('基准触发时刻', 'Base Cron Tick'),
        dataIndex: 'baseFireAt',
        key: 'baseFireAt',
        render: (iso: string) => (
          <Text
            style={{
              fontFamily: 'var(--acf-font-family-mono)',
              fontSize: 'var(--acf-font-xs)',
            }}
          >
            {formatDateTime(iso)}
          </Text>
        ),
      },
      {
        title: bi('错峰偏移', 'Jitter Offset'),
        dataIndex: 'staggerOffsetMs',
        key: 'staggerOffsetMs',
        width: 115,
        render: (ms: number) => (
          <Tag
            color={ms > 0 ? 'processing' : 'default'}
            style={{ fontFamily: 'var(--acf-font-family-mono)' }}
          >
            +{formatDuration(ms)}
          </Tag>
        ),
      },
      {
        title: bi('实际错峰触发时刻', 'Effective Staggered Fire'),
        dataIndex: 'effectiveFireAt',
        key: 'effectiveFireAt',
        render: (iso: string) => (
          <Text
            strong
            style={{
              fontFamily: 'var(--acf-font-family-mono)',
              fontSize: 'var(--acf-font-xs)',
            }}
          >
            {formatDateTime(iso)}
          </Text>
        ),
      },
      {
        title: bi('静默跳过', 'Skipped'),
        dataIndex: 'skippedBefore',
        key: 'skippedBefore',
        width: 90,
        render: (skipped: number) =>
          skipped > 0 ? (
            <Tag color="warning">{skipped}</Tag>
          ) : (
            <Text type="secondary">0</Text>
          ),
      },
    ],
    [bi],
  );

  const recommendationColumns: TableProps<JobStaggerRecommendation>['columns'] =
    useMemo(
      () => [
        {
          title: bi('调度任务', 'Schedule'),
          key: 'job',
          render: (_: unknown, row: JobStaggerRecommendation) => (
            <Space orientation="vertical" size={0}>
              <Text strong style={{ fontSize: 'var(--acf-font-xs)' }}>
                {row.jobName}
              </Text>
              <Space size={4}>
                <Tag>{jobSourceLabel(row.source, bi)}</Tag>
                <Text
                  type="secondary"
                  style={{
                    fontFamily: 'var(--acf-font-family-mono)',
                    fontSize: 'var(--acf-font-xs)',
                  }}
                >
                  {row.cronExpr}
                </Text>
              </Space>
            </Space>
          ),
        },
        {
          title: bi('冲突类型', 'Cluster'),
          key: 'cluster',
          width: 130,
          render: (_: unknown, row: JobStaggerRecommendation) => (
            <Tag color={clusterCategoryTagColor(row.clusterCategory)}>
              {clusterCategoryLabel(row.clusterCategory, bi)}
            </Tag>
          ),
        },
        {
          title: bi('推荐错峰窗口 / 偏移', 'Recommended Window / Offset'),
          key: 'offset',
          width: 200,
          render: (_: unknown, row: JobStaggerRecommendation) => {
            const pct =
              row.recommendedStaggerWindowMs > 0
                ? Math.round(
                    (row.deterministicStaggerMs /
                      row.recommendedStaggerWindowMs) *
                      100,
                  )
                : 0;
            return (
              <Space orientation="vertical" size={2} style={{ width: '100%' }}>
                <Text
                  style={{
                    fontFamily: 'var(--acf-font-family-mono)',
                    fontSize: 'var(--acf-font-xs)',
                  }}
                >
                  +{formatDuration(row.deterministicStaggerMs)} /{' '}
                  {Math.round(row.recommendedStaggerWindowMs / 1000)}s
                </Text>
                <Progress percent={pct} showInfo={false} size="small" />
              </Space>
            );
          },
        },
        {
          title: bi('操作', 'Action'),
          key: 'action',
          width: 110,
          render: (_: unknown, row: JobStaggerRecommendation) => (
            <Button
              size="small"
              type="link"
              onClick={() => handleLoadRecommendation(row)}
            >
              {bi('载入试算', 'Simulate')}
            </Button>
          ),
        },
      ],
      [bi, handleLoadRecommendation],
    );

  const staggerPercent = useMemo(() => {
    if (!simResult || simResult.staggerWindowMs <= 0) return 0;
    return Math.min(
      100,
      Math.round((simResult.staggerOffsetMs / simResult.staggerWindowMs) * 100),
    );
  }, [simResult]);

  const peakBarMax = Math.max(
    1,
    fleetReport?.peakConcurrencyBefore ?? 1,
    fleetReport?.peakConcurrencyAfter ?? 1,
  );

  const timezoneOptions = useMemo(() => {
    const set = new Set<string>(COMMON_CRON_TIMEZONES);
    if (timezone && !set.has(timezone)) set.add(timezone);
    return Array.from(set).map((tz) => ({ value: tz, label: tz }));
  }, [timezone]);

  const renderStaggerTab = () => (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {/* Stagger Inputs Card */}
      <div
        style={{
          padding: 'var(--acf-space-4)',
          borderRadius: 'var(--acf-radius-md)',
          background: 'var(--acf-color-surface-raised)',
          border: '1px solid var(--acf-color-border)',
        }}
      >
        <Row gutter={[12, 12]}>
          <Col xs={24} md={12}>
            <Text
              type="secondary"
              style={{
                display: 'block',
                marginBottom: 4,
                fontSize: 'var(--acf-font-xs)',
              }}
            >
              {bi('调度 ID (用于 SHA-256 确定性抖动)', 'Schedule ID (SHA-256 Stagger Seed)')}
            </Text>
            <Input
              value={jobId}
              onChange={(e) => setJobId(e.target.value)}
              placeholder="schedule-ops-hourly-audit"
              data-testid="cron-gov-job-id-input"
            />
          </Col>
          <Col xs={24} md={12}>
            <Text
              type="secondary"
              style={{
                display: 'block',
                marginBottom: 4,
                fontSize: 'var(--acf-font-xs)',
              }}
            >
              {bi('Cron 表达式 (5 字段)', 'Cron Expression (5-field)')}
            </Text>
            <Input
              value={cronExpr}
              onChange={(e) => handleCronChange(e.target.value)}
              placeholder="0 * * * *"
              style={{ fontFamily: 'var(--acf-font-family-mono)' }}
              data-testid="cron-gov-cron-input"
            />
          </Col>
          <Col span={24}>
            <Space size={6} wrap>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                {bi('常用模板:', 'Presets:')}
              </Text>
              {CRON_QUICK_PRESETS.map((preset) => (
                <Button
                  key={preset.expr}
                  size="small"
                  onClick={() => handleCronChange(preset.expr)}
                >
                  {bi(preset.labelZh, preset.labelEn)}
                </Button>
              ))}
            </Space>
          </Col>
          <Col xs={24} md={14}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 4,
              }}
            >
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                {bi('错峰抖动窗口 (staggerWindowSec)', 'Stagger Window (staggerWindowSec)')}
              </Text>
              <Space size={4}>
                {CRON_STAGGER_PRESET_SECS.map((sec) => (
                  <Button
                    key={sec}
                    size="small"
                    type={staggerWindowSec === sec ? 'primary' : 'default'}
                    onClick={() => setStaggerWindowSec(sec)}
                  >
                    {sec}s
                  </Button>
                ))}
              </Space>
            </div>
            <Row gutter={12} align="middle">
              <Col flex="auto">
                <Slider
                  min={CRON_STAGGER_MIN_SEC}
                  max={CRON_STAGGER_MAX_SEC}
                  step={15}
                  value={staggerWindowSec}
                  onChange={(val) => setStaggerWindowSec(val)}
                />
              </Col>
              <Col>
                <InputNumber
                  min={CRON_STAGGER_MIN_SEC}
                  max={CRON_STAGGER_MAX_SEC}
                  value={staggerWindowSec}
                  onChange={(val) =>
                    setStaggerWindowSec(typeof val === 'number' ? val : 0)
                  }
                  suffix="s"
                  style={{ width: 105 }}
                  data-testid="cron-gov-stagger-sec-input"
                />
              </Col>
            </Row>
          </Col>
          <Col xs={12} md={6}>
            <Text
              type="secondary"
              style={{
                display: 'block',
                marginBottom: 4,
                fontSize: 'var(--acf-font-xs)',
              }}
            >
              {bi('预览次数 (N)', 'Preview Next N')}
            </Text>
            <InputNumber
              min={CRON_SIMULATE_MIN_COUNT}
              max={CRON_SIMULATE_MAX_COUNT}
              value={previewCount}
              onChange={(val) =>
                setPreviewCount(
                  typeof val === 'number' ? val : CRON_SIMULATE_DEFAULT_COUNT,
                )
              }
              style={{ width: '100%' }}
            />
          </Col>
          <Col xs={12} md={4} style={{ display: 'flex', alignItems: 'flex-end' }}>
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              loading={simLoading}
              disabled={Boolean(validationError)}
              onClick={() => void runSimulation()}
              block
              data-testid="cron-gov-simulate-btn"
            >
              {bi('计算', 'Simulate')}
            </Button>
          </Col>
        </Row>
      </div>

      {validationError ? (
        <Alert type="warning" showIcon title={validationError} />
      ) : null}

      {/* Deterministic Stagger Readout */}
      {simLoading ? (
        <div style={{ textAlign: 'center', padding: 'var(--acf-space-5)' }}>
          <Spin />
        </div>
      ) : simError ? (
        <StateError error={simError} onRetry={() => void runSimulation()} />
      ) : simResult ? (
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <div
            data-testid="cron-gov-stagger-summary"
            style={{
              padding: 'var(--acf-space-4)',
              borderRadius: 'var(--acf-radius-md)',
              border: '1px solid var(--acf-color-info-border)',
              background: 'var(--acf-color-info-bg)',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 'var(--acf-space-2)',
                marginBottom: 'var(--acf-space-2)',
              }}
            >
              <Space size={8}>
                <ThunderboltOutlined
                  style={{ color: 'var(--acf-color-info-text)' }}
                />
                <Text
                  strong
                  style={{ color: 'var(--acf-color-info-text)' }}
                >
                  {bi(
                    '确定性错峰偏移 (SHA-256)',
                    'Deterministic Stagger Offset (SHA-256)',
                  )}
                </Text>
              </Space>
              <Space size={6}>
                <Tag
                  color="blue"
                  style={{ fontFamily: 'var(--acf-font-family-mono)' }}
                >
                  +{formatDuration(simResult.staggerOffsetMs)} ({simResult.staggerOffsetMs} ms)
                </Tag>
                <Tag color="default">
                  {bi(
                    `窗口 ${Math.round(simResult.staggerWindowMs / 1000)}s`,
                    `Window ${Math.round(simResult.staggerWindowMs / 1000)}s`,
                  )}
                </Tag>
                <Tag color="geekblue">{simResult.timezone}</Tag>
              </Space>
            </div>
            <div style={{ marginTop: 6 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 'var(--acf-font-xs)',
                  color: 'var(--acf-color-text-secondary)',
                  marginBottom: 4,
                }}
              >
                <span>:00 ({bi('整点峰值', 'Base Tick')})</span>
                <span>
                  {bi(
                    `落点位置: ${staggerPercent}%`,
                    `Offset Position: ${staggerPercent}%`,
                  )}
                </span>
                <span>
                  +{Math.round(simResult.staggerWindowMs / 1000)}s
                </span>
              </div>
              <Progress
                percent={staggerPercent}
                showInfo={false}
                size="small"
              />
            </div>
          </div>

          {simResult.truncated ? (
            <Alert
              type="warning"
              showIcon
              title={bi(
                '活跃窗口较窄，仅找到部分触发点（已截断）',
                'Narrow active-hours window: fire preview truncated before reaching requested count',
              )}
            />
          ) : null}

          <Table<SimulatedFirePoint>
            size="small"
            pagination={false}
            rowKey={(row) => `${row.index}-${row.effectiveFireAt}`}
            columns={fireColumns}
            dataSource={simResult.fires}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={bi('暂无预测触发时刻', 'No upcoming fires computed')}
                />
              ),
            }}
          />
        </Space>
      ) : null}
    </Space>
  );

  const renderActiveHoursTab = () => (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div
        style={{
          padding: 'var(--acf-space-4)',
          borderRadius: 'var(--acf-radius-md)',
          background: 'var(--acf-color-surface-raised)',
          border: '1px solid var(--acf-color-border)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 'var(--acf-space-3)',
          }}
        >
          <Space size={8}>
            <ClockCircleOutlined style={{ color: 'var(--acf-color-primary)' }} />
            <Text strong>
              {bi('启用活跃时段窗口约束', 'Enable Active-Hours Window')}
            </Text>
          </Space>
          <Switch
            checked={activeHoursEnabled}
            onChange={(checked) => setActiveHoursEnabled(checked)}
            data-testid="cron-gov-active-hours-switch"
          />
        </div>

        <Row gutter={[12, 12]}>
          <Col xs={24} md={10}>
            <Text
              type="secondary"
              style={{
                display: 'block',
                marginBottom: 4,
                fontSize: 'var(--acf-font-xs)',
              }}
            >
              {bi('时区 (IANA Timezone)', 'Timezone (IANA)')}
            </Text>
            <Select
              value={timezone}
              onChange={(val) => setTimezone(val)}
              options={timezoneOptions}
              showSearch
              style={{ width: '100%' }}
              data-testid="cron-gov-timezone-select"
            />
          </Col>
          <Col xs={12} md={7}>
            <Text
              type="secondary"
              style={{
                display: 'block',
                marginBottom: 4,
                fontSize: 'var(--acf-font-xs)',
              }}
            >
              {bi('开始时刻 (HH:mm)', 'Start (HH:mm)')}
            </Text>
            <Input
              value={windowStart}
              disabled={!activeHoursEnabled}
              onChange={(e) => setWindowStart(e.target.value)}
              placeholder="09:00"
              style={{ fontFamily: 'var(--acf-font-family-mono)' }}
              data-testid="cron-gov-window-start"
            />
          </Col>
          <Col xs={12} md={7}>
            <Text
              type="secondary"
              style={{
                display: 'block',
                marginBottom: 4,
                fontSize: 'var(--acf-font-xs)',
              }}
            >
              {bi('结束时刻 (HH:mm / 24:00)', 'End (HH:mm / 24:00)')}
            </Text>
            <Input
              value={windowEnd}
              disabled={!activeHoursEnabled}
              onChange={(e) => setWindowEnd(e.target.value)}
              placeholder="18:00"
              style={{ fontFamily: 'var(--acf-font-family-mono)' }}
              data-testid="cron-gov-window-end"
            />
          </Col>

          <Col span={24}>
            <Text
              type="secondary"
              style={{
                display: 'block',
                marginBottom: 6,
                fontSize: 'var(--acf-font-xs)',
              }}
            >
              {bi(
                '允许触发的星期（同步写入 Cron 第 5 段）',
                'Allowed Days of Week (synced to 5th cron field)',
              )}
            </Text>
            <Checkbox.Group
              value={allowedDays}
              onChange={(vals) => handleAllowedDaysChange(vals as number[])}
            >
              <Space wrap size={8}>
                {CRON_WEEKDAY_OPTIONS.map((opt) => (
                  <Checkbox key={opt.value} value={opt.value}>
                    {bi(opt.shortZh, opt.shortEn)}
                  </Checkbox>
                ))}
              </Space>
            </Checkbox.Group>
          </Col>

          <Col span={24}>
            <Text
              type="secondary"
              style={{
                display: 'block',
                marginBottom: 6,
                fontSize: 'var(--acf-font-xs)',
              }}
            >
              {bi('静默时段溢出策略', 'Quiet-Hours Overflow Policy')}
            </Text>
            <Segmented
              value={overflowPolicy}
              onChange={(val) =>
                setOverflowPolicy(val as QuietHoursOverflowPolicy)
              }
              options={[
                {
                  value: 'skip',
                  label: overflowPolicyLabel('skip', bi),
                },
                {
                  value: 'defer_to_next_open',
                  label: overflowPolicyLabel('defer_to_next_open', bi),
                },
              ]}
              data-testid="cron-gov-overflow-policy"
            />
            <div style={{ marginTop: 4 }}>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                {overflowPolicy === 'skip'
                  ? bi(
                      '处于静默窗口的触发点将被直接跳过，等待下一个落入活跃窗口的 Cron 节拍。',
                      'Cron ticks occurring outside active hours are skipped until the next scheduled tick inside the window.',
                    )
                  : bi(
                      '处于静默窗口的触发将被顺延至下次活跃窗口开启时刻 (nextActiveWindowStartAt) 补发一次。',
                      'Quiet-hours triggers are deferred to the earliest next active window opening (nextActiveWindowStartAt).',
                    )}
              </Text>
            </div>
          </Col>
        </Row>
      </div>

      {validationError ? (
        <Alert type="warning" showIcon title={validationError} />
      ) : null}

      {/* Live Evaluate Timestamp Tester */}
      <div
        style={{
          padding: 'var(--acf-space-4)',
          borderRadius: 'var(--acf-radius-md)',
          border: '1px solid var(--acf-color-border)',
          background: 'var(--acf-color-surface)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 'var(--acf-space-2)',
            marginBottom: 'var(--acf-space-3)',
          }}
        >
          <Space size={6}>
            <FieldTimeOutlined style={{ color: 'var(--acf-color-primary)' }} />
            <Text strong>
              {bi('实时时间点评估器 (Evaluate Timestamp)', 'Live Evaluate Timestamp Tester')}
            </Text>
          </Space>
          <Space size={6} wrap>
            <Button
              size="small"
              onClick={() => setEvaluateFromIso(new Date().toISOString())}
            >
              {bi('当前时刻', 'Now')}
            </Button>
            <Button
              size="small"
              onClick={() => {
                const d = new Date();
                d.setUTCHours(2, 0, 0, 0);
                setEvaluateFromIso(d.toISOString());
              }}
            >
              02:00 UTC
            </Button>
            <Button
              size="small"
              onClick={() => {
                const d = new Date();
                d.setUTCHours(12, 0, 0, 0);
                setEvaluateFromIso(d.toISOString());
              }}
            >
              12:00 UTC
            </Button>
          </Space>
        </div>

        <Space.Compact style={{ width: '100%', marginBottom: 'var(--acf-space-3)' }}>
          <Input
            value={evaluateFromIso}
            onChange={(e) => setEvaluateFromIso(e.target.value)}
            placeholder="2026-12-27T02:00:00.000Z"
            style={{ fontFamily: 'var(--acf-font-family-mono)' }}
            data-testid="cron-gov-eval-timestamp-input"
          />
          <Button
            type="primary"
            loading={simLoading}
            disabled={Boolean(validationError)}
            onClick={() => void runSimulation()}
            data-testid="cron-gov-eval-timestamp-btn"
          >
            {bi('评估时间点', 'Evaluate Timestamp')}
          </Button>
        </Space.Compact>

        {simError ? (
          <StateError error={simError} onRetry={() => void runSimulation()} />
        ) : simResult ? (
          <div
            data-testid="cron-gov-eval-result"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: 'var(--acf-space-3)',
              padding: 'var(--acf-space-3)',
              borderRadius: 'var(--acf-radius-sm)',
              background: 'var(--acf-color-surface-raised)',
              border: '1px solid var(--acf-color-border)',
            }}
          >
            <div>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)', display: 'block' }}>
                {bi('窗口命中判定', 'Window Verdict')}
              </Text>
              {simResult.fromWithinActiveHours === null ? (
                <Tag color="default">
                  {bi('未启用窗口（全天放行）', 'No Window (Always Active)')}
                </Tag>
              ) : simResult.fromWithinActiveHours ? (
                <Tag color="success" icon={<CheckCircleOutlined />}>
                  {bi('处于活跃窗口内', 'Within Active Hours')}
                </Tag>
              ) : (
                <Tag color="warning">
                  {overflowPolicy === 'defer_to_next_open'
                    ? bi('静默期（顺延至下次开窗）', 'Quiet Hours (Deferred)')
                    : bi('静默期（跳过触发）', 'Quiet Hours (Skipped)')}
                </Tag>
              )}
              {simResult.isOvernightWindow ? (
                <Tag color="purple" style={{ marginTop: 4 }}>
                  {bi('跨午夜窗口', 'Overnight Wrap')}
                </Tag>
              ) : null}
            </div>
            <div>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)', display: 'block' }}>
                {bi('下次活跃窗口开启', 'Next Active Window Open')}
              </Text>
              <Text
                strong
                style={{
                  fontFamily: 'var(--acf-font-family-mono)',
                  fontSize: 'var(--acf-font-xs)',
                }}
              >
                {simResult.nextActiveWindowStartAt
                  ? formatDateTime(simResult.nextActiveWindowStartAt)
                  : '—'}
              </Text>
            </div>
            <div>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)', display: 'block' }}>
                {bi('累计静默跳过节拍', 'Skipped Quiet Ticks')}
              </Text>
              <Text strong>{simResult.totalSkippedByActiveHours}</Text>
            </div>
            <div>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)', display: 'block' }}>
                {bi('下次实际触发', 'Next Effective Fire')}
              </Text>
              <Text
                strong
                style={{
                  fontFamily: 'var(--acf-font-family-mono)',
                  fontSize: 'var(--acf-font-xs)',
                }}
              >
                {simResult.fires[0]
                  ? formatDateTime(simResult.fires[0].effectiveFireAt)
                  : '—'}
              </Text>
            </div>
          </div>
        ) : null}
      </div>
    </Space>
  );

  const renderFleetTab = () => (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 'var(--acf-space-2)',
        }}
      >
        <Space size={8}>
          <FireOutlined style={{ color: 'var(--acf-color-danger)' }} />
          <Text strong>
            {bi('全局 Cron 尖峰冲突与削峰模拟', 'Fleet Cron Clash & Spike Flattening')}
          </Text>
        </Space>
        <Space size={8}>
          <Select
            size="small"
            value={fleetWindowHours}
            onChange={(h) => {
              setFleetWindowHours(h);
              void loadFleetClashes(h);
            }}
            options={[
              { value: 24, label: bi('近 24 小时窗口', '24h Horizon') },
              { value: 72, label: bi('近 72 小时窗口', '72h Horizon') },
              { value: 168, label: bi('近 7 天窗口', '168h (7d) Horizon') },
            ]}
          />
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={fleetLoading}
            onClick={() => void loadFleetClashes(fleetWindowHours)}
          >
            {bi('刷新', 'Refresh')}
          </Button>
        </Space>
      </div>

      {fleetLoading ? (
        <div style={{ textAlign: 'center', padding: 'var(--acf-space-5)' }}>
          <Spin />
        </div>
      ) : fleetError ? (
        <StateError
          error={fleetError}
          onRetry={() => void loadFleetClashes(fleetWindowHours)}
        />
      ) : fleetReport ? (
        <Space orientation="vertical" size={14} style={{ width: '100%' }}>
          {/* Before vs After Spike Flattening Visual */}
          <div
            data-testid="cron-gov-fleet-flattening"
            style={{
              padding: 'var(--acf-space-4)',
              borderRadius: 'var(--acf-radius-md)',
              background: 'var(--acf-color-surface-raised)',
              border: '1px solid var(--acf-color-border)',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 'var(--acf-space-2)',
                marginBottom: 'var(--acf-space-3)',
              }}
            >
              <Text strong>
                {bi('整点雷群削峰效果对比', 'Thundering-Herd Peak Concurrency Comparison')}
              </Text>
              <Space size={6}>
                <Tag color="success">
                  {bi(
                    `峰值削减 -${fleetReport.peakReductionPercent}% (-${fleetReport.peakReductionCount})`,
                    `Peak Reduced -${fleetReport.peakReductionPercent}% (-${fleetReport.peakReductionCount})`,
                  )}
                </Tag>
                <Tag>
                  {bi(
                    `扫描 ${fleetReport.validCronJobs}/${fleetReport.totalJobsScanned} 个任务`,
                    `Scanned ${fleetReport.validCronJobs}/${fleetReport.totalJobsScanned} jobs`,
                  )}
                </Tag>
              </Space>
            </div>

            <Space orientation="vertical" size={8} style={{ width: '100%' }}>
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 'var(--acf-font-xs)',
                    marginBottom: 2,
                  }}
                >
                  <Text type="secondary">
                    {bi('错峰前并发峰值 (整点聚集)', 'Peak Before Stagger (Top-of-Hour Spike)')}
                  </Text>
                  <Text strong style={{ color: 'var(--acf-color-danger-text)' }}>
                    {fleetReport.peakConcurrencyBefore}
                  </Text>
                </div>
                <Progress
                  percent={Math.round(
                    (fleetReport.peakConcurrencyBefore / peakBarMax) * 100,
                  )}
                  status="exception"
                  showInfo={false}
                  size="small"
                />
              </div>
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 'var(--acf-font-xs)',
                    marginBottom: 2,
                  }}
                >
                  <Text type="secondary">
                    {bi('错峰后并发峰值 (确定性抖动平滑)', 'Peak After Deterministic Stagger')}
                  </Text>
                  <Text strong style={{ color: 'var(--acf-color-success-text)' }}>
                    {fleetReport.peakConcurrencyAfter}
                  </Text>
                </div>
                <Progress
                  percent={Math.round(
                    (fleetReport.peakConcurrencyAfter / peakBarMax) * 100,
                  )}
                  status="success"
                  showInfo={false}
                  size="small"
                />
              </div>
            </Space>

            <Divider style={{ margin: '12px 0' }} />

            <Space size={8} wrap>
              <Tag color="error">
                {bi('整点 (:00) 任务', 'Top-of-hour (:00)')}: {fleetReport.topOfHourJobCount}
              </Tag>
              <Tag color="warning">
                {bi('半点 (:30) 任务', 'Half-hour (:30)')}: {fleetReport.halfHourJobCount}
              </Tag>
              <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                {bi('分析时间', 'Analyzed')}: {formatDateTime(fleetReport.analyzedAt)}
              </Text>
            </Space>
          </div>

          {fleetReport.peakClusters.length > 0 ? (
            <div>
              <Text
                strong
                style={{
                  display: 'block',
                  marginBottom: 'var(--acf-space-2)',
                  fontSize: 'var(--acf-font-sm)',
                }}
              >
                {bi('高并发分钟簇', 'Hotspot Minute Clusters')}
              </Text>
              <Space wrap size={8}>
                {fleetReport.peakClusters.map((cluster: PeakMinuteCluster) => (
                  <Tooltip
                    key={`${cluster.category}-${cluster.minute}`}
                    title={
                      cluster.peakSlotAt
                        ? `${bi('最高峰值槽位', 'Peak Slot')}: ${formatDateTime(cluster.peakSlotAt)}`
                        : undefined
                    }
                  >
                    <Tag color={clusterCategoryTagColor(cluster.category)}>
                      :{String(cluster.minute).padStart(2, '0')} ·{' '}
                      {bi(
                        `${cluster.jobCount} 任务 / 峰值 ${cluster.peakConcurrent}`,
                        `${cluster.jobCount} jobs / peak ${cluster.peakConcurrent}`,
                      )}
                    </Tag>
                  </Tooltip>
                ))}
              </Space>
            </div>
          ) : null}

          <Table<JobStaggerRecommendation>
            size="small"
            pagination={{ pageSize: 6, hideOnSinglePage: true }}
            rowKey={(row) => `${row.source ?? 'task'}-${row.jobId}`}
            columns={recommendationColumns}
            dataSource={fleetReport.recommendations}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={bi(
                    '当前所有 Cron 调度分布均匀，无雷群冲突建议',
                    'No thundering-herd cron clashes detected across fleet',
                  )}
                />
              ),
            }}
          />
        </Space>
      ) : null}
    </Space>
  );

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="large"
      destroyOnHidden
      data-testid="cron-governance-drawer"
      title={
        <Space size={8}>
          <DashboardOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>
            {bi(
              'Cron 调度治理与防雷群错峰工作台',
              'Cron Governance & Anti-Thundering-Herd Drawer',
            )}
          </span>
        </Space>
      }
      extra={
        onApplyPolicy ? (
          <Button
            type="primary"
            disabled={Boolean(validationError)}
            onClick={handleApply}
            data-testid="cron-gov-apply-btn"
          >
            {bi('应用治理策略', 'Apply Policy')}
          </Button>
        ) : null
      }
    >
      <Tabs
        activeKey={activeTab}
        onChange={(k) =>
          setActiveTab(k as 'stagger' | 'activeHours' | 'fleet')
        }
        items={[
          {
            key: 'stagger',
            label: bi('错峰计算器 & 触发预览', 'Stagger Calculator & Preview'),
            children: renderStaggerTab(),
          },
          {
            key: 'activeHours',
            label: bi('活跃时段窗口 & 评估器', 'Active Hours & Evaluator'),
            children: renderActiveHoursTab(),
          },
          {
            key: 'fleet',
            label: bi(
              `全局雷群冲突${fleetReport ? ` (${fleetReport.recommendations.length})` : ''}`,
              `Fleet Clashes${fleetReport ? ` (${fleetReport.recommendations.length})` : ''}`,
            ),
            children: renderFleetTab(),
          },
        ]}
      />
    </Drawer>
  );
}

export default CronGovernanceDrawer;
