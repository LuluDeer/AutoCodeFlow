import type { DigestPeriodType } from "./entities/employee-digest.entity";

/**
 * 周期边界纯函数（R40-W2）。
 *
 * 口径：
 *  · 日报：推送**上一完整自然日**（本地 00:00:00 ~ 24:00:00），标签 `YYYY-MM-DD`；
 *  · 周报：推送**上一完整周**（上周一 00:00:00 ~ 上周日 24:00:00），标签 ISO `YYYY-Www`。
 *
 * 时区换算只用 `Intl.DateTimeFormat` 取偏移，不引新依赖；无法识别的时区回落
 * UTC+08:00（与缺省 `Asia/Shanghai` 一致）。所有返回边界都是 UTC Date。
 */

const DAY_MS = 86_400_000;
const SHANGHAI_OFFSET_MIN = 8 * 60;

export interface PeriodBounds {
  start: Date;
  end: Date;
  label: string;
}

/** 解析 IANA 时区在给定时刻的偏移分钟；失败回落 +08:00。 */
export function getTimezoneOffsetMinutes(timezone: string, date: Date): number {
  try {
    const dtf = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "Asia/Shanghai",
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const parts = Object.fromEntries(
      dtf.formatToParts(date).map((p) => [p.type, p.value]),
    );
    const hour = Number(parts.hour) % 24;
    const asUTC = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      hour,
      Number(parts.minute),
      Number(parts.second),
    );
    return Math.round((asUTC - date.getTime()) / 60_000);
  } catch {
    return SHANGHAI_OFFSET_MIN;
  }
}

/** 取某 UTC Date 在目标时区下的本地日历分量。 */
function localParts(
  date: Date,
  offsetMin: number,
): {
  y: number;
  m: number;
  d: number;
  dow: number;
} {
  const local = new Date(date.getTime() + offsetMin * 60_000);
  return {
    y: local.getUTCFullYear(),
    m: local.getUTCMonth(),
    d: local.getUTCDate(),
    // getUTCDay：0=周日 … 6=周六
    dow: local.getUTCDay(),
  };
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** ISO 周序号（以给定日期所在周的周四定年）。 */
function isoWeek(
  year: number,
  month: number,
  day: number,
): {
  year: number;
  week: number;
} {
  const date = new Date(Date.UTC(year, month, day));
  const dayNr = (date.getUTCDay() + 6) % 7; // 周一=0
  date.setUTCDate(date.getUTCDate() - dayNr + 3); // 挪到本周四
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const firstNr = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstNr + 3);
  const week =
    1 + Math.round((date.getTime() - firstThursday.getTime()) / (7 * DAY_MS));
  return { year: date.getUTCFullYear(), week };
}

/** ISO 周 → 该周周一 00:00（UTC Date，未加时区偏移）。 */
function mondayOfIsoWeek(year: number, week: number): Date {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Nr = (jan4.getUTCDay() + 6) % 7;
  const firstMonday = new Date(jan4.getTime() - jan4Nr * DAY_MS);
  return new Date(firstMonday.getTime() + (week - 1) * 7 * DAY_MS);
}

const DAILY_LABEL_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKLY_LABEL_RE = /^(\d{4})-W(\d{2})$/;

/**
 * 解析期次标签为边界；标签格式与周期类型不匹配时返回 null。
 * 标签对应的是「本地日历日 / ISO 周」，边界按目标时区偏移换算成 UTC。
 */
export function boundsFromLabel(
  periodType: DigestPeriodType,
  label: string,
  timezone: string,
): PeriodBounds | null {
  const offset = getTimezoneOffsetMinutes(timezone, new Date());

  if (periodType === "daily") {
    const match = label.match(DAILY_LABEL_RE);
    if (!match) return null;
    const y = Number(match[1]);
    const m = Number(match[2]) - 1;
    const d = Number(match[3]);
    const start = Date.UTC(y, m, d, 0, 0, 0) - offset * 60_000;
    return {
      start: new Date(start),
      end: new Date(start + DAY_MS),
      label,
    };
  }

  const match = label.match(WEEKLY_LABEL_RE);
  if (!match) return null;
  const year = Number(match[1]);
  const week = Number(match[2]);
  if (week < 1 || week > 53) return null;
  const monday = mondayOfIsoWeek(year, week);
  const start = monday.getTime() - offset * 60_000;
  return {
    start: new Date(start),
    end: new Date(start + 7 * DAY_MS),
    label,
  };
}

/**
 * 解析周期边界。
 *
 * @param periodType 日报 / 周报
 * @param now 当前时刻（可注入便于单测）
 * @param timezone IANA 时区
 * @param label 可选期次标签；缺省 = 上一自然日 / 上一完整周
 */
export function resolvePeriod(
  periodType: DigestPeriodType,
  now: Date,
  timezone: string,
  label?: string | null,
): PeriodBounds {
  if (label) {
    const parsed = boundsFromLabel(periodType, label, timezone);
    if (parsed) return parsed;
    throw new Error(
      `Invalid period label ${label} for periodType ${periodType}`,
    );
  }

  const offset = getTimezoneOffsetMinutes(timezone, now);
  const parts = localParts(now, offset);

  if (periodType === "daily") {
    const yp = localParts(new Date(now.getTime() - DAY_MS), offset);
    const start = Date.UTC(yp.y, yp.m, yp.d, 0, 0, 0) - offset * 60_000;
    const labelText = `${yp.y}-${pad2(yp.m + 1)}-${pad2(yp.d)}`;
    return {
      start: new Date(start),
      end: new Date(start + DAY_MS),
      label: labelText,
    };
  }

  // 周报：本周一 00:00（本地），上一周 = 再往前 7 天。
  const thisMondayOffset = ((parts.dow + 6) % 7) * DAY_MS;
  const thisMonday = Date.UTC(parts.y, parts.m, parts.d) - thisMondayOffset;
  const lastMonday = thisMonday - 7 * DAY_MS;
  const start = lastMonday - offset * 60_000;
  const lastSunday = new Date(lastMonday + 6 * DAY_MS);
  const sp = localParts(lastSunday, 0);
  const iso = isoWeek(sp.y, sp.m, sp.d);
  const labelText = `${iso.year}-W${pad2(iso.week)}`;
  return {
    start: new Date(start),
    end: new Date(start + 7 * DAY_MS),
    label: labelText,
  };
}

/**
 * 判断订阅窗口是否命中：本地小时 / 分钟相等（分钟容差 5 分钟）；
 * `checkWeekday=true`（周报）时额外要求本地周几等于订阅 weekday。
 * weekday 口径：0=周日 … 6=周六，与 `localParts.dow` 一致。
 */
export function matchesSubscriptionWindow(
  subscription: {
    hour: number;
    minute: number;
    weekday: number;
    timezone: string;
  },
  now: Date,
  checkWeekday: boolean,
): boolean {
  const offset = getTimezoneOffsetMinutes(subscription.timezone, now);
  const local = new Date(now.getTime() + offset * 60_000);
  if (checkWeekday && local.getUTCDay() !== subscription.weekday) return false;
  if (local.getUTCHours() !== subscription.hour) return false;
  return Math.abs(local.getUTCMinutes() - subscription.minute) <= 5;
}
