/**
 * 区1 KPI 行：前两张带日趋势，后两张是可下钻的实时快照。
 *
 * 数据诚实性口径不变：
 *   · summary 读失败 ⇒ 所有派生值显示 `—`（不画 0%）；
 *   · successRate === 0 且读到 ⇒ 照常显示 0%（控制组不被吞）。
 *
 * 视觉：`.cx-grid` 内 4 × `.cx-kpi.cx-col-3`；前 3 张挂 `ui09-kpi-stat`
 * （UI-09 窄屏降字号钉子），第 4 张「在线执行器」是全局口径，不挂该锚点。
 * 旧版的 96.4% 圆环与重复数字已移除；成功率只出现一次，口径写在脚注。
 */
import { memo, useCallback, useMemo } from 'react';
import {
  CheckCircleOutlined, ClockCircleOutlined, GlobalOutlined, RightOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { groupDigits } from '../../utils/number-format';
import { buildTrendSeries } from '../../utils/trendSeries';
import type { DailyTrend } from '../../api/metrics';
import { CHART_COLORS } from '../../theme/tokens';
import { AnimatedMetricNumber, LiveStatusPulse } from '../ux';
import KpiSparkline from './KpiSparkline';
import PageSkeleton from '../PageSkeleton';
import '../../i18n';

/** 跨页共享缓存的快照可能缺字段，这里只取最小面。 */
export interface KpiSummary {
  successRate?: number;
  todayRuns?: number;
  totalTasks?: number;
  totalExecutors?: number;
  onlineExecutors?: number;
  executions?: { total?: number; running?: number; success?: number; failed?: number };
}

export interface KpiRowProps {
  summary: KpiSummary | undefined;
  summaryLoading: boolean;
  summaryError: unknown;
  runningHref: string;
  schedulerStats?: { totalScheduledTasks: number } | undefined;
  /** 7 天趋势（父页面已请求，queryKey 与主趋势图共用，无新增请求）。 */
  sparkTrend: DailyTrend[] | undefined;
  /** 全局 summary：只供「在线执行器」这一个全局口径数字使用，不注入项目口径。 */
  globalSummary?: KpiSummary;
}

/** 读失败统一占位（不是 0，也不是空字符串）。 */
const UNKNOWN = '—';

/** 千分位固定 en-US：与 antd Statistic 的默认分组符保持一致，避免随界面语言漂移。 */
function formatCount(value: number | null | undefined): string {
  return value == null ? UNKNOWN : groupDigits(value);
}

const formatMetricInt = (value: number): string => groupDigits(Math.round(value));
const formatMetricPercent = (value: number): string => `${Math.round(value * 10) / 10}%`;

const KpiRow = memo(function KpiRow({
  summary, summaryLoading, summaryError, sparkTrend, globalSummary, schedulerStats, runningHref,
}: KpiRowProps) {
  const { t } = useTranslation();
  const s = summary;
  const readFailed = Boolean(summaryError);

  const totalExec = s?.executions?.total ?? 0;
  const todayRuns = s?.todayRuns ?? totalExec;
  const runningCount = s?.executions?.running ?? 0;
  const execSuccess = s?.executions?.success ?? 0;
  const execFailed = s?.executions?.failed ?? 0;
  const successRate = s?.successRate;
  // 后端 successRate 已是百分数（91.7 = 91.7%），只做一位小数收口。
  const successPercent = successRate == null ? null : Math.round(successRate * 10) / 10;
  const online = globalSummary?.onlineExecutors;
  const totalExecutors = globalSummary?.totalExecutors;
  const onlineText = `${formatCount(online)} / ${formatCount(totalExecutors)}`;
  const offlineText = online != null && totalExecutors != null
    ? t('dashboard.kpi.offline', { count: Math.max(totalExecutors - online, 0) })
    : null;

  const assessedSchedules = schedulerStats?.totalScheduledTasks;
  const scheduledText = t('dashboard.kpi.scheduled', {
    count: readFailed ? UNKNOWN : formatCount(assessedSchedules),
  });

  // 日趋势只有终态计数，没有并发数或在线机队历史。没有样本的日成功率保留断点。
  const { runSpark, rateSpark, sparkHasData } = useMemo(() => {
    const points = buildTrendSeries(sparkTrend, 7);
    return {
      runSpark: points.map(p => ({ day: p.date, value: p.success + p.failed })),
      rateSpark: points.map(p => ({ day: p.date, value: p.rate })),
      sparkHasData: points.some(p => p.rate != null),
    };
  }, [sparkTrend]);
  const formatOnlineFraction = useCallback(
    (value: number) => `${formatCount(Math.round(value))} / ${formatCount(totalExecutors)}`,
    [totalExecutors],
  );

  const runningLive = !readFailed && runningCount > 0;
  const executorsLive = online != null && online > 0;

  if (summaryLoading && !s) {
    return <PageSkeleton variant="cards" rows={4} />;
  }

  return (
    <div className="cx-grid dash5-kpis" data-testid="dashboard-situation-strip">
      <div className="cx-kpi cx-col-3" data-testid="kpi-success-rate">
        <div className="cx-kpi-label">
          <CheckCircleOutlined />
          <span>{t('dashboard.successRate')}</span>
          <span className="dash5-window">{t('dashboard.window.last30d')}</span>
        </div>
        <div className="cx-kpi-value">
          <span className="ui09-kpi-stat">
            {readFailed || successPercent == null ? UNKNOWN : (
              <AnimatedMetricNumber
                value={successPercent}
                animateOnMount={false}
                precision={1}
                format={formatMetricPercent}
                testId="kpi-success-rate-value"
              />
            )}
          </span>
          <div className="cx-kpi-spark" title={`${t('dashboard.trend.rate')} · ${t('dashboard.trend.7d')}`}>
            <KpiSparkline color={CHART_COLORS.success} hasData={sparkHasData} data={rateSpark} />
          </div>
        </div>
        <div className="cx-kpi-foot">
          {t('dashboard.success', { count: readFailed ? UNKNOWN : formatCount(execSuccess) })}
          {' · '}
          {t('dashboard.failed', { count: readFailed ? UNKNOWN : formatCount(execFailed) })}
        </div>
      </div>

      <div className="cx-kpi cx-col-3" data-testid="kpi-today-runs">
        <div className="cx-kpi-label">
          <ThunderboltOutlined />
          <span>{t('dashboard.kpi.todayRuns')}</span>
        </div>
        <div className="cx-kpi-value">
          <span className="ui09-kpi-stat">
            {readFailed ? UNKNOWN : (
              <AnimatedMetricNumber
                value={todayRuns}
                animateOnMount={false}
                format={formatMetricInt}
                testId="kpi-today-runs-value"
              />
            )}
          </span>
          <div className="cx-kpi-spark" title={`${t('dashboard.trend')} · ${t('dashboard.trend.7d')}`}>
            <KpiSparkline color={CHART_COLORS.cpu} hasData={sparkHasData} data={runSpark} />
          </div>
        </div>
        <div className="cx-kpi-foot">{scheduledText}</div>
      </div>

      <Link className="cx-kpi cx-col-3" data-testid="kpi-running" to={runningHref}>
        <div className="cx-kpi-label">
          <ClockCircleOutlined />
          <span>{t('dashboard.kpi.running')}</span>
          <LiveStatusPulse
            status={runningLive ? 'running' : 'idle'}
            animate={runningLive}
            size="sm"
            ariaLabel={t('dashboard.kpi.running')}
            testId="kpi-running-pulse"
            style={{ marginLeft: 'auto' }}
          />
        </div>
        <div className="cx-kpi-value">
          <span className="ui09-kpi-stat">
            {readFailed ? UNKNOWN : (
              <AnimatedMetricNumber
                value={runningCount}
                animateOnMount={false}
                format={formatMetricInt}
                testId="kpi-running-value"
              />
            )}
          </span>
        </div>
        <div className="cx-kpi-foot">{t('console.dash.flowHint')}<RightOutlined aria-hidden /></div>
      </Link>

      <Link className="cx-kpi cx-col-3" data-testid="kpi-fleet" to="/executors">
        <div className="cx-kpi-label">
          <GlobalOutlined />
          <span>{t('dashboard.kpi.onlineExecutors')}</span>
          <LiveStatusPulse
            status={executorsLive ? 'online' : 'idle'}
            animate={executorsLive}
            size="sm"
            ariaLabel={t('dashboard.kpi.onlineExecutors')}
            testId="kpi-online-executors-pulse"
            style={{ marginLeft: 'auto' }}
          />
        </div>
        <div className="cx-kpi-value">
          {online != null && totalExecutors != null ? (
            <AnimatedMetricNumber
              value={online}
              animateOnMount={false}
              format={formatOnlineFraction}
              testId="kpi-online-executors-value"
            />
          ) : onlineText}
        </div>
        <div className="cx-kpi-foot">
          <span title={t('console.dash.fleetHint')}>
            {offlineText && `${offlineText} · `}{t('projectCtx.globalScope')}
          </span>
          <RightOutlined aria-hidden />
        </div>
      </Link>
    </div>
  );
});

export default KpiRow;
