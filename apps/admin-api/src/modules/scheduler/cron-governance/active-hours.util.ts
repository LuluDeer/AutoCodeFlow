/**
 * Per-automation active-hours window validation & DST-safe wall-clock evaluation.
 *
 * Supports:
 * - Daytime windows: e.g. { start: "09:00", end: "18:00", timezone: "Asia/Shanghai" }
 * - Full-day window: { start: "00:00", end: "24:00", timezone: "UTC" }
 * - Overnight wrap windows: e.g. { start: "22:00", end: "06:00", timezone: "America/New_York" }
 * - DST-safe wall-clock resolution via Intl.DateTimeFormat (handles spring-forward gaps
 *   and fall-back repeated hours accurately).
 */

export interface ActiveHoursWindow {
  /** Start time in 24-hour HH:MM format (00:00..23:59). */
  start: string;
  /** End time in 24-hour HH:MM format (00:00..24:00; "24:00" allowed). */
  end: string;
  /** IANA timezone identifier (e.g. "UTC", "Asia/Shanghai", "America/New_York"). */
  timezone: string;
}

export interface ValidatedActiveHoursWindow extends ActiveHoursWindow {
  /** Minutes since midnight for start (0..1439). */
  startMinutes: number;
  /** Minutes since midnight for end (0..1440, where 1440 represents "24:00"). */
  endMinutes: number;
  /** True when startMinutes > endMinutes (window wraps past midnight). */
  overnight: boolean;
}

export interface WallClockDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dayOfWeek: number;
}

/** Validation error thrown when active-hours window or timezone inputs are invalid. */
export class ActiveHoursValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActiveHoursValidationError";
  }
}

const START_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const END_TIME_RE = /^(?:([01]\d|2[0-3]):([0-5]\d)|(24):(00))$/;
const RAW_OFFSET_TZ_RE = /^(?:[+-]\d|(?:UTC|GMT)[+-]\d)/i;
const MAX_TIMEZONE_LENGTH = 64;
const FORMATTER_CACHE_MAX = 128;

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function getOrCreateFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = FORMATTER_CACHE.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
  });
  if (FORMATTER_CACHE.size >= FORMATTER_CACHE_MAX) {
    FORMATTER_CACHE.clear();
  }
  FORMATTER_CACHE.set(timeZone, formatter);
  return formatter;
}

/**
 * Checks whether a value is a valid IANA timezone identifier accepted by Intl.
 * Rejects empty strings, whitespace-containing values, and raw numeric offset strings
 * (e.g. "+08:00" or "UTC+8").
 */
export function isValidIanaTimeZone(timezone: unknown): timezone is string {
  if (typeof timezone !== "string") return false;
  const trimmed = timezone.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_TIMEZONE_LENGTH ||
    /\s/.test(trimmed) ||
    RAW_OFFSET_TZ_RE.test(trimmed)
  ) {
    return false;
  }
  try {
    getOrCreateFormatter(trimmed);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates and normalizes an IANA timezone string; throws ActiveHoursValidationError on failure.
 */
export function validateIanaTimeZone(timezone: unknown): string {
  if (typeof timezone !== "string" || !timezone.trim()) {
    throw new ActiveHoursValidationError(
      "timezone is required and must be a valid IANA timezone",
    );
  }
  const trimmed = timezone.trim();
  if (!isValidIanaTimeZone(trimmed)) {
    throw new ActiveHoursValidationError(`Invalid IANA timezone: "${trimmed}"`);
  }
  return trimmed;
}

/**
 * Extracts DST-aware wall-clock date/time components for `date` in the given IANA timezone.
 */
export function getWallClockPartsInTimeZone(
  date: Date,
  timeZone: string,
): WallClockDateParts {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new ActiveHoursValidationError("Invalid Date instance");
  }
  const tz = validateIanaTimeZone(timeZone);

  if (tz === "UTC" || tz === "Etc/UTC") {
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),
      dayOfWeek: date.getUTCDay(),
    };
  }

  const formatter = getOrCreateFormatter(tz);
  const parts = formatter.formatToParts(date);
  const out: WallClockDateParts = {
    year: 1970,
    month: 1,
    day: 1,
    hour: 0,
    minute: 0,
    second: 0,
    dayOfWeek: 0,
  };
  for (const part of parts) {
    switch (part.type) {
      case "year":
        out.year = Number(part.value);
        break;
      case "month":
        out.month = Number(part.value);
        break;
      case "day":
        out.day = Number(part.value);
        break;
      case "hour": {
        const h = Number(part.value);
        // Guard against ICU builds emitting "24" for midnight even with h23.
        out.hour = h === 24 ? 0 : h;
        break;
      }
      case "minute":
        out.minute = Number(part.value);
        break;
      case "second":
        out.second = Number(part.value);
        break;
      case "weekday":
        out.dayOfWeek = WEEKDAY_MAP[part.value] ?? 0;
        break;
    }
  }
  return out;
}

function parseStartTimeMinutes(raw: unknown): {
  formatted: string;
  minutes: number;
} {
  if (typeof raw !== "string") {
    throw new ActiveHoursValidationError(
      'activeHours.start must be a string in "HH:MM" format (00:00..23:59)',
    );
  }
  const trimmed = raw.trim();
  const match = START_TIME_RE.exec(trimmed);
  if (!match) {
    throw new ActiveHoursValidationError(
      `Invalid activeHours.start "${trimmed}": expected "HH:MM" in 00:00..23:59`,
    );
  }
  const hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  return { formatted: trimmed, minutes: hours * 60 + minutes };
}

