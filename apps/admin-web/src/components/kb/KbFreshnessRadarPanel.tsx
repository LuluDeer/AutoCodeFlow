// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1460 > 900、KbFreshnessRadarPanel@L421 函数体 1134 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Knowledge Base Freshness Radar & Duplicate Chunk Panel.
 *
 * Paired with `apps/admin-api/src/modules/kb-watch` (`/api/kb-watch/**`):
 *  1. KB Health & Aging KPI Header (0..100 health gauge, fresh/aging/stale/empty
 *     counts, near-duplicate pair count).
 *  2. Document Freshness & Aging Table (status filter `all | critical_stale |
 *     stale | aging | fresh`, visual age progress bar vs `maxAgeDays`,
 *     confidential masked indicator, ADMIN-gated verify-fresh / queue re-index /
 *     edit policy modal).
 *  3. Near-Duplicate Chunk Pairs Inspector (`>= 82%` Jaccard default,
 *     similarity badge, Doc A vs Doc B side-by-side comparison & safe/masked
 *     preview).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Skeleton,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  FileExclamationOutlined,
  LockOutlined,
  RadarChartOutlined,
  ReloadOutlined,
  SafetyOutlined,
  SettingOutlined,
  SyncOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  getKbWatchRadar,
  KB_DUPLICATE_DEFAULT_THRESHOLD,
  KB_DUPLICATE_THRESHOLD_PRESETS,
  KB_FRESHNESS_DEFAULT_MAX_AGE_DAYS,
  KB_FRESHNESS_MAX_MAX_AGE_DAYS,
  KB_FRESHNESS_MIN_MAX_AGE_DAYS,
  KB_FRESHNESS_REDACTED_PLACEHOLDER,
  KB_FRESHNESS_SEARCH_MAX_LEN,
  KB_FRESHNESS_SOURCE_URI_MAX_LEN,
  requestKbDocReindex,
  upsertKbFreshnessPolicy,
  verifyKbDocFresh,
} from '../../api/kbFreshness';
import StateError from '../StateError';
import { useReducedMotion } from '../feedback/useReducedMotion';
import { isCancel } from 'axios';
import { getErrMsg, showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  clampBarPct,
  clampHealthScore,
  computeAgeRatioPct,
  formatAgeDaysValue,
  formatSimilarityPct,
  hasForbiddenUriScheme,
  isSafeExternalHttpUri,
  resolveHealthBand,
  type KbFreshnessFilterStatus,
  type KbFreshnessRadarPanelProps,
  type KbFreshnessRadarTab,
  type KbFreshnessStatus,
  type KbHealthBand,
  type KbWatchDocFreshnessItem,
  type KbWatchDuplicatePair,
  type KbWatchRadarResponse,
} from './kbFreshnessTypes';
import './kb-freshness-radar.css';

const { Text } = Typography;

const GAUGE_RADIUS = 31;
const GAUGE_CIRCUMFERENCE = 2 * Math.PI * GAUGE_RADIUS;
const MAX_AGE_PRESETS = [30, 60, 90, 180, 365] as const;

interface PolicyFormValues {
  maxAgeDays: number;
  sourceUri: string;
}

interface RadarCopy {
  title: string;
  subtitle: string;
  refresh: string;
  readOnlyTag: string;
  readOnlyBanner: string;
  readOnlyTooltip: string;
  degradedNotice: string;
  generatedAtPrefix: string;
  healthScoreLabel: string;
  healthBands: Record<KbHealthBand, string>;
  healthSummary: (totalDocs: number, scannedChunks: number) => string;
  kpiFresh: string;
  kpiAging: string;
  kpiStale: string;
  kpiCriticalHint: (count: number) => string;
  kpiStaleCleanHint: string;
  kpiEmpty: string;
  kpiEmptyHint: string;
  kpiDuplicates: string;
  kpiDuplicatesHint: (pct: number) => string;
  tabDocs: string;
  tabDuplicates: string;
  filterLabels: Record<KbFreshnessFilterStatus, string>;
  statusLabels: Record<KbFreshnessStatus, string>;
  searchPlaceholder: string;
  onlyEmptyLabel: string;
  clearFilters: string;
  colDocument: string;
  colStatus: string;
  colAgeProgress: string;
  colMetadata: string;
  colActions: string;
  confidentialMaskedTag: string;
  confidentialTag: string;
  emptyDocTag: string;
  daysUnit: string;
  daysLeft: (days: string) => string;
  daysOverdue: (days: string) => string;
  chunksCount: (count: number) => string;
  lastVerifiedLabel: string;
  neverVerified: string;
  reindexQueuedLabel: string;
  actionVerifyFresh: string;
  actionQueueReindex: string;
  actionEditPolicy: string;
  verifySuccess: (title: string) => string;
  verifyFail: string;
  reindexSuccess: (title: string) => string;
  reindexFail: string;
  policyModalTitle: string;
  policyDocLabel: string;
  policyMaxAgeLabel: string;
  policyMaxAgeHelp: string;
  policyMaxAgeRequired: string;
  policyMaxAgeRange: string;
  policyPresetsLabel: string;
  policySourceUriLabel: string;
  policySourceUriPlaceholder: string;
  policySourceUriHelp: string;
  policySourceUriForbidden: string;
  policySave: string;
  policyCancel: string;
  policySaveSuccess: (title: string) => string;
  policySaveFail: string;
  emptyDocsFiltered: string;
  dupToolbarSummary: (
    totalPairs: number,
    thresholdPct: number,
    scannedChunks: number,
  ) => string;
  dupTruncatedHint: (shown: number, total: number) => string;
  dupThresholdLabel: string;
  dupEmpty: (thresholdPct: number) => string;
  dupJaccardLabel: (pct: string) => string;
  dupSameDoc: string;
  dupCrossDoc: string;
  dupDocALabel: string;
  dupDocBLabel: string;
  dupChunkLabel: (ordinal: number) => string;
  dupMatchedPreviewLabel: string;
  dupMaskedNotice: string;
  openDocAction: string;
  loadErrorTitle: string;
}

