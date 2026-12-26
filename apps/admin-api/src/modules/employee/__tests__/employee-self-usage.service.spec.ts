import { ForbiddenException } from "@nestjs/common";

import { ErrorCode } from "../../../common/errors/error-codes";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeSelfUsageService } from "../employee-self-usage.service";

/**
 * W40-12「我的用量」读面：可见性 + 金额口径。
 *
 * 分级（4.4）：**单测 / 内存替身**——假仓储、假 grant 谓词、假 DataSource。它证明
 * 三个分支（本人授权 200 / 非授权 403 / ADMIN 任意 200）与金额换算成立，不证明
 * 真 PG 上的 SUM 与索引行为，也不证明浏览器路径。
 */

const EMPLOYEE_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = 7;

const user = {
  id: USER_ID,
  username: "member",
  email: "member@example.com",
  role: UserRole.USER,
  isActive: true,
} as any;
const admin = { ...user, id: 1, role: UserRole.ADMIN } as any;

interface HarnessOpts {
  employeeExists?: boolean;
  grant?: boolean;
  sumRows?: { todayRu?: string; monthRu?: string }[];
  allocations?: { availableRu: number }[];
}

function harness(opts: HarnessOpts = {}) {
  const employees = {
    findOne: jest.fn(async () =>
      opts.employeeExists === false ? null : { id: EMPLOYEE_ID },
    ),
  };
  const grants = {
    findActiveForUser: jest.fn(async () =>
      opts.grant === false ? null : { id: "grant-1" },
    ),
  };
  const allocations = opts.allocations ?? [{ availableRu: 800 }];
  const budget = {
    list: jest.fn(async () => ({
      data: allocations,
      total: allocations.length,
      page: 1,
      pageSize: 1,
    })),
  };
  const dataSource = {
    query: jest.fn(
      async () => opts.sumRows ?? [{ todayRu: "1.0000", monthRu: "12.0000" }],
    ),
  };
  const service = new EmployeeSelfUsageService(
    employees as any,
    grants as any,
    budget as any,
    dataSource as any,
  );
  return { service, employees, grants, budget, dataSource };
}

const amountOf = (
  payload: { rows: { key: string; amountRu: number | null }[] },
  key: string,
) => payload.rows.find((row) => row.key === key)?.amountRu;

describe("EmployeeSelfUsageService.getSelfUsage", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("本人被授权的员工：三个数字按 usedToday / usedThisMonth / remainingQuota 顺序返回，单位 RU", async () => {
    const h = harness();
    const payload = await h.service.getSelfUsage(EMPLOYEE_ID, user);

    expect(h.grants.findActiveForUser).toHaveBeenCalledWith(
      EMPLOYEE_ID,
      USER_ID,
    );
    expect(payload.employeeId).toBe(EMPLOYEE_ID);
    expect(payload.unit).toBe("RU");
    expect(payload.rows.map((row) => row.key)).toEqual([
      "usedToday",
      "usedThisMonth",
      "remainingQuota",
    ]);
    expect(payload.rows).toEqual([
      { key: "usedToday", amountRu: 1 },
      { key: "usedThisMonth", amountRu: 12 },
      { key: "remainingQuota", amountRu: 800 },
    ]);
  });

  it("非授权员工 → 403 EMPLOYEE_GRANT_MISSING，且不查成本表、不读预算", async () => {
    const h = harness({ grant: false });

    await expect(
      h.service.getSelfUsage(EMPLOYEE_ID, user),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_GRANT_MISSING,
    });

    expect(h.dataSource.query).not.toHaveBeenCalled();
    expect(h.budget.list).not.toHaveBeenCalled();
  });

  it("ADMIN 可读任意员工：不做 grant 判定", async () => {
    const h = harness();

    const payload = await h.service.getSelfUsage(EMPLOYEE_ID, admin);

    expect(h.grants.findActiveForUser).not.toHaveBeenCalled();
    expect(amountOf(payload, "usedToday")).toBe(1);
  });

  it("员工不存在 → 404 EMPLOYEE_NOT_FOUND（先于 grant 判定）", async () => {
    const h = harness({ employeeExists: false });

    await expect(
      h.service.getSelfUsage(EMPLOYEE_ID, user),
    ).rejects.toMatchObject({ errorCode: ErrorCode.EMPLOYEE_NOT_FOUND });

    expect(h.grants.findActiveForUser).not.toHaveBeenCalled();
  });

  it("金额口径与成本读面一致：0.0001×3+0.0002=0.0005，且合计超 1e12 不截成 0", async () => {
    const h = harness({
      sumRows: [{ todayRu: "0.0005", monthRu: "1000000000000.0001" }],
    });

    const payload = await h.service.getSelfUsage(EMPLOYEE_ID, user);

    expect(amountOf(payload, "usedToday")).toBe(0.0005);
    expect(amountOf(payload, "usedThisMonth")).toBe(1000000000000.0001);
  });

  it("成本读面同款四舍五入：第 5 位 >=5 进一位，否则截断", async () => {
    const h = harness({
      sumRows: [{ todayRu: "0.00005", monthRu: "0.00004" }],
    });

    const payload = await h.service.getSelfUsage(EMPLOYEE_ID, user);

    expect(amountOf(payload, "usedToday")).toBe(0.0001);
    expect(amountOf(payload, "usedThisMonth")).toBe(0);
  });

  it("窗口按 UTC 日历：今日 00:00 与月首 00:00 作参数传给同一条 SUM，且只认 assigned_employee 归因", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-12-26T03:04:05.000Z"));
    const h = harness();

    const payload = await h.service.getSelfUsage(EMPLOYEE_ID, user);

    const [sql, params] = h.dataSource.query.mock.calls[0] as unknown as [
      string,
      unknown[],
    ];
    expect(sql).toContain("assigned_employee");
    expect(sql).toContain("$1::uuid");
    expect(params[0]).toBe(EMPLOYEE_ID);
    expect(params[1]).toEqual(new Date("2026-12-26T00:00:00.000Z"));
    expect(params[2]).toEqual(new Date("2026-12-01T00:00:00.000Z"));
    expect(params[3]).toEqual(new Date("2026-12-26T03:04:05.000Z"));
    expect(payload.todayFrom).toBe("2026-12-26T00:00:00.000Z");
    expect(payload.monthFrom).toBe("2026-12-01T00:00:00.000Z");
    expect(payload.asOf).toBe("2026-12-26T03:04:05.000Z");
  });

  it("剩余额度直接取预算读面的 availableRu（员工层、生效中）；无生效分配 → null", async () => {
    const withAllocation = harness({ allocations: [{ availableRu: 975 }] });
    const first = await withAllocation.service.getSelfUsage(EMPLOYEE_ID, user);
    expect(withAllocation.budget.list).toHaveBeenCalledWith({
      scope: "employee",
      scopeId: EMPLOYEE_ID,
      active: true,
      pageSize: 1,
    });
    expect(amountOf(first, "remainingQuota")).toBe(975);

    const withoutAllocation = harness({ allocations: [] });
    const second = await withoutAllocation.service.getSelfUsage(
      EMPLOYEE_ID,
      user,
    );
    expect(amountOf(second, "remainingQuota")).toBeNull();
  });

  it("未授权时抛的是 HTTP 403（AppError 挂到 Nest 的 ForbiddenException 上，与工位读面同款）", async () => {
    const h = harness({ grant: false });
    await expect(
      h.service.getSelfUsage(EMPLOYEE_ID, user),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
