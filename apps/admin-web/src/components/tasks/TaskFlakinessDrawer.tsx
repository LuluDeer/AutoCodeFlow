// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2106 > 900、TaskFlakinessDrawer@L740 函数体 1515 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 定时任务抖动雷达抽屉（INNOV-20，100% 对齐后端 `INNOV-15` `TaskFlakinessReportDto`）。
 *
 * 功能概览：
 * - 7d / 14d / 30d 回看窗口切换，支持任务名/执行器搜索与「仅看执行器偏斜」快速筛查；
 * - 顶部 4 项核心 KPI 卡：高抖动/脆弱任务数（含严重数与扫描总量）、平均/峰值抖动评分、
 *   执行器偏斜告警数、高超时风险任务数；
 * - 抖动任务排行表：按 `flakinessScore` 降序排列，内置抖动分进度条（AntD 6 `Progress`
 *   使用 `railColor` 零弃用告警）、根因诊断标签、翻转率/失败率/超时率/重试占比、
 *   执行器偏斜告警徽标（对比异常执行器 vs 健康对照执行器）与行选中联动；
 * - 推荐重试 / 退避 / 超时配置卡片：整合 `currentConfig` 与 `suggestions[]`，展示「当前 -> 推荐」
 *   对比卡片（`maxRetry`、`retryDelay` + 指数退避 ±20% 抖动节奏、`timeout` / `timeoutAction` + P95/Max 耗时）、
 *   执行器偏斜诊断横幅与节点失败率分布、按优先级排序的中英双语建议明细，以及基于 `copyText`
 *   诚实反馈的一键复制 `PATCH /api/tasks/:id` 配置补丁 JSON；
 * - 内置中英双语（零未注册全局 i18n key，零孤立全角标点字面量），零 `transition: all`，
 *   全面基于 AntD 6 `theme.useToken()` 与 `color-mix` 适配亮/暗双主题。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Empty,
  Input,
  Progress,
  Segmented,
  Skeleton,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { TableColumnsType } from 'antd';
import {
  ArrowRightOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  ClusterOutlined,
  CopyOutlined,
  FieldTimeOutlined,
  RadarChartOutlined,
  ReloadOutlined,
  RetweetOutlined,
  SearchOutlined,
  SlidersOutlined,
  SwapOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_TASK_FLAKINESS_DAYS,
  DEFAULT_TASK_FLAKINESS_LIMIT,
  TASK_FLAKINESS_WINDOW_PRESETS,
  getTaskFlakinessReport,
} from '../../api/taskReliability';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

// ── 契约类型（100% 对齐后端 TaskFlakinessReportDto；由 api/taskReliability.ts 以 export type 重导出）──

export type TaskFlakinessWindowDays = 7 | 14 | 30;

export type FlakinessGrade = 'healthy' | 'watch' | 'flaky' | 'critical' | (string & {});

export type ExecutorSkewSeverity = 'high' | 'medium' | (string & {});

export type TuningSuggestionType =
  | 'executor_pinning'
  | 'timeout'
  | 'retry_policy'
  | 'retry_backoff'
  | (string & {});

export type TuningSuggestionPriority = 'high' | 'medium' | 'low' | (string & {});

export type TaskDiagnosisCode =
  | 'high_state_flip'
  | 'high_timeout_rate'
  | 'executor_skew'
  | 'retry_strain'
  | 'persistent_failure'
  | (string & {});

export type TerminalOutcome = 'success' | 'failed' | 'timeout' | (string & {});

export interface TaskFlakinessQuery {
  /** 回看分析时间窗天数（1..90，默认 14） */
  days?: number;
  /** 返回任务诊断条数上限（1..100，默认 20） */
  limit?: number;
}

/** 单个执行器维度上的任务稳定性分布统计（与 ExecutorReliabilityBreakdownDto 对齐）。 */
export interface ExecutorReliabilityBreakdown {
  executorKey: string;
  executorId: string | null;
  executorAddress: string | null;
  executorName: string;
  totalRuns: number;
  successCount: number;
  failedCount: number;
  timeoutCount: number;
  /** 0..1 失败率 */
  failureRate: number;
  /** 0..1 超时率 */
  timeoutRate: number;
  avgDurationMs: number | null;
}

/** 同一任务跨执行器的偏斜诊断结论（与 ExecutorSkewDiagnosticDto 对齐）。 */
export interface ExecutorSkewDiagnostic {
  detected: boolean;
  severity: ExecutorSkewSeverity;
  suspectExecutor: ExecutorReliabilityBreakdown;
  healthyExecutor: ExecutorReliabilityBreakdown;
  /** 0..1 失败率差值 */
  failureRateDelta: number;
  summaryZh: string;
  summaryEn: string;
}

/** 可直接映射至 PATCH /api/tasks/:id 的调优字段片段（与 TaskTuningPatchDto 对齐）。 */
export interface TaskTuningPatch {
  maxRetry?: number;
  retryDelay?: number;
  timeout?: number;
  timeoutAction?: string;
  executorId?: string;
}

/** 单条可落地的任务可靠性调优建议（与 TaskTuningSuggestionDto 对齐）。 */
export interface TaskTuningSuggestion {
  type: TuningSuggestionType;
  priority: TuningSuggestionPriority;
  titleZh: string;
  titleEn: string;
  rationaleZh: string;
  rationaleEn: string;
  currentValues: TaskTuningPatch;
  recommendedValues: TaskTuningPatch;
}

/** 任务当前可靠性配置快照（与 TaskCurrentConfigSnapshotDto 对齐）。 */
export interface TaskCurrentConfigSnapshot {
  timeout: number;
  maxRetry: number;
  retryDelay: number;
  timeoutAction: string | null;
  pinnedExecutorId: string | null;
}

/** 单个任务的抖动评分、执行器偏斜诊断与调优建议明细（与 TaskReliabilityItemDto 对齐）。 */
export interface TaskReliabilityItem {
  taskId: string;
  taskName: string;
  taskStatus: string;
  triggerType: string;
  flakinessScore: number;
  grade: FlakinessGrade;
  totalRuns: number;
  successCount: number;
  failedCount: number;
  timeoutCount: number;
  /** 0..1 失败率 */
  failureRate: number;
  /** 0..1 超时率 */
  timeoutRate: number;
  flipCount: number;
  transitionCount: number;
  /** 0..1 状态翻转率 */
  flipRate: number;
  retryUsedRuns: number;
  /** 0..1 重试触发占比 */
  retryUsageRate: number;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
  maxDurationMs: number | null;
  lastOutcome: TerminalOutcome;
  lastExecutionAt: string | null;
  diagnosisCodes: TaskDiagnosisCode[];
  currentConfig: TaskCurrentConfigSnapshot;
  executorSkew: ExecutorSkewDiagnostic | null;
  executorBreakdown: ExecutorReliabilityBreakdown[];
  suggestions: TaskTuningSuggestion[];
}

/** 定时任务可靠性与抖动评估全局摘要（与 TaskReliabilitySummaryDto 对齐）。 */
export interface TaskReliabilitySummary {
  analyzedTaskCount: number;
  returnedTaskCount: number;
  totalExecutionsAnalyzed: number;
  flakyTaskCount: number;
  criticalTaskCount: number;
  executorSkewTaskCount: number;
  highTimeoutTaskCount: number;
  avgFlakinessScore: number;
  truncated: boolean;
}

/** `GET /api/tasks/reliability/flakiness` 完整响应（与 TaskFlakinessReportDto 对齐）。 */
export interface TaskFlakinessReport {
  generatedAt: string;
  windowDays: number;
  limit: number;
  summary: TaskReliabilitySummary;
  items: TaskReliabilityItem[];
}

export interface TaskFlakinessDrawerProps {
  /** 是否打开抽屉 */
  open: boolean;
  /** 关闭回调 */
  onClose: () => void;
  /** 可选默认回看窗口天数（默认 14） */
  initialDays?: TaskFlakinessWindowDays;
  /** 可选返回任务诊断条数上限（默认 20） */
  limit?: number;
  /** 可选点击任务名或「前往任务详情应用」回调（如跳转 `/tasks/:id`） */
  onNavigateTask?: (taskId: string) => void;
}

// ── 内置中英双语字典（零未注册全局 i18n key，零孤立全角标点字面量）───────────

type NormalizedGrade = 'critical' | 'flaky' | 'watch' | 'healthy';

