/**
 * Cron Governance Drawer types, constants, and pure helpers.
 *
 * Mirrors BE-10 (`apps/admin-api/src/modules/scheduler/cron-governance/**`,
 * controller `@Controller("scheduler/cron-governance")`).
 *
 * All interfaces and type aliases live here and are re-exported strictly via
 * `export type` from `apps/admin-web/src/api/cronGovernance.ts` so that
 * `scripts/check-web-type-drift.mjs` stays at 0.
 */

export type BiFn = (zh: string, en: string) => string;

export const PEAK_CLUSTER_CATEGORIES = [
  'top_of_hour',
  'half_hour',
  'other_minute',
] as const;
export type PeakClusterCategory = (typeof PEAK_CLUSTER_CATEGORIES)[number];

export const CRON_GOVERNANCE_JOB_SOURCES = [
  'task',
  'personal_automation',
] as const;
export type CronGovernanceJobSource =
  (typeof CRON_GOVERNANCE_JOB_SOURCES)[number];

export const QUIET_HOURS_OVERFLOW_POLICIES = [
  'skip',
  'defer_to_next_open',
] as const;
export type QuietHoursOverflowPolicy =
  (typeof QUIET_HOURS_OVERFLOW_POLICIES)[number];

export const CRON_STAGGER_MIN_SEC = 0;
export const CRON_STAGGER_MAX_SEC = 3_600;
export const CRON_STAGGER_PRESET_SECS = [0, 30, 60, 180, 300, 600] as const;
export const CRON_SIMULATE_MIN_COUNT = 1;
export const CRON_SIMULATE_MAX_COUNT = 20;
export const CRON_SIMULATE_DEFAULT_COUNT = 6;
export const FLEET_CLASH_DEFAULT_WINDOW_HOURS = 168;

export const COMMON_CRON_TIMEZONES: readonly string[] = [
  'Asia/Shanghai',
  'UTC',
  'Asia/Singapore',
  'Asia/Tokyo',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
] as const;

export interface WeekdayOption {
  value: number; // 0 = Sun, 1 = Mon ... 6 = Sat (standard 5-field cron DOW)
  shortZh: string;
  shortEn: string;
}

export const CRON_WEEKDAY_OPTIONS: readonly WeekdayOption[] = [
  { value: 1, shortZh: '周一', shortEn: 'Mon' },
  { value: 2, shortZh: '周二', shortEn: 'Tue' },
  { value: 3, shortZh: '周三', shortEn: 'Wed' },
  { value: 4, shortZh: '周四', shortEn: 'Thu' },
  { value: 5, shortZh: '周五', shortEn: 'Fri' },
  { value: 6, shortZh: '周六', shortEn: 'Sat' },
  { value: 0, shortZh: '周日', shortEn: 'Sun' },
] as const;

export interface ActiveHoursWindow {
  start: string;
  end: string;
  timezone: string;
}

export interface SimulateCronGovernanceRequest {
  jobId: string;
  cronExpr: string;
  timezone?: string;
  staggerMs?: number;
  activeHours?: ActiveHoursWindow;
  count?: number;
  from?: string;
}

export interface SimulatedFirePoint {
  index: number;
  baseFireAt: string;
  staggerOffsetMs: number;
  effectiveFireAt: string;
  skippedBefore: number;
}

export interface SimulateCronGovernanceResponse {
  jobId: string;
  cronExpr: string;
  timezone: string;
  from: string;
  staggerWindowMs: number;
  staggerOffsetMs: number;
  activeHours: ActiveHoursWindow | null;
  isOvernightWindow: boolean | null;
  fromWithinActiveHours: boolean | null;
  nextActiveWindowStartAt: string | null;
  requestedCount: number;
  totalSkippedByActiveHours: number;
  truncated: boolean;
  fires: SimulatedFirePoint[];
}

export interface FleetClusterJob {
  id: string;
  name: string;
  cronExpr: string;
  timezone: string;
  source?: CronGovernanceJobSource;
}

export interface PeakMinuteCluster {
  minute: number;
  category: PeakClusterCategory;
  jobCount: number;
  peakConcurrent: number;
  peakSlotAt: string | null;
  jobs: FleetClusterJob[];
}

export interface JobStaggerRecommendation {
  jobId: string;
  jobName: string;
  source?: CronGovernanceJobSource;
  cronExpr: string;
  timezone: string;
  clusterCategory: PeakClusterCategory;
  clashingMinute: number;
  recommendedStaggerWindowMs: number;
  deterministicStaggerMs: number;
  reason: string;
}

export interface FleetClashSourcesScanned {
  tasks: number;
  personalAutomations: number;
  degradedSources: string[];
}

