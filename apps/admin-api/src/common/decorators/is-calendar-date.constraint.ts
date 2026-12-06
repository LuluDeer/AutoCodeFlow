import {
  IsISO8601,
  registerDecorator,
  ValidationArguments,
  ValidationOptions,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from "class-validator";

/**
 * ISO-8601 字符串里的「字面日期段」：扩展式 `YYYY-MM-DD` 与基本式 `YYYYMMDD`
 * 都收；日期段之后必须是 `T` / `t` / 空格（validator.js 默认允许空格分隔）或
 * 字符串结束。
 *
 * 刻意不处理周日期（`2026-W09-6`）与序数日期（`2026-365`）：它们没有字面
 * Y/M/D 可回读，格式合法性仍由 `@IsISO8601()` 单独裁决。不为封一个语义不同
 * 的形态而扩大本判据的适用范围。
 */
const ISO_DATE_SEGMENT_RE = /^(\d{4})-?(\d{2})-?(\d{2})(?:[Tt ]|$)/;

/**
 * 严格日历日期判定：格式由 `@IsISO8601()` 把关，这里只回答
 *「这段 Y/M/D 是不是真实存在的日历日期」。
 *
 * ## 为什么不能只信 `@IsISO8601()` / `new Date()`
 *
 * validator.js 13.15.35 的 `isISO8601` 只做**形状**检查，实测：
 *
 *   isISO8601("2026-02-30") === true
 *   isISO8601("2026-02-29") === true   // 2026 非闰年
 *   isISO8601("20260230")   === true
 *
 * 而 `Date.parse` / `new Date` 会把这些**静默归一化**（2026-02-30 → 03-02，
 * 2026-02-29 → 03-01）。本仓 from/to、startTime/endTime 这类过滤窗口此前只挂
 * `@IsISO8601()`，于是「2 月 30 日之后」被悄悄当成「3 月 2 日之后」——用户看得见
 * 的窗口平移，日志里却没有任何报错（fail-open）。
 *
 * ## 为什么对「日期段」而不是整串做 toISOString() 比对
 *
 * `Date.parse → toISOString().slice(0,10)` 是核心判据，但必须对**抽出的日期段**
 * 做，不能对整条带时区的时间串做：`2026-02-28T23:00:00-05:00` 的 UTC 日期是
 * 2026-03-01，整串比对会把这条合法输入误判成非法。把日期段按 UTC 零点解析再
 * 逐字回读，判据就与「用户写的那一天是否存在」严格对应，与当天的时间/时区解耦。
 * 这与 `common/utils/keyset-cursor.util.ts` 的日历回读判据同源（那里因为只收
 * UTC `Z` 形态，用 `getUTC*` 逐字段比对；这里要兼容偏移，故抽段后按 UTC 解析）。
 */
export function isCalendarDate(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const match = ISO_DATE_SEGMENT_RE.exec(value);
  if (!match) return false;
  const dateSegment = `${match[1]}-${match[2]}-${match[3]}`;
  const ms = Date.parse(`${dateSegment}T00:00:00Z`);
  if (Number.isNaN(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === dateSegment;
}

@ValidatorConstraint({ name: "isCalendarDate", async: false })
export class IsCalendarDateConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    // null / undefined 交给 @IsOptional（可选查询参数的「未提供」语义）。
    if (value === null || value === undefined) return true;
    // 非字符串、以及没有字面 Y/M/D 的 ISO 形态（周/序数日期）交给同一个
    // 装饰器里的 @IsISO8601() 裁决；本约束只在自己看得懂的形态上 fail-closed。
    if (typeof value !== "string" || !ISO_DATE_SEGMENT_RE.test(value)) {
      return true;
    }
    return isCalendarDate(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a real calendar date (got ${String(args.value)})`;
  }
}

/**
 * `@IsISO8601()` + 严格日历有效性，二者合一：DTO 侧只需挂一个装饰器。
 *
 * 放在 `@IsOptional()` 之后；类型不对时由 `@IsISO8601()` 先报格式错误，本约束
 * 只在确实是 ISO 形状的字符串上叠加「那天真实存在」的判定。
 */
export function IsCalendarDate(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string): void {
    // 先钉格式：复用仓库既有口径 validator.js isISO8601，不另造正则。
    // 第一个参数是 IsISO8601Options，必须显式传 undefined 才能把
    // validationOptions 落到第二个参数。
    IsISO8601(undefined, validationOptions)(object, propertyName);
    registerDecorator({
      name: "isCalendarDate",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: IsCalendarDateConstraint,
    });
  };
}
