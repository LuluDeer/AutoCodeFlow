/**
 * R40-W2 汇总服务单测（第 2 级：假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖面：
 *  ① 权限：ADMIN 可生成；USER 无有效 grant → EMPLOYEE_DIGEST_FORBIDDEN；
 *  ② 无样本成功率为 null（完成 + 失败 = 0），有样本按 完成/(完成+失败) 算 0-100；
 *  ③ 同周期手动重生成不插重复行（命中既有行更新内容）；
 *  ④ USER 访问未授权员工汇总 → 404 EMPLOYEE_DIGEST_NOT_FOUND；
 *  ⑤ 订阅：无 grant 禁止新建；默认时间日报 18:00 / 周报 17:00；非创建者禁止改删；
 *  ⑥ 订阅扫描：窗口外 / 已投递跳过；CAS 抢占 0 行不生成；赢家生成且投递成功才写 deliveredAt。
 */
import { DataSource } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import { EmployeeDigestService } from "../employee-digest.service";
import type { EmployeeDigest } from "../entities/employee-digest.entity";
import type { EmployeeDigestSubscription } from "../entities/employee-digest-subscription.entity";

const ADMIN = {
  id: 1,
  username: "admin",
  email: "a@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const BOB = {
  id: 3,
  username: "bob",
  email: "bob@x",
  role: UserRole.USER,
  isActive: true,
};

const EMP_A = {
  id: "emp-A",
  name: "员工A",
  title: "客服",
  status: "published",
};
const EMP_B = {
  id: "emp-B",
  name: "员工B",
  title: "销售",
  status: "published",
};

function makeDigestRow(over: Partial<EmployeeDigest> = {}): EmployeeDigest {
  return {
    id: "digest-1",
    employeeId: EMP_A.id,
    periodType: "daily",
    periodStart: new Date("2026-12-22T16:00:00.000Z"),
    periodEnd: new Date("2026-12-23T16:00:00.000Z"),
    periodLabel: "2026-12-23",
    triggerSource: "manual",
    status: "ready",
    contentMarkdown: null,
    metrics: null,
    generatedBy: "2",
    deliveredAt: null,
    error: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

interface Harness {
  service: EmployeeDigestService;
  digestRows: EmployeeDigest[];
  subRows: EmployeeDigestSubscription[];
  query: jest.Mock;
  digestRepo: any;
  subRepo: any;
  subQb: any;
  notify: jest.Mock;
}

function makeHarness(
  opts: { grants?: string[]; digest?: EmployeeDigest | null } = {},
): Harness {
  const digestRows: EmployeeDigest[] = opts.digest ? [opts.digest] : [];
  const subRows: EmployeeDigestSubscription[] = [];
  const grants = (opts.grants ?? [EMP_A.id]).map((employeeId) => ({
    employeeId,
    userId: ALICE.id,
    principalKind: "user",
    status: "active",
    expiryAt: null,
  }));

  const digestRepo: any = {
    create: jest.fn((row: any) => row),
    // 与真实 TypeORM Repository.save 对齐：已在库中的同一行（同引用或同 id）
    // 原地更新，不重复 push；只有新行才追加。
    save: jest.fn(async (row: any) => {
      const existing = digestRows.find(
        (r) => r === row || (row.id !== undefined && r.id === row.id),
      );
      if (existing) {
        Object.assign(existing, row, { updatedAt: new Date() });
        return existing;
      }
      row.id = row.id ?? `digest-${digestRows.length + 1}`;
      row.createdAt = row.createdAt ?? new Date();
      row.updatedAt = new Date();
      digestRows.push(row);
      return row;
    }),
    findOne: jest.fn(
      async ({ where }: any) =>
        digestRows.find(
          (r) =>
            r.employeeId === where.employeeId &&
            r.periodType === where.periodType &&
            r.periodLabel === where.periodLabel,
        ) ?? null,
    ),
    find: jest.fn(async () => digestRows),
    update: jest.fn(async () => ({ affected: 1 })),
    createQueryBuilder: jest.fn(() => {
      const qb: any = {
        andWhere: jest.fn(() => qb),
        orderBy: jest.fn(() => qb),
        addOrderBy: jest.fn(() => qb),
        skip: jest.fn(() => qb),
        take: jest.fn(() => qb),
        getManyAndCount: jest.fn(async () => [digestRows, digestRows.length]),
      };
      return qb;
    }),
  };

  const subQb: any = {
    update: jest.fn(() => subQb),
    set: jest.fn(() => subQb),
    where: jest.fn(() => subQb),
    andWhere: jest.fn(() => subQb),
    execute: jest.fn(async () => ({ affected: 1 })),
  };
  const subRepo: any = {
    create: jest.fn((row: any) => row),
    save: jest.fn(async (row: any) => {
      row.id = row.id ?? `sub-${subRows.length + 1}`;
      row.createdAt = row.createdAt ?? new Date();
      row.updatedAt = new Date();
      subRows.push(row);
      return row;
    }),
    findOne: jest.fn(
      async ({ where }: any) => subRows.find((r) => r.id === where.id) ?? null,
    ),
    find: jest.fn(async () => subRows),
    update: jest.fn(async () => ({ affected: 1 })),
    delete: jest.fn(async () => ({ affected: 1 })),
    createQueryBuilder: jest.fn(() => subQb),
  };

  const employeeRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        [EMP_A, EMP_B].find((e) => e.id === where.id) ?? null,
    ),
    find: jest.fn(async () => [EMP_A, EMP_B]),
  };

  const grantRepo: any = {
    find: jest.fn(async () => grants),
    findOne: jest.fn(async () => grants[0] ?? null),
  };

  const notify = jest.fn(async () => undefined);
  const moduleRef: any = {
    get: jest.fn(() => ({ notify })),
  };

  const query = jest.fn(async (sql: string, _params: any[]) => {
    // 注意：汇报 SQL 也带 `COUNT(*) FILTER`，必须先于 counts 分支判定；
    // 阻塞 SQL 选的是 `bo.name AS name, wi.state AS state`，与亮点 SQL 区分开。
    if (sql.includes("employee_proactive_report")) {
      return [{ reportCount: "2", urgentCount: "1" }];
    }
    // 亮点 / 阻塞 SQL 都 JOIN business_object 并选 bo.name；计数 SQL 不选 bo.name。
    if (sql.includes("wi.state AS state")) {
      return [{ name: "对账卡住", state: "blocked" }];
    }
    if (sql.includes("bo.name AS name")) {
      return [{ name: "回访客户A" }];
    }
    // 工作项计数聚合（fallback；CAS UPDATE / 回滚 UPDATE 同样落到这里）
    return [
      {
        createdCount: "5",
        completedCount: "3",
        failedCount: "1",
        activeCount: "2",
      },
    ];
  });

  const dataSource = { query } as unknown as DataSource;
  const scheduler: any = { getStats: () => ({ isLeader: true }) };

  const service = new EmployeeDigestService(
    digestRepo,
    subRepo,
    employeeRepo,
    grantRepo,
    dataSource,
    scheduler,
    moduleRef,
  );

  return {
    service,
    digestRows,
    subRows,
    query,
    digestRepo,
    subRepo,
    subQb,
    notify,
  };
}

