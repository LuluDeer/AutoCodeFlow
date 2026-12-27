// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2312 > 900、MemoryCrystallizerPanel@L612 函数体 1825 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Memory Decay Radar, Contradiction Auto-Triage & SOP Crystallizer Panel.
 *
 * Paired with `apps/admin-api/src/modules/memory-governance`
 * (`/api/memory-governance/crystallizer/*`):
 *  1. Memory Decay Distribution & Stale Candidates Radar (`GET /radar`):
 *     half-life slider (`7..180` days), Fresh / Aging / Stale KPI strip,
 *     stale memory selection table with retention score bar, and ADMIN-gated
 *     two-step "Preview Stale Archive (Dry-Run)" -> "Confirm Archive" modal
 *     (`POST /archive-stale`).
 *  2. Contradiction Auto-Triage Cards: side-by-side conflicting memory pairs
 *     highlighting opposing directives (`polarity_conflict`) or conflicting
 *     values (`value_conflict`) with confidence & subject overlap metrics.
 *  3. Episodic-to-SOP Skill Crystallizer Drawer (`POST /preview-sop`): click
 *     any detected episodic cluster or custom-selected memories to inspect a
 *     structured procedural SOP draft (`suggestedSlug`, `title`,
 *     `triggerCondition`, numbered `steps[]`, `confidencePct`, `contentSha256`)
 *     and copy Markdown or JSON honestly via `utils/clipboard`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Skeleton,
  Slider,
  Space,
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
  DeleteOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  FileTextOutlined,
  LockOutlined,
  RadarChartOutlined,
  ReloadOutlined,
  SafetyOutlined,
  SwapOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import {
  archiveStaleMemories,
  getMemoryDecayRadar,
  MEMORY_ARCHIVE_MAX_BATCH_SIZE,
  MEMORY_ARCHIVE_REASON_MAX_LEN,
  MEMORY_DECAY_DEFAULT_HALF_LIFE_DAYS,
  MEMORY_DECAY_DEFAULT_STALE_THRESHOLD,
  MEMORY_DECAY_HALF_LIFE_PRESETS,
  MEMORY_DECAY_MAX_HALF_LIFE_DAYS,
  MEMORY_DECAY_MIN_HALF_LIFE_DAYS,
  MEMORY_SOP_MAX_MEMORY_IDS,
  MEMORY_SOP_TITLE_HINT_MAX_LEN,
  previewSopFromMemories,
} from '../../../api/memoryCrystallizer';
import StateError from '../../../components/StateError';
import { isAdminUser, useAuthStore } from '../../../store/auth';
import { copyText } from '../../../utils/clipboard';
import { getErrMsg, showApiError } from '../../../utils/error';
import { useRaceGuard } from '../../../utils/raceGuard';
import { formatDateTime, formatRelativeTime } from '../../../utils/timeFormat';
import { message } from '../../../utils/toast';
import {
  buildSopDraftJson,
  buildSopDraftMarkdown,
  clampSliderHalfLifeDays,
  clampUnitPct,
  formatIdleDays,
  formatPercentValue,
  formatScorePct,
  shortSha256,
  splitHighlightSegments,
  type ArchiveStaleMemoriesResultDto,
  type ArchiveStaleSkipReason,
  type ContradictionSeverityFilter,
  type ContradictionTypeFilter,
  type CrystallizedMemoryOutcome,
  type CrystallizedSopDraftDto,
  type CrystallizedSopStepPhase,
  type EpisodicClusterCandidateDto,
  type MemoryContradictionPairDto,
  type MemoryContradictionSeverity,
  type MemoryContradictionType,
  type MemoryCrystallizerPanelProps,
  type MemoryCrystallizerTab,
  type MemoryDecayCandidateDto,
  type MemoryDecayRadarResponseDto,
  type MemoryDecayTier,
  type MemoryDecayViewMode,
  type MemoryKindValue,
  type MemoryScopeValue,
  type PreviewSopFromMemoryInput,
  type SopDrawerViewMode,
} from './memoryCrystallizerTypes';
import './memory-crystallizer.css';

const { Text } = Typography;

const SLIDER_DEBOUNCE_MS = 220;

interface SopRequestContext {
  sourceLabel: string;
  clusterId?: string;
  memoryIds?: string[];
  employeeId?: string;
  placeholderTitle?: string;
}

interface CrystallizerCopy {
  title: string;
  subtitle: string;
  refresh: string;
  readOnlyTag: string;
  readOnlyBanner: string;
  adminOnlyTooltip: string;
  degradedNotice: string;
  generatedAtPrefix: string;
  loadErrorTitle: string;
  halfLifeLabel: string;
  halfLifeHint: (halfLifeDays: number, staleThresholdPct: string) => string;
  daysSuffix: string;
  kpiAvgRetention: string;
  kpiScannedHint: (scanned: number) => string;
  kpiFresh: string;
  kpiAging: string;
  kpiStale: string;
  kpiFreshHint: (thresholdPct: string) => string;
  kpiAgingHint: string;
  kpiStaleHint: (thresholdPct: string) => string;
  distBarAria: string;
  tabDecay: string;
  tabContradictions: string;
  tabClusters: string;
  viewStaleOnly: string;
  viewAllScored: string;
  searchPlaceholder: string;
  selectAllStale: string;
  clearSelection: string;
  selectedSummary: (totalSelected: number, staleSelected: number, maxBatch: number) => string;
  crystallizeSelectedBtn: (count: number) => string;
  crystallizeLimitHint: (maxCount: number) => string;
  previewArchiveBtn: (selectedStaleCount: number) => string;
  colMemory: string;
  colRetention: string;
  colActivity: string;
  colActions: string;
  actionCrystallizeSingle: string;
  idleDaysLabel: (days: string) => string;
  accessCountLabel: (count: number) => string;
  importanceLabel: (pct: string) => string;
  vitalityLabel: (pct: string) => string;
  lastActiveLabel: string;
  tierLabels: Record<MemoryDecayTier, string>;
  scopeLabels: Record<MemoryScopeValue, string>;
  kindLabels: Record<MemoryKindValue, string>;
  decayReasonLabels: Record<string, string>;
  emptyDecay: string;
  emptyStale: string;
  conflictSummary: (shown: number, total: number) => string;
  filterSeverityAll: string;
  filterTypeAll: string;
  severityLabels: Record<MemoryContradictionSeverity, string>;
  conflictTypeLabels: Record<MemoryContradictionType, string>;
  confidenceBadge: (pct: string) => string;
  overlapBadge: (pct: string) => string;
  memoryALabel: string;
  memoryBLabel: string;
  polarityCuesLabel: string;
  valueSlotLabel: (slot: string) => string;
  emptyContradictions: string;
  clustersToolbarHint: string;
  clustersEmpty: string;
  clusterReadiness: (pct: number) => string;
  clusterStats: (total: number, succeeded: number, failed: number) => string;
  clusterImportance: (pct: string) => string;
  clusterLatestPrefix: string;
  clusterPreviewBtn: string;
  archiveModalTitle: string;
  archiveDryRunBanner: string;
  archiveNoEligibleAlert: string;
  archiveReasonLabel: string;
  archiveReasonPlaceholder: string;
  archiveRerunDryRun: string;
  archiveConfirmBtn: (count: number) => string;
  archiveCancelBtn: string;
  archiveStatRequested: string;
  archiveStatEligible: string;
  archiveStatSkipped: string;
  archivePreviewListTitle: (count: number, maxBatch: number) => string;
  archiveSkippedListTitle: (count: number) => string;
  archiveSkipReasons: Record<ArchiveStaleSkipReason, string>;
  archivePreviewFail: string;
  archiveApplySuccess: (archived: number, skipped: number) => string;
  archiveApplyFail: string;
  sopDrawerTitle: string;
  sopDryRunTag: string;
  sopTitleHintPlaceholder: string;
  sopRegenerateBtn: string;
  sopViewStructured: string;
  sopViewMarkdown: string;
  sopViewJson: string;
  sopCopyMarkdown: string;
  sopCopyJson: string;
  sopCopySha: string;
  sopCopySuccess: (format: string) => string;
  sopCopyFail: string;
  sopPreviewFail: string;
  sopMetaSlug: string;
  sopMetaConfidence: string;
  sopMetaSha256: string;
  sopMetaGeneratedAt: string;
  sopTriggerHeading: string;
  sopStepsHeading: (count: number) => string;
  sopSourcesHeading: (count: number) => string;
  sopStepSourcesCount: (count: number) => string;
  sopPhaseLabels: Record<CrystallizedSopStepPhase, string>;
  sopOutcomeLabels: Record<Exclude<CrystallizedMemoryOutcome, null> | 'unknown', string>;
}

