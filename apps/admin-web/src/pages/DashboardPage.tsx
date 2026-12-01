import { useState } from 'react';
import { Alert, Button, Segmented, Tooltip } from 'antd';
import {
  CheckCircleOutlined,
  ProjectOutlined,
  ReloadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useNavigate, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { SchedulerMetricsResponse } from '../api/metrics';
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
import NorthStarCard from '../components/dashboard/NorthStarCard';
import RecentExecutionsTimeline from '../components/dashboard/RecentExecutionsTimeline';
import { buildTrendSeries } from '../utils/trendSeries';
import {
  buildExecutionsHref, buildTasksHref, SUMMARY_WINDOW_DAYS,
} from '../components/dashboard/dashboardLinks';
import { useOnboardingGuide } from '../hooks/useOnboardingGuide';
import { useMetricsStream, useMetricsStreamDegraded, type MetricsStreamStatus } from '../hooks/useMetricsStream';
import { useProjectFilter } from '../hooks/useProjectFilter';
import { isAdminUser, useAuthStore } from '../store/auth';
import '../i18n';
import '../styles/dashboard-v2.css';
import '../styles/console-v5.css';
import '../styles/dashboard-panels-v5.css';
import '../styles/dashboard-v5.css';

/** 页头项目口径 chip：只读，不作为筛选器本体（筛选在项目切换器里完成）。 */
function ScopeChip({ isScoped }: { isScoped: boolean }) {
  const { t } = useTranslation();
  return (
    <span
      className="cx-chip dash5-scope-chip"
      data-testid="scope-group-project"
      title={t('dashboard.scope.groupProject.desc')}
    >
      <ProjectOutlined />
      <span className="dash5-chip-label">{t('console.scope.label')}</span>
      <span className="dash5-chip-sep" aria-hidden>·</span>
      <span className="dash5-chip-value" data-testid="scope-badge-project">
        {isScoped ? t('projectCtx.scopedScope') : t('projectCtx.all')}
      </span>
      <span className="dash-v2-sr-only">{t('dashboard.scope.groupProject.title')}</span>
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
      <span className="cx-chip dash5-stream-chip" data-testid="metrics-stream-status">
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

export default function DashboardPage() {
  const nav = useNavigate();
  const { t } = useTranslation();
  const [trendDays, setTrendDays] = useState<number>(7);
  const isDark = useThemeStore(selectResolvedTheme) === 'dark';
  const isAdmin = isAdminUser(useAuthStore(s => s.user));

  const { backendProjectId, isScoped } = useProjectFilter();

  const streamStatus = useMetricsStream();
  const streamDegraded = useMetricsStreamDegraded();

  const { data: summary, isLoading: summaryLoading, refetch: refetchSummary, error: summaryError } = useMetricsSummary(backendProjectId);
  const { data: globalSummary, refetch: refetchGlobalSummary } = useMetricsSummary();
  const { data: trend, isLoading: trendLoading, refetch: refetchTrend, error: trendError } = useMetricsTrend(trendDays, backendProjectId);
  const { data: sparkTrend } = useMetricsTrend(7, backendProjectId);
  const { data: executorStats, isLoading: execLoading, refetch: refetchExecutors, error: execError } = useExecutorStats();
  const { data: failures, isLoading: failLoading, refetch: refetchFailures, error: failError } = useRecentFailures(backendProjectId);
  const { data: schedulerMetrics, error: schedMetricsError, refetch: refetchSchedMetrics } = useSchedulerMetrics();
  const { data: schedulerStats, error: schedStatsError, refetch: refetchSchedStats } = useSchedulerStats();
  const {
    data: recentExecutions,
    isLoading: recentLoading,
    error: recentError,
    refetch: refetchRecent,
  } = useExecutionsList({ page: 1, pageSize: 8, projectId: backendProjectId });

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

  // 最近执行读失败只在自己的分区显示「状态暂不可用」，不伪造 0，也不整页盖错误块。
  const dashboardError = [summaryError, trendError, execError, failError, schedMetricsError, schedStatsError].find(Boolean);

  const refetchAll = () => {
    void refetchSummary(); void refetchGlobalSummary(); void refetchTrend(); void refetchExecutors();
    void refetchFailures(); void refetchSchedMetrics(); void refetchSchedStats(); void refetchRecent();
  };

  const executionsHref = (status?: string, windowDays?: number) =>
    buildExecutionsHref({ status, projectId: backendProjectId, windowDays });

  const trendData = buildTrendSeries(trend, trendDays);
  const latestRate = [...trendData].reverse().find(point => point.rate != null)?.rate ?? null;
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
      summaryError={summaryError}
      schedulerStats={schedulerStats}
      sparkTrend={sparkTrend}
      globalSummary={g}
    />
  );

  // 区2 左：执行趋势（时间范围 Segmented 收进卡头，页头只留范围口径 chip）。
  const trendSection = (
    <section className="cx-card cx-col-8 dash5-trend">
      <div className="cx-card-head">
        <div>
          <h2 className="cx-card-title">{t('dashboard.trend')}</h2>
        </div>
        <div className="cx-card-tools dash5-trend-tools">
          <span className="dash5-rate-summary">
            <span>{t('dashboard.trend.rate')}</span>
            <b>{latestRate == null ? '—' : `${latestRate}%`}</b>
          </span>
          <Segmented
            size="small"
            value={trendDays}
            onChange={value => setTrendDays(Number(value))}
            options={[
              { label: t('dashboard.trend.7d'), value: 7 },
              { label: t('dashboard.trend.14d'), value: 14 },
              { label: t('dashboard.trend.30d'), value: 30 },
            ]}
          />
        </div>
      </div>
      <div className="cx-card-body dash5-trend-body">
        {trendLoading && !trend ? (
          <PageSkeleton variant="table" rows={3} />
        ) : (
          <>
            <TrendChart trendData={trendData} isDark={isDark} t={t} readFailed={!!trendError} />
            <Tooltip title={t('dashboard.trend.rateHint')}>
              <p className="dash5-foot" title={t('dashboard.trend.rateHint')}>
                {t('dashboard.trend.rateHint')}
              </p>
            </Tooltip>
          </>
        )}
      </div>
    </section>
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
          title={t('nav.group.execution')}
          description={t('dashboard.description')}
          extra={
            <>
              <ScopeChip isScoped={isScoped} />
              <SchedulerChip stats={schedulerStats} error={schedStatsError} />
              {streamDegraded && !dashboardError ? (
                <Tooltip title={t('dashboard.stream.degradedTooltip')}>
                  <span className="cx-pill cx-pill--warning" data-testid="metrics-stream-degraded">
                    {t('dashboard.stream.degraded')}
                  </span>
                </Tooltip>
              ) : null}
              <Button icon={<ReloadOutlined />} size="small" onClick={refetchAll}>
                {t('dashboard.refresh')}
              </Button>
              <StreamChip status={streamStatus} />
            </>
          }
        />
      </div>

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
    </div>
  );
}