interface FlakinessCopy {
  drawerTitle: string;
  drawerSubtitle: (days: number, limit: number) => string;
  refreshBtn: string;
  generatedAtLabel: (ts: string) => string;
  windowLabel: string;
  windowDayOption: (days: number) => string;
  searchPlaceholder: string;
  searchAriaLabel: string;
  skewOnlyBtn: (count: number) => string;
  truncatedTitle: string;
  truncatedDesc: (execCount: number) => string;
  loadErrorTitle: string;
  retryBtn: string;
  kpiFlakyLabel: string;
  kpiFlakySub: (criticalCount: number, analyzedTasks: number) => string;
  kpiAvgScoreLabel: string;
  kpiAvgScoreSub: (peakScore: number) => string;
  kpiAvgScoreSteady: string;
  kpiSkewLabel: string;
  kpiSkewSubAlert: (count: number) => string;
  kpiSkewSubBalanced: string;
  kpiTimeoutLabel: string;
  kpiTimeoutSubRuns: (totalExecs: number) => string;
  tableSectionTitle: string;
  tableCountTag: (shown: number, total: number) => string;
  clearFiltersBtn: string;
  filteredEmptyTitle: string;
  healthyEmptyTitle: string;
  healthyEmptyDesc: (days: number, analyzedTasks: number) => string;
  zeroRunsEmptyTitle: string;
  zeroRunsEmptyDesc: (days: number) => string;
  colRank: string;
  colTask: string;
  colScore: string;
  colMetrics: string;
  colSkew: string;
  colAction: string;
  gradeLabels: Record<NormalizedGrade, string>;
  diagnosisLabels: Record<string, string>;
  triggerLabels: Record<string, string>;
  outcomeLabels: Record<string, string>;
  flipsCaption: (flips: number, transitions: number, pct: string) => string;
  failureRateTag: (pct: string, failed: number, total: number) => string;
  timeoutRateTag: (pct: string, count: number) => string;
  retryUsageTag: (pct: string) => string;
  skewBadgeLabel: (executor: string, ratePct: string) => string;
  skewTooltip: (
    suspectName: string,
    suspectRatePct: string,
    healthyName: string,
    healthyRatePct: string,
    deltaPct: string,
  ) => string;
  skewBalancedTag: string;
  inspectBtn: string;
  selectedBtn: string;
  openTaskTooltip: string;
  recSectionTitle: string;
  recSectionSubtitle: (taskName: string) => string;
  recCopyBtn: string;
  recCopiedBtn: string;
  recCopySuccess: (taskName: string) => string;
  recCopyFailed: string;
  recOpenTaskBtn: string;
  recSkewAlertTitle: (suspectName: string, ratePct: string, deltaPct: string) => string;
  recSkewSuspectLabel: string;
  recSkewHealthyLabel: string;
  recSkewRunsSummary: (failed: number, total: number, ratePct: string) => string;
  recRetryTitle: string;
  recRetryUnit: (n: number) => string;
  recRetryUsageHint: (pct: string, used: number, total: number) => string;
  recBackoffTitle: string;
  recBackoffStrategyTag: string;
  recBackoffCadenceLabel: (cadence: string) => string;
  recTimeoutTitle: string;
  recTimeoutUnlimited: string;
  recTimeoutP95Tag: (dur: string) => string;
  recTimeoutMaxTag: (dur: string) => string;
  recCurrentLabel: string;
  recSuggestedLabel: string;
  recKeepCurrentTag: string;
  recChangedTag: string;
  recSuggestionsHeading: (count: number) => string;
  recNoSuggestionsHint: string;
  recBreakdownHeading: string;
  recPatchHeading: string;
  recPatchNoChangeHint: string;
  suggestionTypeLabels: Record<string, string>;
  priorityLabels: Record<string, string>;
  timeoutActionLabels: Record<string, string>;
  lastExecCaption: (ts: string) => string;
  pinExecutorHint: (executorId: string) => string;
}

const COPY_ZH: FlakinessCopy = {
  drawerTitle: '定时任务抖动雷达',
  drawerSubtitle: (days, limit) => `近 ${days} 天 · Top ${limit}`,
  refreshBtn: '刷新',
  generatedAtLabel: (ts) => `分析生成于 ${ts}`,
  windowLabel: '回看窗口',
  windowDayOption: (days) => `${days} 天`,
  searchPlaceholder: '搜索任务名或执行器',
  searchAriaLabel: '按任务名或执行器筛选',
  skewOnlyBtn: (count) => `仅看执行器偏斜 (${count})`,
  truncatedTitle: '单次扫描已触及安全上限',
  truncatedDesc: (execCount) =>
    `本次已基于最新 ${execCount} 条非合成终态执行记录生成评分，建议缩短回看窗口获取更完整采样。`,
  loadErrorTitle: '加载定时任务抖动雷达失败',
  retryBtn: '重试',
  kpiFlakyLabel: '高抖动任务数',
  kpiFlakySub: (criticalCount, analyzedTasks) =>
    `严重 ${criticalCount} 项 · 共扫描 ${analyzedTasks} 个任务`,
  kpiAvgScoreLabel: '平均抖动评分',
  kpiAvgScoreSub: (peakScore) => `榜首任务峰值 ${peakScore} / 100`,
  kpiAvgScoreSteady: '当前窗口任务整体稳定',
  kpiSkewLabel: '执行器偏斜告警',
  kpiSkewSubAlert: (count) => `${count} 个任务存在单执行器高失败偏斜`,
  kpiSkewSubBalanced: '各执行器失败分布均衡',
  kpiTimeoutLabel: '高超时风险任务',
  kpiTimeoutSubRuns: (totalExecs) => `累计评估 ${totalExecs} 次终态执行`,
  tableSectionTitle: '抖动任务排行榜',
  tableCountTag: (shown, total) =>
    shown === total ? `共 ${total} 项` : `展示 ${shown} / ${total} 项`,
  clearFiltersBtn: '清除筛选',
  filteredEmptyTitle: '当前筛选条件下暂无匹配的抖动任务',
  healthyEmptyTitle: '未检测到显著抖动任务',
  healthyEmptyDesc: (days, analyzedTasks) =>
    `近 ${days} 天纳入分析的 ${analyzedTasks} 个任务运行稳定，未发现频繁状态翻转、高超时或单执行器偏斜异常。`,
  zeroRunsEmptyTitle: '回看窗口内暂无终态执行样本',
  zeroRunsEmptyDesc: (days) =>
    `近 ${days} 天暂无可评估的非合成终态执行记录，可切换 30 天窗口或待任务运行后再查看。`,
  colRank: '排名',
  colTask: '任务与根因标签',
  colScore: '抖动评分',
  colMetrics: '翻转 / 失败 / 超时',
  colSkew: '执行器偏斜',
  colAction: '调优建议',
  gradeLabels: {
    critical: '严重脆弱',
    flaky: '高频抖动',
    watch: '持续关注',
    healthy: '运行健康',
  },
  diagnosisLabels: {
    high_state_flip: '频繁翻转',
    high_timeout_rate: '高超时率',
    executor_skew: '执行器偏斜',
    retry_strain: '重试承压',
    persistent_failure: '持续失败',
  },
  triggerLabels: {
    cron: 'Cron',
    fixed_rate: '固定频率',
    api: 'API',
    manual: '手动',
  },
  outcomeLabels: {
    success: '最近成功',
    failed: '最近失败',
    timeout: '最近超时',
  },
  flipsCaption: (flips, transitions, pct) =>
    `翻转 ${flips}/${transitions} (${pct}%)`,
  failureRateTag: (pct, failed, total) => `失败 ${pct}% (${failed}/${total})`,
  timeoutRateTag: (pct, count) => `超时 ${pct}% (${count})`,
  retryUsageTag: (pct) => `重试触发 ${pct}%`,
  skewBadgeLabel: (executor, ratePct) => `${executor} · ${ratePct}%`,
  skewTooltip: (suspectName, suspectRatePct, healthyName, healthyRatePct, deltaPct) =>
    `异常节点 ${suspectName} 失败率 ${suspectRatePct}%，健康对照 ${healthyName} 仅 ${healthyRatePct}%（差值 +${deltaPct}%）`,
  skewBalancedTag: '分布均衡',
  inspectBtn: '查看配置',
  selectedBtn: '当前选中',
  openTaskTooltip: '点击前往任务详情页调整重试/超时/执行器配置',
  recSectionTitle: '推荐重试 / 退避 / 超时配置',
  recSectionSubtitle: (taskName) => `针对「${taskName}」的弹性调优方案`,
  recCopyBtn: '复制建议配置 JSON',
  recCopiedBtn: '已复制配置',
  recCopySuccess: (taskName) => `已复制「${taskName}」的推荐弹性配置 JSON`,
  recCopyFailed: '复制失败，请检查浏览器剪贴板权限后重试',
  recOpenTaskBtn: '前往任务详情应用',
  recSkewAlertTitle: (suspectName, ratePct, deltaPct) =>
    `执行器偏斜告警: 节点 ${suspectName} 失败率 ${ratePct}%（高于对照节点 +${deltaPct}%）`,
  recSkewSuspectLabel: '异常高失败节点',
  recSkewHealthyLabel: '健康对照节点',
  recSkewRunsSummary: (failed, total, ratePct) => `${failed}/${total} 失败 (${ratePct}%)`,
  recRetryTitle: '重试次数 (maxRetry)',
  recRetryUnit: (n) => `${n} 次`,
  recRetryUsageHint: (pct, used, total) =>
    `窗口内重试触发占比 ${pct}% (${used}/${total} 次执行)`,
  recBackoffTitle: '退避间隔 (retryDelay)',
  recBackoffStrategyTag: '指数退避 ±20% 抖动',
  recBackoffCadenceLabel: (cadence) => `退避节奏: ${cadence}`,
  recTimeoutTitle: '超时上限与策略 (timeout)',
  recTimeoutUnlimited: '不限制',
  recTimeoutP95Tag: (dur) => `P95 ${dur}`,
  recTimeoutMaxTag: (dur) => `Max ${dur}`,
  recCurrentLabel: '当前配置',
  recSuggestedLabel: '推荐配置',
  recKeepCurrentTag: '保持当前',
  recChangedTag: '建议调整',
  recSuggestionsHeading: (count) => `自动诊断调优清单 (${count})`,
  recNoSuggestionsHint: '该任务当前重试、退避与超时参数处于合理区间，建议结合下方执行器分布持续观察。',
  recBreakdownHeading: '按执行器稳定性分布',
  recPatchHeading: '建议更新补丁 (PATCH /api/tasks/:id)',
  recPatchNoChangeHint: '当前无需修改参数（已展示当前生效配置快照）。',
  suggestionTypeLabels: {
    executor_pinning: '执行器隔离',
    timeout: '超时调优',
    retry_policy: '重试策略',
    retry_backoff: '退避间隔',
  },
  priorityLabels: {
    high: '高优',
    medium: '中优',
    low: '低优',
  },
  timeoutActionLabels: {
    kill: '超时强杀 (kill)',
    kill_retry: '强杀并重试 (kill_retry)',
    notify_only: '仅告警通知 (notify_only)',
  },
  lastExecCaption: (ts) => `最近执行 ${ts}`,
  pinExecutorHint: (executorId) => `建议临时固定至健康执行器: ${executorId}`,
};

