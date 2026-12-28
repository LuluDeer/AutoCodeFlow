// ALLOW: Wave 44–58 功能与测试集中本文件（detectTopOfHourThunderingHerd@L443 函数体 358 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "crypto";
import * as nodeCron from "node-cron";
import {
  isCron5FieldInBounds,
  normalizeCron5Field,
} from "../../task/cron-normalize.util";
import {
  WallClockDateParts,
  getWallClockPartsInTimeZone,
  isValidIanaTimeZone,
} from "./active-hours.util";

/** Maximum supported deterministic stagger window (1 hour in milliseconds). */
export const MAX_STAGGER_WINDOW_MS = 3_600_000;

/** Default analysis horizon for fleet clash scanning (7 days = 168 hours). */
export const DEFAULT_FLEET_ANALYSIS_WINDOW_HOURS = 168;

const MIN_FLEET_ANALYSIS_WINDOW_HOURS = 1;
const MAX_FLEET_ANALYSIS_WINDOW_HOURS = 168;

/** Candidate stagger windows evaluated in ascending order of intrusiveness. */
const CANDIDATE_STAGGER_WINDOWS_MS: readonly number[] = [
  120_000, // 2 min
  180_000, // 3 min
  300_000, // 5 min
  600_000, // 10 min
  900_000, // 15 min
  1_200_000, // 20 min
  1_800_000, // 30 min
];

/** Maximum recommended auto-stagger cap (30 minutes). */
const MAX_RECOMMENDED_STAGGER_WINDOW_MS = 1_800_000;

const NUMERIC_FIELD_RE = /^[\d*,\-/]+$/;
const FIELD_PART_RE = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/;

/** Max scan horizon for next cron fire point lookup (4 years, covers leap Feb 29). */
export const MAX_CRON_SCAN_MINUTES = 4 * 365 * 24 * 60;

export type CronGovernanceJobSource = "task" | "personal_automation";
export type PeakClusterCategory = "top_of_hour" | "half_hour" | "other_minute";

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

export interface CronGovernanceJobInput {
  id: string;
  name: string;
  cronExpr: string;
  timezone?: string | null;
  source?: CronGovernanceJobSource;
}

