// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 984 > 900、analyzeScheduleCollisions@L791 函数体 310 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import * as nodeCron from "node-cron";

import {
  isCron5FieldInBounds,
  normalizeCron5Field,
} from "../task/cron-normalize.util";
import { isValidTimeZone } from "../task/maintenance-window.util";
import type {
  ActiveMatchedWindowDto,
  ActiveWindowEvaluationDto,
  CalendarDayBucketDto,
  CalendarWindowOccurrenceDto,
  CollidingTaskSummaryDto,
  MaintenanceCalendarSummaryDto,
} from "./dto/maintenance-window-response.dto";
import {
  MaintenanceWindowMode,
  MaintenanceWindowScheduleType,
} from "./entities/maintenance-window.entity";

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const NUMERIC_FIELD_RE = /^[\d*,\-/]+$/;
const FIELD_PART_RE = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/;
const MAX_SAMPLE_COLLISIONS_PER_TASK = 10;
const MAX_RAW_OCCURRENCES_PER_WINDOW = 2_000;

const WEEKDAY_TO_NUMBER: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const MODE_SEVERITY: Readonly<Record<MaintenanceWindowMode, number>> = {
  [MaintenanceWindowMode.FREEZE_BLOCK]: 3,
  [MaintenanceWindowMode.REQUIRE_APPROVAL]: 2,
  [MaintenanceWindowMode.ADVISORY]: 1,
};

export interface MaintenanceWindowSpec {
  id: string;
  name: string;
  mode: MaintenanceWindowMode;
  scheduleType: MaintenanceWindowScheduleType;
  enabled: boolean;
  timezone: string;
  startsAt: Date | null;
  endsAt: Date | null;
  cronExpr: string | null;
  durationMinutes: number | null;
  projectId: string | null;
  taskTags: string[];
  allowEmergencyOverride: boolean;
}

export interface ScheduledTaskSpec {
  id: string;
  name: string;
  projectId: string | null;
  triggerType: string;
  cronExpression: string | null;
  fixedRate: number | null;
  timezone: string | null;
  lastTriggerTime: Date | null;
  tags: string[];
}

export interface ParsedCron5 {
  canonical: string;
  minute: Set<number>;
  sortedMinutes: number[];
  hour: Set<number>;
  dayOfMonth: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
  domAll: boolean;
  dowAll: boolean;
}

interface WallClockWithOffset {
  month: number;
  dayOfMonth: number;
  dayOfWeek: number;
  hour: number;
  minute: number;
  offsetMinutes: number;
}

export interface WallClockSegment {
  epochMinStart: number;
  epochMinEnd: number;
  month: number;
  dayOfMonth: number;
  dayOfWeek: number;
  hour: number;
  wallMinuteStart: number;
}

export interface WindowOccurrenceInterval {
  window: MaintenanceWindowSpec;
  startsAtMs: number;
  endsAtMs: number;
  occurrenceStartsAtMs: number;
  occurrenceEndsAtMs: number;
}

export interface ScheduleCollisionAnalysis {
  summary: MaintenanceCalendarSummaryDto;
  windows: CalendarWindowOccurrenceDto[];
  collidingTasks: CollidingTaskSummaryDto[];
  dailyBuckets: CalendarDayBucketDto[];
}

interface DisjointPolicySegment {
  startMs: number;
  endMs: number;
  mode: MaintenanceWindowMode;
  occurrenceIndices: number[];
  windowIds: string[];
}

const ZONE_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat | null>();
const ZONE_FORMATTER_CACHE_MAX = 64;

function getZoneFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const key = timeZone.trim();
  if (!key) return null;
  if (ZONE_FORMATTER_CACHE.has(key)) {
    return ZONE_FORMATTER_CACHE.get(key) ?? null;
  }
  let fmt: Intl.DateTimeFormat | null = null;
  try {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: key,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
    });
  } catch {
    fmt = null;
  }
  if (ZONE_FORMATTER_CACHE.size >= ZONE_FORMATTER_CACHE_MAX) {
    ZONE_FORMATTER_CACHE.clear();
  }
  ZONE_FORMATTER_CACHE.set(key, fmt);
  return fmt;
}