const COPY: Record<'zh' | 'en', RadarCopy> = {
  zh: {
    title: '知识库新鲜度雷达',
    subtitle: '监控文档老化风险、空分片文档与高相似近似重复分片',
    refresh: '刷新',
    readOnlyTag: '只读视图',
    readOnlyBanner: '当前账号为只读权限，仅管理员可执行核验新鲜、排队重建索引及编辑策略操作。',
    readOnlyTooltip: '仅管理员可执行此操作（当前为只读视图）',
    degradedNotice: '部分知识库索引表暂不可用，当前展示为降级快照，请稍后重试刷新。',
    generatedAtPrefix: '快照时间',
    healthScoreLabel: '知识库健康分',
    healthBands: {
      healthy: '健康',
      watch: '需关注',
      risk: '高风险',
    },
    healthSummary: (totalDocs, scannedChunks) =>
      `共 ${totalDocs} 篇文档 · 扫描 ${scannedChunks} 个分片`,
    kpiFresh: '新鲜文档',
    kpiAging: '临期文档',
    kpiStale: '已过期文档',
    kpiCriticalHint: (count) => `含 ${count} 篇严重过期`,
    kpiStaleCleanHint: '无严重过期项',
    kpiEmpty: '空文档',
    kpiEmptyHint: '零分片或正文为空',
    kpiDuplicates: '近似重复分片对',
    kpiDuplicatesHint: (pct) => `Jaccard >= ${pct}%`,
    tabDocs: '文档新鲜度与老化',
    tabDuplicates: '近似重复分片检查',
    filterLabels: {
      all: '全部',
      critical_stale: '严重过期',
      stale: '已过期',
      aging: '临期',
      fresh: '新鲜',
    },
    statusLabels: {
      fresh: '新鲜',
      aging: '临期',
      stale: '已过期',
      critical_stale: '严重过期',
    },
    searchPlaceholder: '搜索标题、目录或来源 URI',
    onlyEmptyLabel: '仅看空文档',
    clearFilters: '重置筛选',
    colDocument: '文档与脱敏预览',
    colStatus: '新鲜度状态',
    colAgeProgress: '老化进度 / 策略上限',
    colMetadata: '分片与核验记录',
    colActions: '治理操作',
    confidentialMaskedTag: '机密已脱敏',
    confidentialTag: '机密',
    emptyDocTag: '空文档',
    daysUnit: '天',
    daysLeft: (days) => `距离过期剩余 ${days} 天`,
    daysOverdue: (days) => `已超期 ${days} 天`,
    chunksCount: (count) => `${count} 个分片`,
    lastVerifiedLabel: '最近核验',
    neverVerified: '从未核验',
    reindexQueuedLabel: '已排队重建索引',
    actionVerifyFresh: '标记为新鲜',
    actionQueueReindex: '排队重建索引',
    actionEditPolicy: '编辑策略',
    verifySuccess: (title) => `已将「${title}」标记为已核验新鲜`,
    verifyFail: '标记核验失败',
    reindexSuccess: (title) => `已将「${title}」加入重建索引队列`,
    reindexFail: '排队重建索引失败',
    policyModalTitle: '编辑文档新鲜度策略',
    policyDocLabel: '目标文档',
    policyMaxAgeLabel: '最大保鲜天数 (maxAgeDays)',
    policyMaxAgeHelp: '超过 75% 记为临期，达到 100% 记为已过期，超过 150% 记为严重过期。',
    policyMaxAgeRequired: '请输入最大保鲜天数',
    policyMaxAgeRange: `范围须在 ${KB_FRESHNESS_MIN_MAX_AGE_DAYS} 至 ${KB_FRESHNESS_MAX_MAX_AGE_DAYS} 天之间`,
    policyPresetsLabel: '快捷档位',
    policySourceUriLabel: '权威来源 URI (sourceUri)',
    policySourceUriPlaceholder: '例如 https://wiki.internal/runbooks/redis-failover',
    policySourceUriHelp: '可选，最多 512 字符，留空将清除已配置的来源地址，禁止 javascript:/data: 协议。',
    policySourceUriForbidden: '来源 URI 不允许使用 javascript:、data: 或 vbscript: 协议',
    policySave: '保存策略',
    policyCancel: '取消',
    policySaveSuccess: (title) => `已更新「${title}」的新鲜度策略`,
    policySaveFail: '保存策略失败',
    emptyDocsFiltered: '当前筛选条件下暂无匹配文档',
    dupToolbarSummary: (totalPairs, thresholdPct, scannedChunks) =>
      `检测到 ${totalPairs} 组相似度 >= ${thresholdPct}% 的近似重复分片对（已扫描 ${scannedChunks} 个分片）`,
    dupTruncatedHint: (shown, total) =>
      `当前展示相似度最高的 ${shown} / ${total} 组`,
    dupThresholdLabel: '相似度阈值',
    dupEmpty: (thresholdPct) =>
      `未检测到相似度 >= ${thresholdPct}% 的近似重复分片对`,
    dupJaccardLabel: (pct) => `${pct} Jaccard`,
    dupSameDoc: '同文档重复',
    dupCrossDoc: '跨文档重复',
    dupDocALabel: '文档 A',
    dupDocBLabel: '文档 B',
    dupChunkLabel: (ordinal) => `Chunk #${ordinal}`,
    dupMatchedPreviewLabel: '高相似片段预览',
    dupMaskedNotice: '包含机密文档，片段内容已按权限脱敏',
    openDocAction: '查看文档',
    loadErrorTitle: '知识库新鲜度雷达加载失败',
  },
  en: {
    title: 'KB Freshness Radar',
    subtitle: 'Track document aging, empty-chunk docs, and near-duplicate chunks',
    refresh: 'Refresh',
    readOnlyTag: 'Read-only',
    readOnlyBanner: 'Read-only view. Admin role is required to verify freshness, queue re-indexing, or edit retention policies.',
    readOnlyTooltip: 'Admin role required for write actions (read-only view)',
    degradedNotice: 'Some knowledge base index tables are temporarily unavailable. Showing a degraded snapshot.',
    generatedAtPrefix: 'Snapshot',
    healthScoreLabel: 'KB Health Score',
    healthBands: {
      healthy: 'Healthy',
      watch: 'Watch',
      risk: 'At Risk',
    },
    healthSummary: (totalDocs, scannedChunks) =>
      `${totalDocs} docs | ${scannedChunks} chunks scanned`,
    kpiFresh: 'Fresh',
    kpiAging: 'Aging',
    kpiStale: 'Stale',
    kpiCriticalHint: (count) => `${count} critical stale`,
    kpiStaleCleanHint: '0 critical stale',
    kpiEmpty: 'Empty Docs',
    kpiEmptyHint: 'Zero chunks or blank body',
    kpiDuplicates: 'Near-Duplicate Pairs',
    kpiDuplicatesHint: (pct) => `Jaccard >= ${pct}%`,
    tabDocs: 'Document Freshness & Aging',
    tabDuplicates: 'Near-Duplicate Chunk Pairs',
    filterLabels: {
      all: 'All',
      critical_stale: 'Critical Stale',
      stale: 'Stale',
      aging: 'Aging',
      fresh: 'Fresh',
    },
    statusLabels: {
      fresh: 'Fresh',
      aging: 'Aging',
      stale: 'Stale',
      critical_stale: 'Critical Stale',
    },
    searchPlaceholder: 'Search title, folder, or source URI',
    onlyEmptyLabel: 'Empty docs only',
    clearFilters: 'Reset filters',
    colDocument: 'Document & Preview',
    colStatus: 'Status',
    colAgeProgress: 'Age vs Max Age Policy',
    colMetadata: 'Chunks & Verification',
    colActions: 'Actions',
    confidentialMaskedTag: 'Confidential Masked',
    confidentialTag: 'Confidential',
    emptyDocTag: 'Empty',
    daysUnit: 'd',
    daysLeft: (days) => `${days}d until stale`,
    daysOverdue: (days) => `Overdue by ${days}d`,
    chunksCount: (count) => `${count} chunks`,
    lastVerifiedLabel: 'Verified',
    neverVerified: 'Never verified',
    reindexQueuedLabel: 'Re-index queued',
    actionVerifyFresh: 'Mark Verified Fresh',
    actionQueueReindex: 'Queue Re-Index',
    actionEditPolicy: 'Edit Policy',
    verifySuccess: (title) => `Marked "${title}" as verified fresh`,
    verifyFail: 'Failed to mark document fresh',
    reindexSuccess: (title) => `Queued re-index for "${title}"`,
    reindexFail: 'Failed to queue re-index',
    policyModalTitle: 'Edit Freshness Policy',
    policyDocLabel: 'Document',
    policyMaxAgeLabel: 'Max Age (days)',
    policyMaxAgeHelp: 'Aging starts at 75%, stale at 100%, and critical stale at 150% of max age.',
    policyMaxAgeRequired: 'Max age days is required',
    policyMaxAgeRange: `Enter an integer between ${KB_FRESHNESS_MIN_MAX_AGE_DAYS} and ${KB_FRESHNESS_MAX_MAX_AGE_DAYS}`,
    policyPresetsLabel: 'Presets',
    policySourceUriLabel: 'Canonical Source URI',
    policySourceUriPlaceholder: 'e.g. https://wiki.internal/runbooks/redis-failover',
    policySourceUriHelp: 'Optional, up to 512 chars. Leave empty to clear. Rejects javascript:/data: URIs.',
    policySourceUriForbidden: 'Source URI must not use javascript:, data:, or vbscript: schemes',
    policySave: 'Save Policy',
    policyCancel: 'Cancel',
    policySaveSuccess: (title) => `Updated freshness policy for "${title}"`,
    policySaveFail: 'Failed to update freshness policy',
    emptyDocsFiltered: 'No documents match the current filters',
    dupToolbarSummary: (totalPairs, thresholdPct, scannedChunks) =>
      `${totalPairs} near-duplicate pair(s) >= ${thresholdPct}% Jaccard (${scannedChunks} chunks scanned)`,
    dupTruncatedHint: (shown, total) =>
      `Showing top ${shown} of ${total} highest-similarity pairs`,
    dupThresholdLabel: 'Threshold',
    dupEmpty: (thresholdPct) =>
      `No near-duplicate chunk pairs detected at >= ${thresholdPct}% Jaccard similarity`,
    dupJaccardLabel: (pct) => `${pct} Jaccard`,
    dupSameDoc: 'Same doc',
    dupCrossDoc: 'Cross-doc',
    dupDocALabel: 'Doc A',
    dupDocBLabel: 'Doc B',
    dupChunkLabel: (ordinal) => `Chunk #${ordinal}`,
    dupMatchedPreviewLabel: 'Matched Snippet Preview',
    dupMaskedNotice: 'Confidential document content masked for current role',
    openDocAction: 'Open doc',
    loadErrorTitle: 'Failed to load KB freshness radar',
  },
};

