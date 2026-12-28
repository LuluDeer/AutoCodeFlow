/**
 * Digital Employee 24x7 Shift Roster & Automated Handoff Briefing domain types,
 * constants, and pure formatting/calculation helpers.
 *
 * Mirrors the `/api/shift-roster/*` backend DTOs 1:1.
 * All interface and type alias declarations live in this file (and are re-exported
 * strictly via `export type` from `apps/admin-web/src/api/shiftRoster.ts`) so that
 * `scripts/check-web-type-drift.mjs` stays at 0.
 */

export type BiFn = (zh: string, en: string) => string;

export const SHIFT_ROLE_SLOTS = [
  'primary_oncall',
  'secondary_backup',
  'release_watch',
  'security_watch',
  'night_ops',
] as const;
export type ShiftRoleSlot = (typeof SHIFT_ROLE_SLOTS)[number];

export const COVERAGE_CELL_STATUSES = [
  'uncovered',
  'covered',
  'overlap',
] as const;
export type CoverageCellStatus = (typeof COVERAGE_CELL_STATUSES)[number];

export const HANDOFF_RISK_LEVELS = [
  'low',
  'medium',
  'high',
  'critical',
] as const;
export type HandoffRiskLevel = (typeof HANDOFF_RISK_LEVELS)[number];

export const HANDOFF_CHECKLIST_CATEGORIES = [
  'incident',
  'approval',
  'execution',
  'duty_item',
  'telemetry',
  'note',
] as const;
export type HandoffChecklistCategory =
  (typeof HANDOFF_CHECKLIST_CATEGORIES)[number];

/** Display order Mon..Sun while preserving backend dayOfWeek indices (0=Sun..6=Sat). */
export const GRID_DAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

export const DEFAULT_WEEKDAYS = [1, 2, 3, 4, 5] as const;
export const ALL_DAYS_OF_WEEK = [0, 1, 2, 3, 4, 5, 6] as const;
export const HOURS_OF_DAY = Array.from({ length: 24 }, (_, idx) => idx);

export const SHIFT_OVERLOAD_WEEKLY_HOURS = 84;
export const MIN_HANDOFF_WINDOW_HOURS = 1;
export const MAX_HANDOFF_WINDOW_HOURS = 168;
export const DEFAULT_HANDOFF_WINDOW_HOURS = 12;

export const COMMON_TIMEZONES = [
  'UTC',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Australia/Sydney',
] as const;

export const HANDOFF_CHANNEL_PRESETS = [
  'war-room-ops',
  'sre-oncall-handoff',
  'release-watch-feed',
  'secops-watch',
  'platform-night-ops',
] as const;

// ── Shift Roster CRUD DTOs ───────────────────────────────────────────────────

