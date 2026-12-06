import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { ListArtifactRowsDto } from "../dto/artifact-index.dto";

/**
 * ARTIFACTS 索引过滤窗口的 fail-open 反证：
 * `from` / `to` 此前只挂 `@IsISO8601()`，而 validator.js 13.15.35 接受
 * `2026-02-30` 这类不存在的日历日期，`new Date(...)` 随后静默归一到 03-02，
 * 用户拿到的不是「2 月 30 日之后」而是「3 月 2 日之后」，且无任何报错。
 *
 * 这里通过真实的全局 ValidationPipe 断言 HTTP 400，而不是只测装饰器——
 * 接线本身（DTO 上挂的是 @IsCalendarDate 而非 @IsISO8601）也是被测对象。
 */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

const validate = (value: object) =>
  pipe.transform(value, {
    type: "query",
    metatype: ListArtifactRowsDto,
  }) as Promise<ListArtifactRowsDto>;

describe("ListArtifactRowsDto 的 from/to：严格日历日期", () => {
  it("rejects from=2026-02-30 with 400 (no silent window shift)", async () => {
    await expect(validate({ from: "2026-02-30" })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("rejects to=2026-02-30 with 400", async () => {
    await expect(validate({ to: "2026-02-30" })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("rejects a non-leap 2026-02-29", async () => {
    await expect(validate({ from: "2026-02-29" })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("accepts 2026-02-28 / leap-day 2028-02-29 (not tightened away)", async () => {
    const result = await validate({
      from: "2026-02-28",
      to: "2028-02-29",
    });
    expect(result.from).toBe("2026-02-28");
    expect(result.to).toBe("2028-02-29");
  });

  it("accepts a legal ISO with a timezone offset", async () => {
    // UTC 已跨到 03-01，但字面日期 2026-02-28 真实存在 ⇒ 必须放行。
    const result = await validate({ from: "2026-02-28T23:00:00-05:00" });
    expect(result.from).toBe("2026-02-28T23:00:00-05:00");
  });

  it("still rejects a malformed format (not-a-date)", async () => {
    await expect(validate({ from: "not-a-date" })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("keeps from/to optional", async () => {
    const result = await validate({ page: "1" });
    expect(result.from).toBeUndefined();
    expect(result.to).toBeUndefined();
  });
});
