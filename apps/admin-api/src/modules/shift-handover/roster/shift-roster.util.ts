// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1075 > 900、synthesizeShiftHandoffBrief@L733 函数体 349 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "node:crypto";

import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  DEFAULT_HANDOFF_WINDOW_HOURS,
  MAX_HANDOFF_WINDOW_HOURS,
  MAX_OUTGOING_NOTE_LENGTH,
  MAX_TIMEZONE_LENGTH,
  MIN_HANDOFF_WINDOW_HOURS,
  SHIFT_HANDOFF_BRIEF_SCHEMA_VERSION,
  type CoverageCellDto,
  type CoverageCellStatus,
  type CoverageRangeDto,
  type CoverageSlotShiftRefDto,
  type EmployeeWeeklyLoadDto,
  type HandoffChecklistItemDto,
  type HandoffDutyItemDto,
  type HandoffEmployeeRefDto,
  type HandoffFailedRunDto,
  type HandoffOpenIncidentDto,
  type HandoffPendingApprovalDto,
  type HandoffRiskLevel,
  type ShiftCoverageResponseDto,
  type ShiftHandoffBriefJsonDto,
} from "./dto/shift-roster.dto";
import type { ShiftRoleSlot } from "./entities/employee-shift-roster.entity";

/** Weekly total hours threshold above which a digital employee receives an overload warning. */
export const EMPLOYEE_WEEKLY_OVERLOAD_HOURS = 84;

const HOURS_PER_WEEK = 168;
const QUARTER_HOUR_OFFSETS_MS = [0, 900_000, 1_800_000, 2_700_000] as const;
const MAX_FORMATTER_CACHE = 64;

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_TO_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const RISK_LEVEL_RANK: Readonly<Record<HandoffRiskLevel, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const INCIDENT_SEVERITY_RANK: Readonly<Record<string, number>> = {
  SEV1: 0,
  SEV2: 1,
  SEV3: 2,
  SEV4: 3,
};

const DUTY_STATE_URGENCY_RANK: Readonly<Record<string, number>> = {
  escalated: 0,
  blocked: 1,
  failed: 2,
  running: 3,
  assigned: 4,
  created: 5,
  done: 6,
  cancelled: 7,
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  dayOfWeek: number;
  hour: number;
  minute: number;
}

export interface CoverageShiftInput {
  id: string;
  name: string;
  employeeId: string;
  employeeName?: string | null;
  roleSlot: ShiftRoleSlot;
  timezone: string;
  daysOfWeek: readonly number[];
  startMinute: number;
  endMinute: number;
  enabled: boolean;
}

export interface EvaluateWeeklyCoverageOptions {
  targetTimezone?: string;
  slotFilter?: ShiftRoleSlot | null;
  projectId?: string | null;
  referenceDate?: Date;
  now?: Date;
}

export interface SynthesizeHandoffBriefInput {
  outgoingEmployee?: { id: string; name?: string | null } | null;
  incomingEmployee: { id: string; name?: string | null };
  windowHours?: number;
  roleSlot?: ShiftRoleSlot | null;
  projectId?: string | null;
  outgoingNote?: string | null;
  degradedSources?: readonly string[];
  openWarRooms: ReadonlyArray<{
    id: string;
    title: string;
    severity?: string | null;
    status?: string | null;
    summary?: string | null;
    updatedAt?: Date | string | null;
  }>;
  pendingApprovals: ReadonlyArray<{
    id: string;
    toolName?: string | null;
    sessionId: string;
    waitingMinutes?: number | null;
    reason?: string | null;
  }>;
  failedTasks: ReadonlyArray<{
    executionId: string;
    taskId: string;
    taskName?: string | null;
    exitCode?: number | null;
    failedAt?: Date | string | null;
    errorPreview?: string | null;
  }>;
  recentDutyItems: ReadonlyArray<{
    id: string;
    title?: string | null;
    state?: string | null;
    employeeId: string;
    priority?: number | null;
    slaAt?: Date | string | null;
    updatedAt?: Date | string | null;
  }>;
  generatedAt?: Date | string;
}

export interface SynthesizedShiftHandoffBrief {
  summaryMarkdown: string;
  briefJson: ShiftHandoffBriefJsonDto;
  contentSha256: string;
  riskLevel: HandoffRiskLevel;
}

// ─── Text Scrubbing & Formatting Helpers ────────────────────────────────────

/** Strips ASCII control characters cleanly without control-character regexes. */
export function stripControlChars(
  input: string,
  opts: { preserveNewlines?: boolean } = {},
): string {
  const preserveNewlines = opts.preserveNewlines === true;
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code === 0x7f) {
      if (!preserveNewlines) out += " ";
      continue;
    }
    if (code < 0x20) {
      if (preserveNewlines && (code === 0x0a || code === 0x09)) {
        out += input[i];
      } else if (preserveNewlines && code === 0x0d) {
        if (input.charCodeAt(i + 1) !== 0x0a) {
          out += "\n";
        }
      } else if (!preserveNewlines) {
        out += " ";
      }
      continue;
    }
    out += input[i];
  }
  return out;
}