export interface DetectThunderingHerdOptions {
  /** Reference start timestamp for horizon projection (defaults to current time). */
  now?: Date;
  /** Projection horizon in hours (1..168, defaults to 168). */
  windowHours?: number;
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

export interface FleetClashReport {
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
  peakClusters: PeakMinuteCluster[];
  recommendations: JobStaggerRecommendation[];
}

/**
 * Computes a deterministic runtime stagger offset in milliseconds for a job:
 *   `uint32BE(sha256(jobId)) % staggerWindowMs`
 *
 * Guarantees that HA scheduler replicas, restarts, and replays always yield the
 * exact same offset for the same `(jobId, staggerWindowMs)` while evenly spreading
 * top-of-hour crons across the configured window.
 */
export function computeDeterministicStaggerMs(
  jobId: string,
  staggerWindowMs: number,
): number {
  if (!Number.isFinite(staggerWindowMs) || staggerWindowMs <= 1) {
    return 0;
  }
  const windowMs = Math.floor(staggerWindowMs);
  const digest = createHash("sha256").update(String(jobId)).digest();
  const hashUint32 = digest.readUInt32BE(0);
  return hashUint32 % windowMs;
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
 * Strictly parses a standard 5-field numeric cron expression using the same
 * normalization & bounds contract as the AutoCodeFlow task scheduler.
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

function matchesDay(
  parsed: ParsedCron5Field,
  wall: WallClockDateParts,
): boolean {
  const domHit = parsed.dayOfMonth.has(wall.day);
  const dowHit = parsed.dayOfWeek.has(wall.dayOfWeek);
  if (parsed.domAll && parsed.dowAll) return true;
  if (parsed.domAll) return dowHit;
  if (parsed.dowAll) return domHit;
  // Matches node-cron v4 AND semantics when both DOM and DOW are constrained.
  return domHit && dowHit;
}

/**
 * Computes the next cron fire timestamp strictly after `afterDate` in `timeZone`,
 * minute-aligned (seconds/milliseconds = 0), safely honoring DST transitions.
 */
export function findNextCronFirePoint(
  parsed: ParsedCron5Field,
  afterDate: Date,
  timeZone: string,
  maxScanMinutes: number = MAX_CRON_SCAN_MINUTES,
): Date | null {
  let cursorTs = Math.floor(afterDate.getTime() / 60_000) * 60_000 + 60_000;
  const maxTs = cursorTs + maxScanMinutes * 60_000;

  while (cursorTs <= maxTs) {
    const candidate = new Date(cursorTs);
    const wall = getWallClockPartsInTimeZone(candidate, timeZone);

    if (!parsed.month.has(wall.month)) {
      if (wall.day <= 26) {
        cursorTs += 12 * 60 * 60_000;
      } else {
        cursorTs += 60 * 60_000;
      }
      continue;
    }

    if (!matchesDay(parsed, wall)) {
      if (wall.hour < 21) {
        cursorTs += (21 - wall.hour) * 60 * 60_000;
      } else {
        cursorTs += 60_000;
      }
      continue;
    }

    if (!parsed.hour.has(wall.hour)) {
      // Never jump past :30 or :00 boundaries to stay 100% safe across half-hour & 1-hour DST jumps.
      if (wall.minute < 28) {
        cursorTs += (28 - wall.minute) * 60_000;
      } else if (wall.minute >= 30 && wall.minute < 58) {
        cursorTs += (58 - wall.minute) * 60_000;
      } else {
        cursorTs += 60_000;
      }
      continue;
    }

    if (parsed.minute.has(wall.minute)) {
      return candidate;
    }

    cursorTs += 60_000;
  }

  return null;
}

function classifyMinuteCategory(minute: number): PeakClusterCategory {
  if (minute === 0) return "top_of_hour";
  if (minute === 30) return "half_hour";
  return "other_minute";
}

function categoryPriority(category: PeakClusterCategory): number {
  if (category === "top_of_hour") return 0;
  if (category === "half_hour") return 1;
  return 2;
}

/**
 * Estimates minimum inter-fire cadence (in minutes) so recommended stagger never
 * exceeds a safe fraction of the job's own repeat interval.
 */
function estimateMinCadenceMinutes(parsed: ParsedCron5Field): number {
  if (parsed.minute.size >= 60) {
    return 1;
  }
  if (parsed.minute.size > 1) {
    const sorted = Array.from(parsed.minute).sort((a, b) => a - b);
    let minGap = 60;
    for (let i = 1; i < sorted.length; i += 1) {
      minGap = Math.min(minGap, sorted[i] - sorted[i - 1]);
    }
    const wrapGap = 60 - sorted[sorted.length - 1] + sorted[0];
    return Math.max(1, Math.min(minGap, wrapGap));
  }
  if (parsed.hour.size === 1) {
    return 24 * 60;
  }
  const sortedHours = Array.from(parsed.hour).sort((a, b) => a - b);
  let minHourGap = 24;
  for (let i = 1; i < sortedHours.length; i += 1) {
    minHourGap = Math.min(minHourGap, sortedHours[i] - sortedHours[i - 1]);
  }
  const wrapHourGap = 24 - sortedHours[sortedHours.length - 1] + sortedHours[0];
  return Math.max(60, Math.min(minHourGap, wrapHourGap) * 60);
}

function computeMaxSafeStaggerWindowMs(parsed: ParsedCron5Field): number {
  const cadenceMinutes = estimateMinCadenceMinutes(parsed);
  if (cadenceMinutes <= 1) {
    return 20_000; // sub-minute jitter only for every-minute jobs
  }
  const oneThirdCadenceMs = Math.floor((cadenceMinutes * 60_000) / 3);
  return Math.min(MAX_RECOMMENDED_STAGGER_WINDOW_MS, oneThirdCadenceMs);
}

interface TimeZoneTimeline {
  parts: WallClockDateParts[];
  indicesByMinute: number[][];
}

function buildTimeZoneTimeline(
  windowStartTs: number,
  totalMinutes: number,
  timeZone: string,
): TimeZoneTimeline {
  const parts = new Array<WallClockDateParts>(totalMinutes);
  const indicesByMinute: number[][] = Array.from(
    { length: 60 },
    (): number[] => [],
  );

  const isUtc = timeZone === "UTC" || timeZone === "Etc/UTC";
  for (let i = 0; i < totalMinutes; i += 1) {
    const d = new Date(windowStartTs + i * 60_000);
    const wall: WallClockDateParts = isUtc
      ? {
          year: d.getUTCFullYear(),
          month: d.getUTCMonth() + 1,
          day: d.getUTCDate(),
          hour: d.getUTCHours(),
          minute: d.getUTCMinutes(),
          second: 0,
          dayOfWeek: d.getUTCDay(),
        }
      : getWallClockPartsInTimeZone(d, timeZone);
    parts[i] = wall;
    indicesByMinute[wall.minute].push(i);
  }

  return { parts, indicesByMinute };
}

interface AnalyzedJob {
  id: string;
  name: string;
  cronExpr: string;
  timezone: string;
  source?: CronGovernanceJobSource;
  parsed: ParsedCron5Field;
  maxSafeWindowMs: number;
  fireSlots: number[];
  utcMinutesHit: Set<number>;
}

function clampFleetWindowHours(hours?: number): number {
  if (typeof hours !== "number" || !Number.isFinite(hours)) {
    return DEFAULT_FLEET_ANALYSIS_WINDOW_HOURS;
  }
  const rounded = Math.trunc(hours);
  return Math.max(
    MIN_FLEET_ANALYSIS_WINDOW_HOURS,
    Math.min(MAX_FLEET_ANALYSIS_WINDOW_HOURS, rounded),
  );
}

function simulatePeakForOffsets(
  jobs: AnalyzedJob[],
  offsetMinutesByJobIndex: number[],
): { peak: number; peakSlot: number | null; sumSquares: number } {
  const slotLoads = new Map<number, number>();
  let peak = 0;
  let peakSlot: number | null = null;

  for (let idx = 0; idx < jobs.length; idx += 1) {
    const shift = offsetMinutesByJobIndex[idx];
    const slots = jobs[idx].fireSlots;
    for (let s = 0; s < slots.length; s += 1) {
      const targetSlot = slots[s] + shift;
      const nextCount = (slotLoads.get(targetSlot) ?? 0) + 1;
      slotLoads.set(targetSlot, nextCount);
      if (
        nextCount > peak ||
        (nextCount === peak && (peakSlot === null || targetSlot < peakSlot))
      ) {
        peak = nextCount;
        peakSlot = targetSlot;
      }
    }
  }

  let sumSquares = 0;
  for (const count of slotLoads.values()) {
    sumSquares += count * count;
  }

  return { peak, peakSlot, sumSquares };
}

/**
 * Analyzes a fleet of cron jobs to detect top-of-hour (minute :00), half-hour
 * (minute :30), and other minute-level thundering-herd clusters, and recommends
 * optimal deterministic `staggerMs` windows per clashing job to reduce peak
 * concurrent launch spikes.
 */
export function detectTopOfHourThunderingHerd(
  jobs: ReadonlyArray<CronGovernanceJobInput>,
  options?: DetectThunderingHerdOptions,
): FleetClashReport {
  const now =
    options?.now instanceof Date && !Number.isNaN(options.now.getTime())
      ? options.now
      : new Date();
  const analysisWindowHours = clampFleetWindowHours(options?.windowHours);
  const totalMinutes = analysisWindowHours * 60;
  const windowStartTs = Math.floor(now.getTime() / 60_000) * 60_000;

  const timelines = new Map<string, TimeZoneTimeline>();
  const analyzed: AnalyzedJob[] = [];
  let invalidCronJobsSkipped = 0;
  let topOfHourJobCount = 0;
  let halfHourJobCount = 0;

  for (const rawJob of jobs) {
    const parsed = parseCron5FieldStrict(rawJob.cronExpr);
    if (!parsed) {
      invalidCronJobsSkipped += 1;
      continue;
    }

    const rawTz = rawJob.timezone?.trim();
    const timezone = rawTz && isValidIanaTimeZone(rawTz) ? rawTz : "UTC";

    let timeline = timelines.get(timezone);
    if (!timeline) {
      timeline = buildTimeZoneTimeline(windowStartTs, totalMinutes, timezone);
      timelines.set(timezone, timeline);
    }

    const fireSlots: number[] = [];
    const utcMinutesHit = new Set<number>();

    for (const minute of parsed.minute) {
      const candidateIndices = timeline.indicesByMinute[minute];
      for (let i = 0; i < candidateIndices.length; i += 1) {
        const slotIdx = candidateIndices[i];
        const wall = timeline.parts[slotIdx];
        if (!parsed.hour.has(wall.hour)) continue;
        if (!parsed.month.has(wall.month)) continue;
        if (!matchesDay(parsed, wall)) continue;
        fireSlots.push(slotIdx);
        utcMinutesHit.add(
          new Date(windowStartTs + slotIdx * 60_000).getUTCMinutes(),
        );
      }
    }
    fireSlots.sort((a, b) => a - b);

    // If a low-frequency job (e.g. monthly) didn't fire in the horizon, still
    // classify its structural minute(s) when UTC-aligned.
    if (utcMinutesHit.size === 0 && parsed.minute.size < 60) {
      for (const m of parsed.minute) {
        utcMinutesHit.add(m);
      }
    }

    if (parsed.minute.size < 60) {
      if (parsed.minute.has(0)) topOfHourJobCount += 1;
      if (parsed.minute.has(30)) halfHourJobCount += 1;
    }

    analyzed.push({
      id: rawJob.id,
      name: rawJob.name,
      cronExpr: parsed.canonical,
      timezone,
      source: rawJob.source,
      parsed,
      maxSafeWindowMs: computeMaxSafeStaggerWindowMs(parsed),
      fireSlots,
      utcMinutesHit,
    });
  }

  // Compute baseline concurrency per UTC minute slot before stagger.
  const beforeSlotJobs = new Map<number, number[]>();
  const jobsByMinute = new Map<number, Set<number>>();
  const minutePeak = new Map<number, { count: number; slot: number | null }>();

  for (let idx = 0; idx < analyzed.length; idx += 1) {
    const job = analyzed[idx];
    for (const m of job.utcMinutesHit) {
      let set = jobsByMinute.get(m);
      if (!set) {
        set = new Set<number>();
        jobsByMinute.set(m, set);
      }
      set.add(idx);
    }
    for (let s = 0; s < job.fireSlots.length; s += 1) {
      const slot = job.fireSlots[s];
      let arr = beforeSlotJobs.get(slot);
      if (!arr) {
        arr = [];
        beforeSlotJobs.set(slot, arr);
      }
      arr.push(idx);
    }
  }

  let peakConcurrencyBefore = 0;
  let peakSlotBefore: number | null = null;
  const collidingJobIndices = new Set<number>();

  for (const [slot, jobIndices] of beforeSlotJobs.entries()) {
    const count = jobIndices.length;
    if (
      count > peakConcurrencyBefore ||
      (count === peakConcurrencyBefore &&
        (peakSlotBefore === null || slot < peakSlotBefore))
    ) {
      peakConcurrencyBefore = count;
      peakSlotBefore = slot;
    }

    if (count >= 2) {
      for (const idx of jobIndices) {
        collidingJobIndices.add(idx);
      }
    }

    const utcMinute = new Date(windowStartTs + slot * 60_000).getUTCMinutes();
    const cur = minutePeak.get(utcMinute);
    if (
      !cur ||
      count > cur.count ||
      (count === cur.count && (cur.slot === null || slot < cur.slot))
    ) {
      minutePeak.set(utcMinute, { count, slot });
    }
  }

  // Build peak minute clusters (always highlight minute 0 & 30 when >= 2 jobs,
  // plus any other minute with peakConcurrent >= 2).
  const peakClusters: PeakMinuteCluster[] = [];
  const jobPrimaryCluster = new Map<
    number,
    { minute: number; category: PeakClusterCategory; peakConcurrent: number }
  >();

  for (const [minute, jobIdxSet] of jobsByMinute.entries()) {
    const category = classifyMinuteCategory(minute);
    const peakInfo = minutePeak.get(minute) ?? { count: 0, slot: null };
    const isKeyMinute = minute === 0 || minute === 30;

    if (peakInfo.count < 2 && !(isKeyMinute && jobIdxSet.size >= 2)) {
      continue;
    }

    const clusterJobs: FleetClusterJob[] = Array.from(jobIdxSet)
      .sort((a, b) => analyzed[a].id.localeCompare(analyzed[b].id))
      .map((idx) => {
        const j = analyzed[idx];
        return {
          id: j.id,
          name: j.name,
          cronExpr: j.cronExpr,
          timezone: j.timezone,
          ...(j.source ? { source: j.source } : {}),
        };
      });

    peakClusters.push({
      minute,
      category,
      jobCount: clusterJobs.length,
      peakConcurrent: peakInfo.count,
      peakSlotAt:
        peakInfo.slot !== null
          ? new Date(windowStartTs + peakInfo.slot * 60_000).toISOString()
          : null,
      jobs: clusterJobs,
    });

    for (const idx of jobIdxSet) {
      if (isKeyMinute && jobIdxSet.size >= 2) {
        collidingJobIndices.add(idx);
      }
      const prev = jobPrimaryCluster.get(idx);
      if (
        !prev ||
        peakInfo.count > prev.peakConcurrent ||
        (peakInfo.count === prev.peakConcurrent &&
          categoryPriority(category) < categoryPriority(prev.category))
      ) {
        jobPrimaryCluster.set(idx, {
          minute,
          category,
          peakConcurrent: peakInfo.count,
        });
      }
    }
  }

  peakClusters.sort((a, b) => {
    if (b.peakConcurrent !== a.peakConcurrent) {
      return b.peakConcurrent - a.peakConcurrent;
    }
    if (b.jobCount !== a.jobCount) {
      return b.jobCount - a.jobCount;
    }
    const catDiff = categoryPriority(a.category) - categoryPriority(b.category);
    if (catDiff !== 0) return catDiff;
    return a.minute - b.minute;
  });

  // Optimize deterministic stagger window across clashing jobs.
  const zeroOffsets = new Array<number>(analyzed.length).fill(0);
  const baselineSim = simulatePeakForOffsets(analyzed, zeroOffsets);
  let bestWindowMs = 0;
  let bestSim = baselineSim;
  let bestJobWindows = new Array<number>(analyzed.length).fill(0);

  if (collidingJobIndices.size >= 2) {
    for (const candidateWindowMs of CANDIDATE_STAGGER_WINDOWS_MS) {
      const candidateJobWindows = new Array<number>(analyzed.length).fill(0);
      const candidateOffsetMinutes = new Array<number>(analyzed.length).fill(0);

      for (const idx of collidingJobIndices) {
        const job = analyzed[idx];
        const effectiveWindowMs = Math.min(
          candidateWindowMs,
          job.maxSafeWindowMs,
        );
        candidateJobWindows[idx] = effectiveWindowMs;
        const offsetMs = computeDeterministicStaggerMs(
          job.id,
          effectiveWindowMs,
        );
        candidateOffsetMinutes[idx] = Math.floor(offsetMs / 60_000);
      }

      const sim = simulatePeakForOffsets(analyzed, candidateOffsetMinutes);

      // Prefer strictly lower peak; break ties by lower load variance (sumSquares),
      // then smaller stagger window. Never accept a regression above baseline peak.
      if (sim.peak > baselineSim.peak) continue;

      const isBetter =
        bestWindowMs === 0
          ? sim.peak < bestSim.peak ||
            (sim.peak === bestSim.peak &&
              sim.sumSquares < bestSim.sumSquares) ||
            peakConcurrencyBefore === 0
          : sim.peak < bestSim.peak ||
            (sim.peak === bestSim.peak && sim.sumSquares < bestSim.sumSquares);

      if (isBetter) {
        bestWindowMs = candidateWindowMs;
        bestSim = sim;
        bestJobWindows = candidateJobWindows;
      }
    }

    // If all colliding jobs had minute-0/30 overlap structurally (e.g. outside horizon)
    // or every-minute jobs where minute-bucket peak didn't move, still provide a safe
    // default stagger window for minute-0/30 cluster participants.
    if (bestWindowMs === 0) {
      const fallbackWindowMs = 300_000;
      const fallbackJobWindows = new Array<number>(analyzed.length).fill(0);
      const fallbackOffsetMinutes = new Array<number>(analyzed.length).fill(0);
      for (const idx of collidingJobIndices) {
        const job = analyzed[idx];
        const effectiveWindowMs = Math.min(
          fallbackWindowMs,
          job.maxSafeWindowMs,
        );
        fallbackJobWindows[idx] = effectiveWindowMs;
        fallbackOffsetMinutes[idx] = Math.floor(
          computeDeterministicStaggerMs(job.id, effectiveWindowMs) / 60_000,
        );
      }
      const fallbackSim = simulatePeakForOffsets(
        analyzed,
        fallbackOffsetMinutes,
      );
      if (fallbackSim.peak <= baselineSim.peak) {
        bestWindowMs = fallbackWindowMs;
        bestSim = fallbackSim;
        bestJobWindows = fallbackJobWindows;
      }
    }
  }

  const recommendations: JobStaggerRecommendation[] = [];
  for (const idx of Array.from(collidingJobIndices).sort((a, b) =>
    analyzed[a].id.localeCompare(analyzed[b].id),
  )) {
    const windowMs = bestJobWindows[idx];
    if (windowMs <= 0) continue;
    const job = analyzed[idx];
    const deterministicStaggerMs = computeDeterministicStaggerMs(
      job.id,
      windowMs,
    );
    const cluster = jobPrimaryCluster.get(idx) ?? {
      minute: Array.from(job.parsed.minute)[0] ?? 0,
      category: classifyMinuteCategory(Array.from(job.parsed.minute)[0] ?? 0),
      peakConcurrent: peakConcurrencyBefore,
    };
    const minuteTag = String(cluster.minute).padStart(2, "0");
    const categoryLabel =
      cluster.category === "top_of_hour"
        ? "top-of-hour"
        : cluster.category === "half_hour"
          ? "half-hour"
          : "minute-clash";

    recommendations.push({
      jobId: job.id,
      jobName: job.name,
      ...(job.source ? { source: job.source } : {}),
      cronExpr: job.cronExpr,
      timezone: job.timezone,
      clusterCategory: cluster.category,
      clashingMinute: cluster.minute,
      recommendedStaggerWindowMs: windowMs,
      deterministicStaggerMs,
      reason: `Participates in ${categoryLabel} (:${minuteTag}) cluster (peak ${cluster.peakConcurrent} concurrent); applying ${windowMs}ms stagger window yields deterministic +${deterministicStaggerMs}ms offset`,
    });
  }

  const peakConcurrencyAfter = bestSim.peak;
  const peakReductionCount = Math.max(
    0,
    peakConcurrencyBefore - peakConcurrencyAfter,
  );
  const peakReductionPercent =
    peakConcurrencyBefore > 0
      ? Math.round((peakReductionCount / peakConcurrencyBefore) * 1000) / 10
      : 0;

  return {
    analyzedAt: now.toISOString(),
    analysisWindowHours,
    totalJobsScanned: jobs.length,
    validCronJobs: analyzed.length,
    invalidCronJobsSkipped,
    topOfHourJobCount,
    halfHourJobCount,
    peakConcurrencyBefore,
    peakConcurrencyAfter,
    peakReductionCount,
    peakReductionPercent,
    peakSlotBeforeAt:
      peakSlotBefore !== null
        ? new Date(windowStartTs + peakSlotBefore * 60_000).toISOString()
        : null,
    peakSlotAfterAt:
      bestSim.peakSlot !== null
        ? new Date(windowStartTs + bestSim.peakSlot * 60_000).toISOString()
        : null,
    peakClusters,
    recommendations,
  };
}
