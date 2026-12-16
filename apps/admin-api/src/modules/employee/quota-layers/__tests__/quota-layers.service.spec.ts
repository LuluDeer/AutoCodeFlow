import { EmployeeQuotaLayerService } from "../quota-layers.service";

function match(row: any, where: any): boolean {
  return Object.entries(where ?? {}).every(([key, value]) => {
    const inOperator = value as { _value?: unknown[] };
    if (
      value &&
      typeof value === "object" &&
      Array.isArray(inOperator._value)
    ) {
      return inOperator._value.includes(row[key]);
    }
    return row[key] === value;
  });
}

function makeService(seed: { rows?: any[]; targets?: any[] } = {}) {
  const rows: any[] = seed.rows ?? [];
  const managerRepo = {
    findOne: jest.fn(
      async ({ where }: any) => rows.find((r) => match(r, where)) ?? null,
    ),
    insert: jest.fn(async (row: any) => {
      rows.push({
        id: `layer-${rows.length + 1}`,
        createdAt: new Date("2026-12-14T00:00:00.000Z"),
        updatedAt: new Date("2026-12-14T00:00:00.000Z"),
        ...row,
      });
      return { identifiers: [] };
    }),
    update: jest.fn(async (where: any, patch: any) => {
      const row = rows.find((r) => match(r, where));
      if (row) Object.assign(row, patch);
      return { affected: row ? 1 : 0 };
    }),
  };
  const repo = {
    findAndCount: jest.fn(async () => [rows, rows.length]),
    find: jest.fn(async ({ where }: any) => {
      const filters = Array.isArray(where) ? where : [where];
      return rows.filter((r) =>
        filters.some((filter: any) => match(r, filter)),
      );
    }),
    findOne: jest.fn(
      async ({ where }: any) => rows.find((r) => match(r, where)) ?? null,
    ),
    delete: jest.fn(async ({ scope, scopeId }: any) => {
      const index = rows.findIndex(
        (r) => r.scope === scope && r.scopeId === scopeId,
      );
      if (index < 0) return { affected: 0 };
      rows.splice(index, 1);
      return { affected: 1 };
    }),
  };
  const manager = {
    query: jest.fn(async () => undefined),
    getRepository: jest.fn(() => managerRepo),
  };
  const dataSource = {
    query: jest.fn(async (sql: string) => {
      if (seed.targets !== undefined) return seed.targets;
      return sql.includes("users") ||
        sql.includes("employee") ||
        sql.includes("node")
        ? [{ ok: 1 }]
        : [];
    }),
    transaction: jest.fn(async (cb: (m: any) => Promise<unknown>) =>
      cb(manager),
    ),
  };
  const service = new EmployeeQuotaLayerService(repo as any, dataSource as any);
  return { service, repo, managerRepo, dataSource, rows };
}

