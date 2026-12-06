import "reflect-metadata";
import { IsOptional, validate } from "class-validator";
import { isCalendarDate, IsCalendarDate } from "../is-calendar-date.constraint";

/**
 * fail-open 反证：`@IsISO8601()` 只校验**形状**，接受数据库里根本不存在的
 * 日历日期（实测 validator 13.15.35：isISO8601("2026-02-30") === true）。
 * `new Date("2026-02-30T00:00:00Z")` 又静默归一到 03-02，于是 from/to、
 * startTime/endTime 这类过滤窗口被平移而没有任何报错。
 *
 * 本组用例钉三件事：
 *   1. 前提确实成立（不是凭记忆断言 validator 的行为）；
 *   2. 不存在的日历日期在 DTO 层被拒（400）；
 *   3. 合法日期、闰年、带时区偏移的 ISO 仍通过——收紧没有变成拆校验。
 */
class WindowDto {
  @IsOptional()
  @IsCalendarDate()
  from?: string;

  @IsOptional()
  @IsCalendarDate()
  to?: string;
}

describe("IsCalendarDate：严格日历日期（fail-open 反证）", () => {
  const errorsFor = async (field: "from" | "to", value: unknown) => {
    const dto = new WindowDto();
    (dto as unknown as Record<string, unknown>)[field] = value;
    const errors = await validate(dto);
    return errors.filter((e) => e.property === field);
  };

  it("前提：validator.js 默认 isISO8601 接受不存在的日历日期", async () => {
    const validator = await import("validator");
    expect(validator.default.isISO8601("2026-02-30")).toBe(true);
    expect(validator.default.isISO8601("2026-02-29")).toBe(true); // 2026 非闰年
    expect(validator.default.isISO8601("20260230")).toBe(true);
  });

  it.each([
    "2026-02-30", // 2 月没有 30 日
    "2026-02-29", // 2026 非闰年
    "2026-02-30T00:00:00Z",
    "2026-02-30T00:00:00+08:00", // 带偏移同样被静默归一
    "2026-02-30 00:00:00Z", // 空格分隔
    "20260230", // 基本式
    "2026-13-01", // 月越界
  ])("拒绝：%s", async (value) => {
    expect(await errorsFor("from", value)).not.toHaveLength(0);
    expect(isCalendarDate(value)).toBe(false);
  });

  it.each([
    "2026-02-28",
    "2028-02-29", // 闰年
    "2026-02-28T00:00:00Z",
    "2026-02-28T23:00:00-05:00", // UTC 已跨到 03-01，但字面日期合法
    "2026-02-28T00:00:00+08:00",
    "20260228",
  ])("通过：%s", async (value) => {
    expect(await errorsFor("from", value)).toHaveLength(0);
    expect(isCalendarDate(value)).toBe(true);
  });

  it("to 字段同样受约束（窗口终点不会被平移）", async () => {
    expect(await errorsFor("to", "2026-02-30")).not.toHaveLength(0);
    expect(await errorsFor("to", "2026-02-28")).toHaveLength(0);
  });

  it("省略 / null 交给 @IsOptional，通过", async () => {
    expect(await errorsFor("from", undefined)).toHaveLength(0);
    expect(await errorsFor("from", null)).toHaveLength(0);
  });

  it("非 ISO 字符串仍被 @IsISO8601() 拒绝（格式闸没有被拆掉）", async () => {
    expect(await errorsFor("from", "not-a-date")).not.toHaveLength(0);
    expect(await errorsFor("from", 123)).not.toHaveLength(0);
  });

  it("纯函数对非字符串返回 false（可选/类型语义由约束层负责）", () => {
    expect(isCalendarDate(undefined)).toBe(false);
    expect(isCalendarDate(null)).toBe(false);
    expect(isCalendarDate(42)).toBe(false);
    expect(isCalendarDate({})).toBe(false);
  });
});
