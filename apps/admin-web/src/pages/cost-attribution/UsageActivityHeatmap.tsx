/**
 * 12-week (84-day) GitHub-style utilization activity heatmap for CostAttributionPage.
 *
 * Pure `buildHeatmapGrid(dailyPoints, weeks = 12)` maps daily utilization points
 * into 5 accessible color intensity tiers (`--acf-*` light/dark tokens) with full
 * keyboard grid navigation, rich date/sessions/tokens/cost/topModel inspector
 * tooltip, and weekly summary header.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { CalendarOutlined, FireOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { groupDigits } from '../../utils/number-format';
import { formatDateTime } from '../../utils/timeFormat';
import '../../components/markdown/ux-polish-wave57.css';
import './usage-activity-heatmap.css';

export type HeatmapTier = 0 | 1 | 2 | 3 | 4;
export type HeatmapMetricMode = 'costUsd' | 'tokens' | 'sessions';

export interface DailyUsagePoint {
  /** Calendar date 'YYYY-MM-DD' (or ISO timestamp normalized to UTC date) */
  date: string;
  sessions: number;
  tokens: number;
  costUsd: number;
  topModel?: string | null;
}

export interface HeatmapCell {
  /** Normalized UTC calendar date 'YYYY-MM-DD' */
  date: string;
  /** UTC weekday: 0 = Sunday .. 6 = Saturday */
  dayOfWeek: number;
  /** Column index 0 .. weeks - 1 */
  weekIndex: number;
  /** Row index inside week column 0 .. 6 */
  rowIndex: number;
  /** Chronological index 0 .. weeks * 7 - 1 */
  dayIndex: number;
  sessions: number;
  tokens: number;
  costUsd: number;
  topModel?: string;
  /** 0 (idle) .. 4 (peak) accessible color intensity tier */
  tier: HeatmapTier;
  hasActivity: boolean;
}

export interface HeatmapMonthMarker {
  weekIndex: number;
  monthIndex: number; // 0 .. 11
  year: number;
}

export interface HeatmapWeeklySummary {
  totalDays: number;
  activeDays: number;
  totalSessions: number;
  totalTokens: number;
  totalCostUsd: number;
  avgWeeklySessions: number;
  avgWeeklyTokens: number;
  avgWeeklyCostUsd: number;
  currentStreakDays: number;
  longestStreakDays: number;
  peakDay: HeatmapCell | null;
  windowStart: string;
  windowEnd: string;
}

export interface HeatmapGrid {
  weeks: number;
  /** Column-major week arrays: columns[weekIndex] contains 7 chronological days */
  columns: HeatmapCell[][];
  /** Row weekday indices (length 7, values 0..6 matching Sun..Sat) */
  rowWeekdays: number[];
  /** Flat chronological list of weeks * 7 cells (84 by default) */
  cells: HeatmapCell[];
  monthMarkers: HeatmapMonthMarker[];
  summary: HeatmapWeeklySummary;
  metric: HeatmapMetricMode;
  thresholds: [number, number, number, number];
}

export interface BuildHeatmapGridOptions {
  /** Anchor end date ('YYYY-MM-DD' or Date); defaults to latest valid point or today UTC */
  endDate?: string | Date;
  /** Metric used to compute 5-tier intensity; auto-selects non-zero metric if omitted */
  metric?: HeatmapMetricMode;
}

const MS_PER_DAY = 86_400_000;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})/;

