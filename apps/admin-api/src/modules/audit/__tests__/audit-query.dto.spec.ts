import { ValidationPipe, BadRequestException } from "@nestjs/common";
import { AuditQueryDto } from "../dto/audit-query.dto";

/**
 * R4 P1-2 regression: GET /audit with the audit-page filter set
 * (action/resource/username/startTime/endTime) must pass the global
 * ValidationPipe whitelist. None of those fields were declared on
 * PaginationDto before, so adding any filter produced
 * "property x should not exist" 400s.
 */
describe("AuditQueryDto", () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  function validate(value: object): Promise<AuditQueryDto> {
    return pipe.transform(value, {
      type: "query",
      metatype: AuditQueryDto,
    }) as Promise<AuditQueryDto>;
  }

  it("accepts the full admin-web filter set", async () => {
    const result = await validate({
      page: "1",
      pageSize: "20",
      action: "auth.login",
      resource: "user",
      username: "admin",
      startTime: "2026-01-01T00:00:00.000Z",
      endTime: "2026-01-31T23:59:59.000Z",
    });
    expect(result.action).toBe("auth.login");
    expect(result.resource).toBe("user");
    expect(result.username).toBe("admin");
    expect(result.startTime).toBe("2026-01-01T00:00:00.000Z");
    expect(result.endTime).toBe("2026-01-31T23:59:59.000Z");
    expect(result.page).toBe(1);
    expect(result.pageSize).toBe(20);
  });

  it("accepts userId as a coerced integer", async () => {
    const result = await validate({ userId: "42" });
    expect(result.userId).toBe(42);
  });

  it("accepts plain pagination only", async () => {
    const result = await validate({ page: "2" });
    expect(result.action).toBeUndefined();
    expect(result.username).toBeUndefined();
    expect(result.page).toBe(2);
  });

  it("still rejects unknown properties (forbidNonWhitelisted)", async () => {
    await expect(validate({ action: "x", evil: "1" })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("rejects a malformed startTime (not ISO 8601)", async () => {
    await expect(validate({ startTime: "not-a-date" })).rejects.toThrow(
      BadRequestException,
    );
  });

  // 严格日历日期（fail-open 反证）：@IsISO8601() 单独挂时接受 2026-02-30，
  // new Date(...) 随后静默归一到 03-02 ⇒ 审计时间窗被平移且无报错。
  it("rejects startTime=2026-02-30 with 400 (no silent window shift)", async () => {
    await expect(validate({ startTime: "2026-02-30" })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("rejects endTime=2026-02-29 in a non-leap year with 400", async () => {
    await expect(validate({ endTime: "2026-02-29" })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("accepts 2026-02-28 / leap-day 2028-02-29 / a legal timezone offset", async () => {
    const plain = await validate({ startTime: "2026-02-28" });
    expect(plain.startTime).toBe("2026-02-28");

    const leap = await validate({ endTime: "2028-02-29" });
    expect(leap.endTime).toBe("2028-02-29");

    const offset = await validate({
      startTime: "2026-02-28T23:00:00-05:00",
    });
    expect(offset.startTime).toBe("2026-02-28T23:00:00-05:00");
  });

  // AUTH-05: the (resource, resourceId) pair filter rides the same whitelist
  // — declared fields pass, undeclared ones still 400 (W4 discipline kept).
  it("AUTH-05: accepts resourceId and passes the whitelist", async () => {
    const result = await validate({ resource: "executor", resourceId: "e-1" });
    expect(result.resource).toBe("executor");
    expect(result.resourceId).toBe("e-1");
  });

  // result 筛选（success/failure）：前端下拉 + CSV 导出同滤（R4 P1-2 parity）。
  it("accepts result=success|failure", async () => {
    expect((await validate({ result: "success" })).result).toBe("success");
    expect((await validate({ result: "failure" })).result).toBe("failure");
  });

  it("rejects a result outside the success/failure whitelist", async () => {
    await expect(validate({ result: "bogus" })).rejects.toThrow(
      BadRequestException,
    );
  });
});
