/**
 * 维护窗口与冻结日历格式化、标签、时区与本地校验纯函数集合。
 */
import type {
  ConflictPreviewSource,
  MaintenanceWindowMode,
  MaintenanceWindowScheduleType,
} from '../../api/maintenanceWindows';
import { formatDateTime } from '../../utils/timeFormat';
import type { BiFn, MaintenanceWindowItem, ProjectSelectOption } from './types';

export const UUID_SHAPE_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** 常用企业 IANA 时区候选列表（结合浏览器本地时区去重）。 */
export const COMMON_TIMEZONES: readonly string[] = [
  'Asia/Shanghai',
  'UTC',
  'Asia/Tokyo',
  'Asia/Singapore',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Australia/Sydney',
] as const;

export interface CronPresetItem {
  expr: string;
  durationMinutes: number;
  labelZh: string;
  labelEn: string;
}

/** 高频周期冻结 Cron 预设模板。 */
export const CRON_PRESETS: readonly CronPresetItem[] = [
  {
    expr: '0 22 * * 5',
    durationMinutes: 180,
    labelZh: '每周五 22:00（3 小时）',
    labelEn: 'Fri 22:00 (3h)',
  },
  {
    expr: '0 2 * * 0',
    durationMinutes: 240,
    labelZh: '每周日 02:00（4 小时）',
    labelEn: 'Sun 02:00 (4h)',
  },
  {
    expr: '0 0 * * 6',
    durationMinutes: 2880,
    labelZh: '每周末全天（48 小时）',
    labelEn: 'Full Weekend (48h)',
  },
  {
    expr: '0 20 * * 1-5',
    durationMinutes: 120,
    labelZh: '工作日 20:00（2 小时）',
    labelEn: 'Weeknights 20:00 (2h)',
  },
  {
    expr: '0 0 1 * *',
    durationMinutes: 720,
    labelZh: '每月 1 日 00:00（12 小时）',
    labelEn: 'Monthly 1st 00:00 (12h)',
  },
] as const;

export function getBrowserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && isValidIanaTimezone(tz)) return tz;
  } catch {
    /* ignore */
  }
  return 'Asia/Shanghai';
}

export function buildTimezoneOptions(extra?: string | null): string[] {
  const set = new Set<string>([getBrowserTimezone(), ...COMMON_TIMEZONES]);
  if (extra && extra.trim()) set.add(extra.trim());
  return [...set];
}