function normalizeUtcDateKey(input: string | Date | undefined): string | null {
  if (!input) return null;
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return null;
    const y = input.getUTCFullYear();
    const m = String(input.getUTCMonth() + 1).padStart(2, '0');
    const d = String(input.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const trimmed = String(input).trim();
  const match = DATE_ONLY_RE.exec(trimmed);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() === year &&
      check.getUTCMonth() === month - 1 &&
      check.getUTCDate() === day
    ) {
      return `${match[1]}-${match[2]}-${match[3]}`;
    }
    return null;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const y = parsed.getUTCFullYear();
  const m = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  const d = String(parsed.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function dateKeyToUtcMs(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function utcMsToDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function sanitizeNonNegative(val: number): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

function metricValueOf(
  entry: { sessions: number; tokens: number; costUsd: number },
  metric: HeatmapMetricMode,
): number {
  return entry[metric];
}

function resolveTier(
  value: number,
  thresholds: [number, number, number, number],
): HeatmapTier {
  if (value <= 0) return 0;
  const [t1, t2, t3] = thresholds;
  if (value <= t1) return 1;
  if (value <= t2) return 2;
  if (value <= t3) return 3;
  return 4;
}

/**
 * Pure builder mapping daily usage points into a 12-week (84-day) column-major
 * heatmap grid with 5 accessible intensity tiers (0..4) and weekly summary stats.
 */
export function buildHeatmapGrid(
  dailyPoints: readonly DailyUsagePoint[],
  weeks = 12,
  options?: BuildHeatmapGridOptions,
): HeatmapGrid {
  const clampedWeeks = Math.max(
    1,
    Math.min(52, Number.isFinite(weeks) ? Math.floor(weeks) : 12),
  );
  const totalDays = clampedWeeks * 7;

  // Aggregate duplicate dates safely
  const byDate = new Map<
    string,
    {
      sessions: number;
      tokens: number;
      costUsd: number;
      topModel?: string;
      topModelWeight: number;
    }
  >();

  let latestPointKey: string | null = null;
  for (const pt of dailyPoints) {
    if (!pt) continue;
    const key = normalizeUtcDateKey(pt.date);
    if (!key) continue;
    if (!latestPointKey || key > latestPointKey) latestPointKey = key;

    const sessions = sanitizeNonNegative(pt.sessions);
    const tokens = sanitizeNonNegative(pt.tokens);
    const costUsd = sanitizeNonNegative(pt.costUsd);
    const model =
      typeof pt.topModel === 'string' && pt.topModel.trim()
        ? pt.topModel.trim()
        : undefined;
    const weight = tokens > 0 ? tokens : costUsd > 0 ? costUsd * 1_000_000 : sessions;

    const existing = byDate.get(key);
    if (existing) {
      existing.sessions += sessions;
      existing.tokens += tokens;
      existing.costUsd += costUsd;
      if (model && (!existing.topModel || weight >= existing.topModelWeight)) {
        existing.topModel = model;
        existing.topModelWeight = weight;
      }
    } else {
      byDate.set(key, {
        sessions,
        tokens,
        costUsd,
        topModel: model,
        topModelWeight: weight,
      });
    }
  }

  const anchorEndKey =
    normalizeUtcDateKey(options?.endDate) ??
    latestPointKey ??
    normalizeUtcDateKey(new Date())!;
  const endMs = dateKeyToUtcMs(anchorEndKey);
  const startMs = endMs - (totalDays - 1) * MS_PER_DAY;

  const rawDays: Array<{
    date: string;
    dayOfWeek: number;
    weekIndex: number;
    rowIndex: number;
    dayIndex: number;
    sessions: number;
    tokens: number;
    costUsd: number;
    topModel?: string;
    hasActivity: boolean;
  }> = [];

  let anyTokens = false;
  let anyCost = false;

  for (let i = 0; i < totalDays; i += 1) {
    const ms = startMs + i * MS_PER_DAY;
    const date = utcMsToDateKey(ms);
    const dayOfWeek = new Date(ms).getUTCDay();
    const weekIndex = Math.floor(i / 7);
    const rowIndex = i % 7;
    const agg = byDate.get(date);
    const sessions = agg?.sessions ?? 0;
    const tokens = agg?.tokens ?? 0;
    const costUsd = agg?.costUsd ?? 0;
    if (tokens > 0) anyTokens = true;
    if (costUsd > 0) anyCost = true;
    rawDays.push({
      date,
      dayOfWeek,
      weekIndex,
      rowIndex,
      dayIndex: i,
      sessions,
      tokens,
      costUsd,
      ...(agg?.topModel ? { topModel: agg.topModel } : {}),
      hasActivity: sessions > 0 || tokens > 0 || costUsd > 0,
    });
  }

  const metric: HeatmapMetricMode =
    options?.metric ?? (anyTokens ? 'tokens' : anyCost ? 'costUsd' : 'sessions');

  const positives = rawDays
    .map((d) => metricValueOf(d, metric))
    .filter((v) => v > 0)
    .sort((a, b) => a - b);

  let thresholds: [number, number, number, number] = [0, 0, 0, 0];
  if (positives.length > 0) {
    const maxPos = positives[positives.length - 1];
    if (positives.length >= 4) {
      const q1 = positives[Math.floor((positives.length - 1) * 0.25)];
      const q2 = positives[Math.floor((positives.length - 1) * 0.5)];
      const q3 = positives[Math.floor((positives.length - 1) * 0.75)];
      if (q1 < q2 && q2 < q3) {
        thresholds = [q1, q2, q3, maxPos];
      } else {
        thresholds = [maxPos * 0.25, maxPos * 0.5, maxPos * 0.75, maxPos];
      }
    } else {
      thresholds = [maxPos * 0.25, maxPos * 0.5, maxPos * 0.75, maxPos];
    }
  }

  const columns: HeatmapCell[][] = Array.from({ length: clampedWeeks }, () => []);
  const cells: HeatmapCell[] = [];
  let activeDays = 0;
  let totalSessions = 0;
  let totalTokens = 0;
  let totalCostUsd = 0;
  let longestStreakDays = 0;
  let runningStreak = 0;
  let peakDay: HeatmapCell | null = null;
  let peakVal = -1;

  for (const day of rawDays) {
    const val = metricValueOf(day, metric);
    const tier: HeatmapTier =
      val > 0
        ? resolveTier(val, thresholds)
        : day.hasActivity
          ? 1
          : 0;
    const cell: HeatmapCell = {
      ...day,
      tier,
    };
    cells.push(cell);
    columns[day.weekIndex].push(cell);

    totalSessions += day.sessions;
    totalTokens += day.tokens;
    totalCostUsd += day.costUsd;

    if (day.hasActivity) {
      activeDays += 1;
      runningStreak += 1;
      if (runningStreak > longestStreakDays) longestStreakDays = runningStreak;
    } else {
      runningStreak = 0;
    }

    if (day.hasActivity && val > peakVal) {
      peakVal = val;
      peakDay = cell;
    }
  }

  // Current streak counts backwards from windowEnd
  let currentStreakDays = 0;
  for (let i = cells.length - 1; i >= 0; i -= 1) {
    if (cells[i].hasActivity) currentStreakDays += 1;
    else break;
  }

  // Month markers aligned to the first week column where each month begins
  const monthMarkers: HeatmapMonthMarker[] = [];
  let lastMonthKey = '';
  for (let w = 0; w < clampedWeeks; w += 1) {
    const col = columns[w];
    const first = col[0];
    if (!first) continue;
    const monthStartCell =
      col.find((c) => c.date.endsWith('-01')) ?? (w === 0 ? first : undefined);
    if (!monthStartCell) continue;
    const [yrStr, moStr] = monthStartCell.date.split('-');
    const mk = `${yrStr}-${moStr}`;
    if (mk === lastMonthKey) continue;
    lastMonthKey = mk;
    monthMarkers.push({
      weekIndex: w,
      monthIndex: Number(moStr) - 1,
      year: Number(yrStr),
    });
  }

  const rowWeekdays = Array.from(
    { length: 7 },
    (_, r) => columns[0]?.[r]?.dayOfWeek ?? r,
  );

  return {
    weeks: clampedWeeks,
    columns,
    rowWeekdays,
    cells,
    monthMarkers,
    summary: {
      totalDays,
      activeDays,
      totalSessions,
      totalTokens,
      totalCostUsd,
      avgWeeklySessions: totalSessions / clampedWeeks,
      avgWeeklyTokens: totalTokens / clampedWeeks,
      avgWeeklyCostUsd: totalCostUsd / clampedWeeks,
      currentStreakDays,
      longestStreakDays,
      peakDay,
      windowStart: cells[0]?.date ?? anchorEndKey,
      windowEnd: cells[cells.length - 1]?.date ?? anchorEndKey,
    },
    metric,
    thresholds,
  };
}

function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 10_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return groupDigits(Math.round(tokens));
}

function formatUsd(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return '$0.00';
  if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`;
  if (costUsd < 1000) return `$${costUsd.toFixed(2)}`;
  const [whole, frac] = costUsd.toFixed(2).split('.');
  return `$${groupDigits(Number(whole))}.${frac}`;
}

function formatRate(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0';
  if (val >= 100) return groupDigits(Math.round(val));
  return val.toFixed(1).replace(/\.0$/, '');
}

interface HeatmapCopy {
  title: (weeks: number) => string;
  windowRange: (start: string, end: string) => string;
  updatedLabel: (ts: string) => string;
  metricLabels: Record<HeatmapMetricMode, string>;
  kpiActiveDays: string;
  kpiActiveSub: (streak: number, longest: number) => string;
  kpiWeeklySessions: string;
  kpiTotalSessions: (n: string) => string;
  kpiWeeklyTokens: string;
  kpiTotalTokens: (n: string) => string;
  kpiWeeklyCost: string;
  kpiTotalCost: (n: string) => string;
  gridAria: (weeks: number, days: number) => string;
  legendLess: string;
  legendMore: string;
  tierLabels: Record<HeatmapTier, string>;
  sessionsLabel: string;
  tokensLabel: string;
  costLabel: string;
  topModelLabel: string;
  idleHint: string;
  hoverHint: string;
  months: readonly string[];
  weekdays: readonly string[];
  cellAria: (
    date: string,
    tier: string,
    sessions: string,
    tokens: string,
    cost: string,
    topModel?: string,
  ) => string;
}

const EN_COPY: HeatmapCopy = {
  title: (weeks) => `${weeks}-Week Usage Activity`,
  windowRange: (start, end) => `${start} to ${end}`,
  updatedLabel: (ts) => `Updated ${ts}`,
  metricLabels: {
    costUsd: 'Spend',
    tokens: 'Tokens',
    sessions: 'Sessions',
  },
  kpiActiveDays: 'Active Days',
  kpiActiveSub: (streak, longest) => `Streak ${streak}d · Best ${longest}d`,
  kpiWeeklySessions: 'Sessions / Week',
  kpiTotalSessions: (n) => `${n} total`,
  kpiWeeklyTokens: 'Tokens / Week',
  kpiTotalTokens: (n) => `${n} total`,
  kpiWeeklyCost: 'Spend / Week',
  kpiTotalCost: (n) => `${n} total`,
  gridAria: (weeks, days) => `${weeks}-week (${days}-day) utilization heatmap`,
  legendLess: 'Less',
  legendMore: 'More',
  tierLabels: {
    0: 'Idle',
    1: 'Low',
    2: 'Moderate',
    3: 'High',
    4: 'Peak',
  },
  sessionsLabel: 'Sessions',
  tokensLabel: 'Tokens',
  costLabel: 'Cost',
  topModelLabel: 'Top model',
  idleHint: 'No recorded usage on this day',
  hoverHint: 'Hover or use arrow keys on any day cell to inspect details',
  months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  cellAria: (date, tier, sessions, tokens, cost, topModel) =>
    `${date} (${tier}): ${sessions} sessions, ${tokens} tokens, ${cost}${topModel ? `, top model ${topModel}` : ''}`,
};

const ZH_COPY: HeatmapCopy = {
  title: (weeks) => `近 ${weeks} 周用量活跃热力图`,
  windowRange: (start, end) => `${start} 至 ${end}`,
  updatedLabel: (ts) => `更新于 ${ts}`,
  metricLabels: {
    costUsd: '费用',
    tokens: 'Tokens',
    sessions: '会话',
  },
  kpiActiveDays: '活跃天数',
  kpiActiveSub: (streak, longest) => `连续 ${streak} 天 · 最长 ${longest} 天`,
  kpiWeeklySessions: '周均会话',
  kpiTotalSessions: (n) => `累计 ${n} 次`,
  kpiWeeklyTokens: '周均 Tokens',
  kpiTotalTokens: (n) => `累计 ${n}`,
  kpiWeeklyCost: '周均费用',
  kpiTotalCost: (n) => `累计 ${n}`,
  gridAria: (weeks, days) => `近 ${weeks} 周（${days} 天）用量活跃热力图`,
  legendLess: '少',
  legendMore: '多',
  tierLabels: {
    0: '空闲',
    1: '偏低',
    2: '适中',
    3: '较高',
    4: '峰值',
  },
  sessionsLabel: '会话',
  tokensLabel: 'Tokens',
  costLabel: '费用',
  topModelLabel: '主力模型',
  idleHint: '当日无用量记录',
  hoverHint: '悬停或使用方向键聚焦任意日期格子查看明细',
  months: ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
  weekdays: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
  cellAria: (date, tier, sessions, tokens, cost, topModel) =>
    `${date}（${tier}）：${sessions} 次会话，${tokens} Tokens，${cost}${topModel ? `，主力模型 ${topModel}` : ''}`,
};

export interface UsageActivityHeatmapProps {
  dailyPoints: readonly DailyUsagePoint[];
  /** Number of weeks to display (default 12 = 84 days) */
  weeks?: number;
  /** Optional explicit end date anchor ('YYYY-MM-DD' or Date) */
  endDate?: string | Date;
  /** Default intensity metric (defaults to 'costUsd' | 'tokens' | 'sessions') */
  defaultMetric?: HeatmapMetricMode;
  /** Optional ISO timestamp of last data refresh (formatted via utils/timeFormat) */
  updatedAt?: string | null;
  onSelectDay?: (cell: HeatmapCell) => void;
  /** Optional explicit locale override */
  locale?: 'zh' | 'en';
  className?: string;
}

interface HeatmapSummaryTilesProps {
  summary: HeatmapWeeklySummary;
  copy: HeatmapCopy;
}

function HeatmapSummaryTiles({ summary, copy }: HeatmapSummaryTilesProps) {
  return (
    <div className="acf-w57-heatmap-kpis" data-testid="usage-heatmap-summary">
      <div className="acf-w57-kpi-tile">
        <span className="acf-w57-kpi-label">{copy.kpiActiveDays}</span>
        <span className="acf-w57-kpi-value" data-testid="usage-heatmap-active-days">
          {summary.activeDays} / {summary.totalDays}
        </span>
        <span className="acf-w57-kpi-sub">
          <FireOutlined style={{ marginInlineEnd: 3 }} aria-hidden="true" />
          {copy.kpiActiveSub(
            summary.currentStreakDays,
            summary.longestStreakDays,
          )}
        </span>
      </div>

      <div className="acf-w57-kpi-tile">
        <span className="acf-w57-kpi-label">{copy.kpiWeeklySessions}</span>
        <span className="acf-w57-kpi-value">
          {formatRate(summary.avgWeeklySessions)}
        </span>
        <span className="acf-w57-kpi-sub">
          {copy.kpiTotalSessions(groupDigits(summary.totalSessions))}
        </span>
      </div>

      <div className="acf-w57-kpi-tile">
        <span className="acf-w57-kpi-label">{copy.kpiWeeklyTokens}</span>
        <span className="acf-w57-kpi-value">
          {formatCompactTokens(summary.avgWeeklyTokens)}
        </span>
        <span className="acf-w57-kpi-sub">
          {copy.kpiTotalTokens(formatCompactTokens(summary.totalTokens))}
        </span>
      </div>

      <div className="acf-w57-kpi-tile">
        <span className="acf-w57-kpi-label">{copy.kpiWeeklyCost}</span>
        <span className="acf-w57-kpi-value">
          {formatUsd(summary.avgWeeklyCostUsd)}
        </span>
        <span className="acf-w57-kpi-sub">
          {copy.kpiTotalCost(formatUsd(summary.totalCostUsd))}
        </span>
      </div>
    </div>
  );
}

export default function UsageActivityHeatmap({
  dailyPoints,
  weeks = 12,
  endDate,
  defaultMetric = 'costUsd',
  updatedAt,
  onSelectDay,
  locale,
  className,
}: UsageActivityHeatmapProps) {
  const { i18n } = useTranslation();
  const isEn = locale ? locale === 'en' : i18n.language.toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const [metric, setMetric] = useState<HeatmapMetricMode>(defaultMetric);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [pinnedIndex, setPinnedIndex] = useState<number | null>(null);

  const cellRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const grid = useMemo(
    () => buildHeatmapGrid(dailyPoints, weeks, { endDate, metric }),
    [dailyPoints, weeks, endDate, metric],
  );

  const monthByWeek = useMemo(() => {
    const map = new Map<number, string>();
    for (const marker of grid.monthMarkers) {
      map.set(marker.weekIndex, copy.months[marker.monthIndex] ?? '');
    }
    return map;
  }, [grid.monthMarkers, copy.months]);

  const activeIndex = hoveredIndex ?? pinnedIndex ?? grid.summary.peakDay?.dayIndex ?? null;
  const activeCell =
    activeIndex !== null && activeIndex >= 0 && activeIndex < grid.cells.length
      ? grid.cells[activeIndex]
      : null;

  const handleCellKeyDown = useCallback(
    (dayIndex: number, event: KeyboardEvent<HTMLButtonElement>) => {
      const maxIdx = grid.cells.length - 1;
      let nextIdx: number | null = null;
      if (event.key === 'ArrowDown') nextIdx = Math.min(maxIdx, dayIndex + 1);
      else if (event.key === 'ArrowUp') nextIdx = Math.max(0, dayIndex - 1);
      else if (event.key === 'ArrowRight') nextIdx = Math.min(maxIdx, dayIndex + 7);
      else if (event.key === 'ArrowLeft') nextIdx = Math.max(0, dayIndex - 7);
      else if (event.key === 'Home') nextIdx = 0;
      else if (event.key === 'End') nextIdx = maxIdx;

      if (nextIdx !== null && nextIdx !== dayIndex) {
        event.preventDefault();
        setHoveredIndex(nextIdx);
        cellRefs.current[nextIdx]?.focus();
      }
    },
    [grid.cells.length],
  );

  const handleCellClick = useCallback(
    (cell: HeatmapCell) => {
      setPinnedIndex((prev) => (prev === cell.dayIndex ? null : cell.dayIndex));
      onSelectDay?.(cell);
    },
    [onSelectDay],
  );

  const formattedUpdatedAt = updatedAt ? formatDateTime(updatedAt) : null;

  return (
    <section
      className={`acf-w57-heatmap-card acf-cost-heatmap-card${className ? ` ${className}` : ''}`}
      data-testid="usage-activity-heatmap"
      data-metric={grid.metric}
      aria-label={copy.gridAria(grid.weeks, grid.summary.totalDays)}
    >
      {/* Weekly summary header */}
      <div className="acf-w57-heatmap-header">
        <div className="acf-w57-heatmap-heading">
          <h3 className="acf-w57-heatmap-title">
            <CalendarOutlined
              style={{ marginInlineEnd: 6, color: 'var(--acf-color-primary)' }}
              aria-hidden="true"
            />
            {copy.title(grid.weeks)}
          </h3>
          <span className="acf-w57-heatmap-subtitle" data-testid="usage-heatmap-range">
            {copy.windowRange(grid.summary.windowStart, grid.summary.windowEnd)}
            {formattedUpdatedAt && formattedUpdatedAt !== '—'
              ? ` · ${copy.updatedLabel(formattedUpdatedAt)}`
              : ''}
          </span>
        </div>

        <div
          className="acf-w57-segmented"
          role="group"
          data-testid="usage-heatmap-metric-switch"
        >
          {(['costUsd', 'tokens', 'sessions'] as const).map((m) => (
            <button
              key={m}
              type="button"
              className="acf-w57-segmented-btn"
              aria-pressed={metric === m}
              data-testid={`usage-heatmap-metric-${m}`}
              onClick={() => setMetric(m)}
            >
              {copy.metricLabels[m]}
            </button>
          ))}
        </div>
      </div>

      {/* Balanced 2-column body: 12-week interactive heatmap + 2x2 weekly KPI tiles */}
      <div className="acf-cost-heatmap-body">
        <div className="acf-cost-heatmap-grid-panel">
          <div className="acf-w57-heatmap-scroll">
            <div className="acf-w57-heatmap-matrix">
              <div
                className="acf-w57-heatmap-months"
                style={{
                  gridTemplateColumns: `repeat(${grid.weeks}, 20px)`,
                }}
                aria-hidden="true"
              >
                {Array.from({ length: grid.weeks }, (_, w) => (
                  <span key={w} className="acf-w57-heatmap-month-label">
                    {monthByWeek.get(w) ?? ''}
                  </span>
                ))}
              </div>

              <div className="acf-w57-heatmap-weekdays" aria-hidden="true">
                {grid.rowWeekdays.map((dow, rowIdx) => (
                  <span key={rowIdx} className="acf-w57-heatmap-weekday">
                    {rowIdx % 2 === 1 ? copy.weekdays[dow] : ''}
                  </span>
                ))}
              </div>

              <div
                className="acf-w57-heatmap-grid"
                role="grid"
                aria-label={copy.gridAria(grid.weeks, grid.summary.totalDays)}
                style={{
                  gridTemplateColumns: `repeat(${grid.weeks}, 20px)`,
                }}
                onMouseLeave={() => setHoveredIndex(null)}
              >
                {grid.columns.map((weekCells, weekIdx) => (
                  <div
                    key={weekIdx}
                    className="acf-w57-heatmap-week"
                    role="row"
                  >
                    {weekCells.map((cell) => {
                      const isPinned = pinnedIndex === cell.dayIndex;
                      const isActive = activeIndex === cell.dayIndex;
                      const ariaLabel = copy.cellAria(
                        cell.date,
                        copy.tierLabels[cell.tier],
                        groupDigits(cell.sessions),
                        formatCompactTokens(cell.tokens),
                        formatUsd(cell.costUsd),
                        cell.topModel,
                      );

                      return (
                        // 热力图格 20×20：不能放大（会破坏 25px 网格 pitch）。
                        // 按 WCAG 2.5.8 Spacing 例外声明紧凑目标：格间 5px gap、
                        // 相邻中心距 25px ≥ 24px，24px 直径的点击圆互不相交。
                        <button
                          key={cell.date}
                          ref={(el) => {
                            cellRefs.current[cell.dayIndex] = el;
                          }}
                          type="button"
                          role="gridcell"
                          className="acf-w57-heat-cell"
                          data-audit-target="compact"
                          data-testid={`usage-heatmap-cell-${cell.date}`}
                          data-date={cell.date}
                          data-tier={cell.tier}
                          data-selected={isActive ? 'true' : 'false'}
                          aria-label={ariaLabel}
                          aria-pressed={isPinned}
                          onMouseEnter={() => setHoveredIndex(cell.dayIndex)}
                          onFocus={() => setHoveredIndex(cell.dayIndex)}
                          onClick={() => handleCellClick(cell)}
                          onKeyDown={(e) => handleCellKeyDown(cell.dayIndex, e)}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Weekly KPI summary tiles (2x2 balanced grid) */}
        <HeatmapSummaryTiles summary={grid.summary} copy={copy} />
      </div>

      {/* Live tooltip inspector bar + 5-tier legend */}
      <div className="acf-w57-heatmap-footer">
        <div
          className="acf-w57-heatmap-inspector"
          role="tooltip"
          aria-live="polite"
          data-testid="usage-heatmap-tooltip"
        >
          {activeCell ? (
            <>
              <span className="acf-w57-heatmap-inspector-date">
                {activeCell.date} ({copy.weekdays[activeCell.dayOfWeek]})
              </span>
              {activeCell.hasActivity ? (
                <>
                  <span className="acf-w57-heatmap-metric">
                    <span>{copy.sessionsLabel}</span>
                    <strong>{groupDigits(activeCell.sessions)}</strong>
                  </span>
                  <span className="acf-w57-heatmap-metric">
                    <span>{copy.tokensLabel}</span>
                    <strong>{formatCompactTokens(activeCell.tokens)}</strong>
                  </span>
                  <span className="acf-w57-heatmap-metric">
                    <span>{copy.costLabel}</span>
                    <strong>{formatUsd(activeCell.costUsd)}</strong>
                  </span>
                  {activeCell.topModel && (
                    <span className="acf-w57-heatmap-metric">
                      <span>{copy.topModelLabel}</span>
                      <span
                        className="acf-w57-model-chip"
                        data-testid="usage-heatmap-top-model"
                      >
                        {activeCell.topModel}
                      </span>
                    </span>
                  )}
                </>
              ) : (
                <span>{copy.idleHint}</span>
              )}
            </>
          ) : (
            <span>{copy.hoverHint}</span>
          )}
        </div>

        <div
          className="acf-w57-heatmap-legend"
          aria-label={`${copy.legendLess} - ${copy.legendMore}`}
          data-testid="usage-heatmap-legend"
        >
          <span>{copy.legendLess}</span>
          {([0, 1, 2, 3, 4] as const).map((tier) => (
            <span
              key={tier}
              className="acf-w57-legend-swatch"
              data-tier={tier}
              title={copy.tierLabels[tier]}
            />
          ))}
          <span>{copy.legendMore}</span>
        </div>
      </div>
    </section>
  );
}
