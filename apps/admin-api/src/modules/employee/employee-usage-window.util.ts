import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { isCalendarDate } from "../../common/decorators/is-calendar-date.constraint";

/**
 * 切片 C（契约 §2.3-C1）：使用情况时间窗解析（纯函数，无 IO / 无 Nest 依赖）。
 *
 * 语义口径：
 * - `from` / `to` 接受 ISO 8601 时刻串或 `YYYY-MM-DD` 字面日期；
 * - 字面日期：`from` 落当天 00:00:00.000（UTC），`to` 落当天 23:59:59.999（UTC）；
 * - 缺省：`to` = 现在，`from` = `to - 30 天`；只给一个时另一个按缺省补齐；
 * - 非法值（不可解析 / `from > to` / 跨度 > 366 天）⇒ 400 `VALIDATION_FAILED`
 *   （复用既有码，不新增错误码），fail-closed 不查库。
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** 缺省回看窗口：30 天。 */
export const USAGE_DEFAULT_LOOKBACK_DAYS = 30;
/** 窗口跨度上限：366 天（含闰年）。 */
export const USAGE_MAX_SPAN_DAYS = 366;

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface UsageWindow {
  /** 窗口起点（含，左闭）。 */
  from: Date;
  /** 窗口终点（含，右闭；字面日期已落到当天 23:59:59.999）。 */
  to: Date;
}

function validationError(detail: string): AppError {
  return new AppError(ErrorCode.VALIDATION_FAILED, { detail });
}

/** 解析单侧边界；`side=to` 的字面日期落到当天末尾。 */
function parseBound(raw: string, side: "from" | "to"): Date {
  const trimmed = raw.trim();
  if (DATE_ONLY_RE.test(trimmed)) {
    if (!isCalendarDate(trimmed)) {
      throw validationError(`非法日历日期：${raw}`);
    }
    const dayStart = Date.parse(`${trimmed}T00:00:00.000Z`);
    if (Number.isNaN(dayStart)) throw validationError(`非法日期：${raw}`);
    return side === "to" ? new Date(dayStart + DAY_MS - 1) : new Date(dayStart);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw validationError(`不可解析的时间：${raw}`);
  }
  return parsed;
}

/**
 * 解析使用情况窗口。
 *
 * @param rawFrom 可选 `from`（ISO 时刻或 `YYYY-MM-DD`）
 * @param rawTo 可选 `to`（ISO 时刻或 `YYYY-MM-DD`）
 * @param now 时钟注入点（测试可固定）；缺省当前时刻
 */
export function parseUsageWindow(
  rawFrom?: string | null,
  rawTo?: string | null,
  now: Date = new Date(),
): UsageWindow {
  const to = rawTo && rawTo.trim() ? parseBound(rawTo, "to") : now;
  const from =
    rawFrom && rawFrom.trim()
      ? parseBound(rawFrom, "from")
      : new Date(to.getTime() - USAGE_DEFAULT_LOOKBACK_DAYS * DAY_MS);

  if (from.getTime() > to.getTime()) {
    throw validationError("from 不能晚于 to");
  }
  if (to.getTime() - from.getTime() > USAGE_MAX_SPAN_DAYS * DAY_MS) {
    throw validationError(`时间窗跨度不能超过 ${USAGE_MAX_SPAN_DAYS} 天`);
  }
  return { from, to };
}
