// ALLOW: Wave 44–58 功能与测试集中本文件（EvidencePacksPage@L56 函数体 316 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * UI-8 企业合规与离职交接证据包归档中心页面（对接 W44-14 `/api/evidence-packs`）。
 *
 * 完整覆盖：
 * 1. 顶部 KPI 概览卡（总证据包 / 已封存不可篡改 / 保留期内包数）；
 * 2. 范围类型 / 范围 ID / 状态 / 标题关键词筛选栏与「新建证据包」主入口；
 * 3. 证据包分页列表（聚合统计芯片 / 可复制 SHA-256 短码 / 状态标签 / 保留截止）；
 * 4. 详情摘要抽屉（Markdown 渲染 + 降级提示）、SHA-256 验签弹窗、不可篡改封存弹窗、
 *    JSON / Markdown 真实浏览器下载。
 */
import '../../styles/ux-enterprise-pages.css';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Button, Space } from 'antd';
import { PlusOutlined, ReloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { downloadEvidencePack, listEvidencePacks } from '../../api/evidencePacks';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { PageCanvas, SectionBlock } from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import CreateEvidencePackModal from './CreateEvidencePackModal';
import EvidencePackDetailDrawer from './EvidencePackDetailDrawer';
import EvidencePackFilterBar, {
  type EvidencePackFilterDraft,
} from './EvidencePackFilterBar';
import EvidencePackKpiRow from './EvidencePackKpiRow';
const CompliancePostureCard = lazy(() => import('./CompliancePostureCard'));
const ComplianceEvidenceExportModal = lazy(
  () => import('../../components/audit/ComplianceEvidenceExportModal'),
);
import EvidencePacksTable from './EvidencePacksTable';
import SealEvidencePackModal from './SealEvidencePackModal';
import VerifyEvidencePackModal from './VerifyEvidencePackModal';
import { useEvidencePacksCopy } from './locales';
import type {
  EvidencePackDetail,
  EvidencePackDownloadFormat,
  EvidencePackListItem,
  EvidencePackOverviewStats,
} from './types';
import { isRetentionActive } from './utils';

const EMPTY_FILTER: EvidencePackFilterDraft = {
  scopeType: undefined,
  scopeId: '',
  status: undefined,
  keyword: '',
};

const DEFAULT_PAGE_SIZE = 20;
const OVERVIEW_SAMPLE_SIZE = 100;

export default function EvidencePacksPage() {
  const { copy } = useEvidencePacksCopy();
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const isAdmin = isAdminUser(useAuthStore((s) => s.user));
  const [complianceExportOpen, setComplianceExportOpen] = useState(false);

  const [draft, setDraft] = useState<EvidencePackFilterDraft>(EMPTY_FILTER);
  const [applied, setApplied] = useState<EvidencePackFilterDraft>(EMPTY_FILTER);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  const [items, setItems] = useState<EvidencePackListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<unknown>(null);

  const [overview, setOverview] = useState<EvidencePackOverviewStats>({
    total: 0,
    sealed: 0,
    retentionActive: 0,
    retentionSampleCapped: false,
  });
  const [overviewLoading, setOverviewLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [detailPackId, setDetailPackId] = useState<string | null>(null);
  const [cachedDetail, setCachedDetail] = useState<EvidencePackDetail | null>(null);
  const [verifyPack, setVerifyPack] = useState<EvidencePackListItem | null>(null);
  const [sealPack, setSealPack] = useState<EvidencePackListItem | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  const listSeqRef = useRef(0);
  const overviewSeqRef = useRef(0);

  const hasActiveFilters = Boolean(
    applied.scopeType ||
      applied.status ||
      applied.scopeId.trim() ||
      applied.keyword.trim(),
  );

  const loadList = useCallback(
    async (
      filters: EvidencePackFilterDraft,
      targetPage: number,
      targetPageSize: number,
      signal?: AbortSignal,
    ) => {
      const seq = ++listSeqRef.current;
      setListLoading(true);
      setListError(null);
      try {
        const res = await listEvidencePacks(
          {
            scopeType: filters.scopeType,
            scopeId: filters.scopeId.trim() || undefined,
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
      const sample = await listEvidencePacks(
        { page: 1, pageSize: OVERVIEW_SAMPLE_SIZE },
        signal,
      );
      if (signal?.aborted || seq !== overviewSeqRef.current) return;

      const sampleItems = sample.items ?? [];
      const totalCount = sample.total ?? sampleItems.length;
      const sampleCapped = totalCount > sampleItems.length;

      let sealedCount = sampleItems.filter((item) => item.status === 'sealed').length;
      if (sampleCapped) {
        const sealedPage = await listEvidencePacks(
          { status: 'sealed', page: 1, pageSize: 1 },
          signal,
        );
        if (signal?.aborted || seq !== overviewSeqRef.current) return;
        sealedCount = sealedPage.total ?? sealedCount;
      }

      const retentionActiveCount = sampleItems.filter((item) =>
        isRetentionActive(item),
      ).length;

      setOverview({
        total: totalCount,
        sealed: sealedCount,
        retentionActive: retentionActiveCount,
        retentionSampleCapped: sampleCapped,
      });
    } catch {
      /* 列表主区域会通过 StateError 呈现网络/权限异常，KPI 概览静默保持上一值不双弹错 */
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

  const handlePageChange = (nextPage: number, nextPageSize: number) => {
    setPage(nextPageSize !== pageSize ? 1 : nextPage);
    setPageSize(nextPageSize);
  };

  const handleViewSummary = (pack: EvidencePackListItem) => {
    setCachedDetail((prev) => (prev && prev.id === pack.id ? prev : null));
    setDetailPackId(pack.id);
  };

  const handleCreated = (created: EvidencePackDetail) => {
    setCreateOpen(false);
    setCachedDetail(created);
    setDetailPackId(created.id);
    setPage(1);
    void loadList(applied, 1, pageSize);
    void loadOverview();
  };

  const handleSealed = (updated: EvidencePackDetail) => {
    setSealPack(null);
    setCachedDetail((prev) =>
      prev?.id === updated.id || detailPackId === updated.id ? updated : prev,
    );
    setItems((prev) =>
      prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)),
    );
    void loadList(applied, page, pageSize);
    void loadOverview();
  };

  const handleDownload = async (
    pack: EvidencePackListItem,
    format: EvidencePackDownloadFormat,
  ) => {
    const key = `${pack.id}:${format}`;
    setDownloadingKey(key);
    try {
      const meta = await downloadEvidencePack(pack.id, format);
      message.success(copy.toast.downloaded(meta.filename));
    } catch (err: unknown) {
      showApiError(err, copy.toast.downloadFailed);
    } finally {
      setDownloadingKey((curr) => (curr === key ? null : curr));
    }
  };

  return (
    <PageCanvas testId="evidence-packs-page">
      <PageHeader
        title={copy.pageTitle}
        description={copy.pageDescription}
        extra={
          <Space wrap size="small">
            <Button
              icon={<SafetyCertificateOutlined />}
              data-testid="evidence-packs-compliance-export-btn"
              onClick={() => setComplianceExportOpen(true)}
            >
              {isEn ? 'Compliance Bundle Export' : '合规审计证据包'}
            </Button>
            <Button
              icon={<ReloadOutlined />}
              loading={listLoading || overviewLoading}
              data-testid="evidence-packs-header-refresh"
              onClick={refreshAll}
            >
              {copy.actions.refresh}
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              data-testid="evidence-packs-create-btn"
              onClick={() => setCreateOpen(true)}
            >
              {copy.actions.create}
            </Button>
          </Space>
        }
      />

      <EvidencePackKpiRow stats={overview} loading={overviewLoading} copy={copy} />

      <Suspense fallback={null}>
        <CompliancePostureCard />
      </Suspense>

      <SectionBlock testId="evidence-packs-table-section">
        <EvidencePackFilterBar
          draft={draft}
          loading={listLoading}
          copy={copy}
          onChange={setDraft}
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

        <EvidencePacksTable
          items={items}
          total={total}
          page={page}
          pageSize={pageSize}
          loading={listLoading}
          hasActiveFilters={hasActiveFilters}
          downloadingKey={downloadingKey}
          copy={copy}
          onPageChange={handlePageChange}
          onViewSummary={handleViewSummary}
          onVerify={(pack) => setVerifyPack(pack)}
          onSeal={(pack) => setSealPack(pack)}
          onDownload={(pack, fmt) => void handleDownload(pack, fmt)}
        />
      </SectionBlock>

      <CreateEvidencePackModal
        open={createOpen}
        copy={copy}
        onCancel={() => setCreateOpen(false)}
        onCreated={handleCreated}
      />

      <EvidencePackDetailDrawer
        packId={detailPackId}
        cachedDetail={cachedDetail}
        copy={copy}
        downloadingKey={downloadingKey}
        onClose={() => setDetailPackId(null)}
        onVerify={(pack) => setVerifyPack(pack)}
        onSeal={(pack) => setSealPack(pack)}
        onDownload={(pack, fmt) => void handleDownload(pack, fmt)}
      />

      <VerifyEvidencePackModal
        pack={verifyPack}
        copy={copy}
        onClose={() => setVerifyPack(null)}
      />

      <SealEvidencePackModal
        pack={sealPack}
        copy={copy}
        onCancel={() => setSealPack(null)}
        onSealed={handleSealed}
      />
      {complianceExportOpen ? (
        <Suspense fallback={null}>
          <ComplianceEvidenceExportModal
            open
            canManage={isAdmin}
            onClose={() => setComplianceExportOpen(false)}
          />
        </Suspense>
      ) : null}
    </PageCanvas>
  );
}
