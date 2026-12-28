/**
 * 数字员工工作时段窗（Work Schedule）纯函数层。
 *
 * 零 Nest / DB / 时钟依赖：所有时刻由调用方以 Date 传入，判定只依赖显式参数。
 *
 * ## 语义
 *
 * - 窗口 `[startHour:00, endHour:00)` 按 `schedule.timezone` 的 IANA 墙钟解释
 *   （用 Intl.DateTimeFormat 分时区，不读宿主时区）：开始时刻包含、结束时刻
 *   不包含。`endHour=24` 即 24:00（当天最后一分钟仍允许）。
 * - `startHour >= endHour` 表示跨零点夜班（如 22→6：当天 22:00–23:59 与次日
 *   00:00–05:59）；`startHour === endHour` 是跨零点整圈的 24 小时班
 *   （如 9→9：当天 09:00 至次日 08:59）。
 * - **跨夜的工作日归前一天**：凌晨 00:00–endHour 这一段算「前一天（开班日）」
 *   的工作日。例：workDays 只含周一、22→6，则周二 05:00 允许（属于周一夜班），
 *   周二 22:00 不允许（周二不是工作日）。这样 workDays 直观表示「哪一天开班」。
 * - 无 schedule（null）由 Service 层处理：默认允许 / 全时；本文件不感知 null。
 */

/** 默认时区（与迁移 1790000000358 的 DEFAULT 同值）。 */
export const WORK_SCHEDULE_DEFAULT_TIMEZONE = "Asia/Shanghai";

/** 窗口外（scheduled 路径）的拒绝原因码。 */
export const WORK_SCHEDULE_OUTSIDE_WINDOW_REASON =
  "outside_work_window" as const;

const MINUTE_MS = 60_000;
/** nextWindowStart 最多向后找 14 天（覆盖整周排班 + DST 余量）。 */
const NEXT_WINDOW_SCAN_DAYS = 14;

/** 调用方传入的工作时段窗最小形状（实体 / DTO 均结构兼容）。 */
export interface WorkScheduleWindow {
  startHour: number;
  endHour: number;
  timezone: string;
  workDays: readonly number[];
}

/** 无效配置：消息列全部问题，供 Service 转成 WORK_SCHEDULE_INVALID。 */
export class WorkScheduleValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(issues.join("；"));
    this.name = "WorkScheduleValidationError";
    this.issues = issues;
  }
}

const WEEKDAY_TO_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = FORMATTER_CACHE.get(timeZone);
  if (cached) return cached;
  const made = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  FORMATTER_CACHE.set(timeZone, made);
  return made;
}

interface LocalClock {
  /** 0=周日 … 6=周六（en-US weekday 缩写换算）。 */
  weekday: number;
  minuteOfDay: number;
}

function localClock(now: Date, timeZone: string): LocalClock {
  const parts = formatterFor(timeZone).formatToParts(now);
  let weekday = -1;
  let hour = -1;
  let minute = -1;
  for (const part of parts) {
    if (part.type === "weekday") weekday = WEEKDAY_TO_INDEX[part.value] ?? -1;
    else if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
  }
  if (weekday < 0 || hour < 0 || minute < 0) {
    throw new WorkScheduleValidationError(["timezone 无法解析本地时间"]);
  }
  return { weekday, minuteOfDay: hour * 60 + minute };
}

/**
 * 校验工作时段配置；返回问题列表（空数组 = 合法）。
 *
 * 值域：startHour 整数 0-23；endHour 整数 1-24；timezone 为合法 IANA 时区；
 * workDays 为 0-6 的整数数组（不可重复）。startHour === endHour 按跨零点
 * 24 小时整圈处理（与 startHour >= endHour 的跨零点口径一致）。
 */