const COPY_EN: FlakinessCopy = {
  drawerTitle: 'Scheduled Task Flakiness Radar',
  drawerSubtitle: (days, limit) => `Last ${days}d · Top ${limit}`,
  refreshBtn: 'Refresh',
  generatedAtLabel: (ts) => `Generated ${ts}`,
  windowLabel: 'Lookback',
  windowDayOption: (days) => `${days}d`,
  searchPlaceholder: 'Filter by task or executor',
  searchAriaLabel: 'Filter flaky tasks by name or executor',
  skewOnlyBtn: (count) => `Executor Skew Only (${count})`,
  truncatedTitle: 'Single-scan safety cap reached',
  truncatedDesc: (execCount) =>
    `Scores are computed from the latest ${execCount} non-synthetic terminal runs. Narrow the window for exhaustive coverage.`,
  loadErrorTitle: 'Failed to load task flakiness radar',
  retryBtn: 'Retry',
  kpiFlakyLabel: 'Flaky Tasks',
  kpiFlakySub: (criticalCount, analyzedTasks) =>
    `${criticalCount} critical · ${analyzedTasks} tasks analyzed`,
  kpiAvgScoreLabel: 'Avg Flakiness Score',
  kpiAvgScoreSub: (peakScore) => `Top task peak ${peakScore} / 100`,
  kpiAvgScoreSteady: 'Overall fleet stability healthy',
  kpiSkewLabel: 'Executor Skew Alerts',
  kpiSkewSubAlert: (count) => `${count} task${count === 1 ? '' : 's'} skewed on a specific node`,
  kpiSkewSubBalanced: 'Failure rate balanced across nodes',
  kpiTimeoutLabel: 'High-Timeout Tasks',
  kpiTimeoutSubRuns: (totalExecs) => `${totalExecs} terminal runs evaluated`,
  tableSectionTitle: 'Flaky Task Ranking',
  tableCountTag: (shown, total) =>
    shown === total ? `${total} total` : `${shown} of ${total}`,
  clearFiltersBtn: 'Reset Filters',
  filteredEmptyTitle: 'No flaky tasks match the current filter',
  healthyEmptyTitle: 'No flaky scheduled tasks detected',
  healthyEmptyDesc: (days, analyzedTasks) =>
    `All ${analyzedTasks} evaluated tasks stayed steady over the last ${days} days with no severe flipping, timeout spikes, or executor skew.`,
  zeroRunsEmptyTitle: 'No terminal execution samples in window',
  zeroRunsEmptyDesc: (days) =>
    `No non-synthetic terminal runs found in the last ${days} days. Try expanding the window to 30d.`,
  colRank: 'Rank',
  colTask: 'Task & Root Causes',
  colScore: 'Flakiness Score',
  colMetrics: 'Flips / Failures / Timeouts',
  colSkew: 'Executor Skew',
  colAction: 'Tuning',
  gradeLabels: {
    critical: 'Critical',
    flaky: 'Flaky',
    watch: 'Watch',
    healthy: 'Healthy',
  },
  diagnosisLabels: {
    high_state_flip: 'High Flip',
    high_timeout_rate: 'High Timeout',
    executor_skew: 'Executor Skew',
    retry_strain: 'Retry Strain',
    persistent_failure: 'Persistent Fail',
  },
  triggerLabels: {
    cron: 'Cron',
    fixed_rate: 'Fixed Rate',
    api: 'API',
    manual: 'Manual',
  },
  outcomeLabels: {
    success: 'Last OK',
    failed: 'Last Failed',
    timeout: 'Last Timeout',
  },
  flipsCaption: (flips, transitions, pct) =>
    `Flips ${flips}/${transitions} (${pct}%)`,
  failureRateTag: (pct, failed, total) => `Fail ${pct}% (${failed}/${total})`,
  timeoutRateTag: (pct, count) => `Timeout ${pct}% (${count})`,
  retryUsageTag: (pct) => `Retry used ${pct}%`,
  skewBadgeLabel: (executor, ratePct) => `${executor} · ${ratePct}%`,
  skewTooltip: (suspectName, suspectRatePct, healthyName, healthyRatePct, deltaPct) =>
    `Suspect ${suspectName} failed ${suspectRatePct}% vs healthy ${healthyName} at ${healthyRatePct}% (+${deltaPct}% delta)`,
  skewBalancedTag: 'Balanced',
  inspectBtn: 'Inspect',
  selectedBtn: 'Selected',
  openTaskTooltip: 'Open task detail to update retry, timeout, or executor settings',
  recSectionTitle: 'Recommended Retry / Backoff / Timeout Config',
  recSectionSubtitle: (taskName) => `Resilience tuning profile for "${taskName}"`,
  recCopyBtn: 'Copy Config JSON',
  recCopiedBtn: 'Copied',
  recCopySuccess: (taskName) => `Copied recommended config JSON for "${taskName}"`,
  recCopyFailed: 'Copy failed. Check clipboard permissions and retry.',
  recOpenTaskBtn: 'Open Task Settings',
  recSkewAlertTitle: (suspectName, ratePct, deltaPct) =>
    `Executor Skew Alert: ${suspectName} failed ${ratePct}% (+${deltaPct}% vs healthy peer)`,
  recSkewSuspectLabel: 'Suspect Node',
  recSkewHealthyLabel: 'Healthy Baseline',
  recSkewRunsSummary: (failed, total, ratePct) => `${failed}/${total} failed (${ratePct}%)`,
  recRetryTitle: 'Max Retries (maxRetry)',
  recRetryUnit: (n) => `${n} ${n === 1 ? 'retry' : 'retries'}`,
  recRetryUsageHint: (pct, used, total) =>
    `Retry triggered on ${pct}% of runs (${used}/${total})`,
  recBackoffTitle: 'Backoff Delay (retryDelay)',
  recBackoffStrategyTag: 'Exponential ±20% Jitter',
  recBackoffCadenceLabel: (cadence) => `Cadence: ${cadence}`,
  recTimeoutTitle: 'Timeout & Policy (timeout)',
  recTimeoutUnlimited: 'Unlimited',
  recTimeoutP95Tag: (dur) => `P95 ${dur}`,
  recTimeoutMaxTag: (dur) => `Max ${dur}`,
  recCurrentLabel: 'Current',
  recSuggestedLabel: 'Recommended',
  recKeepCurrentTag: 'Keep',
  recChangedTag: 'Adjust',
  recSuggestionsHeading: (count) => `Actionable Tuning Suggestions (${count})`,
  recNoSuggestionsHint:
    'Current retry, backoff, and timeout settings look balanced. Keep monitoring executor health below.',
  recBreakdownHeading: 'Per-Executor Reliability Breakdown',
  recPatchHeading: 'Suggested Patch Payload (PATCH /api/tasks/:id)',
  recPatchNoChangeHint: 'No parameter changes required (showing current effective snapshot).',
  suggestionTypeLabels: {
    executor_pinning: 'Executor Pinning',
    timeout: 'Timeout',
    retry_policy: 'Retry Policy',
    retry_backoff: 'Retry Backoff',
  },
  priorityLabels: {
    high: 'High',
    medium: 'Medium',
    low: 'Low',
  },
  timeoutActionLabels: {
    kill: 'Kill Process (kill)',
    kill_retry: 'Kill & Retry (kill_retry)',
    notify_only: 'Notify Only (notify_only)',
  },
  lastExecCaption: (ts) => `Last run ${ts}`,
  pinExecutorHint: (executorId) => `Recommended temporary healthy executor pin: ${executorId}`,
};

// ── 纯计算辅助函数（严格无 transition: all，仅模块内部使用）──────────────────