const COPY: Record<'zh' | 'en', CrystallizerCopy> = {
  zh: {
    title: '记忆衰减雷达、矛盾自动分诊与 SOP 结晶器',
    subtitle: '实时评估半衰期留存分布、识别对立指令与冲突参数，并将高频情景记忆预览沉淀为可执行 SOP 草案',
    refresh: '刷新',
    readOnlyTag: '只读视图',
    readOnlyBanner: '当前为只读权限，仅管理员可执行陈旧记忆归档；衰减分析、矛盾分诊与 SOP 草案预览均可用。',
    adminOnlyTooltip: '仅管理员可执行陈旧记忆归档操作',
    degradedNotice: '部分记忆或员工索引表暂不可用，当前显示为降级快照，请稍后刷新重试。',
    generatedAtPrefix: '快照时间',
    loadErrorTitle: '记忆衰减雷达加载失败',
    halfLifeLabel: '衰减半衰期',
    halfLifeHint: (days, stalePct) => `半衰期 ${days} 天 · 陈旧阈值 <= ${stalePct}`,
    daysSuffix: '天',
    kpiAvgRetention: '平均留存率',
    kpiScannedHint: (scanned) => `共扫描 ${scanned} 条活跃记忆`,
    kpiFresh: '新鲜记忆',
    kpiAging: '老化中',
    kpiStale: '陈旧候选',
    kpiFreshHint: (thresholdPct) => `留存分 >= ${thresholdPct}`,
    kpiAgingHint: '需关注或补充引用',
    kpiStaleHint: (thresholdPct) => `留存分 <= ${thresholdPct}`,
    distBarAria: '记忆衰减分布比例条',
    tabDecay: '衰减分布与陈旧候选',
    tabContradictions: '矛盾自动分诊',
    tabClusters: '情景聚簇与 SOP 结晶',
    viewStaleOnly: '仅陈旧候选',
    viewAllScored: '全部已评分记忆',
    searchPlaceholder: '搜索记忆摘要、标签、员工或衰减原因',
    selectAllStale: '全选陈旧项',
    clearSelection: '清空勾选',
    selectedSummary: (totalSelected, staleSelected, maxBatch) =>
      `已选 ${totalSelected} 条（陈旧 ${staleSelected} / 上限 ${maxBatch}）`,
    crystallizeSelectedBtn: (count) => `结晶为 SOP 草案 (${count})`,
    crystallizeLimitHint: (maxCount) => `单次最多选择 ${maxCount} 条记忆用于 SOP 结晶预览`,
    previewArchiveBtn: (count) =>
      count > 0 ? `预览归档所选陈旧项 (演练 · ${count})` : '预览陈旧归档 (演练)',
    colMemory: '记忆摘要与元数据',
    colRetention: '留存率与衰减原因',
    colActivity: '活跃度与信号',
    colActions: '操作',
    actionCrystallizeSingle: '预览 SOP',
    idleDaysLabel: (days) => `闲置 ${days} 天`,
    accessCountLabel: (count) => `访问 ${count} 次`,
    importanceLabel: (pct) => `重要性 ${pct}`,
    vitalityLabel: (pct) => `活力 ${pct}`,
    lastActiveLabel: '最近活跃',
    tierLabels: {
      fresh: '新鲜',
      aging: '老化中',
      stale_candidate: '陈旧候选',
    },
    scopeLabels: {
      role: '岗位',
      team: '团队',
      private: '私有',
      task: '任务',
    },
    kindLabels: {
      fact: '事实',
      episode: '情景',
      experience: '经验',
    },
    decayReasonLabels: {
      long_idle: '长期闲置',
      never_accessed: '从未被访问',
      low_importance: '低重要性',
      low_vitality: '低活力',
      ttl_expired: '已过 TTL',
    },
    emptyDecay: '当前筛选下无匹配记忆',
    emptyStale: '当前半衰期下暂无陈旧候选记忆',
    conflictSummary: (shown, total) => `展示 ${shown} / ${total} 组潜在矛盾记忆对`,
    filterSeverityAll: '全部严重度',
    filterTypeAll: '全部矛盾类型',
    severityLabels: {
      high: '高严重度',
      medium: '中严重度',
    },
    conflictTypeLabels: {
      polarity_conflict: '对立指令冲突',
      value_conflict: '参数数值冲突',
    },
    confidenceBadge: (pct) => `置信度 ${pct}`,
    overlapBadge: (pct) => `主题重合 ${pct}`,
    memoryALabel: '记忆 A',
    memoryBLabel: '记忆 B',
    polarityCuesLabel: '对立触发词',
    valueSlotLabel: (slot) => `冲突字段 · ${slot}`,
    emptyContradictions: '未检测到符合条件的矛盾记忆对',
    clustersToolbarHint: '点击任一情景聚簇即可预览结构化 SOP 草案（演练模式，不落库）；也可在衰减表中多选记忆发起自定义结晶。',
    clustersEmpty: '暂未检测到满足聚簇条件的情景记忆组，可在衰减表中自定义勾选记忆预览 SOP。',
    clusterReadiness: (pct) => `就绪度 ${pct}%`,
    clusterStats: (total, succeeded, failed) =>
      `${total} 条情景 · 成功 ${succeeded} · 失败 ${failed}`,
    clusterImportance: (pct) => `均重要性 ${pct}`,
    clusterLatestPrefix: '最近更新',
    clusterPreviewBtn: '结晶预览 SOP',
    archiveModalTitle: '陈旧记忆归档演练与确认',
    archiveDryRunBanner: '两步安全保护：先核对演练（Dry-Run）命中的陈旧记忆明细，再执行实际归档并写入审计日志。',
    archiveNoEligibleAlert: '本次演练没有命中可归档的陈旧活跃记忆，无需执行归档。',
    archiveReasonLabel: '归档原因（可选，写入审计日志）',
    archiveReasonPlaceholder: '例如：季度记忆衰减清理（半衰期 45 天）',
    archiveRerunDryRun: '重新演练',
    archiveConfirmBtn: (count) => `确认归档 (${count} 条)`,
    archiveCancelBtn: '取消',
    archiveStatRequested: '扫描/请求数',
    archiveStatEligible: '可归档数',
    archiveStatSkipped: '跳过数',
    archivePreviewListTitle: (count, maxBatch) =>
      `演练命中列表（${count} 条，单批上限 ${maxBatch}）`,
    archiveSkippedListTitle: (count) => `跳过项明细（${count} 条）`,
    archiveSkipReasons: {
      not_found: '记忆不存在',
      not_active: '非活跃状态',
      not_stale: '未达到陈旧阈值',
      race_conflict: '并发状态冲突',
    },
    archivePreviewFail: '陈旧归档演练失败',
    archiveApplySuccess: (archived, skipped) =>
      skipped > 0
        ? `已归档 ${archived} 条陈旧记忆（跳过 ${skipped} 条）`
        : `已成功归档 ${archived} 条陈旧记忆`,
    archiveApplyFail: '执行陈旧记忆归档失败',
    sopDrawerTitle: 'SOP 技能结晶草案预览',
    sopDryRunTag: '仅草案预览 · 不落库',
    sopTitleHintPlaceholder: '可选：输入自定义 SOP 标题提示以重新生成',
    sopRegenerateBtn: '重新预览',
    sopViewStructured: '结构化视图',
    sopViewMarkdown: 'Markdown 原文',
    sopViewJson: 'JSON 草案',
    sopCopyMarkdown: '复制 Markdown',
    sopCopyJson: '复制 JSON',
    sopCopySha: '复制 SHA-256',
    sopCopySuccess: (format) => `已复制 ${format} 到剪贴板`,
    sopCopyFail: '复制失败，请检查浏览器剪贴板权限',
    sopPreviewFail: 'SOP 草案生成失败',
    sopMetaSlug: '建议 Slug',
    sopMetaConfidence: '结晶置信度',
    sopMetaSha256: '内容摘要 (SHA-256)',
    sopMetaGeneratedAt: '生成时间',
    sopTriggerHeading: '触发条件',
    sopStepsHeading: (count) => `执行步骤 (${count})`,
    sopSourcesHeading: (count) => `来源记忆依据 (${count})`,
    sopStepSourcesCount: (count) => `引用 ${count} 条记忆`,
    sopPhaseLabels: {
      diagnose: '诊断',
      mitigate: '处置',
      verify: '校验',
      prevent: '预防',
    },
    sopOutcomeLabels: {
      succeeded: '成功',
      failed: '失败',
      cancelled: '已取消',
      unknown: '未标记',
    },
  },
  en: {
    title: 'Memory Decay Radar, Contradiction Triage & SOP Crystallizer',
    subtitle:
      'Inspect half-life retention distribution, triage opposing directives or conflicting values, and preview procedural SOP drafts from episodic memories',
    refresh: 'Refresh',
    readOnlyTag: 'Read-only',
    readOnlyBanner:
      'Read-only access: only administrators can execute stale memory archival. Decay radar, contradiction triage, and SOP draft preview remain available.',
    adminOnlyTooltip: 'Administrator role required to archive stale memories',
    degradedNotice:
      'Some memory or employee tables are temporarily unavailable; showing a degraded snapshot. Retry shortly.',
    generatedAtPrefix: 'Snapshot',
    loadErrorTitle: 'Failed to load Memory Decay Radar',
    halfLifeLabel: 'Decay Half-Life',
    halfLifeHint: (days, stalePct) => `Half-life ${days}d · Stale threshold <= ${stalePct}`,
    daysSuffix: 'd',
    kpiAvgRetention: 'Avg Retention',
    kpiScannedHint: (scanned) => `${scanned} active memories scanned`,
    kpiFresh: 'Fresh',
    kpiAging: 'Aging',
    kpiStale: 'Stale Candidates',
    kpiFreshHint: (thresholdPct) => `Retention >= ${thresholdPct}`,
    kpiAgingHint: 'Monitor or reinforce soon',
    kpiStaleHint: (thresholdPct) => `Retention <= ${thresholdPct}`,
    distBarAria: 'Memory decay distribution bar',
    tabDecay: 'Decay & Stale Candidates',
    tabContradictions: 'Contradiction Auto-Triage',
    tabClusters: 'Episodic SOP Crystallizer',
    viewStaleOnly: 'Stale Only',
    viewAllScored: 'All Scored',
    searchPlaceholder: 'Search preview, tags, employee, or decay reason',
    selectAllStale: 'Select All Stale',
    clearSelection: 'Clear Selection',
    selectedSummary: (totalSelected, staleSelected, maxBatch) =>
      `${totalSelected} selected (${staleSelected} stale / max ${maxBatch})`,
    crystallizeSelectedBtn: (count) => `Crystallize Selected -> SOP (${count})`,
    crystallizeLimitHint: (maxCount) =>
      `Up to ${maxCount} memories can be included in a single SOP preview`,
    previewArchiveBtn: (count) =>
      count > 0
        ? `Preview Stale Archive (Dry-Run · ${count})`
        : 'Preview Stale Archive (Dry-Run)',
    colMemory: 'Memory & Metadata',
    colRetention: 'Retention & Decay Signals',
    colActivity: 'Activity',
    colActions: 'Actions',
    actionCrystallizeSingle: 'Preview SOP',
    idleDaysLabel: (days) => `Idle ${days}d`,
    accessCountLabel: (count) => `${count} accesses`,
    importanceLabel: (pct) => `Importance ${pct}`,
    vitalityLabel: (pct) => `Vitality ${pct}`,
    lastActiveLabel: 'Last active',
    tierLabels: {
      fresh: 'Fresh',
      aging: 'Aging',
      stale_candidate: 'Stale Candidate',
    },
    scopeLabels: {
      role: 'Role',
      team: 'Team',
      private: 'Private',
      task: 'Task',
    },
    kindLabels: {
      fact: 'Fact',
      episode: 'Episode',
      experience: 'Experience',
    },
    decayReasonLabels: {
      long_idle: 'Long idle',
      never_accessed: 'Never accessed',
      low_importance: 'Low importance',
      low_vitality: 'Low vitality',
      ttl_expired: 'TTL expired',
    },
    emptyDecay: 'No memories match the current filter',
    emptyStale: 'No stale candidate memories at this half-life setting',
    conflictSummary: (shown, total) =>
      `Showing ${shown} of ${total} detected contradiction pairs`,
    filterSeverityAll: 'All severities',
    filterTypeAll: 'All conflict types',
    severityLabels: {
      high: 'High Severity',
      medium: 'Medium Severity',
    },
    conflictTypeLabels: {
      polarity_conflict: 'Opposing Directives',
      value_conflict: 'Conflicting Values',
    },
    confidenceBadge: (pct) => `Confidence ${pct}`,
    overlapBadge: (pct) => `Overlap ${pct}`,
    memoryALabel: 'Memory A',
    memoryBLabel: 'Memory B',
    polarityCuesLabel: 'Opposing Cues',
    valueSlotLabel: (slot) => `Conflicting ${slot}`,
    emptyContradictions: 'No contradiction pairs match the active filters',
    clustersToolbarHint:
      'Click any episodic cluster to preview a structured SOP draft (dry-run only, zero DB writes), or select memories in the Decay tab for custom crystallization.',
    clustersEmpty:
      'No episodic clusters detected yet. You can still select memories from the Decay tab to preview a custom SOP draft.',
    clusterReadiness: (pct) => `Readiness ${pct}%`,
    clusterStats: (total, succeeded, failed) =>
      `${total} episodes · ${succeeded} succeeded · ${failed} failed`,
    clusterImportance: (pct) => `Avg importance ${pct}`,
    clusterLatestPrefix: 'Latest',
    clusterPreviewBtn: 'Preview SOP Draft',
    archiveModalTitle: 'Stale Memory Archive Dry-Run & Confirmation',
    archiveDryRunBanner:
      'Two-step safety gate: review the dry-run archive preview first before applying audited archival.',
    archiveNoEligibleAlert:
      'Dry-run matched zero eligible stale memories. Nothing will be archived.',
    archiveReasonLabel: 'Audit reason (optional)',
    archiveReasonPlaceholder: 'e.g. Quarterly stale memory cleanup (45d half-life)',
    archiveRerunDryRun: 'Re-run Dry-Run',
    archiveConfirmBtn: (count) => `Confirm Archive (${count})`,
    archiveCancelBtn: 'Cancel',
    archiveStatRequested: 'Requested / Scanned',
    archiveStatEligible: 'Eligible to Archive',
    archiveStatSkipped: 'Skipped',
    archivePreviewListTitle: (count, maxBatch) =>
      `Eligible Items (${count}, max ${maxBatch} per batch)`,
    archiveSkippedListTitle: (count) => `Skipped Items (${count})`,
    archiveSkipReasons: {
      not_found: 'Not found',
      not_active: 'Not active',
      not_stale: 'Above stale threshold',
      race_conflict: 'Concurrent update conflict',
    },
    archivePreviewFail: 'Failed to run stale archive dry-run',
    archiveApplySuccess: (archived, skipped) =>
      skipped > 0
        ? `Archived ${archived} stale memories (${skipped} skipped)`
        : `Archived ${archived} stale memories`,
    archiveApplyFail: 'Failed to archive stale memories',
    sopDrawerTitle: 'SOP Skill Crystallizer Draft Preview',
    sopDryRunTag: 'Dry-Run Only · No DB Writes',
    sopTitleHintPlaceholder: 'Optional: custom SOP title hint to regenerate',
    sopRegenerateBtn: 'Regenerate',
    sopViewStructured: 'Structured',
    sopViewMarkdown: 'Markdown',
    sopViewJson: 'JSON',
    sopCopyMarkdown: 'Copy Markdown',
    sopCopyJson: 'Copy JSON',
    sopCopySha: 'Copy SHA-256',
    sopCopySuccess: (format) => `Copied ${format} to clipboard`,
    sopCopyFail: 'Copy failed. Please check clipboard permissions.',
    sopPreviewFail: 'Failed to generate SOP draft',
    sopMetaSlug: 'Suggested Slug',
    sopMetaConfidence: 'Confidence',
    sopMetaSha256: 'Content SHA-256',
    sopMetaGeneratedAt: 'Generated At',
    sopTriggerHeading: 'Trigger Condition',
    sopStepsHeading: (count) => `Procedural Steps (${count})`,
    sopSourcesHeading: (count) => `Source Memories (${count})`,
    sopStepSourcesCount: (count) => `${count} source memories`,
    sopPhaseLabels: {
      diagnose: 'Diagnose',
      mitigate: 'Mitigate',
      verify: 'Verify',
      prevent: 'Prevent',
    },
    sopOutcomeLabels: {
      succeeded: 'Succeeded',
      failed: 'Failed',
      cancelled: 'Cancelled',
      unknown: 'Unmarked',
    },
  },
};