export function isValidIanaTimezone(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function isValidCron5FieldShape(value: string): boolean {
  const parts = value.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  return parts.every((field) => /^[\d*,/-]+$/.test(field));
}

export function isUuidShape(value: string): boolean {
  return UUID_SHAPE_RE.test(value.trim());
}

export function shortUuid(value: string | null | undefined): string {
  if (!value) return '—';
  return value.length > 13 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

export function modeTagColor(mode: MaintenanceWindowMode): string {
  switch (mode) {
    case 'freeze_block':
      return 'error';
    case 'require_approval':
      return 'warning';
    case 'advisory':
      return 'processing';
  }
}

export function modeToneClass(mode: MaintenanceWindowMode | null): string {
  switch (mode) {
    case 'freeze_block':
      return 'mw-tone-freeze';
    case 'require_approval':
      return 'mw-tone-approval';
    case 'advisory':
      return 'mw-tone-advisory';
    default:
      return 'mw-tone-live';
  }
}

export function modeLabel(mode: MaintenanceWindowMode, bi: BiFn): string {
  switch (mode) {
    case 'freeze_block':
      return bi('冻结阻断', 'Freeze Block');
    case 'require_approval':
      return bi('需审批放行', 'Require Approval');
    case 'advisory':
      return bi('告警提示', 'Advisory');
  }
}

export function modeDesc(mode: MaintenanceWindowMode, bi: BiFn): string {
  switch (mode) {
    case 'freeze_block':
      return bi(
        '最高严格度：自动阻断窗口内匹配的定时任务触发',
        'Strictest: blocks matching scheduled task runs during the window',
      );
    case 'require_approval':
      return bi(
        '中等严格度：匹配运行需经人工审批或授权覆盖后放行',
        'Medium: flags matching runs as requiring approval override',
      );
    case 'advisory':
      return bi(
        '提示级别：仅记录提醒与值班警示，不阻断正常触发',
        'Informational: alerts operators without blocking triggers',
      );
  }
}

export function activeStatusLabel(
  active: boolean,
  mode: MaintenanceWindowMode | null,
  bi: BiFn,
): string {
  if (!active || !mode) return bi('正常运行 (Live)', 'Live');
  switch (mode) {
    case 'freeze_block':
      return bi('发布冻结生效中', 'Freeze Active');
    case 'require_approval':
      return bi('审批管控生效中', 'Approval Required');
    case 'advisory':
      return bi('维护提醒生效中', 'Advisory');
  }
}

export function scheduleTypeLabel(
  scheduleType: MaintenanceWindowScheduleType,
  bi: BiFn,
): string {
  return scheduleType === 'one_time'
    ? bi('一次性窗口', 'One-Time')
    : bi('周期性 Cron', 'Recurring');
}

export function previewSourceLabel(
  source: ConflictPreviewSource,
  bi: BiFn,
): string {
  switch (source) {
    case 'candidate':
      return bi('仅预演当前草稿', 'Draft Candidate Only');
    case 'combined':
      return bi('草稿叠加既有启用窗口', 'Draft + Existing Windows');
    case 'existing':
      return bi('既有启用窗口', 'Existing Windows');
  }
}

export function formatDurationMinutes(
  minutes: number | null | undefined,
  bi: BiFn,
): string {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
    return '—';
  }
  const rounded = Math.round(minutes);
  if (rounded < 60) {
    return bi(`${rounded} 分钟`, `${rounded}m`);
  }
  const days = Math.floor(rounded / 1440);
  const remAfterDays = rounded % 1440;
  const hours = Math.floor(remAfterDays / 60);
  const mins = remAfterDays % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(bi(`${days} 天`, `${days}d`));
  if (hours > 0) parts.push(bi(`${hours} 小时`, `${hours}h`));
  if (mins > 0) parts.push(bi(`${mins} 分`, `${mins}m`));
  return parts.join(' ');
}

export function formatFixedRateSeconds(
  seconds: number | null | undefined,
  bi: BiFn,
): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return '—';
  }
  if (seconds < 60) return bi(`每 ${seconds} 秒`, `Every ${seconds}s`);
  if (seconds % 3600 === 0) {
    const h = seconds / 3600;
    return bi(`每 ${h} 小时`, `Every ${h}h`);
  }
  if (seconds % 60 === 0) {
    const m = seconds / 60;
    return bi(`每 ${m} 分钟`, `Every ${m}m`);
  }
  return bi(`每 ${seconds} 秒`, `Every ${seconds}s`);
}

export function formatWindowScheduleSummary(
  win: Pick<
    MaintenanceWindowItem,
    'scheduleType' | 'startsAt' | 'endsAt' | 'cronExpr' | 'durationMinutes' | 'timezone'
  >,
  bi: BiFn,
): string {
  if (win.scheduleType === 'one_time') {
    const startText = win.startsAt ? formatDateTime(win.startsAt) : '—';
    const endText = win.endsAt ? formatDateTime(win.endsAt) : '—';
    return `${startText} → ${endText}`;
  }
  const cronText = win.cronExpr ?? '—';
  const durText = formatDurationMinutes(win.durationMinutes, bi);
  return `${cronText} · ${durText} (${win.timezone || 'UTC'})`;
}

export function resolveProjectName(
  projectId: string | null | undefined,
  projectsMap: ReadonlyMap<string, ProjectSelectOption>,
  bi: BiFn,
): string {
  if (!projectId) return bi('全局作用域', 'Global');
  const found = projectsMap.get(projectId);
  return found ? found.name : shortUuid(projectId);
}

export function formatBucketShortDate(isoDate: string): {
  md: string;
  weekday: string;
} {
  const parts = isoDate.split('-');
  const md = parts.length === 3 ? `${parts[1]}/${parts[2]}` : isoDate;
  const parsed = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return { md, weekday: '' };
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return { md, weekday: days[parsed.getUTCDay()] ?? '' };
}

export function formatRelativeCountdown(
  targetIso: string | null | undefined,
  bi: BiFn,
): string | null {
  if (!targetIso) return null;
  const targetMs = new Date(targetIso).getTime();
  if (Number.isNaN(targetMs)) return null;
  const diffMin = Math.max(0, Math.round((targetMs - Date.now()) / 60_000));
  if (diffMin < 1) return bi('不足 1 分钟后解除', 'Clears in < 1m');
  return bi(
    `约 ${formatDurationMinutes(diffMin, bi)} 后解除`,
    `Clears in ~${formatDurationMinutes(diffMin, bi)}`,
  );
}
