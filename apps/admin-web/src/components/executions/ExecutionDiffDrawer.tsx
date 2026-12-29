// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2341 > 900、ExecutionDiffDrawer@L1007 函数体 1513 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 自动化任务执行智能对比与回归诊断抽屉（UX-EXECUTION-DIFF-UI）。
 *
 * 功能概览：
 * - 双模式对比：支持 `(taskId, targetExecutionId)` 自动对比最近一次历史成功执行，
 *   也支持 `(baseExecutionId, targetExecutionId)` 指定配对对比，并可在抽屉内自由切换基线 ID 或交换对比方向；
 * - 顶部回归诊断看板：状态迁移徽标、退出码变化及信号提示、耗时差值与红/绿趋势箭头、执行器切换警告，
 *   以及自动根因线索卡片列表（高亮 OOM / 超时 / 参数变更 / 执行器切换等关键信号）；
 * - 参数变更表 + 归一化日志 Diff 视图：对齐 rich-preview/DiffCodePreview 视觉规范，支持 Unified / Split 切换、
 *   「跳转首个分歧行」一键平滑滚动、「只看变更行」筛选、一键复制完整 Diff 报告；
 * - 中英双语自适应（基于 `react-i18next` 当前语言，零未注册全局 i18n key），全面适配 AntD 6 亮/暗双主题 token。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AimOutlined,
  ArrowDownOutlined,
  ArrowRightOutlined,
  ArrowUpOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  CloseCircleOutlined,
  CodeOutlined,
  CopyOutlined,
  DiffOutlined,
  FireOutlined,
  HistoryOutlined,
  InfoCircleOutlined,
  ReloadOutlined,
  SlidersOutlined,
  SwapOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import { executionDiffApi } from '../../api/executionDiff';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { EXECUTION_TAG_COLOR } from '../../utils/status-color';
import { formatDateTime, formatDurationShort } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

// ── 契约类型（由 api/executionDiff.ts 以 export type 重导出，遵守 check-web-type-drift）──

export interface ExecutionSummary {
  id: string;
  taskId?: string;
  taskName?: string;
  status: string;
  exitCode?: number | null;
  duration?: number | null;
  durationMs?: number | null;
  executorId?: string | null;
  executorAddress?: string | null;
  executorName?: string | null;
  triggerType?: string | null;
  triggerSource?: string | null;
  taskVersion?: string | null;
  failureReason?: string | null;
  errorMessage?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  createdAt?: string | null;
  params?: Record<string, unknown> | null;
}

export interface ExecutionDiffDeltas {
  durationDeltaMs: number | null;
  durationDeltaPct: number | null;
  statusChanged: boolean;
  exitCodeChanged: boolean;
  executorChanged: boolean;
  sameTask: boolean;
}

export type ExecutionParamDiffKind = 'added' | 'removed' | 'changed';

export interface ExecutionParamDiffItem {
  key: string;
  kind: ExecutionParamDiffKind;
  baseValue?: unknown;
  targetValue?: unknown;
}

export interface ExecutionLogDiffFirstDivergence {
  baseLine?: number;
  targetLine?: number;
  preview?: string;
}

export type ExecutionLogDiffLineType = 'context' | 'add' | 'remove';

export interface ExecutionLogDiffLine {
  type: ExecutionLogDiffLineType;
  text: string;
  baseLineNo?: number;
  targetLineNo?: number;
}

export interface ExecutionLogDiffHunk {
  baseStart: number;
  targetStart: number;
  baseCount?: number;
  targetCount?: number;
  lines: ExecutionLogDiffLine[];
}

export interface ExecutionLogDiff {
  addedLines: number;
  removedLines: number;
  unchangedCount: number;
  truncated?: boolean;
  firstDivergence?: ExecutionLogDiffFirstDivergence | null;
  hunks: ExecutionLogDiffHunk[];
}

export type ExecutionSummaryBulletSeverity = 'info' | 'warn' | 'error';

export type ExecutionSummaryBullet =
  | string
  | {
      zh: string;
      en: string;
      severity?: ExecutionSummaryBulletSeverity;
    };

export interface ExecutionDiffResult {
  hasBaseline?: boolean;
  message?: string;
  base?: ExecutionSummary | null;
  target: ExecutionSummary;
  deltas?: ExecutionDiffDeltas;
  paramDiffs?: ExecutionParamDiffItem[];
  logDiff?: ExecutionLogDiff | null;
  summaryBullets?: ExecutionSummaryBullet[];
}

export type ExecutionDiffMode = 'last-success' | 'custom';
export type ExecutionDiffViewMode = 'unified' | 'split';

export interface ExecutionDiffDrawerProps {
  /** 是否打开抽屉 */
  open: boolean;
  /** 关闭抽屉回调 */
  onClose: () => void;
  /** 目标执行 ID（待分析的执行） */
  targetExecutionId?: string | null;
  /** 所属任务 ID（传入后支持自动对比最近一次历史成功执行） */
  taskId?: string | null;
  /** 可选基线执行 ID（传入后默认按配对模式对比） */
  baseExecutionId?: string | null;
  /** 可选任务名称，用于抽屉标题展示 */
  taskName?: string;
  /** 可选历史候选执行列表，供基线切换栏下拉快选 */
  candidateExecutions?: ExecutionSummary[];
}

// ── 双语局部词典（零未注册全局 i18n key，零代码内裸全角标点拼接）──

type Lang = 'zh' | 'en';
type TokenSet = ReturnType<typeof theme.useToken>['token'];

type ClueCategory =
  | 'oom'
  | 'timeout'
  | 'params'
  | 'executor'
  | 'duration'
  | 'exitCode'
  | 'general';

interface CopyBundle {
  drawerTitle: string;
  modeLastSuccess: string;
  modeCustomPair: string;
  compareLastSuccessBtn: string;
  baselineInputLabel: string;
  baselineInputPlaceholder: string;
  baselineSelectPlaceholder: string;
  applyBaselineBtn: string;
  swapBtn: string;
  swapTooltip: string;
  refreshBtn: string;
  copyReportBtn: string;
  copiedReportBtn: string;
  copySuccessToast: string;
  copyFailedToast: string;
  sameExecutionWarning: string;
  baseBadge: string;
  targetBadge: string;
  loadErrorTitle: string;
  retryBtn: string;
  missingTargetTitle: string;
  missingTargetDesc: string;
  noBaselineTitle: string;
  noBaselineDefaultDesc: string;
  noBaselineGuideHint: string;
  targetSnapshotTitle: string;
  crossTaskNotice: string;
  cardStatusTitle: string;
  cardExitCodeTitle: string;
  cardDurationTitle: string;
  cardExecutorTitle: string;
  statusRegressionBadge: string;
  statusRecoveredBadge: string;
  statusChangedBadge: string;
  statusUnchangedBadge: string;
  exitCodeChangedBadge: string;
  exitCodeUnchangedBadge: string;
  durationSlowerBadge: string;
  durationFasterBadge: string;
  durationSteadyBadge: string;
  durationUnavailable: string;
  executorSwitchedBadge: string;
  executorSameBadge: string;
  executorUnknown: string;
  cluesSectionTitle: string;
  cluesCount: (count: number) => string;
  clueCategories: Record<ClueCategory, string>;
  paramsSectionTitle: string;
  paramsCount: (count: number) => string;
  paramsEmpty: string;
  paramColKey: string;
  paramColKind: string;
  paramColBase: string;
  paramColTarget: string;
  paramKindLabels: Record<ExecutionParamDiffKind, string>;
  logDiffSectionTitle: string;
  logUnchanged: (count: number) => string;
  logTruncatedTag: string;
  logTruncatedTooltip: string;
  jumpFirstDivergenceBtn: string;
  onlyChangesLabel: string;
  viewUnified: string;
  viewSplit: string;
  splitBaseHeader: string;
  splitTargetHeader: string;
  firstDivergenceTitle: string;
  firstDivergenceAt: (baseLine?: number, targetLine?: number) => string;
  logDiffIdentical: string;
  logDiffNoChangedLines: string;
  statusLabels: Record<string, string>;
  exitHints: {
    oom: string;
    timeout: string;
    sigterm: string;
    sigsegv: string;
  };
  reportHeader: string;
  reportGeneratedMode: string;
  reportSectionSummary: string;
  reportSectionClues: string;
  reportSectionParams: string;
  reportSectionLogs: string;
  reportNoParamDiffs: string;
  reportNoLogDiffs: string;
}