const SAFE_MOTION_STYLE: CSSProperties = {
  transitionProperty: 'background-color, border-color, color, box-shadow, opacity, transform',
  transitionDuration: '160ms',
  transitionTimingFunction: 'ease',
};

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** 将后端 0..1 比率安全格式化为 0..100 百分比字符串（兼容 0..100 兜底值）。 */
function formatRatePct(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return '0';
  const pct = rate <= 1 ? rate * 100 : rate;
  const clamped = Math.max(0, Math.min(100, pct));
  const rounded = Math.round(clamped * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function formatNumber(n: number, isEn: boolean): string {
  if (!Number.isFinite(n)) return '0';
  return new Intl.NumberFormat(isEn ? 'en-US' : 'zh-CN').format(n);
}

function formatSeconds(sec: number | null | undefined, unlimitedText?: string): string {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const rounded = Math.max(0, Math.round(sec));
  if (rounded === 0 && unlimitedText) return unlimitedText;
  if (rounded < 60) return `${rounded}s`;
  if (rounded < 3600) {
    const mins = Math.floor(rounded / 60);
    const rem = rounded % 60;
    return rem > 0 ? `${rounded}s (${mins}m ${rem}s)` : `${rounded}s (${mins}m)`;
  }
  const hrs = Math.floor(rounded / 3600);
  const mins = Math.floor((rounded % 3600) / 60);
  return mins > 0 ? `${rounded}s (${hrs}h ${mins}m)` : `${rounded}s (${hrs}h)`;
}

function formatDurationMsShort(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const safe = Math.max(0, ms);
  if (safe < 1000) return `${Math.round(safe)}ms`;
  const sec = safe / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
}

function normalizeGrade(item: TaskReliabilityItem): NormalizedGrade {
  const raw = item.grade?.trim().toLowerCase();
  if (raw === 'critical') return 'critical';
  if (raw === 'flaky') return 'flaky';
  if (raw === 'watch') return 'watch';
  if (raw === 'healthy') return 'healthy';
  const score = clampScore(item.flakinessScore);
  if (score >= 70) return 'critical';
  if (score >= 40) return 'flaky';
  if (score >= 20) return 'watch';
  return 'healthy';
}

function hasSkew(item: TaskReliabilityItem): boolean {
  return Boolean(item.executorSkew && item.executorSkew.detected);
}

function priorityWeight(priority: string): number {
  const p = priority.trim().toLowerCase();
  if (p === 'high') return 3;
  if (p === 'medium') return 2;
  return 1;
}

function buildBackoffCadence(delaySec: number, maxRetry: number): string {
  const base = Math.max(0, Math.round(delaySec));
  if (base === 0) return '0s';
  const stepsCount = Math.max(1, Math.min(Math.round(maxRetry) || 3, 4));
  const steps: string[] = [];
  for (let i = 0; i < stepsCount; i += 1) {
    steps.push(`${base * Math.pow(2, i)}s`);
  }
  return `${steps.join(' -> ')} (±20%)`;
}

/** 合并所有建议中的 recommendedValues 得到可直接提交至 PATCH /api/tasks/:id 的补丁。 */
function mergeRecommendedPatch(item: TaskReliabilityItem): {
  merged: TaskTuningPatch;
  hasAnyRecommendation: boolean;
} {
  const merged: TaskTuningPatch = {};
  const sorted = [...(item.suggestions ?? [])].sort(
    (a, b) => priorityWeight(b.priority) - priorityWeight(a.priority),
  );
  for (const s of sorted) {
    const rec = s.recommendedValues;
    if (!rec) continue;
    if (typeof rec.maxRetry === 'number' && merged.maxRetry === undefined) {
      merged.maxRetry = rec.maxRetry;
    }
    if (typeof rec.retryDelay === 'number' && merged.retryDelay === undefined) {
      merged.retryDelay = rec.retryDelay;
    }
    if (typeof rec.timeout === 'number' && merged.timeout === undefined) {
      merged.timeout = rec.timeout;
    }
    if (typeof rec.timeoutAction === 'string' && merged.timeoutAction === undefined) {
      merged.timeoutAction = rec.timeoutAction;
    }
    if (typeof rec.executorId === 'string' && merged.executorId === undefined) {
      merged.executorId = rec.executorId;
    }
  }
  const hasAnyRecommendation = Object.keys(merged).length > 0;
  return { merged, hasAnyRecommendation };
}

function buildEffectivePatchJson(item: TaskReliabilityItem): {
  json: string;
  hasAnyRecommendation: boolean;
} {
  const { merged, hasAnyRecommendation } = mergeRecommendedPatch(item);
  if (hasAnyRecommendation) {
    return { json: JSON.stringify(merged, null, 2), hasAnyRecommendation: true };
  }
  const snapshot: TaskTuningPatch = {
    maxRetry: item.currentConfig.maxRetry,
    retryDelay: item.currentConfig.retryDelay,
    timeout: item.currentConfig.timeout,
    ...(item.currentConfig.timeoutAction ? { timeoutAction: item.currentConfig.timeoutAction } : {}),
  };
  return { json: JSON.stringify(snapshot, null, 2), hasAnyRecommendation: false };
}

// ── 主组件 ───────────────────────────────────────────────────────────────────

export function TaskFlakinessDrawer({
  open,
  onClose,
  initialDays = DEFAULT_TASK_FLAKINESS_DAYS as TaskFlakinessWindowDays,
  limit = DEFAULT_TASK_FLAKINESS_LIMIT,
  onNavigateTask,
}: TaskFlakinessDrawerProps) {
  const { token } = theme.useToken();
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY_EN : COPY_ZH;

  const [windowDays, setWindowDays] = useState<TaskFlakinessWindowDays>(initialDays);
  const [searchText, setSearchText] = useState<string>('');
  const [skewOnly, setSkewOnly] = useState<boolean>(false);
  const [data, setData] = useState<TaskFlakinessReport | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [copiedTaskId, setCopiedTaskId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 打开抽屉时同步初始窗口并重置本地筛选
  useEffect(() => {
    if (!open) return;
    setWindowDays(initialDays);
    setSearchText('');
    setSkewOnly(false);
  }, [open, initialDays]);

  // 卸载清理在途请求与复制提示定时器
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const fetchFlakiness = useCallback(
    async (daysToFetch: number) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setErrorMsg(null);

      try {
        const res = await getTaskFlakinessReport(
          { days: daysToFetch, limit },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const sortedItems = [...(res.items ?? [])].sort((a, b) => {
          const scoreDiff = clampScore(b.flakinessScore) - clampScore(a.flakinessScore);
          if (scoreDiff !== 0) return scoreDiff;
          return (b.flipCount ?? 0) - (a.flipCount ?? 0);
        });
        setData({ ...res, items: sortedItems });
        setSelectedTaskId((prev) => {
          if (prev && sortedItems.some((item) => item.taskId === prev)) {
            return prev;
          }
          return sortedItems[0]?.taskId ?? null;
        });
      } catch (err: unknown) {
        if (controller.signal.aborted || isCancel(err)) return;
        setErrorMsg(getErrMsg(err, copy.loadErrorTitle));
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [limit, copy.loadErrorTitle],
  );

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      return;
    }
    void fetchFlakiness(windowDays);
  }, [open, windowDays, fetchFlakiness]);

  const handleRefresh = useCallback(() => {
    void fetchFlakiness(windowDays);
  }, [fetchFlakiness, windowDays]);

  const items = useMemo(() => data?.items ?? [], [data]);

  const skewAlertCount = useMemo(() => {
    if (typeof data?.summary?.executorSkewTaskCount === 'number') {
      return data.summary.executorSkewTaskCount;
    }
    return items.filter(hasSkew).length;
  }, [data, items]);

  const filteredItems = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return items.filter((item) => {
      if (skewOnly && !hasSkew(item)) return false;
      if (!q) return true;
      const suspectName = item.executorSkew?.suspectExecutor?.executorName ?? '';
      const breakdownMatch = (item.executorBreakdown ?? []).some((eb) =>
        eb.executorName.toLowerCase().includes(q),
      );
      return (
        item.taskName.toLowerCase().includes(q) ||
        item.taskId.toLowerCase().includes(q) ||
        suspectName.toLowerCase().includes(q) ||
        breakdownMatch
      );
    });
  }, [items, searchText, skewOnly]);

  const selectedItem = useMemo(() => {
    if (filteredItems.length === 0) return null;
    if (selectedTaskId) {
      const matched = filteredItems.find((item) => item.taskId === selectedTaskId);
      if (matched) return matched;
    }
    return filteredItems[0];
  }, [filteredItems, selectedTaskId]);

  const handleCopyConfig = useCallback(
    async (item: TaskReliabilityItem) => {
      const { json } = buildEffectivePatchJson(item);
      const ok = await copyText(json);
      if (ok) {
        setCopiedTaskId(item.taskId);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          setCopiedTaskId((curr) => (curr === item.taskId ? null : curr));
        }, 2000);
        message.success(copy.recCopySuccess(item.taskName));
      } else {
        message.error(copy.recCopyFailed);
      }
    },
    [copy],
  );

  const gradeTone = useCallback(
    (grade: NormalizedGrade) => {
      switch (grade) {
        case 'critical':
          return {
            accent: token.colorError,
            tagColor: 'error' as const,
            tintBg: `color-mix(in srgb, ${token.colorError} 9%, ${token.colorBgContainer})`,
            border: `color-mix(in srgb, ${token.colorError} 38%, ${token.colorBorderSecondary})`,
          };
        case 'flaky':
          return {
            accent: token.colorWarning,
            tagColor: 'warning' as const,
            tintBg: `color-mix(in srgb, ${token.colorWarning} 10%, ${token.colorBgContainer})`,
            border: `color-mix(in srgb, ${token.colorWarning} 42%, ${token.colorBorderSecondary})`,
          };
        case 'watch':
          return {
            accent: token.colorPrimary,
            tagColor: 'processing' as const,
            tintBg: `color-mix(in srgb, ${token.colorPrimary} 8%, ${token.colorBgContainer})`,
            border: `color-mix(in srgb, ${token.colorPrimary} 34%, ${token.colorBorderSecondary})`,
          };
        case 'healthy':
          return {
            accent: token.colorSuccess,
            tagColor: 'success' as const,
            tintBg: `color-mix(in srgb, ${token.colorSuccess} 8%, ${token.colorBgContainer})`,
            border: `color-mix(in srgb, ${token.colorSuccess} 32%, ${token.colorBorderSecondary})`,
          };
      }
    },
    [token],
  );

  const effectiveDays = data?.windowDays ?? windowDays;
  const effectiveLimit = data?.limit ?? limit;

  // ── 顶部 4 项核心 KPI 卡 ──
  const renderKpiCards = (resp: TaskFlakinessReport) => {
    const { summary } = resp;
    const peakScore = items.length > 0 ? clampScore(items[0].flakinessScore) : 0;
    const avgScore = clampScore(summary.avgFlakinessScore);

    const flakyAccent =
      summary.criticalTaskCount > 0
        ? token.colorError
        : summary.flakyTaskCount > 0
          ? token.colorWarning
          : token.colorSuccess;
    const scoreAccent =
      avgScore >= 70
        ? token.colorError
        : avgScore >= 40
          ? token.colorWarning
          : avgScore >= 20
            ? token.colorPrimary
            : token.colorSuccess;
    const skewAccent = summary.executorSkewTaskCount > 0 ? token.colorError : token.colorSuccess;
    const timeoutAccent = summary.highTimeoutTaskCount > 0 ? token.colorWarning : token.colorInfo;

    const cardBaseStyle: CSSProperties = {
      padding: '12px 14px',
      borderRadius: token.borderRadiusLG,
      background: token.colorBgContainer,
      border: `1px solid ${token.colorBorderSecondary}`,
      display: 'flex',
      flexDirection: 'column',
      gap: 6,
      minWidth: 0,
    };

    const iconBadge = (accent: string): CSSProperties => ({
      width: 28,
      height: 28,
      borderRadius: token.borderRadius,
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: `color-mix(in srgb, ${accent} 14%, transparent)`,
      color: accent,
      flexShrink: 0,
      fontSize: 14,
    });

    const metricNumStyle: CSSProperties = {
      fontSize: 24,
      fontWeight: 700,
      lineHeight: 1.2,
      fontFamily: FONT_STACKS.mono,
      fontVariantNumeric: 'tabular-nums',
    };

    return (
      <div
        data-testid="flakiness-kpis"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))',
          gap: 12,
        }}
      >
        {/* KPI 1: 高抖动任务数 */}
        <div style={cardBaseStyle} data-testid="kpi-flaky-tasks">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.kpiFlakyLabel}
            </Text>
            <span style={iconBadge(flakyAccent)}>
              <RadarChartOutlined />
            </span>
          </div>
          <div style={{ ...metricNumStyle, color: flakyAccent }}>
            {formatNumber(summary.flakyTaskCount, isEn)}
          </div>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {copy.kpiFlakySub(summary.criticalTaskCount, summary.analyzedTaskCount)}
          </Text>
        </div>

        {/* KPI 2: 平均抖动评分 */}
        <div style={cardBaseStyle} data-testid="kpi-avg-score">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.kpiAvgScoreLabel}
            </Text>
            <span style={iconBadge(scoreAccent)}>
              <ThunderboltOutlined />
            </span>
          </div>
          <div style={{ ...metricNumStyle, color: scoreAccent }}>
            {avgScore}
            <span
              style={{
                fontSize: 12,
                fontWeight: 500,
                color: token.colorTextTertiary,
                marginInlineStart: 4,
              }}
            >
              / 100
            </span>
          </div>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {items.length > 0 ? copy.kpiAvgScoreSub(peakScore) : copy.kpiAvgScoreSteady}
          </Text>
        </div>

        {/* KPI 3: 执行器偏斜告警 */}
        <div style={cardBaseStyle} data-testid="kpi-executor-skew">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.kpiSkewLabel}
            </Text>
            <span style={iconBadge(skewAccent)}>
              <ClusterOutlined />
            </span>
          </div>
          <div style={{ ...metricNumStyle, color: skewAccent }}>
            {formatNumber(summary.executorSkewTaskCount, isEn)}
          </div>
          <Text
            type="secondary"
            style={{
              fontSize: 11,
              color:
                summary.executorSkewTaskCount > 0
                  ? token.colorErrorText
                  : token.colorTextTertiary,
            }}
          >
            {summary.executorSkewTaskCount > 0
              ? copy.kpiSkewSubAlert(summary.executorSkewTaskCount)
              : copy.kpiSkewSubBalanced}
          </Text>
        </div>

        {/* KPI 4: 高超时风险任务 */}
        <div style={cardBaseStyle} data-testid="kpi-high-timeout">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.kpiTimeoutLabel}
            </Text>
            <span style={iconBadge(timeoutAccent)}>
              <FieldTimeOutlined />
            </span>
          </div>
          <div style={{ ...metricNumStyle, color: timeoutAccent }}>
            {formatNumber(summary.highTimeoutTaskCount, isEn)}
          </div>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {copy.kpiTimeoutSubRuns(summary.totalExecutionsAnalyzed)}
          </Text>
        </div>
      </div>
    );
  };

  // ── 抖动任务排行表列定义 ──
  const columns: TableColumnsType<TaskReliabilityItem> = useMemo(
    () => [
      {
        title: copy.colRank,
        key: 'rank',
        width: 56,
        align: 'center',
        render: (_value, _record, index) => {
          const rank = index + 1;
          const isTop3 = rank <= 3;
          const accent =
            rank === 1
              ? token.colorError
              : rank === 2
                ? token.colorWarning
                : rank === 3
                  ? token.colorPrimary
                  : token.colorTextSecondary;
          return (
            <span
              data-testid={`flaky-rank-${rank}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                minWidth: 26,
                height: 22,
                padding: '0 6px',
                borderRadius: token.borderRadiusSM,
                fontFamily: FONT_STACKS.mono,
                fontSize: 12,
                fontWeight: isTop3 ? 700 : 500,
                background: isTop3
                  ? `color-mix(in srgb, ${accent} 14%, ${token.colorBgContainer})`
                  : token.colorFillTertiary,
                color: accent,
                border: `1px solid ${
                  isTop3
                    ? `color-mix(in srgb, ${accent} 34%, ${token.colorBorderSecondary})`
                    : token.colorBorderSecondary
                }`,
              }}
            >
              #{rank}
            </span>
          );
        },
      },
      {
        title: copy.colTask,
        key: 'task',
        width: 245,
        render: (_value, record) => {
          const outcomeColor =
            record.lastOutcome === 'success'
              ? token.colorSuccess
              : record.lastOutcome === 'timeout'
                ? token.colorWarning
                : token.colorError;
          const outcomeLabel = copy.outcomeLabels[record.lastOutcome] ?? record.lastOutcome;
          const triggerLabel = copy.triggerLabels[record.triggerType] ?? record.triggerType;

          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <Tooltip title={outcomeLabel}>
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: outcomeColor,
                      display: 'inline-block',
                      flexShrink: 0,
                    }}
                  />
                </Tooltip>
                {onNavigateTask ? (
                  <Tooltip title={copy.openTaskTooltip}>
                    <Button
                      type="link"
                      size="small"
                      style={{ padding: 0, height: 'auto', fontWeight: 600 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onNavigateTask(record.taskId);
                      }}
                      data-testid={`task-link-${record.taskId}`}
                    >
                      {record.taskName}
                    </Button>
                  </Tooltip>
                ) : (
                  <Text strong style={{ fontSize: 13 }}>
                    {record.taskName}
                  </Text>
                )}
                {triggerLabel ? (
                  <Tag style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}>
                    {triggerLabel}
                  </Tag>
                ) : null}
              </div>

              {(record.diagnosisCodes ?? []).length > 0 ? (
                <Space size={4} wrap>
                  {record.diagnosisCodes.slice(0, 3).map((code) => (
                    <Tag
                      key={`${record.taskId}-${code}`}
                      color={
                        code === 'executor_skew'
                          ? 'error'
                          : code === 'high_timeout_rate'
                            ? 'orange'
                            : code === 'high_state_flip'
                              ? 'gold'
                              : 'purple'
                      }
                      style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}
                    >
                      {copy.diagnosisLabels[code] ?? code}
                    </Tag>
                  ))}
                </Space>
              ) : null}
            </div>
          );
        },
      },
      {
        title: copy.colScore,
        key: 'flakinessScore',
        width: 180,
        render: (_value, record) => {
          const score = clampScore(record.flakinessScore);
          const grade = normalizeGrade(record);
          const tone = gradeTone(grade);
          return (
            <div
              data-testid={`flakiness-score-cell-${record.taskId}`}
              style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <span
                  style={{
                    fontFamily: FONT_STACKS.mono,
                    fontVariantNumeric: 'tabular-nums',
                    fontWeight: 700,
                    fontSize: 13,
                    color: tone.accent,
                  }}
                >
                  {score}
                </span>
                <Tag
                  color={tone.tagColor}
                  style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}
                >
                  {copy.gradeLabels[grade]}
                </Tag>
              </div>
              <Progress
                percent={score}
                size="small"
                strokeColor={tone.accent}
                railColor={token.colorFillSecondary}
                showInfo={false}
                aria-label={`${record.taskName} ${score}`}
              />
            </div>
          );
        },
      },
      {
        title: copy.colMetrics,
        key: 'metrics',
        width: 190,
        render: (_value, record) => {
          const flipPct = formatRatePct(record.flipRate);
          const failPct = formatRatePct(record.failureRate);
          const timeoutPct = formatRatePct(record.timeoutRate);
          const retryPct = formatRatePct(record.retryUsageRate);

          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <Text
                style={{
                  fontSize: 12,
                  fontFamily: FONT_STACKS.mono,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <SwapOutlined style={{ marginInlineEnd: 4, color: token.colorTextTertiary }} />
                {copy.flipsCaption(record.flipCount, record.transitionCount, flipPct)}
              </Text>
              <Space size={4} wrap>
                <Tag
                  color={record.failureRate >= 0.4 ? 'error' : 'default'}
                  style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}
                >
                  {copy.failureRateTag(failPct, record.failedCount, record.totalRuns)}
                </Tag>
                {record.timeoutCount > 0 ? (
                  <Tag
                    color="orange"
                    style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}
                  >
                    {copy.timeoutRateTag(timeoutPct, record.timeoutCount)}
                  </Tag>
                ) : null}
                {record.retryUsedRuns > 0 ? (
                  <Tag
                    color="blue"
                    style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}
                  >
                    {copy.retryUsageTag(retryPct)}
                  </Tag>
                ) : null}
              </Space>
            </div>
          );
        },
      },
      {
        title: copy.colSkew,
        key: 'executorSkew',
        width: 175,
        render: (_value, record) => {
          if (!hasSkew(record) || !record.executorSkew) {
            return (
              <Tag
                color="default"
                data-testid={`executor-skew-balanced-${record.taskId}`}
                style={{ marginInlineEnd: 0, fontSize: 11 }}
              >
                {copy.skewBalancedTag}
              </Tag>
            );
          }
          const skew = record.executorSkew;
          const suspect = skew.suspectExecutor;
          const healthy = skew.healthyExecutor;
          const suspectRateStr = formatRatePct(suspect.failureRate);
          const healthyRateStr = formatRatePct(healthy.failureRate);
          const deltaStr = formatRatePct(skew.failureRateDelta);
          const tagColor = skew.severity === 'high' ? 'error' : 'warning';

          return (
            <Tooltip
              title={copy.skewTooltip(
                suspect.executorName,
                suspectRateStr,
                healthy.executorName,
                healthyRateStr,
                deltaStr,
              )}
            >
              <span
                data-testid={`executor-skew-badge-${record.taskId}`}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <Badge status={skew.severity === 'high' ? 'error' : 'warning'} />
                <Tag
                  color={tagColor}
                  icon={<ClusterOutlined />}
                  style={{
                    marginInlineEnd: 0,
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 11,
                    maxWidth: 150,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {copy.skewBadgeLabel(suspect.executorName, suspectRateStr)}
                </Tag>
              </span>
            </Tooltip>
          );
        },
      },
      {
        title: copy.colAction,
        key: 'action',
        width: 92,
        align: 'right',
        render: (_value, record) => {
          const isSelected = selectedItem?.taskId === record.taskId;
          return (
            <Button
              size="small"
              type={isSelected ? 'primary' : 'default'}
              ghost={isSelected}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedTaskId(record.taskId);
              }}
              data-testid={`select-task-btn-${record.taskId}`}
            >
              {isSelected ? copy.selectedBtn : copy.inspectBtn}
            </Button>
          );
        },
      },
    ],
    [copy, gradeTone, onNavigateTask, selectedItem?.taskId, token],
  );

  // ── 推荐重试 / 退避 / 超时配置卡片 ──
  const renderRecommendationCard = (item: TaskReliabilityItem) => {
    const grade = normalizeGrade(item);
    const tone = gradeTone(grade);
    const score = clampScore(item.flakinessScore);
    const { merged, hasAnyRecommendation } = mergeRecommendedPatch(item);
    const { json: patchJson } = buildEffectivePatchJson(item);
    const isCopied = copiedTaskId === item.taskId;

    const cur = item.currentConfig;
    const recMaxRetry = merged.maxRetry ?? cur.maxRetry;
    const recRetryDelay = merged.retryDelay ?? cur.retryDelay;
    const recTimeout = merged.timeout ?? cur.timeout;
    const recTimeoutAction = merged.timeoutAction ?? cur.timeoutAction ?? 'kill';

    const retryChanged = merged.maxRetry !== undefined && merged.maxRetry !== cur.maxRetry;
    const backoffChanged = merged.retryDelay !== undefined && merged.retryDelay !== cur.retryDelay;
    const timeoutChanged =
      (merged.timeout !== undefined && merged.timeout !== cur.timeout) ||
      (merged.timeoutAction !== undefined && merged.timeoutAction !== (cur.timeoutAction ?? 'kill'));

    const recTimeoutActionLabel =
      copy.timeoutActionLabels[recTimeoutAction.trim().toLowerCase()] ?? recTimeoutAction;
    const cadence = buildBackoffCadence(recRetryDelay, recMaxRetry);

    const sortedSuggestions = [...(item.suggestions ?? [])].sort(
      (a, b) => priorityWeight(b.priority) - priorityWeight(a.priority),
    );
    const breakdownRows = (item.executorBreakdown ?? []).slice(0, 5);
    const skew = hasSkew(item) ? item.executorSkew : null;

    const subCardStyle: CSSProperties = {
      padding: '12px 14px',
      borderRadius: token.borderRadiusLG,
      background: token.colorBgContainer,
      border: `1px solid ${token.colorBorderSecondary}`,
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
      minWidth: 0,
    };

    const pillBoxStyle = (highlighted: boolean): CSSProperties => ({
      padding: '6px 10px',
      borderRadius: token.borderRadius,
      background: highlighted
        ? `color-mix(in srgb, ${token.colorPrimary} 10%, ${token.colorBgContainer})`
        : token.colorFillQuaternary,
      border: `1px solid ${
        highlighted
          ? `color-mix(in srgb, ${token.colorPrimary} 36%, ${token.colorBorderSecondary})`
          : token.colorBorderSecondary
      }`,
      display: 'flex',
      flexDirection: 'column',
      gap: 2,
      minWidth: 0,
      flex: 1,
    });

    return (
      <section
        data-testid="flakiness-recommendation-card"
        style={{
          padding: 16,
          borderRadius: token.borderRadiusLG,
          background: `color-mix(in srgb, ${token.colorPrimary} 4%, ${token.colorBgContainer})`,
          border: `1px solid color-mix(in srgb, ${token.colorPrimary} 28%, ${token.colorBorderSecondary})`,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          ...SAFE_MOTION_STYLE,
        }}
      >
        {/* 卡片头部 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
            <Space size={8} wrap align="center">
              <SlidersOutlined style={{ color: token.colorPrimary }} />
              <Text strong style={{ fontSize: 14 }}>
                {copy.recSectionTitle}
              </Text>
              <Tag color={tone.tagColor} style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}>
                {score} / 100 · {copy.gradeLabels[grade]}
              </Tag>
            </Space>
            <Space size={8} wrap>
              <Text type="secondary" style={{ fontSize: 12 }} data-testid="rec-selected-task-name">
                {copy.recSectionSubtitle(item.taskName)}
              </Text>
              {item.lastExecutionAt ? (
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.lastExecCaption(formatDateTime(item.lastExecutionAt))}
                </Text>
              ) : null}
            </Space>
          </div>

          <Space size={8} wrap>
            <Button
              size="small"
              type={isCopied ? 'default' : 'primary'}
              icon={isCopied ? <CheckOutlined /> : <CopyOutlined />}
              onClick={() => void handleCopyConfig(item)}
              data-testid="copy-resilience-config-btn"
            >
              {isCopied ? copy.recCopiedBtn : copy.recCopyBtn}
            </Button>
            {onNavigateTask ? (
              <Button
                size="small"
                onClick={() => onNavigateTask(item.taskId)}
                data-testid="open-task-detail-btn"
              >
                {copy.recOpenTaskBtn}
              </Button>
            ) : null}
          </Space>
        </div>

        {/* 若选中任务存在执行器偏斜，展示异常节点 vs 健康对照节点诊断警示 */}
        {skew ? (
          <Alert
            type={skew.severity === 'high' ? 'error' : 'warning'}
            showIcon
            icon={<WarningOutlined />}
            data-testid="selected-task-skew-alert"
            title={copy.recSkewAlertTitle(
              skew.suspectExecutor.executorName,
              formatRatePct(skew.suspectExecutor.failureRate),
              formatRatePct(skew.failureRateDelta),
            )}
            description={
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span>{isEn ? skew.summaryEn : skew.summaryZh}</span>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      padding: '6px 10px',
                      borderRadius: token.borderRadiusSM,
                      background: `color-mix(in srgb, ${token.colorError} 8%, ${token.colorBgContainer})`,
                      border: `1px solid color-mix(in srgb, ${token.colorError} 30%, ${token.colorBorderSecondary})`,
                    }}
                  >
                    <Text type="secondary" style={{ fontSize: 11, display: 'block' }}>
                      {copy.recSkewSuspectLabel}
                    </Text>
                    <Text strong style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
                      {skew.suspectExecutor.executorName}
                    </Text>{' '}
                    <Text type="danger" style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
                      {copy.recSkewRunsSummary(
                        skew.suspectExecutor.failedCount,
                        skew.suspectExecutor.totalRuns,
                        formatRatePct(skew.suspectExecutor.failureRate),
                      )}
                    </Text>
                  </div>
                  <div
                    style={{
                      padding: '6px 10px',
                      borderRadius: token.borderRadiusSM,
                      background: `color-mix(in srgb, ${token.colorSuccess} 8%, ${token.colorBgContainer})`,
                      border: `1px solid color-mix(in srgb, ${token.colorSuccess} 30%, ${token.colorBorderSecondary})`,
                    }}
                  >
                    <Text type="secondary" style={{ fontSize: 11, display: 'block' }}>
                      {copy.recSkewHealthyLabel}
                    </Text>
                    <Text strong style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
                      {skew.healthyExecutor.executorName}
                    </Text>{' '}
                    <Text
                      style={{
                        fontFamily: FONT_STACKS.mono,
                        fontSize: 12,
                        color: token.colorSuccessText,
                      }}
                    >
                      {copy.recSkewRunsSummary(
                        skew.healthyExecutor.failedCount,
                        skew.healthyExecutor.totalRuns,
                        formatRatePct(skew.healthyExecutor.failureRate),
                      )}
                    </Text>
                  </div>
                </div>
                {merged.executorId ? (
                  <Text type="secondary" style={{ fontSize: 11, fontFamily: FONT_STACKS.mono }}>
                    {copy.pinExecutorHint(merged.executorId)}
                  </Text>
                ) : null}
              </div>
            }
          />
        ) : null}

        {/* 三栏核心推荐配置卡片：重试 / 退避 / 超时 */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
            gap: 12,
          }}
        >
          {/* 1. 重试次数配置卡片 */}
          <div style={subCardStyle} data-testid="rec-card-retry">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <Space size={6} align="center">
                <RetweetOutlined style={{ color: token.colorPrimary }} />
                <Text strong style={{ fontSize: 13 }}>
                  {copy.recRetryTitle}
                </Text>
              </Space>
              <Tag
                color={retryChanged ? 'processing' : 'default'}
                style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}
              >
                {retryChanged ? copy.recChangedTag : copy.recKeepCurrentTag}
              </Tag>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={pillBoxStyle(false)}>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.recCurrentLabel}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 14,
                    fontWeight: 600,
                    color: token.colorTextSecondary,
                  }}
                >
                  {copy.recRetryUnit(cur.maxRetry)}
                </Text>
              </div>
              <ArrowRightOutlined style={{ color: token.colorTextTertiary, flexShrink: 0 }} />
              <div style={pillBoxStyle(retryChanged)}>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.recSuggestedLabel}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 14,
                    fontWeight: 700,
                    color: retryChanged ? token.colorPrimaryText : token.colorText,
                  }}
                >
                  {copy.recRetryUnit(recMaxRetry)}
                </Text>
              </div>
            </div>
            <Text type="secondary" style={{ fontSize: 11, lineHeight: 1.5 }}>
              {copy.recRetryUsageHint(
                formatRatePct(item.retryUsageRate),
                item.retryUsedRuns,
                item.totalRuns,
              )}
            </Text>
          </div>

          {/* 2. 退避延迟配置卡片 */}
          <div style={subCardStyle} data-testid="rec-card-backoff">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <Space size={6} align="center">
                <ClockCircleOutlined style={{ color: token.colorInfo }} />
                <Text strong style={{ fontSize: 13 }}>
                  {copy.recBackoffTitle}
                </Text>
              </Space>
              <Tag
                color={backoffChanged ? 'processing' : 'default'}
                style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}
              >
                {backoffChanged ? copy.recChangedTag : copy.recKeepCurrentTag}
              </Tag>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={pillBoxStyle(false)}>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.recCurrentLabel}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 14,
                    fontWeight: 600,
                    color: token.colorTextSecondary,
                  }}
                >
                  {formatSeconds(cur.retryDelay)}
                </Text>
              </div>
              <ArrowRightOutlined style={{ color: token.colorTextTertiary, flexShrink: 0 }} />
              <div style={pillBoxStyle(backoffChanged)}>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.recSuggestedLabel}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 14,
                    fontWeight: 700,
                    color: backoffChanged ? token.colorPrimaryText : token.colorText,
                  }}
                >
                  {formatSeconds(recRetryDelay)}
                </Text>
              </div>
            </div>
            <Space size={6} wrap>
              <Tag color="cyan" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {copy.recBackoffStrategyTag}
              </Tag>
              <Text type="secondary" style={{ fontSize: 11, fontFamily: FONT_STACKS.mono }}>
                {copy.recBackoffCadenceLabel(cadence)}
              </Text>
            </Space>
          </div>

          {/* 3. 超时上限与动作卡片 */}
          <div style={subCardStyle} data-testid="rec-card-timeout">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <Space size={6} align="center">
                <FieldTimeOutlined style={{ color: token.colorWarning }} />
                <Text strong style={{ fontSize: 13 }}>
                  {copy.recTimeoutTitle}
                </Text>
              </Space>
              <Tag
                color={timeoutChanged ? 'processing' : 'default'}
                style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}
              >
                {timeoutChanged ? copy.recChangedTag : copy.recKeepCurrentTag}
              </Tag>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={pillBoxStyle(false)}>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.recCurrentLabel}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 14,
                    fontWeight: 600,
                    color: token.colorTextSecondary,
                  }}
                >
                  {formatSeconds(cur.timeout, copy.recTimeoutUnlimited)}
                </Text>
              </div>
              <ArrowRightOutlined style={{ color: token.colorTextTertiary, flexShrink: 0 }} />
              <div style={pillBoxStyle(timeoutChanged)}>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.recSuggestedLabel}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 14,
                    fontWeight: 700,
                    color: timeoutChanged ? token.colorPrimaryText : token.colorText,
                  }}
                >
                  {formatSeconds(recTimeout, copy.recTimeoutUnlimited)}
                </Text>
              </div>
            </div>
            <Space size={6} wrap>
              <Tag color="gold" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {recTimeoutActionLabel}
              </Tag>
              {item.p95DurationMs !== null ? (
                <Tag style={{ marginInlineEnd: 0, fontSize: 11, fontFamily: FONT_STACKS.mono }}>
                  {copy.recTimeoutP95Tag(formatDurationMsShort(item.p95DurationMs))}
                </Tag>
              ) : null}
              {item.maxDurationMs !== null ? (
                <Tag style={{ marginInlineEnd: 0, fontSize: 11, fontFamily: FONT_STACKS.mono }}>
                  {copy.recTimeoutMaxTag(formatDurationMsShort(item.maxDurationMs))}
                </Tag>
              ) : null}
            </Space>
          </div>
        </div>

        {/* 自动诊断调优建议清单 + 执行器分布 + 建议 Patch JSON */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
            gap: 12,
          }}
        >
          {/* 左：结构化调优建议明细 */}
          <div
            data-testid="rec-suggestions-list"
            style={{
              padding: '10px 12px',
              borderRadius: token.borderRadius,
              background: token.colorBgContainer,
              border: `1px solid ${token.colorBorderSecondary}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <Text strong style={{ fontSize: 12 }}>
              {copy.recSuggestionsHeading(sortedSuggestions.length)}
            </Text>
            {sortedSuggestions.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.recNoSuggestionsHint}
              </Text>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {sortedSuggestions.map((s, idx) => {
                  const priorityColor =
                    s.priority === 'high'
                      ? 'error'
                      : s.priority === 'medium'
                        ? 'warning'
                        : 'default';
                  return (
                    <div
                      key={`${item.taskId}-sug-${s.type}-${idx}`}
                      data-testid={`suggestion-item-${s.type}`}
                      style={{
                        padding: '8px 10px',
                        borderRadius: token.borderRadiusSM,
                        background: token.colorFillQuaternary,
                        border: `1px solid ${token.colorBorderSecondary}`,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <Space size={6} wrap align="center">
                        <Tag color={priorityColor} style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}>
                          {copy.priorityLabels[s.priority] ?? s.priority}
                        </Tag>
                        <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}>
                          {copy.suggestionTypeLabels[s.type] ?? s.type}
                        </Tag>
                        <Text strong style={{ fontSize: 12 }}>
                          {isEn ? s.titleEn : s.titleZh}
                        </Text>
                      </Space>
                      <Text type="secondary" style={{ fontSize: 11, lineHeight: 1.5 }}>
                        {isEn ? s.rationaleEn : s.rationaleZh}
                      </Text>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 右：节点稳定性分布 + 建议 Patch JSON */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {breakdownRows.length > 0 ? (
              <div
                data-testid="rec-executor-breakdown"
                style={{
                  padding: '10px 12px',
                  borderRadius: token.borderRadius,
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <Text strong style={{ fontSize: 12 }}>
                  {copy.recBreakdownHeading}
                </Text>
                {breakdownRows.map((eb) => {
                  const pctNum = clampScore(eb.failureRate <= 1 ? eb.failureRate * 100 : eb.failureRate);
                  const barColor =
                    pctNum >= 60
                      ? token.colorError
                      : pctNum >= 25
                        ? token.colorWarning
                        : token.colorSuccess;
                  return (
                    <div
                      key={eb.executorKey}
                      style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11,
                            fontFamily: FONT_STACKS.mono,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {eb.executorName}
                        </Text>
                        <Text
                          type="secondary"
                          style={{
                            fontSize: 11,
                            fontFamily: FONT_STACKS.mono,
                            flexShrink: 0,
                          }}
                        >
                          {eb.failedCount}/{eb.totalRuns} ({formatRatePct(eb.failureRate)}%)
                        </Text>
                      </div>
                      <Progress
                        percent={pctNum}
                        size="small"
                        strokeColor={barColor}
                        railColor={token.colorFillSecondary}
                        showInfo={false}
                      />
                    </div>
                  );
                })}
              </div>
            ) : null}

            <div
              data-testid="rec-patch-preview"
              style={{
                padding: '10px 12px',
                borderRadius: token.borderRadius,
                background: token.colorFillQuaternary,
                border: `1px solid ${token.colorBorderSecondary}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <Text strong style={{ fontSize: 12 }}>
                {copy.recPatchHeading}
              </Text>
              {!hasAnyRecommendation ? (
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.recPatchNoChangeHint}
                </Text>
              ) : null}
              <pre
                style={{
                  margin: 0,
                  fontSize: 11,
                  lineHeight: 1.5,
                  fontFamily: FONT_STACKS.mono,
                  color: token.colorText,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {patchJson}
              </pre>
            </div>
          </div>
        </div>
      </section>
    );
  };

  const hasZeroExecutions =
    data !== null &&
    data.summary.analyzedTaskCount === 0 &&
    data.summary.totalExecutionsAnalyzed === 0 &&
    items.length === 0;

  const isAllHealthy =
    data !== null &&
    !hasZeroExecutions &&
    items.length === 0;

  const hasActiveFilters = Boolean(searchText.trim() || skewOnly);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={980}
      destroyOnHidden
      data-testid="task-flakiness-drawer"
      title={
        <Space size={8} wrap align="center">
          <RadarChartOutlined style={{ color: token.colorPrimary }} />
          <span>{copy.drawerTitle}</span>
          <Tag color="blue" style={{ marginInlineEnd: 0, fontWeight: 400, fontSize: 11 }}>
            {copy.drawerSubtitle(effectiveDays, effectiveLimit)}
          </Tag>
        </Space>
      }
      extra={
        <Space size={8}>
          {data?.generatedAt ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.generatedAtLabel(formatDateTime(data.generatedAt))}
            </Text>
          ) : null}
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={handleRefresh}
            data-testid="refresh-flakiness-btn"
          >
            {copy.refreshBtn}
          </Button>
        </Space>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* 顶部控制条：7d / 14d / 30d 窗口切换 + 搜索 + 仅看执行器偏斜 */}
        <div
          data-testid="flakiness-controls"
          style={{
            padding: '10px 12px',
            borderRadius: token.borderRadiusLG,
            background: token.colorFillQuaternary,
            border: `1px solid ${token.colorBorderSecondary}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <Space size={8} align="center" wrap>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.windowLabel}
            </Text>
            <Segmented
              size="small"
              value={windowDays}
              options={TASK_FLAKINESS_WINDOW_PRESETS.map((d) => ({
                label: copy.windowDayOption(d),
                value: d,
              }))}
              onChange={(val) => setWindowDays(Number(val) as TaskFlakinessWindowDays)}
              data-testid="flakiness-window-segmented"
            />
          </Space>

          <Space size={8} wrap style={{ justifyContent: 'flex-end' }}>
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined style={{ color: token.colorTextQuaternary }} />}
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder={copy.searchPlaceholder}
              aria-label={copy.searchAriaLabel}
              style={{ width: 210 }}
              data-testid="flakiness-search-input"
            />
            <Button
              size="small"
              type={skewOnly ? 'primary' : 'default'}
              danger={skewOnly}
              icon={<ClusterOutlined />}
              onClick={() => setSkewOnly((prev) => !prev)}
              data-testid="skew-only-filter-btn"
              style={SAFE_MOTION_STYLE}
            >
              {copy.skewOnlyBtn(skewAlertCount)}
            </Button>
          </Space>
        </div>

        {/* 主体渲染：加载态 / 错误态 / 零样本空态 / 健康空态 / 排行表与配置卡片 */}
        {loading && !data ? (
          <div data-testid="flakiness-loading" style={{ padding: '8px 4px' }}>
            <Skeleton active paragraph={{ rows: 2 }} />
            <Skeleton active paragraph={{ rows: 6 }} style={{ marginTop: 16 }} />
            <Skeleton active paragraph={{ rows: 4 }} style={{ marginTop: 16 }} />
          </div>
        ) : errorMsg ? (
          <Alert
            type="error"
            showIcon
            data-testid="flakiness-error"
            title={copy.loadErrorTitle}
            description={errorMsg}
            action={
              <Button size="small" onClick={handleRefresh} data-testid="retry-flakiness-btn">
                {copy.retryBtn}
              </Button>
            }
          />
        ) : data && hasZeroExecutions ? (
          <Empty
            data-testid="flakiness-zero-empty"
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <Space orientation="vertical" size={4}>
                <Text strong>{copy.zeroRunsEmptyTitle}</Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.zeroRunsEmptyDesc(effectiveDays)}
                </Text>
              </Space>
            }
          />
        ) : data ? (
          <>
            {data.summary.truncated ? (
              <Alert
                type="info"
                showIcon
                data-testid="flakiness-truncated-alert"
                title={copy.truncatedTitle}
                description={copy.truncatedDesc(data.summary.totalExecutionsAnalyzed)}
              />
            ) : null}

            {renderKpiCards(data)}

            {isAllHealthy ? (
              <div
                data-testid="flakiness-healthy-empty"
                style={{
                  padding: '24px 20px',
                  borderRadius: token.borderRadiusLG,
                  background: `color-mix(in srgb, ${token.colorSuccess} 7%, ${token.colorBgContainer})`,
                  border: `1px solid color-mix(in srgb, ${token.colorSuccess} 32%, ${token.colorBorderSecondary})`,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <CheckCircleOutlined
                  style={{ fontSize: 24, color: token.colorSuccess, flexShrink: 0 }}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <Text strong style={{ fontSize: 14 }}>
                    {copy.healthyEmptyTitle}
                  </Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.healthyEmptyDesc(effectiveDays, data.summary.analyzedTaskCount)}
                  </Text>
                </div>
              </div>
            ) : (
              <>
                {/* 抖动任务排行表 */}
                <section
                  data-testid="flakiness-ranking-section"
                  style={{
                    borderRadius: token.borderRadiusLG,
                    background: token.colorBgContainer,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      padding: '10px 14px',
                      borderBottom: `1px solid ${token.colorBorderSecondary}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <Space size={8} align="center">
                      <Text strong style={{ fontSize: 14 }}>
                        {copy.tableSectionTitle}
                      </Text>
                      <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                        {copy.tableCountTag(filteredItems.length, items.length)}
                      </Tag>
                    </Space>
                    {hasActiveFilters ? (
                      <Button
                        size="small"
                        type="link"
                        onClick={() => {
                          setSearchText('');
                          setSkewOnly(false);
                        }}
                        data-testid="clear-flakiness-filters-btn"
                      >
                        {copy.clearFiltersBtn}
                      </Button>
                    ) : null}
                  </div>

                  {filteredItems.length === 0 ? (
                    <div style={{ padding: '24px 16px' }} data-testid="flakiness-filtered-empty">
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={copy.filteredEmptyTitle}
                      />
                    </div>
                  ) : (
                    <Table<TaskReliabilityItem>
                      data-testid="flakiness-ranking-table"
                      rowKey="taskId"
                      size="small"
                      loading={loading}
                      pagination={false}
                      columns={columns}
                      dataSource={filteredItems}
                      scroll={{ x: 'max-content' }}
                      onRow={(record) => {
                        const isSelected = selectedItem?.taskId === record.taskId;
                        return {
                          onClick: () => setSelectedTaskId(record.taskId),
                          style: {
                            cursor: 'pointer',
                            background: isSelected
                              ? `color-mix(in srgb, ${token.colorPrimary} 7%, ${token.colorBgContainer})`
                              : undefined,
                            ...SAFE_MOTION_STYLE,
                          },
                        };
                      }}
                    />
                  )}
                </section>

                {/* 选中任务的推荐重试 / 退避 / 超时配置卡片 */}
                {selectedItem ? renderRecommendationCard(selectedItem) : null}
              </>
            )}
          </>
        ) : null}
      </div>
    </Drawer>
  );
}

export default TaskFlakinessDrawer;
