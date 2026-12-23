/**
 * P3-C · 决策 D-39「先做成本可见」——成本报表页（ADMIN-only，只读）。
 *
 * 读面统一走 admin-api 的 `employee_cost_event` 两条 GET：
 *   · `GET /employee-cost-events`：分页列表（scope / scopeId / workItemId / from / to）；
 *   · `GET /employee-cost-events/summary`：同一过滤集合上的 SQL 聚合
 *     （总 RU / 条数 / 按 scope / 按天，另回显实际生效窗口）。
 *
 * 类型一律从生成的 OpenAPI 合同派生（`src/api/employee-cost-events.ts` 只做
 * `components['schemas']` 别名，页面不手写后端字段镜像）。文案全部落在
 * `costReport` 静态单元，路由 gate 因此只挂该单元。
 *
 * 结构：主组件只持有数据与编排；筛选条、汇总区、列表各自成组件，
 * 纯格式化搬到 `costReportFormat.ts`，避免单函数体越过 check:size-caps 的 300 行上限。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Empty, Pagination, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import {
  getCostSummary,
  listCostEvents,
  type CostEvent,
  type CostEventScope,
  type CostSummary,
} from '../api/employee-cost-events';
import PageSkeleton, { shouldShowPageSkeleton } from '../components/PageSkeleton';
import PageHeader from '../components/PageHeader';
import StateError from '../components/StateError';
import CostEventTable from './cost-report/CostEventTable';
import CostFilterBar from './cost-report/CostFilterBar';
import CostExportButton from './cost-report/CostExportButton';
import {
  CostDayTrend,
  CostScopeTable,
  CostSummaryCards,
} from './cost-report/CostSummarySection';
import {
  draftToFilter,
  EMPTY_FILTER_DRAFT,
  scopeDrilldownResetIds,
  type CostFilterDraft,
  validateDraftWindow,
} from './cost-report/costReportFormat';
import { useIsMobile } from '../hooks/useIsMobile';
import type { operations } from '../types/generated/api-types';
import { message } from '../utils/toast';

const PAGE_SIZE_OPTIONS = [20, 50, 100] as const;

export default function EmployeeCostReportPage() {
  const { t } = useTranslation();
  const isMobile = useIsMobile();

  const [draft, setDraft] = useState<CostFilterDraft>(EMPTY_FILTER_DRAFT);
  // 已生效的参数与草稿解耦：输入变化不触发请求，只有「查询 / 重置 / 翻页」推进它。
  const [filter, setFilter] = useState<
    NonNullable<
      operations['EmployeeCostEventController_summary']['parameters']['query']
    >
  >({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const [reloadToken, setReloadToken] = useState(0);

  const [rows, setRows] = useState<CostEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [summary, setSummary] = useState<CostSummary | null>(null);
  const [summaryError, setSummaryError] = useState<unknown>(null);

  const reload = useCallback(() => setReloadToken((n) => n + 1), []);

  const loadList = useCallback(async (signal?: AbortSignal) => {
    void reloadToken; // 显式重拉触发键，不是请求参数（让 eslint 看见依赖）。
    setLoading(true);
    setLoadError(null);
    try {
      const result = await listCostEvents({ ...filter, page, pageSize }, signal);
      if (signal?.aborted) return;
      setRows(result.data);
      setTotal(result.total);
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setRows([]);
      setTotal(0);
      setLoadError(err);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [filter, page, pageSize, reloadToken]);

  const loadSummary = useCallback(async (signal?: AbortSignal) => {
    void reloadToken;
    setSummaryError(null);
    try {
      const result = await getCostSummary(filter, signal);
      if (signal?.aborted) return;
      setSummary(result);
    } catch (err: unknown) {
      if (signal?.aborted) return;
      // 汇总失败不清空列表：两个请求各自独立降级，不让一个失败拖垮整页。
      setSummary(null);
      setSummaryError(err);
    }
  }, [filter, reloadToken]);

  useEffect(() => {
    const controller = new AbortController();
    void loadList(controller.signal);
    void loadSummary(controller.signal);
    return () => controller.abort();
  }, [loadList, loadSummary]);

  const handleApply = useCallback(() => {
    // 窗口非法就地提示、不动已生效参数：没必要为两个刚输入的日期丢掉已渲染的
    // 列表与汇总（后端仍会对同样的情形返 400，这里是体验层的前置拦一道）。
    const invalid = validateDraftWindow(draft);
    if (invalid) {
      message.error(
        invalid === 'fromAfterTo'
          ? t('costReport.error.fromAfterTo')
          : t('costReport.error.spanTooLong'),
      );
      return;
    }
    setFilter(draftToFilter(draft));
    setPage(1);
  }, [draft, t]);

  const handleReset = useCallback(() => {
    setDraft(EMPTY_FILTER_DRAFT);
    setFilter({});
    setPage(1);
  }, []);

  /**
   * 汇总「按层级」行 → 下钻：把该行真实存在的 scope 同时回填草稿与已生效过滤，
   * 立刻重拉列表 + 汇总（页码回到 1）。行上只有 scope（没有 scopeId），
   * 因此绝不伪造 id；但若此前已生效的 scopeId / workItemId 与新 scope 矛盾，
   * 必须同步清掉（draft 与 filter 一起归一），否则后端独立的
   * `scope AND scope_id AND work_item_id` 会产生假空态（导出 CSV 同样为空）。
   * 点击已选中的 scope 时返回原状态，避免无意义的重拉。
   */
  const handleScopeDrilldown = useCallback((scope: CostEventScope) => {
    const reset = scopeDrilldownResetIds(filter.scope, scope);
    setDraft((prev) => {
      if (
        prev.scope === scope &&
        (!reset.clearScopeId || !prev.scopeId) &&
        (!reset.clearWorkItemId || !prev.workItemId)
      ) return prev;
      return {
        ...prev,
        scope,
        ...(reset.clearScopeId ? { scopeId: '' } : {}),
        ...(reset.clearWorkItemId ? { workItemId: '' } : {}),
      };
    });
    setFilter((prev) => {
      if (
        prev.scope === scope &&
        (!reset.clearScopeId || !prev.scopeId) &&
        (!reset.clearWorkItemId || !prev.workItemId)
      ) return prev;
      const next = { ...prev, scope };
      if (reset.clearScopeId) delete next.scopeId;
      if (reset.clearWorkItemId) delete next.workItemId;
      return next;
    });
    setPage(1);
  }, [filter.scope]);

  /** 只撤销 scope 下钻，保留其余已生效过滤；全量清空仍走筛选条的「重置」。 */
  const handleScopeDrilldownClear = useCallback(() => {
    setDraft((prev) => (prev.scope === undefined ? prev : { ...prev, scope: undefined }));
    setFilter((prev) => {
      if (prev.scope === undefined) return prev;
      const next = { ...prev };
      delete next.scope;
      return next;
    });
    setPage(1);
  }, []);

  const onPageChange = useCallback((nextPage: number, nextPageSize: number) => {
    setPage(nextPage);
    setPageSize(nextPageSize);
  }, []);

  const emptyNode = useMemo(
    () => (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          <Space orientation="vertical" size={2}>
            <Typography.Text strong>{t('costReport.empty.title')}</Typography.Text>
            <Typography.Text type="secondary">{t('costReport.empty.desc')}</Typography.Text>
          </Space>
        }
        data-testid="cost-empty"
      />
    ),
    [t],
  );

  return (
    <div className="cx-page cx-list-page cost-report-page" data-testid="employee-cost-report-page">
      <PageHeader title={t('costReport.title')} description={t('costReport.description')} />

      <CostFilterBar
        draft={draft}
        onChange={setDraft}
        onApply={handleApply}
        onReset={handleReset}
        onRefresh={reload}
        loading={loading}
      />

      <CostExportButton filter={filter} />

      <div className="cost-summary-grid" style={{ marginTop: 16 }} data-testid="cost-summary">
        {summaryError ? (
          <StateError error={summaryError} onRetry={reload} title={t('costReport.error.summary')} />
        ) : summary ? (
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            <CostSummaryCards summary={summary} />
            <Space align="start" wrap size={16} className="cost-split-row">
              <div style={{ minWidth: isMobile ? 0 : 320 }} data-testid="cost-by-scope">
                <CostScopeTable
                  rows={summary.byScope}
                  activeScope={filter.scope}
                  onSelectScope={handleScopeDrilldown}
                  onClearScope={handleScopeDrilldownClear}
                />
              </div>
              <div style={{ flex: 1, minWidth: isMobile ? 0 : 360 }} data-testid="cost-by-day">
                <CostDayTrend rows={summary.byDay} />
              </div>
            </Space>
          </Space>
        ) : null}
      </div>

      <div style={{ marginTop: 24 }}>
        {shouldShowPageSkeleton(loading, loadError, rows.length) ? (
          <PageSkeleton variant="table" rows={5} />
        ) : loadError ? (
          <StateError error={loadError} onRetry={reload} title={t('costReport.error.load')} />
        ) : (
          <>
            <CostEventTable rows={rows} loading={loading} emptyNode={emptyNode} />
            <div className="cost-pagination" data-testid="cost-pagination">
              <Typography.Text type="secondary">
                {t('costReport.pagination.total', { total })}
              </Typography.Text>
              <Pagination
                current={page}
                pageSize={pageSize}
                total={total}
                showSizeChanger
                pageSizeOptions={PAGE_SIZE_OPTIONS.map(String)}
                onChange={onPageChange}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
