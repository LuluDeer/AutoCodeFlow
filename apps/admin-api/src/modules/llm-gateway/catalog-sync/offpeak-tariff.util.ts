/**
 * Pure timezone-aware off-peak tariff window evaluator & exact micro-USD cost preview.
 *
 * Uses built-in Node ICU (`Intl.DateTimeFormat`) for zero-dependency IANA timezone
 * conversion (DST-aware) and BigInt arithmetic for exact integer micro-USD billing math.
 */

import {
  matchModelGlobPattern,
  normalizeModelCandidates,
} from "./bundled-model-catalog";

export interface OffPeakTariffWindow {
  /** Optional window display name / identifier. */
  readonly name?: string;
  /** Optional model glob pattern (omit or `*` to match every model). */
  readonly modelPattern?: string;
  /** IANA timezone identifier (e.g. `Asia/Shanghai`, `UTC`, `America/New_York`). */
  readonly timezone: string;
  /** Inclusive local start time in 24h `HH:MM` format (`00:00`..`23:59`). */
  readonly startTime: string;
  /** Exclusive local end time in 24h `HH:MM` format (`00:00`..`24:00`). Supports overnight wrap when `startTime > endTime`. */
  readonly endTime: string;
  /** Price multiplier in `(0, 1]` (e.g. `0.5` for 50% off, `0.25` for 75% off). */
  readonly multiplier: number;
  /** Optional local days of week (`0`=Sun .. `6`=Sat). Omit or empty for every day. */
  readonly daysOfWeek?: readonly number[];
}

export interface OffPeakEvaluationResult {
  /** Effective discount multiplier (`1` when peak / no matching window). */
  readonly multiplier: number;
  /** Percentage discount (`0`..`99.99`, e.g. `50` for `0.5x`, `75` for `0.25x`). */
  readonly discountPercent: number;
  /** True when `multiplier < 1` (at least one off-peak window matched). */
  readonly isOffPeak: boolean;
  /** Best (lowest multiplier) matching window, or `null` when peak. */
  readonly matchedWindow: OffPeakTariffWindow | null;
  /** All windows active at the evaluated timestamp. */
  readonly matchedWindows: readonly OffPeakTariffWindow[];
  /** Evaluated timestamp in ISO-8601 UTC. */
  readonly evaluatedAt: string;
  /** Formatted local time in matched window timezone (or UTC when peak). */
  readonly evaluatedLocalTime: string;
}

export interface TariffCostPreviewInput {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
  readonly inputMicroUsdPer1M: number;
  readonly outputMicroUsdPer1M: number;
  readonly cacheReadMicroUsdPer1M?: number | null;
  readonly multiplier: number;
}

export interface TariffCostPreviewResult {
  readonly tokens: {
    readonly inputTokens: number;
    readonly uncachedInputTokens: number;
    readonly cachedInputTokens: number;
    readonly outputTokens: number;
  };
  readonly baseCost: {
    readonly inputMicroUsd: number;
    readonly outputMicroUsd: number;
    readonly totalMicroUsd: number;
    readonly totalUsd: number;
    readonly cacheSavingsMicroUsd: number;
  };
  readonly discountedCost: {
    readonly inputMicroUsd: number;
    readonly outputMicroUsd: number;
    readonly totalMicroUsd: number;
    readonly totalUsd: number;
    readonly offPeakSavingsMicroUsd: number;
    readonly totalSavingsMicroUsd: number;
  };
}

export const BUNDLED_OFFPEAK_TARIFF_TEMPLATES: readonly OffPeakTariffWindow[] =
  Object.freeze([
    {
      name: "deepseek-chat-cn-offpeak",
      modelPattern: "deepseek-chat",
      timezone: "Asia/Shanghai",
      startTime: "00:30",
      endTime: "08:30",
      multiplier: 0.5,
    },
    {
      name: "deepseek-reasoner-cn-offpeak",
      modelPattern: "deepseek-reasoner",
      timezone: "Asia/Shanghai",
      startTime: "00:30",
      endTime: "08:30",
      multiplier: 0.25,
    },
    {
      name: "cn-night-batch-50",
      modelPattern: "*",
      timezone: "Asia/Shanghai",
      startTime: "00:00",
      endTime: "07:00",
      multiplier: 0.5,
    },
    {
      name: "utc-overnight-wrap-50",
      modelPattern: "*",
      timezone: "UTC",
      startTime: "16:30",
      endTime: "00:30",
      multiplier: 0.5,
    },
    {
      name: "weekend-offpeak-75",
      modelPattern: "*",
      timezone: "UTC",
      startTime: "00:00",
      endTime: "24:00",
      multiplier: 0.75,
      daysOfWeek: [0, 6],
    },
  ]);

