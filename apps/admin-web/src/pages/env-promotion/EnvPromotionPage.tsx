// ALLOW: Wave 44–58 功能与测试集中本文件（EnvPromotionPage@L55 函数体 302 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 企业级可审计跨环境配置晋升中心页面（对接 `/api/env-promotion`，仅 ADMIN）。
 *
 * 完整闭环：
 * 1. 顶部 KPI 概览（晋升包总数 / 待审批 / 已审批待应用 / 已成功应用与 PROD 目标统计）；
 * 2. 快速链路筛选（dev → staging → prod）+ 环境/状态/关键词检索；
 * 3. 新建脱敏晋升包抽屉（零密钥保证提示 + 四类资产多选/手工 UUID + 双人复核）；
 * 4. 导入与干跑预检弹窗（上传或粘贴导出 JSON → 实时 SHA-256 验签 + 字段级结构化 Diff + 一键导入）；
 * 5. 晋升包详情与生命周期抽屉（清单资产 / 干跑 Diff / 导出 JSON / 提交 / 职责分离审批 / 拒绝 / 原子应用 / 事务回滚）。
 */
import './env-promotion.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Space } from 'antd';
import {
  CloudUploadOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';

import {
  exportPromotionBundle,
  listPromotionBundles,
  submitPromotionBundle,
} from '../../api/envPromotion';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { PageCanvas, SectionBlock } from '../../components/ui/page-kit';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import CreatePromotionBundleDrawer from './CreatePromotionBundleDrawer';
import EnvPromotionFilterBar from './EnvPromotionFilterBar';
import EnvPromotionKpiRow from './EnvPromotionKpiRow';
import EnvPromotionTable from './EnvPromotionTable';
import ImportPromotionModal from './ImportPromotionModal';
import { useEnvPromotionCopy } from './locales';
import PromotionBundleDetailDrawer from './PromotionBundleDetailDrawer';
import type {
  EnvPromotionFilterDraft,
  PromotionBundleDetail,
  PromotionBundleListItem,
  PromotionEnvironment,
  PromotionPipelineOverviewStats,
} from './types';
import { downloadPromotionEnvelopeJson } from './utils';

const EMPTY_FILTER: EnvPromotionFilterDraft = {
  sourceEnv: undefined,
  targetEnv: undefined,
  status: undefined,
  keyword: '',
};

const DEFAULT_PAGE_SIZE = 20;

export default function EnvPromotionPage() {
  const { copy } = useEnvPromotionCopy();

  const [draft, setDraft] = useState<EnvPromotionFilterDraft>(EMPTY_FILTER);
  const [applied, setApplied] = useState<EnvPromotionFilterDraft>(EMPTY_FILTER);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  const [items, setItems] = useState<PromotionBundleListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<unknown>(null);

  const [overview, setOverview] = useState<PromotionPipelineOverviewStats>({
    total: 0,
    pendingApproval: 0,
    approved: 0,
    applied: 0,
    prodTargets: 0,
  });
  const [overviewLoading, setOverviewLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [detailBundleId, setDetailBundleId] = useState<string | null>(null);
  const [cachedDetail, setCachedDetail] = useState<PromotionBundleDetail | null>(null);

  const [exportingId, setExportingId] = useState<string | null>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  const listSeqRef = useRef(0);
  const overviewSeqRef = useRef(0);

  const hasActiveFilters = Boolean(
    applied.sourceEnv || applied.targetEnv || applied.status || applied.keyword.trim(),
  );

  const loadList = useCallback(
    async (
      filters: EnvPromotionFilterDraft,
      targetPage: number,
      targetPageSize: number,
      signal?: AbortSignal,
    ) => {
      const seq = ++listSeqRef.current;
      setListLoading(true);
      setListError(null);
      try {
        const res = await listPromotionBundles(
          {
            sourceEnv: filters.sourceEnv,
            targetEnv: filters.targetEnv,
            status: filters.status,
            keyword: filters.keyword.trim() || undefined,
            page: targetPage,
            pageSize: targetPageSize,
          },
          signal,
        );
        if (signal?.aborted || seq !== listSeqRef.current) return;
        setItems(res.items ?? []);
        setTotal(res.total ?? 0);
      } catch (err: unknown) {
        if (signal?.aborted || seq !== listSeqRef.current) return;
        setListError(err);
      } finally {
        if (!signal?.aborted && seq === listSeqRef.current) {
          setListLoading(false);
        }
      }
    },
    [],
  );

  const loadOverview = useCallback(async (signal?: AbortSignal) => {
    const seq = ++overviewSeqRef.current;
    setOverviewLoading(true);
    try {
      const [allRes, pendingRes, approvedRes, appliedRes, prodRes] = await Promise.all([
        listPromotionBundles({ page: 1, pageSize: 1 }, signal),
        listPromotionBundles({ status: 'pending_approval', page: 1, pageSize: 1 }, signal),
        listPromotionBundles({ status: 'approved', page: 1, pageSize: 1 }, signal),
        listPromotionBundles({ status: 'applied', page: 1, pageSize: 1 }, signal),
        listPromotionBundles(
          { targetEnv: 'prod', status: 'applied', page: 1, pageSize: 1 },
          signal,
        ),
      ]);
      if (signal?.aborted || seq !== overviewSeqRef.current) return;
      setOverview({
        total: allRes.total ?? 0,
        pendingApproval: pendingRes.total ?? 0,
        approved: approvedRes.total ?? 0,
        applied: appliedRes.total ?? 0,
        prodTargets: prodRes.total ?? 0,
      });
    } catch {
      /* 主表格 StateError 已呈报网络/权限异常，KPI 静默保持上一值不重复弹窗 */
    } finally {
      if (!signal?.aborted && seq === overviewSeqRef.current) {
        setOverviewLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadList(applied, page, pageSize, controller.signal);
    return () => controller.abort();
  }, [applied, page, pageSize, loadList]);

  useEffect(() => {
    const controller = new AbortController();
    void loadOverview(controller.signal);
    return () => controller.abort();
  }, [loadOverview]);

  const refreshAll = useCallback(() => {
    void loadList(applied, page, pageSize);
    void loadOverview();
  }, [applied, page, pageSize, loadList, loadOverview]);

  const handleApplyFilters = () => {
    setPage(1);
    setApplied({ ...draft });
  };

  const handleResetFilters = () => {
    setDraft(EMPTY_FILTER);
    setApplied(EMPTY_FILTER);
    setPage(1);
  };

  const handleQuickRoute = (
    sourceEnv?: PromotionEnvironment,
    targetEnv?: PromotionEnvironment,
  ) => {
    const next: EnvPromotionFilterDraft = {
      ...draft,
      sourceEnv,
      targetEnv,
    };
    setDraft(next);
    setApplied(next);
    setPage(1);
  };

  const handlePageChange = (nextPage: number, nextPageSize: number) => {
    setPage(nextPageSize !== pageSize ? 1 : nextPage);
    setPageSize(nextPageSize);
  };

  const handleInspect = (bundle: PromotionBundleListItem) => {
    setCachedDetail((prev) => (prev && prev.id === bundle.id ? prev : null));
    setDetailBundleId(bundle.id);
  };

  const handleBundleCreatedOrImported = (bundle: PromotionBundleDetail) => {
    setCreateOpen(false);
    setImportOpen(false);
    setCachedDetail(bundle);
    setDetailBundleId(bundle.id);
    setPage(1);
    void loadList(applied, 1, pageSize);
    void loadOverview();
  };

  const handleBundleUpdated = (updated: PromotionBundleDetail) => {
    setCachedDetail((prev) =>
      prev?.id === updated.id || detailBundleId === updated.id ? updated : prev,
    );
    setItems((prev) =>
      prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)),
    );
    void loadList(applied, page, pageSize);
    void loadOverview();
  };

  const handleExport = async (bundle: PromotionBundleListItem) => {
    setExportingId(bundle.id);
    try {
      const envelope = await exportPromotionBundle(bundle.id);
      const filename = downloadPromotionEnvelopeJson(envelope);
      message.success(copy.toast.exportedFile(filename));
    } catch (err: unknown) {
      showApiError(err, copy.toast.exportFailed);
    } finally {
      setExportingId((curr) => (curr === bundle.id ? null : curr));
    }
  };

  const handleQuickSubmit = async (bundle: PromotionBundleListItem) => {
    setSubmittingId(bundle.id);
    try {
      const updated = await submitPromotionBundle(bundle.id);
      message.success(copy.toast.submittedSuccess);
      handleBundleUpdated(updated);
    } catch (err: unknown) {
      showApiError(err, copy.toast.submitFailed);
    } finally {
      setSubmittingId((curr) => (curr === bundle.id ? null : curr));
    }
  };

  return (
    <PageCanvas testId="env-promotion-page">
      <PageHeader
        title={copy.pageTitle}
        description={copy.pageDescription}
        extra={
          <Space wrap size="small">
            <Button
              icon={<ReloadOutlined />}
              loading={listLoading || overviewLoading}
              data-testid="env-promotion-header-refresh"
              onClick={refreshAll}
            >
              {copy.actions.refresh}
            </Button>
            <Button
              icon={<CloudUploadOutlined />}
              data-testid="env-promotion-import-btn"
              onClick={() => setImportOpen(true)}
            >
              {copy.actions.importManifest}
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              data-testid="env-promotion-create-btn"
              onClick={() => setCreateOpen(true)}
            >
              {copy.actions.createBundle}
            </Button>
          </Space>
        }
      />

      <EnvPromotionKpiRow stats={overview} loading={overviewLoading} copy={copy} />

      <SectionBlock testId="env-promotion-table-section">
        <EnvPromotionFilterBar
          draft={draft}
          loading={listLoading}
          copy={copy}
          onChange={setDraft}
          onQuickRoute={handleQuickRoute}
          onApply={handleApplyFilters}
          onReset={handleResetFilters}
          onRefresh={refreshAll}
        />

        {listError ? (
          <StateError
            error={listError}
            title={copy.toast.loadFailed}
            onRetry={refreshAll}
            style={{ marginBottom: 16 }}
          />
        ) : null}

        <EnvPromotionTable
          items={items}
          total={total}
          page={page}
          pageSize={pageSize}
          loading={listLoading}
          hasActiveFilters={hasActiveFilters}
          exportingId={exportingId}
          submittingId={submittingId}
          copy={copy}
          onPageChange={handlePageChange}
          onInspect={handleInspect}
          onExport={(bundle) => void handleExport(bundle)}
          onQuickSubmit={(bundle) => void handleQuickSubmit(bundle)}
        />
      </SectionBlock>

      <CreatePromotionBundleDrawer
        open={createOpen}
        copy={copy}
        onClose={() => setCreateOpen(false)}
        onCreated={handleBundleCreatedOrImported}
      />

      <ImportPromotionModal
        open={importOpen}
        copy={copy}
        onCancel={() => setImportOpen(false)}
        onImported={handleBundleCreatedOrImported}
      />

      <PromotionBundleDetailDrawer
        bundleId={detailBundleId}
        cachedDetail={cachedDetail}
        copy={copy}
        onClose={() => setDetailBundleId(null)}
        onBundleUpdated={handleBundleUpdated}
      />
    </PageCanvas>
  );
}
