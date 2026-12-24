import type { NotificationSeverity } from "./entities/notification-deferred-item.entity";

/**
 * W3-6 · 个人免打扰（DND）窗口纯函数判定，零 I/O、零状态。
 *
 * ## 语义口径
 *
 * - 每日窗口：`dndStart`/`dndEnd` 是**用户时区**本地 `HH:MM`；支持跨午夜
 *   （如 22:00–08:00）。start ≤ end 为同日窗口；start > end 为跨夜窗口。
 * - 手动免打扰：`dndUntil` 是绝对时刻（timestamptz），`now < dndUntil` 即生效，
 *   过点自动失效；清理由 service 便捷接口置 NULL。
 * - 窗口与手动二者命中其一即视为 DND 生效。
 * - critical 放行：DND 生效且 `allowCritical=true` 时，critical 项仍放行；
 *   `allowCritical=false` 时 critical 也被拦下。非 DND 时段一切级别照常放行。
 *
 * 时区换算只用 stdlib `Intl.DateTimeFormat({ timeZone }).formatToParts`（与
 * `task/maintenance-window.util.ts` 同一口径，天然 DST 正确）。非法时区 / 非法
 * `HH:MM` 保守回落：窗口不命中（fail-open，不因配置错误压住通知）。
 */

/** `HH:MM`（24h）封闭正则。 */
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 判定所需的偏好子集（实体与 DTO / 假仓储共用此形状）。 */
export interface DndPrefsLike {
  dndEnabled: boolean;
  dndStart: string | null;
  dndEnd: string | null;
  timezone: string;
  dndUntil: Date | null;
  allowCritical: boolean;
}

export interface DndEvaluation {
  /** DND 是否生效（手动或窗口任一命中）。 */
  active: boolean;
  /** 手动临时免打扰是否生效。 */
  manualActive: boolean;
  /** 每日窗口是否命中。 */
  windowActive: boolean;
}

/** 校验 `HH:MM` 形态。 */
export function isValidHHmm(value: unknown): value is string {
  return typeof value === "string" && HHMM_RE.test(value);
}

/** `HH:MM` → 当日分钟数（0–1439）；非法返回 null。 */
export function parseHHmm(value: string | null | undefined): number | null {
  if (!isValidHHmm(value)) return null;
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
}

/** 取某 instant 在指定时区的当日分钟数；非法时区回落服务端本地时间。 */
function localMinuteOfDay(now: Date, timezone: string): number {
  let hour = now.getHours();
  let minute = now.getMinutes();
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(now);
    const get = (type: string): number | null => {
      const p = parts.find((x) => x.type === type);
      if (!p) return null;
      const n = Number(p.value);
      return Number.isFinite(n) ? n : null;
    };
    const h = get("hour");
    const m = get("minute");
    if (h !== null && m !== null) {
      // 部分环境午夜 hour 输出 "24"，归一为 0。
      hour = h === 24 ? 0 : h;
      minute = m;
    }
  } catch {
    // 非法时区：回落服务端本地时间（fail-open）。
  }
  return hour * 60 + minute;
}

/**
 * 每日窗口是否命中（半开区间 [start, end)；跨午夜自然成立）。
 *
 * 与任务维护窗口同款半开口径：恰在 end 分钟视为已关窗；start 端点含在内。
 */
export function isInDailyWindow(
  now: Date,
  start: string | null,
  end: string | null,
  timezone: string,
): boolean {
  const startMin = parseHHmm(start);
  const endMin = parseHHmm(end);
  if (startMin === null || endMin === null) return false;
  const t = localMinuteOfDay(now, timezone);

  if (startMin <= endMin) {
    // 同日窗口：[start, end)
    return t >= startMin && t < endMin;
  }
  // 跨夜窗口：[start, 24:00) ∪ [00:00, end)
  return t >= startMin || t < endMin;
}

/** 评估 DND 生效情况（纯函数）。 */
export function evaluateDnd(prefs: DndPrefsLike, now: Date): DndEvaluation {
  const manualActive =
    prefs.dndUntil instanceof Date && !Number.isNaN(prefs.dndUntil.getTime())
      ? now.getTime() < prefs.dndUntil.getTime()
      : false;
  const windowActive =
    prefs.dndEnabled &&
    isInDailyWindow(now, prefs.dndStart, prefs.dndEnd, prefs.timezone);
  return { active: manualActive || windowActive, manualActive, windowActive };
}

/**
 * 某级别通知当前是否允许即时推送（纯函数）。
 *
 * 无偏好（`prefs` 为 null/undefined）→ 恒 true（HEAD 行为不变）。
 * DND 生效时：critical 且 `allowCritical` 放行；其余拦下。非 DND 时段恒 true。
 */
export function isPushAllowed(
  prefs: DndPrefsLike | null | undefined,
  severity: NotificationSeverity,
  now: Date,
): boolean {
  if (!prefs) return true;
  const evaluation = evaluateDnd(prefs, now);
  if (!evaluation.active) return true;
  if (severity === "critical" && prefs.allowCritical) return true;
  return false;
}