export interface FleetClashReportResponse {
  analyzedAt: string;
  analysisWindowHours: number;
  totalJobsScanned: number;
  validCronJobs: number;
  invalidCronJobsSkipped: number;
  topOfHourJobCount: number;
  halfHourJobCount: number;
  peakConcurrencyBefore: number;
  peakConcurrencyAfter: number;
  peakReductionCount: number;
  peakReductionPercent: number;
  peakSlotBeforeAt: string | null;
  peakSlotAfterAt: string | null;
  sourcesScanned: FleetClashSourcesScanned;
  peakClusters: PeakMinuteCluster[];
  recommendations: JobStaggerRecommendation[];
}

export interface CronGovernancePolicyDraft {
  jobId: string;
  cronExpr: string;
  timezone: string;
  staggerWindowSec: number;
  activeHoursEnabled: boolean;
  activeHours: ActiveHoursWindow | null;
  allowedDaysOfWeek: number[];
  overflowPolicy: QuietHoursOverflowPolicy;
}

export function clusterCategoryLabel(
  category: PeakClusterCategory,
  bi: BiFn,
): string {
  switch (category) {
    case 'top_of_hour':
      return bi('整点尖峰 (:00)', 'Top of Hour (:00)');
    case 'half_hour':
      return bi('半点聚集 (:30)', 'Half Hour (:30)');
    case 'other_minute':
      return bi('同分钟聚集', 'Minute Cluster');
  }
}

export function clusterCategoryTagColor(category: PeakClusterCategory): string {
  switch (category) {
    case 'top_of_hour':
      return 'error';
    case 'half_hour':
      return 'warning';
    case 'other_minute':
      return 'blue';
  }
}

export function jobSourceLabel(
  source: CronGovernanceJobSource | undefined,
  bi: BiFn,
): string {
  if (source === 'personal_automation') {
    return bi('个人自动化', 'Personal Automation');
  }
  return bi('调度任务', 'Scheduled Task');
}

export function overflowPolicyLabel(
  policy: QuietHoursOverflowPolicy,
  bi: BiFn,
): string {
  switch (policy) {
    case 'skip':
      return bi('静默跳过 (skip)', 'Skip Quiet Ticks (skip)');
    case 'defer_to_next_open':
      return bi(
        '顺延至下次开窗 (defer_to_next_open)',
        'Defer to Next Open Window (defer_to_next_open)',
      );
  }
}

/** Format a HH:MM validation check (00:00..23:59 for start, 00:00..24:00 for end). */
export function isValidActiveHourTime(
  value: string,
  allow24: boolean,
): boolean {
  const trimmed = value.trim();
  if (allow24 && trimmed === '24:00') return true;
  const match = /^(\d{2}):(\d{2})$/.exec(trimmed);
  if (!match) return false;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}

/**
 * Parse the 5th field (day-of-week) of a 5-field cron expression into sorted
 * unique weekday numbers [0..6]. Falls back to all 7 days when wildcard/complex.
 */
export function parseCronDaysOfWeek(cronExpr: string): number[] {
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) return [0, 1, 2, 3, 4, 5, 6];
  const dow = parts[4];
  if (dow === '*' || dow === '?') return [0, 1, 2, 3, 4, 5, 6];
  const set = new Set<number>();
  for (const token of dow.split(',')) {
    const rangeMatch = /^(\d)-(\d)$/.exec(token.trim());
    if (rangeMatch) {
      const a = Number(rangeMatch[1]);
      const b = Number(rangeMatch[2]);
      if (a <= b && a >= 0 && b <= 7) {
        for (let d = a; d <= b; d += 1) {
          set.add(d === 7 ? 0 : d);
        }
      }
      continue;
    }
    if (/^\d$/.test(token.trim())) {
      const n = Number(token.trim());
      if (n >= 0 && n <= 7) set.add(n === 7 ? 0 : n);
    }
  }
  return set.size > 0 ? Array.from(set).sort((a, b) => a - b) : [0, 1, 2, 3, 4, 5, 6];
}

/**
 * Replace the 5th field (day-of-week) of a 5-field cron expression with the
 * selected weekday numbers (0=Sun..6=Sat).
 */
export function applyDaysOfWeekToCron(
  cronExpr: string,
  days: readonly number[],
): string {
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) return cronExpr;
  const unique = Array.from(
    new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)),
  ).sort((a, b) => a - b);

  if (unique.length === 0 || unique.length === 7) {
    parts[4] = '*';
    return parts.join(' ');
  }
  if (
    unique.length === 5 &&
    unique[0] === 1 &&
    unique[1] === 2 &&
    unique[2] === 3 &&
    unique[3] === 4 &&
    unique[4] === 5
  ) {
    parts[4] = '1-5';
    return parts.join(' ');
  }
  parts[4] = unique.join(',');
  return parts.join(' ');
}
