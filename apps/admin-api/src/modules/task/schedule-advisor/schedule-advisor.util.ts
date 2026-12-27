// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1192 > 900、buildScheduleHeatmap@L704 函数体 652 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import * as nodeCron from "node-cron";
import {
  isCron5FieldInBounds,
  normalizeCron5Field,
} from "../cron-normalize.util";
import { TaskPriority, normalizeTaskPriority } from "../entities/task.entity";
import {
  HeatmapHourlyBucketDto,
  HeatmapQuarterBucketDto,
  HeatmapTaskSampleDto,
  HotspotAffectedTaskDto,
  ScheduleHeatmapResponseDto,
  ScheduleHotspotDto,
  ScheduleHotspotSeverity,
} from "./dto/schedule-advisor.dto";

/** 单字段局部语法：与 task/cron-normalize.util.ts 及 DTO 约束同口径。 */
const NUMERIC_FIELD_RE = /^[\d*,\-/]+$/;
const FIELD_PART_RE = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/;
const SINGLE_MINUTE_RE = /^\d+$/;
const STEPPED_MINUTE_RE = /^(?:\*|(\d+)-59)\/(\d+)$/;
const MINUTE_LIST_RE = /^\d+(?:,\d+)+$/;

const DEFAULT_WINDOW_HOURS = 24;
const MIN_WINDOW_HOURS = 1;
const MAX_WINDOW_HOURS = 48;
const DEFAULT_MAX_HOTSPOTS = 30;
const DEFAULT_MAX_TASK_SAMPLE_PER_HOUR = 12;
const ZONE_FORMATTER_CACHE_MAX = 64;

const WEEKDAY_TO_NUMBER: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const ZONE_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat | null>();

/** 算法引擎输入的单个启用定时任务描述。 */
export interface ScheduleTaskInput {
  id: string;
  name: string;
  cronExpression: string | null | undefined;
  timezone?: string | null;
  executorId?: string | null;
  mutexGroupId?: string | null;
  priority?: TaskPriority | string | number | null;
}

/** 执行器并发容量元信息（来自 executors 表）。 */
export interface ExecutorCapacityInfo {
  id: string;
  name: string;
  status: string;
  maxConcurrentTasks: number | null;
}

/** 互斥组并发配额元信息（来自 mutex_groups 表）。 */
export interface MutexGroupCapacityInfo {
  id: string;
  name: string;
  maxConcurrentPerDevice: number;
  scope: "device" | "global";
}

/** `buildScheduleHeatmap` 可选配置。 */
export interface BuildScheduleHeatmapOptions {
  now?: Date;
  windowHours?: number;
  displayTimeZone?: string | null;
  executors?: ReadonlyMap<string, ExecutorCapacityInfo>;
  mutexGroups?: ReadonlyMap<string, MutexGroupCapacityInfo>;
  maxHotspots?: number;
  maxTaskSamplePerHour?: number;
}

/** 严格解析后的 5 字段 Cron 结构。 */
export interface ParsedCron5Field {
  canonical: string;
  fields: readonly [string, string, string, string, string];
  minute: Set<number>;
  hour: Set<number>;
  dayOfMonth: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
  domAll: boolean;
  dowAll: boolean;
}

interface WallClockParts {
  minute: number;
  hour: number;
  dayOfMonth: number;
  month: number;
  dayOfWeek: number;
}

type StaggerCandidateKind = "single" | "stepped" | "list";

interface StaggerCandidate {
  cron: string;
  kind: StaggerCandidateKind;
  minutes: number[];
  targetMinute: number;
  shiftDistance: number;
  step?: number;
}

interface ProjectedTask {
  id: string;
  name: string;
  rawCron: string;
  canonicalCron: string;
  parsed: ParsedCron5Field;
  executorId: string | null;
  mutexGroupId: string | null;
  priority: TaskPriority;
  /** 按任务所在时区的分钟号（0..59）索引该任务在推演窗口内所有命中 hour/dom/mon/dow 的偏移下标。 */
  offsetsByWallMinute: number[][];
  /** 当前模拟态下该任务在推演窗口内触发的分钟偏移下标列表。 */
  currentOffsets: number[];
  candidates: StaggerCandidate[];
}

type HotspotKind = "mutex" | "executor" | "global";

interface CandidateHotspot {
  kind: HotspotKind;
  scopeKey: string;
  severity: ScheduleHotspotSeverity;
  minuteLabel: string;
  concurrentCount: number;
  executorId: string | null;
  mutexGroupId: string | null;
  taskIndices: number[];
  firstOffset: number;
}

interface CommittedSuggestion {
  suggestedCron: string;
  kind: StaggerCandidateKind;
  targetMinute: number;
  step?: number;
}