function parseEndTimeMinutes(raw: unknown): {
  formatted: string;
  minutes: number;
} {
  if (typeof raw !== "string") {
    throw new ActiveHoursValidationError(
      'activeHours.end must be a string in "HH:MM" format (00:00..24:00)',
    );
  }
  const trimmed = raw.trim();
  const match = END_TIME_RE.exec(trimmed);
  if (!match) {
    throw new ActiveHoursValidationError(
      `Invalid activeHours.end "${trimmed}": expected "HH:MM" in 00:00..24:00`,
    );
  }
  if (match[3] === "24") {
    return { formatted: "24:00", minutes: 1440 };
  }
  const hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  return { formatted: trimmed, minutes: hours * 60 + minutes };
}

/**
 * Strictly parses and validates an `ActiveHoursWindow` configuration.
 * Throws `ActiveHoursValidationError` on invalid HH:MM, invalid IANA timezone,
 * or zero-length window (start === end).
 */
export function parseActiveHoursWindow(
  window: ActiveHoursWindow,
): ValidatedActiveHoursWindow {
  if (!window || typeof window !== "object") {
    throw new ActiveHoursValidationError("activeHours must be an object");
  }
  const start = parseStartTimeMinutes(window.start);
  const end = parseEndTimeMinutes(window.end);
  const timezone = validateIanaTimeZone(window.timezone);

  if (start.minutes === end.minutes) {
    throw new ActiveHoursValidationError(
      `activeHours.start ("${start.formatted}") and activeHours.end ("${end.formatted}") cannot be identical`,
    );
  }

  return {
    start: start.formatted,
    end: end.formatted,
    timezone,
    startMinutes: start.minutes,
    endMinutes: end.minutes,
    overnight: start.minutes > end.minutes,
  };
}

function isMinuteWithinValidatedWindow(
  minuteOfDay: number,
  parsed: ValidatedActiveHoursWindow,
): boolean {
  if (parsed.overnight) {
    return (
      minuteOfDay >= parsed.startMinutes || minuteOfDay < parsed.endMinutes
    );
  }
  return minuteOfDay >= parsed.startMinutes && minuteOfDay < parsed.endMinutes;
}

/**
 * Evaluates whether `date` falls within the configured `activeHours` window
 * using DST-safe local wall-clock conversion in `window.timezone`.
 *
 * Interval semantics: half-open `[start, end)` in local wall-clock minutes:
 * - Daytime (`start < end`): `start <= localMinute < end` (with `end: "24:00"` => 1440,
 *   so `00:00`..`24:00` covers all minutes 00:00..23:59).
 * - Overnight (`start > end`): `localMinute >= start || localMinute < end`.
 */
export function isWithinActiveHours(
  date: Date,
  window: ActiveHoursWindow,
): boolean {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new ActiveHoursValidationError("Invalid Date instance");
  }
  const parsed = parseActiveHoursWindow(window);
  const wall = getWallClockPartsInTimeZone(date, parsed.timezone);
  const minuteOfDay = wall.hour * 60 + wall.minute;
  return isMinuteWithinValidatedWindow(minuteOfDay, parsed);
}

/**
 * Finds the earliest timestamp at or after `date` that falls within `window`,
 * searching up to `maxLookaheadHours` hours ahead (default 48).
 *
 * - If `date` is already within `window`, returns `new Date(date.getTime())`.
 * - Otherwise scans forward across DST transitions safely and returns the first
 *   minute-aligned UTC instant whose local wall-clock time enters `[start, end)`.
 * - Returns `null` if no active window starts within `maxLookaheadHours`.
 */
export function nextActiveWindowStart(
  date: Date,
  window: ActiveHoursWindow,
  maxLookaheadHours = 48,
): Date | null {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new ActiveHoursValidationError("Invalid Date instance");
  }
  if (
    typeof maxLookaheadHours !== "number" ||
    !Number.isFinite(maxLookaheadHours) ||
    maxLookaheadHours < 0
  ) {
    throw new ActiveHoursValidationError(
      "maxLookaheadHours must be a finite non-negative number",
    );
  }

  const parsed = parseActiveHoursWindow(window);
  const initialWall = getWallClockPartsInTimeZone(date, parsed.timezone);
  if (
    isMinuteWithinValidatedWindow(
      initialWall.hour * 60 + initialWall.minute,
      parsed,
    )
  ) {
    return new Date(date.getTime());
  }

  const horizonTs = date.getTime() + Math.floor(maxLookaheadHours * 3_600_000);
  // Start at the next whole minute strictly after `date`.
  let cursorTs = Math.floor(date.getTime() / 60_000) * 60_000 + 60_000;

  // Leave > 2 hours of safety buffer before coarse jumping so even extreme DST shifts
  // (up to ±120 min) or narrow 1-minute active windows can never be overshot.
  const DST_SAFE_MARGIN_MINUTES = 125;

  while (cursorTs <= horizonTs) {
    const candidate = new Date(cursorTs);
    const wall = getWallClockPartsInTimeZone(candidate, parsed.timezone);
    const minuteOfDay = wall.hour * 60 + wall.minute;

    if (isMinuteWithinValidatedWindow(minuteOfDay, parsed)) {
      return candidate;
    }

    const minutesUntilStart = (parsed.startMinutes - minuteOfDay + 1440) % 1440;
    if (minutesUntilStart > DST_SAFE_MARGIN_MINUTES + 5) {
      const jumpMinutes = minutesUntilStart - DST_SAFE_MARGIN_MINUTES;
      cursorTs += jumpMinutes * 60_000;
    } else {
      cursorTs += 60_000;
    }
  }

  return null;
}
