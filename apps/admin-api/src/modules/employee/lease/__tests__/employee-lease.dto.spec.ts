import { validateSync } from "class-validator";

import {
  CreateEmployeeResourceLeaseDto,
  RenewEmployeeResourceLeaseDto,
} from "../dto/employee-lease.dto";

function errorsOf<T extends object>(dto: T, input: Record<string, unknown>) {
  return validateSync(Object.assign(dto, input), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
}

describe("employee-lease DTO（P2-B §4）", () => {
  it("创建租约：合法输入通过", () => {
    const errors = errorsOf(new CreateEmployeeResourceLeaseDto(), {
      resourceKey: "task:t1",
      holderRunId: "session-a",
      ttlSeconds: 120,
      mode: "exclusive",
    });
    expect(errors).toHaveLength(0);
  });

  it("创建租约：缺字段 / TTL 越界 / mode 非法均被拒", () => {
    expect(
      errorsOf(new CreateEmployeeResourceLeaseDto(), {
        holderRunId: "session-a",
      }).length,
    ).toBeGreaterThan(0);
    expect(
      errorsOf(new CreateEmployeeResourceLeaseDto(), {
        resourceKey: "task:t1",
      }).length,
    ).toBeGreaterThan(0);
    expect(
      errorsOf(new CreateEmployeeResourceLeaseDto(), {
        resourceKey: "task:t1",
        holderRunId: "session-a",
        ttlSeconds: 0,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      errorsOf(new CreateEmployeeResourceLeaseDto(), {
        resourceKey: "task:t1",
        holderRunId: "session-a",
        ttlSeconds: 86_401,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      errorsOf(new CreateEmployeeResourceLeaseDto(), {
        resourceKey: "task:t1",
        holderRunId: "session-a",
        mode: "nope",
      }).length,
    ).toBeGreaterThan(0);
  });

  it("创建租约：resourceKey 超过 255 字符被拒", () => {
    expect(
      errorsOf(new CreateEmployeeResourceLeaseDto(), {
        resourceKey: "x".repeat(256),
        holderRunId: "session-a",
      }).length,
    ).toBeGreaterThan(0);
  });

  it("续租：token 必须是正整数", () => {
    expect(
      errorsOf(new RenewEmployeeResourceLeaseDto(), {
        fencingToken: 7,
        ttlSeconds: 120,
      }),
    ).toHaveLength(0);
    expect(
      errorsOf(new RenewEmployeeResourceLeaseDto(), {
        fencingToken: 0,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      errorsOf(new RenewEmployeeResourceLeaseDto(), {
        fencingToken: "7",
      }).length,
    ).toBeGreaterThan(0);
  });
});