export function validateWorkSchedule(schedule: unknown): string[] {
  if (schedule === null || typeof schedule !== "object") {
    return ["工作时段配置必须是对象"];
  }
  const record = schedule as Record<string, unknown>;
  const issues: string[] = [];

  const startHour = record.startHour;
  const endHour = record.endHour;
  const startOk =
    typeof startHour === "number" &&
    Number.isInteger(startHour) &&
    startHour >= 0 &&
    startHour <= 23;
  const endOk =
    typeof endHour === "number" &&
    Number.isInteger(endHour) &&
    endHour >= 1 &&
    endHour <= 24;
  if (!startOk) issues.push("startHour 必须是 0-23 的整数");
  if (!endOk) issues.push("endHour 必须是 1-24 的整数（24 = 24:00）");

  const timezone = record.timezone;
  if (typeof timezone !== "string" || !timezone.trim()) {
    issues.push("timezone 不能为空");
  } else if (timezone.length > 64) {
    issues.push("timezone 不能超过 64 个字符");
  } else {
    try {
      formatterFor(timezone);
    } catch {
      issues.push(`timezone 不是合法的 IANA 时区：${timezone}`);
    }
  }

  const workDays = record.workDays;
  if (!Array.isArray(workDays)) {
    issues.push("workDays 必须是 0-6 的整数数组（0=周日 … 6=周六）");
  } else {
    for (const day of workDays) {
      if (
        typeof day !== "number" ||
        !Number.isInteger(day) ||
        day < 0 ||
        day > 6
      ) {
        issues.push("workDays 的每一项必须是 0-6 的整数（0=周日 … 6=周六）");
        break;
      }
    }
    if (new Set(workDays).size !== workDays.length) {
      issues.push("workDays 不能包含重复值");
    }
  }
  return issues;
}

export function assertValidWorkSchedule(
  schedule: unknown,
): asserts schedule is WorkScheduleWindow {
  const issues = validateWorkSchedule(schedule);
  if (issues.length > 0) throw new WorkScheduleValidationError(issues);
}

function assertValidNow(now: unknown): asserts now is Date {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new WorkScheduleValidationError(["now 必须是有效的 Date"]);
  }
}

/** 假定 schedule 已通过校验的窗口判定（不被导出的快速路径）。 */
function isWithinValidated(now: Date, schedule: WorkScheduleWindow): boolean {
  const local = localClock(now, schedule.timezone);
  const start = schedule.startHour * 60;
  const end = schedule.endHour * 60;
  const workDays = schedule.workDays;
  if (start < end) {
    return (
      workDays.includes(local.weekday) &&
      local.minuteOfDay >= start &&
      local.minuteOfDay < end
    );
  }
  // 跨零点（start >= end）：当日 start:00 起算今天的工作日；
  // 次日 00:00–end:00 的凌晨段归前一天（开班日）的工作日。
  if (local.minuteOfDay >= start) return workDays.includes(local.weekday);
  if (local.minuteOfDay < end) {
    return workDays.includes((local.weekday + 6) % 7);
  }
  return false;
}

/** now 是否落在工作时段窗内（开始含、结束不含；按 timezone 的本地墙钟）。 */
export function withinWorkWindow(
  now: Date,
  schedule: WorkScheduleWindow,
): boolean {
  assertValidNow(now);
  assertValidWorkSchedule(schedule);
  return isWithinValidated(now, schedule);
}

/**
 * 从 now 起最早落在窗内的时刻（整分钟粒度，<= now 则原样返回 now）。
 *
 * - now 已在窗内 → 返回 now（最早可执行时刻）；
 * - 窗外 → 返回下一个窗口开始的整分钟（按 timezone 的墙钟 + workDays 扫描）；
 * - workDays 为空 / 14 天内找不到 → null。
 */
export function nextWindowStart(
  now: Date,
  schedule: WorkScheduleWindow,
): Date | null {
  assertValidNow(now);
  assertValidWorkSchedule(schedule);
  if (isWithinValidated(now, schedule)) return new Date(now.getTime());
  if (schedule.workDays.length === 0) return null;

  const base = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
  const maxSteps = NEXT_WINDOW_SCAN_DAYS * 24 * 60;
  for (let step = 1; step <= maxSteps; step += 1) {
    const candidate = new Date(base + step * MINUTE_MS);
    if (isWithinValidated(candidate, schedule)) return candidate;
  }
  return null;
}