function isAbortLikeError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: unknown; code?: unknown };
  return (
    candidate.name === 'AbortError' ||
    candidate.name === 'CanceledError' ||
    candidate.code === 'ERR_CANCELED'
  );
}

function readinessToneClass(pct: number): string {
  if (pct >= 75) return 'mc-radar__readiness-pill--high';
  if (pct >= 50) return 'mc-radar__readiness-pill--medium';
  return 'mc-radar__readiness-pill--low';
}

function renderTierIcon(tier: MemoryDecayTier) {
  switch (tier) {
    case 'fresh':
      return <CheckCircleOutlined aria-hidden="true" />;
    case 'aging':
      return <ClockCircleOutlined aria-hidden="true" />;
    case 'stale_candidate':
      return <WarningOutlined aria-hidden="true" />;
  }
}

function renderHighlightedPreview(
  text: string,
  terms: ReadonlyArray<string | undefined>,
  keyPrefix: string,
) {
  const segments = splitHighlightSegments(text, terms);
  return segments.map((seg, idx) =>
    seg.highlighted ? (
      <mark key={`${keyPrefix}-h-${idx}`} className="mc-radar__highlight-mark">
        {seg.text}
      </mark>
    ) : (
      <span key={`${keyPrefix}-t-${idx}`}>{seg.text}</span>
    ),
  );
}

