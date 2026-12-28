// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1817 > 900、ScheduleHeatmapDrawer@L537 函数体 1398 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 定时任务 24 小时并发热力图与一键错峰顾问抽屉（INNOV-4）。
 *
 * 功能概览：
 * - 顶部 4 项核心 KPI 卡：启用定时任务数、未来 24h 预计触发次数、峰值同时并发数与高峰时段、
 *   采纳错峰预计削峰百分比；
 * - 交互式 24 小时并发热力图（纯 SVG 并发柱阵 + CSS 24 格热度矩阵）：5 档色阶严格基于 AntD 6
 *   `theme.useToken()` 与 `color-mix`，悬停预览 / 点击锁定任意小时并展示该时段触发任务样本清单；
 * - 碰撞热点与一键错峰建议卡：按严重度高亮整点扎堆 / 同执行器 / 同互斥组拥堵热点，并排展示
 *   「当前 Cron -> 建议错峰 Cron」，提供基于 `copyText` 诚实反馈的「一键复制建议 Cron」按钮；
 * - 内置中英双语（随 `react-i18next` 当前语言自动切换，零未注册全局 i18n key），全面适配亮/暗主题。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Segmented,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { GlobalToken } from 'antd/es/theme/interface';
import {
  ArrowRightOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  ClusterOutlined,
  CopyOutlined,
  FallOutlined,
  FieldTimeOutlined,
  FilterOutlined,
  FireOutlined,
  LockOutlined,
  PushpinOutlined,
  ReloadOutlined,
  ScheduleOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import { getScheduleHeatmap } from '../../api/scheduleAdvisor';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

// ── 契约类型（由 api/scheduleAdvisor.ts 以 export type 重导出，遵守 check-web-type-drift）──

export type ScheduleHotspotSeverity =
  | 'critical'
  | 'high'
  | 'medium'
  | 'warning'
  | 'low'
  | (string & {});

export interface ScheduleHeatmapTaskSampleItem {
  taskId?: string;
  id?: string;
  taskName?: string;
  name?: string;
  cron?: string | null;
  cronExpression?: string | null;
  runCount?: number;
  executorId?: string | null;
}

export type ScheduleHeatmapTaskSampleEntry = string | ScheduleHeatmapTaskSampleItem;

export interface ScheduleHeatmapHourBucket {
  hour: number;
  label: string;
  runCount: number;
  peakMinuteCount: number;
  taskSample: ScheduleHeatmapTaskSampleEntry[];
}

export interface ScheduleHotspotAffectedTask {
  taskId: string;
  taskName: string;
  currentCron: string;
  suggestedCron: string;
  reasonZh: string;
  reasonEn: string;
}

export interface ScheduleConcurrencyHotspot {
  severity: ScheduleHotspotSeverity;
  minuteLabel: string;
  concurrentCount: number;
  executorId?: string | null;
  mutexGroupId?: string | null;
  affectedTasks: ScheduleHotspotAffectedTask[];
}

export interface ScheduleHeatmapResponse {
  generatedAt: string;
  windowHours: number;
  totalScheduledTasks: number;
  totalProjectedRuns: number;
  peakConcurrency: number;
  peakSlotLabel: string | null;
  hourlyBuckets: ScheduleHeatmapHourBucket[];
  hotspots: ScheduleConcurrencyHotspot[];
  estimatedPeakReductionPct: number;
  unparseableTasksCount: number;
}

export interface ScheduleHeatmapQuery {
  hours?: number;
  executorId?: string;
}

export interface ScheduleHeatmapDrawerProps {
  /** 是否打开抽屉 */
  open: boolean;
  /** 关闭回调 */
  onClose: () => void;
  /** 可选默认按执行器 ID 过滤 */
  executorId?: string;
  /** 可选默认推演窗口小时数（默认 24） */
  initialHours?: number;
  /** 可选点击任务名回调（如跳转任务详情 `/tasks/:id`） */
  onNavigateTask?: (taskId: string) => void;
}

// ── 内置中英双语字典（零未注册全局 i18n key，零孤立全角标点字面量）───────────

type SeverityTier = 'critical' | 'high' | 'medium' | 'low';
type HeatLevel = 0 | 1 | 2 | 3 | 4;

interface AdvisorCopy {
  drawerTitle: string;
  drawerSubtitle: (hours: number) => string;
  refreshBtn: string;
  generatedAtLabel: (ts: string) => string;
  windowLabel: string;
  executorPlaceholder: string;
  executorAriaLabel: string;
  applyFilterBtn: string;
  executorActiveTag: (id: string) => string;
  loadErrorTitle: string;
  retryBtn: string;
  unparseableTitle: (count: number) => string;
  unparseableDesc: string;
  kpiTasksLabel: string;
  kpiTasksSubOk: (hours: number) => string;
  kpiTasksSubUnparseable: (count: number) => string;
  kpiRunsLabel: (hours: number) => string;
  kpiRunsSubAvg: (avg: string) => string;
  kpiPeakLabel: string;
  kpiPeakSlot: (slot: string) => string;
  kpiPeakNone: string;
  kpiReductionLabel: string;
  kpiReductionSubHotspots: (count: number) => string;
  kpiReductionSubBalanced: string;
  heatmapSectionTitle: (hours: number) => string;
  heatmapHint: string;
  heatmapSvgAria: (hours: number) => string;
  heatLegendLabel: string;
  heatLevelLabels: Record<HeatLevel, string>;
  hourCellAria: (label: string, peak: number, runs: number) => string;
  hourCellRuns: (count: number) => string;
  hourCellPeak: (count: number) => string;
  hourDetailTitle: (label: string) => string;
  hourDetailPinned: string;
  hourDetailHovering: string;
  hourDetailRunsLabel: (count: number) => string;
  hourDetailPeakLabel: (count: number) => string;
  hourDetailSamplesHeading: (count: number) => string;
  hourDetailNoSamples: string;
  hourDetailIdleHint: string;
  hotspotsSectionTitle: string;
  hotspotsCountTag: (count: number) => string;
  hotspotsHealthyTitle: string;
  hotspotsHealthyDesc: string;
  emptyScheduledTitle: string;
  emptyScheduledDesc: string;
  severityLabels: Record<SeverityTier, string>;
  concurrentBadge: (count: number) => string;
  topOfHourTag: string;
  sameExecutorTag: (id: string) => string;
  sameMutexTag: (id: string) => string;
  currentCronLabel: string;
  suggestedCronLabel: string;
  copyCronBtn: string;
  copiedCronBtn: string;
  copyCronSuccess: (cron: string) => string;
  copyCronFailed: string;
  openTaskTooltip: string;
  affectedTasksCount: (count: number) => string;
}

const COPY_ZH: AdvisorCopy = {
  drawerTitle: '定时任务并发热力图与错峰顾问',
  drawerSubtitle: (hours) => `未来 ${hours} 小时调度并发推演`,
  refreshBtn: '刷新',
  generatedAtLabel: (ts) => `推演生成于 ${ts}`,
  windowLabel: '推演窗口',
  executorPlaceholder: '按执行器 ID 筛选（留空查全局）',
  executorAriaLabel: '按执行器 ID 筛选',
  applyFilterBtn: '筛选',
  executorActiveTag: (id) => `执行器: ${id}`,
  loadErrorTitle: '加载并发热力图失败',
  retryBtn: '重试',
  unparseableTitle: (count) => `发现 ${count} 个定时任务的 Cron 表达式无法解析`,
  unparseableDesc:
    '上述任务暂未纳入本次热力图并发统计，请检查其 Cron 表达式格式后重新刷新推演。',
  kpiTasksLabel: '启用定时任务数',
  kpiTasksSubOk: (hours) => `已全部纳入未来 ${hours}h 推演`,
  kpiTasksSubUnparseable: (count) => `另有 ${count} 个表达式未解析`,
  kpiRunsLabel: (hours) => `未来 ${hours}h 预计触发`,
  kpiRunsSubAvg: (avg) => `平均 ${avg} 次/小时`,
  kpiPeakLabel: '峰值同时并发数',
  kpiPeakSlot: (slot) => `高峰时段 ${slot}`,
  kpiPeakNone: '暂无并发高峰',
  kpiReductionLabel: '采纳错峰预计削峰',
  kpiReductionSubHotspots: (count) => `识别 ${count} 处拥堵热点`,
  kpiReductionSubBalanced: '调度分布均衡，无需调整',
  heatmapSectionTitle: (hours) => `${hours} 小时并发热力图`,
  heatmapHint: '悬停预览 · 点击锁定小时查看任务样本',
  heatmapSvgAria: (hours) => `未来 ${hours} 小时每小时并发峰值柱阵图`,
  heatLegendLabel: '并发热度',
  heatLevelLabels: {
    0: '空闲',
    1: '低',
    2: '中',
    3: '高',
    4: '极高',
  },
  hourCellAria: (label, peak, runs) =>
    `${label} 时段，单分钟峰值并发 ${peak}，小时预计触发 ${runs} 次`,
  hourCellRuns: (count) => `${count} 次`,
  hourCellPeak: (count) => `峰 ${count}`,
  hourDetailTitle: (label) => `${label} 时段触发样本`,
  hourDetailPinned: '已锁定',
  hourDetailHovering: '悬停预览',
  hourDetailRunsLabel: (count) => `小时预计触发 ${count} 次`,
  hourDetailPeakLabel: (count) => `单分钟最高并发 ${count}`,
  hourDetailSamplesHeading: (count) => `触发任务样本 (${count})`,
  hourDetailNoSamples: '该时段暂无任务样本明细。',
  hourDetailIdleHint: '该时段无定时触发任务，适合作为错峰迁移的目标空档。',
  hotspotsSectionTitle: '碰撞热点与一键错峰建议',
  hotspotsCountTag: (count) => `${count} 处热点`,
  hotspotsHealthyTitle: '当前定时调度健康，未发现高并发碰撞热点',
  hotspotsHealthyDesc:
    '推演窗口内各分钟并发度处于安全水位，暂无需执行错峰调整。',
  emptyScheduledTitle: '当前暂无启用中的定时任务',
  emptyScheduledDesc:
    '创建并启用 Cron 定时任务后，可在此查看 24 小时并发热力分布与错峰建议。',
  severityLabels: {
    critical: '严重拥堵',
    high: '高风险',
    medium: '中等提醒',
    low: '轻度提醒',
  },
  concurrentBadge: (count) => `同时并发 ${count} 个任务`,
  topOfHourTag: '整点扎堆',
  sameExecutorTag: (id) => `同执行器: ${id}`,
  sameMutexTag: (id) => `同互斥组: ${id}`,
  currentCronLabel: '当前 Cron',
  suggestedCronLabel: '建议错峰 Cron',
  copyCronBtn: '一键复制建议 Cron',
  copiedCronBtn: '已复制',
  copyCronSuccess: (cron) => `已复制建议 Cron: ${cron}`,
  copyCronFailed: '复制失败，请检查浏览器剪贴板权限',
  openTaskTooltip: '点击查看任务详情',
  affectedTasksCount: (count) => `涉及 ${count} 个任务`,
};

const COPY_EN: AdvisorCopy = {
  drawerTitle: 'Schedule Concurrency Heatmap & Stagger Advisor',
  drawerSubtitle: (hours) => `Next ${hours}h concurrency projection`,
  refreshBtn: 'Refresh',
  generatedAtLabel: (ts) => `Generated at ${ts}`,
  windowLabel: 'Window',
  executorPlaceholder: 'Filter by executor ID (blank = global)',
  executorAriaLabel: 'Filter by executor ID',
  applyFilterBtn: 'Apply',
  executorActiveTag: (id) => `Executor: ${id}`,
  loadErrorTitle: 'Failed to load schedule heatmap',
  retryBtn: 'Retry',
  unparseableTitle: (count) =>
    `${count} scheduled task${count === 1 ? '' : 's'} had unparseable cron expressions`,
  unparseableDesc:
    'These tasks were excluded from the concurrency heatmap projection. Fix their cron syntax and refresh.',
  kpiTasksLabel: 'Active Scheduled Tasks',
  kpiTasksSubOk: (hours) => `Included in ${hours}h projection`,
  kpiTasksSubUnparseable: (count) => `${count} unparseable excluded`,
  kpiRunsLabel: (hours) => `Projected Runs (${hours}h)`,
  kpiRunsSubAvg: (avg) => `Avg ${avg} runs/hr`,
  kpiPeakLabel: 'Peak Concurrency',
  kpiPeakSlot: (slot) => `Peak slot ${slot}`,
  kpiPeakNone: 'No concurrency peak',
  kpiReductionLabel: 'Est. Peak Reduction',
  kpiReductionSubHotspots: (count) =>
    `${count} hotspot${count === 1 ? '' : 's'} detected`,
  kpiReductionSubBalanced: 'Balanced schedule, no changes needed',
  heatmapSectionTitle: (hours) => `${hours}-Hour Concurrency Heatmap`,
  heatmapHint: 'Hover to preview · Click any hour to pin task samples',
  heatmapSvgAria: (hours) =>
    `Hourly peak concurrency bar chart for the next ${hours} hours`,
  heatLegendLabel: 'Intensity',
  heatLevelLabels: {
    0: 'Idle',
    1: 'Low',
    2: 'Med',
    3: 'High',
    4: 'Peak',
  },
  hourCellAria: (label, peak, runs) =>
    `Hour ${label}, peak per-minute concurrency ${peak}, ${runs} projected runs`,
  hourCellRuns: (count) => `${count} runs`,
  hourCellPeak: (count) => `Peak ${count}`,
  hourDetailTitle: (label) => `Task Samples at ${label}`,
  hourDetailPinned: 'Pinned',
  hourDetailHovering: 'Hovering',
  hourDetailRunsLabel: (count) => `${count} projected runs`,
  hourDetailPeakLabel: (count) => `Peak ${count}/min`,
  hourDetailSamplesHeading: (count) => `Sampled tasks (${count})`,
  hourDetailNoSamples: 'No task sample details returned for this slot.',
  hourDetailIdleHint:
    'No scheduled runs in this hour — ideal landing window for staggering congested tasks.',
  hotspotsSectionTitle: 'Collision Hotspots & Stagger Recommendations',
  hotspotsCountTag: (count) => `${count} hotspot${count === 1 ? '' : 's'}`,
  hotspotsHealthyTitle: 'Healthy schedule — no concurrency hotspots detected',
  hotspotsHealthyDesc:
    'Minute-level concurrency stays within safe headroom across the projection window.',
  emptyScheduledTitle: 'No active scheduled tasks',
  emptyScheduledDesc:
    'Enable Cron tasks to inspect their 24-hour concurrency footprint and stagger recommendations.',
  severityLabels: {
    critical: 'Critical',
    high: 'High Risk',
    medium: 'Medium',
    low: 'Low',
  },
  concurrentBadge: (count) => `${count} concurrent tasks`,
  topOfHourTag: 'Top-of-hour burst',
  sameExecutorTag: (id) => `Executor: ${id}`,
  sameMutexTag: (id) => `Mutex group: ${id}`,
  currentCronLabel: 'Current Cron',
  suggestedCronLabel: 'Suggested Cron',
  copyCronBtn: 'Copy Suggested Cron',
  copiedCronBtn: 'Copied',
  copyCronSuccess: (cron) => `Copied suggested cron: ${cron}`,
  copyCronFailed: 'Copy failed. Please check clipboard permissions.',
  openTaskTooltip: 'Open task details',
  affectedTasksCount: (count) =>
    `${count} affected task${count === 1 ? '' : 's'}`,
};

// ── 纯计算辅助函数 ────────────────────────────────────────────────────────────

const SAFE_MOTION_STYLE: CSSProperties = {
  transitionProperty: 'background-color, border-color, color, box-shadow, opacity, transform',
  transitionDuration: '160ms',
  transitionTimingFunction: 'ease',
};

const WINDOW_HOUR_OPTIONS = [12, 24, 48] as const;

function normalizeSeverityTier(severity: string): SeverityTier {
  const s = severity.trim().toLowerCase();
  if (s === 'critical' || s === 'error' || s === 'severe' || s === 'p0') return 'critical';
  if (s === 'high' || s === 'warning' || s === 'warn' || s === 'p1') return 'high';
  if (s === 'medium' || s === 'moderate' || s === 'info' || s === 'p2') return 'medium';
  return 'low';
}

function severityWeight(tier: SeverityTier): number {
  switch (tier) {
    case 'critical':
      return 4;
    case 'high':
      return 3;
    case 'medium':
      return 2;
    case 'low':
      return 1;
  }
}

function computeHeatLevel(
  bucket: ScheduleHeatmapHourBucket,
  maxPeakMinute: number,
  maxRunCount: number,
): HeatLevel {
  const peak = Math.max(0, bucket.peakMinuteCount || 0);
  const runs = Math.max(0, bucket.runCount || 0);
  if (peak === 0 && runs === 0) return 0;

  const peakRatio = maxPeakMinute > 0 ? peak / maxPeakMinute : 0;
  const runRatio = maxRunCount > 0 ? runs / maxRunCount : 0;

  if (peak >= 5 || (maxPeakMinute >= 4 && peakRatio >= 0.85)) return 4;
  if (peak >= 3 || (maxPeakMinute >= 3 && peakRatio >= 0.6)) return 3;
  if (peak >= 2 || (maxRunCount >= 4 && runRatio >= 0.45)) return 2;
  return 1;
}

interface HeatPaletteStyle {
  bg: string;
  border: string;
  bar: string;
  text: string;
  chipBg: string;
}

/** 5 档热度色阶：严格基于 AntD 6 theme.useToken() 与 color-mix，自适应亮/暗主题。 */
function buildHeatPalette(token: GlobalToken): Record<HeatLevel, HeatPaletteStyle> {
  return {
    0: {
      bg: token.colorFillQuaternary,
      border: token.colorBorderSecondary,
      bar: token.colorFillSecondary,
      text: token.colorTextTertiary,
      chipBg: token.colorFillTertiary,
    },
    1: {
      bg: `color-mix(in srgb, ${token.colorPrimary} 10%, ${token.colorBgContainer})`,
      border: `color-mix(in srgb, ${token.colorPrimary} 26%, ${token.colorBorderSecondary})`,
      bar: `color-mix(in srgb, ${token.colorPrimary} 56%, ${token.colorBgContainer})`,
      text: token.colorPrimaryText,
      chipBg: `color-mix(in srgb, ${token.colorPrimary} 16%, ${token.colorBgContainer})`,
    },
    2: {
      bg: `color-mix(in srgb, ${token.colorInfo} 17%, ${token.colorBgContainer})`,
      border: `color-mix(in srgb, ${token.colorInfo} 42%, ${token.colorBorderSecondary})`,
      bar: `color-mix(in srgb, ${token.colorInfo} 78%, ${token.colorBgContainer})`,
      text: token.colorInfoText,
      chipBg: `color-mix(in srgb, ${token.colorInfo} 22%, ${token.colorBgContainer})`,
    },
    3: {
      bg: `color-mix(in srgb, ${token.colorWarning} 19%, ${token.colorBgContainer})`,
      border: `color-mix(in srgb, ${token.colorWarning} 50%, ${token.colorBorderSecondary})`,
      bar: `color-mix(in srgb, ${token.colorWarning} 86%, ${token.colorBgContainer})`,
      text: token.colorWarningText,
      chipBg: `color-mix(in srgb, ${token.colorWarning} 24%, ${token.colorBgContainer})`,
    },
    4: {
      bg: `color-mix(in srgb, ${token.colorError} 21%, ${token.colorBgContainer})`,
      border: `color-mix(in srgb, ${token.colorError} 58%, ${token.colorBorderSecondary})`,
      bar: `color-mix(in srgb, ${token.colorError} 90%, ${token.colorBgContainer})`,
      text: token.colorErrorText,
      chipBg: `color-mix(in srgb, ${token.colorError} 26%, ${token.colorBgContainer})`,
    },
  };
}

interface NormalizedTaskSample {
  key: string;
  taskId?: string;
  label: string;
  cron?: string;
  runCount?: number;
  executorId?: string;
}

function normalizeTaskSample(
  entry: ScheduleHeatmapTaskSampleEntry,
  idx: number,
): NormalizedTaskSample {
  if (typeof entry === 'string') {
    return {
      key: `str-${idx}-${entry}`,
      label: entry,
    };
  }
  const taskId = entry.taskId ?? entry.id;
  const label = entry.taskName ?? entry.name ?? taskId ?? `#${idx + 1}`;
  const cron = entry.cron ?? entry.cronExpression ?? undefined;
  return {
    key: taskId ? `obj-${taskId}-${idx}` : `obj-${idx}-${label}`,
    taskId,
    label,
    cron: cron || undefined,
    runCount: typeof entry.runCount === 'number' ? entry.runCount : undefined,
    executorId: entry.executorId || undefined,
  };
}

function formatNumber(n: number, isEn: boolean): string {
  if (!Number.isFinite(n)) return '0';
  return new Intl.NumberFormat(isEn ? 'en-US' : 'zh-CN').format(n);
}

function isTopOfHourSlot(minuteLabel: string): boolean {
  const trimmed = minuteLabel.trim();
  return /:00$/.test(trimmed);
}

function pickDefaultPeakHour(data: ScheduleHeatmapResponse): number | null {
  const buckets = data.hourlyBuckets ?? [];
  if (buckets.length === 0) return null;

  // 若 peakSlotLabel 对应某小时前缀（如 "02:00" 匹配 label "02:00"），优先定位该小时
  if (data.peakSlotLabel) {
    const slotHourPrefix = data.peakSlotLabel.trim().slice(0, 2);
    const exact = buckets.find((b) => b.label.startsWith(`${slotHourPrefix}:`));
    if (exact && (exact.peakMinuteCount > 0 || exact.runCount > 0)) {
      return exact.hour;
    }
  }

  let best = buckets[0];
  for (const b of buckets) {
    if (
      b.peakMinuteCount > best.peakMinuteCount ||
      (b.peakMinuteCount === best.peakMinuteCount && b.runCount > best.runCount)
    ) {
      best = b;
    }
  }
  return best.hour;
}

// ── 主组件 ───────────────────────────────────────────────────────────────────

export function ScheduleHeatmapDrawer({
  open,
  onClose,
  executorId: initialExecutorId,
  initialHours = 24,
  onNavigateTask,
}: ScheduleHeatmapDrawerProps) {
  const { token } = theme.useToken();
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY_EN : COPY_ZH;

  const [windowHours, setWindowHours] = useState<number>(initialHours);
  const [executorInput, setExecutorInput] = useState<string>(initialExecutorId ?? '');
  const [appliedExecutorId, setAppliedExecutorId] = useState<string>(initialExecutorId ?? '');
  const [data, setData] = useState<ScheduleHeatmapResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pinnedHour, setPinnedHour] = useState<number | null>(null);
  const [hoveredHour, setHoveredHour] = useState<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 同步外部传入的 executorId 与 initialHours
  useEffect(() => {
    if (!open) return;
    const nextExec = initialExecutorId ?? '';
    setExecutorInput(nextExec);
    setAppliedExecutorId(nextExec);
    setWindowHours(initialHours);
  }, [open, initialExecutorId, initialHours]);

  // 卸载清理定时器与在途请求
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const fetchHeatmap = useCallback(
    async (hoursToFetch: number, executorToFetch: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setErrorMsg(null);

      try {
        const res = await getScheduleHeatmap(
          {
            hours: hoursToFetch,
            executorId: executorToFetch.trim() || undefined,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setData(res);
        setHoveredHour(null);
        setPinnedHour(pickDefaultPeakHour(res));
      } catch (err: unknown) {
        if (controller.signal.aborted || isCancel(err)) return;
        setErrorMsg(getErrMsg(err, copy.loadErrorTitle));
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [copy.loadErrorTitle],
  );

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      return;
    }
    void fetchHeatmap(windowHours, appliedExecutorId);
  }, [open, windowHours, appliedExecutorId, fetchHeatmap]);

  const handleApplyExecutorFilter = useCallback(() => {
    setAppliedExecutorId(executorInput.trim());
  }, [executorInput]);

  const handleRefresh = useCallback(() => {
    void fetchHeatmap(windowHours, appliedExecutorId);
  }, [fetchHeatmap, windowHours, appliedExecutorId]);

  const handleCopySuggestedCron = useCallback(
    async (copyId: string, suggestedCron: string) => {
      const ok = await copyText(suggestedCron);
      if (ok) {
        setCopiedKey(copyId);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          setCopiedKey((curr) => (curr === copyId ? null : curr));
        }, 2000);
        message.success(copy.copyCronSuccess(suggestedCron));
      } else {
        message.error(copy.copyCronFailed);
      }
    },
    [copy],
  );

  const heatPalette = useMemo(() => buildHeatPalette(token), [token]);

  const buckets = useMemo(() => data?.hourlyBuckets ?? [], [data]);

  const { maxPeakMinute, maxRunCount } = useMemo(() => {
    let mp = 0;
    let mr = 0;
    for (const b of buckets) {
      if (b.peakMinuteCount > mp) mp = b.peakMinuteCount;
      if (b.runCount > mr) mr = b.runCount;
    }
    return { maxPeakMinute: mp, maxRunCount: mr };
  }, [buckets]);

  const activeHour = hoveredHour ?? pinnedHour;
  const activeBucket = useMemo(() => {
    if (buckets.length === 0) return null;
    if (activeHour !== null) {
      const found = buckets.find((b) => b.hour === activeHour);
      if (found) return found;
    }
    return buckets[0];
  }, [buckets, activeHour]);

  const sortedHotspots = useMemo(() => {
    const raw = data?.hotspots ?? [];
    return [...raw].sort((a, b) => {
      const diff =
        severityWeight(normalizeSeverityTier(b.severity)) -
        severityWeight(normalizeSeverityTier(a.severity));
      if (diff !== 0) return diff;
      return (b.concurrentCount ?? 0) - (a.concurrentCount ?? 0);
    });
  }, [data]);

  const severityTone = useCallback(
    (tier: SeverityTier) => {
      switch (tier) {
        case 'critical':
          return {
            accent: token.colorError,
            tagColor: 'error' as const,
            tintBg: `color-mix(in srgb, ${token.colorError} 9%, ${token.colorBgContainer})`,
            border: `color-mix(in srgb, ${token.colorError} 38%, ${token.colorBorderSecondary})`,
          };
        case 'high':
          return {
            accent: token.colorWarning,
            tagColor: 'warning' as const,
            tintBg: `color-mix(in srgb, ${token.colorWarning} 10%, ${token.colorBgContainer})`,
            border: `color-mix(in srgb, ${token.colorWarning} 42%, ${token.colorBorderSecondary})`,
          };
        case 'medium':
          return {
            accent: token.colorPrimary,
            tagColor: 'processing' as const,
            tintBg: `color-mix(in srgb, ${token.colorPrimary} 8%, ${token.colorBgContainer})`,
            border: `color-mix(in srgb, ${token.colorPrimary} 34%, ${token.colorBorderSecondary})`,
          };
        case 'low':
          return {
            accent: token.colorTextSecondary,
            tagColor: 'default' as const,
            tintBg: token.colorFillQuaternary,
            border: token.colorBorderSecondary,
          };
      }
    },
    [token],
  );

  const effectiveHours = data?.windowHours ?? windowHours;

  // ── 顶部 4 项核心 KPI 卡 ──
  const renderKpiCards = (resp: ScheduleHeatmapResponse) => {
    const avgPerHour =
      resp.windowHours > 0
        ? (resp.totalProjectedRuns / resp.windowHours).toFixed(1)
        : '0.0';
    const peakAccent =
      resp.peakConcurrency >= 5
        ? token.colorError
        : resp.peakConcurrency >= 3
          ? token.colorWarning
          : token.colorSuccess;
    const reductionAccent =
      resp.estimatedPeakReductionPct > 0
        ? token.colorSuccess
        : token.colorTextSecondary;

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

    return (
      <div
        data-testid="schedule-heatmap-kpis"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))',
          gap: 12,
        }}
      >
        {/* KPI 1: 启用定时任务数 */}
        <div style={cardBaseStyle} data-testid="kpi-total-tasks">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.kpiTasksLabel}
            </Text>
            <span style={iconBadge(token.colorPrimary)}>
              <ScheduleOutlined />
            </span>
          </div>
          <div
            style={{
              fontSize: 24,
              fontWeight: 700,
              lineHeight: 1.2,
              color: token.colorText,
              fontFamily: FONT_STACKS.mono,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {formatNumber(resp.totalScheduledTasks, isEn)}
          </div>
          <Text
            type="secondary"
            style={{
              fontSize: 11,
              color:
                resp.unparseableTasksCount > 0
                  ? token.colorWarningText
                  : token.colorTextTertiary,
            }}
          >
            {resp.unparseableTasksCount > 0
              ? copy.kpiTasksSubUnparseable(resp.unparseableTasksCount)
              : copy.kpiTasksSubOk(resp.windowHours)}
          </Text>
        </div>

        {/* KPI 2: 未来 24h 预计触发次数 */}
        <div style={cardBaseStyle} data-testid="kpi-projected-runs">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.kpiRunsLabel(resp.windowHours)}
            </Text>
            <span style={iconBadge(token.colorInfo)}>
              <FieldTimeOutlined />
            </span>
          </div>
          <div
            style={{
              fontSize: 24,
              fontWeight: 700,
              lineHeight: 1.2,
              color: token.colorText,
              fontFamily: FONT_STACKS.mono,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {formatNumber(resp.totalProjectedRuns, isEn)}
          </div>
          <Text type="secondary" style={{ fontSize: 11, color: token.colorTextTertiary }}>
            {copy.kpiRunsSubAvg(avgPerHour)}
          </Text>
        </div>

        {/* KPI 3: 峰值同时并发数 + 高峰时段 */}
        <div
          style={{
            ...cardBaseStyle,
            borderColor: `color-mix(in srgb, ${peakAccent} 36%, ${token.colorBorderSecondary})`,
            background: `color-mix(in srgb, ${peakAccent} 5%, ${token.colorBgContainer})`,
          }}
          data-testid="kpi-peak-concurrency"
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.kpiPeakLabel}
            </Text>
            <span style={iconBadge(peakAccent)}>
              <ThunderboltOutlined />
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: 24,
                fontWeight: 700,
                lineHeight: 1.2,
                color: peakAccent,
                fontFamily: FONT_STACKS.mono,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {formatNumber(resp.peakConcurrency, isEn)}
            </span>
            {resp.peakSlotLabel ? (
              <Tag
                color={resp.peakConcurrency >= 5 ? 'error' : resp.peakConcurrency >= 3 ? 'warning' : 'default'}
                style={{
                  marginInlineEnd: 0,
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 11,
                }}
              >
                {copy.kpiPeakSlot(resp.peakSlotLabel)}
              </Tag>
            ) : null}
          </div>
          <Text type="secondary" style={{ fontSize: 11, color: token.colorTextTertiary }}>
            {resp.peakSlotLabel ? `@ ${resp.peakSlotLabel}` : copy.kpiPeakNone}
          </Text>
        </div>

        {/* KPI 4: 采纳错峰预计削峰百分比 */}
        <div
          style={{
            ...cardBaseStyle,
            borderColor:
              resp.estimatedPeakReductionPct > 0
                ? `color-mix(in srgb, ${token.colorSuccess} 38%, ${token.colorBorderSecondary})`
                : token.colorBorderSecondary,
            background:
              resp.estimatedPeakReductionPct > 0
                ? `color-mix(in srgb, ${token.colorSuccess} 6%, ${token.colorBgContainer})`
                : token.colorBgContainer,
          }}
          data-testid="kpi-peak-reduction"
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.kpiReductionLabel}
            </Text>
            <span style={iconBadge(reductionAccent)}>
              <FallOutlined />
            </span>
          </div>
          <div
            style={{
              fontSize: 24,
              fontWeight: 700,
              lineHeight: 1.2,
              color: reductionAccent,
              fontFamily: FONT_STACKS.mono,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {resp.estimatedPeakReductionPct > 0
              ? `-${Math.round(resp.estimatedPeakReductionPct)}%`
              : '0%'}
          </div>
          <Text type="secondary" style={{ fontSize: 11, color: token.colorTextTertiary }}>
            {resp.hotspots.length > 0
              ? copy.kpiReductionSubHotspots(resp.hotspots.length)
              : copy.kpiReductionSubBalanced}
          </Text>
        </div>
      </div>
    );
  };

  // ── 交互式 24 小时并发热力图（纯 SVG 柱阵 + CSS 网格矩阵 + 悬停/点击任务样本面板）──
  const renderHeatmapSection = () => {
    const svgWidth = 720;
    const svgHeight = 92;
    const padX = 12;
    const padTop = 12;
    const padBottom = 20;
    const plotW = svgWidth - padX * 2;
    const plotH = svgHeight - padTop - padBottom;
    const count = Math.max(buckets.length, 1);
    const stepW = plotW / count;
    const barW = Math.max(8, Math.min(22, stepW * 0.66));
    const maxScale = Math.max(maxPeakMinute, 1);

    const activeSamples = (activeBucket?.taskSample ?? []).map((entry, idx) =>
      normalizeTaskSample(entry, idx),
    );
    const activeLevel = activeBucket
      ? computeHeatLevel(activeBucket, maxPeakMinute, maxRunCount)
      : 0;

    return (
      <section
        data-testid="schedule-heatmap-section"
        style={{
          borderRadius: token.borderRadiusLG,
          border: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorBgContainer,
          padding: '14px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        {/* 标题 + 5 档热度色阶图例 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div>
            <Space size={8} align="center">
              <FireOutlined style={{ color: token.colorWarning }} />
              <Text strong style={{ fontSize: 14 }}>
                {copy.heatmapSectionTitle(effectiveHours)}
              </Text>
            </Space>
            <div style={{ fontSize: 12, color: token.colorTextTertiary, marginTop: 2 }}>
              {copy.heatmapHint}
            </div>
          </div>

          <div
            data-testid="heatmap-heat-legend"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 8px',
              borderRadius: token.borderRadius,
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Text type="secondary" style={{ fontSize: 11 }}>
              {copy.heatLegendLabel}
            </Text>
            {([0, 1, 2, 3, 4] as const).map((lvl) => (
              <span
                key={lvl}
                data-testid={`heat-legend-level-${lvl}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 11,
                  color: token.colorTextSecondary,
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 11,
                    height: 11,
                    borderRadius: 3,
                    background: heatPalette[lvl].bg,
                    border: `1px solid ${heatPalette[lvl].border}`,
                    display: 'inline-block',
                  }}
                />
                <span>{copy.heatLevelLabels[lvl]}</span>
              </span>
            ))}
          </div>
        </div>

        {/* 纯 SVG 每小时并发柱阵概览条 */}
        {buckets.length > 0 ? (
          <div
            style={{
              borderRadius: token.borderRadius,
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
              padding: '8px 8px 4px',
            }}
          >
            <svg
              role="img"
              aria-label={copy.heatmapSvgAria(effectiveHours)}
              data-testid="heatmap-svg-bars"
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              style={{ width: '100%', height: 92, display: 'block', overflow: 'visible' }}
            >
              {/* 背景参考水平虚线 */}
              {[0.25, 0.5, 0.75, 1].map((ratio) => {
                const y = padTop + plotH * (1 - ratio);
                return (
                  <line
                    key={ratio}
                    x1={padX}
                    y1={y}
                    x2={svgWidth - padX}
                    y2={y}
                    stroke={token.colorBorderSecondary}
                    strokeWidth={1}
                    strokeDasharray="3 3"
                  />
                );
              })}

              {buckets.map((bucket, idx) => {
                const level = computeHeatLevel(bucket, maxPeakMinute, maxRunCount);
                const palette = heatPalette[level];
                const barH =
                  bucket.peakMinuteCount > 0
                    ? Math.max(6, (bucket.peakMinuteCount / maxScale) * plotH)
                    : 3;
                const cx = padX + idx * stepW + stepW / 2;
                const x = cx - barW / 2;
                const y = padTop + plotH - barH;
                const isActive = activeBucket?.hour === bucket.hour;
                const showTick =
                  buckets.length <= 24 ? idx % 3 === 0 || idx === buckets.length - 1 : idx % 6 === 0;

                return (
                  <g
                    key={bucket.hour}
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={() => setHoveredHour(bucket.hour)}
                    onMouseLeave={() => setHoveredHour(null)}
                    onClick={() => setPinnedHour(bucket.hour)}
                  >
                    <title>
                      {copy.hourCellAria(
                        bucket.label,
                        bucket.peakMinuteCount,
                        bucket.runCount,
                      )}
                    </title>
                    {isActive ? (
                      <rect
                        x={x - 3}
                        y={padTop - 3}
                        width={barW + 6}
                        height={plotH + 6}
                        rx={4}
                        fill={`color-mix(in srgb, ${token.colorPrimary} 14%, transparent)`}
                        stroke={token.colorPrimary}
                        strokeWidth={1}
                      />
                    ) : null}
                    <rect
                      x={x}
                      y={y}
                      width={barW}
                      height={barH}
                      rx={3}
                      fill={palette.bar}
                      stroke={isActive ? token.colorPrimary : palette.border}
                      strokeWidth={isActive ? 1.5 : 0.75}
                    />
                    {showTick ? (
                      <text
                        x={cx}
                        y={svgHeight - 4}
                        textAnchor="middle"
                        fontSize={10}
                        fill={isActive ? token.colorText : token.colorTextTertiary}
                        fontFamily={FONT_STACKS.mono}
                      >
                        {bucket.label.slice(0, 5)}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </svg>
          </div>
        ) : null}

        {/* 24 小时交互网格柱阵 */}
        <div
          data-testid="schedule-heatmap-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(64px, 1fr))',
            gap: 8,
          }}
        >
          {buckets.map((bucket) => {
            const level = computeHeatLevel(bucket, maxPeakMinute, maxRunCount);
            const palette = heatPalette[level];
            const isPinned = pinnedHour === bucket.hour;
            const isActive = activeBucket?.hour === bucket.hour;
            const fillPct =
              maxPeakMinute > 0
                ? Math.min(100, Math.round((bucket.peakMinuteCount / maxPeakMinute) * 100))
                : 0;

            return (
              <button
                key={bucket.hour}
                type="button"
                data-testid={`heatmap-hour-cell-${bucket.hour}`}
                data-hour={bucket.hour}
                data-heat-level={level}
                aria-pressed={isPinned}
                aria-label={copy.hourCellAria(
                  bucket.label,
                  bucket.peakMinuteCount,
                  bucket.runCount,
                )}
                onMouseEnter={() => setHoveredHour(bucket.hour)}
                onMouseLeave={() => setHoveredHour(null)}
                onFocus={() => setHoveredHour(bucket.hour)}
                onBlur={() => setHoveredHour(null)}
                onClick={() => setPinnedHour(bucket.hour)}
                style={{
                  ...SAFE_MOTION_STYLE,
                  appearance: 'none',
                  cursor: 'pointer',
                  textAlign: 'left',
                  padding: '8px 7px 7px',
                  borderRadius: token.borderRadius,
                  background: palette.bg,
                  border: `1px solid ${isActive ? token.colorPrimary : palette.border}`,
                  boxShadow: isActive
                    ? `0 0 0 2px color-mix(in srgb, ${token.colorPrimary} 22%, transparent)`
                    : 'none',
                  transform: isActive ? 'translateY(-1px)' : 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 4,
                    width: '100%',
                  }}
                >
                  <span
                    style={{
                      fontFamily: FONT_STACKS.mono,
                      fontSize: 11,
                      fontWeight: isActive ? 700 : 600,
                      color: token.colorText,
                    }}
                  >
                    {bucket.label}
                  </span>
                  {isPinned ? (
                    <PushpinOutlined
                      style={{ fontSize: 10, color: token.colorPrimary }}
                    />
                  ) : null}
                </div>

                {/* 单分钟并发峰值数字 */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    gap: 2,
                  }}
                >
                  <span
                    style={{
                      fontFamily: FONT_STACKS.mono,
                      fontSize: 14,
                      fontWeight: 700,
                      lineHeight: 1.1,
                      color: level === 0 ? token.colorTextQuaternary : palette.text,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {bucket.peakMinuteCount}
                  </span>
                  <span
                    style={{
                      fontSize: 10,
                      color: token.colorTextTertiary,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {copy.hourCellRuns(bucket.runCount)}
                  </span>
                </div>

                {/* 单元格底部迷你热度进度柱 */}
                <div
                  aria-hidden="true"
                  style={{
                    width: '100%',
                    height: 4,
                    borderRadius: 999,
                    background: `color-mix(in srgb, ${token.colorBorderSecondary} 65%, transparent)`,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${bucket.peakMinuteCount > 0 ? Math.max(16, fillPct) : 0}%`,
                      height: '100%',
                      borderRadius: 999,
                      background: palette.bar,
                    }}
                  />
                </div>
              </button>
            );
          })}
        </div>

        {/* 当前悬停 / 锁定小时的任务样本详情卡 */}
        {activeBucket ? (
          <div
            data-testid="heatmap-hour-detail"
            data-active-hour={activeBucket.hour}
            style={{
              padding: '12px 14px',
              borderRadius: token.borderRadius,
              background: token.colorFillQuaternary,
              border: `1px solid ${heatPalette[activeLevel].border}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <Space size={8} wrap align="center">
                <ClockCircleOutlined style={{ color: token.colorPrimary }} />
                <Text strong style={{ fontFamily: FONT_STACKS.mono, fontSize: 13 }}>
                  {copy.hourDetailTitle(activeBucket.label)}
                </Text>
                <Tag
                  style={{
                    marginInlineEnd: 0,
                    fontSize: 11,
                    background: heatPalette[activeLevel].chipBg,
                    borderColor: heatPalette[activeLevel].border,
                    color: heatPalette[activeLevel].text,
                  }}
                >
                  {copy.heatLevelLabels[activeLevel]}
                </Tag>
                <Tag color={hoveredHour !== null ? 'cyan' : 'blue'} style={{ marginInlineEnd: 0, fontSize: 11 }}>
                  {hoveredHour !== null ? copy.hourDetailHovering : copy.hourDetailPinned}
                </Tag>
              </Space>

              <Space size={12} wrap>
                <Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
                  {copy.hourDetailPeakLabel(activeBucket.peakMinuteCount)}
                </Text>
                <Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
                  {copy.hourDetailRunsLabel(activeBucket.runCount)}
                </Text>
              </Space>
            </div>

            {activeBucket.runCount === 0 && activeSamples.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.hourDetailIdleHint}
              </Text>
            ) : activeSamples.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.hourDetailNoSamples}
              </Text>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.hourDetailSamplesHeading(activeSamples.length)}
                </Text>
                <div
                  data-testid="heatmap-hour-samples"
                  style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}
                >
                  {activeSamples.map((sample) => {
                    const clickable = Boolean(onNavigateTask && sample.taskId);
                    const content = (
                      <span
                        data-testid="heatmap-sample-chip"
                        style={{
                          ...SAFE_MOTION_STYLE,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '4px 10px',
                          borderRadius: token.borderRadiusSM,
                          background: token.colorBgContainer,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          fontSize: 12,
                          color: clickable ? token.colorPrimary : token.colorText,
                          cursor: clickable ? 'pointer' : 'default',
                        }}
                      >
                        <Text
                          strong
                          style={{
                            fontSize: 12,
                            color: clickable ? token.colorPrimary : token.colorText,
                          }}
                        >
                          {sample.label}
                        </Text>
                        {sample.cron ? (
                          <Text
                            code
                            style={{
                              fontSize: 11,
                              fontFamily: FONT_STACKS.mono,
                              margin: 0,
                            }}
                          >
                            {sample.cron}
                          </Text>
                        ) : null}
                        {typeof sample.runCount === 'number' ? (
                          <Text type="secondary" style={{ fontSize: 11, fontFamily: FONT_STACKS.mono }}>
                            ×{sample.runCount}
                          </Text>
                        ) : null}
                      </span>
                    );

                    if (clickable && sample.taskId) {
                      const targetId = sample.taskId;
                      return (
                        <Tooltip key={sample.key} title={copy.openTaskTooltip}>
                          <button
                            type="button"
                            onClick={() => onNavigateTask?.(targetId)}
                            style={{
                              appearance: 'none',
                              background: 'transparent',
                              border: 'none',
                              padding: 0,
                            }}
                          >
                            {content}
                          </button>
                        </Tooltip>
                      );
                    }
                    return <span key={sample.key}>{content}</span>;
                  })}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </section>
    );
  };

  // ── 碰撞热点与一键错峰建议卡 ──
  const renderHotspotsSection = () => {
    return (
      <section
        data-testid="schedule-hotspots-section"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <Space size={8} align="center">
            <WarningOutlined
              style={{
                color:
                  sortedHotspots.length > 0 ? token.colorError : token.colorSuccess,
              }}
            />
            <Text strong style={{ fontSize: 14 }}>
              {copy.hotspotsSectionTitle}
            </Text>
            <Tag
              color={sortedHotspots.length > 0 ? 'volcano' : 'success'}
              style={{ marginInlineEnd: 0, fontSize: 11 }}
            >
              {copy.hotspotsCountTag(sortedHotspots.length)}
            </Tag>
          </Space>
        </div>

        {sortedHotspots.length === 0 ? (
          <div
            data-testid="schedule-hotspots-empty"
            style={{
              padding: '20px 16px',
              borderRadius: token.borderRadiusLG,
              background: `color-mix(in srgb, ${token.colorSuccess} 7%, ${token.colorBgContainer})`,
              border: `1px solid color-mix(in srgb, ${token.colorSuccess} 32%, ${token.colorBorderSecondary})`,
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <CheckCircleOutlined
              style={{ fontSize: 22, color: token.colorSuccess, flexShrink: 0 }}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <Text strong style={{ fontSize: 13 }}>
                {copy.hotspotsHealthyTitle}
              </Text>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.hotspotsHealthyDesc}
              </Text>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {sortedHotspots.map((hotspot, hIdx) => {
              const tier = normalizeSeverityTier(hotspot.severity);
              const tone = severityTone(tier);
              const topOfHour = isTopOfHourSlot(hotspot.minuteLabel);

              return (
                <div
                  key={`${hotspot.minuteLabel}-${hotspot.executorId ?? 'all'}-${hotspot.mutexGroupId ?? 'none'}-${hIdx}`}
                  data-testid="schedule-hotspot-card"
                  data-severity={tier}
                  style={{
                    borderRadius: token.borderRadiusLG,
                    border: `1px solid ${tone.border}`,
                    borderLeft: `4px solid ${tone.accent}`,
                    background: token.colorBgContainer,
                    overflow: 'hidden',
                  }}
                >
                  {/* 热点头部 */}
                  <div
                    style={{
                      padding: '10px 14px',
                      background: tone.tintBg,
                      borderBottom: `1px solid ${token.colorBorderSecondary}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <Space size={8} wrap align="center">
                      <Tag color={tone.tagColor} style={{ marginInlineEnd: 0, fontWeight: 600 }}>
                        {copy.severityLabels[tier]}
                      </Tag>
                      <Space size={4} align="center">
                        <ClockCircleOutlined style={{ color: tone.accent, fontSize: 13 }} />
                        <Text
                          strong
                          style={{
                            fontFamily: FONT_STACKS.mono,
                            fontSize: 14,
                            color: token.colorText,
                          }}
                        >
                          {hotspot.minuteLabel}
                        </Text>
                      </Space>
                      <Tag
                        style={{
                          marginInlineEnd: 0,
                          fontFamily: FONT_STACKS.mono,
                          fontSize: 11,
                          background: token.colorBgContainer,
                          borderColor: tone.border,
                          color: tone.accent,
                        }}
                      >
                        {copy.concurrentBadge(hotspot.concurrentCount)}
                      </Tag>
                    </Space>

                    <Space size={6} wrap>
                      {topOfHour ? (
                        <Tag color="gold" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                          {copy.topOfHourTag}
                        </Tag>
                      ) : null}
                      {hotspot.executorId ? (
                        <Tag
                          icon={<ClusterOutlined />}
                          color="blue"
                          style={{
                            marginInlineEnd: 0,
                            fontSize: 11,
                            fontFamily: FONT_STACKS.mono,
                          }}
                        >
                          {copy.sameExecutorTag(hotspot.executorId)}
                        </Tag>
                      ) : null}
                      {hotspot.mutexGroupId ? (
                        <Tag
                          icon={<LockOutlined />}
                          color="purple"
                          style={{
                            marginInlineEnd: 0,
                            fontSize: 11,
                            fontFamily: FONT_STACKS.mono,
                          }}
                        >
                          {copy.sameMutexTag(hotspot.mutexGroupId)}
                        </Tag>
                      ) : null}
                      <Text type="secondary" style={{ fontSize: 11 }}>
                        {copy.affectedTasksCount(hotspot.affectedTasks.length)}
                      </Text>
                    </Space>
                  </div>

                  {/* 受影响任务与并排 Cron 错峰建议列表 */}
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    {hotspot.affectedTasks.map((task, tIdx) => {
                      const rowCopyKey = `${hIdx}-${task.taskId}-${task.suggestedCron}`;
                      const isCopied = copiedKey === rowCopyKey;
                      const reason = isEn
                        ? task.reasonEn || task.reasonZh
                        : task.reasonZh || task.reasonEn;

                      return (
                        <div
                          key={`${task.taskId}-${tIdx}`}
                          data-testid={`hotspot-task-row-${task.taskId}`}
                          style={{
                            padding: '12px 14px',
                            borderTop:
                              tIdx > 0 ? `1px solid ${token.colorBorderSecondary}` : 'none',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                          }}
                        >
                          {/* 第一行：任务名 + 一键复制建议 Cron 按钮 */}
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              flexWrap: 'wrap',
                              gap: 8,
                            }}
                          >
                            <Space size={8} wrap align="center">
                              {onNavigateTask ? (
                                <Tooltip title={copy.openTaskTooltip}>
                                  <Button
                                    type="link"
                                    size="small"
                                    onClick={() => onNavigateTask(task.taskId)}
                                    style={{ padding: 0, height: 'auto', fontWeight: 600 }}
                                  >
                                    {task.taskName}
                                  </Button>
                                </Tooltip>
                              ) : (
                                <Text strong style={{ fontSize: 13 }}>
                                  {task.taskName}
                                </Text>
                              )}
                              <Text
                                type="secondary"
                                style={{
                                  fontFamily: FONT_STACKS.mono,
                                  fontSize: 11,
                                }}
                              >
                                {task.taskId}
                              </Text>
                            </Space>

                            <Button
                              size="small"
                              type={isCopied ? 'default' : 'primary'}
                              ghost={!isCopied}
                              icon={
                                isCopied ? (
                                  <CheckOutlined style={{ color: token.colorSuccess }} />
                                ) : (
                                  <CopyOutlined />
                                )
                              }
                              onClick={() =>
                                void handleCopySuggestedCron(rowCopyKey, task.suggestedCron)
                              }
                              data-testid={`copy-suggested-cron-${task.taskId}`}
                            >
                              {isCopied ? copy.copiedCronBtn : copy.copyCronBtn}
                            </Button>
                          </div>

                          {/* 第二行：并排展示 当前 Cron -> 建议错峰 Cron */}
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
                              alignItems: 'center',
                              gap: 10,
                            }}
                          >
                            <div
                              data-testid={`current-cron-${task.taskId}`}
                              style={{
                                padding: '7px 10px',
                                borderRadius: token.borderRadiusSM,
                                background: `color-mix(in srgb, ${token.colorError} 6%, ${token.colorFillQuaternary})`,
                                border: `1px solid color-mix(in srgb, ${token.colorError} 24%, ${token.colorBorderSecondary})`,
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 2,
                                minWidth: 0,
                              }}
                            >
                              <Text type="secondary" style={{ fontSize: 11 }}>
                                {copy.currentCronLabel}
                              </Text>
                              <Text
                                style={{
                                  fontFamily: FONT_STACKS.mono,
                                  fontSize: 13,
                                  fontWeight: 600,
                                  color: token.colorText,
                                  wordBreak: 'break-all',
                                }}
                              >
                                {task.currentCron}
                              </Text>
                            </div>

                            <ArrowRightOutlined
                              aria-hidden="true"
                              style={{ color: token.colorSuccess, fontSize: 14 }}
                            />

                            <div
                              data-testid={`suggested-cron-${task.taskId}`}
                              style={{
                                padding: '7px 10px',
                                borderRadius: token.borderRadiusSM,
                                background: `color-mix(in srgb, ${token.colorSuccess} 11%, ${token.colorBgContainer})`,
                                border: `1px solid color-mix(in srgb, ${token.colorSuccess} 40%, ${token.colorBorderSecondary})`,
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 2,
                                minWidth: 0,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 11,
                                  color: token.colorSuccessText,
                                }}
                              >
                                {copy.suggestedCronLabel}
                              </Text>
                              <Text
                                strong
                                style={{
                                  fontFamily: FONT_STACKS.mono,
                                  fontSize: 13,
                                  color: token.colorSuccessText,
                                  wordBreak: 'break-all',
                                }}
                              >
                                {task.suggestedCron}
                              </Text>
                            </div>
                          </div>

                          {/* 第三行：中英自适应错峰理由 */}
                          {reason ? (
                            <Text
                              type="secondary"
                              data-testid={`stagger-reason-${task.taskId}`}
                              style={{ fontSize: 12, lineHeight: 1.5 }}
                            >
                              {reason}
                            </Text>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  };

  const hasZeroTasks =
    data !== null &&
    data.totalScheduledTasks === 0 &&
    data.totalProjectedRuns === 0 &&
    data.hotspots.length === 0;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={960}
      destroyOnHidden
      data-testid="schedule-heatmap-drawer"
      title={
        <Space size={8} wrap align="center">
          <FireOutlined style={{ color: token.colorWarning }} />
          <span>{copy.drawerTitle}</span>
          <Tag color="blue" style={{ marginInlineEnd: 0, fontWeight: 400, fontSize: 11 }}>
            {copy.drawerSubtitle(effectiveHours)}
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
            data-testid="refresh-heatmap-btn"
          >
            {copy.refreshBtn}
          </Button>
        </Space>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* 顶部推演窗口与执行器筛选条 */}
        <div
          data-testid="schedule-heatmap-controls"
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
              value={windowHours}
              options={WINDOW_HOUR_OPTIONS.map((h) => ({
                label: `${h}h`,
                value: h,
              }))}
              onChange={(val) => setWindowHours(Number(val))}
              data-testid="heatmap-window-segmented"
            />
            {appliedExecutorId ? (
              <Tag
                closable
                color="blue"
                style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono, fontSize: 11 }}
                onClose={() => {
                  setExecutorInput('');
                  setAppliedExecutorId('');
                }}
                data-testid="active-executor-filter-tag"
              >
                {copy.executorActiveTag(appliedExecutorId)}
              </Tag>
            ) : null}
          </Space>

          <Space size={6} style={{ flex: '1 1 260px', justifyContent: 'flex-end' }}>
            <Input
              size="small"
              allowClear
              prefix={<FilterOutlined style={{ color: token.colorTextQuaternary }} />}
              value={executorInput}
              onChange={(e) => {
                const next = e.target.value;
                setExecutorInput(next);
                if (next === '' && appliedExecutorId !== '') {
                  setAppliedExecutorId('');
                }
              }}
              onPressEnter={handleApplyExecutorFilter}
              placeholder={copy.executorPlaceholder}
              aria-label={copy.executorAriaLabel}
              style={{ maxWidth: 260, fontFamily: FONT_STACKS.mono }}
              data-testid="executor-filter-input"
            />
            <Button
              size="small"
              onClick={handleApplyExecutorFilter}
              data-testid="apply-executor-filter-btn"
            >
              {copy.applyFilterBtn}
            </Button>
          </Space>
        </div>

        {/* 主体渲染：加载态 / 错误态 / 空态 / 正常热力图与建议卡 */}
        {loading && !data ? (
          <div data-testid="schedule-heatmap-loading" style={{ padding: '8px 4px' }}>
            <Skeleton active paragraph={{ rows: 2 }} />
            <Skeleton active paragraph={{ rows: 5 }} style={{ marginTop: 16 }} />
            <Skeleton active paragraph={{ rows: 4 }} style={{ marginTop: 16 }} />
          </div>
        ) : errorMsg ? (
          <Alert
            type="error"
            showIcon
            data-testid="schedule-heatmap-error"
            title={copy.loadErrorTitle}
            description={errorMsg}
            action={
              <Button size="small" onClick={handleRefresh} data-testid="retry-heatmap-btn">
                {copy.retryBtn}
              </Button>
            }
          />
        ) : data && hasZeroTasks ? (
          <Empty
            data-testid="schedule-heatmap-empty"
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <Space orientation="vertical" size={4}>
                <Text strong>{copy.emptyScheduledTitle}</Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.emptyScheduledDesc}
                </Text>
              </Space>
            }
          />
        ) : data ? (
          <>
            {data.unparseableTasksCount > 0 ? (
              <Alert
                type="warning"
                showIcon
                data-testid="unparseable-tasks-alert"
                title={copy.unparseableTitle(data.unparseableTasksCount)}
                description={copy.unparseableDesc}
              />
            ) : null}
            {renderKpiCards(data)}
            {renderHeatmapSection()}
            {renderHotspotsSection()}
          </>
        ) : null}
      </div>
    </Drawer>
  );
}

export default ScheduleHeatmapDrawer;