/** Scrubs secrets BEFORE truncation for single-line operational fields. */
export function scrubSingleLine(raw: string, maxLength: number): string {
  const cleaned = stripControlChars(raw, { preserveNewlines: false })
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return sanitizeSecrets(cleaned, { maxLength }).trim();
}

/** Scrubs secrets BEFORE truncation for multi-line operational fields. */
export function scrubMultiLine(raw: string, maxLength: number): string {
  const cleaned = stripControlChars(raw, { preserveNewlines: true }).trim();
  if (!cleaned) return "";
  return sanitizeSecrets(cleaned, { maxLength }).trim();
}

function escapeMarkdownCell(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}

function toIsoString(
  value: Date | string | null | undefined,
  fallbackIso: string,
): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? fallbackIso : value.toISOString();
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return fallbackIso;
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

function clampWindowHours(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_HANDOFF_WINDOW_HOURS;
  }
  const intVal = Math.trunc(raw);
  if (intVal < MIN_HANDOFF_WINDOW_HOURS) return MIN_HANDOFF_WINDOW_HOURS;
  if (intVal > MAX_HANDOFF_WINDOW_HOURS) return MAX_HANDOFF_WINDOW_HOURS;
  return intVal;
}

// ─── DST-Safe IANA Timezone Engine ──────────────────────────────────────────

/** Validates whether `raw` is a recognized IANA timezone identifier. */
export function isValidIanaTimezone(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_TIMEZONE_LENGTH ||
    /\s/.test(trimmed)
  ) {
    return false;
  }
  try {
    getZonedFormatter(trimmed);
    return true;
  } catch {
    return false;
  }
}

function getZonedFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone);
  if (cached) return cached;

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  if (formatterCache.size >= MAX_FORMATTER_CACHE) {
    const oldestKey = formatterCache.keys().next().value;
    if (oldestKey !== undefined) {
      formatterCache.delete(oldestKey);
    }
  }
  formatterCache.set(timeZone, formatter);
  return formatter;
}

function getZonedParts(utcMs: number, timeZone: string): ZonedParts {
  const parts = getZonedFormatter(timeZone).formatToParts(new Date(utcMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let dayOfWeek = 0;
  let hour = 0;
  let minute = 0;

  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "weekday":
        dayOfWeek = WEEKDAY_TO_INDEX[part.value] ?? 0;
        break;
      case "hour": {
        const parsedHour = Number(part.value);
        hour = parsedHour === 24 ? 0 : parsedHour;
        break;
      }
      case "minute":
        minute = Number(part.value);
        break;
      default:
        break;
    }
  }

  return { year, month, day, dayOfWeek, hour, minute };
}

/**
 * Resolves a local wall-clock `(year, month, day, hour, minute)` in `timeZone`
 * to a UTC epoch timestamp in milliseconds, converging cleanly even across DST
 * transitions.
 */
function zonedWallClockToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute);
  let guess = targetUtc;
  for (let i = 0; i < 2; i += 1) {
    const p = getZonedParts(guess, timeZone);
    const projectedUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    const diff = targetUtc - projectedUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

/**
 * Determines whether a shift schedule is active at a local `(dayOfWeek, minuteOfDay)`
 * expressed in the shift's own timezone, supporting overnight wraps where
 * `endMinute <= startMinute`.
 */
export function isShiftActiveAtLocalPoint(
  shift: Pick<CoverageShiftInput, "daysOfWeek" | "startMinute" | "endMinute">,
  dayOfWeek: number,
  minuteOfDay: number,
  daySet?: ReadonlySet<number>,
): boolean {
  const days = daySet ?? new Set(shift.daysOfWeek);
  if (days.size === 0) return false;

  if (shift.endMinute > shift.startMinute) {
    return (
      days.has(dayOfWeek) &&
      minuteOfDay >= shift.startMinute &&
      minuteOfDay < shift.endMinute
    );
  }

  // Overnight wrap (including 24h rollovers where endMinute === startMinute):
  // - tail portion starting on `dayOfWeek` at `startMinute..1439`
  // - morning wrap portion from shift that started yesterday `(dayOfWeek + 6) % 7` covering `0..endMinute-1`
  const prevDay = (dayOfWeek + 6) % 7;
  return (
    (days.has(dayOfWeek) && minuteOfDay >= shift.startMinute) ||
    (days.has(prevDay) && minuteOfDay < shift.endMinute)
  );
}

function normalizeDaysOfWeek(raw: readonly number[]): number[] {
  const set = new Set<number>();
  for (const d of raw) {
    if (Number.isInteger(d) && d >= 0 && d <= 6) {
      set.add(d);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

// ─── Weekly 7×24 Coverage Gap Radar Engine ──────────────────────────────────

/**
 * Projects all enabled shifts across a 7x24 (168-slot) hourly coverage matrix
 * in `targetTimezone` (DST-safe via `Intl.DateTimeFormat`), identifying:
 *  - Uncovered monitoring gaps (`uncoveredHours`, `gapRanges[]`)
 *  - Double-booked overlaps (`overlapHours`, `overlapRanges[]`)
 *  - Per-employee weekly duty load (`hoursPerWeek`, `overloadWarning` if `> 84h/wk`)
 *  - Overall `coveragePct` (`0..100`, rounded to 2 decimal places)
 */
export function evaluateWeeklyCoverage(
  shifts: readonly CoverageShiftInput[],
  options: EvaluateWeeklyCoverageOptions = {},
): ShiftCoverageResponseDto {
  const targetTimezone =
    options.targetTimezone && isValidIanaTimezone(options.targetTimezone)
      ? options.targetTimezone.trim()
      : "UTC";
  const slotFilter = options.slotFilter ?? null;
  const projectId = options.projectId ?? null;
  const now = options.now ?? new Date();
  const referenceDate = options.referenceDate ?? now;

  // Filter enabled shifts matching optional roleSlot filter and valid shift timezone.
  const activeShifts = shifts
    .filter((shift) => {
      if (!shift.enabled) return false;
      if (slotFilter && shift.roleSlot !== slotFilter) return false;
      if (
        !Number.isInteger(shift.startMinute) ||
        shift.startMinute < 0 ||
        shift.startMinute > 1439
      ) {
        return false;
      }
      if (
        !Number.isInteger(shift.endMinute) ||
        shift.endMinute < 1 ||
        shift.endMinute > 1440
      ) {
        return false;
      }
      return normalizeDaysOfWeek(shift.daysOfWeek).length > 0;
    })
    .map((shift) => {
      const safeTz = isValidIanaTimezone(shift.timezone)
        ? shift.timezone.trim()
        : "UTC";
      const days = normalizeDaysOfWeek(shift.daysOfWeek);
      return {
        ...shift,
        timezone: safeTz,
        daysOfWeek: days,
        daySet: new Set(days),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  // Anchor the 7-day Sunday..Saturday calendar week in targetTimezone.
  const refParts = getZonedParts(referenceDate.getTime(), targetTimezone);
  const sundayAnchorUtc = Date.UTC(
    refParts.year,
    refParts.month - 1,
    refParts.day - refParts.dayOfWeek,
  );
  const sundayAnchorDate = new Date(sundayAnchorUtc);
  const referenceWeekStartUtcMs = zonedWallClockToUtcMs(
    sundayAnchorDate.getUTCFullYear(),
    sundayAnchorDate.getUTCMonth() + 1,
    sundayAnchorDate.getUTCDate(),
    0,
    0,
    targetTimezone,
  );

  // Precompute UTC sample instants for all 168 target-timezone hour slots (4 quarter-hours per slot).
  const slotSampleInstants = new Array<number>(HOURS_PER_WEEK * 4);
  for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek += 1) {
    const dayDate = new Date(sundayAnchorUtc + dayOfWeek * 86_400_000);
    const y = dayDate.getUTCFullYear();
    const m = dayDate.getUTCMonth() + 1;
    const d = dayDate.getUTCDate();
    for (let hour = 0; hour < 24; hour += 1) {
      const slotIndex = dayOfWeek * 24 + hour;
      const slotStartUtcMs = zonedWallClockToUtcMs(
        y,
        m,
        d,
        hour,
        0,
        targetTimezone,
      );
      for (let q = 0; q < 4; q += 1) {
        slotSampleInstants[slotIndex * 4 + q] =
          slotStartUtcMs + QUARTER_HOUR_OFFSETS_MS[q];
      }
    }
  }

  // Precompute local (dayOfWeek, minuteOfDay) projections per unique shift timezone.
  const tzProjections = new Map<
    string,
    Array<{ dayOfWeek: number; minuteOfDay: number }>
  >();
  for (const shift of activeShifts) {
    if (tzProjections.has(shift.timezone)) continue;
    const projected = new Array<{ dayOfWeek: number; minuteOfDay: number }>(
      HOURS_PER_WEEK * 4,
    );
    if (shift.timezone === targetTimezone) {
      for (let slotIndex = 0; slotIndex < HOURS_PER_WEEK; slotIndex += 1) {
        const dayOfWeek = Math.floor(slotIndex / 24);
        const hour = slotIndex % 24;
        for (let q = 0; q < 4; q += 1) {
          projected[slotIndex * 4 + q] = {
            dayOfWeek,
            minuteOfDay: hour * 60 + q * 15,
          };
        }
      }
    } else {
      for (let tick = 0; tick < slotSampleInstants.length; tick += 1) {
        const parts = getZonedParts(slotSampleInstants[tick], shift.timezone);
        projected[tick] = {
          dayOfWeek: parts.dayOfWeek,
          minuteOfDay: parts.hour * 60 + parts.minute,
        };
      }
    }
    tzProjections.set(shift.timezone, projected);
  }

  // Track per-employee unique covered quarter-hour ticks and metadata.
  const employeeAccum = new Map<
    string,
    {
      employeeId: string;
      employeeName: string | null;
      coveredTicks: Set<number>;
      shiftIds: Set<string>;
      roleSlots: Set<ShiftRoleSlot>;
    }
  >();

  for (const shift of activeShifts) {
    const existing = employeeAccum.get(shift.employeeId);
    if (existing) {
      existing.shiftIds.add(shift.id);
      existing.roleSlots.add(shift.roleSlot);
      if (!existing.employeeName && shift.employeeName) {
        existing.employeeName = shift.employeeName;
      }
    } else {
      employeeAccum.set(shift.employeeId, {
        employeeId: shift.employeeId,
        employeeName: shift.employeeName ?? null,
        coveredTicks: new Set<number>(),
        shiftIds: new Set<string>([shift.id]),
        roleSlots: new Set<ShiftRoleSlot>([shift.roleSlot]),
      });
    }
  }

  // Evaluate each of the 168 hourly slots.
  const cells: CoverageCellDto[] = new Array<CoverageCellDto>(HOURS_PER_WEEK);
  let coveredHours = 0;
  let uncoveredHours = 0;
  let overlapHours = 0;

  for (let slotIndex = 0; slotIndex < HOURS_PER_WEEK; slotIndex += 1) {
    const dayOfWeek = Math.floor(slotIndex / 24);
    const hour = slotIndex % 24;
    const coveringShifts: CoverageSlotShiftRefDto[] = [];

    for (const shift of activeShifts) {
      const projection = tzProjections.get(shift.timezone)!;
      let activeInSlot = false;
      const empEntry = employeeAccum.get(shift.employeeId)!;

      for (let q = 0; q < 4; q += 1) {
        const tick = slotIndex * 4 + q;
        const point = projection[tick];
        if (
          isShiftActiveAtLocalPoint(
            shift,
            point.dayOfWeek,
            point.minuteOfDay,
            shift.daySet,
          )
        ) {
          activeInSlot = true;
          empEntry.coveredTicks.add(tick);
        }
      }

      if (activeInSlot) {
        coveringShifts.push({
          shiftId: shift.id,
          shiftName: shift.name,
          employeeId: shift.employeeId,
          employeeName: shift.employeeName ?? null,
          roleSlot: shift.roleSlot,
        });
      }
    }

    const shiftCount = coveringShifts.length;
    let status: CoverageCellStatus;
    if (shiftCount === 0) {
      status = "uncovered";
      uncoveredHours += 1;
    } else if (shiftCount === 1) {
      status = "covered";
      coveredHours += 1;
    } else {
      status = "overlap";
      coveredHours += 1;
      overlapHours += 1;
    }

    cells[slotIndex] = {
      slotIndex,
      dayOfWeek,
      hour,
      status,
      shiftCount,
      shifts: coveringShifts,
    };
  }

  // Build contiguous gapRanges and overlapRanges.
  const gapRanges = buildContiguousRanges(cells, "uncovered");
  const overlapRanges = buildContiguousRanges(cells, "overlap");

  // Compute per-employee weekly duty load and overload warnings (> 84h/wk).
  const employeeLoads: EmployeeWeeklyLoadDto[] = Array.from(
    employeeAccum.values(),
  )
    .map((entry) => {
      const hoursPerWeek =
        Math.round((entry.coveredTicks.size / 4) * 100) / 100;
      return {
        employeeId: entry.employeeId,
        employeeName: entry.employeeName,
        hoursPerWeek,
        shiftCount: entry.shiftIds.size,
        roleSlots: Array.from(entry.roleSlots).sort(),
        overloadWarning: hoursPerWeek > EMPLOYEE_WEEKLY_OVERLOAD_HOURS,
      };
    })
    .sort((a, b) => {
      if (b.hoursPerWeek !== a.hoursPerWeek) {
        return b.hoursPerWeek - a.hoursPerWeek;
      }
      return a.employeeId.localeCompare(b.employeeId);
    });

  const overloadedEmployeeIds = employeeLoads
    .filter((entry) => entry.overloadWarning)
    .map((entry) => entry.employeeId);

  const coveragePct =
    Math.round((coveredHours / HOURS_PER_WEEK) * 10_000) / 100;

  return {
    targetTimezone,
    roleSlotFilter: slotFilter,
    projectId,
    referenceWeekStartIso: new Date(referenceWeekStartUtcMs).toISOString(),
    totalHours: HOURS_PER_WEEK,
    coveredHours,
    uncoveredHours,
    overlapHours,
    coveragePct,
    activeShiftCount: activeShifts.length,
    cells,
    gapRanges,
    overlapRanges,
    employeeLoads,
    overloadedEmployeeIds,
    generatedAt: now.toISOString(),
  };
}

function buildContiguousRanges(
  cells: readonly CoverageCellDto[],
  targetStatus: "uncovered" | "overlap",
): CoverageRangeDto[] {
  const ranges: CoverageRangeDto[] = [];
  let idx = 0;
  while (idx < cells.length) {
    if (cells[idx].status !== targetStatus) {
      idx += 1;
      continue;
    }
    const startSlot = idx;
    let maxConcurrency = cells[idx].shiftCount;
    const shiftIds = new Set<string>();
    while (idx < cells.length && cells[idx].status === targetStatus) {
      if (cells[idx].shiftCount > maxConcurrency) {
        maxConcurrency = cells[idx].shiftCount;
      }
      for (const s of cells[idx].shifts) {
        shiftIds.add(s.shiftId);
      }
      idx += 1;
    }
    const endSlot = idx;
    const wrappedEnd = endSlot % HOURS_PER_WEEK;
    const range: CoverageRangeDto = {
      startSlot,
      endSlot,
      startDayOfWeek: Math.floor(startSlot / 24),
      startHour: startSlot % 24,
      endDayOfWeek: Math.floor(wrappedEnd / 24),
      endHour: wrappedEnd % 24,
      durationHours: endSlot - startSlot,
    };
    if (targetStatus === "overlap") {
      range.maxConcurrency = maxConcurrency;
      range.shiftIds = Array.from(shiftIds).sort();
    }
    ranges.push(range);
  }
  return ranges;
}

// ─── Automated Handoff Briefing Synthesizer ─────────────────────────────────

/**
 * Deterministically compiles a secret-scrubbed shift handoff briefing
 * (Markdown + structured JSON + `contentSha256 = sha256(utf8(markdown))`).
 */
export function synthesizeShiftHandoffBrief(
  input: SynthesizeHandoffBriefInput,
): SynthesizedShiftHandoffBrief {
  const generatedAtIso = toIsoString(
    input.generatedAt,
    new Date().toISOString(),
  );
  const windowHours = clampWindowHours(input.windowHours);
  const roleSlot = input.roleSlot ?? null;
  const projectId = input.projectId ?? null;

  const incomingEmployee: HandoffEmployeeRefDto = {
    id: input.incomingEmployee.id,
    name:
      scrubSingleLine(input.incomingEmployee.name ?? "", 120) ||
      input.incomingEmployee.id,
  };

  const outgoingEmployee: HandoffEmployeeRefDto | null = input.outgoingEmployee
    ? {
        id: input.outgoingEmployee.id,
        name:
          scrubSingleLine(input.outgoingEmployee.name ?? "", 120) ||
          input.outgoingEmployee.id,
      }
    : null;

  const outgoingNote =
    typeof input.outgoingNote === "string"
      ? scrubMultiLine(input.outgoingNote, MAX_OUTGOING_NOTE_LENGTH) || null
      : null;

  const degradedSources = Array.from(
    new Set(
      (input.degradedSources ?? [])
        .map((src) => scrubSingleLine(String(src), 64))
        .filter((src) => src.length > 0),
    ),
  ).sort();

  const openIncidents: HandoffOpenIncidentDto[] = (input.openWarRooms ?? [])
    .map((room) => {
      const id = scrubSingleLine(String(room.id ?? ""), 64);
      const title = scrubSingleLine(String(room.title ?? ""), 200) || id;
      const severity =
        scrubSingleLine(String(room.severity ?? "SEV2"), 16).toUpperCase() ||
        "SEV2";
      const status =
        scrubSingleLine(String(room.status ?? "open"), 24).toLowerCase() ||
        "open";
      const summary = room.summary
        ? scrubSingleLine(String(room.summary), 280)
        : "";
      const dto: HandoffOpenIncidentDto = {
        id,
        title,
        severity,
        status,
        updatedAt: toIsoString(room.updatedAt, generatedAtIso),
      };
      if (summary) dto.summary = summary;
      return dto;
    })
    .filter((item) => item.id.length > 0)
    .sort((a, b) => {
      const sevDiff =
        (INCIDENT_SEVERITY_RANK[a.severity] ?? 9) -
        (INCIDENT_SEVERITY_RANK[b.severity] ?? 9);
      if (sevDiff !== 0) return sevDiff;
      const timeDiff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      if (timeDiff !== 0) return timeDiff;
      return a.id.localeCompare(b.id);
    });

  const pendingApprovals: HandoffPendingApprovalDto[] = (
    input.pendingApprovals ?? []
  )
    .map((apr) => {
      const id = scrubSingleLine(String(apr.id ?? ""), 128);
      const toolName =
        scrubSingleLine(String(apr.toolName ?? ""), 120) || "unknown";
      const sessionId = scrubSingleLine(String(apr.sessionId ?? ""), 128);
      const waitingMinutes =
        typeof apr.waitingMinutes === "number" &&
        Number.isFinite(apr.waitingMinutes) &&
        apr.waitingMinutes > 0
          ? Math.floor(apr.waitingMinutes)
          : 0;
      const reason = apr.reason ? scrubSingleLine(String(apr.reason), 200) : "";
      const dto: HandoffPendingApprovalDto = {
        id,
        toolName,
        sessionId,
        waitingMinutes,
      };
      if (reason) dto.reason = reason;
      return dto;
    })
    .filter((item) => item.id.length > 0)
    .sort((a, b) => {
      if (b.waitingMinutes !== a.waitingMinutes) {
        return b.waitingMinutes - a.waitingMinutes;
      }
      return a.id.localeCompare(b.id);
    });

  const failedRuns: HandoffFailedRunDto[] = (input.failedTasks ?? [])
    .map((run) => {
      const executionId = scrubSingleLine(String(run.executionId ?? ""), 128);
      const taskId = scrubSingleLine(String(run.taskId ?? ""), 128);
      const taskName =
        scrubSingleLine(String(run.taskName ?? ""), 160) || taskId;
      const errorPreview = run.errorPreview
        ? scrubSingleLine(String(run.errorPreview), 240)
        : "";
      const dto: HandoffFailedRunDto = {
        executionId,
        taskId,
        taskName,
        failedAt: toIsoString(run.failedAt, generatedAtIso),
      };
      if (typeof run.exitCode === "number" && Number.isFinite(run.exitCode)) {
        dto.exitCode = Math.trunc(run.exitCode);
      }
      if (errorPreview) dto.errorPreview = errorPreview;
      return dto;
    })
    .filter((item) => item.executionId.length > 0 && item.taskId.length > 0)
    .sort((a, b) => {
      const timeDiff = Date.parse(b.failedAt) - Date.parse(a.failedAt);
      if (timeDiff !== 0) return timeDiff;
      return a.executionId.localeCompare(b.executionId);
    });

  const recentDutyItems: HandoffDutyItemDto[] = (input.recentDutyItems ?? [])
    .map((item) => {
      const id = scrubSingleLine(String(item.id ?? ""), 128);
      const title = scrubSingleLine(String(item.title ?? ""), 200) || id;
      const state =
        scrubSingleLine(String(item.state ?? "assigned"), 32).toLowerCase() ||
        "assigned";
      const employeeId = scrubSingleLine(String(item.employeeId ?? ""), 128);
      const priority =
        typeof item.priority === "number" && Number.isFinite(item.priority)
          ? Math.trunc(item.priority)
          : 0;
      return {
        id,
        title,
        state,
        employeeId,
        priority,
        slaAt: toIsoOrNull(item.slaAt),
        updatedAt: toIsoString(item.updatedAt, generatedAtIso),
      };
    })
    .filter((item) => item.id.length > 0)
    .sort((a, b) => {
      const stateDiff =
        (DUTY_STATE_URGENCY_RANK[a.state] ?? 9) -
        (DUTY_STATE_URGENCY_RANK[b.state] ?? 9);
      if (stateDiff !== 0) return stateDiff;
      if (b.priority !== a.priority) return b.priority - a.priority;
      const timeDiff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      if (timeDiff !== 0) return timeDiff;
      return a.id.localeCompare(b.id);
    });

  // Compute operational risk level and prioritized action checklist.
  const sev1Count = openIncidents.filter((i) => i.severity === "SEV1").length;
  const sev2Count = openIncidents.filter((i) => i.severity === "SEV2").length;
  const longestApprovalWait = pendingApprovals.reduce(
    (max, apr) => Math.max(max, apr.waitingMinutes),
    0,
  );
  const escalatedDutyCount = recentDutyItems.filter(
    (item) => item.state === "escalated",
  ).length;
  const blockedOrFailedDutyCount = recentDutyItems.filter(
    (item) => item.state === "blocked" || item.state === "failed",
  ).length;
  const activeDutyCount = recentDutyItems.filter(
    (item) => item.state !== "done" && item.state !== "cancelled",
  ).length;

  let riskLevel: HandoffRiskLevel = "low";
  if (
    sev1Count > 0 ||
    sev2Count >= 2 ||
    longestApprovalWait >= 120 ||
    failedRuns.length >= 5 ||
    escalatedDutyCount > 0
  ) {
    riskLevel = "critical";
  } else if (
    sev2Count > 0 ||
    pendingApprovals.length >= 3 ||
    longestApprovalWait >= 30 ||
    failedRuns.length >= 2 ||
    blockedOrFailedDutyCount > 0
  ) {
    riskLevel = "high";
  } else if (
    openIncidents.length > 0 ||
    pendingApprovals.length > 0 ||
    failedRuns.length > 0 ||
    activeDutyCount > 0 ||
    degradedSources.length > 0
  ) {
    riskLevel = "medium";
  }

  const actionChecklist: HandoffChecklistItemDto[] = [];

  if (openIncidents.length > 0) {
    const top = openIncidents[0];
    const severity: HandoffRiskLevel =
      sev1Count > 0 || sev2Count >= 2
        ? "critical"
        : sev2Count > 0
          ? "high"
          : "medium";
    actionChecklist.push({
      id: "handoff-open-incidents",
      severity,
      category: "incident",
      title: `Assume command of ${openIncidents.length} active incident war room(s)`,
      detail: `Highest priority: [${top.severity}] ${top.title} (${top.status}). Verify mitigation status and timeline ownership.`,
    });
  }

  if (pendingApprovals.length > 0) {
    const severity: HandoffRiskLevel =
      longestApprovalWait >= 120 || pendingApprovals.length >= 10
        ? "critical"
        : longestApprovalWait >= 30 || pendingApprovals.length >= 3
          ? "high"
          : "medium";
    actionChecklist.push({
      id: "handoff-pending-approvals",
      severity,
      category: "approval",
      title: `Review ${pendingApprovals.length} pending agent tool approval(s)`,
      detail: `Longest waiting approval: ${longestApprovalWait} min (${pendingApprovals[0].toolName}). Resolve to unblock paused automation.`,
    });
  }

  if (failedRuns.length > 0) {
    const severity: HandoffRiskLevel =
      failedRuns.length >= 5
        ? "critical"
        : failedRuns.length >= 2
          ? "high"
          : "medium";
    actionChecklist.push({
      id: "handoff-failed-runs",
      severity,
      category: "execution",
      title: `Investigate ${failedRuns.length} unresolved failed task execution(s) in last ${windowHours}h`,
      detail: `Most recent failure: ${failedRuns[0].taskName} (exec ${failedRuns[0].executionId}). Triage root cause and verify recovery.`,
    });
  }

  if (activeDutyCount > 0) {
    const severity: HandoffRiskLevel =
      escalatedDutyCount > 0
        ? "critical"
        : blockedOrFailedDutyCount > 0
          ? "high"
          : "medium";
    actionChecklist.push({
      id: "handoff-duty-items",
      severity,
      category: "duty_item",
      title: `Track ${activeDutyCount} active digital employee work item(s)`,
      detail:
        escalatedDutyCount > 0 || blockedOrFailedDutyCount > 0
          ? `${escalatedDutyCount} escalated, ${blockedOrFailedDutyCount} blocked/failed. Prioritize SLA-sensitive items first.`
          : `Confirm continuity of ongoing work items assigned across the watch boundary.`,
    });
  }

  if (outgoingNote) {
    actionChecklist.push({
      id: "handoff-outgoing-note",
      severity: "low",
      category: "note",
      title: "Review outgoing shift remarks",
      detail:
        "Confirm operational context and pending follow-ups noted by the outgoing watch.",
    });
  }

  if (degradedSources.length > 0) {
    actionChecklist.push({
      id: "handoff-degraded-telemetry",
      severity: "medium",
      category: "telemetry",
      title: `Manually verify ${degradedSources.length} degraded telemetry source(s)`,
      detail: `Unavailable during snapshot: ${degradedSources.join(", ")}. Confirm live status in control plane.`,
    });
  }

  if (actionChecklist.length === 0) {
    actionChecklist.push({
      id: "handoff-all-clear",
      severity: "low",
      category: "note",
      title: "All operational indicators nominal",
      detail: `No open incidents, pending approvals, or unresolved failures detected in the last ${windowHours}h. Continue standard watch.`,
    });
  }

  actionChecklist.sort(
    (a, b) =>
      RISK_LEVEL_RANK[a.severity] - RISK_LEVEL_RANK[b.severity] ||
      a.id.localeCompare(b.id),
  );

  const briefJson: ShiftHandoffBriefJsonDto = {
    schemaVersion: SHIFT_HANDOFF_BRIEF_SCHEMA_VERSION,
    generatedAt: generatedAtIso,
    windowHours,
    roleSlot,
    projectId,
    outgoingEmployee,
    incomingEmployee,
    riskLevel,
    openIncidents,
    pendingApprovals,
    failedRuns,
    recentDutyItems,
    actionChecklist,
    outgoingNote,
    degradedSources,
  };

  const rawMarkdown = renderShiftHandoffMarkdown(briefJson);
  const summaryMarkdown =
    sanitizeSecrets(rawMarkdown, { maxLength: 100_000 }).trimEnd() + "\n";
  const contentSha256 = createHash("sha256")
    .update(summaryMarkdown, "utf8")
    .digest("hex");

  return {
    summaryMarkdown,
    briefJson,
    contentSha256,
    riskLevel,
  };
}

function renderShiftHandoffMarkdown(brief: ShiftHandoffBriefJsonDto): string {
  const lines: string[] = [];

  lines.push("# Digital Employee Shift Handoff Briefing");
  lines.push("");
  lines.push(`- **Generated At**: \`${brief.generatedAt}\``);
  lines.push(`- **Risk Level**: \`${brief.riskLevel.toUpperCase()}\``);
  lines.push(`- **Lookback Window**: ${brief.windowHours}h`);
  if (brief.roleSlot) {
    lines.push(`- **Duty Role Slot**: \`${brief.roleSlot}\``);
  }
  if (brief.projectId) {
    lines.push(`- **Project ID**: \`${brief.projectId}\``);
  }
  lines.push(
    `- **Outgoing Digital Employee**: ${
      brief.outgoingEmployee
        ? `${escapeMarkdownCell(brief.outgoingEmployee.name)} (\`${brief.outgoingEmployee.id}\`)`
        : "_None (fresh watch start)_"
    }`,
  );
  lines.push(
    `- **Incoming Digital Employee**: ${escapeMarkdownCell(brief.incomingEmployee.name)} (\`${brief.incomingEmployee.id}\`)`,
  );
  lines.push("");

  // 1. Action Checklist
  lines.push(`## Action Checklist (${brief.actionChecklist.length})`);
  lines.push("");
  for (const item of brief.actionChecklist) {
    lines.push(
      `- [ ] **[${item.severity.toUpperCase()}]** ${item.title} — ${item.detail}`,
    );
  }
  lines.push("");

  // 2. Outgoing Remarks
  if (brief.outgoingNote) {
    lines.push("## Outgoing Shift Remarks");
    lines.push("");
    for (const noteLine of brief.outgoingNote.split("\n")) {
      lines.push(`> ${noteLine}`);
    }
    lines.push("");
  }

  // 3. Open Incident War Rooms
  lines.push(`## Open Incident War Rooms (${brief.openIncidents.length})`);
  lines.push("");
  if (brief.openIncidents.length === 0) {
    lines.push("_No open incident war rooms._");
  } else {
    lines.push("| Severity | Status | Title | Updated At | Summary |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const inc of brief.openIncidents) {
      lines.push(
        `| \`${escapeMarkdownCell(inc.severity)}\` | \`${escapeMarkdownCell(inc.status)}\` | ${escapeMarkdownCell(inc.title)} | \`${escapeMarkdownCell(inc.updatedAt)}\` | ${inc.summary ? escapeMarkdownCell(inc.summary) : "-"} |`,
      );
    }
  }
  lines.push("");

  // 4. Pending Approvals
  lines.push(`## Pending Agent Approvals (${brief.pendingApprovals.length})`);
  lines.push("");
  if (brief.pendingApprovals.length === 0) {
    lines.push("_No pending agent tool approvals._");
  } else {
    lines.push("| Approval ID | Tool | Session | Waiting (min) | Reason |");
    lines.push("| --- | --- | --- | ---: | --- |");
    for (const apr of brief.pendingApprovals) {
      lines.push(
        `| \`${escapeMarkdownCell(apr.id)}\` | \`${escapeMarkdownCell(apr.toolName)}\` | \`${escapeMarkdownCell(apr.sessionId)}\` | ${apr.waitingMinutes} | ${apr.reason ? escapeMarkdownCell(apr.reason) : "-"} |`,
      );
    }
  }
  lines.push("");

  // 5. Failed Runs
  lines.push(`## Unresolved Failed Runs (${brief.failedRuns.length})`);
  lines.push("");
  if (brief.failedRuns.length === 0) {
    lines.push(
      `_No unresolved task failures in the last ${brief.windowHours}h._`,
    );
  } else {
    lines.push(
      "| Task | Execution ID | Exit Code | Failed At | Error Preview |",
    );
    lines.push("| --- | --- | ---: | --- | --- |");
    for (const run of brief.failedRuns) {
      const exitCell = run.exitCode !== undefined ? String(run.exitCode) : "-";
      lines.push(
        `| ${escapeMarkdownCell(run.taskName)} | \`${escapeMarkdownCell(run.executionId)}\` | ${exitCell} | \`${escapeMarkdownCell(run.failedAt)}\` | ${run.errorPreview ? escapeMarkdownCell(run.errorPreview) : "-"} |`,
      );
    }
  }
  lines.push("");

  // 6. Recent Duty Work Items
  lines.push(`## Recent Duty Work Items (${brief.recentDutyItems.length})`);
  lines.push("");
  if (brief.recentDutyItems.length === 0) {
    lines.push("_No active or recent duty work items._");
  } else {
    lines.push(
      "| Work Item | State | Priority | Employee | SLA | Updated At |",
    );
    lines.push("| --- | --- | ---: | --- | --- | --- |");
    for (const item of brief.recentDutyItems) {
      lines.push(
        `| ${escapeMarkdownCell(item.title)} | \`${escapeMarkdownCell(item.state)}\` | ${item.priority} | \`${escapeMarkdownCell(item.employeeId)}\` | ${item.slaAt ? `\`${escapeMarkdownCell(item.slaAt)}\`` : "-"} | \`${escapeMarkdownCell(item.updatedAt)}\` |`,
      );
    }
  }
  lines.push("");

  // 7. Degraded Sources
  if (brief.degradedSources.length > 0) {
    lines.push(
      `> **Degraded Telemetry Sources**: \`${brief.degradedSources.join(", ")}\` (snapshot queries fell back fail-open; verify manually).`,
    );
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}

/** Formats a coverage day/hour pair into a concise human label (e.g. `Mon 09:00`). */
export function formatCoverageSlotLabel(
  dayOfWeek: number,
  hour: number,
): string {
  const day = DAY_LABELS[((dayOfWeek % 7) + 7) % 7] ?? "Sun";
  const hh = String(((hour % 24) + 24) % 24).padStart(2, "0");
  return `${day} ${hh}:00`;
}