export function MemoryCrystallizerPanel({
  employeeId,
  canManage,
}: MemoryCrystallizerPanelProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const authUser = useAuthStore((state) => state.user);
  const effectiveCanManage = useMemo(
    () => (typeof canManage === 'boolean' ? canManage : isAdminUser(authUser)),
    [canManage, authUser],
  );

  const normalizedEmployeeId = useMemo(
    () => employeeId?.trim() || undefined,
    [employeeId],
  );

  const radarRaceGuard = useRaceGuard();
  const sopRaceGuard = useRaceGuard();
  const archiveRaceGuard = useRaceGuard();

  const sopAbortRef = useRef<AbortController | null>(null);
  const halfLifeDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevEmployeeIdRef = useRef<string | undefined>(normalizedEmployeeId);

  const [activeTab, setActiveTab] = useState<MemoryCrystallizerTab>('decay');
  const [halfLifeDraft, setHalfLifeDraft] = useState<number>(
    MEMORY_DECAY_DEFAULT_HALF_LIFE_DAYS,
  );
  const [halfLifeDays, setHalfLifeDays] = useState<number>(
    MEMORY_DECAY_DEFAULT_HALF_LIFE_DAYS,
  );
  const [reloadTick, setReloadTick] = useState(0);

  const [radar, setRadar] = useState<MemoryDecayRadarResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [decayViewMode, setDecayViewMode] = useState<MemoryDecayViewMode>('stale');
  const [searchText, setSearchText] = useState('');
  const [selectedMemoryIds, setSelectedMemoryIds] = useState<string[]>([]);

  const [severityFilter, setSeverityFilter] =
    useState<ContradictionSeverityFilter>('all');
  const [conflictTypeFilter, setConflictTypeFilter] =
    useState<ContradictionTypeFilter>('all');

  // Archive Stale two-step modal state (Dry-Run -> Confirm)
  const [archiveModalOpen, setArchiveModalOpen] = useState(false);
  const [archivePreviewLoading, setArchivePreviewLoading] = useState(false);
  const [archivePreviewError, setArchivePreviewError] = useState<string | null>(null);
  const [archivePreview, setArchivePreview] =
    useState<ArchiveStaleMemoriesResultDto | null>(null);
  const [archiveReason, setArchiveReason] = useState('');
  const [archiveApplying, setArchiveApplying] = useState(false);

  // Episodic-to-SOP Crystallizer Drawer state
  const [sopDrawerOpen, setSopDrawerOpen] = useState(false);
  const [sopLoading, setSopLoading] = useState(false);
  const [sopError, setSopError] = useState<unknown>(null);
  const [sopDraft, setSopDraft] = useState<CrystallizedSopDraftDto | null>(null);
  const [sopRequestContext, setSopRequestContext] =
    useState<SopRequestContext | null>(null);
  const [sopTitleHint, setSopTitleHint] = useState('');
  const [sopViewMode, setSopViewMode] = useState<SopDrawerViewMode>('structured');

  const clearHalfLifeDebounce = useCallback(() => {
    if (halfLifeDebounceRef.current !== null) {
      clearTimeout(halfLifeDebounceRef.current);
      halfLifeDebounceRef.current = null;
    }
  }, []);

  const abortSopInFlight = useCallback(() => {
    if (sopAbortRef.current) {
      sopAbortRef.current.abort();
      sopAbortRef.current = null;
    }
    sopRaceGuard.next();
  }, [sopRaceGuard]);

  // Clean up timers and in-flight requests on unmount.
  useEffect(() => {
    return () => {
      clearHalfLifeDebounce();
      if (sopAbortRef.current) {
        sopAbortRef.current.abort();
        sopAbortRef.current = null;
      }
    };
  }, [clearHalfLifeDebounce]);

  // Cleanly reset all selection, filters, modals, drawers, and in-flight requests
  // whenever the employeeId prop changes.
  useEffect(() => {
    if (prevEmployeeIdRef.current === normalizedEmployeeId) {
      return;
    }
    prevEmployeeIdRef.current = normalizedEmployeeId;
    clearHalfLifeDebounce();
    abortSopInFlight();
    archiveRaceGuard.next();

    setRadar(null);
    setLoadError(null);
    setDecayViewMode('stale');
    setSearchText('');
    setSelectedMemoryIds([]);
    setSeverityFilter('all');
    setConflictTypeFilter('all');

    setArchiveModalOpen(false);
    setArchivePreviewLoading(false);
    setArchivePreviewError(null);
    setArchivePreview(null);
    setArchiveReason('');
    setArchiveApplying(false);

    setSopDrawerOpen(false);
    setSopLoading(false);
    setSopError(null);
    setSopDraft(null);
    setSopRequestContext(null);
    setSopTitleHint('');
    setSopViewMode('structured');
  }, [normalizedEmployeeId, clearHalfLifeDebounce, abortSopInFlight, archiveRaceGuard]);

  const triggerReload = useCallback(() => {
    setReloadTick((prev) => prev + 1);
  }, []);

  // Fetch Memory Decay Radar with RaceGuard + AbortController.
  useEffect(() => {
    const seq = radarRaceGuard.next();
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);

    getMemoryDecayRadar(
      {
        employeeId: normalizedEmployeeId,
        halfLifeDays,
        staleThreshold: MEMORY_DECAY_DEFAULT_STALE_THRESHOLD,
      },
      controller.signal,
    )
      .then((response) => {
        if (!radarRaceGuard.isLatest(seq)) return;
        setRadar(response);
        const validIds = new Set<string>([
          ...response.scoredItems.map((item) => item.memoryId),
          ...response.staleCandidates.map((item) => item.memoryId),
        ]);
        setSelectedMemoryIds((prev) => prev.filter((id) => validIds.has(id)));
      })
      .catch((err: unknown) => {
        if (
          !radarRaceGuard.isLatest(seq) ||
          controller.signal.aborted ||
          isAbortLikeError(err)
        ) {
          return;
        }
        setLoadError(err);
      })
      .finally(() => {
        if (radarRaceGuard.isLatest(seq)) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [normalizedEmployeeId, halfLifeDays, reloadTick, radarRaceGuard]);

  const commitHalfLifeDays = useCallback(
    (nextValue: number) => {
      const clamped = clampSliderHalfLifeDays(nextValue);
      clearHalfLifeDebounce();
      setHalfLifeDraft(clamped);
      setHalfLifeDays(clamped);
    },
    [clearHalfLifeDebounce],
  );

  const handleSliderChange = useCallback(
    (nextValue: number) => {
      const clamped = clampSliderHalfLifeDays(nextValue);
      setHalfLifeDraft(clamped);
      clearHalfLifeDebounce();
      halfLifeDebounceRef.current = setTimeout(() => {
        setHalfLifeDays(clamped);
        halfLifeDebounceRef.current = null;
      }, SLIDER_DEBOUNCE_MS);
    },
    [clearHalfLifeDebounce],
  );

  const staleIdSet = useMemo(
    () => new Set((radar?.staleCandidates ?? []).map((item) => item.memoryId)),
    [radar],
  );

  const selectedStaleIds = useMemo(
    () => selectedMemoryIds.filter((id) => staleIdSet.has(id)),
    [selectedMemoryIds, staleIdSet],
  );

  const decayRows = useMemo(() => {
    const source =
      decayViewMode === 'stale'
        ? (radar?.staleCandidates ?? [])
        : (radar?.scoredItems ?? []);
    const q = searchText.trim().toLowerCase();
    if (!q) return source;
    return source.filter((item) => {
      const haystacks = [
        item.contentPreview,
        item.employeeName ?? '',
        item.employeeId,
        item.scope,
        item.kind,
        ...item.tags,
        ...item.decayReasons,
      ];
      return haystacks.some((part) => part.toLowerCase().includes(q));
    });
  }, [radar, decayViewMode, searchText]);

  const filteredContradictions = useMemo(() => {
    const pairs = radar?.contradictions ?? [];
    return pairs.filter((pair) => {
      if (severityFilter !== 'all' && pair.severity !== severityFilter) {
        return false;
      }
      if (conflictTypeFilter !== 'all' && pair.conflictType !== conflictTypeFilter) {
        return false;
      }
      return true;
    });
  }, [radar, severityFilter, conflictTypeFilter]);

  const runArchiveDryRun = useCallback(
    async (explicitIds?: string[]) => {
      if (!effectiveCanManage) return;
      const seq = archiveRaceGuard.next();
      setArchivePreviewLoading(true);
      setArchivePreviewError(null);
      setArchivePreview(null);

      const idsToUse = explicitIds ?? selectedStaleIds;
      try {
        const result = await archiveStaleMemories({
          dryRun: true,
          employeeId: normalizedEmployeeId,
          memoryIds:
            idsToUse.length > 0
              ? idsToUse.slice(0, MEMORY_ARCHIVE_MAX_BATCH_SIZE)
              : undefined,
          halfLifeDays,
          staleThreshold:
            radar?.distribution.staleThreshold ?? MEMORY_DECAY_DEFAULT_STALE_THRESHOLD,
          limit: MEMORY_ARCHIVE_MAX_BATCH_SIZE,
          reason: archiveReason.trim() || undefined,
        });
        if (!archiveRaceGuard.isLatest(seq)) return;
        setArchivePreview(result);
      } catch (err: unknown) {
        if (!archiveRaceGuard.isLatest(seq)) return;
        setArchivePreviewError(getErrMsg(err, copy.archivePreviewFail));
      } finally {
        if (archiveRaceGuard.isLatest(seq)) {
          setArchivePreviewLoading(false);
        }
      }
    },
    [
      effectiveCanManage,
      archiveRaceGuard,
      selectedStaleIds,
      normalizedEmployeeId,
      halfLifeDays,
      radar?.distribution.staleThreshold,
      archiveReason,
      copy.archivePreviewFail,
    ],
  );

  const handleOpenArchiveModal = useCallback(() => {
    if (!effectiveCanManage) return;
    setArchiveModalOpen(true);
    void runArchiveDryRun(selectedStaleIds);
  }, [effectiveCanManage, runArchiveDryRun, selectedStaleIds]);

  const handleCloseArchiveModal = useCallback(() => {
    archiveRaceGuard.next();
    setArchiveModalOpen(false);
    setArchivePreviewLoading(false);
    setArchivePreviewError(null);
    setArchivePreview(null);
    setArchiveApplying(false);
  }, [archiveRaceGuard]);

  const handleConfirmArchive = useCallback(async () => {
    if (
      !effectiveCanManage ||
      !archivePreview ||
      archivePreview.dryRun !== true ||
      archivePreview.eligibleCount <= 0
    ) {
      return;
    }
    const seq = archiveRaceGuard.next();
    setArchiveApplying(true);
    try {
      const targetIds = archivePreview.items
        .map((item) => item.memoryId)
        .slice(0, MEMORY_ARCHIVE_MAX_BATCH_SIZE);
      const result = await archiveStaleMemories({
        dryRun: false,
        employeeId: normalizedEmployeeId,
        memoryIds: targetIds.length > 0 ? targetIds : undefined,
        halfLifeDays,
        staleThreshold:
          radar?.distribution.staleThreshold ?? MEMORY_DECAY_DEFAULT_STALE_THRESHOLD,
        limit: MEMORY_ARCHIVE_MAX_BATCH_SIZE,
        reason: archiveReason.trim() || undefined,
      });
      if (!archiveRaceGuard.isLatest(seq)) return;
      message.success(
        copy.archiveApplySuccess(result.archivedCount, result.skippedCount),
      );
      setArchiveModalOpen(false);
      setArchivePreview(null);
      setArchivePreviewError(null);
      setArchiveReason('');
      setSelectedMemoryIds([]);
      triggerReload();
    } catch (err: unknown) {
      if (!archiveRaceGuard.isLatest(seq)) return;
      showApiError(err, getErrMsg(err, copy.archiveApplyFail));
    } finally {
      if (archiveRaceGuard.isLatest(seq)) {
        setArchiveApplying(false);
      }
    }
  }, [
    effectiveCanManage,
    archivePreview,
    archiveRaceGuard,
    normalizedEmployeeId,
    halfLifeDays,
    radar?.distribution.staleThreshold,
    archiveReason,
    copy,
    triggerReload,
  ]);

  const executeSopPreview = useCallback(
    async (ctx: SopRequestContext, titleHintOverride?: string) => {
      if (sopAbortRef.current) {
        sopAbortRef.current.abort();
      }
      const controller = new AbortController();
      sopAbortRef.current = controller;
      const seq = sopRaceGuard.next();

      setSopDrawerOpen(true);
      setSopRequestContext(ctx);
      setSopLoading(true);
      setSopError(null);
      setSopDraft(null);
      setSopViewMode('structured');

      const payload: PreviewSopFromMemoryInput = {
        employeeId: ctx.employeeId ?? normalizedEmployeeId,
        clusterId: ctx.clusterId,
        memoryIds: ctx.memoryIds?.slice(0, MEMORY_SOP_MAX_MEMORY_IDS),
        titleHint: titleHintOverride?.trim() || undefined,
      };

      try {
        const draft = await previewSopFromMemories(payload, controller.signal);
        if (!sopRaceGuard.isLatest(seq)) return;
        setSopDraft(draft);
      } catch (err: unknown) {
        if (
          !sopRaceGuard.isLatest(seq) ||
          controller.signal.aborted ||
          isAbortLikeError(err)
        ) {
          return;
        }
        setSopError(err);
      } finally {
        if (sopRaceGuard.isLatest(seq)) {
          setSopLoading(false);
        }
        if (sopAbortRef.current === controller) {
          sopAbortRef.current = null;
        }
      }
    },
    [sopRaceGuard, normalizedEmployeeId],
  );

  const handleOpenClusterSop = useCallback(
    (cluster: EpisodicClusterCandidateDto) => {
      setSopTitleHint('');
      void executeSopPreview({
        sourceLabel: cluster.suggestedTitle,
        clusterId: cluster.clusterId,
        memoryIds: cluster.memoryIds,
        employeeId: cluster.employeeId || normalizedEmployeeId,
        placeholderTitle: cluster.suggestedTitle,
      });
    },
    [executeSopPreview, normalizedEmployeeId],
  );

  const handleOpenCustomSop = useCallback(
    (memoryIds: string[], rowEmployeeId?: string) => {
      if (memoryIds.length === 0) return;
      setSopTitleHint('');
      void executeSopPreview({
        sourceLabel: `${memoryIds.length}`,
        memoryIds: memoryIds.slice(0, MEMORY_SOP_MAX_MEMORY_IDS),
        employeeId: rowEmployeeId ?? normalizedEmployeeId,
      });
    },
    [executeSopPreview, normalizedEmployeeId],
  );

  const handleCloseSopDrawer = useCallback(() => {
    abortSopInFlight();
    setSopDrawerOpen(false);
    setSopLoading(false);
    setSopError(null);
    setSopDraft(null);
    setSopRequestContext(null);
    setSopTitleHint('');
  }, [abortSopInFlight]);

  const handleCopyText = useCallback(
    async (text: string, formatLabel: string) => {
      const ok = await copyText(text);
      if (ok) {
        message.success(copy.sopCopySuccess(formatLabel));
      } else {
        message.error(copy.sopCopyFail);
      }
    },
    [copy],
  );

  const decayColumns: ColumnsType<MemoryDecayCandidateDto> = useMemo(
    () => [
      {
        title: copy.colMemory,
        key: 'memory',
        render: (_, record) => (
          <div className="mc-radar__memory-cell">
            <p className="mc-radar__memory-preview">{record.contentPreview}</p>
            <div className="mc-radar__memory-meta-row">
              <Tag>{copy.scopeLabels[record.scope]}</Tag>
              <Tag color="blue">{copy.kindLabels[record.kind]}</Tag>
              <span>{record.employeeName ?? record.employeeId}</span>
              {record.tags.slice(0, 4).map((tag) => (
                <span
                  key={`${record.memoryId}-tag-${tag}`}
                  className="mc-radar__reason-chip"
                >
                  #{tag}
                </span>
              ))}
            </div>
          </div>
        ),
      },
      {
        title: copy.colRetention,
        key: 'retention',
        width: 220,
        render: (_, record) => {
          const pct = clampUnitPct(record.retentionScore);
          return (
            <div className="mc-radar__retention-cell">
              <div className="mc-radar__retention-top">
                <span
                  className="mc-radar__retention-pct"
                  data-testid={`crystallizer-retention-${record.memoryId}`}
                >
                  {formatScorePct(record.retentionScore, 1)}
                </span>
                <span
                  className={`mc-radar__tier-pill mc-radar__tier-pill--${record.tier}`}
                >
                  {renderTierIcon(record.tier)}
                  <span>{copy.tierLabels[record.tier]}</span>
                </span>
              </div>
              <div
                className="mc-radar__retention-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
                aria-label={copy.colRetention}
              >
                <div
                  className={`mc-radar__retention-fill mc-radar__retention-fill--${record.tier}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              {record.decayReasons.length > 0 ? (
                <div className="mc-radar__reasons-row">
                  {record.decayReasons.map((reason) => (
                    <span
                      key={`${record.memoryId}-r-${reason}`}
                      className="mc-radar__reason-chip"
                    >
                      {copy.decayReasonLabels[reason] ?? reason}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          );
        },
      },
      {
        title: copy.colActivity,
        key: 'activity',
        width: 196,
        render: (_, record) => (
          <div className="mc-radar__activity-cell">
            <span>
              {copy.idleDaysLabel(formatIdleDays(record.idleDays))} ·{' '}
              {copy.accessCountLabel(record.accessCount)}
            </span>
            <span>
              {copy.importanceLabel(formatScorePct(record.importance))} ·{' '}
              {copy.vitalityLabel(formatScorePct(record.vitality))}
            </span>
            <Tooltip title={formatDateTime(record.lastActiveAt)}>
              <span>
                {copy.lastActiveLabel}: {formatRelativeTime(record.lastActiveAt)}
              </span>
            </Tooltip>
          </div>
        ),
      },
      {
        title: copy.colActions,
        key: 'actions',
        width: 120,
        render: (_, record) => (
          <Button
            size="small"
            icon={<ExperimentOutlined />}
            data-testid={`crystallizer-row-sop-${record.memoryId}`}
            onClick={() =>
              handleOpenCustomSop([record.memoryId], record.employeeId)
            }
          >
            {copy.actionCrystallizeSingle}
          </Button>
        ),
      },
    ],
    [copy, handleOpenCustomSop],
  );

  const dist = radar?.distribution;
  const staleCount = radar?.staleCandidates.length ?? 0;
  const contradictionCount = radar?.contradictions.length ?? 0;
  const clusterCount = radar?.episodicClusters.length ?? 0;

  const canConfirmArchive =
    effectiveCanManage &&
    !archivePreviewLoading &&
    !archiveApplying &&
    archivePreview !== null &&
    archivePreview.dryRun === true &&
    archivePreview.eligibleCount > 0;

  const sliderMarks = useMemo(
    () => ({
      [MEMORY_DECAY_MIN_HALF_LIFE_DAYS]: `${MEMORY_DECAY_MIN_HALF_LIFE_DAYS}${copy.daysSuffix}`,
      [MEMORY_DECAY_DEFAULT_HALF_LIFE_DAYS]: `${MEMORY_DECAY_DEFAULT_HALF_LIFE_DAYS}${copy.daysSuffix}`,
      90: `90${copy.daysSuffix}`,
      [MEMORY_DECAY_MAX_HALF_LIFE_DAYS]: `${MEMORY_DECAY_MAX_HALF_LIFE_DAYS}${copy.daysSuffix}`,
    }),
    [copy.daysSuffix],
  );

  const renderContradictionCard = (pair: MemoryContradictionPairDto) => {
    const highlightTermsA =
      pair.conflictType === 'polarity_conflict'
        ? [pair.evidence.positiveCue, pair.evidence.negativeCue]
        : [pair.evidence.valueA];
    const highlightTermsB =
      pair.conflictType === 'polarity_conflict'
        ? [pair.evidence.negativeCue, pair.evidence.positiveCue]
        : [pair.evidence.valueB];

    return (
      <article
        key={pair.contradictionId}
        className="mc-radar__conflict-card"
        data-testid={`crystallizer-contradiction-${pair.contradictionId}`}
      >
        <div className="mc-radar__conflict-head">
          <div className="mc-radar__conflict-badges">
            <span
              className={`mc-radar__severity-pill mc-radar__severity-pill--${pair.severity}`}
            >
              <ExclamationCircleOutlined aria-hidden="true" />
              <span>{copy.severityLabels[pair.severity]}</span>
            </span>
            <span className="mc-radar__type-pill">
              <SwapOutlined aria-hidden="true" />
              <span>{copy.conflictTypeLabels[pair.conflictType]}</span>
            </span>
            <span className="mc-radar__metric-pill">
              {copy.confidenceBadge(formatScorePct(pair.confidence))}
            </span>
            <span className="mc-radar__metric-pill">
              {copy.overlapBadge(formatScorePct(pair.subjectOverlap))}
            </span>
          </div>
          <Space size={4} wrap>
            <Text type="secondary">{pair.employeeName ?? pair.employeeId}</Text>
            {pair.sharedTopics.map((topic) => (
              <Tag key={`${pair.contradictionId}-t-${topic}`}>{topic}</Tag>
            ))}
          </Space>
        </div>

        <div
          className="mc-radar__evidence-banner"
          data-testid={`crystallizer-evidence-${pair.contradictionId}`}
        >
          <span>{pair.evidence.detail}</span>
          {pair.conflictType === 'polarity_conflict' &&
          (pair.evidence.positiveCue || pair.evidence.negativeCue) ? (
            <div className="mc-radar__cue-pair">
              <span>{copy.polarityCuesLabel}</span>
              {pair.evidence.positiveCue ? (
                <span className="mc-radar__cue-chip mc-radar__cue-chip--a">
                  + {pair.evidence.positiveCue}
                </span>
              ) : null}
              {pair.evidence.negativeCue ? (
                <span className="mc-radar__cue-chip mc-radar__cue-chip--b">
                  - {pair.evidence.negativeCue}
                </span>
              ) : null}
            </div>
          ) : null}
          {pair.conflictType === 'value_conflict' &&
          (pair.evidence.valueA || pair.evidence.valueB) ? (
            <div className="mc-radar__cue-pair">
              {pair.evidence.slot ? (
                <span>{copy.valueSlotLabel(pair.evidence.slot)}</span>
              ) : null}
              {pair.evidence.valueA ? (
                <span className="mc-radar__cue-chip mc-radar__cue-chip--a">
                  {pair.evidence.valueA}
                </span>
              ) : null}
              <span>vs</span>
              {pair.evidence.valueB ? (
                <span className="mc-radar__cue-chip mc-radar__cue-chip--b">
                  {pair.evidence.valueB}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="mc-radar__compare-grid">
          <div className="mc-radar__compare-side">
            <div className="mc-radar__compare-side-head">
              <span className="mc-radar__side-label">{copy.memoryALabel}</span>
              <Space size={4} wrap>
                <Tag>{copy.scopeLabels[pair.memoryA.scope]}</Tag>
                <Tag color="blue">{copy.kindLabels[pair.memoryA.kind]}</Tag>
                <Text type="secondary">
                  {copy.importanceLabel(formatScorePct(pair.memoryA.importance))}
                </Text>
                <Text type="secondary">
                  {formatDateTime(pair.memoryA.updatedAt)}
                </Text>
              </Space>
            </div>
            <p className="mc-radar__compare-body">
              {renderHighlightedPreview(
                pair.memoryA.contentPreview,
                highlightTermsA,
                `${pair.contradictionId}-a`,
              )}
            </p>
          </div>

          <div className="mc-radar__compare-side">
            <div className="mc-radar__compare-side-head">
              <span className="mc-radar__side-label">{copy.memoryBLabel}</span>
              <Space size={4} wrap>
                <Tag>{copy.scopeLabels[pair.memoryB.scope]}</Tag>
                <Tag color="blue">{copy.kindLabels[pair.memoryB.kind]}</Tag>
                <Text type="secondary">
                  {copy.importanceLabel(formatScorePct(pair.memoryB.importance))}
                </Text>
                <Text type="secondary">
                  {formatDateTime(pair.memoryB.updatedAt)}
                </Text>
              </Space>
            </div>
            <p className="mc-radar__compare-body">
              {renderHighlightedPreview(
                pair.memoryB.contentPreview,
                highlightTermsB,
                `${pair.contradictionId}-b`,
              )}
            </p>
          </div>
        </div>
      </article>
    );
  };

  return (
    <section
      className="mc-radar"
      data-testid="memory-crystallizer-panel"
      aria-label={copy.title}
    >
      {/* Top Surface: Header, Half-Life Slider & KPI Distribution Strip */}
      <div className="mc-radar__surface">
        <div className="mc-radar__header-top">
          <div className="mc-radar__title-block">
            <div className="mc-radar__title-row">
              <RadarChartOutlined aria-hidden="true" />
              <h2 className="mc-radar__title">{copy.title}</h2>
              {!effectiveCanManage ? (
                <Tag
                  icon={<LockOutlined />}
                  data-testid="crystallizer-readonly-tag"
                >
                  {copy.readOnlyTag}
                </Tag>
              ) : null}
            </div>
            <p className="mc-radar__subtitle">{copy.subtitle}</p>
          </div>

          <div className="mc-radar__header-actions">
            {radar?.generatedAt ? (
              <Tooltip title={formatDateTime(radar.generatedAt)}>
                <span className="mc-radar__meta-time">
                  {copy.generatedAtPrefix}: {formatRelativeTime(radar.generatedAt)}
                </span>
              </Tooltip>
            ) : null}
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={triggerReload}
              data-testid="crystallizer-refresh-btn"
            >
              {copy.refresh}
            </Button>
          </div>
        </div>

        {(radar?.degraded || !effectiveCanManage) ? (
          <div className="mc-radar__alert-stack">
            {radar?.degraded ? (
              <Alert
                type="warning"
                showIcon
                title={copy.degradedNotice}
                data-testid="crystallizer-degraded-alert"
              />
            ) : null}
            {!effectiveCanManage ? (
              <Alert
                type="info"
                showIcon
                title={copy.readOnlyBanner}
                data-testid="crystallizer-readonly-banner"
              />
            ) : null}
          </div>
        ) : null}

        {/* Half-Life Slider Controls (7..180 days) */}
        <div className="mc-radar__controls-bar">
          <div className="mc-radar__slider-group">
            <div className="mc-radar__slider-head">
              <span className="mc-radar__slider-label">{copy.halfLifeLabel}</span>
              <span
                className="mc-radar__slider-hint"
                data-testid="crystallizer-halflife-hint"
              >
                {copy.halfLifeHint(
                  halfLifeDraft,
                  formatScorePct(
                    dist?.staleThreshold ?? MEMORY_DECAY_DEFAULT_STALE_THRESHOLD,
                  ),
                )}
              </span>
            </div>
            <div className="mc-radar__slider-row">
              <div className="mc-radar__slider-wrap">
                <Slider
                  min={MEMORY_DECAY_MIN_HALF_LIFE_DAYS}
                  max={MEMORY_DECAY_MAX_HALF_LIFE_DAYS}
                  value={halfLifeDraft}
                  marks={sliderMarks}
                  tooltip={{ formatter: (val) => `${val ?? halfLifeDraft}${copy.daysSuffix}` }}
                  onChange={handleSliderChange}
                  onChangeComplete={commitHalfLifeDays}
                  aria-label={copy.halfLifeLabel}
                />
              </div>
              <InputNumber
                size="small"
                min={MEMORY_DECAY_MIN_HALF_LIFE_DAYS}
                max={MEMORY_DECAY_MAX_HALF_LIFE_DAYS}
                value={halfLifeDraft}
                suffix={copy.daysSuffix}
                style={{ width: 92 }}
                data-testid="crystallizer-halflife-input"
                aria-label={copy.halfLifeLabel}
                onChange={(value) => {
                  if (typeof value === 'number' && Number.isFinite(value)) {
                    commitHalfLifeDays(value);
                  }
                }}
              />
            </div>
          </div>

          <div
            className="mc-radar__preset-pills"
            role="group"
            aria-label={copy.halfLifeLabel}
          >
            {MEMORY_DECAY_HALF_LIFE_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={`mc-radar__preset-btn${
                  halfLifeDays === preset ? ' mc-radar__preset-btn--active' : ''
                }`}
                data-testid={`crystallizer-halflife-preset-${preset}`}
                onClick={() => commitHalfLifeDays(preset)}
              >
                {preset}
                {copy.daysSuffix}
              </button>
            ))}
          </div>
        </div>

        {/* KPI Strip + Stacked Distribution Bar */}
        {loadError && !radar ? (
          <StateError
            error={loadError}
            title={copy.loadErrorTitle}
            onRetry={triggerReload}
          />
        ) : loading && !radar ? (
          <Skeleton active paragraph={{ rows: 3 }} />
        ) : dist ? (
          <>
            <div className="mc-radar__kpi-grid">
              <div
                className="mc-radar__kpi-card"
                data-testid="crystallizer-kpi-avg"
              >
                <span className="mc-radar__kpi-label">{copy.kpiAvgRetention}</span>
                <div className="mc-radar__kpi-value-row">
                  <span className="mc-radar__kpi-count">
                    {formatScorePct(dist.avgRetentionScore, 1)}
                  </span>
                </div>
                <span className="mc-radar__kpi-hint">
                  {copy.kpiScannedHint(radar?.scannedCount ?? dist.total)}
                </span>
              </div>

              <button
                type="button"
                className={`mc-radar__kpi-card mc-radar__kpi-card--interactive${
                  activeTab === 'decay' && decayViewMode === 'all'
                    ? ' mc-radar__kpi-card--active'
                    : ''
                }`}
                data-testid="crystallizer-kpi-fresh"
                onClick={() => {
                  setActiveTab('decay');
                  setDecayViewMode('all');
                }}
              >
                <span className="mc-radar__kpi-label">{copy.kpiFresh}</span>
                <div className="mc-radar__kpi-value-row">
                  <span className="mc-radar__kpi-count mc-radar__kpi-count--fresh">
                    {dist.fresh}
                  </span>
                  <span className="mc-radar__kpi-pct">
                    {formatPercentValue(dist.freshPct)}
                  </span>
                </div>
                <span className="mc-radar__kpi-hint">
                  {copy.kpiFreshHint(formatScorePct(dist.freshThreshold))}
                </span>
              </button>

              <button
                type="button"
                className="mc-radar__kpi-card mc-radar__kpi-card--interactive"
                data-testid="crystallizer-kpi-aging"
                onClick={() => {
                  setActiveTab('decay');
                  setDecayViewMode('all');
                }}
              >
                <span className="mc-radar__kpi-label">{copy.kpiAging}</span>
                <div className="mc-radar__kpi-value-row">
                  <span className="mc-radar__kpi-count mc-radar__kpi-count--aging">
                    {dist.aging}
                  </span>
                  <span className="mc-radar__kpi-pct">
                    {formatPercentValue(dist.agingPct)}
                  </span>
                </div>
                <span className="mc-radar__kpi-hint">{copy.kpiAgingHint}</span>
              </button>

              <button
                type="button"
                className={`mc-radar__kpi-card mc-radar__kpi-card--interactive${
                  activeTab === 'decay' && decayViewMode === 'stale'
                    ? ' mc-radar__kpi-card--active'
                    : ''
                }`}
                data-testid="crystallizer-kpi-stale"
                onClick={() => {
                  setActiveTab('decay');
                  setDecayViewMode('stale');
                }}
              >
                <span className="mc-radar__kpi-label">{copy.kpiStale}</span>
                <div className="mc-radar__kpi-value-row">
                  <span className="mc-radar__kpi-count mc-radar__kpi-count--stale">
                    {dist.staleCandidate}
                  </span>
                  <span className="mc-radar__kpi-pct">
                    {formatPercentValue(dist.staleCandidatePct)}
                  </span>
                </div>
                <span className="mc-radar__kpi-hint">
                  {copy.kpiStaleHint(formatScorePct(dist.staleThreshold))}
                </span>
              </button>
            </div>

            <div className="mc-radar__dist-bar-wrap">
              <div
                className="mc-radar__dist-bar"
                role="img"
                aria-label={copy.distBarAria}
              >
                <div
                  className="mc-radar__dist-seg mc-radar__dist-seg--fresh"
                  style={{ width: `${Math.max(0, Math.min(100, dist.freshPct))}%` }}
                />
                <div
                  className="mc-radar__dist-seg mc-radar__dist-seg--aging"
                  style={{ width: `${Math.max(0, Math.min(100, dist.agingPct))}%` }}
                />
                <div
                  className="mc-radar__dist-seg mc-radar__dist-seg--stale"
                  style={{
                    width: `${Math.max(0, Math.min(100, dist.staleCandidatePct))}%`,
                  }}
                />
              </div>
              <div className="mc-radar__dist-legend">
                <div className="mc-radar__dist-legend-items">
                  <span>
                    <span className="mc-radar__legend-dot mc-radar__legend-dot--fresh" />
                    {copy.kpiFresh} {formatPercentValue(dist.freshPct)}
                  </span>
                  <span>
                    <span className="mc-radar__legend-dot mc-radar__legend-dot--aging" />
                    {copy.kpiAging} {formatPercentValue(dist.agingPct)}
                  </span>
                  <span>
                    <span className="mc-radar__legend-dot mc-radar__legend-dot--stale" />
                    {copy.kpiStale} {formatPercentValue(dist.staleCandidatePct)}
                  </span>
                </div>
              </div>
            </div>
          </>
        ) : null}
      </div>

      {/* Main Tabbed Surface */}
      {radar ? (
        <div className="mc-radar__surface">
          <Tabs
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as MemoryCrystallizerTab)}
            items={[
              {
                key: 'decay',
                label: (
                  <Space size={6}>
                    <span>{copy.tabDecay}</span>
                    <Badge
                      count={staleCount}
                      showZero
                      color={staleCount > 0 ? 'red' : undefined}
                    />
                  </Space>
                ),
                children: (
                  <div>
                    <div className="mc-radar__toolbar">
                      <div className="mc-radar__toolbar-left">
                        <Segmented<MemoryDecayViewMode>
                          value={decayViewMode}
                          onChange={(val) => setDecayViewMode(val)}
                          options={[
                            {
                              value: 'stale',
                              label: `${copy.viewStaleOnly} (${staleCount})`,
                            },
                            {
                              value: 'all',
                              label: `${copy.viewAllScored} (${radar.scoredItems.length})`,
                            },
                          ]}
                        />
                        <Input.Search
                          allowClear
                          size="small"
                          style={{ width: 250 }}
                          placeholder={copy.searchPlaceholder}
                          value={searchText}
                          onChange={(e) => setSearchText(e.target.value)}
                          data-testid="crystallizer-decay-search"
                        />
                      </div>

                      <div className="mc-radar__toolbar-right">
                        <span className="mc-radar__selection-meta">
                          {copy.selectedSummary(
                            selectedMemoryIds.length,
                            selectedStaleIds.length,
                            MEMORY_ARCHIVE_MAX_BATCH_SIZE,
                          )}
                        </span>
                        {staleCount > 0 ? (
                          <Button
                            size="small"
                            onClick={() =>
                              setSelectedMemoryIds(
                                radar.staleCandidates
                                  .slice(0, MEMORY_ARCHIVE_MAX_BATCH_SIZE)
                                  .map((item) => item.memoryId),
                              )
                            }
                            data-testid="crystallizer-select-all-stale-btn"
                          >
                            {copy.selectAllStale}
                          </Button>
                        ) : null}
                        {selectedMemoryIds.length > 0 ? (
                          <Button
                            size="small"
                            onClick={() => setSelectedMemoryIds([])}
                            data-testid="crystallizer-clear-selection-btn"
                          >
                            {copy.clearSelection}
                          </Button>
                        ) : null}
                        <Tooltip
                          title={
                            selectedMemoryIds.length > MEMORY_SOP_MAX_MEMORY_IDS
                              ? copy.crystallizeLimitHint(MEMORY_SOP_MAX_MEMORY_IDS)
                              : undefined
                          }
                        >
                          <span className="mc-radar__tooltip-wrap">
                            <Button
                              size="small"
                              icon={<ExperimentOutlined />}
                              disabled={selectedMemoryIds.length === 0}
                              onClick={() => handleOpenCustomSop(selectedMemoryIds)}
                              data-testid="crystallizer-custom-sop-btn"
                            >
                              {copy.crystallizeSelectedBtn(
                                Math.min(
                                  selectedMemoryIds.length,
                                  MEMORY_SOP_MAX_MEMORY_IDS,
                                ),
                              )}
                            </Button>
                          </span>
                        </Tooltip>

                        <Tooltip
                          title={
                            !effectiveCanManage ? copy.adminOnlyTooltip : undefined
                          }
                        >
                          <span className="mc-radar__tooltip-wrap">
                            <Button
                              size="small"
                              type="primary"
                              danger
                              icon={<DeleteOutlined />}
                              disabled={!effectiveCanManage || staleCount === 0}
                              onClick={handleOpenArchiveModal}
                              data-testid="crystallizer-preview-archive-btn"
                            >
                              {copy.previewArchiveBtn(selectedStaleIds.length)}
                            </Button>
                          </span>
                        </Tooltip>
                      </div>
                    </div>

                    <Table<MemoryDecayCandidateDto>
                      rowKey="memoryId"
                      size="small"
                      loading={loading}
                      columns={decayColumns}
                      dataSource={decayRows}
                      rowSelection={{
                        selectedRowKeys: selectedMemoryIds,
                        preserveSelectedRowKeys: true,
                        onChange: (keys) => {
                          setSelectedMemoryIds(
                            keys
                              .map((key) => String(key))
                              .slice(0, MEMORY_ARCHIVE_MAX_BATCH_SIZE),
                          );
                        },
                      }}
                      locale={{
                        emptyText:
                          decayViewMode === 'stale'
                            ? copy.emptyStale
                            : copy.emptyDecay,
                      }}
                      pagination={{
                        pageSize: 10,
                        showSizeChanger: true,
                      }}
                    />
                  </div>
                ),
              },
              {
                key: 'contradictions',
                label: (
                  <Space size={6}>
                    <span>{copy.tabContradictions}</span>
                    <Badge
                      count={contradictionCount}
                      showZero
                      color={contradictionCount > 0 ? 'orange' : undefined}
                    />
                  </Space>
                ),
                children: (
                  <div>
                    <div className="mc-radar__toolbar">
                      <span className="mc-radar__selection-meta">
                        {copy.conflictSummary(
                          filteredContradictions.length,
                          contradictionCount,
                        )}
                      </span>
                      <div className="mc-radar__toolbar-right">
                        <Segmented<ContradictionSeverityFilter>
                          size="small"
                          value={severityFilter}
                          onChange={(val) => setSeverityFilter(val)}
                          options={[
                            { value: 'all', label: copy.filterSeverityAll },
                            { value: 'high', label: copy.severityLabels.high },
                            { value: 'medium', label: copy.severityLabels.medium },
                          ]}
                        />
                        <Segmented<ContradictionTypeFilter>
                          size="small"
                          value={conflictTypeFilter}
                          onChange={(val) => setConflictTypeFilter(val)}
                          options={[
                            { value: 'all', label: copy.filterTypeAll },
                            {
                              value: 'polarity_conflict',
                              label: copy.conflictTypeLabels.polarity_conflict,
                            },
                            {
                              value: 'value_conflict',
                              label: copy.conflictTypeLabels.value_conflict,
                            },
                          ]}
                        />
                      </div>
                    </div>

                    {filteredContradictions.length === 0 ? (
                      <Empty description={copy.emptyContradictions} />
                    ) : (
                      <div className="mc-radar__card-list">
                        {filteredContradictions.map(renderContradictionCard)}
                      </div>
                    )}
                  </div>
                ),
              },
              {
                key: 'clusters',
                label: (
                  <Space size={6}>
                    <span>{copy.tabClusters}</span>
                    <Badge
                      count={clusterCount}
                      showZero
                      color={clusterCount > 0 ? 'blue' : undefined}
                    />
                  </Space>
                ),
                children: (
                  <div>
                    <div className="mc-radar__toolbar">
                      <span className="mc-radar__selection-meta">
                        {copy.clustersToolbarHint}
                      </span>
                      {selectedMemoryIds.length > 0 ? (
                        <Button
                          size="small"
                          type="primary"
                          icon={<ExperimentOutlined />}
                          onClick={() => handleOpenCustomSop(selectedMemoryIds)}
                          data-testid="crystallizer-clusters-custom-sop-btn"
                        >
                          {copy.crystallizeSelectedBtn(
                            Math.min(
                              selectedMemoryIds.length,
                              MEMORY_SOP_MAX_MEMORY_IDS,
                            ),
                          )}
                        </Button>
                      ) : null}
                    </div>

                    {radar.episodicClusters.length === 0 ? (
                      <Empty description={copy.clustersEmpty} />
                    ) : (
                      <div className="mc-radar__cluster-grid">
                        {radar.episodicClusters.map((cluster) => (
                          <article
                            key={cluster.clusterId}
                            className="mc-radar__cluster-card"
                            data-testid={`crystallizer-cluster-${cluster.clusterId}`}
                          >
                            <Space
                              orientation="vertical"
                              size={8}
                              style={{ width: '100%' }}
                            >
                              <div className="mc-radar__cluster-head">
                                <div>
                                  <h3 className="mc-radar__cluster-title">
                                    {cluster.suggestedTitle}
                                  </h3>
                                  <span className="mc-radar__mono-pill">
                                    {cluster.suggestedSlug}
                                  </span>
                                </div>
                                <span
                                  className={`mc-radar__readiness-pill ${readinessToneClass(
                                    cluster.readinessPct,
                                  )}`}
                                >
                                  {copy.clusterReadiness(cluster.readinessPct)}
                                </span>
                              </div>

                              <Space size={4} wrap>
                                <Tag color="blue">{cluster.topicLabel}</Tag>
                                {cluster.sharedTopics.map((topic) => (
                                  <Tag key={`${cluster.clusterId}-st-${topic}`}>
                                    {topic}
                                  </Tag>
                                ))}
                              </Space>

                              <div className="mc-radar__memory-meta-row">
                                <span>
                                  {copy.clusterStats(
                                    cluster.memoryCount,
                                    cluster.succeededCount,
                                    cluster.failedCount,
                                  )}
                                </span>
                                <span>·</span>
                                <span>
                                  {copy.clusterImportance(
                                    formatScorePct(cluster.avgImportance),
                                  )}
                                </span>
                                <span>·</span>
                                <span>
                                  {cluster.employeeName ?? cluster.employeeId}
                                </span>
                              </div>

                              {cluster.samplePreviews.length > 0 ? (
                                <ul className="mc-radar__sample-list">
                                  {cluster.samplePreviews.map((sample, idx) => (
                                    <li key={`${cluster.clusterId}-s-${idx}`}>
                                      {sample}
                                    </li>
                                  ))}
                                </ul>
                              ) : null}
                            </Space>

                            <div className="mc-radar__cluster-footer">
                              <Tooltip title={formatDateTime(cluster.latestAt)}>
                                <span className="mc-radar__meta-time">
                                  {copy.clusterLatestPrefix}:{' '}
                                  {formatRelativeTime(cluster.latestAt)}
                                </span>
                              </Tooltip>
                              <Button
                                size="small"
                                type="primary"
                                icon={<FileTextOutlined />}
                                onClick={() => handleOpenClusterSop(cluster)}
                                data-testid={`crystallizer-cluster-preview-${cluster.clusterId}`}
                              >
                                {copy.clusterPreviewBtn}
                              </Button>
                            </div>
                          </article>
                        ))}
                      </div>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </div>
      ) : null}

      {/* Two-step ADMIN-gated Stale Archive Dry-Run -> Confirm Modal */}
      <Modal
        open={archiveModalOpen}
        title={copy.archiveModalTitle}
        width={680}
        destroyOnHidden
        onCancel={handleCloseArchiveModal}
        data-testid="crystallizer-archive-modal"
        footer={[
          <Button
            key="cancel"
            onClick={handleCloseArchiveModal}
            disabled={archiveApplying}
          >
            {copy.archiveCancelBtn}
          </Button>,
          <Button
            key="rerun"
            icon={<ReloadOutlined />}
            loading={archivePreviewLoading}
            disabled={archiveApplying || !effectiveCanManage}
            onClick={() => void runArchiveDryRun()}
            data-testid="crystallizer-rerun-dryrun-btn"
          >
            {copy.archiveRerunDryRun}
          </Button>,
          <Button
            key="confirm"
            type="primary"
            danger
            icon={<SafetyOutlined />}
            loading={archiveApplying}
            disabled={!canConfirmArchive}
            onClick={() => void handleConfirmArchive()}
            data-testid="crystallizer-confirm-archive-btn"
          >
            {copy.archiveConfirmBtn(archivePreview?.eligibleCount ?? 0)}
          </Button>,
        ]}
      >
        <div className="mc-radar__modal-stack">
          <Alert type="warning" showIcon title={copy.archiveDryRunBanner} />

          <div>
            <Text strong>{copy.archiveReasonLabel}</Text>
            <Input
              style={{ marginTop: 6 }}
              maxLength={MEMORY_ARCHIVE_REASON_MAX_LEN}
              placeholder={copy.archiveReasonPlaceholder}
              value={archiveReason}
              disabled={archiveApplying}
              onChange={(e) => setArchiveReason(e.target.value)}
              data-testid="crystallizer-archive-reason-input"
            />
          </div>

          {archivePreviewLoading ? (
            <Skeleton active paragraph={{ rows: 4 }} />
          ) : archivePreviewError ? (
            <Alert
              type="error"
              showIcon
              title={archivePreviewError}
              data-testid="crystallizer-archive-error-alert"
            />
          ) : archivePreview ? (
            <>
              <div className="mc-radar__modal-summary">
                <div className="mc-radar__modal-stat">
                  <span className="mc-radar__modal-stat-label">
                    {copy.archiveStatRequested}
                  </span>
                  <span className="mc-radar__modal-stat-value">
                    {archivePreview.requestedCount}
                  </span>
                </div>
                <div className="mc-radar__modal-stat">
                  <span className="mc-radar__modal-stat-label">
                    {copy.archiveStatEligible}
                  </span>
                  <span
                    className="mc-radar__modal-stat-value"
                    data-testid="crystallizer-dryrun-eligible-count"
                  >
                    {archivePreview.eligibleCount}
                  </span>
                </div>
                <div className="mc-radar__modal-stat">
                  <span className="mc-radar__modal-stat-label">
                    {copy.archiveStatSkipped}
                  </span>
                  <span className="mc-radar__modal-stat-value">
                    {archivePreview.skippedCount}
                  </span>
                </div>
              </div>

              {archivePreview.eligibleCount === 0 ? (
                <Alert type="info" showIcon title={copy.archiveNoEligibleAlert} />
              ) : (
                <div>
                  <Text strong>
                    {copy.archivePreviewListTitle(
                      archivePreview.items.length,
                      archivePreview.maxBatchSize,
                    )}
                  </Text>
                  <div
                    className="mc-radar__preview-list"
                    style={{ marginTop: 8 }}
                    data-testid="crystallizer-dryrun-preview-list"
                  >
                    {archivePreview.items.map((item) => (
                      <div key={item.memoryId} className="mc-radar__preview-item">
                        <div className="mc-radar__preview-item-head">
                          <Space size={4} wrap>
                            <Tag>{copy.scopeLabels[item.scope]}</Tag>
                            <Tag color="blue">{copy.kindLabels[item.kind]}</Tag>
                            <span>
                              {copy.idleDaysLabel(formatIdleDays(item.idleDays))}
                            </span>
                          </Space>
                          <Tag color="red">
                            {formatScorePct(item.retentionScore, 1)}
                          </Tag>
                        </div>
                        <span className="mc-radar__memory-preview">
                          {item.contentPreview}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {archivePreview.skipped.length > 0 ? (
                <div>
                  <Text type="secondary">
                    {copy.archiveSkippedListTitle(archivePreview.skipped.length)}
                  </Text>
                  <div className="mc-radar__preview-list" style={{ marginTop: 6 }}>
                    {archivePreview.skipped.map((skip) => (
                      <div
                        key={`${skip.memoryId}-${skip.reason}`}
                        className="mc-radar__preview-item"
                      >
                        <div className="mc-radar__preview-item-head">
                          <span className="mc-radar__mono-pill">
                            {skip.memoryId}
                          </span>
                          <Tag>
                            {copy.archiveSkipReasons[skip.reason] ?? skip.reason}
                          </Tag>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </Modal>

      {/* Episodic-to-SOP Skill Crystallizer Drawer */}
      <Drawer
        open={sopDrawerOpen}
        onClose={handleCloseSopDrawer}
        size={760}
        destroyOnHidden
        data-testid="crystallizer-sop-drawer"
        title={
          <Space size={8} wrap>
            <span>{copy.sopDrawerTitle}</span>
            <Tag color="processing">{copy.sopDryRunTag}</Tag>
          </Space>
        }
        extra={
          sopDraft ? (
            <Space size={8}>
              <Button
                size="small"
                icon={<CopyOutlined />}
                data-testid="crystallizer-copy-markdown-btn"
                onClick={() =>
                  void handleCopyText(
                    buildSopDraftMarkdown(sopDraft),
                    copy.sopViewMarkdown,
                  )
                }
              >
                {copy.sopCopyMarkdown}
              </Button>
              <Button
                size="small"
                type="primary"
                icon={<CopyOutlined />}
                data-testid="crystallizer-copy-json-btn"
                onClick={() =>
                  void handleCopyText(
                    buildSopDraftJson(sopDraft),
                    copy.sopViewJson,
                  )
                }
              >
                {copy.sopCopyJson}
              </Button>
            </Space>
          ) : null
        }
      >
        <div className="mc-radar__drawer-stack">
          {sopRequestContext ? (
            <div className="mc-radar__drawer-hint-bar">
              <Input
                size="small"
                style={{ flex: '1 1 240px' }}
                maxLength={MEMORY_SOP_TITLE_HINT_MAX_LEN}
                placeholder={
                  sopRequestContext.placeholderTitle ||
                  copy.sopTitleHintPlaceholder
                }
                value={sopTitleHint}
                onChange={(e) => setSopTitleHint(e.target.value)}
                data-testid="crystallizer-sop-title-hint-input"
              />
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={sopLoading}
                onClick={() =>
                  void executeSopPreview(sopRequestContext, sopTitleHint)
                }
                data-testid="crystallizer-sop-regenerate-btn"
              >
                {copy.sopRegenerateBtn}
              </Button>
            </div>
          ) : null}

          {sopLoading ? (
            <Skeleton active paragraph={{ rows: 8 }} />
          ) : sopError ? (
            <StateError
              error={sopError}
              title={copy.sopPreviewFail}
              onRetry={
                sopRequestContext
                  ? () => void executeSopPreview(sopRequestContext, sopTitleHint)
                  : undefined
              }
            />
          ) : sopDraft ? (
            <>
              <div className="mc-radar__sop-meta-grid">
                <div className="mc-radar__sop-meta-item">
                  <span className="mc-radar__sop-meta-label">
                    {copy.sopMetaSlug}
                  </span>
                  <span
                    className="mc-radar__mono-pill"
                    data-testid="crystallizer-sop-slug"
                  >
                    {sopDraft.suggestedSlug}
                  </span>
                </div>
                <div className="mc-radar__sop-meta-item">
                  <span className="mc-radar__sop-meta-label">
                    {copy.sopMetaConfidence}
                  </span>
                  <span
                    className={`mc-radar__readiness-pill ${readinessToneClass(
                      sopDraft.confidencePct,
                    )}`}
                    data-testid="crystallizer-sop-confidence"
                  >
                    {clampUnitPct(sopDraft.confidencePct)}%
                  </span>
                </div>
                <div className="mc-radar__sop-meta-item">
                  <span className="mc-radar__sop-meta-label">
                    {copy.sopMetaSha256}
                  </span>
                  <Space size={6}>
                    <Tooltip title={sopDraft.contentSha256}>
                      <span
                        className="mc-radar__mono-pill"
                        data-testid="crystallizer-sop-sha256"
                      >
                        {shortSha256(sopDraft.contentSha256)}
                      </span>
                    </Tooltip>
                    <Button
                      size="small"
                      type="text"
                      icon={<CopyOutlined />}
                      aria-label={copy.sopCopySha}
                      data-testid="crystallizer-copy-sha-btn"
                      onClick={() =>
                        void handleCopyText(sopDraft.contentSha256, 'SHA-256')
                      }
                    />
                  </Space>
                </div>
                <div className="mc-radar__sop-meta-item">
                  <span className="mc-radar__sop-meta-label">
                    {copy.sopMetaGeneratedAt}
                  </span>
                  <span className="mc-radar__sop-meta-value">
                    {formatDateTime(sopDraft.generatedAt)}
                  </span>
                </div>
              </div>

              <Segmented<SopDrawerViewMode>
                value={sopViewMode}
                onChange={(val) => setSopViewMode(val)}
                options={[
                  { value: 'structured', label: copy.sopViewStructured },
                  { value: 'markdown', label: copy.sopViewMarkdown },
                  { value: 'json', label: copy.sopViewJson },
                ]}
              />

              {sopViewMode === 'structured' ? (
                <>
                  <div>
                    <h3
                      className="mc-radar__title"
                      data-testid="crystallizer-sop-title"
                    >
                      {sopDraft.title}
                    </h3>
                  </div>

                  <div
                    className="mc-radar__trigger-box"
                    data-testid="crystallizer-sop-trigger"
                  >
                    <div className="mc-radar__trigger-label">
                      {copy.sopTriggerHeading}
                    </div>
                    <div>{sopDraft.triggerCondition}</div>
                  </div>

                  <div>
                    <Text strong>{copy.sopStepsHeading(sopDraft.steps.length)}</Text>
                    <ol
                      className="mc-radar__step-list"
                      style={{ marginTop: 8 }}
                      data-testid="crystallizer-sop-steps"
                    >
                      {sopDraft.steps.map((step) => (
                        <li
                          key={`${step.order}-${step.phase}`}
                          className="mc-radar__step-item"
                        >
                          <span className="mc-radar__step-num">{step.order}</span>
                          <div className="mc-radar__step-body">
                            <div className="mc-radar__step-head">
                              <span
                                className={`mc-radar__phase-pill mc-radar__phase-pill--${step.phase}`}
                              >
                                {copy.sopPhaseLabels[step.phase]}
                              </span>
                              <span className="mc-radar__step-action">
                                {step.action}
                              </span>
                            </div>
                            <span className="mc-radar__step-rationale">
                              {step.rationale}
                            </span>
                            {step.sourceMemoryIds.length > 0 ? (
                              <span className="mc-radar__meta-time">
                                {copy.sopStepSourcesCount(
                                  step.sourceMemoryIds.length,
                                )}
                              </span>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>

                  {sopDraft.sourceMemories.length > 0 ? (
                    <div>
                      <Text strong>
                        {copy.sopSourcesHeading(sopDraft.sourceMemories.length)}
                      </Text>
                      <div
                        className="mc-radar__preview-list"
                        style={{ marginTop: 8 }}
                      >
                        {sopDraft.sourceMemories.map((src) => (
                          <div
                            key={src.memoryId}
                            className="mc-radar__preview-item"
                          >
                            <div className="mc-radar__preview-item-head">
                              <Space size={4} wrap>
                                <Tag color="blue">
                                  {copy.kindLabels[src.kind]}
                                </Tag>
                                <Tag
                                  color={
                                    src.outcome === 'succeeded'
                                      ? 'green'
                                      : src.outcome === 'failed'
                                        ? 'red'
                                        : 'default'
                                  }
                                >
                                  {
                                    copy.sopOutcomeLabels[
                                      src.outcome ?? 'unknown'
                                    ]
                                  }
                                </Tag>
                              </Space>
                              <span>{formatDateTime(src.createdAt)}</span>
                            </div>
                            <span className="mc-radar__memory-preview">
                              {src.contentPreview}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </>
              ) : sopViewMode === 'markdown' ? (
                <pre
                  className="mc-radar__code-block"
                  data-testid="crystallizer-sop-markdown-preview"
                >
                  {buildSopDraftMarkdown(sopDraft)}
                </pre>
              ) : (
                <pre
                  className="mc-radar__code-block"
                  data-testid="crystallizer-sop-json-preview"
                >
                  {buildSopDraftJson(sopDraft)}
                </pre>
              )}
            </>
          ) : null}
        </div>
      </Drawer>
    </section>
  );
}

export default MemoryCrystallizerPanel;
