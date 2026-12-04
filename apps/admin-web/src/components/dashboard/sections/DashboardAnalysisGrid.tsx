/**
 * 执行总览页的**分析区三卡**（失败 Top / 执行器热力 / 调度延迟）—— 从 `DashboardPage` 外提。
 *
 * 为什么单独成文件：`DashboardPage` 的主函数体越过 300 行函数体上限（探测器按
 * **最长函数体**计，页内 `const xSection = (...)` 这类局部片段**不减少任何行**）。
 * 这三张卡本来就是独立区块，只是被写成页面里的三个内联 `const`；外提后页面只
 * 保留数据编排。
 *
 * 纯搬移：类名（`cx-col-4` / `dash5-failure` / `dash5-inline-state--danger` /
 * `dash5-global-scope`）、`data-testid`（recent-failures-read-failed /
 * recent-failures-empty / scope-group-global / scope-badge-global）、三态判据
 * （读失败 → 就地降级、空 → 空态、加载中 → 骨架）、`Link` 深链与 i18n key
 * 逐字保留。深链由页面算好后以字符串传入，本文件不重新推导 URL 口径。
 */
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowRightOutlined } from '@ant-design/icons';
import PageSkeleton from '../../PageSkeleton';
import FailureTopList from '../FailureTopList';
import ExecutorHeatBars from '../ExecutorHeatBars';
import SchedulerLatencyCard from '../SchedulerLatencyCard';
import type { SchedulerMetricsResponse } from '../../../api/metrics';

export interface DashboardAnalysisGridProps {
  failures: Parameters<typeof FailureTopList>[0]['failures'];
  failLoading: boolean;
  failError: unknown;
  onOpenTask: (id: string) => void;
  executorStats: Parameters<typeof ExecutorHeatBars>[0]['executors'] | undefined;
  execLoading: boolean;
  execError: unknown;
  onOpenExecutor: (id: string) => void;
  schedMetrics: SchedulerMetricsResponse | undefined;
  schedMetricsError: unknown;
  /** 「全部记录」深链（全量口径，不带 status） */
  allHref: string;
  /** 「失败 Top」深链（failed,timeout + 统计窗口） */
  failedHref: string;
}

export default function DashboardAnalysisGrid({
  failures,
  failLoading,
  failError,
  onOpenTask,
  executorStats,
  execLoading,
  execError,
  onOpenExecutor,
  schedMetrics,
  schedMetricsError,
  allHref,
  failedHref,
}: DashboardAnalysisGridProps) {
  const { t } = useTranslation();

  return (
    <div className="cx-grid dash5-analysis">
      {/* 区4 左：失败 Top；「最近失败」重复卡已砍掉，降级/空态 testid 挂在本卡。 */}
      <section className="cx-card cx-col-4 dash5-failure">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('dashboard.failureTop')}</h2>
            <p className="cx-card-sub">{t('console.dash.failedWindow')}</p>
          </div>
          <div className="cx-card-tools dash5-failure-tools">
            {/* 「全部记录」刻意不带 status——全量口径的反向深链契约不变。 */}
            <Link className="cx-link dash5-link-muted" to={allHref}>
              {t('dashboard.recentFailures.all')}
            </Link>
            <span className="dash5-link-sep" aria-hidden="true">·</span>
            <Link className="cx-link dash5-link-accent" to={failedHref}>
              {t('dashboard.failureTop.all')}
              <ArrowRightOutlined aria-hidden />
            </Link>
          </div>
        </div>
        <div className="cx-card-body">
          {failError ? (
            <p className="dash5-inline-state dash5-inline-state--danger" data-testid="recent-failures-read-failed">
              {t('dashboard.recentFailures.readFailed')}
            </p>
          ) : failures && failures.length === 0 ? (
            <p className="dash5-inline-state" data-testid="recent-failures-empty">
              {t('dashboard.noFailures')}
            </p>
          ) : null}
          {failLoading && !failures ? (
            <PageSkeleton variant="table" rows={2} />
          ) : (
            <FailureTopList failures={failures} readFailed={!!failError} onOpenTask={onOpenTask} />
          )}
        </div>
      </section>

      {/* 区4 中：执行器热力。全局口径的唯一定位徽章在卡头。 */}
      <section className="cx-card cx-col-4">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('dashboard.executors')}</h2>
            <p className="cx-card-sub dash5-global-scope" data-testid="scope-group-global">
              <span className="cx-pill cx-pill--info" data-testid="scope-badge-global">
                {t('projectCtx.globalScope')}
              </span>
            </p>
          </div>
        </div>
        <div className="cx-card-body">
          {execLoading && !executorStats ? (
            <PageSkeleton variant="table" rows={2} />
          ) : (
            <ExecutorHeatBars executors={executorStats ?? []} readFailed={!!execError} onOpenExecutor={onOpenExecutor} />
          )}
        </div>
      </section>

      {/* 区4 右：调度延迟。 */}
      <section className="cx-card cx-col-4">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('dashboard.schedulerLatency')}</h2>
          </div>
        </div>
        <div className="cx-card-body">
          {schedMetricsError
            ? <p className="dash5-inline-state dash5-inline-state--danger">{t('dashboard.schedulerLatencyReadFailed')}</p>
            : <SchedulerLatencyCard metrics={schedMetrics} />}
        </div>
      </section>
    </div>
  );
}
