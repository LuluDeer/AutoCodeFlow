// ALLOW: Wave 44–58 功能与测试集中本文件（CostAttributionPage@L81 函数体 384 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  Card,
  Col,
  DatePicker,
  Row,
  Segmented,
  Space,
  Statistic,
  Tabs,
  Tag,
  Tooltip,
} from 'antd';
import {
  DownloadOutlined,
  InfoCircleOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { Dayjs } from 'dayjs';

import {
  getBudgetForecast,
  type BudgetForecastDailyPoint,
} from '../../api/budgetForecast';
import {
  exportCostAttributionCsv,
  getCostAttribution,
} from '../../api/costAttribution';
import PageHeader from '../../components/PageHeader';
import PageSkeleton from '../../components/PageSkeleton';
import { useRaceGuard } from '../../utils/raceGuard';
import { message } from '../../utils/toast';
import { getErrMsg } from '../../utils/error';
import CostAttributionSnapshotsPanel from './CostAttributionSnapshotsPanel';
import CostAttributionTable from './CostAttributionTable';
import './cost-attribution-pagination.css';
import {
  formatCoverage,
  formatMicroUsd,
  formatSignedMicroUsd,
} from './costAttributionFormat';
import type {
  CostAttributionGroupBy,
  CostAttributionResult,
  CostAttributionSource,
} from './types';
import type { DailyUsagePoint } from './UsageActivityHeatmap';

type DateRange = [Dayjs | null, Dayjs | null] | null;

const BudgetForecastPanel = lazy(() => import('./BudgetForecastPanel'));
const CostOptimizerPanel = lazy(() => import('./CostOptimizerPanel'));
const QuotaGuardrailsAndCachePanel = lazy(
  () => import('./QuotaGuardrailsAndCachePanel'),
);
const UsageActivityHeatmap = lazy(() => import('./UsageActivityHeatmap'));

const HEATMAP_LOOKBACK_DAYS = 84;

function resolveDailyCostUsd(point: BudgetForecastDailyPoint): number {
  if (
    typeof point.actualUsd === 'number' &&
    Number.isFinite(point.actualUsd) &&
    point.actualUsd > 0
  ) {
    return point.actualUsd;
  }
  if (point.actualMicroUsd) {
    try {
      const micro = Number(BigInt(point.actualMicroUsd));
      if (Number.isFinite(micro) && micro > 0) return micro / 1_000_000;
    } catch {
      return 0;
    }
  }
  return 0;
}

/** W16-10 / W41 Slice D 企业成本分摊页：实时分摊（项目等分 / 部门维度 / Agent 步骤对账）+ 预算预测与突变告警 + 省钱优化顾问 + 配额护栏与缓存顾问 + 月度冻结快照。 */
export default function CostAttributionPage() {
  const { t, i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en');
  const [activeTab, setActiveTab] = useState<
    'realtime' | 'forecast' | 'optimizer' | 'guardrails' | 'snapshots'
  >('realtime');
  const [groupBy, setGroupBy] = useState<CostAttributionGroupBy>('project');
  const [source, setSource] = useState<CostAttributionSource>('both');
  const [range, setRange] = useState<DateRange>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [data, setData] = useState<CostAttributionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heatmapRaceGuard = useRaceGuard();
  const heatmapAbortRef = useRef<AbortController | null>(null);
  const [dailyUsagePoints, setDailyUsagePoints] = useState<DailyUsagePoint[]>([]);
  const [heatmapUpdatedAt, setHeatmapUpdatedAt] = useState<string | null>(null);

  const buildFilter = useCallback((): {
    groupBy: CostAttributionGroupBy;
    source: CostAttributionSource;
    from?: string;
    to?: string;
  } => {
    const from = range?.[0]?.format('YYYY-MM-DD');
    const to = range?.[1]?.format('YYYY-MM-DD');
    return {
      groupBy,
      source,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    };
  }, [groupBy, source, range]);

  const reload = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await getCostAttribution(
          { ...buildFilter(), page, pageSize },
          signal,
        );
        if (!signal?.aborted) setData(res);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setError(getErrMsg(err));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [buildFilter, page, pageSize],
  );

  useEffect(() => {
    if (activeTab !== 'realtime') return;
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [activeTab, reload]);

  const reloadHeatmap = useCallback(
    async (externalSignal?: AbortSignal) => {
      heatmapAbortRef.current?.abort();
      const controller = new AbortController();
      heatmapAbortRef.current = controller;
      const onExternalAbort = () => controller.abort();
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
          return;
        }
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
      const seq = heatmapRaceGuard.next();
      try {
        const res = await getBudgetForecast(
          { scope: 'global', days: HEATMAP_LOOKBACK_DAYS },
          controller.signal,
        );
        if (controller.signal.aborted || !heatmapRaceGuard.isLatest(seq)) return;
        const points: DailyUsagePoint[] = (res?.dailySeries ?? [])
          .filter((pt) => pt && !pt.isForecast && Boolean(pt.date))
          .map((pt) => ({
            date: pt.date,
            sessions: 0,
            tokens: 0,
            costUsd: resolveDailyCostUsd(pt),
            topModel: null,
          }));
        setDailyUsagePoints(points);
        setHeatmapUpdatedAt(res?.generatedAt ?? null);
      } catch {
        if (controller.signal.aborted || !heatmapRaceGuard.isLatest(seq)) return;
        setDailyUsagePoints([]);
        setHeatmapUpdatedAt(null);
      } finally {
        externalSignal?.removeEventListener('abort', onExternalAbort);
        if (heatmapAbortRef.current === controller) {
          heatmapAbortRef.current = null;
        }
      }
    },
    [heatmapRaceGuard],
  );

  useEffect(() => {
    if (activeTab !== 'realtime') return;
    const controller = new AbortController();
    void reloadHeatmap(controller.signal);
    return () => {
      controller.abort();
      heatmapAbortRef.current?.abort();
    };
  }, [activeTab, reloadHeatmap]);

  const handleGroupByChange = useCallback((next: CostAttributionGroupBy) => {
    setGroupBy(next);
    setPage(1);
  }, []);

  const handleSourceChange = useCallback((next: CostAttributionSource) => {
    setSource(next);
    setPage(1);
  }, []);

  const handleRangeChange = useCallback((dates: DateRange) => {
    setRange(dates);
    setPage(1);
  }, []);

  const handlePageChange = useCallback(
    (nextPage: number, nextPageSize: number) => {
      setPage(nextPage);
      setPageSize(nextPageSize);
    },
    [],
  );

  const handleExport = useCallback(async () => {
    setExporting(true);
    try {
      const { blob, filename } = await exportCostAttributionCsv(buildFilter());
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      message.success(t('costAttribution.export.ok'));
    } catch (err: unknown) {
      message.error(getErrMsg(err) || t('costAttribution.export.failed'));
    } finally {
      setExporting(false);
    }
  }, [buildFilter, t]);

  const summary = data?.summary;
  const showReconciliation = source !== 'gateway';
  const isLowerBound = Boolean(
    summary?.amountIsLowerBound || (summary?.unpricedCalls ?? 0) > 0,
  );

  const realtimeContent = (
    <>
      <Space wrap style={{ marginBottom: 16 }}>
        <Segmented<CostAttributionGroupBy>
          value={groupBy}
          onChange={handleGroupByChange}
          options={[
            { label: t('costAttribution.groupBy.project'), value: 'project' },
            { label: t('costAttribution.groupBy.team'), value: 'team' },
            { label: t('costAttribution.groupBy.employee'), value: 'employee' },
          ]}
        />
        <Segmented<CostAttributionSource>
          value={source}
          onChange={handleSourceChange}
          options={[
            { label: t('costAttribution.source.both'), value: 'both' },
            { label: t('costAttribution.source.gateway'), value: 'gateway' },
            { label: t('costAttribution.source.agentStep'), value: 'agent_step' },
          ]}
        />
        <DatePicker.RangePicker
          value={range}
          onChange={handleRangeChange}
          allowClear
        />
      </Space>

      {error ? (
        <Card size="small" style={{ marginBottom: 16 }}>
          <Space>
            <span>
              {t('costAttribution.error.load')}: {error}
            </span>
            <Button size="small" onClick={() => void reload()}>
              {t('costAttribution.action.retry')}
            </Button>
          </Space>
        </Card>
      ) : null}

      <Row gutter={[16, 16]} align="stretch" style={{ marginBottom: 16 }}>
        <Col xs={24} sm={showReconciliation ? 12 : 8} lg={showReconciliation ? 6 : 8} style={{ display: 'flex' }}>
          <Card
            size="small"
            style={{ width: '100%', height: '100%' }}
            styles={{ body: { height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' } }}
          >
            <Statistic
              title={
                <span style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, minHeight: 24 }}>
                  <span>{t('costAttribution.summary.totalCost')}</span>
                  {isLowerBound ? (
                    <Tooltip
                      title={t('costAttribution.summary.lowerBoundTooltip', {
                        count: summary?.unpricedCalls ?? 0,
                      })}
                    >
                      <Tag color="orange" icon={<InfoCircleOutlined />} style={{ marginInlineEnd: 0 }}>
                        {t('costAttribution.tag.lowerBound')}
                      </Tag>
                    </Tooltip>
                  ) : null}
                </span>
              }
              value={formatMicroUsd(summary?.totalCostMicroUsd)}
            />
          </Card>
        </Col>
        {showReconciliation ? (
          <Col xs={24} sm={12} lg={6} style={{ display: 'flex' }}>
            <Card
              size="small"
              style={{ width: '100%', height: '100%' }}
              styles={{ body: { height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' } }}
            >
              <Statistic
                title={
                  <span style={{ display: 'inline-flex', alignItems: 'center', minHeight: 24 }}>
                    {t('costAttribution.summary.agentStepCost')}
                  </span>
                }
                value={formatMicroUsd(
                  summary?.totalAgentStepCostMicroUsd ?? '0',
                )}
                suffix={
                  <Tooltip title={t('costAttribution.summary.reconciliationTooltip')}>
                    <span style={{ fontSize: 12, marginInlineStart: 6 }}>
                      {t('costAttribution.summary.deltaSuffix', {
                        delta: formatSignedMicroUsd(summary?.reconciliationDeltaMicroUsd ?? '0'),
                      })}
                    </span>
                  </Tooltip>
                }
              />
            </Card>
          </Col>
        ) : null}
        <Col xs={24} sm={showReconciliation ? 12 : 8} lg={showReconciliation ? 6 : 8} style={{ display: 'flex' }}>
          <Card
            size="small"
            style={{ width: '100%', height: '100%' }}
            styles={{ body: { height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' } }}
          >
            <Statistic
              title={
                <span style={{ display: 'inline-flex', alignItems: 'center', minHeight: 24 }}>
                  {t('costAttribution.summary.totalCalls')}
                </span>
              }
              value={summary?.totalCalls ?? 0}
            />
          </Card>
        </Col>
        <Col xs={24} sm={showReconciliation ? 12 : 8} lg={showReconciliation ? 6 : 8} style={{ display: 'flex' }}>
          <Card
            size="small"
            style={{ width: '100%', height: '100%' }}
            styles={{ body: { height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' } }}
          >
            <Statistic
              title={
                <span style={{ display: 'inline-flex', alignItems: 'center', minHeight: 24 }}>
                  {t('costAttribution.summary.unpricedCoverage')}
                </span>
              }
              value={formatCoverage(summary?.unpricedCoverage ?? 0)}
              suffix={`(${summary?.unpricedCalls ?? 0})`}
            />
          </Card>
        </Col>
      </Row>

      <div style={{ marginBottom: 16 }}>
        <Suspense fallback={null}>
          <UsageActivityHeatmap
            dailyPoints={dailyUsagePoints}
            endDate={range?.[1]?.format('YYYY-MM-DD')}
            defaultMetric="costUsd"
            updatedAt={heatmapUpdatedAt}
          />
        </Suspense>
      </div>

      <Card size="small">
        <CostAttributionTable
          items={data?.items ?? []}
          loading={loading}
          page={data?.page ?? page}
          pageSize={data?.pageSize ?? pageSize}
          total={data?.total ?? 0}
          showReconciliation={showReconciliation}
          onPageChange={handlePageChange}
        />
      </Card>
    </>
  );

  return (
    <div data-testid="cost-attribution-page" className="cost-attribution-page">
      <PageHeader
        title={t('costAttribution.title')}
        description={t('costAttribution.description')}
        extra={
          activeTab === 'realtime' ? (
            <Space>
              <Button
                icon={<ReloadOutlined />}
                onClick={() => {
                  void reload();
                  void reloadHeatmap();
                }}
                loading={loading}
              >
                {t('costAttribution.action.refresh')}
              </Button>
              <Button
                type="primary"
                icon={<DownloadOutlined />}
                onClick={() => void handleExport()}
                loading={exporting}
              >
                {t('costAttribution.export.button')}
              </Button>
            </Space>
          ) : null
        }
      />

      <Tabs
        activeKey={activeTab}
        onChange={(key) =>
          setActiveTab(
            key as
              | 'realtime'
              | 'forecast'
              | 'optimizer'
              | 'guardrails'
              | 'snapshots',
          )
        }
        items={[
          {
            key: 'realtime',
            label: t('costAttribution.tab.realtime'),
            children: realtimeContent,
          },
          {
            key: 'forecast',
            label: isEn ? 'Budget Forecast & Alerts' : '预算预测与告警',
            children: (
              <Suspense fallback={<PageSkeleton />}>
                <BudgetForecastPanel />
              </Suspense>
            ),
          },
          {
            key: 'optimizer',
            label: isEn ? 'Cost Optimizer' : '省钱优化顾问',
            children: (
              <Suspense fallback={<PageSkeleton />}>
                <CostOptimizerPanel />
              </Suspense>
            ),
          },
          {
            key: 'guardrails',
            label: isEn ? 'Quotas & Prompt Cache' : '配额护栏与缓存顾问',
            children:
              activeTab === 'guardrails' ? (
                <Suspense fallback={<PageSkeleton />}>
                  <QuotaGuardrailsAndCachePanel />
                </Suspense>
              ) : null,
          },
          {
            key: 'snapshots',
            label: t('costAttribution.tab.snapshots'),
            children: <CostAttributionSnapshotsPanel />,
          },
        ]}
      />
    </div>
  );
}