interface CandidateScore {
  maxScopeAfter: number;
  maxGlobalAfter: number;
  sumScopeAfter: number;
  sumGlobalAfter: number;
  adjacentPenalty: number;
  shiftDistance: number;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function formatMinuteLabel(hour: number, minute: number): string {
  return `${pad2(hour)}:${pad2(minute)}`;
}

function clampWindowHours(hours?: number): number {
  if (typeof hours !== "number" || !Number.isFinite(hours)) {
    return DEFAULT_WINDOW_HOURS;
  }
  const rounded = Math.trunc(hours);
  return Math.max(MIN_WINDOW_HOURS, Math.min(MAX_WINDOW_HOURS, rounded));
}

function parseFieldSet(
  raw: string,
  min: number,
  max: number,
): Set<number> | null {
  const out = new Set<number>();
  for (const part of raw.split(",")) {
    const match = FIELD_PART_RE.exec(part);
    if (!match) return null;
    const step = match[3] !== undefined ? parseInt(match[3], 10) : 1;
    if (!Number.isInteger(step) || step < 1) return null;
    let lo = min;
    let hi = max;
    if (match[1] !== "*") {
      lo = parseInt(match[1], 10);
      hi =
        match[2] !== undefined
          ? parseInt(match[2], 10)
          : match[3] !== undefined
            ? max
            : lo;
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null;
      if (lo < min || hi > max || lo > hi) return null;
    }
    for (let v = lo; v <= hi; v += step) {
      out.add(v);
    }
  }
  return out.size > 0 ? out : null;
}

/**
 * 严格解析并校验 AutoCodeFlow 标准 5 字段纯数字 Cron 表达式。
 * 与 task/dto/cron-expression.constraint.ts 保持完全一致的合法性口径：
 * - 仅接受 5 段纯数字/通配/步进/范围/列表；
 * - 经 normalizeCron5Field 规范化裸 n/step 后校验界内与 node-cron 合法性；
 * - 周日 7 统一归并到 0。
 */
export function parseCron5FieldStrict(expr: unknown): ParsedCron5Field | null {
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
    fields: [fields[0], fields[1], fields[2], fields[3], fields[4]],
    minute,
    hour,
    dayOfMonth,
    month,
    dayOfWeek,
    domAll: fields[2] === "*",
    dowAll: fields[4] === "*",
  };
}