export interface ShiftRosterDto {
  id: string;
  name: string;
  projectId: string | null;
  employeeId: string;
  employeeName: string | null;
  roleSlot: ShiftRoleSlot;
  timezone: string;
  daysOfWeek: number[];
  startMinute: number;
  endMinute: number;
  enabled: boolean;
  handoffChannel: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ShiftRosterListQuery {
  projectId?: string;
  employeeId?: string;
  roleSlot?: ShiftRoleSlot;
  enabled?: boolean;
  limit?: number;
}

export interface ShiftRosterListResponseDto {
  items: ShiftRosterDto[];
  total: number;
}

export interface CreateShiftRosterPayload {
  name: string;
  employeeId: string;
  projectId?: string | null;
  roleSlot?: ShiftRoleSlot;
  timezone?: string;
  daysOfWeek?: number[];
  startMinute: number;
  endMinute: number;
  enabled?: boolean;
  handoffChannel?: string | null;
}

export interface UpdateShiftRosterPayload {
  name?: string;
  employeeId?: string;
  projectId?: string | null;
  roleSlot?: ShiftRoleSlot;
  timezone?: string;
  daysOfWeek?: number[];
  startMinute?: number;
  endMinute?: number;
  enabled?: boolean;
  handoffChannel?: string | null;
}

export interface DeleteShiftRosterResponseDto {
  deleted: true;
  id: string;
}

// ── 7x24 Coverage Radar DTOs ─────────────────────────────────────────────────

export interface CoverageCellShiftRef {
  shiftId: string;
  shiftName: string;
  employeeId: string;
  employeeName: string | null;
  roleSlot: ShiftRoleSlot;
}

export interface ShiftCoverageCellDto {
  slotIndex: number;
  dayOfWeek: number;
  hour: number;
  status: CoverageCellStatus;
  shiftCount: number;
  shifts: CoverageCellShiftRef[];
}

export interface CoverageGapRangeDto {
  startSlot: number;
  endSlot: number;
  startDayOfWeek: number;
  startHour: number;
  endDayOfWeek: number;
  endHour: number;
  durationHours: number;
}

export interface CoverageOverlapRangeDto {
  startSlot: number;
  endSlot: number;
  startDayOfWeek: number;
  startHour: number;
  endDayOfWeek: number;
  endHour: number;
  durationHours: number;
  maxConcurrency: number;
  shiftIds: string[];
}

export interface ShiftEmployeeLoadDto {
  employeeId: string;
  employeeName: string | null;
  hoursPerWeek: number;
  shiftCount: number;
  roleSlots: ShiftRoleSlot[];
  overloadWarning: boolean;
}

export interface ShiftCoverageQuery {
  projectId?: string;
  timezone?: string;
  roleSlot?: ShiftRoleSlot;
  referenceDate?: string;
}

export interface ShiftCoverageResponseDto {
  targetTimezone: string;
  roleSlotFilter: ShiftRoleSlot | null;
  projectId: string | null;
  referenceWeekStartIso: string;
  totalHours: number;
  coveredHours: number;
  uncoveredHours: number;
  overlapHours: number;
  coveragePct: number;
  activeShiftCount: number;
  cells: ShiftCoverageCellDto[];
  gapRanges: CoverageGapRangeDto[];
  overlapRanges: CoverageOverlapRangeDto[];
  employeeLoads: ShiftEmployeeLoadDto[];
  overloadedEmployeeIds: string[];
  generatedAt: string;
}

// ── Automated Handoff Briefing DTOs ──────────────────────────────────────────

export interface HandoffBriefEmployeeRef {
  id: string;
  name: string;
}

export interface HandoffOpenIncidentDto {
  id: string;
  title: string;
  severity: string;
  status: string;
  summary?: string;
  updatedAt: string;
}

export interface HandoffPendingApprovalDto {
  id: string;
  toolName: string;
  sessionId: string;
  waitingMinutes: number;
  reason?: string;
}

export interface HandoffFailedRunDto {
  executionId: string;
  taskId: string;
  taskName: string;
  exitCode?: number;
  failedAt: string;
  errorPreview?: string;
}

export interface HandoffDutyItemDto {
  id: string;
  title: string;
  state: string;
  employeeId: string;
  priority: number;
  slaAt: string | null;
  updatedAt: string;
}

export interface HandoffActionChecklistItemDto {
  id: string;
  severity: HandoffRiskLevel;
  title: string;
  detail: string;
  category: HandoffChecklistCategory;
}

export interface ShiftHandoffBriefJsonDto {
  schemaVersion: 'shift-handoff-brief.v1';
  generatedAt: string;
  windowHours: number;
  roleSlot: ShiftRoleSlot | null;
  projectId: string | null;
  outgoingEmployee: HandoffBriefEmployeeRef | null;
  incomingEmployee: HandoffBriefEmployeeRef;
  riskLevel: HandoffRiskLevel;
  openIncidents: HandoffOpenIncidentDto[];
  pendingApprovals: HandoffPendingApprovalDto[];
  failedRuns: HandoffFailedRunDto[];
  recentDutyItems: HandoffDutyItemDto[];
  actionChecklist: HandoffActionChecklistItemDto[];
  outgoingNote: string | null;
  degradedSources: string[];
}

export interface ShiftHandoffBriefDto {
  id: string | null;
  persisted: boolean;
  projectId: string | null;
  outgoingEmployeeId: string | null;
  outgoingEmployeeName: string | null;
  incomingEmployeeId: string;
  incomingEmployeeName: string | null;
  windowHours: number;
  riskLevel: HandoffRiskLevel;
  summaryMarkdown: string;
  briefJson: ShiftHandoffBriefJsonDto;
  contentSha256: string;
  createdBy: number | null;
  createdAt: string;
}

export interface GenerateHandoffBriefPayload {
  outgoingEmployeeId?: string | null;
  incomingEmployeeId: string;
  projectId?: string | null;
  windowHours?: number;
  roleSlot?: ShiftRoleSlot;
  outgoingNote?: string | null;
  persist?: boolean;
}

export interface ListHandoffBriefsQuery {
  projectId?: string;
  incomingEmployeeId?: string;
  outgoingEmployeeId?: string;
  limit?: number;
}

export interface ShiftHandoffBriefListResponseDto {
  items: ShiftHandoffBriefDto[];
  total: number;
}

// ── Pure Label & Formatting Helpers ──────────────────────────────────────────

export function roleSlotLabel(slot: ShiftRoleSlot, bi: BiFn): string {
  switch (slot) {
    case 'primary_oncall':
      return bi('主值守', 'Primary On-Call');
    case 'secondary_backup':
      return bi('备岗值守', 'Secondary Backup');
    case 'release_watch':
      return bi('发布看护', 'Release Watch');
    case 'security_watch':
      return bi('安全看护', 'Security Watch');
    case 'night_ops':
      return bi('夜间运维', 'Night Ops');
  }
}

export function roleSlotTagColor(slot: ShiftRoleSlot): string {
  switch (slot) {
    case 'primary_oncall':
      return 'blue';
    case 'secondary_backup':
      return 'cyan';
    case 'release_watch':
      return 'purple';
    case 'security_watch':
      return 'volcano';
    case 'night_ops':
      return 'geekblue';
  }
}

export function coverageStatusLabel(
  status: CoverageCellStatus,
  bi: BiFn,
): string {
  switch (status) {
    case 'covered':
      return bi('已覆盖', 'Covered');
    case 'overlap':
      return bi('重叠双排', 'Double-Booked');
    case 'uncovered':
      return bi('覆盖盲区', 'Uncovered Gap');
  }
}

export function riskLevelLabel(level: HandoffRiskLevel, bi: BiFn): string {
  switch (level) {
    case 'critical':
      return bi('紧急风险', 'Critical Risk');
    case 'high':
      return bi('高风险', 'High Risk');
    case 'medium':
      return bi('中风险', 'Medium Risk');
    case 'low':
      return bi('低风险', 'Low Risk');
  }
}

export function riskLevelTagColor(level: HandoffRiskLevel): string {
  switch (level) {
    case 'critical':
      return 'error';
    case 'high':
      return 'volcano';
    case 'medium':
      return 'warning';
    case 'low':
      return 'success';
  }
}

export function checklistCategoryLabel(
  category: HandoffChecklistCategory,
  bi: BiFn,
): string {
  switch (category) {
    case 'incident':
      return bi('作战室故障', 'War Room');
    case 'approval':
      return bi('待决审批', 'Approval');
    case 'execution':
      return bi('失败任务', 'Failed Run');
    case 'duty_item':
      return bi('值守队列', 'Duty Item');
    case 'telemetry':
      return bi('遥测信号', 'Telemetry');
    case 'note':
      return bi('交班备注', 'Handoff Note');
  }
}

export function dayOfWeekShortLabel(day: number, bi: BiFn): string {
  switch (day) {
    case 0:
      return bi('周日', 'Sun');
    case 1:
      return bi('周一', 'Mon');
    case 2:
      return bi('周二', 'Tue');
    case 3:
      return bi('周三', 'Wed');
    case 4:
      return bi('周四', 'Thu');
    case 5:
      return bi('周五', 'Fri');
    case 6:
      return bi('周六', 'Sat');
    default:
      return `D${day}`;
  }
}

export function dayOfWeekFullLabel(day: number, bi: BiFn): string {
  switch (day) {
    case 0:
      return bi('星期日', 'Sunday');
    case 1:
      return bi('星期一', 'Monday');
    case 2:
      return bi('星期二', 'Tuesday');
    case 3:
      return bi('星期三', 'Wednesday');
    case 4:
      return bi('星期四', 'Thursday');
    case 5:
      return bi('星期五', 'Friday');
    case 6:
      return bi('星期六', 'Saturday');
    default:
      return `Day ${day}`;
  }
}

export function formatHourLabel(hour: number): string {
  const clamped = Math.max(0, Math.min(23, Math.floor(hour)));
  return `${String(clamped).padStart(2, '0')}:00`;
}

export function formatMinuteOfDay(minute: number): string {
  if (!Number.isFinite(minute)) return '00:00';
  const clamped = Math.max(0, Math.min(1440, Math.round(minute)));
  const hh = Math.floor(clamped / 60);
  const mm = clamped % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function parseTimeInputToMinute(
  raw: string | null | undefined,
  allow2400 = false,
): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || mm < 0 || mm > 59) {
    return null;
  }
  if (hh === 24 && mm === 0) {
    return allow2400 ? 1440 : null;
  }
  if (hh < 0 || hh > 23) return null;
  return hh * 60 + mm;
}