function isAbortLikeError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (err === null || typeof err !== 'object') return false;
  const e = err as { code?: unknown; name?: unknown };
  return e.code === 'ERR_CANCELED' || e.name === 'AbortError';
}

function similaritySeverityClass(similarity: number): string {
  if (similarity >= 0.95) return 'kb-radar__sim-badge--high';
  if (similarity >= 0.88) return 'kb-radar__sim-badge--medium';
  return 'kb-radar__sim-badge--base';
}

function renderStatusIcon(status: KbFreshnessStatus) {
  switch (status) {
    case 'fresh':
      return <CheckCircleOutlined aria-hidden="true" />;
    case 'aging':
      return <ClockCircleOutlined aria-hidden="true" />;
    case 'stale':
      return <WarningOutlined aria-hidden="true" />;
    case 'critical_stale':
      return <ExclamationCircleOutlined aria-hidden="true" />;
  }
}

export function KbFreshnessRadarPanel({
  canManage,
  onOpenDoc,
}: KbFreshnessRadarPanelProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;
  const reducedMotion = useReducedMotion();
  const raceGuard = useRaceGuard();

  const [activeTab, setActiveTab] = useState<KbFreshnessRadarTab>('docs');
  const [statusFilter, setStatusFilter] =
    useState<KbFreshnessFilterStatus>('all');
  const [searchDraft, setSearchDraft] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [onlyEmpty, setOnlyEmpty] = useState(false);
  const [duplicateThreshold, setDuplicateThreshold] = useState<number>(
    KB_DUPLICATE_DEFAULT_THRESHOLD,
  );
  const [reloadTick, setReloadTick] = useState(0);

  const [radar, setRadar] = useState<KbWatchRadarResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [verifyingDocId, setVerifyingDocId] = useState<string | null>(null);
  const [reindexingDocId, setReindexingDocId] = useState<string | null>(null);
  const [editingDoc, setEditingDoc] =
    useState<KbWatchDocFreshnessItem | null>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyForm] = Form.useForm<PolicyFormValues>();

  // Strict fail-closed RBAC: explicit canManage=false always disables writes;
  // server canManage=false also enforces read-only even if prop is true.
  const effectiveCanManage = useMemo(() => {
    if (canManage === false) return false;
    if (canManage === true) {
      return radar ? radar.canManage !== false : true;
    }
    return radar?.canManage === true;
  }, [canManage, radar]);

  const triggerReload = useCallback(() => {
    setReloadTick((prev) => prev + 1);
  }, []);

  useEffect(() => {
    const seq = raceGuard.next();
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);

    getKbWatchRadar(
      {
        status: statusFilter === 'all' ? undefined : statusFilter,
        search: appliedSearch.trim() || undefined,
        onlyEmpty: onlyEmpty ? true : undefined,
        duplicateThreshold,
      },
      controller.signal,
    )
      .then((response) => {
        if (!raceGuard.isLatest(seq)) return;
        setRadar(response);
      })
      .catch((err: unknown) => {
        if (
          !raceGuard.isLatest(seq) ||
          controller.signal.aborted ||
          isAbortLikeError(err)
        ) {
          return;
        }
        setLoadError(err);
      })
      .finally(() => {
        if (raceGuard.isLatest(seq)) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [statusFilter, appliedSearch, onlyEmpty, duplicateThreshold, reloadTick, raceGuard]);

  const handleVerifyFresh = useCallback(
    async (doc: KbWatchDocFreshnessItem) => {
      if (!effectiveCanManage) return;
      setVerifyingDocId(doc.docId);
      try {
        await verifyKbDocFresh(doc.docId);
        message.success(copy.verifySuccess(doc.title));
        triggerReload();
      } catch (err: unknown) {
        showApiError(err, getErrMsg(err, copy.verifyFail));
      } finally {
        setVerifyingDocId((cur) => (cur === doc.docId ? null : cur));
      }
    },
    [copy, effectiveCanManage, triggerReload],
  );

  const handleQueueReindex = useCallback(
    async (doc: KbWatchDocFreshnessItem) => {
      if (!effectiveCanManage) return;
      setReindexingDocId(doc.docId);
      try {
        await requestKbDocReindex(doc.docId);
        message.success(copy.reindexSuccess(doc.title));
        triggerReload();
      } catch (err: unknown) {
        showApiError(err, getErrMsg(err, copy.reindexFail));
      } finally {
        setReindexingDocId((cur) => (cur === doc.docId ? null : cur));
      }
    },
    [copy, effectiveCanManage, triggerReload],
  );

  const handleOpenPolicyModal = useCallback(
    (doc: KbWatchDocFreshnessItem) => {
      if (!effectiveCanManage) return;
      setEditingDoc(doc);
      policyForm.setFieldsValue({
        maxAgeDays: doc.maxAgeDays || KB_FRESHNESS_DEFAULT_MAX_AGE_DAYS,
        sourceUri: doc.sourceUri ?? '',
      });
    },
    [effectiveCanManage, policyForm],
  );

  const handleClosePolicyModal = useCallback(() => {
    setEditingDoc(null);
    policyForm.resetFields();
  }, [policyForm]);

  const handleSavePolicy = useCallback(async () => {
    if (!effectiveCanManage || !editingDoc) return;
    let values: PolicyFormValues;
    try {
      values = await policyForm.validateFields();
    } catch {
      return;
    }

    const trimmedUri = (values.sourceUri ?? '').trim();
    if (trimmedUri && hasForbiddenUriScheme(trimmedUri)) {
      policyForm.setFields([
        { name: 'sourceUri', errors: [copy.policySourceUriForbidden] },
      ]);
      return;
    }

    setSavingPolicy(true);
    try {
      await upsertKbFreshnessPolicy(editingDoc.docId, {
        maxAgeDays: values.maxAgeDays,
        sourceUri: trimmedUri.length > 0 ? trimmedUri : null,
      });
      message.success(copy.policySaveSuccess(editingDoc.title));
      handleClosePolicyModal();
      triggerReload();
    } catch (err: unknown) {
      showApiError(err, getErrMsg(err, copy.policySaveFail));
    } finally {
      setSavingPolicy(false);
    }
  }, [
    copy,
    editingDoc,
    effectiveCanManage,
    handleClosePolicyModal,
    policyForm,
    triggerReload,
  ]);

  const handleResetFilters = useCallback(() => {
    setStatusFilter('all');
    setSearchDraft('');
    setAppliedSearch('');
    setOnlyEmpty(false);
  }, []);

  const healthScore = clampHealthScore(radar?.healthScore ?? 0);
  const healthBand = resolveHealthBand(healthScore);
  const gaugeDashOffset =
    GAUGE_CIRCUMFERENCE * (1 - healthScore / 100);
  const staleCombinedCount =
    (radar?.staleCount ?? 0) + (radar?.criticalStaleCount ?? 0);
  const effectiveThresholdPct = Math.round(
    (radar?.duplicateThreshold ?? duplicateThreshold) * 100,
  );

  const columns: ColumnsType<KbWatchDocFreshnessItem> = useMemo(
    () => [
      {
        title: copy.colDocument,
        key: 'document',
        width: 340,
        render: (_value, row) => {
          const safeHttp = isSafeExternalHttpUri(row.sourceUri);
          return (
            <div className="kb-radar__doc-cell">
              <div className="kb-radar__doc-title-row">
                {onOpenDoc ? (
                  <button
                    type="button"
                    className="kb-radar__doc-title-btn"
                    onClick={() => onOpenDoc(row.docId)}
                  >
                    {row.title}
                  </button>
                ) : (
                  <span className="kb-radar__doc-title-text">{row.title}</span>
                )}
                {row.folder ? <Tag>{row.folder}</Tag> : null}
                {row.previewMasked ? (
                  <Tag
                    icon={<LockOutlined />}
                    color="warning"
                    data-testid={`doc-masked-badge-${row.docId}`}
                  >
                    {copy.confidentialMaskedTag}
                  </Tag>
                ) : row.confidential ? (
                  <Tag
                    icon={<SafetyOutlined />}
                    color="red"
                    data-testid={`doc-confidential-badge-${row.docId}`}
                  >
                    {copy.confidentialTag}
                  </Tag>
                ) : null}
                {row.isEmpty ? (
                  <Tag icon={<FileExclamationOutlined />} color="orange">
                    {copy.emptyDocTag}
                  </Tag>
                ) : null}
              </div>

              {row.previewMasked ? (
                <div
                  className="kb-radar__doc-preview--masked"
                  data-testid={`doc-masked-preview-${row.docId}`}
                >
                  <LockOutlined aria-hidden="true" />
                  <span>
                    {row.preview || KB_FRESHNESS_REDACTED_PLACEHOLDER}
                  </span>
                </div>
              ) : row.preview ? (
                <p className="kb-radar__doc-preview">{row.preview}</p>
              ) : null}

              {row.sourceUri ? (
                safeHttp ? (
                  <a
                    href={row.sourceUri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="kb-radar__source-link"
                  >
                    {row.sourceUri}
                  </a>
                ) : (
                  <span className="kb-radar__source-uri">{row.sourceUri}</span>
                )
              ) : null}
            </div>
          );
        },
      },
      {
        title: copy.colStatus,
        dataIndex: 'status',
        key: 'status',
        width: 132,
        render: (status: KbFreshnessStatus) => (
          <span
            className={`kb-radar__status-pill kb-radar__status-pill--${status}`}
          >
            {renderStatusIcon(status)}
            <span>{copy.statusLabels[status]}</span>
          </span>
        ),
      },
      {
        title: copy.colAgeProgress,
        key: 'ageProgress',
        width: 196,
        render: (_value, row) => {
          const ratioPct = computeAgeRatioPct(row.ageDays, row.maxAgeDays);
          const barWidth = clampBarPct(ratioPct);
          const ageText = formatAgeDaysValue(row.ageDays);
          const isOverdue = row.daysUntilStale <= 0;
          const deltaDays = formatAgeDaysValue(Math.abs(row.daysUntilStale));

          return (
            <div className="kb-radar__age-cell">
              <div className="kb-radar__age-header">
                <span className="kb-radar__age-ratio">
                  {ageText} / {row.maxAgeDays} {copy.daysUnit}
                </span>
                <span className="kb-radar__age-pct">{ratioPct}%</span>
              </div>
              <div
                className="kb-radar__age-track"
                role="progressbar"
                aria-label={`${row.title} ${copy.colAgeProgress}`}
                aria-valuemin={0}
                aria-valuemax={row.maxAgeDays}
                aria-valuenow={Math.round(row.ageDays)}
                data-testid={`doc-age-bar-${row.docId}`}
              >
                <div
                  className={`kb-radar__age-fill kb-radar__age-fill--${row.status}`}
                  style={{ width: `${barWidth}%` }}
                />
              </div>
              <span
                className={`kb-radar__age-sub${
                  isOverdue ? ' kb-radar__age-sub--overdue' : ''
                }`}
              >
                {isOverdue
                  ? copy.daysOverdue(deltaDays)
                  : copy.daysLeft(deltaDays)}
              </span>
            </div>
          );
        },
      },
      {
        title: copy.colMetadata,
        key: 'metadata',
        width: 210,
        render: (_value, row) => (
          <div className="kb-radar__meta-cell">
            <div className="kb-radar__meta-line">
              <span>{copy.chunksCount(row.chunkCount)}</span>
            </div>
            <div className="kb-radar__meta-line">
              <span>{copy.lastVerifiedLabel}:</span>
              {row.lastVerifiedAt ? (
                <Tooltip title={formatDateTime(row.lastVerifiedAt)}>
                  <span>{formatRelativeTime(row.lastVerifiedAt)}</span>
                </Tooltip>
              ) : (
                <span>{copy.neverVerified}</span>
              )}
            </div>
            {row.reindexRequestedAt ? (
              <div className="kb-radar__meta-line">
                <Tag color="blue">
                  {copy.reindexQueuedLabel} ({formatRelativeTime(row.reindexRequestedAt)})
                </Tag>
              </div>
            ) : null}
          </div>
        ),
      },
      {
        title: copy.colActions,
        key: 'actions',
        width: 270,
        render: (_value, row) => {
          const isVerifying = verifyingDocId === row.docId;
          const isReindexing = reindexingDocId === row.docId;
          const disabledTooltip = effectiveCanManage
            ? undefined
            : copy.readOnlyTooltip;

          const verifyBtn = (
            <Button
              size="small"
              icon={<CheckCircleOutlined />}
              loading={isVerifying}
              disabled={!effectiveCanManage || isReindexing}
              data-testid={`action-verify-${row.docId}`}
              onClick={() => {
                void handleVerifyFresh(row);
              }}
            >
              {copy.actionVerifyFresh}
            </Button>
          );

          const reindexBtn = (
            <Button
              size="small"
              icon={<SyncOutlined />}
              loading={isReindexing}
              disabled={!effectiveCanManage || isVerifying}
              data-testid={`action-reindex-${row.docId}`}
              onClick={() => {
                void handleQueueReindex(row);
              }}
            >
              {copy.actionQueueReindex}
            </Button>
          );

          const editPolicyBtn = (
            <Button
              size="small"
              icon={<SettingOutlined />}
              disabled={!effectiveCanManage}
              data-testid={`action-edit-policy-${row.docId}`}
              onClick={() => handleOpenPolicyModal(row)}
            >
              {copy.actionEditPolicy}
            </Button>
          );

          if (!effectiveCanManage) {
            return (
              <div className="kb-radar__actions">
                <Tooltip title={disabledTooltip}>
                  <span className="kb-radar__tooltip-wrap" tabIndex={0}>
                    {verifyBtn}
                  </span>
                </Tooltip>
                <Tooltip title={disabledTooltip}>
                  <span className="kb-radar__tooltip-wrap" tabIndex={0}>
                    {reindexBtn}
                  </span>
                </Tooltip>
                <Tooltip title={disabledTooltip}>
                  <span className="kb-radar__tooltip-wrap" tabIndex={0}>
                    {editPolicyBtn}
                  </span>
                </Tooltip>
              </div>
            );
          }

          return (
            <div className="kb-radar__actions">
              {verifyBtn}
              {reindexBtn}
              {editPolicyBtn}
            </div>
          );
        },
      },
    ],
    [
      copy,
      effectiveCanManage,
      handleOpenPolicyModal,
      handleQueueReindex,
      handleVerifyFresh,
      onOpenDoc,
      reindexingDocId,
      verifyingDocId,
    ],
  );

  const statusSegmentedOptions = useMemo(
    () => [
      {
        label: `${copy.filterLabels.all} (${radar?.totalDocs ?? 0})`,
        value: 'all' as KbFreshnessFilterStatus,
      },
      {
        label: `${copy.filterLabels.critical_stale} (${radar?.criticalStaleCount ?? 0})`,
        value: 'critical_stale' as KbFreshnessFilterStatus,
      },
      {
        label: `${copy.filterLabels.stale} (${radar?.staleCount ?? 0})`,
        value: 'stale' as KbFreshnessFilterStatus,
      },
      {
        label: `${copy.filterLabels.aging} (${radar?.agingCount ?? 0})`,
        value: 'aging' as KbFreshnessFilterStatus,
      },
      {
        label: `${copy.filterLabels.fresh} (${radar?.freshCount ?? 0})`,
        value: 'fresh' as KbFreshnessFilterStatus,
      },
    ],
    [copy.filterLabels, radar],
  );

  const thresholdOptions = useMemo(
    () =>
      KB_DUPLICATE_THRESHOLD_PRESETS.map((val) => ({
        label: `${Math.round(val * 100)}%`,
        value: val,
      })),
    [],
  );

  const renderDuplicateCard = (pair: KbWatchDuplicatePair) => {
    const isSameDoc = pair.docAId === pair.docBId;
    const simPct = formatSimilarityPct(pair.similarity);
    const previewText = pair.previewMasked
      ? pair.preview || KB_FRESHNESS_REDACTED_PLACEHOLDER
      : pair.preview;

    return (
      <article
        key={`${pair.chunkAId}-${pair.chunkBId}`}
        className="kb-radar__dup-card"
        data-testid={`dup-pair-${pair.chunkAId}-${pair.chunkBId}`}
      >
        <div className="kb-radar__dup-card-head">
          <div className="kb-radar__dup-badges">
            <span
              className={`kb-radar__sim-badge ${similaritySeverityClass(pair.similarity)}`}
            >
              <CopyOutlined aria-hidden="true" />
              <span>{copy.dupJaccardLabel(simPct)}</span>
            </span>
            <Tag>{isSameDoc ? copy.dupSameDoc : copy.dupCrossDoc}</Tag>
            {pair.previewMasked ? (
              <Tag icon={<LockOutlined />} color="warning">
                {copy.confidentialMaskedTag}
              </Tag>
            ) : pair.confidential ? (
              <Tag icon={<SafetyOutlined />} color="red">
                {copy.confidentialTag}
              </Tag>
            ) : null}
          </div>
          {pair.previewMasked ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.dupMaskedNotice}
            </Text>
          ) : null}
        </div>

        <div className="kb-radar__dup-compare">
          <div className="kb-radar__dup-side">
            <div className="kb-radar__dup-side-head">
              <span className="kb-radar__dup-side-tag">
                {copy.dupDocALabel}
              </span>
              <span className="kb-radar__dup-chunk-ord">
                {copy.dupChunkLabel(pair.chunkAOrdinal)}
              </span>
            </div>
            <div className="kb-radar__dup-doc-title">
              {onOpenDoc ? (
                <button
                  type="button"
                  className="kb-radar__doc-title-btn"
                  onClick={() => onOpenDoc(pair.docAId)}
                >
                  {pair.docATitle}
                </button>
              ) : (
                pair.docATitle
              )}
            </div>
            <div
              className={`kb-radar__dup-snippet${
                pair.previewMasked ? ' kb-radar__dup-snippet--masked' : ''
              }`}
              data-testid={`dup-preview-a-${pair.chunkAId}`}
            >
              {pair.previewMasked ? <LockOutlined aria-hidden="true" /> : null}
              <span>{previewText}</span>
            </div>
          </div>

          <div className="kb-radar__dup-side">
            <div className="kb-radar__dup-side-head">
              <span className="kb-radar__dup-side-tag">
                {copy.dupDocBLabel}
              </span>
              <span className="kb-radar__dup-chunk-ord">
                {copy.dupChunkLabel(pair.chunkBOrdinal)}
              </span>
            </div>
            <div className="kb-radar__dup-doc-title">
              {onOpenDoc ? (
                <button
                  type="button"
                  className="kb-radar__doc-title-btn"
                  onClick={() => onOpenDoc(pair.docBId)}
                >
                  {pair.docBTitle}
                </button>
              ) : (
                pair.docBTitle
              )}
            </div>
            <div
              className={`kb-radar__dup-snippet${
                pair.previewMasked ? ' kb-radar__dup-snippet--masked' : ''
              }`}
              data-testid={`dup-preview-b-${pair.chunkBId}`}
            >
              {pair.previewMasked ? <LockOutlined aria-hidden="true" /> : null}
              <span>{previewText}</span>
            </div>
          </div>
        </div>
      </article>
    );
  };

  return (
    <section
      className="kb-radar"
      data-testid="kb-freshness-radar-panel"
      aria-label={copy.title}
    >
      {/* 1. KB Health & Aging KPI Header */}
      <div className="kb-radar__surface">
        <div className="kb-radar__header-top">
          <div className="kb-radar__title-block">
            <div className="kb-radar__title-row">
              <RadarChartOutlined aria-hidden="true" />
              <h2 className="kb-radar__title">{copy.title}</h2>
              {!effectiveCanManage ? (
                <Tag
                  icon={<LockOutlined />}
                  data-testid="kb-radar-readonly-tag"
                >
                  {copy.readOnlyTag}
                </Tag>
              ) : null}
            </div>
            <p className="kb-radar__subtitle">{copy.subtitle}</p>
          </div>

          <div className="kb-radar__header-actions">
            {radar?.generatedAt ? (
              <Tooltip title={formatDateTime(radar.generatedAt)}>
                <span className="kb-radar__meta-time">
                  {copy.generatedAtPrefix}: {formatRelativeTime(radar.generatedAt)}
                </span>
              </Tooltip>
            ) : null}
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={triggerReload}
              data-testid="kb-radar-refresh-btn"
            >
              {copy.refresh}
            </Button>
          </div>
        </div>

        {radar?.degraded ? (
          <Alert
            type="warning"
            showIcon
            title={copy.degradedNotice}
            style={{ marginBottom: 16 }}
            data-testid="kb-radar-degraded-alert"
          />
        ) : null}

        {loadError && !radar ? (
          <StateError
            error={loadError}
            title={copy.loadErrorTitle}
            onRetry={triggerReload}
          />
        ) : loading && !radar ? (
          <Skeleton active paragraph={{ rows: 3 }} />
        ) : (
          <div className="kb-radar__kpi-grid">
            {/* Health Score Gauge (0..100) */}
            <div
              className="kb-radar__gauge-card"
              role="meter"
              aria-label={copy.healthScoreLabel}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={healthScore}
              data-testid="kb-radar-health-gauge"
            >
              <div className="kb-radar__gauge-svg-wrap">
                <svg
                  className="kb-radar__gauge-svg"
                  viewBox="0 0 76 76"
                  aria-hidden="true"
                >
                  <circle
                    className="kb-radar__gauge-track"
                    cx="38"
                    cy="38"
                    r={GAUGE_RADIUS}
                  />
                  <circle
                    className={`kb-radar__gauge-arc kb-radar__gauge-arc--${healthBand}`}
                    cx="38"
                    cy="38"
                    r={GAUGE_RADIUS}
                    strokeDasharray={GAUGE_CIRCUMFERENCE}
                    strokeDashoffset={gaugeDashOffset}
                    style={
                      reducedMotion ? { transitionDuration: '0ms' } : undefined
                    }
                  />
                </svg>
                <div className="kb-radar__gauge-value">
                  <span
                    className="kb-radar__gauge-number"
                    data-testid="kb-radar-health-score"
                  >
                    {healthScore}
                  </span>
                  <span className="kb-radar__gauge-denom">/ 100</span>
                </div>
              </div>
              <div className="kb-radar__gauge-info">
                <span className="kb-radar__gauge-label">
                  {copy.healthScoreLabel}
                </span>
                <span
                  className={`kb-radar__band-pill kb-radar__band-pill--${healthBand}`}
                >
                  {copy.healthBands[healthBand]}
                </span>
                <span className="kb-radar__gauge-sub">
                  {copy.healthSummary(
                    radar?.totalDocs ?? 0,
                    radar?.scannedChunkCount ?? 0,
                  )}
                </span>
              </div>
            </div>

            {/* Fresh KPI */}
            <button
              type="button"
              className={`kb-radar__kpi-tile${
                activeTab === 'docs' && statusFilter === 'fresh' && !onlyEmpty
                  ? ' kb-radar__kpi-tile--active'
                  : ''
              }`}
              data-testid="kpi-fresh"
              onClick={() => {
                setActiveTab('docs');
                setOnlyEmpty(false);
                setStatusFilter('fresh');
              }}
            >
              <span className="kb-radar__kpi-label">{copy.kpiFresh}</span>
              <span className="kb-radar__kpi-count kb-radar__kpi-count--fresh">
                {radar?.freshCount ?? 0}
              </span>
              <span className="kb-radar__kpi-hint">
                {copy.statusLabels.fresh}
              </span>
            </button>

            {/* Aging KPI */}
            <button
              type="button"
              className={`kb-radar__kpi-tile${
                activeTab === 'docs' && statusFilter === 'aging' && !onlyEmpty
                  ? ' kb-radar__kpi-tile--active'
                  : ''
              }`}
              data-testid="kpi-aging"
              onClick={() => {
                setActiveTab('docs');
                setOnlyEmpty(false);
                setStatusFilter('aging');
              }}
            >
              <span className="kb-radar__kpi-label">{copy.kpiAging}</span>
              <span className="kb-radar__kpi-count kb-radar__kpi-count--aging">
                {radar?.agingCount ?? 0}
              </span>
              <span className="kb-radar__kpi-hint">75% - 99%</span>
            </button>

            {/* Stale + Critical Stale KPI */}
            <button
              type="button"
              className={`kb-radar__kpi-tile${
                activeTab === 'docs' &&
                (statusFilter === 'stale' ||
                  statusFilter === 'critical_stale') &&
                !onlyEmpty
                  ? ' kb-radar__kpi-tile--active'
                  : ''
              }`}
              data-testid="kpi-stale"
              onClick={() => {
                setActiveTab('docs');
                setOnlyEmpty(false);
                setStatusFilter(
                  (radar?.criticalStaleCount ?? 0) > 0
                    ? 'critical_stale'
                    : 'stale',
                );
              }}
            >
              <span className="kb-radar__kpi-label">{copy.kpiStale}</span>
              <span className="kb-radar__kpi-count kb-radar__kpi-count--stale">
                {staleCombinedCount}
              </span>
              <span className="kb-radar__kpi-hint">
                {(radar?.criticalStaleCount ?? 0) > 0
                  ? copy.kpiCriticalHint(radar?.criticalStaleCount ?? 0)
                  : copy.kpiStaleCleanHint}
              </span>
            </button>

            {/* Empty Docs KPI */}
            <button
              type="button"
              className={`kb-radar__kpi-tile${
                activeTab === 'docs' && onlyEmpty
                  ? ' kb-radar__kpi-tile--active'
                  : ''
              }`}
              data-testid="kpi-empty"
              onClick={() => {
                setActiveTab('docs');
                setStatusFilter('all');
                setOnlyEmpty((prev) => !prev);
              }}
            >
              <span className="kb-radar__kpi-label">{copy.kpiEmpty}</span>
              <span className="kb-radar__kpi-count">
                {radar?.emptyDocCount ?? 0}
              </span>
              <span className="kb-radar__kpi-hint">{copy.kpiEmptyHint}</span>
            </button>

            {/* Near-Duplicate Chunk Pairs KPI */}
            <button
              type="button"
              className={`kb-radar__kpi-tile${
                activeTab === 'duplicates' ? ' kb-radar__kpi-tile--active' : ''
              }`}
              data-testid="kpi-duplicates"
              onClick={() => setActiveTab('duplicates')}
            >
              <span className="kb-radar__kpi-label">{copy.kpiDuplicates}</span>
              <span className="kb-radar__kpi-count kb-radar__kpi-count--dup">
                {radar?.duplicatePairCount ?? 0}
              </span>
              <span className="kb-radar__kpi-hint">
                {copy.kpiDuplicatesHint(effectiveThresholdPct)}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Inline error on subsequent reload when stale snapshot exists */}
      {loadError && radar ? (
        <StateError
          error={loadError}
          title={copy.loadErrorTitle}
          onRetry={triggerReload}
        />
      ) : null}

      {/* 2 & 3. Main Tabs: Document Freshness Table + Near-Duplicate Chunk Inspector */}
      {radar ? (
        <div className="kb-radar__surface">
          <Tabs
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as KbFreshnessRadarTab)}
            items={[
              {
                key: 'docs',
                label: (
                  <Space size={6}>
                    <span>{copy.tabDocs}</span>
                    <Badge
                      count={radar.docs.length}
                      showZero
                      overflowCount={999}
                      color="var(--acf-color-primary)"
                    />
                  </Space>
                ),
                children: (
                  <div>
                    {!effectiveCanManage ? (
                      <Alert
                        type="info"
                        showIcon
                        icon={<LockOutlined />}
                        title={copy.readOnlyBanner}
                        className="kb-radar__readonly-banner"
                        data-testid="kb-radar-readonly-banner"
                      />
                    ) : null}

                    <div className="kb-radar__toolbar">
                      <div className="kb-radar__toolbar-left">
                        <Segmented
                          options={statusSegmentedOptions}
                          value={statusFilter}
                          onChange={(val) =>
                            setStatusFilter(val as KbFreshnessFilterStatus)
                          }
                          data-testid="kb-radar-status-filter"
                        />
                      </div>

                      <div className="kb-radar__toolbar-right">
                        <Input.Search
                          allowClear
                          value={searchDraft}
                          maxLength={KB_FRESHNESS_SEARCH_MAX_LEN}
                          placeholder={copy.searchPlaceholder}
                          style={{ width: 240 }}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSearchDraft(val);
                            if (val.trim() === '' && appliedSearch !== '') {
                              setAppliedSearch('');
                            }
                          }}
                          onSearch={(val) => setAppliedSearch(val.trim())}
                          data-testid="kb-radar-search-input"
                        />
                        <Space size={6}>
                          <Switch
                            size="small"
                            checked={onlyEmpty}
                            onChange={setOnlyEmpty}
                            aria-label={copy.onlyEmptyLabel}
                            data-testid="kb-radar-empty-switch"
                          />
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.onlyEmptyLabel}
                          </Text>
                        </Space>
                        {statusFilter !== 'all' ||
                        appliedSearch !== '' ||
                        onlyEmpty ? (
                          <Button size="small" onClick={handleResetFilters}>
                            {copy.clearFilters}
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    <Table<KbWatchDocFreshnessItem>
                      rowKey="docId"
                      size="middle"
                      loading={loading}
                      columns={columns}
                      dataSource={radar.docs}
                      scroll={{ x: 1080 }}
                      pagination={{
                        pageSize: 10,
                        hideOnSinglePage: true,
                        showSizeChanger: false,
                      }}
                      locale={{
                        emptyText: <Empty description={copy.emptyDocsFiltered} />,
                      }}
                      data-testid="kb-radar-docs-table"
                    />
                  </div>
                ),
              },
              {
                key: 'duplicates',
                label: (
                  <Space size={6}>
                    <span>{copy.tabDuplicates}</span>
                    <Badge
                      count={radar.duplicatePairCount}
                      showZero
                      overflowCount={999}
                      color={
                        radar.duplicatePairCount > 0
                          ? 'var(--acf-color-warning)'
                          : 'var(--acf-color-text-tertiary)'
                      }
                    />
                  </Space>
                ),
                children: (
                  <div data-testid="kb-radar-duplicates-tab">
                    <div className="kb-radar__dup-toolbar">
                      <div>
                        <div className="kb-radar__dup-summary">
                          {copy.dupToolbarSummary(
                            radar.duplicatePairCount,
                            effectiveThresholdPct,
                            radar.scannedChunkCount,
                          )}
                        </div>
                        {radar.duplicatePairCount >
                        radar.duplicatePairs.length ? (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.dupTruncatedHint(
                              radar.duplicatePairs.length,
                              radar.duplicatePairCount,
                            )}
                          </Text>
                        ) : null}
                      </div>
                      <Space size={8}>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {copy.dupThresholdLabel}
                        </Text>
                        <Segmented
                          size="small"
                          options={thresholdOptions}
                          value={duplicateThreshold}
                          onChange={(val) =>
                            setDuplicateThreshold(Number(val))
                          }
                          data-testid="kb-radar-dup-threshold"
                        />
                      </Space>
                    </div>

                    {radar.duplicatePairs.length === 0 ? (
                      <Empty
                        description={copy.dupEmpty(effectiveThresholdPct)}
                      />
                    ) : (
                      <div className="kb-radar__dup-list">
                        {radar.duplicatePairs.map(renderDuplicateCard)}
                      </div>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </div>
      ) : null}

      {/* Edit Freshness Policy Modal (ADMIN-gated) */}
      <Modal
        open={editingDoc !== null}
        title={copy.policyModalTitle}
        okText={copy.policySave}
        cancelText={copy.policyCancel}
        confirmLoading={savingPolicy}
        onOk={() => {
          void handleSavePolicy();
        }}
        onCancel={handleClosePolicyModal}
        destroyOnHidden
      >
        {editingDoc ? (
          <Form<PolicyFormValues>
            form={policyForm}
            layout="vertical"
            initialValues={{
              maxAgeDays:
                editingDoc.maxAgeDays || KB_FRESHNESS_DEFAULT_MAX_AGE_DAYS,
              sourceUri: editingDoc.sourceUri ?? '',
            }}
          >
            <Form.Item label={copy.policyDocLabel}>
              <Text strong>{editingDoc.title}</Text>
            </Form.Item>

            <Form.Item
              name="maxAgeDays"
              label={copy.policyMaxAgeLabel}
              extra={copy.policyMaxAgeHelp}
              rules={[
                { required: true, message: copy.policyMaxAgeRequired },
                {
                  type: 'number',
                  min: KB_FRESHNESS_MIN_MAX_AGE_DAYS,
                  max: KB_FRESHNESS_MAX_MAX_AGE_DAYS,
                  message: copy.policyMaxAgeRange,
                },
              ]}
            >
              <InputNumber
                min={KB_FRESHNESS_MIN_MAX_AGE_DAYS}
                max={KB_FRESHNESS_MAX_MAX_AGE_DAYS}
                precision={0}
                style={{ width: '100%' }}
                data-testid="policy-max-age-input"
              />
            </Form.Item>

            <Space
              size={6}
              wrap
              style={{ marginTop: -8, marginBottom: 16 }}
              aria-label={copy.policyPresetsLabel}
            >
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.policyPresetsLabel}:
              </Text>
              {MAX_AGE_PRESETS.map((days) => (
                <Button
                  key={days}
                  size="small"
                  onClick={() => policyForm.setFieldValue('maxAgeDays', days)}
                >
                  {days} {copy.daysUnit}
                </Button>
              ))}
            </Space>

            <Form.Item
              name="sourceUri"
              label={copy.policySourceUriLabel}
              extra={copy.policySourceUriHelp}
              rules={[
                {
                  validator: async (_rule, value: string | undefined) => {
                    const trimmed = (value ?? '').trim();
                    if (trimmed && hasForbiddenUriScheme(trimmed)) {
                      throw new Error(copy.policySourceUriForbidden);
                    }
                  },
                },
              ]}
            >
              <Input
                maxLength={KB_FRESHNESS_SOURCE_URI_MAX_LEN}
                allowClear
                placeholder={copy.policySourceUriPlaceholder}
                data-testid="policy-source-uri-input"
              />
            </Form.Item>
          </Form>
        ) : null}
      </Modal>
    </section>
  );
}

export default KbFreshnessRadarPanel;
