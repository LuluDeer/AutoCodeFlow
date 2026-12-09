import { EmployeeThreadService } from "../employee-thread.service";

/**
 * EmployeeThreadService 单测（假仓储 / 假 DataSource）。
 *
 * 覆盖：版本锁定（显式 / 当前版本）、版本归属 + published 校验、userId 存在性、
 * S ⊆ 员工版本 capability_set、资源区间语法、active 线程落库、close 幂等语义、
 * getForEvaluation 读面。真 PG + 真 Nest 的端到端断言见
 * `apps/admin-api/test/employee-thread-real-pg.e2e-spec.ts`。
 */
interface FakeState {
  employees: any[];
  versions: any[];
  threads: any[];
  users: number[];
}

function matchWhere(row: any, where: any): boolean {
  for (const [key, value] of Object.entries(where ?? {})) {
    if (row[key] !== value) return false;
  }
  return true;
}

function makeService(state: FakeState) {
  const employeeRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        state.employees.find((row) => matchWhere(row, where)) ?? null,
    ),
  };
  const versionRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        state.versions.find((row) => matchWhere(row, where)) ?? null,
    ),
  };
  const threadRepo: any = {
    create: jest.fn((data: any) => ({ ...data })),
    save: jest.fn(async (data: any) => {
      const row = {
        id: data.id ?? `thr-${state.threads.length + 1}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      state.threads.push(row);
      return row;
    }),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      for (const row of state.threads) {
        if (matchWhere(row, where)) {
          Object.assign(row, patch);
          affected += 1;
        }
      }
      return { affected };
    }),
    findOne: jest.fn(
      async ({ where }: any) =>
        state.threads.find((row) => matchWhere(row, where)) ?? null,
    ),
  };
  const dataSource: any = {
    query: jest.fn(async (_sql: string, params: unknown[]) =>
      state.users.includes(Number(params[0])) ? [{ ok: 1 }] : [],
    ),
  };
  const service = new EmployeeThreadService(
    threadRepo,
    employeeRepo,
    versionRepo,
    dataSource,
  );
  return { service, threadRepo, dataSource };
}

function baseState(): FakeState {
  return {
    employees: [
      { id: "emp-1", status: "published", currentVersionId: "ver-1" },
      { id: "emp-2", status: "published", currentVersionId: "ver-other" },
    ],
    versions: [
      {
        id: "ver-1",
        employeeId: "emp-1",
        version: 1,
        status: "published",
        capabilitySet: ["notify.send", "file.read"],
      },
      {
        id: "ver-2",
        employeeId: "emp-1",
        version: 2,
        status: "published",
        capabilitySet: ["notify.send", "file.read", "crm.query"],
      },
      {
        id: "ver-draft",
        employeeId: "emp-1",
        version: 3,
        status: "draft",
        capabilitySet: ["notify.send"],
      },
      {
        id: "ver-other",
        employeeId: "emp-2",
        version: 1,
        status: "published",
        capabilitySet: ["notify.send"],
      },
    ],
    threads: [],
    users: [2],
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    employeeId: "emp-1",
    userId: 2,
    sessionCapabilities: ["notify.send"],
    sessionResourceScope: "project:42",
    ...overrides,
  } as any;
}

describe("EmployeeThreadService（假仓储）", () => {
  it("createForSession：未显式传版本时锁定 employee.currentVersionId，写 active 行 + S", async () => {
    const state = baseState();
    const { service, threadRepo } = makeService(state);

    const thread = await service.createForSession(input());

    expect(threadRepo.save).toHaveBeenCalledTimes(1);
    expect(thread).toMatchObject({
      employeeId: "emp-1",
      userId: 2,
      employeeVersionId: "ver-1",
      status: "active",
      sessionCapabilities: ["notify.send"],
      sessionResourceScope: "project:42",
      closedAt: null,
    });
    expect(thread.startedAt).toBeInstanceOf(Date);
    expect(thread.lastActiveAt).toBeInstanceOf(Date);
    expect(state.threads).toHaveLength(1);
  });

  it("createForSession：显式 employeeVersionId 优先并锁定该 published 版本", async () => {
    const state = baseState();
    const { service } = makeService(state);

    const thread = await service.createForSession(
      input({ employeeVersionId: "ver-2" }),
    );

    expect(thread.employeeVersionId).toBe("ver-2");
  });

  it("createForSession：版本不属于该员工 → EMPLOYEE_VERSION_NOT_FOUND（按 id+employeeId 查不到）", async () => {
    const state = baseState();
    const { service } = makeService(state);

    await expect(
      service.createForSession(input({ employeeVersionId: "ver-other" })),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_VERSION_NOT_FOUND",
    });
    expect(state.threads).toHaveLength(0);
  });

  it("createForSession：版本非 published → VALIDATION_FAILED（fail-closed）", async () => {
    const state = baseState();
    const { service } = makeService(state);

    await expect(
      service.createForSession(input({ employeeVersionId: "ver-draft" })),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(state.threads).toHaveLength(0);
  });

  it("createForSession：员工不存在 → EMPLOYEE_NOT_FOUND；无当前版本 → VALIDATION_FAILED", async () => {
    const state = baseState();
    const { service } = makeService(state);

    await expect(
      service.createForSession(input({ employeeId: "emp-missing" })),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_NOT_FOUND" });

    state.employees[0].currentVersionId = null;
    await expect(service.createForSession(input())).rejects.toMatchObject({
      errorCode: "VALIDATION_FAILED",
    });
  });

  it("createForSession：userId 不存在 → RELATED_RESOURCE_NOT_FOUND；非法 userId → VALIDATION_FAILED", async () => {
    const state = baseState();
    const { service } = makeService(state);

    await expect(
      service.createForSession(input({ userId: 99 })),
    ).rejects.toMatchObject({ errorCode: "RELATED_RESOURCE_NOT_FOUND" });
    await expect(
      service.createForSession(input({ userId: 0 })),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(state.threads).toHaveLength(0);
  });

  it("createForSession：S 越岗（不在员工版本 capability_set）→ VALIDATION_FAILED，落库 0 行", async () => {
    const state = baseState();
    const { service } = makeService(state);

    await expect(
      service.createForSession(
        input({ sessionCapabilities: ["notify.send", "crm.query"] }),
      ),
    ).rejects.toMatchObject({
      errorCode: "VALIDATION_FAILED",
      params: expect.objectContaining({
        detail: expect.stringContaining("crm.query"),
      }),
    });
    expect(state.threads).toHaveLength(0);
  });

  it("createForSession：空/非法资源区间归一化与拒绝", async () => {
    const state = baseState();
    const { service } = makeService(state);

    const thread = await service.createForSession(
      input({ sessionResourceScope: "  " }),
    );
    expect(thread.sessionResourceScope).toBeNull();

    await expect(
      service.createForSession(input({ sessionResourceScope: "project:" })),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    await expect(
      service.createForSession(
        input({ sessionResourceScope: `global${"x".repeat(300)}` }),
      ),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
  });

  it("close：active → closed + closedAt 返回 true；重复 close / 不存在的行返回 false（幂等）", async () => {
    const state = baseState();
    const { service } = makeService(state);
    const thread = await service.createForSession(input());

    expect(await service.close(thread.id)).toBe(true);
    expect(state.threads[0].status).toBe("closed");
    expect(state.threads[0].closedAt).toBeInstanceOf(Date);

    expect(await service.close(thread.id)).toBe(false);
    expect(await service.close("thr-missing")).toBe(false);
  });

  it("close：带 userId 时跨用户命中 0 行返回 false，线程保持 active", async () => {
    const state = baseState();
    const { service } = makeService(state);
    const thread = await service.createForSession(input());

    expect(await service.close(thread.id, 99)).toBe(false);
    expect(state.threads[0].status).toBe("active");
    expect(state.threads[0].closedAt).toBeNull();
  });

  it("getForEvaluation：返回求值所需列；不存在 → null；非法 jsonb 元素被防御性丢弃", async () => {
    const state = baseState();
    const { service } = makeService(state);
    const thread = await service.createForSession(input());

    const snapshot = await service.getForEvaluation(thread.id);
    expect(snapshot).toMatchObject({
      id: thread.id,
      employeeId: "emp-1",
      userId: 2,
      employeeVersionId: "ver-1",
      status: "active",
      sessionCapabilities: ["notify.send"],
      sessionResourceScope: "project:42",
    });
    expect(await service.getForEvaluation("thr-missing")).toBeNull();

    state.threads[0].sessionCapabilities = ["notify.send", 42];
    const defensive = await service.getForEvaluation(thread.id);
    expect(defensive?.sessionCapabilities).toEqual(["notify.send"]);
  });

  // ── R287-C：系统主体线程（迁移 217） ───────────────────────────────────────
  it("createForSession(system)：不查 users、userId 落 NULL、principalKind=system", async () => {
    const state = baseState();
    const { service, dataSource } = makeService(state);

    const thread = await service.createForSession(
      input({ principalKind: "system", userId: null }),
    );

    expect(thread).toMatchObject({
      principalKind: "system",
      userId: null,
      employeeId: "emp-1",
      employeeVersionId: "ver-1",
      status: "active",
      sessionCapabilities: ["notify.send"],
    });
    // system 路径完全不触发 users 存在性查询（迁移 217 的 CHECK 保证 user_id NULL）。
    expect(dataSource.query).not.toHaveBeenCalled();
    const snapshot = await service.getForEvaluation(thread.id);
    expect(snapshot).toMatchObject({
      principalKind: "system",
      userId: null,
    });
  });

  it("createForSession：非法 principalKind / system + userId 冲突 → VALIDATION_FAILED（不落行）", async () => {
    const state = baseState();
    const { service } = makeService(state);

    await expect(
      service.createForSession(input({ principalKind: "robot" })),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    await expect(
      service.createForSession(input({ principalKind: "system", userId: 2 })),
    ).rejects.toMatchObject({
      errorCode: "VALIDATION_FAILED",
      params: expect.objectContaining({
        detail: expect.stringContaining("must not carry userId"),
      }),
    });
    // user 主体缺省 userId 缺失仍被拒（不因为新列放宽）。
    await expect(
      service.createForSession(input({ userId: null })),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(state.threads).toHaveLength(0);
  });

  it("findBySessionId：按 sessionId 反查求值快照；无 sessionId / 无匹配 → null", async () => {
    const state = baseState();
    const { service } = makeService(state);
    const thread = await service.createForSession(
      input({ principalKind: "system", userId: null, sessionId: "sess-r287" }),
    );

    const found = await service.findBySessionId("sess-r287");
    expect(found).toMatchObject({
      id: thread.id,
      principalKind: "system",
      userId: null,
      sessionCapabilities: ["notify.send"],
      sessionResourceScope: "project:42",
    });
    expect(await service.findBySessionId(null)).toBeNull();
    expect(await service.findBySessionId("sess-missing")).toBeNull();
  });

  it("closeStaleThreads：单条条件 UPDATE 的 RETURNING 行数即返回值（active 谓词由 SQL 承担）", async () => {
    const state = baseState();
    const { service, dataSource } = makeService(state);
    dataSource.query.mockImplementation(
      async (sql: string, params: unknown[]) => {
        if (sql.includes('UPDATE "agent_thread"')) {
          expect(sql).toContain(`t."status" = 'active'`);
          expect(sql).toContain('s."status" IN (');
          expect(sql).toContain('RETURNING t."id"');
          expect(params[0]).toBe(now);
          return [{ id: "thr-1" }, { id: "thr-2" }];
        }
        return state.users.includes(Number(params?.[0])) ? [{ ok: 1 }] : [];
      },
    );

    const now = new Date("2026-12-09T09:00:00.000Z");
    expect(await service.closeStaleThreads(now)).toBe(2);
  });
});