export function isOvernightShift(
  startMinute: number,
  endMinute: number,
): boolean {
  return endMinute <= startMinute;
}

export function computeShiftDurationMinutes(
  startMinute: number,
  endMinute: number,
): number {
  if (endMinute > startMinute) {
    return endMinute - startMinute;
  }
  return 1440 - startMinute + endMinute;
}

export function formatShiftWindow(
  startMinute: number,
  endMinute: number,
  bi: BiFn,
): string {
  const startStr = formatMinuteOfDay(startMinute);
  const endStr = formatMinuteOfDay(endMinute);
  if (isOvernightShift(startMinute, endMinute)) {
    return `${startStr} - ${endStr} (${bi('跨日 +1d', 'Overnight +1d')})`;
  }
  return `${startStr} - ${endStr}`;
}

export function computeShiftWeeklyHours(
  daysOfWeek: readonly number[] | null | undefined,
  startMinute: number,
  endMinute: number,
): number {
  if (!Array.isArray(daysOfWeek)) return 0;
  const uniqueDays = new Set(
    daysOfWeek.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
  );
  if (uniqueDays.size === 0) return 0;
  const minutesPerDay = computeShiftDurationMinutes(startMinute, endMinute);
  return Math.round(((uniqueDays.size * minutesPerDay) / 60) * 10) / 10;
}