const COPY: Record<Lang, CopyBundle> = {
  zh: {
    drawerTitle: '执行智能对比与回归诊断',
    modeLastSuccess: '对比上次成功',
    modeCustomPair: '自定义基线配对',
    compareLastSuccessBtn: '切回上次成功',
    baselineInputLabel: '基线执行 ID',
    baselineInputPlaceholder: '输入或粘贴基线执行 UUID，回车立即对比',
    baselineSelectPlaceholder: '从历史执行快选基线',
    applyBaselineBtn: '对比基线',
    swapBtn: '交换',
    swapTooltip: '交换基线与目标执行方向',
    refreshBtn: '刷新',
    copyReportBtn: '复制 Diff 报告',
    copiedReportBtn: '已复制报告',
    copySuccessToast: '已复制完整执行对比报告',
    copyFailedToast: '复制失败，请检查剪贴板权限',
    sameExecutionWarning: '基线执行与目标执行相同，请选择另一条执行记录',
    baseBadge: '基线 Base',
    targetBadge: '目标 Target',
    loadErrorTitle: '加载执行对比数据失败',
    retryBtn: '重试',
    missingTargetTitle: '未指定待对比的执行记录',
    missingTargetDesc: '请从执行列表或详情页选择一条执行记录后打开对比抽屉。',
    noBaselineTitle: '尚无历史成功基线可供自动对比',
    noBaselineDefaultDesc:
      '当前任务在此执行之前暂无成功记录，系统无法自动基线化回归差异。',
    noBaselineGuideHint:
      '你可以在上方输入或选择任意历史执行 ID，手动发起两次执行的配对对比。',
    targetSnapshotTitle: '当前目标执行摘要',
    crossTaskNotice:
      '当前正在跨任务对比两次执行记录，参数与日志差异仅供参考。',
    cardStatusTitle: '状态迁移',
    cardExitCodeTitle: '退出码变化',
    cardDurationTitle: '耗时变化',
    cardExecutorTitle: '执行器节点',
    statusRegressionBadge: '回归失败',
    statusRecoveredBadge: '已恢复',
    statusChangedBadge: '状态变更',
    statusUnchangedBadge: '状态一致',
    exitCodeChangedBadge: '退出码异常变化',
    exitCodeUnchangedBadge: '退出码一致',
    durationSlowerBadge: '耗时变慢',
    durationFasterBadge: '耗时缩短',
    durationSteadyBadge: '耗时持平',
    durationUnavailable: '暂无耗时差值',
    executorSwitchedBadge: '执行器已切换',
    executorSameBadge: '同一执行器',
    executorUnknown: '未记录执行器',
    cluesSectionTitle: '自动根因线索',
    cluesCount: (count) => `命中 ${count} 条线索`,
    clueCategories: {
      oom: 'OOM / 内存强杀',
      timeout: '执行超时',
      params: '参数变更',
      executor: '执行器切换',
      duration: '耗时劣化',
      exitCode: '退出码异常',
      general: '诊断线索',
    },
    paramsSectionTitle: '运行参数变更',
    paramsCount: (count) => `${count} 项差异`,
    paramsEmpty: '两次执行的运行参数完全一致，无新增、删除或修改项。',
    paramColKey: '参数键',
    paramColKind: '变更类型',
    paramColBase: '基线值 (Base)',
    paramColTarget: '目标值 (Target)',
    paramKindLabels: {
      added: '新增',
      removed: '移除',
      changed: '已修改',
    },
    logDiffSectionTitle: '归一化日志 Diff',
    logUnchanged: (count) => `未变更 ${count} 行`,
    logTruncatedTag: '日志已截断',
    logTruncatedTooltip: '原始日志超出对比窗口上限，仅展示归一化截断后的差异片段',
    jumpFirstDivergenceBtn: '跳转首个分歧行',
    onlyChangesLabel: '只看变更行',
    viewUnified: 'Unified',
    viewSplit: 'Split',
    splitBaseHeader: '基线日志 (Base)',
    splitTargetHeader: '目标日志 (Target)',
    firstDivergenceTitle: '首个分歧点',
    firstDivergenceAt: (baseLine, targetLine) => {
      const parts: string[] = [];
      if (baseLine !== undefined) parts.push(`Base L${baseLine}`);
      if (targetLine !== undefined) parts.push(`Target L${targetLine}`);
      return parts.length > 0 ? parts.join(' / ') : '首个差异行';
    },
    logDiffIdentical: '归一化日志完全一致，未检测到差异行',
    logDiffNoChangedLines: '当前筛选下无新增或删除日志行',
    statusLabels: {
      pending: '排队中',
      running: '运行中',
      waiting: '等待中',
      success: '成功',
      failed: '失败',
      timeout: '超时',
      killed: '已终止',
      cancelled: '已取消',
    },
    exitHints: {
      oom: '137 · SIGKILL / 疑似 OOM',
      timeout: '124 · 命令超时',
      sigterm: '143 · SIGTERM 终止',
      sigsegv: '139 · SIGSEGV 段错误',
    },
    reportHeader: '# 执行智能对比诊断报告',
    reportGeneratedMode: '对比模式',
    reportSectionSummary: '## 1. 执行摘要与回归指标',
    reportSectionClues: '## 2. 自动根因线索',
    reportSectionParams: '## 3. 运行参数变更',
    reportSectionLogs: '## 4. 归一化日志 Diff',
    reportNoParamDiffs: '无参数变更',
    reportNoLogDiffs: '无日志差异',
  },
  en: {
    drawerTitle: 'Execution Diff & Regression Diagnosis',
    modeLastSuccess: 'Compare Last Success',
    modeCustomPair: 'Custom Baseline Pair',
    compareLastSuccessBtn: 'Last Success',
    baselineInputLabel: 'Baseline Execution ID',
    baselineInputPlaceholder: 'Enter or paste baseline UUID, press Enter to compare',
    baselineSelectPlaceholder: 'Pick a baseline from history',
    applyBaselineBtn: 'Compare',
    swapBtn: 'Swap',
    swapTooltip: 'Swap baseline and target executions',
    refreshBtn: 'Refresh',
    copyReportBtn: 'Copy Diff Report',
    copiedReportBtn: 'Report Copied',
    copySuccessToast: 'Full execution diff report copied to clipboard',
    copyFailedToast: 'Copy failed. Please check clipboard permissions.',
    sameExecutionWarning: 'Baseline and target executions are identical. Choose another execution.',
    baseBadge: 'Base',
    targetBadge: 'Target',
    loadErrorTitle: 'Failed to load execution diff',
    retryBtn: 'Retry',
    missingTargetTitle: 'No target execution selected',
    missingTargetDesc: 'Open this drawer from an execution record to inspect regression diffs.',
    noBaselineTitle: 'No historical successful baseline yet',
    noBaselineDefaultDesc:
      'This task has no prior successful execution to anchor an automatic regression diff.',
    noBaselineGuideHint:
      'You can enter or pick any historical execution ID above to compare two runs manually.',
    targetSnapshotTitle: 'Target Execution Summary',
    crossTaskNotice:
      'Comparing executions from two different tasks. Parameter and log diffs are for reference only.',
    cardStatusTitle: 'Status Transition',
    cardExitCodeTitle: 'Exit Code',
    cardDurationTitle: 'Duration Delta',
    cardExecutorTitle: 'Executor Node',
    statusRegressionBadge: 'Regression',
    statusRecoveredBadge: 'Recovered',
    statusChangedBadge: 'Changed',
    statusUnchangedBadge: 'Unchanged',
    exitCodeChangedBadge: 'Exit code changed',
    exitCodeUnchangedBadge: 'Same exit code',
    durationSlowerBadge: 'Slower',
    durationFasterBadge: 'Faster',
    durationSteadyBadge: 'Steady',
    durationUnavailable: 'Delta unavailable',
    executorSwitchedBadge: 'Executor switched',
    executorSameBadge: 'Same executor',
    executorUnknown: 'Unknown executor',
    cluesSectionTitle: 'Root-Cause Clues',
    cluesCount: (count) => `${count} clues detected`,
    clueCategories: {
      oom: 'OOM / SIGKILL',
      timeout: 'Timeout',
      params: 'Params Changed',
      executor: 'Executor Switched',
      duration: 'Latency Regression',
      exitCode: 'Exit Code',
      general: 'Diagnostic Clue',
    },
    paramsSectionTitle: 'Parameter Changes',
    paramsCount: (count) => `${count} changes`,
    paramsEmpty: 'Execution parameters are identical across both runs.',
    paramColKey: 'Parameter',
    paramColKind: 'Change',
    paramColBase: 'Baseline (Base)',
    paramColTarget: 'Target',
    paramKindLabels: {
      added: 'Added',
      removed: 'Removed',
      changed: 'Changed',
    },
    logDiffSectionTitle: 'Normalized Log Diff',
    logUnchanged: (count) => `${count} unchanged`,
    logTruncatedTag: 'Truncated',
    logTruncatedTooltip: 'Raw logs exceeded the diff window; showing normalized truncated diff hunks',
    jumpFirstDivergenceBtn: 'Jump to first divergence',
    onlyChangesLabel: 'Changes only',
    viewUnified: 'Unified',
    viewSplit: 'Split',
    splitBaseHeader: 'Baseline Logs (Base)',
    splitTargetHeader: 'Target Logs (Target)',
    firstDivergenceTitle: 'First divergence',
    firstDivergenceAt: (baseLine, targetLine) => {
      const parts: string[] = [];
      if (baseLine !== undefined) parts.push(`Base L${baseLine}`);
      if (targetLine !== undefined) parts.push(`Target L${targetLine}`);
      return parts.length > 0 ? parts.join(' / ') : 'First differing line';
    },
    logDiffIdentical: 'Normalized logs are identical — no differing lines found',
    logDiffNoChangedLines: 'No added or removed lines under the current filter',
    statusLabels: {
      pending: 'Pending',
      running: 'Running',
      waiting: 'Waiting',
      success: 'Success',
      failed: 'Failed',
      timeout: 'Timeout',
      killed: 'Killed',
      cancelled: 'Cancelled',
    },
    exitHints: {
      oom: '137 · SIGKILL / Possible OOM',
      timeout: '124 · Command timeout',
      sigterm: '143 · SIGTERM terminated',
      sigsegv: '139 · SIGSEGV segfault',
    },
    reportHeader: '# Execution Diff & Regression Report',
    reportGeneratedMode: 'Mode',
    reportSectionSummary: '## 1. Execution Summary & Regression Deltas',
    reportSectionClues: '## 2. Root-Cause Clues',
    reportSectionParams: '## 3. Parameter Changes',
    reportSectionLogs: '## 4. Normalized Log Diff',
    reportNoParamDiffs: 'No parameter changes',
    reportNoLogDiffs: 'No log differences',
  },
};