function parseFieldSet(
  raw: string,
  min: number,
  max: number,
): Set<number> | null {
  const out = new Set<number>();
  for (const part of raw.split(",")) {
    const m = FIELD_PART_RE.exec(part);
    if (!m) return null;
    const step = m[3] !== undefined ? parseInt(m[3], 10) : 1;
    if (!Number.isInteger(step) || step < 1) return null;
    let lo = min;
    let hi = max;
    if (m[1] !== "*") {
      lo = parseInt(m[1], 10);
      hi =
        m[2] !== undefined ? parseInt(m[2], 10) : m[3] !== undefined ? max : lo;
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null;
      if (lo < min || hi > max || lo > hi) return null;
    }
    for (let v = lo; v <= hi; v += step) {
      out.add(v);
    }
  }
  return out.size > 0 ? out : null;
}

/** 严格解析本仓标准 5 字段纯数字 Cron（与 scheduler / DTO 同口径）。 */
export function parseMaintenanceCron(expr: unknown): ParsedCron5 | null {
  if (typeof expr !== "string") return null;
  const trimmed = expr.trim();
  if (!trimmed) return null;
  const rawFields = trimmed.split(/\s+/);
  if (rawFields.length !== 5) return null;
  if (!rawFields.every((f) => NUMERIC_FIELD_RE.test(f))) return null;

  const canonical = normalizeCron5Field(trimmed);
  if (
    canonical === null ||
    !isCron5FieldInBounds(canonical) ||
    !nodeCron.validate(canonical)
  ) {
    return null;
  }

  const fields = canonical.split(" ");
  if (fields.length !== 5) return null;

  const minute = parseFieldSet(fields[0], 0, 59);
  const hour = parseFieldSet(fields[1], 0, 23);
  const dayOfMonth = parseFieldSet(fields[2], 1, 31);
  const month = parseFieldSet(fields[3], 1, 12);
  const dayOfWeek = parseFieldSet(fields[4], 0, 7);
  if (!minute || !hour || !dayOfMonth || !month || !dayOfWeek) return null;

  if (dayOfWeek.has(7)) {
    dayOfWeek.add(0);
    dayOfWeek.delete(7);
  }

  return {
    canonical,
    minute,
    sortedMinutes: [...minute].sort((a, b) => a - b),
    hour,
    dayOfMonth,
    month,
    dayOfWeek,
    domAll: fields[2] === "*",
    dowAll: fields[4] === "*",
  };
}

function matchesCronDay(
  parsed: ParsedCron5,
  dayOfMonth: number,
  dayOfWeek: number,
): boolean {
  const domHit = parsed.dayOfMonth.has(dayOfMonth);
  const dowHit = parsed.dayOfWeek.has(dayOfWeek);
  if (parsed.domAll && parsed.dowAll) return true;
  if (parsed.domAll) return dowHit;
  if (parsed.dowAll) return domHit;
  return domHit && dowHit;
}

function extractWallClockWithOffset(
  epochMin: number,
  zoneFmt: Intl.DateTimeFormat | null,
): WallClockWithOffset {
  const d = new Date(epochMin * MS_PER_MINUTE);
  if (!zoneFmt) {
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const dayOfMonth = d.getUTCDate();
    const hour = d.getUTCHours();
    const minute = d.getUTCMinutes();
    const dayOfWeek = d.getUTCDay();
    const wallUtcMin = Math.floor(
      Date.UTC(year, month - 1, dayOfMonth, hour, minute) / MS_PER_MINUTE,
    );
    return {
      month,
      dayOfMonth,
      dayOfWeek,
      hour,
      minute,
      offsetMinutes: wallUtcMin - epochMin,
    };
  }

  let year = 1970;
  let month = 1;
  let dayOfMonth = 1;
  let hour = 0;
  let minute = 0;
  let dayOfWeek = 0;
  for (const p of zoneFmt.formatToParts(d)) {
    switch (p.type) {
      case "year":
        year = Number(p.value);
        break;
      case "month":
        month = Number(p.value);
        break;
      case "day":
        dayOfMonth = Number(p.value);
        break;
      case "hour": {
        const h = Number(p.value);
        hour = h === 24 ? 0 : h;
        break;
      }
      case "minute":
        minute = Number(p.value);
        break;
      case "weekday":
        dayOfWeek = WEEKDAY_TO_NUMBER[p.value] ?? 0;
        break;
    }
  }
  const wallUtcMin = Math.floor(
    Date.UTC(year, month - 1, dayOfMonth, hour, minute) / MS_PER_MINUTE,
  );
  return {
    month,
    dayOfMonth,
    dayOfWeek,
    hour,
    minute,
    offsetMinutes: wallUtcMin - epochMin,
  };
}

/**
 * 构建 `[firstEpochMin, lastEpochMin]` 闭区间内的时区壁钟恒定小时分段序列。
 * 非 DST 跃变小时每小时仅采样 1 次 `Intl.formatToParts`；DST 切换小时自动降级逐分钟精确提取，
 * 兼容半小时/45 分钟偏移时区（如 Asia/Kolkata、Asia/Kathmandu）与夏令时正反向跳变。
 */