export function formatDaysSummary(
  daysOfWeek: readonly number[] | null | undefined,
  bi: BiFn,
): string {
  if (!Array.isArray(daysOfWeek)) return '—';
  const unique = Array.from(
    new Set(daysOfWeek.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)),
  ).sort((a, b) => a - b);

  if (unique.length === 7) return bi('每天 (7x24)', 'Daily (7 days)');
  if (
    unique.length === 5 &&
    unique[0] === 1 &&
    unique[1] === 2 &&
    unique[2] === 3 &&
    unique[3] === 4 &&
    unique[4] === 5
  ) {
    return bi('周一至周五', 'Mon - Fri');
  }
  if (unique.length === 2 && unique[0] === 0 && unique[1] === 6) {
    return bi('周末 (周六/周日)', 'Weekend (Sat/Sun)');
  }
  const ordered = GRID_DAY_ORDER.filter((d) => unique.includes(d));
  return ordered.map((d) => dayOfWeekShortLabel(d, bi)).join(' / ');
}

export function formatSlotRange(
  range: {
    startDayOfWeek: number;
    startHour: number;
    endDayOfWeek: number;
    endHour: number;
    durationHours: number;
  },
  bi: BiFn,
): string {
  const startLabel = `${dayOfWeekShortLabel(range.startDayOfWeek, bi)} ${formatHourLabel(range.startHour)}`;
  const endLabel = `${dayOfWeekShortLabel(range.endDayOfWeek, bi)} ${formatHourLabel(range.endHour)}`;
  return `${startLabel} -> ${endLabel} (${range.durationHours}h)`;
}

export function formatShortSha256(sha: string | null | undefined): string {
  if (!sha) return '';
  const trimmed = sha.trim();
  if (trimmed.length <= 14) return trimmed;
  return `${trimmed.slice(0, 12)}…`;
}

export function sanitizeDownloadFilename(
  raw: string | null | undefined,
  fallback = 'shift-handoff-brief',
): string {
  const safe = typeof raw === 'string' ? raw : '';
  const slug = safe
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug || fallback;
}

export function getCoverageCellByDayHour(
  cells: readonly ShiftCoverageCellDto[] | null | undefined,
  dayOfWeek: number,
  hour: number,
): ShiftCoverageCellDto | undefined {
  if (!Array.isArray(cells) || cells.length === 0) return undefined;
  const slotIndex = dayOfWeek * 24 + hour;
  const direct = cells[slotIndex];
  if (direct && direct.dayOfWeek === dayOfWeek && direct.hour === hour) {
    return direct;
  }
  return cells.find((c) => c && c.dayOfWeek === dayOfWeek && c.hour === hour);
}
