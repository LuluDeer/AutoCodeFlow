import { ValidationPipe, BadRequestException } from "@nestjs/common";
import {
  ActivationQueryDto,
  ActivationStatsQueryDto,
} from "../dto/activation-query.dto";

/**
 * 日历有效性反证（与 audit-query / execution-query 同口径）：
 * `@IsISO8601()` 只校验形状，2026-02-30 这类不存在的日历日期会被
 * `new Date()` 静默归一到 03-02，让 from/to 过滤窗口平移而无报错。
 * 这里走真实 ValidationPipe 钉住接线后的 400/通过行为。
 */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

describe("ActivationQueryDto from/to (严格日历日期)", () => {
  const validate = (value: object) =>
    pipe.transform(value, {
      type: "query",
      metatype: ActivationQueryDto,
    }) as Promise<ActivationQueryDto>;

  it.each(["from", "to"])(
    "rejects calendar-invalid %s=2026-02-30 (400, no silent window shift)",
    async (field) => {
      await expect(validate({ [field]: "2026-02-30" })).rejects.toThrow(
        BadRequestException,
      );
    },
  );

  it.each(["2026-02-30T00:00:00.000Z", "2026-02-29", "2026-13-01"])(
    "rejects calendar-invalid %s (400)",
    async (value) => {
      await expect(validate({ from: value })).rejects.toThrow(
        BadRequestException,
      );
    },
  );

  it.each([
    "2028-02-29T00:00:00.000Z", // 闰年
    "2026-02-28T23:00:00-05:00", // 带偏移；UTC 已跨到 03-01，字面日期合法
    "2026-02-28T00:00:00+08:00",
  ])("accepts calendar-valid %s", async (value) => {
    const result = await validate({ from: value, to: value });
    expect(result.from).toBe(value);
    expect(result.to).toBe(value);
  });

  it("keeps the ISO-format gate (not-a-date still rejected)", async () => {
    await expect(validate({ from: "not-a-date" })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("from/to are optional (omitting them keeps the unfiltered window)", async () => {
    const result = await validate({});
    expect(result.from).toBeUndefined();
    expect(result.to).toBeUndefined();
  });
});

describe("ActivationStatsQueryDto from/to (严格日历日期)", () => {
  const validate = (value: object) =>
    pipe.transform(value, {
      type: "query",
      metatype: ActivationStatsQueryDto,
    }) as Promise<ActivationStatsQueryDto>;

  it.each(["from", "to"])(
    "rejects calendar-invalid %s=2026-02-30 (400)",
    async (field) => {
      await expect(validate({ [field]: "2026-02-30" })).rejects.toThrow(
        BadRequestException,
      );
    },
  );

  it.each(["2026-02-30T00:00:00Z", "2026-02-29"])(
    "rejects calendar-invalid %s (400)",
    async (value) => {
      await expect(validate({ to: value })).rejects.toThrow(
        BadRequestException,
      );
    },
  );

  it.each([
    "2028-02-29T00:00:00.000Z", // 闰年
    "2026-02-28T23:00:00-05:00", // 带时区偏移
  ])("accepts calendar-valid %s", async (value) => {
    const result = await validate({ from: value, to: value });
    expect(result.from).toBe(value);
    expect(result.to).toBe(value);
  });
});