export function buildWallClockSegments(
  firstEpochMin: number,
  lastEpochMin: number,
  timeZone?: string | null,
): WallClockSegment[] {
  if (firstEpochMin > lastEpochMin) return [];
  const trimmedTz = timeZone?.trim() || "UTC";
  const zoneFmt =
    trimmedTz === "UTC" || trimmedTz === "Etc/UTC"
      ? null
      : isValidTimeZone(trimmedTz)
        ? getZoneFormatter(trimmedTz)
        : null;

  const segments: WallClockSegment[] = [];

  for (let cur = firstEpochMin; cur <= lastEpochMin;) {
    const chunkEnd = Math.min(cur + 59, lastEpochMin);
    const startWall = extractWallClockWithOffset(cur, zoneFmt);
    const afterChunkWall = extractWallClockWithOffset(chunkEnd + 1, zoneFmt);

    if (startWall.offsetMinutes === afterChunkWall.offsetMinutes) {
      const seg1Len = Math.min(chunkEnd - cur + 1, 60 - startWall.minute);
      const seg1End = cur + seg1Len - 1;
      segments.push({
        epochMinStart: cur,
        epochMinEnd: seg1End,
        month: startWall.month,
        dayOfMonth: startWall.dayOfMonth,
        dayOfWeek: startWall.dayOfWeek,
        hour: startWall.hour,
        wallMinuteStart: startWall.minute,
      });

      if (seg1End < chunkEnd) {
        const seg2Start = seg1End + 1;
        const shifted = new Date(
          (seg2Start + startWall.offsetMinutes) * MS_PER_MINUTE,
        );
        segments.push({
          epochMinStart: seg2Start,
          epochMinEnd: chunkEnd,
          month: shifted.getUTCMonth() + 1,
          dayOfMonth: shifted.getUTCDate(),
          dayOfWeek: shifted.getUTCDay(),
          hour: shifted.getUTCHours(),
          wallMinuteStart: shifted.getUTCMinutes(),
        });
      }
    } else {
      // DST 切换小时：逐分钟提取并合并连续同小时分段
      for (let m = cur; m <= chunkEnd; m++) {
        const w = extractWallClockWithOffset(m, zoneFmt);
        const prev = segments[segments.length - 1];
        if (
          prev &&
          prev.epochMinEnd + 1 === m &&
          prev.month === w.month &&
          prev.dayOfMonth === w.dayOfMonth &&
          prev.dayOfWeek === w.dayOfWeek &&
          prev.hour === w.hour &&
          prev.wallMinuteStart + (prev.epochMinEnd - prev.epochMinStart) + 1 ===
            w.minute
        ) {
          prev.epochMinEnd = m;
        } else {
          segments.push({
            epochMinStart: m,
            epochMinEnd: m,
            month: w.month,
            dayOfMonth: w.dayOfMonth,
            dayOfWeek: w.dayOfWeek,
            hour: w.hour,
            wallMinuteStart: w.minute,
          });
        }
      }
    }
    cur = chunkEnd + 1;
  }

  return segments;
}

/** 展开 Cron 在半开区间 `[rangeStartMs, rangeEndMs)` 内的所有触发时刻（epoch ms，升序）。 */
export function expandCronFireTimes(
  cronExpr: string,
  timeZone: string | null | undefined,
  rangeStartMs: number,
  rangeEndMs: number,
  segmentCache?: Map<string, WallClockSegment[]>,
): number[] {
  if (rangeEndMs <= rangeStartMs) return [];
  const parsed = parseMaintenanceCron(cronExpr);
  if (!parsed) return [];

  const firstEpochMin = Math.ceil(rangeStartMs / MS_PER_MINUTE);
  const lastEpochMin = Math.floor((rangeEndMs - 1) / MS_PER_MINUTE);
  if (firstEpochMin > lastEpochMin) return [];

  const tzKey = timeZone?.trim() || "UTC";
  const cacheKey = `${tzKey}|${firstEpochMin}|${lastEpochMin}`;
  let segments = segmentCache?.get(cacheKey);
  if (!segments) {
    segments = buildWallClockSegments(firstEpochMin, lastEpochMin, tzKey);
    segmentCache?.set(cacheKey, segments);
  }

  const hits: number[] = [];
  for (const seg of segments) {
    if (!parsed.month.has(seg.month)) continue;
    if (!matchesCronDay(parsed, seg.dayOfMonth, seg.dayOfWeek)) continue;
    if (!parsed.hour.has(seg.hour)) continue;
    const segMinEnd =
      seg.wallMinuteStart + (seg.epochMinEnd - seg.epochMinStart);
    for (const m of parsed.sortedMinutes) {
      if (m < seg.wallMinuteStart) continue;
      if (m > segMinEnd) break;
      hits.push(
        (seg.epochMinStart + (m - seg.wallMinuteStart)) * MS_PER_MINUTE,
      );
    }
  }
  return hits;
}