const TIME_RE = /^(\d{2}):(\d{2})$/;
const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const MICRO_USD_PER_1M = 1_000_000n;
const MULTIPLIER_SCALE = 1_000_000;
const MULTIPLIER_SCALE_BIGINT = 1_000_000n;

/** Parse `HH:MM` into minutes since midnight (`allow24` permits `24:00` = 1440). */
export function parseLocalTimeToMinutes(
  raw: string,
  allow24 = false,
): number | null {
  const m = TIME_RE.exec((raw ?? "").trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour === 24 && minute === 0 && allow24) {
    return 1440;
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return hour * 60 + minute;
}

/** Validate that a timezone string is a recognized IANA timezone. */
export function isValidIanaTimeZone(timezone: string): boolean {
  const tz = (timezone ?? "").trim();
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

/** Validate an off-peak tariff window definition; returns an error message or `null`. */
export function validateOffPeakWindow(
  window: OffPeakTariffWindow,
): string | null {
  if (!window || typeof window !== "object") {
    return "off-peak window must be an object";
  }
  if (!isValidIanaTimeZone(window.timezone)) {
    return `invalid IANA timezone: ${window.timezone}`;
  }
  const startMin = parseLocalTimeToMinutes(window.startTime, false);
  if (startMin === null) {
    return `invalid startTime (expected HH:MM in 00:00..23:59): ${window.startTime}`;
  }
  const endMin = parseLocalTimeToMinutes(window.endTime, true);
  if (endMin === null) {
    return `invalid endTime (expected HH:MM in 00:00..24:00): ${window.endTime}`;
  }
  if (startMin === endMin) {
    return `startTime and endTime cannot be identical (${window.startTime})`;
  }
  if (
    typeof window.multiplier !== "number" ||
    !Number.isFinite(window.multiplier) ||
    window.multiplier <= 0 ||
    window.multiplier > 1
  ) {
    return `multiplier must be within (0, 1], received: ${String(window.multiplier)}`;
  }
  if (window.daysOfWeek !== undefined) {
    if (!Array.isArray(window.daysOfWeek)) {
      return "daysOfWeek must be an array of integers 0..6";
    }
    for (const d of window.daysOfWeek) {
      if (!Number.isInteger(d) || d < 0 || d > 6) {
        return `daysOfWeek entries must be integers 0..6, received: ${String(d)}`;
      }
    }
  }
  return null;
}

interface LocalClockParts {
  readonly hour: number;
  readonly minute: number;
  readonly minutesSinceMidnight: number;
  readonly dayOfWeek: number;
  readonly formatted: string;
}

function getLocalClockParts(at: Date, timezone: string): LocalClockParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  const parts = formatter.formatToParts(at);
  let hour = 0;
  let minute = 0;
  let weekday = "Sun";
  for (const p of parts) {
    if (p.type === "hour") hour = Number(p.value);
    else if (p.type === "minute") minute = Number(p.value);
    else if (p.type === "weekday") weekday = p.value;
  }
  // Guard against ICU engines emitting "24" for midnight under certain configs
  if (hour === 24) hour = 0;
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return {
    hour,
    minute,
    minutesSinceMidnight: hour * 60 + minute,
    dayOfWeek: WEEKDAY_INDEX[weekday] ?? 0,
    formatted: `${hh}:${mm} (${timezone})`,
  };
}

function windowMatchesModel(
  window: OffPeakTariffWindow,
  modelId?: string,
): boolean {
  const pat = (window.modelPattern ?? "").trim();
  if (!pat || pat === "*") return true;
  if (!modelId) return true;

  const candidates = normalizeModelCandidates(modelId);
  if (candidates.length === 0) return false;
  const lowerPat = pat.toLowerCase();
  if (!lowerPat.includes("*")) {
    return candidates.some((c) => c === lowerPat);
  }
  return candidates.some((c) => matchModelGlobPattern(lowerPat, c));
}

function computeDiscountPercent(multiplier: number): number {
  const raw = (1 - multiplier) * 100;
  return Math.round(Math.max(0, raw) * 100) / 100;
}

/**
 * Evaluate timezone-aware off-peak tariff windows at timestamp `at`.
 *
 * Supports:
 * - Same-day windows (e.g. `00:30–08:30 Asia/Shanghai`)
 * - Overnight-wrap windows where `startTime > endTime` (e.g. `22:00–06:00 America/New_York` or `16:30–00:30 UTC`)
 * - Optional `daysOfWeek` (for overnight wrap, post-midnight hours check the previous local day)
 * - Multiple overlapping windows (picks the lowest multiplier / steepest discount)
 */
export function evaluateOffPeakMultiplier(
  at: Date | string | number,
  windows: readonly OffPeakTariffWindow[],
  modelId?: string,
): OffPeakEvaluationResult {
  const date = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid timestamp for off-peak evaluation: ${String(at)}`);
  }

  const matched: Array<{
    window: OffPeakTariffWindow;
    localFormatted: string;
  }> = [];

  for (const win of windows ?? []) {
    const validationErr = validateOffPeakWindow(win);
    if (validationErr) {
      throw new Error(validationErr);
    }
    if (!windowMatchesModel(win, modelId)) {
      continue;
    }

    const startMin = parseLocalTimeToMinutes(win.startTime, false)!;
    const endMin = parseLocalTimeToMinutes(win.endTime, true)!;
    const local = getLocalClockParts(date, win.timezone);
    const hasDaysFilter =
      Array.isArray(win.daysOfWeek) && win.daysOfWeek.length > 0;

    let active = false;
    if (startMin < endMin) {
      // Standard same-day window [startMin, endMin)
      if (
        local.minutesSinceMidnight >= startMin &&
        local.minutesSinceMidnight < endMin
      ) {
        active = !hasDaysFilter || win.daysOfWeek!.includes(local.dayOfWeek);
      }
    } else {
      // Overnight-wrap window [startMin, 1440) U [0, endMin)
      if (local.minutesSinceMidnight >= startMin) {
        active = !hasDaysFilter || win.daysOfWeek!.includes(local.dayOfWeek);
      } else if (local.minutesSinceMidnight < endMin) {
        const yesterday = (local.dayOfWeek + 6) % 7;
        active = !hasDaysFilter || win.daysOfWeek!.includes(yesterday);
      }
    }

    if (active) {
      matched.push({ window: win, localFormatted: local.formatted });
    }
  }

  if (matched.length === 0) {
    const utcClock = getLocalClockParts(date, "UTC");
    return {
      multiplier: 1,
      discountPercent: 0,
      isOffPeak: false,
      matchedWindow: null,
      matchedWindows: [],
      evaluatedAt: date.toISOString(),
      evaluatedLocalTime: utcClock.formatted,
    };
  }

  // Pick steepest discount (lowest multiplier); stable on ties.
  let best = matched[0];
  for (let i = 1; i < matched.length; i += 1) {
    if (matched[i].window.multiplier < best.window.multiplier) {
      best = matched[i];
    }
  }

  return {
    multiplier: best.window.multiplier,
    discountPercent: computeDiscountPercent(best.window.multiplier),
    isOffPeak: best.window.multiplier < 1,
    matchedWindow: best.window,
    matchedWindows: matched.map((m) => m.window),
    evaluatedAt: date.toISOString(),
    evaluatedLocalTime: best.localFormatted,
  };
}

function ceilDivBigInt(numerator: bigint, denominator: bigint): bigint {
  if (numerator <= 0n) return 0n;
  return (numerator + denominator - 1n) / denominator;
}

function applyMultiplierMicroUsd(amount: bigint, multiplier: number): bigint {
  if (amount <= 0n) return 0n;
  if (multiplier >= 1) return amount;
  const scaled = BigInt(Math.round(multiplier * MULTIPLIER_SCALE));
  if (scaled <= 0n) return 0n;
  return ceilDivBigInt(amount * scaled, MULTIPLIER_SCALE_BIGINT);
}

export function microUsdToUsdDisplay(microUsd: number): number {
  return Math.round(microUsd) / 1_000_000;
}

function safeNonNegativeInt(v: number | undefined): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return 0;
  return Math.floor(v);
}

/**
 * Compute exact integer base vs off-peak discounted micro-USD cost preview.
 *
 * Accounting invariants preserved:
 * - `baseTotalMicroUsd === baseInputMicroUsd + baseOutputMicroUsd`
 * - `discountedTotalMicroUsd === discountedInputMicroUsd + discountedOutputMicroUsd`
 * - `discountedTotalMicroUsd === ceil(baseTotalMicroUsd * multiplier)`
 * - `offPeakSavingsMicroUsd === baseTotalMicroUsd - discountedTotalMicroUsd >= 0`
 */
export function computeTariffCostPreview(
  input: TariffCostPreviewInput,
): TariffCostPreviewResult {
  const inputTokens = safeNonNegativeInt(input.inputTokens);
  const outputTokens = safeNonNegativeInt(input.outputTokens);
  const rawCached = safeNonNegativeInt(input.cachedInputTokens);
  const cachedInputTokens = Math.min(inputTokens, rawCached);
  const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens);

  const inRate = BigInt(safeNonNegativeInt(input.inputMicroUsdPer1M));
  const outRate = BigInt(safeNonNegativeInt(input.outputMicroUsdPer1M));
  const cacheReadRate =
    input.cacheReadMicroUsdPer1M !== undefined &&
    input.cacheReadMicroUsdPer1M !== null
      ? BigInt(safeNonNegativeInt(input.cacheReadMicroUsdPer1M))
      : inRate;

  const uncachedInputCost = ceilDivBigInt(
    BigInt(uncachedInputTokens) * inRate,
    MICRO_USD_PER_1M,
  );
  const cachedInputCost = ceilDivBigInt(
    BigInt(cachedInputTokens) * cacheReadRate,
    MICRO_USD_PER_1M,
  );
  const baseInput = uncachedInputCost + cachedInputCost;
  const baselineAllInput = ceilDivBigInt(
    BigInt(inputTokens) * inRate,
    MICRO_USD_PER_1M,
  );
  const cacheSavings =
    baselineAllInput > baseInput ? baselineAllInput - baseInput : 0n;

  const baseOutput = ceilDivBigInt(
    BigInt(outputTokens) * outRate,
    MICRO_USD_PER_1M,
  );
  const baseTotal = baseInput + baseOutput;

  const clampedMult =
    typeof input.multiplier === "number" &&
    Number.isFinite(input.multiplier) &&
    input.multiplier > 0 &&
    input.multiplier <= 1
      ? input.multiplier
      : 1;

  const discountedTotal = applyMultiplierMicroUsd(baseTotal, clampedMult);
  const rawDiscountedInput = applyMultiplierMicroUsd(baseInput, clampedMult);
  const discountedInput =
    rawDiscountedInput > discountedTotal ? discountedTotal : rawDiscountedInput;
  const discountedOutput = discountedTotal - discountedInput;

  const offPeakSavings =
    baseTotal > discountedTotal ? baseTotal - discountedTotal : 0n;
  const totalSavings = cacheSavings + offPeakSavings;

  const baseTotalNum = Number(baseTotal);
  const discountedTotalNum = Number(discountedTotal);

  return {
    tokens: {
      inputTokens,
      uncachedInputTokens,
      cachedInputTokens,
      outputTokens,
    },
    baseCost: {
      inputMicroUsd: Number(baseInput),
      outputMicroUsd: Number(baseOutput),
      totalMicroUsd: baseTotalNum,
      totalUsd: microUsdToUsdDisplay(baseTotalNum),
      cacheSavingsMicroUsd: Number(cacheSavings),
    },
    discountedCost: {
      inputMicroUsd: Number(discountedInput),
      outputMicroUsd: Number(discountedOutput),
      totalMicroUsd: discountedTotalNum,
      totalUsd: microUsdToUsdDisplay(discountedTotalNum),
      offPeakSavingsMicroUsd: Number(offPeakSavings),
      totalSavingsMicroUsd: Number(totalSavings),
    },
  };
}
