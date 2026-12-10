import {
  EmployeeGrantService,
  unwrapReturningRows,
} from "../employee-grant.service";

/** 单测操作人（与 employee-grant.service.spec.ts 同款）。 */
const USER = {
  id: 1,
  username: "admin",
  email: "admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;

/**
 * R344 员工授权生命周期 v1（契约 §2.1）：服务层分支（验收第 2 级）。
 *
 * 内存仓储替身证明「懒失效 / 条件 UPDATE / 审计 trigger / 幂等 skipped / 批量查询
 * users」的分支逻辑；真 PG 约束与真 audit_logs 行由切片 C 的 e2e 覆盖。
 */
describe("EmployeeGrantService 生命周期 v1（R344 §2.1）", () => {
  const FIXED = new Date("2026-12-10T00:00:00.000Z");
  const past = new Date("2026-01-01T00:00:00.000Z");
  const future = new Date("2027-01-01T00:00:00.000Z");

  const match = (where: any, row: any): boolean =>
    Object.entries(where ?? {}).every(([key, cond]) => {
      if (cond && typeof cond === "object" && "value" in (cond as any)) {
        return ((cond as any).value as unknown[]).includes(row[key]);
      }
      return row[key] === cond;
    });

  const makeLifecycleHarness = (
    opts: {
      employees?: any[];
      users?: any[];
      grants?: any[];
      auditFail?: boolean;
      updateError?: unknown;
      returningShape?: "tuple" | "bare";
    } = {},
  ) => {
    const employees = opts.employees ?? [{ id: "emp-1", status: "published" }];
    const users = opts.users ?? [
      { id: 2, username: "u2", email: "u2@example.com" },
      { id: 3, username: "u3", email: "u3@example.com" },
    ];
    const grants: any[] = (opts.grants ?? []).map((g) => ({
      principalKind: "user",
      principalRef: null,
      capabilitySubset: [],
      scopeJson: {},
      quota: {},
      deviceBinding: [],
      revokedAt: null,
      grantedAt: FIXED,
      createdAt: FIXED,
      updatedAt: FIXED,
      ...g,
    }));
    const auditLog = jest.fn(async (_payload: any) => {
      if (opts.auditFail) throw new Error("audit down");
    });

    const updateOverdue = (
      employeeId: string | null,
      now: Date,
      userIds?: number[],
    ) => {
      const hit = grants.filter(
        (g) =>
          (employeeId === null || g.employeeId === employeeId) &&
          g.status === "active" &&
          g.expiryAt instanceof Date &&
          g.expiryAt.getTime() <= now.getTime() &&
          (userIds === undefined ||
            (g.userId !== null && userIds.includes(g.userId))),
      );
      for (const g of hit) {
        g.status = "expired";
        g.revokedAt = g.expiryAt;
        g.updatedAt = now;
      }
      return hit.map((g) => ({
        id: g.id,
        employee_id: g.employeeId,
        user_id: g.userId,
        principal_kind: g.principalKind,
        principal_ref: g.principalRef,
        expiry_at: g.expiryAt,
      }));
    };

    const managerQuery = jest.fn(async (sql: string, params: any[]) => {
      if (sql.includes(`SET "status" = 'revoked'`)) {
        const ids = params[0] as string[];
        const now = params[1] as Date;
        const hit = grants.filter(
          (g) => ids.includes(g.id) && g.status === "active",
        );
        for (const g of hit) {
          g.status = "revoked";
          g.revokedAt = now;
          g.updatedAt = now;
        }
        const rows = hit.map((g) => ({ id: g.id, user_id: g.userId }));
        return opts.returningShape === "bare" ? rows : [rows, rows.length];
      }
      if (sql.includes('UPDATE "employee_grant"')) {
        if (opts.updateError) throw opts.updateError;
        // expireOverdueForEmployee: [employeeId, now, userIds?]
        const rows = updateOverdue(
          String(params[0]),
          params[1] as Date,
          params.length >= 3 ? (params[2] as number[]) : undefined,
        );
        return opts.returningShape === "bare" ? rows : [rows, rows.length];
      }
      return undefined;
    });

    const grantRepo = {
      insert: jest.fn(async (row: any) => {
        grants.push({ ...row });
      }),
      findOne: jest.fn(
        async ({ where }: any) => grants.find((g) => match(where, g)) ?? null,
      ),
      find: jest.fn(async ({ where }: any) =>
        grants.filter((g) => match(where, g)),
      ),
      update: jest.fn(async (where: any, patch: any) => {
        let affected = 0;
        grants.forEach((g) => {
          if (match(where, g)) {
            Object.assign(g, patch);
            affected += 1;
          }
        });
        return { affected };
      }),
    };
    const employeeRepo = {
      findOne: jest.fn(
        async ({ where }: any) =>
          employees.find((e) => e.id === where.id) ?? null,
      ),
    };
    const userRepo = {
      find: jest.fn(async ({ where }: any) =>
        users.filter((u) =>
          ((where.id as any).value as number[]).includes(u.id),
        ),
      ),
    };
    const manager = {
      query: managerQuery,
      getRepository: (entity: any) =>
        entity.name === "User"
          ? userRepo
          : entity.name === "EmployeeGrant"
            ? grantRepo
            : employeeRepo,
    };
    const dataSource = {
      transaction: jest.fn(async (cb: (m: any) => Promise<unknown>) =>
        cb(manager),
      ),
      query: jest.fn(async (_sql: string, params: any[]) => {
        if (opts.updateError) throw opts.updateError;
        const rows = updateOverdue(null, params[0] as Date);
        return opts.returningShape === "bare" ? rows : [rows, rows.length];
      }),
      getRepository: (entity: any) =>
        entity.name === "User" ? userRepo : grantRepo,
    };
    const service = new EmployeeGrantService(
      grantRepo as any,
      employeeRepo as any,
      dataSource as any,
      { log: auditLog } as any,
    );
    return {
      service,
      grants,
      users,
      auditLog,
      managerQuery,
      dataSource,
      grantRepo,
      userRepo,
    };
  };

  const auditsOf = (auditLog: jest.Mock, action: string): any[] =>
    auditLog.mock.calls
      .map((call) => call[0])
      .filter((payload) => payload.action === action);

  it("expireOverdue：单条条件 UPDATE + RETURNING，逐行写 sweep 审计；DB 错误上抛", async () => {
    const h = makeLifecycleHarness({
      grants: [
        {
          id: "g-exp",
          employeeId: "emp-1",
          userId: 2,
          status: "active",
          expiryAt: past,
        },
        {
          id: "g-future",
          employeeId: "emp-1",
          userId: 3,
          status: "active",
          expiryAt: future,
        },
        {
          id: "g-revoked",
          employeeId: "emp-1",
          userId: 4,
          status: "revoked",
          expiryAt: past,
        },
      ],
    });

    const rows = await h.service.expireOverdue(FIXED);

    expect(h.dataSource.query).toHaveBeenCalledTimes(1);
    const [sql, params] = h.dataSource.query.mock.calls[0] as any[];
    expect(sql).toContain('UPDATE "employee_grant"');
    expect(sql).toContain(`"status" = 'active'`);
    expect(sql).toContain(`"expiry_at" <= $1`);
    expect(params).toEqual([FIXED]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "g-exp",
      employeeId: "emp-1",
      userId: 2,
      status: "expired",
      revokedAt: past,
    });
    expect(h.grants.find((g) => g.id === "g-exp")).toMatchObject({
      status: "expired",
      revokedAt: past,
    });
    expect(h.grants.find((g) => g.id === "g-future")?.status).toBe("active");

    const expireAudits = auditsOf(h.auditLog, "employee.grant.expire");
    expect(expireAudits).toHaveLength(1);
    expect(expireAudits[0]).toMatchObject({
      resource: "employee",
      resourceId: "emp-1",
      detail: {
        employeeId: "emp-1",
        grantId: "g-exp",
        userId: 2,
        trigger: "sweep",
      },
    });

    const failing = makeLifecycleHarness({
      updateError: new Error("pg down"),
    });
    await expect(failing.service.expireOverdue(FIXED)).rejects.toThrow(
      "pg down",
    );
  });

  it("expireOverdue：审计失败只 warn，不回滚已提交状态", async () => {
    const h = makeLifecycleHarness({
      auditFail: true,
      grants: [
        {
          id: "g-exp",
          employeeId: "emp-1",
          userId: 2,
          status: "active",
          expiryAt: past,
        },
      ],
    });

    await expect(h.service.expireOverdue(FIXED)).resolves.toHaveLength(1);
    expect(h.grants[0].status).toBe("expired");
  });

  it("create：过期旧行先懒失效再 insert（不撞唯一索引），lazy 审计在事务后", async () => {
    const h = makeLifecycleHarness({
      grants: [
        {
          id: "g-old",
          employeeId: "emp-1",
          userId: 2,
          status: "active",
          expiryAt: past,
        },
      ],
    });

    const saved = await h.service.create("emp-1", { userId: 2 }, USER as any);

    expect(saved.status).toBe("active");
    expect(h.grants).toHaveLength(2);
    expect(h.grants.find((g) => g.id === "g-old")).toMatchObject({
      status: "expired",
      revokedAt: past,
    });
    expect(h.grants.find((g) => g.id === saved.id)).toMatchObject({
      status: "active",
      userId: 2,
    });

    // 锁 → 懒失效 UPDATE → insert 的顺序（事务内）。
    expect(h.managerQuery).toHaveBeenCalledTimes(2);
    expect(h.managerQuery.mock.invocationCallOrder[0]).toBeLessThan(
      h.managerQuery.mock.invocationCallOrder[1],
    );
    expect(h.managerQuery.mock.invocationCallOrder[1]).toBeLessThan(
      h.grantRepo.insert.mock.invocationCallOrder[0],
    );

    const expireAudits = auditsOf(h.auditLog, "employee.grant.expire");
    expect(expireAudits).toHaveLength(1);
    expect(expireAudits[0].detail).toMatchObject({
      grantId: "g-old",
      trigger: "lazy",
    });
    expect(auditsOf(h.auditLog, "employee.grant.create")).toHaveLength(1);
  });

  it("batchCreate：过期行转 expired，skipped 只统计真正 active 的行", async () => {
    const h = makeLifecycleHarness({
      grants: [
        {
          id: "g-exp",
          employeeId: "emp-1",
          userId: 2,
          status: "active",
          expiryAt: past,
        },
        {
          id: "g-active",
          employeeId: "emp-1",
          userId: 3,
          status: "active",
          expiryAt: future,
        },
      ],
    });

    const result = await h.service.batchCreate(
      "emp-1",
      { userIds: [2, 3] } as any,
      USER as any,
    );

    expect(result).toEqual({
      created: 1,
      skipped: 1,
      createdGrantIds: [expect.any(String)],
      skippedUserIds: [3],
    });
    expect(h.grants.find((g) => g.id === "g-exp")).toMatchObject({
      status: "expired",
      revokedAt: past,
    });
    expect(h.grants.find((g) => g.id === "g-active")?.status).toBe("active");
    const expireAudits = auditsOf(h.auditLog, "employee.grant.expire");
    expect(expireAudits).toHaveLength(1);
    expect(expireAudits[0].detail).toMatchObject({
      grantId: "g-exp",
      trigger: "lazy",
    });
  });

  it("batchRevoke：单条条件 UPDATE 原子撤销 2 行；审计 detail 精确（reason 只进审计）", async () => {
    const h = makeLifecycleHarness({
      grants: [
        {
          id: "g2",
          employeeId: "emp-1",
          userId: 2,
          status: "active",
          expiryAt: null,
        },
        {
          id: "g3",
          employeeId: "emp-1",
          userId: 3,
          status: "active",
          expiryAt: null,
        },
      ],
    });

    const result = await h.service.batchRevoke(
      "emp-1",
      { userIds: [2, 3], reason: "离职" } as any,
      USER as any,
    );

    expect(result.revoked).toBe(2);
    expect(result.skipped).toBe(0);
    expect([...result.revokedGrantIds].sort()).toEqual(["g2", "g3"]);
    expect(result.skippedUserIds).toEqual([]);
    for (const g of h.grants) {
      expect(g.status).toBe("revoked");
      expect(g.revokedAt).toBeInstanceOf(Date);
    }
    const updateCall = h.managerQuery.mock.calls.find(([sql]: any[]) =>
      String(sql).includes(`SET "status" = 'revoked'`),
    ) as any[];
    expect(updateCall[0]).toContain('WHERE "id" = ANY($1::uuid[])');
    expect(updateCall[0]).toContain(`"status" = 'active'`);
    expect(updateCall[0]).toContain('RETURNING "id", "user_id"');

    const batchAudits = auditsOf(h.auditLog, "employee.grant.batch_revoke");
    expect(batchAudits).toHaveLength(1);
    expect(batchAudits[0]).toMatchObject({
      resource: "employee",
      resourceId: "emp-1",
      detail: {
        employeeId: "emp-1",
        revoked: 2,
        skipped: 0,
        userIds: [2, 3],
        skippedUserIds: [],
        reason: "离职",
        revokedBy: "admin",
      },
    });
  });

  it("batchRevoke：同批重提幂等 → revoked=0 / skipped=N，行数不变", async () => {
    const h = makeLifecycleHarness({
      grants: [
        {
          id: "g2",
          employeeId: "emp-1",
          userId: 2,
          status: "active",
          expiryAt: null,
        },
        {
          id: "g3",
          employeeId: "emp-1",
          userId: 3,
          status: "active",
          expiryAt: null,
        },
      ],
    });

    await h.service.batchRevoke("emp-1", { userIds: [2, 3] } as any);
    const second = await h.service.batchRevoke("emp-1", {
      userIds: [2, 3],
    } as any);

    expect(second).toEqual({
      revoked: 0,
      skipped: 2,
      revokedGrantIds: [],
      skippedUserIds: [2, 3],
    });
    expect(h.grants).toHaveLength(2);
    expect(h.grants.every((g) => g.status === "revoked")).toBe(true);
  });

  it("batchRevoke：任一 userId 不存在 → 400 VALIDATION_FAILED 零写入零审计", async () => {
    const h = makeLifecycleHarness({
      users: [{ id: 2, username: "u2", email: "u2@example.com" }],
      grants: [
        {
          id: "g2",
          employeeId: "emp-1",
          userId: 2,
          status: "active",
          expiryAt: null,
        },
      ],
    });

    const err = await h.service
      .batchRevoke("emp-1", { userIds: [2, 99] } as any, USER as any)
      .catch((e: any) => e);
    expect(err).toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(err.params.detail).toContain("99");
    expect(h.grants[0].status).toBe("active");
    expect(
      h.managerQuery.mock.calls.some(([sql]: any[]) =>
        String(sql).includes(`SET "status" = 'revoked'`),
      ),
    ).toBe(false);
    expect(h.auditLog).not.toHaveBeenCalled();
  });

  it("batchRevoke：过期 active 行先懒失效并计入 skipped（lazy + batch 两条审计）", async () => {
    const h = makeLifecycleHarness({
      users: [{ id: 2, username: "u2", email: "u2@example.com" }],
      grants: [
        {
          id: "g-exp",
          employeeId: "emp-1",
          userId: 2,
          status: "active",
          expiryAt: past,
        },
      ],
    });

    const result = await h.service.batchRevoke(
      "emp-1",
      { userIds: [2] } as any,
      USER as any,
    );

    expect(result).toEqual({
      revoked: 0,
      skipped: 1,
      revokedGrantIds: [],
      skippedUserIds: [2],
    });
    expect(h.grants[0]).toMatchObject({
      status: "expired",
      revokedAt: past,
    });
    expect(auditsOf(h.auditLog, "employee.grant.expire")).toHaveLength(1);
    const batchAudits = auditsOf(h.auditLog, "employee.grant.batch_revoke");
    expect(batchAudits).toHaveLength(1);
    expect(batchAudits[0].detail).toMatchObject({
      revoked: 0,
      skipped: 1,
      skippedUserIds: [2],
    });
  });

  it("list：一次 users 批量查询附 username/email；system / 已删用户为 null", async () => {
    const h = makeLifecycleHarness({
      users: [{ id: 2, username: "u2", email: "u2@example.com" }],
      grants: [
        {
          id: "g-user",
          employeeId: "emp-1",
          userId: 2,
          principalKind: "user",
          status: "active",
        },
        {
          id: "g-system",
          employeeId: "emp-1",
          userId: null,
          principalKind: "system",
          principalRef: "system:schedule",
          status: "active",
        },
        {
          id: "g-deleted",
          employeeId: "emp-1",
          userId: 99,
          principalKind: "user",
          status: "active",
        },
      ],
    });

    const rows = await h.service.list("emp-1");

    expect(h.userRepo.find).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.id === "g-user")).toMatchObject({
      username: "u2",
      email: "u2@example.com",
    });
    expect(rows.find((r) => r.id === "g-system")).toMatchObject({
      username: null,
      email: null,
    });
    expect(rows.find((r) => r.id === "g-deleted")).toMatchObject({
      username: null,
      email: null,
    });
  });
  it("unwrapReturningRows：兼容 [rows,rowCount] 与裸 rows，空集合不误判", () => {
    expect(unwrapReturningRows([[{ id: "a" }], 1])).toEqual([{ id: "a" }]);
    expect(unwrapReturningRows([{ id: "a" }])).toEqual([{ id: "a" }]);
    expect(unwrapReturningRows([[], 0])).toEqual([]);
    expect(unwrapReturningRows(undefined)).toEqual([]);
  });

  it("expireOverdue：裸 rows 形态（兼容旧驱动/替身）同样逐行返回", async () => {
    const h = makeLifecycleHarness({
      returningShape: "bare",
      grants: [
        {
          id: "g-bare",
          employeeId: "emp-1",
          userId: 2,
          status: "active",
          expiryAt: past,
        },
      ],
    });

    const rows = await h.service.expireOverdue(FIXED);

    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe("g-bare");
    expect(rows[0].revokedAt).toEqual(past);
  });
});