function getZoneFormatter(timeZone: string): Intl.DateTimeFormat | null {
  if (ZONE_FORMATTER_CACHE.has(timeZone)) {
    return ZONE_FORMATTER_CACHE.get(timeZone) ?? null;
  }
  let fmt: Intl.DateTimeFormat | null = null;
  try {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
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
  ZONE_FORMATTER_CACHE.set(timeZone, fmt);
  return fmt;
}

function extractLocalWallClock(d: Date): WallClockParts {
  return {
    minute: d.getMinutes(),
    hour: d.getHours(),
    dayOfMonth: d.getDate(),
    month: d.getMonth() + 1,
    dayOfWeek: d.getDay(),
  };
}

function extractZoneWallClock(
  d: Date,
  fmt: Intl.DateTimeFormat,
): WallClockParts {
  const parts = fmt.formatToParts(d);
  const wall: WallClockParts = {
    minute: 0,
    hour: 0,
    dayOfMonth: 1,
    month: 1,
    dayOfWeek: 0,
  };
  for (const part of parts) {
    switch (part.type) {
      case "minute":
        wall.minute = Number(part.value);
        break;
      case "hour": {
        const h = Number(part.value);
        wall.hour = h === 24 ? 0 : h;
        break;
      }
      case "day":
        wall.dayOfMonth = Number(part.value);
        break;
      case "month":
        wall.month = Number(part.value);
        break;
      case "weekday":
        wall.dayOfWeek = WEEKDAY_TO_NUMBER[part.value] ?? 0;
        break;
    }
  }
  return wall;
}

function buildWallClockSeries(
  startTs: number,
  totalMinutes: number,
  timeZone: string | null | undefined,
): WallClockParts[] {
  const trimmedTz = typeof timeZone === "string" ? timeZone.trim() : "";
  const fmt = trimmedTz ? getZoneFormatter(trimmedTz) : null;
  const series = new Array<WallClockParts>(totalMinutes);
  for (let i = 0; i < totalMinutes; i += 1) {
    const d = new Date(startTs + i * 60_000);
    series[i] = fmt ? extractZoneWallClock(d, fmt) : extractLocalWallClock(d);
  }
  return series;
}

/** 匹配 hour / dayOfMonth / month / dayOfWeek（按 node-cron v4 的 dom/dow AND 语义）。 */
function matchesHourDay(
  parsed: ParsedCron5Field,
  wall: WallClockParts,
): boolean {
  if (!parsed.hour.has(wall.hour)) return false;
  if (!parsed.month.has(wall.month)) return false;
  const domHit = parsed.dayOfMonth.has(wall.dayOfMonth);
  const dowHit = parsed.dayOfWeek.has(wall.dayOfWeek);
  if (parsed.domAll && parsed.dowAll) return true;
  if (parsed.domAll) return dowHit;
  if (parsed.dowAll) return domHit;
  return domHit && dowHit;
}

/**
 * 为已解析的 5 字段 Cron 生成保持执行频率严格不变的候选错峰表达式集合。
 * 支持：
 * 1. 单分钟（如 `0 0 * * *` -> `m 0 * * *`）；
 * 2. 步进周期分钟（如 `*\/15 * * * *` -> `phase-59/15 * * * *`）；
 * 3. 显式分钟列表（如 `0,30 * * * *` -> `3,33 * * * *`）。
 * 高频每分钟 `* * * * *` 返回空列表（不擅自降频）。
 */
export function generateStaggerCandidates(
  parsed: ParsedCron5Field,
): StaggerCandidate[] {
  const [minField, hourField, domField, monField, dowField] = parsed.fields;
  const rest = `${hourField} ${domField} ${monField} ${dowField}`;
  const candidates: StaggerCandidate[] = [];

  if (SINGLE_MINUTE_RE.test(minField)) {
    const orig = parseInt(minField, 10);
    for (let m = 0; m < 60; m += 1) {
      if (m === orig) continue;
      const cron = `${m} ${rest}`;
      if (!parseCron5FieldStrict(cron)) continue;
      const shiftDistance = Math.min(
        (m - orig + 60) % 60,
        (orig - m + 60) % 60,
      );
      candidates.push({
        cron,
        kind: "single",
        minutes: [m],
        targetMinute: m,
        shiftDistance,
      });
    }
    return candidates;
  }

  const steppedMatch = STEPPED_MINUTE_RE.exec(minField);
  if (steppedMatch) {
    const origPhase =
      steppedMatch[1] !== undefined ? parseInt(steppedMatch[1], 10) : 0;
    const step = parseInt(steppedMatch[2], 10);
    if (step >= 2 && step <= 30 && origPhase < step) {
      const origCount = Math.floor((59 - origPhase) / step) + 1;
      for (let phase = 0; phase < step; phase += 1) {
        if (phase === origPhase) continue;
        const nextCount = Math.floor((59 - phase) / step) + 1;
        if (nextCount !== origCount) continue;
        const minExpr = phase === 0 ? `*/${step}` : `${phase}-59/${step}`;
        const cron = `${minExpr} ${rest}`;
        const parsedCandidate = parseCron5FieldStrict(cron);
        if (!parsedCandidate) continue;
        const shiftDistance = Math.min(
          (phase - origPhase + step) % step,
          (origPhase - phase + step) % step,
        );
        candidates.push({
          cron,
          kind: "stepped",
          minutes: Array.from(parsedCandidate.minute).sort((a, b) => a - b),
          targetMinute: phase,
          shiftDistance,
          step,
        });
      }
    }
    return candidates;
  }

  if (MINUTE_LIST_RE.test(minField)) {
    const origList = minField.split(",").map((s) => parseInt(s, 10));
    const uniqueOrig = Array.from(new Set(origList)).sort((a, b) => a - b);
    if (uniqueOrig.length >= 2 && uniqueOrig.length <= 12) {
      const origKey = uniqueOrig.join(",");
      const seenKeys = new Set<string>([origKey]);
      for (let delta = 1; delta < 60; delta += 1) {
        const shifted = Array.from(
          new Set(uniqueOrig.map((m) => (m + delta) % 60)),
        ).sort((a, b) => a - b);
        if (shifted.length !== uniqueOrig.length) continue;
        const key = shifted.join(",");
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const cron = `${key} ${rest}`;
        if (!parseCron5FieldStrict(cron)) continue;
        const shiftDistance = Math.min(delta, 60 - delta);
        candidates.push({
          cron,
          kind: "list",
          minutes: shifted,
          targetMinute: shifted[0],
          shiftDistance,
        });
      }
    }
    return candidates;
  }

  return candidates;
}

function collectOffsetsForMinutes(
  offsetsByWallMinute: number[][],
  minutes: readonly number[],
): number[] {
  const result: number[] = [];
  for (const m of minutes) {
    const bucket = offsetsByWallMinute[m];
    if (!bucket || bucket.length === 0) continue;
    for (let i = 0; i < bucket.length; i += 1) {
      result.push(bucket[i]);
    }
  }
  return result;
}

function addLoadDelta(
  offsets: readonly number[],
  delta: number,
  globalLoad: Int32Array,
  executorLoad: Int32Array | null,
  mutexLoad: Int32Array | null,
): void {
  for (let i = 0; i < offsets.length; i += 1) {
    const idx = offsets[i];
    globalLoad[idx] += delta;
    if (executorLoad) executorLoad[idx] += delta;
    if (mutexLoad) mutexLoad[idx] += delta;
  }
}

function scoreOffsets(
  offsets: readonly number[],
  shiftDistance: number,
  totalMinutes: number,
  globalLoadWithoutTask: Int32Array,
  scopeLoadWithoutTask: Int32Array,
): CandidateScore {
  let maxScopeAfter = 0;
  let maxGlobalAfter = 0;
  let sumScopeAfter = 0;
  let sumGlobalAfter = 0;
  let adjacentPenalty = 0;

  for (let i = 0; i < offsets.length; i += 1) {
    const t = offsets[i];
    const scopeAfter = scopeLoadWithoutTask[t] + 1;
    const globalAfter = globalLoadWithoutTask[t] + 1;
    if (scopeAfter > maxScopeAfter) maxScopeAfter = scopeAfter;
    if (globalAfter > maxGlobalAfter) maxGlobalAfter = globalAfter;
    sumScopeAfter += scopeAfter;
    sumGlobalAfter += globalAfter;

    // 鼓励在同碰撞维度内至少间隔 2 分钟，避免背靠背紧邻触发造成启动尖峰。
    let hasCloseNeighbor = false;
    for (let d = -2; d <= 2; d += 1) {
      if (d === 0) continue;
      const nt = t + d;
      if (nt >= 0 && nt < totalMinutes && scopeLoadWithoutTask[nt] > 0) {
        hasCloseNeighbor = true;
        break;
      }
    }
    if (hasCloseNeighbor) adjacentPenalty += 1;
  }

  return {
    maxScopeAfter,
    maxGlobalAfter,
    sumScopeAfter,
    sumGlobalAfter,
    adjacentPenalty,
    shiftDistance,
  };
}

function compareScores(a: CandidateScore, b: CandidateScore): number {
  if (a.maxScopeAfter !== b.maxScopeAfter) {
    return a.maxScopeAfter - b.maxScopeAfter;
  }
  if (a.maxGlobalAfter !== b.maxGlobalAfter) {
    return a.maxGlobalAfter - b.maxGlobalAfter;
  }
  if (a.sumScopeAfter !== b.sumScopeAfter) {
    return a.sumScopeAfter - b.sumScopeAfter;
  }
  if (a.sumGlobalAfter !== b.sumGlobalAfter) {
    return a.sumGlobalAfter - b.sumGlobalAfter;
  }
  if (a.adjacentPenalty !== b.adjacentPenalty) {
    return a.adjacentPenalty - b.adjacentPenalty;
  }
  return a.shiftDistance - b.shiftDistance;
}

function isStrictCollisionImprovement(
  candidate: CandidateScore,
  baseline: CandidateScore,
): boolean {
  if (candidate.maxScopeAfter < baseline.maxScopeAfter) return true;
  if (candidate.maxScopeAfter > baseline.maxScopeAfter) return false;
  if (candidate.maxGlobalAfter < baseline.maxGlobalAfter) return true;
  if (candidate.maxGlobalAfter > baseline.maxGlobalAfter) return false;
  if (candidate.sumScopeAfter < baseline.sumScopeAfter) return true;
  if (candidate.sumScopeAfter > baseline.sumScopeAfter) return false;
  return candidate.sumGlobalAfter < baseline.sumGlobalAfter;
}

function buildSuggestionReasons(params: {
  hotspot: CandidateHotspot;
  suggestion: CommittedSuggestion;
  executorName: string | null;
  mutexGroupName: string | null;
  executorCapacity: number | null;
  mutexLimit: number | null;
}): { reasonZh: string; reasonEn: string } {
  const {
    hotspot,
    suggestion,
    executorName,
    mutexGroupName,
    executorCapacity,
    mutexLimit,
  } = params;
  const targetMinStr = pad2(suggestion.targetMinute);

  let contextZh: string;
  let contextEn: string;
  if (hotspot.kind === "mutex") {
    const groupLabel = mutexGroupName || hotspot.mutexGroupId || "mutex";
    const limitSuffixZh =
      mutexLimit != null ? `（并发上限 ${mutexLimit}）` : "";
    const limitSuffixEn = mutexLimit != null ? ` (limit ${mutexLimit})` : "";
    contextZh = `${hotspot.minuteLabel} 与同互斥组「${groupLabel}」共 ${hotspot.concurrentCount} 个任务并发碰撞${limitSuffixZh}`;
    contextEn = `Collides at ${hotspot.minuteLabel} with ${hotspot.concurrentCount} tasks in mutex group "${groupLabel}"${limitSuffixEn}`;
  } else if (hotspot.kind === "executor") {
    const execLabel = executorName || hotspot.executorId || "executor";
    const capSuffixZh =
      executorCapacity != null ? `（并发上限 ${executorCapacity}）` : "";
    const capSuffixEn =
      executorCapacity != null ? ` (capacity ${executorCapacity})` : "";
    contextZh = `${hotspot.minuteLabel} 与同执行器「${execLabel}」共 ${hotspot.concurrentCount} 个任务并发碰撞${capSuffixZh}`;
    contextEn = `Collides at ${hotspot.minuteLabel} with ${hotspot.concurrentCount} tasks on executor "${execLabel}"${capSuffixEn}`;
  } else {
    contextZh = `${hotspot.minuteLabel} 出现全局 ${hotspot.concurrentCount} 个定时任务峰值踩踏`;
    contextEn = `Global thundering herd of ${hotspot.concurrentCount} tasks at ${hotspot.minuteLabel}`;
  }

  if (suggestion.kind === "stepped" && suggestion.step) {
    return {
      reasonZh: `${contextZh}，建议相位错峰为 ${suggestion.suggestedCron}（保持每 ${suggestion.step} 分钟调度频率不变）`,
      reasonEn: `${contextEn}; phase-shift to "${suggestion.suggestedCron}" (preserves every-${suggestion.step}-min cadence)`,
    };
  }
  if (suggestion.kind === "list") {
    return {
      reasonZh: `${contextZh}，建议整体平移触发分钟列表为 ${suggestion.suggestedCron}（保持原触发频次）`,
      reasonEn: `${contextEn}; shift minute list to "${suggestion.suggestedCron}" (preserves run count)`,
    };
  }
  return {
    reasonZh: `${contextZh}，建议错峰至更空闲的第 :${targetMinStr} 分（${suggestion.suggestedCron}）`,
    reasonEn: `${contextEn}; stagger to quieter minute :${targetMinStr} ("${suggestion.suggestedCron}")`,
  };
}

function buildUnstaggerableReasons(hotspot: CandidateHotspot): {
  reasonZh: string;
  reasonEn: string;
} {
  return {
    reasonZh: `${hotspot.minuteLabel} 存在 ${hotspot.concurrentCount} 个并发任务碰撞，该任务为高频/复杂分钟模式，无法在不改变调度频率前提下自动错峰，建议人工评估合并或降频`,
    reasonEn: `${hotspot.concurrentCount} tasks collide at ${hotspot.minuteLabel}; high-frequency or complex minute pattern cannot be auto-staggered without changing cadence`,
  };
}

function hotspotKindRank(kind: HotspotKind): number {
  if (kind === "mutex") return 0;
  if (kind === "executor") return 1;
  return 2;
}

function severityRank(severity: ScheduleHotspotSeverity): number {
  return severity === "high" ? 0 : 1;
}

function computeFleetOnlineCapacity(
  executors?: ReadonlyMap<string, ExecutorCapacityInfo>,
): number | null {
  if (!executors || executors.size === 0) return null;
  let onlineCount = 0;
  let totalCap = 0;
  for (const exec of executors.values()) {
    if (exec.status !== "online") continue;
    onlineCount += 1;
    if (exec.maxConcurrentTasks == null || exec.maxConcurrentTasks <= 0) {
      return null;
    }
    totalCap += exec.maxConcurrentTasks;
  }
  return onlineCount > 0 ? totalCap : null;
}

function taskSetSignature(taskIndices: readonly number[]): string {
  return [...taskIndices].sort((a, b) => a - b).join(",");
}

function createEmptyHourlyBuckets(): HeatmapHourlyBucketDto[] {
  const buckets: HeatmapHourlyBucketDto[] = [];
  for (let h = 0; h < 24; h += 1) {
    buckets.push({
      hour: h,
      label: `${pad2(h)}:00`,
      runCount: 0,
      peakMinuteCount: 0,
      taskSample: [],
    });
  }
  return buckets;
}

function createEmptyQuarterBuckets(): HeatmapQuarterBucketDto[] {
  const buckets: HeatmapQuarterBucketDto[] = [];
  for (let slot = 0; slot < 96; slot += 1) {
    const hour = Math.floor(slot / 4);
    const quarter = slot % 4;
    buckets.push({
      slotIndex: slot,
      hour,
      quarter,
      label: formatMinuteLabel(hour, quarter * 15),
      runCount: 0,
      peakMinuteCount: 0,
    });
  }
  return buckets;
}

/**
 * 纯算法核心入口：推演未来 `windowHours`（1..48，默认 24）小时内所有启用 Cron 任务的
 * 分钟级触发时刻，构建 24 小时与 24×4 刻钟（96 槽位）热力图，识别同互斥组 / 同执行器 /
 * 全局峰值碰撞热点，并生成严格保持调度频率、可直接落库执行的错峰 Cron 建议与削峰预估。
 */
export function buildScheduleHeatmap(
  tasks: readonly ScheduleTaskInput[],
  options: BuildScheduleHeatmapOptions = {},
): ScheduleHeatmapResponseDto {
  const now = options.now ?? new Date();
  const windowHours = clampWindowHours(options.windowHours);
  const maxHotspots = options.maxHotspots ?? DEFAULT_MAX_HOTSPOTS;
  const maxTaskSamplePerHour =
    options.maxTaskSamplePerHour ?? DEFAULT_MAX_TASK_SAMPLE_PER_HOUR;
  const executors = options.executors;
  const mutexGroups = options.mutexGroups;

  const hourlyBuckets = createEmptyHourlyBuckets();
  const quarterBuckets = createEmptyQuarterBuckets();

  if (tasks.length === 0) {
    return {
      generatedAt: now.toISOString(),
      windowHours,
      totalScheduledTasks: 0,
      totalProjectedRuns: 0,
      peakConcurrency: 0,
      peakSlotLabel: "",
      hourlyBuckets,
      quarterBuckets,
      hotspots: [],
      estimatedPeakReductionPct: 0,
      unparseableTasksCount: 0,
    };
  }

  const totalMinutes = windowHours * 60;
  // 若恰在整分边界（如单测固定时间），从该分钟起算；否则向上取整到下一个未来整分。
  const startTs =
    now.getTime() % 60_000 === 0
      ? now.getTime()
      : Math.ceil(now.getTime() / 60_000) * 60_000;

  const displayTz =
    typeof options.displayTimeZone === "string" &&
    options.displayTimeZone.trim() !== ""
      ? options.displayTimeZone.trim()
      : null;

  const wallSeriesCache = new Map<string, WallClockParts[]>();
  const defaultSeriesKey = displayTz ?? "__local__";
  const displayWall = buildWallClockSeries(startTs, totalMinutes, displayTz);
  wallSeriesCache.set(defaultSeriesKey, displayWall);

  const getTaskWallSeries = (taskTz?: string | null): WallClockParts[] => {
    const trimmed = typeof taskTz === "string" ? taskTz.trim() : "";
    if (!trimmed || !getZoneFormatter(trimmed)) {
      return displayWall;
    }
    const cached = wallSeriesCache.get(trimmed);
    if (cached) return cached;
    const series = buildWallClockSeries(startTs, totalMinutes, trimmed);
    wallSeriesCache.set(trimmed, series);
    return series;
  };

  // 1. 解析并逐分钟推演所有任务
  let unparseableTasksCount = 0;
  const projectedTasks: ProjectedTask[] = [];
  const globalLoad = new Int32Array(totalMinutes);
  const executorLoads = new Map<string, Int32Array>();
  const mutexLoads = new Map<string, Int32Array>();
  const minuteTaskIndices: number[][] = Array.from(
    { length: totalMinutes },
    (): number[] => [],
  );

  const getOrCreateLoad = (
    map: Map<string, Int32Array>,
    key: string,
  ): Int32Array => {
    let arr = map.get(key);
    if (!arr) {
      arr = new Int32Array(totalMinutes);
      map.set(key, arr);
    }
    return arr;
  };

  for (const input of tasks) {
    const parsed = parseCron5FieldStrict(input.cronExpression);
    if (!parsed) {
      unparseableTasksCount += 1;
      continue;
    }

    const taskWall = getTaskWallSeries(input.timezone);
    const offsetsByWallMinute: number[][] = Array.from(
      { length: 60 },
      (): number[] => [],
    );
    const currentOffsets: number[] = [];
    const taskIdx = projectedTasks.length;

    const executorId = input.executorId ?? null;
    const mutexGroupId = input.mutexGroupId ?? null;
    const execLoad = executorId
      ? getOrCreateLoad(executorLoads, executorId)
      : null;
    const mutLoad = mutexGroupId
      ? getOrCreateLoad(mutexLoads, mutexGroupId)
      : null;

    for (let t = 0; t < totalMinutes; t += 1) {
      const wall = taskWall[t];
      if (!matchesHourDay(parsed, wall)) continue;
      offsetsByWallMinute[wall.minute].push(t);
      if (parsed.minute.has(wall.minute)) {
        currentOffsets.push(t);
        globalLoad[t] += 1;
        if (execLoad) execLoad[t] += 1;
        if (mutLoad) mutLoad[t] += 1;
        minuteTaskIndices[t].push(taskIdx);
      }
    }

    projectedTasks.push({
      id: input.id,
      name: input.name,
      rawCron: String(input.cronExpression).trim(),
      canonicalCron: parsed.canonical,
      parsed,
      executorId,
      mutexGroupId,
      priority: normalizeTaskPriority(input.priority),
      offsetsByWallMinute,
      currentOffsets,
      candidates: generateStaggerCandidates(parsed),
    });
  }

  // 2. 聚合 24 小时桶、96 刻钟桶与全局峰值
  let totalProjectedRuns = 0;
  let peakConcurrency = 0;
  let peakSlotLabel = "";
  const hourTaskIdSets: Array<Set<number>> = Array.from(
    { length: 24 },
    () => new Set<number>(),
  );

  for (let t = 0; t < totalMinutes; t += 1) {
    const firing = minuteTaskIndices[t];
    const count = firing.length;
    if (count === 0) continue;

    const w = displayWall[t];
    const hourBucket = hourlyBuckets[w.hour];
    const quarterIdx = w.hour * 4 + Math.floor(w.minute / 15);
    const quarterBucket = quarterBuckets[quarterIdx];

    totalProjectedRuns += count;
    hourBucket.runCount += count;
    if (count > hourBucket.peakMinuteCount) {
      hourBucket.peakMinuteCount = count;
    }

    quarterBucket.runCount += count;
    if (count > quarterBucket.peakMinuteCount) {
      quarterBucket.peakMinuteCount = count;
    }

    if (count > peakConcurrency) {
      peakConcurrency = count;
      peakSlotLabel = formatMinuteLabel(w.hour, w.minute);
    }

    const hourSet = hourTaskIdSets[w.hour];
    for (let i = 0; i < count; i += 1) {
      hourSet.add(firing[i]);
    }
  }

  for (let h = 0; h < 24; h += 1) {
    const indices = Array.from(hourTaskIdSets[h]).sort((a, b) => {
      const ta = projectedTasks[a];
      const tb = projectedTasks[b];
      if (tb.priority !== ta.priority) return tb.priority - ta.priority;
      return ta.id.localeCompare(tb.id);
    });
    const sample: HeatmapTaskSampleDto[] = indices
      .slice(0, maxTaskSamplePerHour)
      .map((idx) => {
        const task = projectedTasks[idx];
        return {
          taskId: task.id,
          taskName: task.name,
          cron: task.canonicalCron,
          executorId: task.executorId,
        };
      });
    hourlyBuckets[h].taskSample = sample;
  }

  // 3. 识别同互斥组 / 同执行器 / 全局峰值碰撞热点
  const fleetOnlineCapacity = computeFleetOnlineCapacity(executors);
  const dedupHotspots = new Map<string, CandidateHotspot>();

  const registerHotspot = (candidate: CandidateHotspot): void => {
    const key = `${candidate.scopeKey}@${candidate.minuteLabel}`;
    const existing = dedupHotspots.get(key);
    if (
      !existing ||
      candidate.concurrentCount > existing.concurrentCount ||
      (candidate.concurrentCount === existing.concurrentCount &&
        severityRank(candidate.severity) < severityRank(existing.severity))
    ) {
      dedupHotspots.set(key, candidate);
    }
  };

  for (let t = 0; t < totalMinutes; t += 1) {
    const firing = minuteTaskIndices[t];
    if (firing.length < 2) continue;

    const w = displayWall[t];
    const minuteLabel = formatMinuteLabel(w.hour, w.minute);
    const coveredSignatures = new Set<string>();

    // 3a. 互斥组碰撞
    const byMutex = new Map<string, number[]>();
    for (const idx of firing) {
      const mgId = projectedTasks[idx].mutexGroupId;
      if (!mgId) continue;
      const list = byMutex.get(mgId);
      if (list) list.push(idx);
      else byMutex.set(mgId, [idx]);
    }

    for (const [mgId, groupIndices] of byMutex.entries()) {
      const mgInfo = mutexGroups?.get(mgId);
      const limit = Math.max(1, mgInfo?.maxConcurrentPerDevice ?? 1);
      const scope = mgInfo?.scope ?? "device";

      if (scope === "global") {
        if (groupIndices.length > limit) {
          const uniqueExecs = new Set(
            groupIndices.map((idx) => projectedTasks[idx].executorId),
          );
          const commonExec =
            uniqueExecs.size === 1 ? Array.from(uniqueExecs)[0] : null;
          coveredSignatures.add(taskSetSignature(groupIndices));
          registerHotspot({
            kind: "mutex",
            scopeKey: `mutex:${mgId}`,
            severity: "high",
            minuteLabel,
            concurrentCount: groupIndices.length,
            executorId: commonExec,
            mutexGroupId: mgId,
            taskIndices: groupIndices,
            firstOffset: t,
          });
        }
        continue;
      }

      // device-scoped 互斥组：先检同设备同组必然阻塞，再检跨池同组风险
      const byPinnedExec = new Map<string, number[]>();
      for (const idx of groupIndices) {
        const execId = projectedTasks[idx].executorId;
        if (!execId) continue;
        const list = byPinnedExec.get(execId);
        if (list) list.push(idx);
        else byPinnedExec.set(execId, [idx]);
      }

      const pinnedCoveredSigs = new Set<string>();
      for (const [execId, pinnedIndices] of byPinnedExec.entries()) {
        if (pinnedIndices.length > limit) {
          const sig = taskSetSignature(pinnedIndices);
          pinnedCoveredSigs.add(sig);
          coveredSignatures.add(sig);
          registerHotspot({
            kind: "mutex",
            scopeKey: `mutex:${mgId}:exec:${execId}`,
            severity: "high",
            minuteLabel,
            concurrentCount: pinnedIndices.length,
            executorId: execId,
            mutexGroupId: mgId,
            taskIndices: pinnedIndices,
            firstOffset: t,
          });
        }
      }

      if (groupIndices.length > limit) {
        const allGroupSig = taskSetSignature(groupIndices);
        if (!pinnedCoveredSigs.has(allGroupSig)) {
          coveredSignatures.add(allGroupSig);
          const severity: ScheduleHotspotSeverity =
            groupIndices.length >= Math.max(3, limit * 2) ? "high" : "medium";
          registerHotspot({
            kind: "mutex",
            scopeKey: `mutex:${mgId}`,
            severity,
            minuteLabel,
            concurrentCount: groupIndices.length,
            executorId: null,
            mutexGroupId: mgId,
            taskIndices: groupIndices,
            firstOffset: t,
          });
        }
      }
    }

    // 3b. 同执行器峰值碰撞
    const byExecutor = new Map<string, number[]>();
    for (const idx of firing) {
      const execId = projectedTasks[idx].executorId;
      if (!execId) continue;
      const list = byExecutor.get(execId);
      if (list) list.push(idx);
      else byExecutor.set(execId, [idx]);
    }

    for (const [execId, execIndices] of byExecutor.entries()) {
      if (execIndices.length < 2) continue;
      const sig = taskSetSignature(execIndices);
      if (coveredSignatures.has(sig)) continue;

      const execInfo = executors?.get(execId);
      const cap =
        execInfo?.maxConcurrentTasks != null && execInfo.maxConcurrentTasks > 0
          ? execInfo.maxConcurrentTasks
          : null;

      let severity: ScheduleHotspotSeverity | null = null;
      if (cap != null) {
        if (execIndices.length > cap || execIndices.length >= 5) {
          severity = "high";
        } else if (
          execIndices.length >= Math.max(2, Math.ceil(cap * 0.7)) ||
          execIndices.length >= 3
        ) {
          severity = "medium";
        }
      } else if (execIndices.length >= 4) {
        severity = "high";
      } else {
        severity = "medium";
      }

      if (severity) {
        coveredSignatures.add(sig);
        registerHotspot({
          kind: "executor",
          scopeKey: `exec:${execId}`,
          severity,
          minuteLabel,
          concurrentCount: execIndices.length,
          executorId: execId,
          mutexGroupId: null,
          taskIndices: execIndices,
          firstOffset: t,
        });
      }
    }

    // 3c. 全局 / 机队峰值踩踏
    const globalSig = taskSetSignature(firing);
    if (!coveredSignatures.has(globalSig)) {
      let globalSeverity: ScheduleHotspotSeverity | null = null;
      if (
        fleetOnlineCapacity != null &&
        firing.length > fleetOnlineCapacity &&
        firing.length >= 2
      ) {
        globalSeverity = "high";
      } else if (firing.length >= 5) {
        globalSeverity = "high";
      } else if (firing.length >= 3) {
        globalSeverity = "medium";
      }

      if (globalSeverity) {
        registerHotspot({
          kind: "global",
          scopeKey: "global",
          severity: globalSeverity,
          minuteLabel,
          concurrentCount: firing.length,
          executorId: null,
          mutexGroupId: null,
          taskIndices: firing,
          firstOffset: t,
        });
      }
    }
  }

  const orderedHotspots = Array.from(dedupHotspots.values())
    .sort((a, b) => {
      const sevDiff = severityRank(a.severity) - severityRank(b.severity);
      if (sevDiff !== 0) return sevDiff;
      if (b.concurrentCount !== a.concurrentCount) {
        return b.concurrentCount - a.concurrentCount;
      }
      const kindDiff = hotspotKindRank(a.kind) - hotspotKindRank(b.kind);
      if (kindDiff !== 0) return kindDiff;
      const minDiff = a.minuteLabel.localeCompare(b.minuteLabel);
      if (minDiff !== 0) return minDiff;
      return a.scopeKey.localeCompare(b.scopeKey);
    })
    .slice(0, maxHotspots);

  // 4. 在模拟并发网格上贪心求解每个热点的最优错峰表达式（确保同一任务跨热点建议唯一一致）
  const simGlobalLoad = new Int32Array(globalLoad);
  const simExecutorLoads = new Map<string, Int32Array>();
  for (const [k, arr] of executorLoads.entries()) {
    simExecutorLoads.set(k, new Int32Array(arr));
  }
  const simMutexLoads = new Map<string, Int32Array>();
  for (const [k, arr] of mutexLoads.entries()) {
    simMutexLoads.set(k, new Int32Array(arr));
  }

  const committedSuggestions = new Map<string, CommittedSuggestion>();
  const hotspots: ScheduleHotspotDto[] = [];

  for (const hs of orderedHotspots) {
    const execInfo = hs.executorId ? executors?.get(hs.executorId) : undefined;
    const mgInfo = hs.mutexGroupId
      ? mutexGroups?.get(hs.mutexGroupId)
      : undefined;
    const executorName = execInfo?.name ?? null;
    const mutexGroupName = mgInfo?.name ?? null;
    const executorCapacity =
      execInfo?.maxConcurrentTasks != null && execInfo.maxConcurrentTasks > 0
        ? execInfo.maxConcurrentTasks
        : null;
    const mutexLimit =
      mgInfo != null ? Math.max(1, mgInfo.maxConcurrentPerDevice) : null;

    // 锚点任务选择顺序：未错峰任务优先留作锚点 → 不可错峰任务优先 → 高优先级任务优先 → taskId 升序
    const sortedIndices = [...hs.taskIndices].sort((ia, ib) => {
      const ta = projectedTasks[ia];
      const tb = projectedTasks[ib];
      const aCommitted = committedSuggestions.has(ta.id) ? 1 : 0;
      const bCommitted = committedSuggestions.has(tb.id) ? 1 : 0;
      if (aCommitted !== bCommitted) return aCommitted - bCommitted;
      const aStaggerable = ta.candidates.length > 0 ? 1 : 0;
      const bStaggerable = tb.candidates.length > 0 ? 1 : 0;
      if (aStaggerable !== bStaggerable) return aStaggerable - bStaggerable;
      if (tb.priority !== ta.priority) return tb.priority - ta.priority;
      return ta.id.localeCompare(tb.id);
    });

    const affectedTasks: HotspotAffectedTaskDto[] = [];

    // 保留第 0 个未错峰任务作为锚点，尝试对其余碰撞任务生成最优错峰建议
    for (let pos = 0; pos < sortedIndices.length; pos += 1) {
      const task = projectedTasks[sortedIndices[pos]];
      const existing = committedSuggestions.get(task.id);
      if (pos === 0 && !existing) {
        continue;
      }
      if (existing) {
        const reasons = buildSuggestionReasons({
          hotspot: hs,
          suggestion: existing,
          executorName,
          mutexGroupName,
          executorCapacity,
          mutexLimit,
        });
        affectedTasks.push({
          taskId: task.id,
          taskName: task.name,
          currentCron: task.canonicalCron,
          suggestedCron: existing.suggestedCron,
          ...reasons,
        });
        continue;
      }

      if (task.candidates.length === 0) {
        continue;
      }

      const taskExecLoad = task.executorId
        ? (simExecutorLoads.get(task.executorId) ?? null)
        : null;
      const taskMutexLoad = task.mutexGroupId
        ? (simMutexLoads.get(task.mutexGroupId) ?? null)
        : null;

      // 选择本热点对应的主冲突维度负载数组
      const scopeLoad =
        hs.kind === "mutex" && taskMutexLoad
          ? taskMutexLoad
          : hs.kind === "executor" && taskExecLoad
            ? taskExecLoad
            : simGlobalLoad;

      // 暂时移除本任务当前占用的槽位，便于准确评估当前与各候选方案的真实碰撞度
      addLoadDelta(
        task.currentOffsets,
        -1,
        simGlobalLoad,
        taskExecLoad,
        taskMutexLoad,
      );

      const baselineScore = scoreOffsets(
        task.currentOffsets,
        0,
        totalMinutes,
        simGlobalLoad,
        scopeLoad,
      );

      let bestCandidate: StaggerCandidate | null = null;
      let bestOffsets: number[] | null = null;
      let bestScore: CandidateScore | null = null;

      for (const candidate of task.candidates) {
        const candOffsets = collectOffsetsForMinutes(
          task.offsetsByWallMinute,
          candidate.minutes,
        );
        if (candOffsets.length === 0) continue;
        const score = scoreOffsets(
          candOffsets,
          candidate.shiftDistance,
          totalMinutes,
          simGlobalLoad,
          scopeLoad,
        );
        if (!bestScore || compareScores(score, bestScore) < 0) {
          bestScore = score;
          bestCandidate = candidate;
          bestOffsets = candOffsets;
        }
      }

      if (
        bestCandidate &&
        bestOffsets &&
        bestScore &&
        isStrictCollisionImprovement(bestScore, baselineScore)
      ) {
        // 采纳最优错峰方案并写回模拟并发网格
        addLoadDelta(
          bestOffsets,
          1,
          simGlobalLoad,
          taskExecLoad,
          taskMutexLoad,
        );
        task.currentOffsets = bestOffsets;

        const committed: CommittedSuggestion = {
          suggestedCron: bestCandidate.cron,
          kind: bestCandidate.kind,
          targetMinute: bestCandidate.targetMinute,
          step: bestCandidate.step,
        };
        committedSuggestions.set(task.id, committed);

        const reasons = buildSuggestionReasons({
          hotspot: hs,
          suggestion: committed,
          executorName,
          mutexGroupName,
          executorCapacity,
          mutexLimit,
        });
        affectedTasks.push({
          taskId: task.id,
          taskName: task.name,
          currentCron: task.canonicalCron,
          suggestedCron: committed.suggestedCron,
          ...reasons,
        });
      } else {
        // 恢复原槽位占用
        addLoadDelta(
          task.currentOffsets,
          1,
          simGlobalLoad,
          taskExecLoad,
          taskMutexLoad,
        );
      }
    }

    // 兜底：若热点内全部任务均无法在保频前提下自动错峰（例如全为 `* * * * *`），仍展示受影响任务及人工建议
    if (affectedTasks.length === 0) {
      const fallbackReasons = buildUnstaggerableReasons(hs);
      for (let pos = 0; pos < sortedIndices.length; pos += 1) {
        const task = projectedTasks[sortedIndices[pos]];
        affectedTasks.push({
          taskId: task.id,
          taskName: task.name,
          currentCron: task.canonicalCron,
          suggestedCron: task.canonicalCron,
          ...fallbackReasons,
        });
      }
    }

    hotspots.push({
      severity: hs.severity,
      minuteLabel: hs.minuteLabel,
      concurrentCount: hs.concurrentCount,
      executorId: hs.executorId,
      executorName,
      mutexGroupId: hs.mutexGroupId,
      mutexGroupName,
      affectedTasks,
    });
  }

  // 5. 基于模拟后全局分钟并发数组计算真实预期削峰百分比
  let simulatedPeak = 0;
  for (let t = 0; t < totalMinutes; t += 1) {
    if (simGlobalLoad[t] > simulatedPeak) {
      simulatedPeak = simGlobalLoad[t];
    }
  }

  const estimatedPeakReductionPct =
    peakConcurrency > 1 && simulatedPeak < peakConcurrency
      ? Math.max(
          0,
          Math.min(
            100,
            Math.round(
              ((peakConcurrency - simulatedPeak) / peakConcurrency) * 100,
            ),
          ),
        )
      : 0;

  return {
    generatedAt: now.toISOString(),
    windowHours,
    totalScheduledTasks: tasks.length,
    totalProjectedRuns,
    peakConcurrency,
    peakSlotLabel,
    hourlyBuckets,
    quarterBuckets,
    hotspots,
    estimatedPeakReductionPct,
    unparseableTasksCount,
  };
}