// ── 纯工具函数（模块私有，符合 react-refresh/only-export-components）──

function shortId(id: string | null | undefined): string {
  if (!id) return '—';
  return id.length > 10 ? `#${id.slice(0, 8)}` : `#${id}`;
}

function durationOf(summary?: ExecutionSummary | null): number | null {
  if (!summary) return null;
  const val = summary.duration ?? summary.durationMs;
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function executorLabelOf(summary: ExecutionSummary | null | undefined, unknownLabel: string): string {
  if (!summary) return unknownLabel;
  return summary.executorName || summary.executorAddress || summary.executorId || unknownLabel;
}

function formatParamValue(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatSignedDurationDelta(ms: number): string {
  const sign = ms > 0 ? '+' : ms < 0 ? '-' : '';
  return `${sign}${formatDurationShort(Math.abs(ms))}`;
}

function formatSignedPct(pct: number): string {
  const sign = pct > 0 ? '+' : '';
  const rounded = Math.abs(pct) >= 100 ? pct.toFixed(0) : pct.toFixed(1);
  return `${sign}${rounded}%`;
}

function resolveExitCodeHint(
  code: number | null | undefined,
  hints: CopyBundle['exitHints'],
): string | null {
  if (code === 137) return hints.oom;
  if (code === 124) return hints.timeout;
  if (code === 143) return hints.sigterm;
  if (code === 139) return hints.sigsegv;
  return null;
}

function resolveDeltas(data: ExecutionDiffResult): ExecutionDiffDeltas {
  if (data.deltas) return data.deltas;
  const base = data.base;
  const target = data.target;
  const baseDur = durationOf(base);
  const targetDur = durationOf(target);
  const durationDeltaMs =
    baseDur !== null && targetDur !== null ? targetDur - baseDur : null;
  const durationDeltaPct =
    durationDeltaMs !== null && baseDur !== null && baseDur > 0
      ? (durationDeltaMs / baseDur) * 100
      : null;
  const baseExec = base?.executorId ?? base?.executorAddress ?? null;
  const targetExec = target.executorId ?? target.executorAddress ?? null;
  return {
    durationDeltaMs,
    durationDeltaPct,
    statusChanged: Boolean(base && base.status !== target.status),
    exitCodeChanged: Boolean(base && (base.exitCode ?? null) !== (target.exitCode ?? null)),
    executorChanged: Boolean(base && baseExec && targetExec && baseExec !== targetExec),
    sameTask: Boolean(!base || !base.taskId || !target.taskId || base.taskId === target.taskId),
  };
}

interface NormalizedClue {
  text: string;
  severity: ExecutionSummaryBulletSeverity;
  category: ClueCategory;
}

function classifyClue(bullet: ExecutionSummaryBullet, lang: Lang): NormalizedClue {
  const text =
    typeof bullet === 'string'
      ? bullet
      : lang === 'zh'
        ? bullet.zh || bullet.en
        : bullet.en || bullet.zh;
  const explicitSeverity = typeof bullet === 'string' ? undefined : bullet.severity;
  const lower = text.toLowerCase();

  let category: ClueCategory = 'general';
  if (/\boom\b|out of memory|sigkill|\b137\b|内存溢出|内存超限/.test(lower)) {
    category = 'oom';
  } else if (/timeout|timed out|\b124\b|超时/.test(lower)) {
    category = 'timeout';
  } else if (/executor|执行器|节点/.test(lower)) {
    category = 'executor';
  } else if (/param|argument|参数/.test(lower)) {
    category = 'params';
  } else if (/duration|slower|latency|耗时|变慢|延迟/.test(lower)) {
    category = 'duration';
  } else if (/exit\s*code|退出码|sigterm|sigsegv/.test(lower)) {
    category = 'exitCode';
  }

  let severity: ExecutionSummaryBulletSeverity = explicitSeverity ?? 'info';
  if (!explicitSeverity) {
    if (
      category === 'oom' ||
      /failed|fatal|crash|exception|killed|error|失败|崩溃|强杀|异常/.test(lower)
    ) {
      severity = 'error';
    } else if (
      category === 'timeout' ||
      category === 'executor' ||
      category === 'params' ||
      category === 'duration' ||
      category === 'exitCode' ||
      /warn|changed|switch|regression|变更|切换|超时|退化/.test(lower)
    ) {
      severity = 'warn';
    }
  }

  return { text, severity, category };
}

interface UnifiedRenderRow {
  key: string;
  kind: 'hunk' | 'line';
  hunkHeader?: string;
  line?: ExecutionLogDiffLine;
  isFirstDivergence?: boolean;
}

interface SplitCell {
  kind: 'context' | 'remove' | 'add' | 'empty';
  lineNo?: number;
  text: string;
}

interface SplitRenderRow {
  key: string;
  kind: 'hunk' | 'pair';
  hunkHeader?: string;
  left?: SplitCell;
  right?: SplitCell;
  isFirstDivergence?: boolean;
}

function formatHunkHeader(hunk: ExecutionLogDiffHunk): string {
  const basePart =
    hunk.baseCount !== undefined ? `-${hunk.baseStart},${hunk.baseCount}` : `-${hunk.baseStart}`;
  const targetPart =
    hunk.targetCount !== undefined
      ? `+${hunk.targetStart},${hunk.targetCount}`
      : `+${hunk.targetStart}`;
  return `@@ ${basePart} ${targetPart} @@`;
}

function locateFirstDivergenceLineKey(logDiff: ExecutionLogDiff | null | undefined): string | null {
  if (!logDiff || !Array.isArray(logDiff.hunks) || logDiff.hunks.length === 0) return null;
  const anchor = logDiff.firstDivergence;

  // 1) 优先精确匹配后端给出的 firstDivergence 行号（要求落在变更行上）
  if (anchor && (anchor.baseLine !== undefined || anchor.targetLine !== undefined)) {
    for (let hIdx = 0; hIdx < logDiff.hunks.length; hIdx += 1) {
      const lines = logDiff.hunks[hIdx].lines;
      for (let lIdx = 0; lIdx < lines.length; lIdx += 1) {
        const line = lines[lIdx];
        if (line.type === 'context') continue;
        const baseMatch = anchor.baseLine !== undefined && line.baseLineNo === anchor.baseLine;
        const targetMatch =
          anchor.targetLine !== undefined && line.targetLineNo === anchor.targetLine;
        if (baseMatch || targetMatch) {
          return `${hIdx}:${lIdx}`;
        }
      }
    }
  }

  // 2) 回落至整个 Diff 中第一条新增或删除行
  for (let hIdx = 0; hIdx < logDiff.hunks.length; hIdx += 1) {
    const lines = logDiff.hunks[hIdx].lines;
    for (let lIdx = 0; lIdx < lines.length; lIdx += 1) {
      if (lines[lIdx].type !== 'context') {
        return `${hIdx}:${lIdx}`;
      }
    }
  }

  return null;
}

function buildUnifiedRows(
  hunks: ExecutionLogDiffHunk[],
  onlyChanges: boolean,
  firstDivKey: string | null,
): UnifiedRenderRow[] {
  const rows: UnifiedRenderRow[] = [];
  hunks.forEach((hunk, hIdx) => {
    const kept = hunk.lines
      .map((line, lIdx) => ({ line, lineKey: `${hIdx}:${lIdx}` }))
      .filter((item) => (!onlyChanges ? true : item.line.type !== 'context'));

    if (kept.length === 0) return;

    rows.push({
      key: `u-hunk-${hIdx}`,
      kind: 'hunk',
      hunkHeader: formatHunkHeader(hunk),
    });

    kept.forEach(({ line, lineKey }) => {
      rows.push({
        key: `u-line-${lineKey}`,
        kind: 'line',
        line,
        isFirstDivergence: firstDivKey === lineKey,
      });
    });
  });
  return rows;
}

function buildSplitRows(
  hunks: ExecutionLogDiffHunk[],
  onlyChanges: boolean,
  firstDivKey: string | null,
): SplitRenderRow[] {
  const rows: SplitRenderRow[] = [];

  hunks.forEach((hunk, hIdx) => {
    const rawItems = hunk.lines
      .map((line, lIdx) => ({ line, lineKey: `${hIdx}:${lIdx}` }))
      .filter((item) => (!onlyChanges ? true : item.line.type !== 'context'));

    if (rawItems.length === 0) return;

    rows.push({
      key: `s-hunk-${hIdx}`,
      kind: 'hunk',
      hunkHeader: formatHunkHeader(hunk),
    });

    let i = 0;
    let pairSeq = 0;
    while (i < rawItems.length) {
      const current = rawItems[i];
      if (current.line.type === 'context') {
        rows.push({
          key: `s-ctx-${hIdx}-${pairSeq++}`,
          kind: 'pair',
          left: {
            kind: 'context',
            lineNo: current.line.baseLineNo,
            text: current.line.text,
          },
          right: {
            kind: 'context',
            lineNo: current.line.targetLineNo,
            text: current.line.text,
          },
        });
        i += 1;
        continue;
      }

      // 将连续的 remove 块与紧随的 add 块并排配对（对齐 GitHub / DiffCodePreview 风格）
      const removes: Array<{ line: ExecutionLogDiffLine; lineKey: string }> = [];
      const adds: Array<{ line: ExecutionLogDiffLine; lineKey: string }> = [];

      while (i < rawItems.length && rawItems[i].line.type === 'remove') {
        removes.push(rawItems[i]);
        i += 1;
      }
      while (i < rawItems.length && rawItems[i].line.type === 'add') {
        adds.push(rawItems[i]);
        i += 1;
      }

      const maxLen = Math.max(removes.length, adds.length);
      for (let j = 0; j < maxLen; j += 1) {
        const rem = removes[j];
        const add = adds[j];
        const isFirst =
          (rem !== undefined && rem.lineKey === firstDivKey) ||
          (add !== undefined && add.lineKey === firstDivKey);
        rows.push({
          key: `s-diff-${hIdx}-${pairSeq++}`,
          kind: 'pair',
          left: rem
            ? { kind: 'remove', lineNo: rem.line.baseLineNo, text: rem.line.text }
            : { kind: 'empty', text: '' },
          right: add
            ? { kind: 'add', lineNo: add.line.targetLineNo, text: add.line.text }
            : { kind: 'empty', text: '' },
          isFirstDivergence: isFirst,
        });
      }
    }
  });

  return rows;
}

function buildDiffReportText(
  data: ExecutionDiffResult,
  mode: ExecutionDiffMode,
  lang: Lang,
  copy: CopyBundle,
): string {
  const lines: string[] = [];
  const deltas = resolveDeltas(data);
  const base = data.base;
  const target = data.target;

  lines.push(copy.reportHeader);
  lines.push(
    `${copy.reportGeneratedMode}: ${
      mode === 'last-success' ? copy.modeLastSuccess : copy.modeCustomPair
    }`,
  );
  if (target.taskName || target.taskId) {
    lines.push(`Task: ${target.taskName ?? target.taskId}`);
  }
  lines.push('');

  lines.push(copy.reportSectionSummary);
  if (base) {
    lines.push(
      `- Base: ${base.id} | status=${base.status} | exitCode=${base.exitCode ?? 'N/A'} | duration=${formatDurationShort(durationOf(base))} | executor=${executorLabelOf(base, copy.executorUnknown)}`,
    );
  } else {
    lines.push('- Base: N/A');
  }
  lines.push(
    `- Target: ${target.id} | status=${target.status} | exitCode=${target.exitCode ?? 'N/A'} | duration=${formatDurationShort(durationOf(target))} | executor=${executorLabelOf(target, copy.executorUnknown)}`,
  );
  if (deltas.durationDeltaMs !== null) {
    const pctStr =
      deltas.durationDeltaPct !== null ? ` (${formatSignedPct(deltas.durationDeltaPct)})` : '';
    lines.push(`- Duration Delta: ${formatSignedDurationDelta(deltas.durationDeltaMs)}${pctStr}`);
  }
  if (deltas.executorChanged) {
    lines.push(`- Executor Changed: true`);
  }
  lines.push('');

  const clues = (data.summaryBullets ?? []).map((b) => classifyClue(b, lang));
  if (clues.length > 0) {
    lines.push(copy.reportSectionClues);
    clues.forEach((clue) => {
      lines.push(`- [${clue.severity.toUpperCase()}] ${clue.text}`);
    });
    lines.push('');
  }

  lines.push(copy.reportSectionParams);
  const paramDiffs = data.paramDiffs ?? [];
  if (paramDiffs.length === 0) {
    lines.push(`- ${copy.reportNoParamDiffs}`);
  } else {
    paramDiffs.forEach((p) => {
      if (p.kind === 'added') {
        lines.push(`+ ${p.key} = ${formatParamValue(p.targetValue)}`);
      } else if (p.kind === 'removed') {
        lines.push(`- ${p.key} = ${formatParamValue(p.baseValue)}`);
      } else {
        lines.push(`~ ${p.key}: ${formatParamValue(p.baseValue)} -> ${formatParamValue(p.targetValue)}`);
      }
    });
  }
  lines.push('');

  lines.push(copy.reportSectionLogs);
  const logDiff = data.logDiff;
  if (!logDiff || logDiff.hunks.length === 0) {
    lines.push(copy.reportNoLogDiffs);
  } else {
    lines.push(
      `Stats: +${logDiff.addedLines} / -${logDiff.removedLines} / ${logDiff.unchangedCount} unchanged${
        logDiff.truncated ? ' (truncated)' : ''
      }`,
    );
    if (logDiff.firstDivergence) {
      lines.push(
        `First Divergence: ${copy.firstDivergenceAt(
          logDiff.firstDivergence.baseLine,
          logDiff.firstDivergence.targetLine,
        )}${logDiff.firstDivergence.preview ? ` | ${logDiff.firstDivergence.preview}` : ''}`,
      );
    }
    lines.push('```diff');
    logDiff.hunks.forEach((hunk) => {
      lines.push(formatHunkHeader(hunk));
      hunk.lines.forEach((line) => {
        const prefix = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
        lines.push(`${prefix}${line.text}`);
      });
    });
    lines.push('```');
  }

  return lines.join('\n');
}

// ── 子视图组件 ──

function StatusPill({ status, copy }: { status: string; copy: CopyBundle }) {
  const color = EXECUTION_TAG_COLOR[status] ?? 'default';
  const label = copy.statusLabels[status] ?? status;
  return (
    <Tag color={color} style={{ marginInlineEnd: 0, fontWeight: 500 }}>
      {label}
    </Tag>
  );
}

function unifiedLineStyle(
  type: ExecutionLogDiffLineType,
  isFirstDivergence: boolean,
  highlightActive: boolean,
  token: TokenSet,
): CSSProperties {
  const baseBg =
    type === 'add'
      ? token.colorSuccessBg
      : type === 'remove'
        ? token.colorErrorBg
        : 'transparent';

  return {
    background: isFirstDivergence && highlightActive ? token.colorWarningBg : baseBg,
    color: token.colorText,
    boxShadow:
      isFirstDivergence && highlightActive
        ? `inset 3px 0 0 ${token.colorWarning}, inset 0 0 0 1px ${token.colorWarningBorder}`
        : isFirstDivergence
          ? `inset 3px 0 0 ${token.colorPrimary}`
          : undefined,
    transitionProperty: 'background-color, box-shadow',
    transitionDuration: '240ms',
    transitionTimingFunction: 'ease',
  };
}

function splitCellBg(
  kind: SplitCell['kind'],
  isFirstDivergence: boolean,
  highlightActive: boolean,
  token: TokenSet,
): string {
  if (isFirstDivergence && highlightActive && (kind === 'add' || kind === 'remove')) {
    return token.colorWarningBg;
  }
  if (kind === 'add') return token.colorSuccessBg;
  if (kind === 'remove') return token.colorErrorBg;
  if (kind === 'empty') return token.colorFillQuaternary;
  return 'transparent';
}

function ClueIcon({
  severity,
  category,
  token,
}: {
  severity: ExecutionSummaryBulletSeverity;
  category: ClueCategory;
  token: TokenSet;
}) {
  if (category === 'oom') {
    return <FireOutlined style={{ color: token.colorError, fontSize: 15, marginTop: 2 }} />;
  }
  if (severity === 'error') {
    return <CloseCircleOutlined style={{ color: token.colorError, fontSize: 15, marginTop: 2 }} />;
  }
  if (severity === 'warn') {
    return <WarningOutlined style={{ color: token.colorWarning, fontSize: 15, marginTop: 2 }} />;
  }
  return <InfoCircleOutlined style={{ color: token.colorInfo, fontSize: 15, marginTop: 2 }} />;
}

// ── 主抽屉组件 ──

export function ExecutionDiffDrawer({
  open,
  onClose,
  targetExecutionId,
  taskId,
  baseExecutionId,
  taskName,
  candidateExecutions,
}: ExecutionDiffDrawerProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();

  const lang: Lang = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh')
    ? 'zh'
    : 'en';
  const copy = COPY[lang];

  const initialMode: ExecutionDiffMode = baseExecutionId
    ? 'custom'
    : taskId
      ? 'last-success'
      : 'custom';

  const [mode, setMode] = useState<ExecutionDiffMode>(initialMode);
  const [activeBaseId, setActiveBaseId] = useState<string>(baseExecutionId ?? '');
  const [activeTargetId, setActiveTargetId] = useState<string>(targetExecutionId ?? '');
  const [baseInput, setBaseInput] = useState<string>(baseExecutionId ?? '');
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [data, setData] = useState<ExecutionDiffResult | null>(null);

  const [viewMode, setViewMode] = useState<ExecutionDiffViewMode>('unified');
  const [onlyChanges, setOnlyChanges] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [highlightDivergence, setHighlightDivergence] = useState<boolean>(false);

  const fetchSeqRef = useRef<number>(0);
  const firstDivergenceRowRef = useRef<HTMLTableRowElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  // 外部入参或抽屉重新打开时同步对比上下文
  useEffect(() => {
    if (!open) return;
    const nextMode: ExecutionDiffMode = baseExecutionId
      ? 'custom'
      : taskId
        ? 'last-success'
        : 'custom';
    setMode(nextMode);
    setActiveBaseId(baseExecutionId ?? '');
    setBaseInput(baseExecutionId ?? '');
    setActiveTargetId(targetExecutionId ?? '');
    setOnlyChanges(false);
    setHighlightDivergence(false);
    setErrorMsg(null);
  }, [open, baseExecutionId, targetExecutionId, taskId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // 拉取对比数据（AbortController + 序号守卫防止竞态串页）
  useEffect(() => {
    if (!open) return;
    const targetId = activeTargetId.trim();
    if (!targetId) {
      setData(null);
      setErrorMsg(null);
      setLoading(false);
      return;
    }
    if (mode === 'custom' && !activeBaseId.trim()) {
      setLoading(false);
      return;
    }
    if (mode === 'last-success' && !taskId) {
      setLoading(false);
      return;
    }

    const seq = ++fetchSeqRef.current;
    const controller = new AbortController();
    setLoading(true);
    setErrorMsg(null);
    // 新对比在途时，交换方向应使用当前配对，而不是上一次的结果。
    setData(null);

    const request =
      mode === 'custom'
        ? executionDiffApi.compare(activeBaseId.trim(), targetId, controller.signal)
        : executionDiffApi.compareLastSuccess(taskId!, targetId, controller.signal);

    request
      .then((res) => {
        if (seq !== fetchSeqRef.current) return;
        setData(res);
        setErrorMsg(null);
        if (res.base?.id && mode === 'last-success') {
          setBaseInput(res.base.id);
        }
      })
      .catch((err: unknown) => {
        if (seq !== fetchSeqRef.current) return;
        if (isCancel(err)) return;
        setData(null);
        setErrorMsg(getErrMsg(err, copy.loadErrorTitle));
      })
      .finally(() => {
        if (seq !== fetchSeqRef.current) return;
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [open, mode, activeBaseId, activeTargetId, taskId, reloadNonce, copy.loadErrorTitle]);

  const handleApplyBaseline = useCallback(
    (overrideId?: string) => {
      const candidate = (overrideId ?? baseInput).trim();
      if (!candidate) return;
      if (candidate === activeTargetId.trim()) {
        message.warning(copy.sameExecutionWarning);
        return;
      }
      setBaseInput(candidate);
      setActiveBaseId(candidate);
      setMode('custom');
      setReloadNonce((n) => n + 1);
    },
    [baseInput, activeTargetId, copy.sameExecutionWarning],
  );

  const handleSwitchToLastSuccess = useCallback(() => {
    if (!taskId) return;
    setMode('last-success');
    setActiveBaseId('');
    setActiveTargetId(targetExecutionId ?? activeTargetId);
    setReloadNonce((n) => n + 1);
  }, [taskId, targetExecutionId, activeTargetId]);

  const handleSwapDirection = useCallback(() => {
    const currentBaseId = data?.base?.id ?? activeBaseId.trim();
    const currentTargetId = data?.target?.id ?? activeTargetId.trim();
    if (!currentBaseId || !currentTargetId || currentBaseId === currentTargetId) return;
    setMode('custom');
    setActiveBaseId(currentTargetId);
    setBaseInput(currentTargetId);
    setActiveTargetId(currentBaseId);
    setReloadNonce((n) => n + 1);
  }, [data, activeBaseId, activeTargetId]);

  const handleRefresh = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const hasBaseline = Boolean(data && data.hasBaseline !== false && data.base);
  const deltas = useMemo(() => (data ? resolveDeltas(data) : null), [data]);
  const clues = useMemo(
    () => (data?.summaryBullets ?? []).map((bullet) => classifyClue(bullet, lang)),
    [data?.summaryBullets, lang],
  );

  const logDiff = data?.logDiff ?? null;
  const firstDivergenceKey = useMemo(() => locateFirstDivergenceLineKey(logDiff), [logDiff]);

  const unifiedRows = useMemo(
    () => buildUnifiedRows(logDiff?.hunks ?? [], onlyChanges, firstDivergenceKey),
    [logDiff?.hunks, onlyChanges, firstDivergenceKey],
  );

  const splitRows = useMemo(
    () => buildSplitRows(logDiff?.hunks ?? [], onlyChanges, firstDivergenceKey),
    [logDiff?.hunks, onlyChanges, firstDivergenceKey],
  );

  const canJumpDivergence = Boolean(firstDivergenceKey);

  const handleJumpFirstDivergence = useCallback(() => {
    const el = firstDivergenceRowRef.current;
    if (!el) return;
    el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    setHighlightDivergence(true);
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightDivergence(false);
    }, 1800);
  }, []);

  const handleCopyReport = useCallback(async () => {
    if (!data) return;
    const report = buildDiffReportText(data, mode, lang, copy);
    const ok = await copyText(report);
    if (ok) {
      setCopied(true);
      message.success(copy.copySuccessToast);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } else {
      message.error(copy.copyFailedToast);
    }
  }, [data, mode, lang, copy]);

  const candidateOptions = useMemo(() => {
    if (!candidateExecutions || candidateExecutions.length === 0) return [];
    const targetId = activeTargetId.trim();
    return candidateExecutions
      .filter((item) => item && item.id && item.id !== targetId)
      .map((item) => {
        const statusText = copy.statusLabels[item.status] ?? item.status;
        const timeText = item.startTime || item.createdAt
          ? formatDateTime(item.startTime ?? item.createdAt)
          : '';
        return {
          value: item.id,
          label: `${shortId(item.id)} · ${statusText}${timeText ? ` · ${timeText}` : ''}`,
        };
      });
  }, [candidateExecutions, activeTargetId, copy.statusLabels]);

  const paramColumns: ColumnsType<ExecutionParamDiffItem> = useMemo(
    () => [
      {
        title: copy.paramColKey,
        dataIndex: 'key',
        key: 'key',
        width: 200,
        render: (val: string) => (
          <Text strong style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
            {val}
          </Text>
        ),
      },
      {
        title: copy.paramColKind,
        dataIndex: 'kind',
        key: 'kind',
        width: 110,
        render: (kind: ExecutionParamDiffKind) => {
          const color = kind === 'added' ? 'success' : kind === 'removed' ? 'error' : 'warning';
          return (
            <Tag color={color} style={{ marginInlineEnd: 0 }}>
              {copy.paramKindLabels[kind] ?? kind}
            </Tag>
          );
        },
      },
      {
        title: copy.paramColBase,
        dataIndex: 'baseValue',
        key: 'baseValue',
        render: (val: unknown, record: ExecutionParamDiffItem) =>
          record.kind === 'added' ? (
            <Text type="secondary">—</Text>
          ) : (
            <pre
              style={{
                margin: 0,
                padding: '3px 8px',
                borderRadius: token.borderRadiusSM,
                background: token.colorErrorBg,
                color: token.colorText,
                fontFamily: FONT_STACKS.mono,
                fontSize: 12,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: 120,
                overflowY: 'auto',
              }}
            >
              {formatParamValue(val)}
            </pre>
          ),
      },
      {
        title: copy.paramColTarget,
        dataIndex: 'targetValue',
        key: 'targetValue',
        render: (val: unknown, record: ExecutionParamDiffItem) =>
          record.kind === 'removed' ? (
            <Text type="secondary">—</Text>
          ) : (
            <pre
              style={{
                margin: 0,
                padding: '3px 8px',
                borderRadius: token.borderRadiusSM,
                background: token.colorSuccessBg,
                color: token.colorText,
                fontFamily: FONT_STACKS.mono,
                fontSize: 12,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: 120,
                overflowY: 'auto',
              }}
            >
              {formatParamValue(val)}
            </pre>
          ),
      },
    ],
    [copy, token],
  );

  const displayTaskName = taskName || data?.target?.taskName || data?.base?.taskName;

  const renderDiagnosticDashboard = (
    base: ExecutionSummary,
    target: ExecutionSummary,
    resolvedDeltas: ExecutionDiffDeltas,
  ): ReactNode => {
    const isRegression =
      resolvedDeltas.statusChanged &&
      base.status === 'success' &&
      target.status !== 'success';
    const isRecovered =
      resolvedDeltas.statusChanged &&
      base.status !== 'success' &&
      target.status === 'success';

    const statusCardStyle: CSSProperties = {
      padding: '12px 14px',
      borderRadius: token.borderRadiusLG,
      background: isRegression
        ? token.colorErrorBg
        : isRecovered
          ? token.colorSuccessBg
          : token.colorBgContainer,
      border: `1px solid ${
        isRegression
          ? token.colorErrorBorder
          : isRecovered
            ? token.colorSuccessBorder
            : token.colorBorderSecondary
      }`,
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
    };

    const baseExit = base.exitCode ?? null;
    const targetExit = target.exitCode ?? null;
    const targetExitHint = resolveExitCodeHint(targetExit, copy.exitHints);
    const exitCardDanger =
      resolvedDeltas.exitCodeChanged && targetExit !== null && targetExit !== 0;

    const exitCardStyle: CSSProperties = {
      padding: '12px 14px',
      borderRadius: token.borderRadiusLG,
      background: exitCardDanger ? token.colorErrorBg : token.colorBgContainer,
      border: `1px solid ${exitCardDanger ? token.colorErrorBorder : token.colorBorderSecondary}`,
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
    };

    const deltaMs = resolvedDeltas.durationDeltaMs;
    const deltaPct = resolvedDeltas.durationDeltaPct;
    const isSlower = deltaMs !== null && deltaMs > 0;
    const isFaster = deltaMs !== null && deltaMs < 0;

    const durationCardStyle: CSSProperties = {
      padding: '12px 14px',
      borderRadius: token.borderRadiusLG,
      background: token.colorBgContainer,
      border: `1px solid ${
        isSlower && (deltaPct === null || deltaPct >= 20)
          ? token.colorWarningBorder
          : token.colorBorderSecondary
      }`,
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
    };

    const executorCardStyle: CSSProperties = {
      padding: '12px 14px',
      borderRadius: token.borderRadiusLG,
      background: resolvedDeltas.executorChanged
        ? token.colorWarningBg
        : token.colorBgContainer,
      border: `1px solid ${
        resolvedDeltas.executorChanged
          ? token.colorWarningBorder
          : token.colorBorderSecondary
      }`,
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
    };

    const baseExecLabel = executorLabelOf(base, copy.executorUnknown);
    const targetExecLabel = executorLabelOf(target, copy.executorUnknown);

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {!resolvedDeltas.sameTask ? (
          <Alert
            type="info"
            showIcon
            title={copy.crossTaskNotice}
            data-testid="execution-diff-cross-task-alert"
          />
        ) : null}

        <div
          data-testid="execution-diff-kpi-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: 10,
          }}
        >
          {/* 1. 状态迁移 */}
          <div style={statusCardStyle} data-testid="diff-metric-status">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.cardStatusTitle}
              </Text>
              <Tag
                color={
                  isRegression
                    ? 'error'
                    : isRecovered
                      ? 'success'
                      : resolvedDeltas.statusChanged
                        ? 'warning'
                        : 'default'
                }
                style={{ marginInlineEnd: 0, fontSize: 11 }}
              >
                {isRegression
                  ? copy.statusRegressionBadge
                  : isRecovered
                    ? copy.statusRecoveredBadge
                    : resolvedDeltas.statusChanged
                      ? copy.statusChangedBadge
                      : copy.statusUnchangedBadge}
              </Tag>
            </div>
            <Space size={6} wrap align="center">
              <StatusPill status={base.status} copy={copy} />
              <ArrowRightOutlined style={{ color: token.colorTextQuaternary, fontSize: 12 }} />
              <StatusPill status={target.status} copy={copy} />
            </Space>
          </div>

          {/* 2. 退出码变化 */}
          <div style={exitCardStyle} data-testid="diff-metric-exit-code">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.cardExitCodeTitle}
              </Text>
              <Tag
                color={exitCardDanger ? 'error' : resolvedDeltas.exitCodeChanged ? 'warning' : 'default'}
                style={{ marginInlineEnd: 0, fontSize: 11 }}
              >
                {resolvedDeltas.exitCodeChanged
                  ? copy.exitCodeChangedBadge
                  : copy.exitCodeUnchangedBadge}
              </Tag>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontFamily: FONT_STACKS.mono,
                fontSize: 16,
                fontWeight: 600,
              }}
            >
              <span style={{ color: token.colorTextSecondary }}>
                {baseExit !== null ? baseExit : '—'}
              </span>
              <ArrowRightOutlined style={{ color: token.colorTextQuaternary, fontSize: 12 }} />
              <span
                style={{
                  color:
                    targetExit !== null && targetExit !== 0
                      ? token.colorErrorText
                      : token.colorText,
                }}
              >
                {targetExit !== null ? targetExit : '—'}
              </span>
            </div>
            {targetExitHint ? (
              <Text
                style={{
                  fontSize: 11,
                  color: token.colorErrorText,
                  fontFamily: FONT_STACKS.mono,
                }}
              >
                {targetExitHint}
              </Text>
            ) : null}
          </div>

          {/* 3. 耗时变化 */}
          <div style={durationCardStyle} data-testid="diff-metric-duration">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.cardDurationTitle}
              </Text>
              {deltaMs !== null ? (
                <Tag
                  color={isSlower ? 'error' : isFaster ? 'success' : 'default'}
                  style={{ marginInlineEnd: 0, fontSize: 11 }}
                >
                  {isSlower
                    ? copy.durationSlowerBadge
                    : isFaster
                      ? copy.durationFasterBadge
                      : copy.durationSteadyBadge}
                </Tag>
              ) : null}
            </div>
            {deltaMs !== null ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: 6,
                  flexWrap: 'wrap',
                  fontFamily: FONT_STACKS.mono,
                }}
              >
                <span
                  style={{
                    fontSize: 16,
                    fontWeight: 600,
                    color: isSlower
                      ? token.colorErrorText
                      : isFaster
                        ? token.colorSuccessText
                        : token.colorText,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  {isSlower ? (
                    <ArrowUpOutlined data-testid="duration-trend-up" />
                  ) : isFaster ? (
                    <ArrowDownOutlined data-testid="duration-trend-down" />
                  ) : null}
                  {formatSignedDurationDelta(deltaMs)}
                </span>
                {deltaPct !== null ? (
                  <Text
                    style={{
                      fontSize: 12,
                      fontFamily: FONT_STACKS.mono,
                      color: isSlower
                        ? token.colorErrorText
                        : isFaster
                          ? token.colorSuccessText
                          : token.colorTextSecondary,
                    }}
                  >
                    ({formatSignedPct(deltaPct)})
                  </Text>
                ) : null}
              </div>
            ) : (
              <Text type="secondary" style={{ fontSize: 13 }}>
                {copy.durationUnavailable}
              </Text>
            )}
            <Text type="secondary" style={{ fontSize: 11, fontFamily: FONT_STACKS.mono }}>
              {formatDurationShort(durationOf(base))} → {formatDurationShort(durationOf(target))}
            </Text>
          </div>

          {/* 4. 执行器节点变化 */}
          <div style={executorCardStyle} data-testid="diff-metric-executor">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.cardExecutorTitle}
              </Text>
              <Tag
                color={resolvedDeltas.executorChanged ? 'warning' : 'default'}
                icon={resolvedDeltas.executorChanged ? <WarningOutlined /> : <CheckCircleOutlined />}
                style={{ marginInlineEnd: 0, fontSize: 11 }}
              >
                {resolvedDeltas.executorChanged
                  ? copy.executorSwitchedBadge
                  : copy.executorSameBadge}
              </Tag>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                flexWrap: 'wrap',
                fontFamily: FONT_STACKS.mono,
                fontSize: 12,
              }}
            >
              <Tooltip title={baseExecLabel}>
                <Text
                  ellipsis
                  style={{ maxWidth: 140, fontFamily: FONT_STACKS.mono, fontSize: 12 }}
                >
                  {baseExecLabel}
                </Text>
              </Tooltip>
              {resolvedDeltas.executorChanged ? (
                <>
                  <ArrowRightOutlined style={{ color: token.colorWarning, fontSize: 11 }} />
                  <Tooltip title={targetExecLabel}>
                    <Text
                      strong
                      ellipsis
                      style={{
                        maxWidth: 140,
                        fontFamily: FONT_STACKS.mono,
                        fontSize: 12,
                        color: token.colorWarningText,
                      }}
                    >
                      {targetExecLabel}
                    </Text>
                  </Tooltip>
                </>
              ) : null}
            </div>
          </div>
        </div>

        {/* 自动根因线索卡片列表 */}
        {clues.length > 0 ? (
          <div
            data-testid="execution-diff-clues"
            style={{
              padding: '12px 14px',
              borderRadius: token.borderRadiusLG,
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <Space size={6}>
                <FireOutlined style={{ color: token.colorWarning }} />
                <Text strong style={{ fontSize: 13 }}>
                  {copy.cluesSectionTitle}
                </Text>
              </Space>
              <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {copy.cluesCount(clues.length)}
              </Tag>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {clues.map((clue, idx) => {
                const bg =
                  clue.severity === 'error'
                    ? token.colorErrorBg
                    : clue.severity === 'warn'
                      ? token.colorWarningBg
                      : token.colorInfoBg;
                const border =
                  clue.severity === 'error'
                    ? token.colorErrorBorder
                    : clue.severity === 'warn'
                      ? token.colorWarningBorder
                      : token.colorInfoBorder;
                const tagColor =
                  clue.severity === 'error'
                    ? 'error'
                    : clue.severity === 'warn'
                      ? 'warning'
                      : 'processing';

                return (
                  <div
                    key={`${clue.category}-${idx}`}
                    data-testid="execution-diff-clue-card"
                    data-severity={clue.severity}
                    data-category={clue.category}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 10,
                      padding: '8px 12px',
                      borderRadius: token.borderRadius,
                      background: bg,
                      border: `1px solid ${border}`,
                    }}
                  >
                    <ClueIcon severity={clue.severity} category={clue.category} token={token} />
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                      <Tag color={tagColor} style={{ marginInlineEnd: 0, fontSize: 11 }}>
                        {copy.clueCategories[clue.category]}
                      </Tag>
                      <Text style={{ fontSize: 13, lineHeight: 1.5 }}>{clue.text}</Text>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  const renderParamDiffSection = (paramDiffs: ExecutionParamDiffItem[]): ReactNode => (
    <div
      data-testid="execution-diff-params-section"
      style={{
        borderRadius: token.borderRadiusLG,
        border: `1px solid ${token.colorBorderSecondary}`,
        background: token.colorBgContainer,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '9px 14px',
          background: token.colorFillAlter,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Space size={8}>
          <SlidersOutlined style={{ color: token.colorPrimary }} />
          <Text strong style={{ fontSize: 13 }}>
            {copy.paramsSectionTitle}
          </Text>
          <Tag color={paramDiffs.length > 0 ? 'warning' : 'default'} style={{ marginInlineEnd: 0 }}>
            {copy.paramsCount(paramDiffs.length)}
          </Tag>
        </Space>
      </div>

      {paramDiffs.length === 0 ? (
        <div style={{ padding: '12px 14px' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.paramsEmpty}
          </Text>
        </div>
      ) : (
        <Table<ExecutionParamDiffItem>
          rowKey="key"
          size="small"
          pagination={false}
          columns={paramColumns}
          dataSource={paramDiffs}
          scroll={{ x: 'max-content' }}
        />
      )}
    </div>
  );

  const renderLogDiffSection = (diff: ExecutionLogDiff | null): ReactNode => {
    const hasAnyHunks = Boolean(diff && diff.hunks.length > 0);
    const currentRowsCount = viewMode === 'unified' ? unifiedRows.length : splitRows.length;

    return (
      <div
        data-testid="execution-diff-log-section"
        data-view-mode={viewMode}
        style={{
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadiusLG,
          background: token.colorBgContainer,
          overflow: 'hidden',
        }}
      >
        {/* 工具栏（对齐 DiffCodePreview 样式） */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            padding: '8px 12px',
            background: token.colorFillAlter,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Space size={6} wrap align="center">
            <CodeOutlined style={{ color: token.colorPrimary }} />
            <Text strong style={{ fontSize: 13 }}>
              {copy.logDiffSectionTitle}
            </Text>
            <Tag
              color="success"
              data-testid="log-diff-stat-added"
              style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}
            >
              +{diff?.addedLines ?? 0}
            </Tag>
            <Tag
              color="error"
              data-testid="log-diff-stat-removed"
              style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}
            >
              -{diff?.removedLines ?? 0}
            </Tag>
            <Tag style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}>
              {copy.logUnchanged(diff?.unchangedCount ?? 0)}
            </Tag>
            {diff?.truncated ? (
              <Tooltip title={copy.logTruncatedTooltip}>
                <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                  {copy.logTruncatedTag}
                </Tag>
              </Tooltip>
            ) : null}
          </Space>

          <Space size={8} wrap align="center">
            <Button
              size="small"
              icon={<AimOutlined />}
              disabled={!canJumpDivergence}
              onClick={handleJumpFirstDivergence}
              data-testid="jump-first-divergence-btn"
            >
              {copy.jumpFirstDivergenceBtn}
            </Button>
            <Space size={4} align="center">
              <Switch
                size="small"
                checked={onlyChanges}
                onChange={setOnlyChanges}
                aria-label={copy.onlyChangesLabel}
                data-testid="only-changes-toggle"
              />
              <Text style={{ fontSize: 12, userSelect: 'none' }}>{copy.onlyChangesLabel}</Text>
            </Space>
            <Segmented
              size="small"
              value={viewMode}
              onChange={(val) => setViewMode(val as ExecutionDiffViewMode)}
              data-testid="log-diff-view-mode"
              options={[
                { label: copy.viewUnified, value: 'unified' },
                { label: copy.viewSplit, value: 'split' },
              ]}
            />
          </Space>
        </div>

        {/* 首个分歧点速览提示条 */}
        {diff?.firstDivergence ? (
          <div
            data-testid="first-divergence-banner"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              padding: '6px 12px',
              background: token.colorInfoBg,
              borderBottom: `1px solid ${token.colorInfoBorder}`,
            }}
          >
            <Space size={8} wrap style={{ minWidth: 0, flex: 1 }}>
              <Tag color="processing" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {copy.firstDivergenceTitle}
              </Tag>
              <Text
                style={{
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                  color: token.colorInfoText,
                  fontWeight: 500,
                }}
              >
                {copy.firstDivergenceAt(
                  diff.firstDivergence.baseLine,
                  diff.firstDivergence.targetLine,
                )}
              </Text>
              {diff.firstDivergence.preview ? (
                <Text
                  ellipsis
                  style={{
                    maxWidth: 480,
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 12,
                    color: token.colorTextSecondary,
                  }}
                >
                  {diff.firstDivergence.preview}
                </Text>
              ) : null}
            </Space>
          </div>
        ) : null}

        {/* Diff 内容区 */}
        {!hasAnyHunks ? (
          <div style={{ padding: '24px 12px' }}>
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={copy.logDiffIdentical}
            />
          </div>
        ) : currentRowsCount === 0 ? (
          <div style={{ padding: '24px 12px' }}>
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={copy.logDiffNoChangedLines}
            />
          </div>
        ) : (
          <div style={{ maxHeight: 440, overflow: 'auto' }}>
            {viewMode === 'unified' ? (
              <table
                data-testid="log-diff-unified-table"
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                  lineHeight: 1.55,
                }}
              >
                <tbody>
                  {unifiedRows.map((row) => {
                    if (row.kind === 'hunk') {
                      return (
                        <tr
                          key={row.key}
                          data-diff-line="hunk"
                          style={{
                            background: token.colorInfoBg,
                            color: token.colorInfoText,
                          }}
                        >
                          <td
                            colSpan={2}
                            style={{
                              width: 88,
                              padding: '2px 8px',
                              textAlign: 'right',
                              userSelect: 'none',
                              borderRight: `1px solid ${token.colorBorderSecondary}`,
                              color: token.colorTextQuaternary,
                            }}
                          >
                            @@
                          </td>
                          <td
                            colSpan={2}
                            style={{
                              padding: '2px 10px',
                              whiteSpace: 'pre',
                              fontWeight: 500,
                            }}
                          >
                            {row.hunkHeader}
                          </td>
                        </tr>
                      );
                    }

                    const line = row.line!;
                    const isFirst = Boolean(row.isFirstDivergence);
                    const prefix = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
                    const signColor =
                      line.type === 'add'
                        ? token.colorSuccessText
                        : line.type === 'remove'
                          ? token.colorErrorText
                          : token.colorTextQuaternary;

                    return (
                      <tr
                        key={row.key}
                        ref={isFirst ? firstDivergenceRowRef : undefined}
                        data-diff-line={line.type}
                        data-first-divergence={isFirst ? 'true' : undefined}
                        style={unifiedLineStyle(line.type, isFirst, highlightDivergence, token)}
                      >
                        <td
                          style={{
                            width: 44,
                            minWidth: 44,
                            padding: '0 6px',
                            textAlign: 'right',
                            userSelect: 'none',
                            color: token.colorTextQuaternary,
                            borderRight: `1px solid ${token.colorBorderSecondary}`,
                          }}
                        >
                          {line.baseLineNo ?? ''}
                        </td>
                        <td
                          style={{
                            width: 44,
                            minWidth: 44,
                            padding: '0 6px',
                            textAlign: 'right',
                            userSelect: 'none',
                            color: token.colorTextQuaternary,
                            borderRight: `1px solid ${token.colorBorderSecondary}`,
                          }}
                        >
                          {line.targetLineNo ?? ''}
                        </td>
                        <td
                          style={{
                            width: 18,
                            minWidth: 18,
                            padding: '0 4px',
                            textAlign: 'center',
                            userSelect: 'none',
                            fontWeight: 600,
                            color: signColor,
                          }}
                        >
                          {prefix}
                        </td>
                        <td
                          style={{
                            padding: '0 10px 0 2px',
                            whiteSpace: 'pre',
                          }}
                        >
                          {line.text}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <table
                data-testid="log-diff-split-table"
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  tableLayout: 'fixed',
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                  lineHeight: 1.55,
                }}
              >
                <colgroup>
                  <col style={{ width: 46 }} />
                  <col style={{ width: 'calc(50% - 46px)' }} />
                  <col style={{ width: 46 }} />
                  <col style={{ width: 'calc(50% - 46px)' }} />
                </colgroup>
                <thead>
                  <tr
                    style={{
                      background: token.colorFillQuaternary,
                      borderBottom: `1px solid ${token.colorBorderSecondary}`,
                      color: token.colorTextSecondary,
                      fontSize: 11,
                    }}
                  >
                    <th colSpan={2} style={{ padding: '4px 10px', textAlign: 'left', fontWeight: 500 }}>
                      {copy.splitBaseHeader}
                    </th>
                    <th
                      colSpan={2}
                      style={{
                        padding: '4px 10px',
                        textAlign: 'left',
                        fontWeight: 500,
                        borderLeft: `1px solid ${token.colorBorderSecondary}`,
                      }}
                    >
                      {copy.splitTargetHeader}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {splitRows.map((row) => {
                    if (row.kind === 'hunk') {
                      return (
                        <tr
                          key={row.key}
                          data-diff-line="hunk"
                          style={{
                            background: token.colorInfoBg,
                            color: token.colorInfoText,
                          }}
                        >
                          <td
                            colSpan={4}
                            style={{
                              padding: '2px 10px',
                              whiteSpace: 'pre',
                              fontWeight: 500,
                            }}
                          >
                            {row.hunkHeader}
                          </td>
                        </tr>
                      );
                    }

                    const left = row.left!;
                    const right = row.right!;
                    const isFirst = Boolean(row.isFirstDivergence);

                    return (
                      <tr
                        key={row.key}
                        ref={isFirst ? firstDivergenceRowRef : undefined}
                        data-diff-line="split-pair"
                        data-first-divergence={isFirst ? 'true' : undefined}
                        style={{
                          boxShadow:
                            isFirst && highlightDivergence
                              ? `inset 0 0 0 1px ${token.colorWarningBorder}`
                              : undefined,
                          transitionProperty: 'box-shadow',
                          transitionDuration: '240ms',
                          transitionTimingFunction: 'ease',
                        }}
                      >
                        <td
                          style={{
                            padding: '0 6px',
                            textAlign: 'right',
                            userSelect: 'none',
                            color: token.colorTextQuaternary,
                            background: splitCellBg(left.kind, isFirst, highlightDivergence, token),
                            borderRight: `1px solid ${token.colorBorderSecondary}`,
                          }}
                        >
                          {left.lineNo ?? ''}
                        </td>
                        <td
                          data-diff-side="left"
                          data-diff-kind={left.kind}
                          style={{
                            padding: '0 8px',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-all',
                            background: splitCellBg(left.kind, isFirst, highlightDivergence, token),
                            color: token.colorText,
                            borderRight: `1px solid ${token.colorBorderSecondary}`,
                          }}
                        >
                          {left.kind === 'remove' ? (
                            <span
                              style={{
                                color: token.colorErrorText,
                                marginRight: 4,
                                userSelect: 'none',
                                fontWeight: 600,
                              }}
                            >
                              -
                            </span>
                          ) : null}
                          {left.text}
                        </td>
                        <td
                          style={{
                            padding: '0 6px',
                            textAlign: 'right',
                            userSelect: 'none',
                            color: token.colorTextQuaternary,
                            background: splitCellBg(right.kind, isFirst, highlightDivergence, token),
                            borderRight: `1px solid ${token.colorBorderSecondary}`,
                          }}
                        >
                          {right.lineNo ?? ''}
                        </td>
                        <td
                          data-diff-side="right"
                          data-diff-kind={right.kind}
                          style={{
                            padding: '0 8px',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-all',
                            background: splitCellBg(right.kind, isFirst, highlightDivergence, token),
                            color: token.colorText,
                          }}
                        >
                          {right.kind === 'add' ? (
                            <span
                              style={{
                                color: token.colorSuccessText,
                                marginRight: 4,
                                userSelect: 'none',
                                fontWeight: 600,
                              }}
                            >
                              +
                            </span>
                          ) : null}
                          {right.text}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderNoBaselineState = (result: ExecutionDiffResult): ReactNode => {
    const target = result.target;
    return (
      <div
        data-testid="execution-diff-no-baseline"
        style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
      >
        <div
          style={{
            padding: '28px 20px',
            borderRadius: token.borderRadiusLG,
            border: `1px dashed ${token.colorBorder}`,
            background: token.colorFillQuaternary,
            textAlign: 'center',
          }}
        >
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 520, margin: '0 auto' }}>
                <Text strong style={{ fontSize: 15 }}>
                  {copy.noBaselineTitle}
                </Text>
                <Text type="secondary" style={{ fontSize: 13 }}>
                  {result.message || copy.noBaselineDefaultDesc}
                </Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.noBaselineGuideHint}
                </Text>
              </div>
            }
          />
        </div>

        {/* 目标执行快照卡，无基线时仍提供诊断上下文 */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: token.borderRadiusLG,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorBgContainer,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <Space size={8} align="center">
            <HistoryOutlined style={{ color: token.colorPrimary }} />
            <Text strong style={{ fontSize: 13 }}>
              {copy.targetSnapshotTitle}
            </Text>
            <Tag style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}>
              {shortId(target.id)}
            </Tag>
            <StatusPill status={target.status} copy={copy} />
          </Space>
          <Space size={16} wrap>
            <Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
              exitCode={target.exitCode ?? '—'}
            </Text>
            <Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
              duration={formatDurationShort(durationOf(target))}
            </Text>
            <Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
              executor={executorLabelOf(target, copy.executorUnknown)}
            </Text>
            {target.startTime || target.createdAt ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {formatDateTime(target.startTime ?? target.createdAt)}
              </Text>
            ) : null}
          </Space>
        </div>
      </div>
    );
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={980}
      destroyOnHidden
      data-testid="execution-diff-drawer"
      title={
        <Space size={8} wrap align="center">
          <DiffOutlined style={{ color: token.colorPrimary }} />
          <span>{copy.drawerTitle}</span>
          {displayTaskName ? (
            <Text type="secondary" style={{ fontWeight: 400, fontSize: 13 }}>
              · {displayTaskName}
            </Text>
          ) : null}
          <Tag
            color={mode === 'last-success' ? 'processing' : 'default'}
            style={{ marginInlineEnd: 0, fontWeight: 400, fontSize: 11 }}
          >
            {mode === 'last-success' ? copy.modeLastSuccess : copy.modeCustomPair}
          </Tag>
        </Space>
      }
      extra={
        <Space size={6}>
          <Button
            size="small"
            icon={copied ? <CheckOutlined style={{ color: token.colorSuccess }} /> : <CopyOutlined />}
            disabled={!data || loading}
            onClick={() => void handleCopyReport()}
            data-testid="copy-diff-report-btn"
          >
            {copied ? copy.copiedReportBtn : copy.copyReportBtn}
          </Button>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            disabled={!activeTargetId.trim()}
            onClick={handleRefresh}
            data-testid="refresh-diff-btn"
          >
            {copy.refreshBtn}
          </Button>
        </Space>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* 基线切换与配对控制栏 */}
        <div
          data-testid="execution-diff-baseline-bar"
          style={{
            padding: '10px 12px',
            borderRadius: token.borderRadiusLG,
            background: token.colorFillQuaternary,
            border: `1px solid ${token.colorBorderSecondary}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {/* 当前参与对比的 Base → Target 身份标签 */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <Space size={8} wrap align="center">
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                {copy.baseBadge}
              </Tag>
              <Tooltip title={data?.base?.id || activeBaseId || ''}>
                <Text style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
                  {shortId(data?.base?.id ?? (activeBaseId || null))}
                </Text>
              </Tooltip>
              {data?.base?.startTime || data?.base?.createdAt ? (
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {formatDateTime(data.base.startTime ?? data.base.createdAt)}
                </Text>
              ) : null}

              <ArrowRightOutlined style={{ color: token.colorTextQuaternary, fontSize: 12 }} />

              <Tag color="purple" style={{ marginInlineEnd: 0 }}>
                {copy.targetBadge}
              </Tag>
              <Tooltip title={data?.target?.id || activeTargetId || ''}>
                <Text strong style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
                  {shortId(data?.target?.id ?? (activeTargetId || null))}
                </Text>
              </Tooltip>
              {data?.target?.startTime || data?.target?.createdAt ? (
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {formatDateTime(data.target.startTime ?? data.target.createdAt)}
                </Text>
              ) : null}
            </Space>

            <Space size={6} wrap>
              {taskId && mode === 'custom' ? (
                <Button
                  size="small"
                  icon={<HistoryOutlined />}
                  onClick={handleSwitchToLastSuccess}
                  data-testid="switch-last-success-btn"
                >
                  {copy.compareLastSuccessBtn}
                </Button>
              ) : null}
              <Tooltip title={copy.swapTooltip}>
                <Button
                  size="small"
                  icon={<SwapOutlined />}
                  disabled={!(data?.base?.id || activeBaseId.trim()) || !activeTargetId.trim()}
                  onClick={handleSwapDirection}
                  data-testid="swap-direction-btn"
                >
                  {copy.swapBtn}
                </Button>
              </Tooltip>
            </Space>
          </div>

          {/* 自由切换基线 ID（支持历史下拉快选 + 手工输入 UUID） */}
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            {candidateOptions.length > 0 ? (
              <Select
                size="small"
                allowClear
                showSearch
                style={{ minWidth: 230 }}
                placeholder={copy.baselineSelectPlaceholder}
                value={candidateOptions.some((o) => o.value === baseInput) ? baseInput : undefined}
                options={candidateOptions}
                onChange={(val?: string) => {
                  if (val) handleApplyBaseline(val);
                }}
                data-testid="baseline-candidate-select"
              />
            ) : null}

            <Input
              size="small"
              style={{ flex: 1, minWidth: 220, fontFamily: FONT_STACKS.mono }}
              value={baseInput}
              onChange={(e) => setBaseInput(e.target.value)}
              onPressEnter={() => handleApplyBaseline()}
              placeholder={copy.baselineInputPlaceholder}
              aria-label={copy.baselineInputLabel}
              data-testid="baseline-id-input"
              allowClear
            />

            <Button
              size="small"
              type="primary"
              disabled={!baseInput.trim() || !activeTargetId.trim()}
              onClick={() => handleApplyBaseline()}
              data-testid="apply-baseline-btn"
            >
              {copy.applyBaselineBtn}
            </Button>
          </div>
        </div>

        {/* 主体内容区 */}
        {!activeTargetId.trim() ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <Space orientation="vertical" size={4}>
                <Text strong>{copy.missingTargetTitle}</Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.missingTargetDesc}
                </Text>
              </Space>
            }
          />
        ) : loading ? (
          <div data-testid="execution-diff-loading" style={{ padding: '8px 4px' }}>
            <Skeleton active paragraph={{ rows: 2 }} />
            <Skeleton active paragraph={{ rows: 6 }} style={{ marginTop: 16 }} />
          </div>
        ) : errorMsg ? (
          <Alert
            type="error"
            showIcon
            data-testid="execution-diff-error"
            title={copy.loadErrorTitle}
            description={errorMsg}
            action={
              <Button size="small" onClick={handleRefresh} data-testid="retry-diff-btn">
                {copy.retryBtn}
              </Button>
            }
          />
        ) : data && !hasBaseline ? (
          renderNoBaselineState(data)
        ) : data && data.base && deltas ? (
          <>
            {renderDiagnosticDashboard(data.base, data.target, deltas)}
            {renderParamDiffSection(data.paramDiffs ?? [])}
            {renderLogDiffSection(logDiff)}
          </>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <Space orientation="vertical" size={4}>
                <Text strong>{copy.noBaselineTitle}</Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.noBaselineGuideHint}
                </Text>
              </Space>
            }
          />
        )}
      </div>
    </Drawer>
  );
}

export default ExecutionDiffDrawer;