/** 规范化标签列表：去空白、去空项、保留首次大小写同时按小写去重。 */
export function normalizeTags(
  raw: readonly string[] | null | undefined,
): string[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/** 解析 PostgreSQL `simple-array` 文本或数组列为规范化标签集合。 */
export function parseSimpleArrayTags(
  ...sources: Array<string | string[] | null | undefined>
): string[] {
  const flat: string[] = [];
  for (const src of sources) {
    if (!src) continue;
    if (Array.isArray(src)) {
      for (const s of src) {
        if (typeof s === "string") flat.push(...s.split(","));
      }
    } else if (typeof src === "string") {
      flat.push(...src.split(","));
    }
  }
  return normalizeTags(flat);
}

/** 判断目标任务/编排是否落入维护窗口的 projectId + taskTags 作用域。 */
export function matchesWindowScope(
  window: Pick<MaintenanceWindowSpec, "projectId" | "taskTags">,
  targetProjectId: string | null,
  targetTags: readonly string[],
): boolean {
  if (window.projectId !== null) {
    if (!targetProjectId || targetProjectId !== window.projectId) {
      return false;
    }
  }
  const windowTags = normalizeTags(window.taskTags);
  if (windowTags.length === 0) {
    return true;
  }
  if (targetTags.length === 0) {
    return false;
  }
  const targetSet = new Set(targetTags.map((t) => t.trim().toLowerCase()));
  return windowTags.some((wt) => targetSet.has(wt.toLowerCase()));
}

/** 展开单个维护窗口与半开区间 `[rangeStartMs, rangeEndMs)` 相交的所有实例段。 */
export function expandWindowOccurrences(
  window: MaintenanceWindowSpec,
  rangeStartMs: number,
  rangeEndMs: number,
  segmentCache?: Map<string, WallClockSegment[]>,
): WindowOccurrenceInterval[] {
  if (rangeEndMs <= rangeStartMs) return [];

  if (window.scheduleType === MaintenanceWindowScheduleType.ONE_TIME) {
    if (!window.startsAt || !window.endsAt) return [];
    const s = window.startsAt.getTime();
    const e = window.endsAt.getTime();
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return [];
    if (s >= rangeEndMs || e <= rangeStartMs) return [];
    return [
      {
        window,
        startsAtMs: Math.max(s, rangeStartMs),
        endsAtMs: Math.min(e, rangeEndMs),
        occurrenceStartsAtMs: s,
        occurrenceEndsAtMs: e,
      },
    ];
  }

  // recurring
  if (
    !window.cronExpr ||
    !window.durationMinutes ||
    window.durationMinutes < 1
  ) {
    return [];
  }
  const durationMs = window.durationMinutes * MS_PER_MINUTE;
  // 回看 durationMs，确保在 rangeStartMs 之前开启、但延续到 rangeStartMs 之后的实例不被漏掉
  const searchStartMs = rangeStartMs - durationMs + 1;
  const fireStarts = expandCronFireTimes(
    window.cronExpr,
    window.timezone,
    searchStartMs,
    rangeEndMs,
    segmentCache,
  );
  if (fireStarts.length === 0) return [];

  const raw: WindowOccurrenceInterval[] = [];
  for (const s of fireStarts) {
    const e = s + durationMs;
    if (e <= rangeStartMs || s >= rangeEndMs) continue;
    raw.push({
      window,
      startsAtMs: Math.max(s, rangeStartMs),
      endsAtMs: Math.min(e, rangeEndMs),
      occurrenceStartsAtMs: s,
      occurrenceEndsAtMs: e,
    });
  }

  // 高频重叠窗口保护：若单窗口展开段数超上限则合并重叠实例，保证内存与时间有界
  if (raw.length <= MAX_RAW_OCCURRENCES_PER_WINDOW) {
    return raw;
  }
  const merged: WindowOccurrenceInterval[] = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = raw[i];
    if (curr.startsAtMs <= prev.endsAtMs) {
      prev.endsAtMs = Math.max(prev.endsAtMs, curr.endsAtMs);
      prev.occurrenceEndsAtMs = Math.max(
        prev.occurrenceEndsAtMs,
        curr.occurrenceEndsAtMs,
      );
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

/** 判定单个窗口在指定时刻 `at` 是否正处于激活状态，并返回命中实例的起止区间。 */
export function findActiveOccurrenceAt(
  window: MaintenanceWindowSpec,
  at: Date,
  segmentCache?: Map<string, WallClockSegment[]>,
): { startsAt: Date; endsAt: Date } | null {
  if (!window.enabled) return null;
  const atMs = at.getTime();
  if (!Number.isFinite(atMs)) return null;

  if (window.scheduleType === MaintenanceWindowScheduleType.ONE_TIME) {
    if (!window.startsAt || !window.endsAt) return null;
    const s = window.startsAt.getTime();
    const e = window.endsAt.getTime();
    if (s <= atMs && atMs < e) {
      return { startsAt: new Date(s), endsAt: new Date(e) };
    }
    return null;
  }

  if (
    !window.cronExpr ||
    !window.durationMinutes ||
    window.durationMinutes < 1
  ) {
    return null;
  }
  const durationMs = window.durationMinutes * MS_PER_MINUTE;
  const fireStarts = expandCronFireTimes(
    window.cronExpr,
    window.timezone,
    atMs - durationMs + 1,
    atMs + 1,
    segmentCache,
  );
  if (fireStarts.length === 0) return null;
  const latestStart = fireStarts[fireStarts.length - 1];
  const endsAtMs = latestStart + durationMs;
  if (latestStart <= atMs && atMs < endsAtMs) {
    return { startsAt: new Date(latestStart), endsAt: new Date(endsAtMs) };
  }
  return null;
}

/**
 * 评估指定 `(projectId, tags, at)` 是否处于任一启用维护窗口内，并按严格度汇聚策略：
 * `freeze_block > require_approval > advisory`。
 */
export function evaluateWindowsAt(
  windows: readonly MaintenanceWindowSpec[],
  projectId: string | null,
  tags: readonly string[],
  at: Date,
): ActiveWindowEvaluationDto {
  const normalizedTags = normalizeTags(tags);
  const segmentCache = new Map<string, WallClockSegment[]>();
  const matched: ActiveMatchedWindowDto[] = [];

  for (const w of windows) {
    if (!w.enabled) continue;
    if (!matchesWindowScope(w, projectId, normalizedTags)) continue;
    const activeSpan = findActiveOccurrenceAt(w, at, segmentCache);
    if (!activeSpan) continue;
    matched.push({
      id: w.id,
      name: w.name,
      mode: w.mode,
      scheduleType: w.scheduleType,
      timezone: w.timezone,
      projectId: w.projectId,
      taskTags: normalizeTags(w.taskTags),
      allowEmergencyOverride: w.allowEmergencyOverride,
      activeStartsAt: activeSpan.startsAt.toISOString(),
      activeEndsAt: activeSpan.endsAt.toISOString(),
    });
  }

  matched.sort((a, b) => {
    const sevDiff = MODE_SEVERITY[b.mode] - MODE_SEVERITY[a.mode];
    if (sevDiff !== 0) return sevDiff;
    return b.activeEndsAt.localeCompare(a.activeEndsAt);
  });

  if (matched.length === 0) {
    return {
      evaluatedAt: at.toISOString(),
      projectId,
      tags: normalizedTags,
      active: false,
      effectiveMode: null,
      blocked: false,
      requiresApproval: false,
      allowEmergencyOverride: true,
      nextClearAt: null,
      matchedWindows: [],
    };
  }

  const effectiveMode = matched[0].mode;
  const strictestLayer = matched.filter((m) => m.mode === effectiveMode);
  const allowEmergencyOverride = strictestLayer.every(
    (m) => m.allowEmergencyOverride,
  );
  const maxEndMs = Math.max(
    ...matched.map((m) => new Date(m.activeEndsAt).getTime()),
  );

  return {
    evaluatedAt: at.toISOString(),
    projectId,
    tags: normalizedTags,
    active: true,
    effectiveMode,
    blocked: effectiveMode === MaintenanceWindowMode.FREEZE_BLOCK,
    requiresApproval: effectiveMode === MaintenanceWindowMode.REQUIRE_APPROVAL,
    allowEmergencyOverride,
    nextClearAt: new Date(maxEndMs).toISOString(),
    matchedWindows: matched,
  };
}

/** 将可能重叠的窗口实例扫描线切分为互不相交、各自带有最严格策略的区间段。 */
function buildDisjointPolicySegments(
  occurrences: readonly {
    index: number;
    occurrence: WindowOccurrenceInterval;
  }[],
): DisjointPolicySegment[] {
  if (occurrences.length === 0) return [];
  const pointSet = new Set<number>();
  for (const item of occurrences) {
    pointSet.add(item.occurrence.startsAtMs);
    pointSet.add(item.occurrence.endsAtMs);
  }
  const points = [...pointSet].sort((a, b) => a - b);
  const segments: DisjointPolicySegment[] = [];

  for (let i = 0; i < points.length - 1; i++) {
    const startMs = points[i];
    const endMs = points[i + 1];
    if (endMs <= startMs) continue;

    let bestMode: MaintenanceWindowMode | null = null;
    let bestSev = 0;
    const indices: number[] = [];
    const windowIds = new Set<string>();

    for (const item of occurrences) {
      if (
        item.occurrence.startsAtMs <= startMs &&
        item.occurrence.endsAtMs >= endMs
      ) {
        indices.push(item.index);
        windowIds.add(item.occurrence.window.id);
        const sev = MODE_SEVERITY[item.occurrence.window.mode];
        if (sev > bestSev) {
          bestSev = sev;
          bestMode = item.occurrence.window.mode;
        }
      }
    }

    if (bestMode !== null) {
      segments.push({
        startMs,
        endMs,
        mode: bestMode,
        occurrenceIndices: indices,
        windowIds: [...windowIds],
      });
    }
  }
  return segments;
}

function countFixedRateTicksInInterval(
  firstTickMs: number,
  intervalMs: number,
  startMs: number,
  endMs: number,
): { count: number; kMin: number } {
  if (endMs <= startMs || intervalMs <= 0) return { count: 0, kMin: 0 };
  const kMin = Math.max(0, Math.ceil((startMs - firstTickMs) / intervalMs));
  const kMax = Math.floor((endMs - 1 - firstTickMs) / intervalMs);
  if (kMax < kMin) return { count: 0, kMin };
  return { count: kMax - kMin + 1, kMin };
}

function utcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function utcDayStartMs(ms: number): number {
  return Math.floor(ms / MS_PER_DAY) * MS_PER_DAY;
}

/**
 * 核心冲突推演与日历时间轴计算引擎：
 * - 展开时间范围内所有维护窗口实例；
 * - 精确计算 Cron（含时区/DST）与 FixedRate（O(1) 解析算术）定时任务的碰撞次数与样本；
 * - 通过扫描线去重保证同一执行时刻跨重叠窗口只按最严格策略计数一次；
 * - 输出窗口时间轴、碰撞任务明细与按 UTC 日聚合的日历桶。
 */
export function analyzeScheduleCollisions(params: {
  windows: readonly MaintenanceWindowSpec[];
  tasks: readonly ScheduledTaskSpec[];
  rangeStartMs: number;
  rangeEndMs: number;
  includeDisabledInTimeline?: boolean;
  truncatedTasks?: boolean;
}): ScheduleCollisionAnalysis {
  const {
    windows,
    tasks,
    rangeStartMs,
    rangeEndMs,
    includeDisabledInTimeline = false,
    truncatedTasks = false,
  } = params;

  const segmentCache = new Map<string, WallClockSegment[]>();
  const allOccurrences: WindowOccurrenceInterval[] = [];
  const includedWindowIds = new Set<string>();

  for (const w of windows) {
    if (!w.enabled && !includeDisabledInTimeline) continue;
    const occs = expandWindowOccurrences(
      w,
      rangeStartMs,
      rangeEndMs,
      segmentCache,
    );
    if (occs.length > 0) {
      includedWindowIds.add(w.id);
      allOccurrences.push(...occs);
    }
  }

  allOccurrences.sort(
    (a, b) =>
      a.startsAtMs - b.startsAtMs ||
      MODE_SEVERITY[b.window.mode] - MODE_SEVERITY[a.window.mode] ||
      a.window.id.localeCompare(b.window.id),
  );

  // 初始化按 UTC 日聚合的日历桶
  const dayMap = new Map<
    string,
    {
      activeWindowCount: number;
      collidingTaskIds: Set<string>;
      collidingExecutionCount: number;
      modes: Set<MaintenanceWindowMode>;
    }
  >();
  for (
    let dayMs = utcDayStartMs(rangeStartMs);
    dayMs < rangeEndMs;
    dayMs += MS_PER_DAY
  ) {
    dayMap.set(utcDayKey(dayMs), {
      activeWindowCount: 0,
      collidingTaskIds: new Set<string>(),
      collidingExecutionCount: 0,
      modes: new Set<MaintenanceWindowMode>(),
    });
  }

  const occStats = allOccurrences.map(() => ({
    collidingTaskIds: new Set<string>(),
    collidingExecutionCount: 0,
  }));

  for (const occ of allOccurrences) {
    if (!occ.window.enabled) continue;
    for (
      let dayMs = utcDayStartMs(occ.startsAtMs);
      dayMs < occ.endsAtMs;
      dayMs += MS_PER_DAY
    ) {
      const bucket = dayMap.get(utcDayKey(dayMs));
      if (bucket) {
        bucket.activeWindowCount += 1;
        bucket.modes.add(occ.window.mode);
      }
    }
  }

  const enabledOccurrenceEntries = allOccurrences
    .map((occurrence, index) => ({ index, occurrence }))
    .filter((entry) => entry.occurrence.window.enabled);

  const collidingTasks: CollidingTaskSummaryDto[] = [];
  let totalCollidingExecutions = 0;
  let blockedExecutions = 0;
  let approvalRequiredExecutions = 0;
  let advisoryExecutions = 0;

  if (enabledOccurrenceEntries.length > 0) {
    for (const task of tasks) {
      const matchingEntries = enabledOccurrenceEntries.filter((entry) =>
        matchesWindowScope(entry.occurrence.window, task.projectId, task.tags),
      );
      if (matchingEntries.length === 0) continue;

      const disjoint = buildDisjointPolicySegments(matchingEntries);
      if (disjoint.length === 0) continue;

      let totalScheduledRunsInRange = 0;
      let collidingRunsCount = 0;
      let blockedRunsCount = 0;
      let approvalRequiredRunsCount = 0;
      let advisoryRunsCount = 0;
      const matchedWindowIds = new Set<string>();
      const sampleCollisionTimes: string[] = [];

      if (task.triggerType === "cron" && task.cronExpression?.trim()) {
        const ticks = expandCronFireTimes(
          task.cronExpression,
          task.timezone,
          rangeStartMs,
          rangeEndMs,
          segmentCache,
        );
        totalScheduledRunsInRange = ticks.length;

        let segIdx = 0;
        for (const tickMs of ticks) {
          while (segIdx < disjoint.length && disjoint[segIdx].endMs <= tickMs) {
            segIdx++;
          }
          if (segIdx >= disjoint.length) break;
          const seg = disjoint[segIdx];
          if (tickMs < seg.startMs) continue;

          collidingRunsCount += 1;
          if (seg.mode === MaintenanceWindowMode.FREEZE_BLOCK) {
            blockedRunsCount += 1;
          } else if (seg.mode === MaintenanceWindowMode.REQUIRE_APPROVAL) {
            approvalRequiredRunsCount += 1;
          } else {
            advisoryRunsCount += 1;
          }
          for (const wid of seg.windowIds) matchedWindowIds.add(wid);
          if (sampleCollisionTimes.length < MAX_SAMPLE_COLLISIONS_PER_TASK) {
            sampleCollisionTimes.push(new Date(tickMs).toISOString());
          }
          for (const occIdx of seg.occurrenceIndices) {
            occStats[occIdx].collidingExecutionCount += 1;
            occStats[occIdx].collidingTaskIds.add(task.id);
          }
          const dayBucket = dayMap.get(utcDayKey(tickMs));
          if (dayBucket) {
            dayBucket.collidingExecutionCount += 1;
            dayBucket.collidingTaskIds.add(task.id);
          }
        }
      } else if (
        task.triggerType === "fixed_rate" &&
        task.fixedRate !== null &&
        Number.isFinite(task.fixedRate) &&
        task.fixedRate > 0
      ) {
        const intervalMs = Math.max(1_000, Math.round(task.fixedRate * 1_000));
        const anchorMs = task.lastTriggerTime
          ? task.lastTriggerTime.getTime()
          : rangeStartMs;
        const firstTickMs =
          anchorMs +
          Math.ceil((rangeStartMs - anchorMs) / intervalMs) * intervalMs;

        totalScheduledRunsInRange = countFixedRateTicksInInterval(
          firstTickMs,
          intervalMs,
          rangeStartMs,
          rangeEndMs,
        ).count;

        for (const seg of disjoint) {
          const { count, kMin } = countFixedRateTicksInInterval(
            firstTickMs,
            intervalMs,
            seg.startMs,
            seg.endMs,
          );
          if (count === 0) continue;

          collidingRunsCount += count;
          if (seg.mode === MaintenanceWindowMode.FREEZE_BLOCK) {
            blockedRunsCount += count;
          } else if (seg.mode === MaintenanceWindowMode.REQUIRE_APPROVAL) {
            approvalRequiredRunsCount += count;
          } else {
            advisoryRunsCount += count;
          }
          for (const wid of seg.windowIds) matchedWindowIds.add(wid);

          for (
            let i = 0;
            i < count &&
            sampleCollisionTimes.length < MAX_SAMPLE_COLLISIONS_PER_TASK;
            i++
          ) {
            sampleCollisionTimes.push(
              new Date(firstTickMs + (kMin + i) * intervalMs).toISOString(),
            );
          }

          for (const occIdx of seg.occurrenceIndices) {
            occStats[occIdx].collidingExecutionCount += count;
            occStats[occIdx].collidingTaskIds.add(task.id);
          }

          // 按 UTC 自然日拆分该分段，精确回填每日桶
          for (
            let dayMs = utcDayStartMs(seg.startMs);
            dayMs < seg.endMs;
            dayMs += MS_PER_DAY
          ) {
            const sliceStart = Math.max(seg.startMs, dayMs);
            const sliceEnd = Math.min(seg.endMs, dayMs + MS_PER_DAY);
            const dayHit = countFixedRateTicksInInterval(
              firstTickMs,
              intervalMs,
              sliceStart,
              sliceEnd,
            ).count;
            if (dayHit > 0) {
              const bucket = dayMap.get(utcDayKey(dayMs));
              if (bucket) {
                bucket.collidingExecutionCount += dayHit;
                bucket.collidingTaskIds.add(task.id);
              }
            }
          }
        }
      }

      if (collidingRunsCount > 0) {
        totalCollidingExecutions += collidingRunsCount;
        blockedExecutions += blockedRunsCount;
        approvalRequiredExecutions += approvalRequiredRunsCount;
        advisoryExecutions += advisoryRunsCount;

        collidingTasks.push({
          taskId: task.id,
          taskName: task.name,
          projectId: task.projectId,
          triggerType: task.triggerType,
          cronExpression: task.cronExpression,
          fixedRate: task.fixedRate,
          timezone: task.timezone,
          tags: task.tags,
          totalScheduledRunsInRange,
          collidingRunsCount,
          blockedRunsCount,
          approvalRequiredRunsCount,
          advisoryRunsCount,
          matchedWindowIds: [...matchedWindowIds],
          sampleCollisionTimes,
        });
      }
    }
  }

  collidingTasks.sort(
    (a, b) =>
      b.collidingRunsCount - a.collidingRunsCount ||
      a.taskName.localeCompare(b.taskName),
  );

  const windowDtos: CalendarWindowOccurrenceDto[] = allOccurrences.map(
    (occ, idx) => ({
      windowId: occ.window.id,
      name: occ.window.name,
      mode: occ.window.mode,
      scheduleType: occ.window.scheduleType,
      enabled: occ.window.enabled,
      timezone: occ.window.timezone,
      projectId: occ.window.projectId,
      taskTags: normalizeTags(occ.window.taskTags),
      allowEmergencyOverride: occ.window.allowEmergencyOverride,
      startsAt: new Date(occ.startsAtMs).toISOString(),
      endsAt: new Date(occ.endsAtMs).toISOString(),
      occurrenceStartsAt: new Date(occ.occurrenceStartsAtMs).toISOString(),
      occurrenceEndsAt: new Date(occ.occurrenceEndsAtMs).toISOString(),
      collidingTaskCount: occStats[idx].collidingTaskIds.size,
      collidingExecutionCount: occStats[idx].collidingExecutionCount,
    }),
  );

  const dailyBuckets: CalendarDayBucketDto[] = [...dayMap.entries()].map(
    ([date, b]) => ({
      date,
      activeWindowCount: b.activeWindowCount,
      collidingTaskCount: b.collidingTaskIds.size,
      collidingExecutionCount: b.collidingExecutionCount,
      modes: [...b.modes].sort(
        (a, bMode) => MODE_SEVERITY[bMode] - MODE_SEVERITY[a],
      ),
    }),
  );

  return {
    summary: {
      totalWindows: includedWindowIds.size,
      totalOccurrences: windowDtos.length,
      totalScheduledTasksScanned: tasks.length,
      collidingTaskCount: collidingTasks.length,
      totalCollidingExecutions,
      blockedExecutions,
      approvalRequiredExecutions,
      advisoryExecutions,
      truncatedTasks,
    },
    windows: windowDtos,
    collidingTasks,
    dailyBuckets,
  };
}
