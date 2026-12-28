import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Segmented, Tooltip } from 'antd';
import {
  CheckCircleOutlined,
  FileDoneOutlined,
  ReloadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useNavigate, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { DailyTrend, SchedulerMetricsResponse } from '../api/metrics';
import {
  useMetricsSummary,
  useMetricsTrend,
  useExecutorStats,
  useRecentFailures,
  useSchedulerMetrics,
  useSchedulerStats,
  useExecutionsList,
} from '../api/queries';
import { SEMANTIC_COLORS } from '../theme/tokens';
import { useThemeStore, selectResolvedTheme } from '../theme/store';
import PageHeader from '../components/PageHeader';
import PageSkeleton from '../components/PageSkeleton';
import StateError from '../components/StateError';
import KpiRow from '../components/dashboard/KpiRow';
import TrendChart from '../components/dashboard/TrendChart';
import ActionCenterSection from '../components/dashboard/ActionCenterSection';
import DashboardCockpitSection from '../components/dashboard/DashboardCockpitSection';
// 分析区三卡外提（本页按最长函数体计量，页内 const xSection 片段一行都不减）
import DashboardAnalysisGrid from '../components/dashboard/sections/DashboardAnalysisGrid';
import DashboardQuickLinks from '../components/dashboard/sections/DashboardQuickLinks';
import OpsBriefingQuickBanner from '../components/dashboard/OpsBriefingQuickBanner';
import NorthStarCard from '../components/dashboard/NorthStarCard';

const ShiftHandoverDrawer = lazy(() => import('../components/handover/ShiftHandoverDrawer'));
import RecentExecutionsTimeline from '../components/dashboard/RecentExecutionsTimeline';
import { buildTrendSeries } from '../utils/trendSeries';
import {
  buildExecutionsHref, buildTasksHref, SUMMARY_WINDOW_DAYS,
} from '../components/dashboard/dashboardLinks';
import { useOnboardingGuide } from '../hooks/useOnboardingGuide';
import { useLazyMount } from '../hooks/useLazyMount';
import { useReducedMotion } from '../components/feedback/useReducedMotion';
import { useMetricsStream, useMetricsStreamDegraded, type MetricsStreamStatus } from '../hooks/useMetricsStream';
import { useProjectFilter } from '../hooks/useProjectFilter';
import { isAdminUser, useAuthStore } from '../store/auth';
import '../i18n';
import '../styles/console-v5.css';
import '../styles/dashboard-panels-v5.css';
import '../styles/dashboard-v5.css';

/**
 * F7-d（web-perf.md，P1）：Dashboard 同端点双份轮询的收敛。原状是 9 个 useQuery
 * 里有两组「同端点、只差参数/queryKey」的观测者，SSE 断流后各自 30s 轮询同刻齐发。
 *
 * ① 全局 summary（`/metrics/summary`，裸键）与随项目 summary（同端点 + projectId）
 *    改成「仅在未按项目筛选时启用」：`enabled: !backendProjectId`。用 `enabled` 而
 *    不是 `refetchInterval: false`——后者只停轮询，**首取照发**，同一端点照旧双发。
 *    未筛选时两个 key 本就是同一个 queryKey，天然合并为 1 发。
 * ② sparkline（`/metrics/trend?days=7`）与主趋势在 `trendDays===7`（默认视图）时
 *    同窗同 key，此时关掉独立的 sparkline 观测者并为 7 天档直接复用 `trend`；
 *    只有切到 14/30 天，两窗不同才各发一路（合法，不是重复）。
 * ③ 关掉①不丢指标：后端 `getSummary` 的 `totalExecutors/onlineExecutors` 本就是
 *    **机队全局口径**（`executorRepo.count()` 不带 projectId），与常挂的
 *    `GET /metrics/executors` 读同一张表、同一 `status` 判定 ⇒ 从后者派生同口径的
 *    两个数字，零新增请求（见 `deriveFleetCounts`）。
 * ④ `refetch()` **绕过** `enabled`（实测仍打网络），所以页头「刷新」必须在同一
 *    门控下跳过全局 summary，否则 scoped 用户每点一次就复活一次重复请求。
 */


/** 与 `GET /metrics/executors` 的行形状的最小交集（只取判定所需两字段）。 */
interface FleetRow {
  status?: string | null;
}

/**
 * F7-d：从常挂的全局执行器清单派生「在线执行器 / 执行器总数」。
 *
 * 口径与后端 `metrics.service.getSummary` 严格一致——那边就是
 * `executorRepo.count()` 与 `executorRepo.count({ where: { status: ONLINE } })`，
 * 即「全部行数」与「status === 'online' 的行数」（`ExecutorStatus.ONLINE = 'online'`）。
 * 这里对同一端点返回的同一批行做等价计数，所以两个数字同源可信。
 *
 * 返回 `null` 表示**无从判断**（既没有清单也没有全局 summary）：调用方据此保留
 * `undefined`，让 KpiRow 走既有 `—` 空态——不是读失败，而是没有数据源。
 */
function deriveFleetCounts(
  rows: FleetRow[] | undefined,
  fallback: { onlineExecutors?: number; totalExecutors?: number } | undefined,
): { onlineExecutors?: number; totalExecutors?: number } | null {
  if (Array.isArray(rows)) {
    return {
      totalExecutors: rows.length,
      onlineExecutors: rows.filter(r => r?.status === 'online').length,
    };
  }
  // 清单尚未到达（首次加载中/读失败）：回落到全局 summary 的既有字段。
  if (fallback?.onlineExecutors != null || fallback?.totalExecutors != null) {
    return {
      onlineExecutors: fallback.onlineExecutors,
      totalExecutors: fallback.totalExecutors,
    };
  }
  return null;
}

/**
 * 页头范围去重（审计 AW-08 / S2）：项目范围只在全局顶栏的项目选择器出现一次，
 * 页头不再渲染只读「项目范围」chip。保留既有 `scope-group-project` /
 * `scope-badge-project` 契约锚点（sr-only，不占视觉空间、不引第二个控件）。
 */
function ScopeAnchors({ isScoped }: { isScoped: boolean }) {
  const { t } = useTranslation();
  return (
    <span
      className="dash-v2-sr-only"
      data-testid="scope-group-project"
      title={t('dashboard.scope.groupProject.desc')}
    >
      {t('dashboard.scope.groupProject.title')}
      {' · '}
      <span data-testid="scope-badge-project">
        {isScoped ? t('projectCtx.scopedScope') : t('projectCtx.all')}
      </span>
    </span>
  );
}

/** 调度器健康 chip：读失败 → 「未知（读取失败）」，绝不伪装成健康。 */
function SchedulerChip({
  stats,
  error,
}: {
  stats?: { healthy: boolean; totalScheduledTasks: number };
  error: unknown;
}) {
  const { t } = useTranslation();
  if (!stats && !error) return null;
  const healthy = !error && stats?.healthy === true;
  return (
    <Tooltip title={t('dashboard.kpi.scheduledHint')}>
      <span className="cx-chip dash5-sched-chip" data-testid="dashboard-scheduler-health">
        {healthy ? <CheckCircleOutlined /> : <WarningOutlined />}
        {error
          ? t('dashboard.schedulerUnknown')
          : t('dashboard.scheduler', {
              state: t(stats?.healthy ? 'dashboard.scheduler.healthy' : 'dashboard.scheduler.unhealthy'),
              count: stats?.totalScheduledTasks ?? '—',
            })}
      </span>
    </Tooltip>
  );
}

/** SSE 状态 chip：颜色仍由 streamStatusBadge 单一事实源给出。 */
function StreamChip({ status }: { status: MetricsStreamStatus }) {
  const { t } = useTranslation();
  const badge = streamStatusBadge(status);
  return (
    <Tooltip title={t('dashboard.stream.tooltip', { status: t(badge.labelKey) })}>
      <span
        className="cx-chip dash5-stream-chip"
        data-testid="metrics-stream-status"
        // A11Y-ASYNC-02：SSE 断线→重连→恢复是异步状态变化；此前 chip 只是
        // 一处纯视觉文案，读屏用户听不到「重连中」。role=status + polite
        // 让状态变化被播报且不打断当前操作（文案本身可见，不新增 locale 键）。
        role="status"
        aria-live="polite"
      >
        <span
          className={`cx-dot${status === 'live' ? ' cx-dot--live' : ''}`}
          style={{ background: badge.color }}
          aria-hidden
        />
        {t(badge.labelKey)}
      </span>
    </Tooltip>
  );
}

export function streamStatusBadge(status: MetricsStreamStatus): { color: string; labelKey: string } {
  switch (status) {
    case 'live':
      return { color: SEMANTIC_COLORS.success, labelKey: 'dashboard.stream.live' };
    case 'reconnecting':
      return { color: SEMANTIC_COLORS.warning, labelKey: 'dashboard.stream.reconnecting' };
    default:
      return { color: SEMANTIC_COLORS.neutral, labelKey: 'dashboard.stream.connecting' };
  }
}

/**
 * 执行趋势卡片：切换 7d/14d/30d 时保留上一次数据并做柔和透明度降暗，
 * 同时固定最小高度（296px = 260px 图表 + 脚注），消除骨架切换造成的纵向跳动（CLS）。
 */
const DashboardTrendCard = memo(function DashboardTrendCard({
  trendDays,
  onChangeDays,
  trendData,
  latestRate,
  isInitialLoading,
  isSwitching,
  isDark,
  readFailed,
  reducedMotion,
}: {
  trendDays: number;
  onChangeDays: (days: number) => void;
  trendData: ReturnType<typeof buildTrendSeries>;
  latestRate: ReturnType<typeof buildTrendSeries>[number] | undefined;
  isInitialLoading: boolean;
  isSwitching: boolean;
  isDark: boolean;
  readFailed: boolean;
  reducedMotion: boolean;
}) {
  const { t } = useTranslation();
  return (
    <section className="cx-card cx-col-8 dash5-trend">
      <div className="cx-card-head">
        <div>
          <h2 className="cx-card-title">{t('dashboard.trend')}</h2>
        </div>
        <div className="cx-card-tools dash5-trend-tools">
          <Segmented
            aria-label={t('dashboard.trend')}
            value={trendDays}
            onChange={value => onChangeDays(Number(value))}
            options={[
              { label: t('dashboard.trend.7d'), value: 7 },
              { label: t('dashboard.trend.14d'), value: 14 },
              { label: t('dashboard.trend.30d'), value: 30 },
            ]}
          />
        </div>
      </div>
      <div
        className="cx-card-body dash5-trend-body"
        aria-busy={isInitialLoading || isSwitching || undefined}
        data-trend-switching={isSwitching ? 'true' : 'false'}
        style={{ minHeight: 296 }}
      >
        {isInitialLoading ? (
          <PageSkeleton variant="table" rows={3} />
        ) : (
          <div
            style={{
              opacity: isSwitching ? 0.55 : 1,
              transition: reducedMotion
                ? 'none'
                : 'opacity var(--acf-motion-fast, 165ms) var(--acf-ease-standard, cubic-bezier(0.22, 1, 0.36, 1))',
            }}
          >
            <TrendChart trendData={trendData} isDark={isDark} t={t} readFailed={readFailed} />
            <div className="dash5-trend-foot">
              <span className="dash5-rate-summary" data-testid="dashboard-trend-rate">
                <span>{latestRate && `${latestRate.date} `}{t('dashboard.trend.rate')}</span>
                <b>{latestRate == null ? '—' : `${latestRate.rate}%`}</b>
              </span>
              <p className="dash5-foot">{t('dashboard.trend.rateHint')}</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
});

/** 7d/14d/30d 切窗时保留同项目上一帧趋势样本，避免退回骨架导致容器高度跳动。 */
function useStableTrendData(
  trend: DailyTrend[] | undefined,
  trendDays: number,
  backendProjectId: string | undefined,
  trendFetching: boolean,
  trendError: unknown,
) {
  const lastTrendRef = useRef<{ projectId?: string; days: number; data: DailyTrend[] } | null>(null);
  if (trend !== undefined) {
    lastTrendRef.current = { projectId: backendProjectId, days: trendDays, data: trend };
  }
  const keepPrev =
    trend === undefined &&
    trendFetching &&
    !trendError &&
    lastTrendRef.current !== null &&
    lastTrendRef.current.projectId === backendProjectId;
  const effectiveTrend = keepPrev ? lastTrendRef.current!.data : trend;
  const effectiveDays = keepPrev ? lastTrendRef.current!.days : trendDays;
  const trendData = useMemo(
    () => buildTrendSeries(effectiveTrend, effectiveDays),
    [effectiveTrend, effectiveDays],
  );
  const latestRate = useMemo(
    () => trendError ? undefined : [...trendData].reverse().find(point => point.rate != null),
    [trendData, trendError],
  );
  const isSwitching = keepPrev || (trendFetching && trend !== undefined);
  return { effectiveTrend, trendData, latestRate, isSwitching };
}

export default function DashboardPage() {
  const nav = useNavigate();
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const [trendDays, setTrendDays] = useState<number>(7);
  const [handoverOpen, setHandoverOpen] = useState(false);
  const handoverMounted = useLazyMount(handoverOpen);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const reducedMotion = useReducedMotion();
  const isDark = useThemeStore(selectResolvedTheme) === 'dark';
  const isAdmin = isAdminUser(useAuthStore(s => s.user));

  const { backendProjectId, isScoped } = useProjectFilter();

  const streamStatus = useMetricsStream();
  const streamDegraded = useMetricsStreamDegraded();

  const { data: summary, isLoading: summaryLoading, isFetching: summaryFetching, refetch: refetchSummary, error: summaryError } = useMetricsSummary(backendProjectId);
  // F7-d①：仅在未按项目筛选时启用（理由见文件头 F7-d 注）
  const { data: globalSummary, isFetching: globalSummaryFetching, refetch: refetchGlobalSummary } = useMetricsSummary(undefined, { enabled: !backendProjectId });
  const { data: trend, isLoading: trendLoading, isFetching: trendFetching, refetch: refetchTrend, error: trendError } = useMetricsTrend(trendDays, backendProjectId);
  const sparkWindowIsMain = trendDays === 7; // F7-d②：7 天档主图与 sparkline 同 key
  const { data: independentSparkTrend } = useMetricsTrend(7, backendProjectId, { enabled: !sparkWindowIsMain });
  const sparkTrend = sparkWindowIsMain ? trend : independentSparkTrend;
  const { data: executorStats, isLoading: execLoading, isFetching: execFetching, refetch: refetchExecutors, error: execError } = useExecutorStats();
  const { data: failures, isLoading: failLoading, isFetching: failFetching, refetch: refetchFailures, error: failError } = useRecentFailures(backendProjectId);
  const { data: schedulerMetrics, error: schedMetricsError, refetch: refetchSchedMetrics } = useSchedulerMetrics();
  const { data: schedulerStats, error: schedStatsError, refetch: refetchSchedStats } = useSchedulerStats();
  const { data: recentExecutions, isLoading: recentLoading, error: recentError, refetch: refetchRecent } = useExecutionsList({ page: 1, pageSize: 8, projectId: backendProjectId });

  interface DashboardSummary {
    successRate?: number;
    avgDurationMs?: number;
    todayRuns?: number;
    totalTasks?: number;
    onlineExecutors?: number;
    totalExecutors?: number;
    executions?: { total?: number; running?: number; success?: number; failed?: number };
  }
  const s = summary as unknown as DashboardSummary | undefined;
  const g = globalSummary as unknown as DashboardSummary | undefined;

  const gForKpi = useMemo(() => {
    const fleetCounts = deriveFleetCounts(executorStats, g); // F7-d③：理由见 deriveFleetCounts 头注
    return fleetCounts ? ({ ...g, ...fleetCounts } as DashboardSummary) : g;
  }, [executorStats, g]);

  // 最近执行读失败只在自己的分区显示「状态暂不可用」，不伪造 0，也不整页盖错误块。
  const dashboardError = [summaryError, trendError, execError, failError, schedMetricsError, schedStatsError].find(Boolean);

  const isRefreshing = manualRefreshing || Boolean(s && (summaryFetching || (!backendProjectId && globalSummaryFetching) || execFetching || failFetching));

  const refetchAll = () => {
    setManualRefreshing(true);
    const jobs: Promise<unknown>[] = [
      refetchSummary(), refetchTrend(), refetchExecutors(),
      refetchFailures(), refetchSchedMetrics(), refetchSchedStats(), refetchRecent(),
    ];
    // F7-d④：refetch() 绕过 enabled（实测仍打网络），故刷新按钮须在同一门控下跳过。
    if (!backendProjectId) jobs.push(refetchGlobalSummary());
    void Promise.allSettled(jobs).finally(() => { if (mountedRef.current) setManualRefreshing(false); });
  };

  const executionsHref = (status?: string, windowDays?: number) =>
    buildExecutionsHref({ status, projectId: backendProjectId, windowDays });

  const { effectiveTrend, trendData, latestRate, isSwitching: isTrendSwitching } = useStableTrendData(
    trend, trendDays, backendProjectId, trendFetching, trendError,
  );
  const schedMetrics = schedulerMetrics as SchedulerMetricsResponse | undefined;

  // 起步引导：从大卡收成快捷入口里的一行紧凑 CTA；状态机与 localStorage 语义不变。
  const guide = useOnboardingGuide(
    s?.totalTasks == null
      ? undefined
      : {
        taskCount: s.totalTasks,
        executionCount: s?.executions?.total ?? 0,
        successCount: s?.executions?.success ?? 0,
      },
  );
  const guideActive = guide.step != null && guide.step !== 'completed' && !guide.dismissed;
  const guideCta = guide.step === 'welcome'
    ? { label: t('dashGuide.createFirst'), hint: t('dashGuide.subtitle'), go: () => nav(isAdmin ? '/tasks/new' : '/workbench'), testId: 'dashboard-empty-guide-create' }
    : guide.step === 'taskCreated'
      ? { label: t('onboarding.taskCreated.cta'), hint: t('onboarding.taskCreated.subtitle'), go: () => nav(buildTasksHref(backendProjectId)), testId: 'onboarding-guide-cta' }
      : { label: t('onboarding.firstRun.cta'), hint: t('onboarding.firstRun.subtitle'), go: () => nav(executionsHref()), testId: 'onboarding-guide-cta' };

  // 区1：四张等宽 KPI 卡。
  const kpiRow = (
    <KpiRow
      summary={s}
      summaryLoading={summaryLoading}
      runningHref={executionsHref('running')}
      summaryError={summaryError}
      schedulerStats={schedulerStats}
      sparkTrend={sparkTrend}
      globalSummary={gForKpi}
    />
  );

  // 区2 左：执行趋势（时间范围 Segmented 收进卡头；切换窗口保持容器高度稳定 + 柔和降暗）。
  const trendSection = (
    <DashboardTrendCard
      trendDays={trendDays}
      onChangeDays={setTrendDays}
      trendData={trendData}
      latestRate={latestRate}
      isInitialLoading={trendLoading && !effectiveTrend}
      isSwitching={isTrendSwitching}
      isDark={isDark}
      readFailed={!!trendError}
      reducedMotion={reducedMotion}
    />
  );

  // 区2 右：行动中心。CTA 在卡头，列表行由 ActionCenterSection 输出。
  const actionSection = (
    <section
      className="cx-card cx-col-4"
      data-testid="dashboard-attention"
      aria-label={t('dashboard.attention.title')}
    >
      <div className="cx-card-head">
        <div>
          <h2 className="cx-card-title">{t('dashboard.attention.title')}</h2>
          <p className="cx-card-sub">{t('console.dash.flowHint')}</p>
        </div>
        <div className="cx-card-tools">
          <Button
            type="primary"
            size="small"
            data-testid="dashboard-workbench-cta"
            onClick={() => nav('/workbench')}
          >
            {t('dashboard.openWorkbench')}
          </Button>
        </div>
      </div>
      <div className="cx-card-body cx-card-body--flush">
        <ActionCenterSection
          running={s?.executions?.running}
          failed={s?.executions?.failed}
          runningHref={executionsHref('running')}
          failedHref={executionsHref('failed,timeout', SUMMARY_WINDOW_DAYS)}
          readFailed={Boolean(summaryError || failError)}
          onRetry={refetchAll}
        />
      </div>
    </section>
  );

  // 区3：老板北极星（仅 ADMIN；页面直接 import + 渲染，健康检查脚本按此识别）。
  const northStarSection = isAdmin ? (
    <div className="cx-grid dash5-northstar-row">
      <section className="cx-card cx-col-12 dash5-northstar">
        <div className="cx-card-body">
          <NorthStarCard />
        </div>
      </section>
    </div>
  ) : null;

  // 区5 左：最近执行紧凑表格；完整列表出口在卡头。
  const timelineSection = (
    <section className="cx-card cx-col-8" aria-label={t('taskList.lastRunAll')}>
      <div className="cx-card-head">
        <div>
          <h2 className="cx-card-title">{t('taskList.lastRunAll')}</h2>
        </div>
        <div className="cx-card-tools">
          <Link className="cx-link" to={executionsHref()}>{t('palette.viewFullList')}</Link>
        </div>
      </div>
      <div className="cx-card-body cx-card-body--flush">
        <RecentExecutionsTimeline
          executions={recentExecutions?.items}
          loading={recentLoading}
          error={recentError}
          onRetry={() => void refetchRecent()}
          onOpenExecution={(id, taskId) => nav(`/tasks/${taskId}/executions/${id}`)}
        />
      </div>
    </section>
  );

  return (
    <div className="cx-page dash5-page" data-testid="dashboard-page-canvas">
      <div className="cx-page-head">
        <PageHeader
          title={t('nav.dashboard')}
          description={t('dashboard.description')}
          extra={
            <>
              <ScopeAnchors isScoped={isScoped} />
              <span className="dash5-health">
                <SchedulerChip stats={schedulerStats} error={schedStatsError} />
                <StreamChip status={streamStatus} />
              </span>
              {streamDegraded && !dashboardError ? (
                <Tooltip title={t('dashboard.stream.degradedTooltip')}>
                  <span className="cx-pill cx-pill--warning" data-testid="metrics-stream-degraded">
                    {t('dashboard.stream.degraded')}
                  </span>
                </Tooltip>
              ) : null}
              <span className="dash5-actions">
                <Button icon={<ReloadOutlined />} loading={isRefreshing} onClick={refetchAll}>
                  {t('dashboard.refresh')}
                </Button>
                {isAdmin ? (
                  <Button
                    icon={<FileDoneOutlined />}
                    data-testid="dashboard-shift-handover-btn"
                    onClick={() => setHandoverOpen(true)}
                  >
                    {isEn ? 'Handover' : '值班交接'}
                  </Button>
                ) : null}
              </span>
            </>
          }
        />
      </div>

      <OpsBriefingQuickBanner />

      {dashboardError ? (
        <Alert
          type="error"
          showIcon
          data-testid="dashboard-aggregate-error"
          title={<StateError error={dashboardError} title={t('dashboard.error.title')} onRetry={refetchAll} />}
        />
      ) : null}

      <DashboardCockpitSection
        kpi={kpiRow}
        main={<div className="cx-grid dash5-main">{trendSection}{actionSection}</div>}
        northStar={northStarSection}
        analysis={
          <DashboardAnalysisGrid
            failures={failures}
            failLoading={failLoading}
            failError={failError}
            onOpenTask={(id) => nav(`/tasks/${id}`)}
            executorStats={executorStats}
            execLoading={execLoading}
            execError={execError}
            onOpenExecutor={(id) => nav(`/executors/${id}`)}
            schedMetrics={schedMetrics}
            schedMetricsError={schedMetricsError}
            allHref={executionsHref()}
            failedHref={executionsHref('failed,timeout', SUMMARY_WINDOW_DAYS)}
          />
        }
        tail={
          <div className="cx-grid dash5-tail">
            {timelineSection}
            <DashboardQuickLinks
              tasksHref={buildTasksHref(backendProjectId)}
              executionsHref={executionsHref()}
              guideActive={guideActive}
              guideCta={guideCta}
              onDismissGuide={guide.dismiss}
            />
          </div>
        }
      />
      {handoverMounted ? (
        <Suspense fallback={null}>
          <ShiftHandoverDrawer open={handoverOpen} onClose={() => setHandoverOpen(false)} />
        </Suspense>
      ) : null}
    </div>
  );
}