describe("EmployeeDigestService · generate", () => {
  it("ADMIN 生成成功：指标聚合落库，成功率 75%", async () => {
    const h = makeHarness();
    const digest = await h.service.generate(ADMIN, {
      employeeId: EMP_A.id,
      periodType: "daily",
    });
    expect(h.digestRows).toHaveLength(1);
    expect(digest.metrics).toMatchObject({
      createdCount: 5,
      completedCount: 3,
      failedCount: 1,
      activeCount: 2,
      successRate: 75,
      proactiveReportCount: 2,
      urgentReportCount: 1,
      highlightTitles: ["回访客户A"],
      blockerSummaries: ["对账卡住（受阻）"],
    });
    expect(digest.triggerSource).toBe("manual");
  });

  it("USER 无有效 grant → EMPLOYEE_DIGEST_FORBIDDEN，不落库", async () => {
    const h = makeHarness({ grants: [] });
    await expect(
      h.service.generate(BOB, { employeeId: EMP_A.id, periodType: "daily" }),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_DIGEST_FORBIDDEN" });
    expect(h.digestRows).toHaveLength(0);
  });

  it("无样本（完成 + 失败 = 0）成功率记 null，不记 0%", async () => {
    const h = makeHarness();
    h.query.mockResolvedValueOnce([
      {
        createdCount: "4",
        completedCount: "0",
        failedCount: "0",
        activeCount: "4",
      },
    ]);
    h.query.mockResolvedValueOnce([{ reportCount: "0", urgentCount: "0" }]);
    h.query.mockResolvedValueOnce([]);
    h.query.mockResolvedValueOnce([]);
    const digest = await h.service.generate(ALICE, {
      employeeId: EMP_A.id,
      periodType: "daily",
    });
    expect(digest.metrics?.successRate).toBeNull();
  });

  it("同周期手动重生成命中既有行更新，不插重复行", async () => {
    const existing = makeDigestRow({ contentMarkdown: "旧正文" });
    const h = makeHarness({ digest: existing });
    const first = await h.service.generate(ALICE, {
      employeeId: EMP_A.id,
      periodType: "daily",
      periodLabel: "2026-12-23",
    });
    expect(h.digestRows).toHaveLength(1);
    expect(first.contentMarkdown).not.toBe("旧正文");
    // 第二次：既有行仍在，save 只更新同一行
    await h.service.generate(ALICE, {
      employeeId: EMP_A.id,
      periodType: "daily",
      periodLabel: "2026-12-23",
    });
    expect(h.digestRows).toHaveLength(1);
  });

  it("期次标签与周期类型不匹配 → EMPLOYEE_DIGEST_INVALID_PERIOD", async () => {
    const h = makeHarness();
    await expect(
      h.service.generate(ADMIN, {
        employeeId: EMP_A.id,
        periodType: "daily",
        periodLabel: "2026-W52",
      }),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_DIGEST_INVALID_PERIOD" });
  });

  it("USER 访问未授权员工汇总 → 404 NOT_FOUND", async () => {
    const existing = makeDigestRow();
    const h = makeHarness({ grants: [], digest: existing });
    await expect(h.service.getDigest(BOB, existing.id)).rejects.toMatchObject({
      errorCode: "EMPLOYEE_DIGEST_NOT_FOUND",
    });
  });
});

describe("EmployeeDigestService · subscriptions", () => {
  it("无 grant 禁止新建订阅", async () => {
    const h = makeHarness({ grants: [] });
    await expect(
      h.service.createSubscription(BOB, {
        employeeId: EMP_A.id,
        periodType: "daily",
      }),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_DIGEST_FORBIDDEN" });
    expect(h.subRows).toHaveLength(0);
  });

  it("有 grant 新建：日报默认 18:00，周报默认 17:00，记录创建者", async () => {
    const h = makeHarness();
    const daily = await h.service.createSubscription(ALICE, {
      employeeId: EMP_A.id,
      periodType: "daily",
    });
    expect(daily.hour).toBe(18);
    expect(daily.minute).toBe(0);
    expect(daily.createdByUserId).toBe(ALICE.id);

    const weekly = await h.service.createSubscription(ALICE, {
      employeeId: EMP_A.id,
      periodType: "weekly",
    });
    expect(weekly.hour).toBe(17);
  });

  it("非创建者禁止改 / 删；创建者可启停", async () => {
    const h = makeHarness();
    const sub = await h.service.createSubscription(ALICE, {
      employeeId: EMP_A.id,
      periodType: "daily",
    });
    await expect(
      h.service.updateSubscription(BOB, sub.id, { enabled: false }),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_SUBSCRIPTION_FORBIDDEN" });
    const patched = await h.service.updateSubscription(ALICE, sub.id, {
      enabled: false,
      notifyEnabled: false,
    });
    expect(patched.enabled).toBe(false);
    expect(patched.notifyEnabled).toBe(false);
  });

  it("ADMIN 可管理任意订阅", async () => {
    const h = makeHarness();
    const sub = await h.service.createSubscription(ALICE, {
      employeeId: EMP_A.id,
      periodType: "daily",
    });
    const patched = await h.service.updateSubscription(ADMIN, sub.id, {
      enabled: false,
    });
    expect(patched.enabled).toBe(false);
    await h.service.removeSubscription(ADMIN, sub.id);
    expect(h.subRepo.delete).toHaveBeenCalledWith(sub.id);
  });
});

describe("EmployeeDigestService · sweep", () => {
  const atWindow = new Date("2026-12-24T10:00:00.000Z"); // 18:00 +08 周四

  function makeSub(
    over: Partial<EmployeeDigestSubscription> = {},
  ): EmployeeDigestSubscription {
    return {
      id: "sub-1",
      employeeId: EMP_A.id,
      periodType: "daily",
      enabled: true,
      hour: 18,
      minute: 0,
      weekday: 1,
      timezone: "Asia/Shanghai",
      notifyEnabled: true,
      createdByUserId: ALICE.id,
      lastDeliveredPeriodLabel: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...over,
    };
  }

  it("窗口外订阅跳过，不生成", async () => {
    const h = makeHarness();
    h.subRows.push(makeSub({ hour: 9 }));
    await h.service.sweepBody(atWindow);
    expect(h.digestRows).toHaveLength(0);
  });

  it("已投递当前期次跳过；CAS 0 行（另一副本赢家）不生成", async () => {
    const h = makeHarness();
    h.subRows.push(makeSub({ lastDeliveredPeriodLabel: "2026-12-23" }));
    await h.service.sweepBody(atWindow);
    expect(h.digestRows).toHaveLength(0);

    // CAS 0 行（另一副本赢家）
    h.subQb.execute.mockResolvedValueOnce({ affected: 0 });
    h.subRows.push(makeSub({ id: "sub-2", lastDeliveredPeriodLabel: null }));
    await h.service.sweepBody(atWindow);
    expect(h.digestRows).toHaveLength(0);
  });

  it("赢家生成汇总；投递 resolve 成功才回写 deliveredAt", async () => {
    const h = makeHarness();
    h.subRows.push(makeSub());
    await h.service.sweepBody(atWindow);
    expect(h.digestRows).toHaveLength(1);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.digestRepo.update).toHaveBeenCalledWith(
      "digest-1",
      expect.objectContaining({ deliveredAt: expect.any(Date) }),
    );
  });
});