describe("EmployeeQuotaLayerService（Phase 2 §3 API 服务）", () => {
  it("upsert 新建：写入解析后的三键 rules 并返回 DTO", async () => {
    const { service, managerRepo } = makeService();
    const dto = await service.upsert("user", "42", {
      dailyRuns: 2,
      monthlyRuns: 20,
    });
    expect(managerRepo.insert).toHaveBeenCalledWith({
      scope: "user",
      scopeId: "42",
      rules: { dailyRuns: 2, monthlyRuns: 20 },
    });
    expect(dto).toMatchObject({
      scope: "user",
      scopeId: "42",
      rules: { dailyRuns: 2, monthlyRuns: 20, maxActive: null },
    });
  });

  it("upsert 合并：省略保持、null 清除、正整数覆盖", async () => {
    const { service, rows } = makeService({
      rows: [
        {
          id: "layer-1",
          scope: "employee",
          scopeId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          rules: { dailyRuns: 5, monthlyRuns: 10, maxActive: 3 },
          createdAt: new Date("2026-12-01T00:00:00.000Z"),
          updatedAt: new Date("2026-12-01T00:00:00.000Z"),
        },
      ],
    });
    const dto = await service.upsert(
      "employee",
      "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
      { monthlyRuns: null, maxActive: 2 },
    );
    expect(dto.rules).toEqual({
      dailyRuns: 5,
      monthlyRuns: null,
      maxActive: 2,
    });
    expect(rows[0].scopeId).toBe("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    expect(rows[0].rules).toEqual({
      dailyRuns: 5,
      maxActive: 2,
    });
  });

  it("upsert 非法：空 body / 非法 scope / 非法 scopeId / 越界 / daily>monthly ⇒ 400", async () => {
    const cases: Array<[any, any, any]> = [
      ["user", "42", {}],
      ["team", "42", { dailyRuns: 1 }],
      ["user", "abc", { dailyRuns: 1 }],
      ["user", "42", { dailyRuns: 0 }],
      ["node", "not-uuid", { dailyRuns: 1 }],
    ];
    for (const [scope, scopeId, dto] of cases) {
      const { service } = makeService();
      await expect(service.upsert(scope, scopeId, dto)).rejects.toMatchObject({
        errorCode: "EMPLOYEE_QUOTA_LAYER_INVALID",
      });
    }

    const { service } = makeService();
    await expect(
      service.upsert("user", "42", { dailyRuns: 5, monthlyRuns: 2 }),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_QUOTA_LAYER_INVALID" });
  });

  it("upsert 目标不存在 ⇒ 404 EMPLOYEE_QUOTA_LAYER_TARGET_NOT_FOUND（零写入）", async () => {
    const { service, managerRepo } = makeService({ targets: [] });
    await expect(
      service.upsert("employee", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", {
        dailyRuns: 1,
      }),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_QUOTA_LAYER_TARGET_NOT_FOUND",
    });
    expect(managerRepo.insert).not.toHaveBeenCalled();
  });

  it("GET 列表：scope/scopeId 过滤与分页钳制（pageSize≤100）", async () => {
    const { service, repo } = makeService({
      rows: [
        {
          id: "layer-1",
          scope: "user",
          scopeId: "42",
          rules: { dailyRuns: 1 },
          createdAt: new Date("2026-12-01T00:00:00.000Z"),
          updatedAt: new Date("2026-12-01T00:00:00.000Z"),
        },
      ],
    });
    const result = await service.list({
      scope: "user",
      scopeId: "42",
      page: 2,
      pageSize: 500,
    });
    expect(result).toMatchObject({ total: 1, page: 2, pageSize: 100 });
    expect(repo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { scope: "user", scopeId: "42" },
        skip: 100,
        take: 100,
      }),
    );
    await expect(
      service.list({ scope: "team" as any, page: 1, pageSize: 20 }),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_QUOTA_LAYER_INVALID" });
  });

  it("DELETE：命中返回 void；不存在 404", async () => {
    const { service } = makeService({
      rows: [
        {
          id: "layer-1",
          scope: "user",
          scopeId: "42",
          rules: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    await expect(service.remove("user", "42")).resolves.toBeUndefined();
    await expect(service.remove("user", "42")).rejects.toMatchObject({
      errorCode: "EMPLOYEE_QUOTA_LAYER_NOT_FOUND",
    });
  });

  it("getRules：缺失行 = 全 null（不抛错）", async () => {
    const { service } = makeService();
    await expect(service.getRules("user", "42")).resolves.toEqual({
      dailyRuns: null,
      monthlyRuns: null,
      maxActive: null,
    });
  });

  it("getRulesForTargets：一次 find 取三层；缺失层为全 null", async () => {
    const employeeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const { service, repo } = makeService({
      rows: [
        {
          id: "layer-user",
          scope: "user",
          scopeId: "42",
          rules: { dailyRuns: 2 },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: "layer-employee",
          scope: "employee",
          scopeId: employeeId,
          rules: { monthlyRuns: 30 },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    await expect(
      service.getRulesForTargets(42, employeeId, null),
    ).resolves.toEqual({
      user: { dailyRuns: 2, monthlyRuns: null, maxActive: null },
      employee: { dailyRuns: null, monthlyRuns: 30, maxActive: null },
      node: { dailyRuns: null, monthlyRuns: null, maxActive: null },
    });
    expect(repo.find).toHaveBeenCalledTimes(1);
    expect((repo.find.mock.calls[0] as any)[0].where).toHaveLength(2);
  });

  it("getRulesForTargetsBatch：一次 find 取 user+employee 两层；user 层对全部员工生效", async () => {
    const employeeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const { service, repo } = makeService({
      rows: [
        {
          id: "layer-user",
          scope: "user",
          scopeId: "42",
          rules: { dailyRuns: 2 },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: "layer-employee",
          scope: "employee",
          scopeId: employeeId,
          rules: { dailyRuns: 5 },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    const result = await service.getRulesForTargetsBatch(42, [
      employeeId,
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    ]);
    expect(result.get(employeeId)).toEqual({
      user: { dailyRuns: 2, monthlyRuns: null, maxActive: null },
      employee: { dailyRuns: 5, monthlyRuns: null, maxActive: null },
    });
    expect(result.get("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")).toEqual({
      user: { dailyRuns: 2, monthlyRuns: null, maxActive: null },
      employee: null,
    });
    expect(repo.find).toHaveBeenCalledTimes(1);
    expect((repo.find.mock.calls[0] as any)[0].where).toHaveLength(2);
  });

  it("assertPersonalNodeOwner：personal+owner 放行；缺失/他人/shared 统一 403", async () => {
    const nodeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const ok = makeService({
      targets: [{ profile: "personal", ownerUserId: 7 }],
    });
    await expect(
      ok.service.assertPersonalNodeOwner(nodeId, 7),
    ).resolves.toBeUndefined();

    for (const target of [
      [],
      [{ profile: "personal", ownerUserId: 8 }],
      [{ profile: "shared", ownerUserId: null }],
    ]) {
      const { service } = makeService({ targets: target });
      await expect(
        service.assertPersonalNodeOwner(nodeId, 7),
      ).rejects.toMatchObject({ errorCode: "EMPLOYEE_QUOTA_NODE_DENIED" });
    }
    await expect(
      ok.service.assertPersonalNodeOwner("not-a-uuid", 7),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_QUOTA_NODE_DENIED" });
  });
});
