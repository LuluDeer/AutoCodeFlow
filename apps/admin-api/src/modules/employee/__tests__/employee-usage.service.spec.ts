import { EmployeeUsageService } from "../employee-usage.service";

/**
 * 切片 E（§2.5）+ 切片 C（§2.3）：EmployeeUsageService 单测（假仓储 / 假 DataSource）。
 *
 * 覆盖：
 *  - 员工不存在 → 404 `EMPLOYEE_NOT_FOUND`，且不发聚合/列表 SQL；
 *  - 空员工：KPI 全 0、决策分布三段补 0、sessions 空、limit 回落 20；
 *  - KPI 真值：sessionCount 含 user+system 主体、userCount 只数 user 主体去重；
 *  - 决策分布缺项补 0；最近会话排序 + username 批量回填（缺行回落 null）；
 *  - limit 钳制：默认 20、上限 50、非法值回落 20；
 *  - 切片 C：窗口参数进 SQL 谓词并回显 `from`/`to`；非法窗口 400 不查库；
 *  - 所有 SQL 谓词带 employeeId（跨员工不串由真栈 e2e 复断言）。
 *
 * 真 PG + 真 Nest 的端到端断言见
 * `apps/admin-api/test/employee-usage-real-pg.e2e-spec.ts`。
 */

interface FakeState {
  employees: Array<{ id: string }>;
  agg: Array<Record<string, unknown>>;
  decisions: Array<{ decision: string; n: number }>;
  threads: Array<Record<string, unknown>>;
  users: Array<{ id: number; username: string }>;
}

function makeService(state: FakeState) {
  const employeeRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        state.employees.find((row) => row.id === where.id) ?? null,
    ),
  };

  const queryCalls: Array<{ sql: string; params: unknown[] }> = [];
  const dataSource: any = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      queryCalls.push({ sql, params });
      if (sql.includes("audit_action")) return state.decisions;
      if (sql.includes('"users"')) return state.users;
      if (sql.includes("agent_sessions")) return state.threads;
      return state.agg;
    }),
  };

  const service = new EmployeeUsageService(employeeRepo, dataSource);
  return { service, employeeRepo, dataSource, queryCalls };
}

function baseState(): FakeState {
  return {
    employees: [{ id: "emp-1" }],
    agg: [],
    decisions: [],
    threads: [],
    users: [],
  };
}

const iso = (min: number) => new Date(Date.UTC(2026, 11, 10, 7, min, 0));

describe("EmployeeUsageService（切片 E/C · 使用情况）", () => {
  it("① 员工不存在 → 404 EMPLOYEE_NOT_FOUND，不发任何查询 SQL", async () => {
    const state = baseState();
    const { service, queryCalls } = makeService(state);

    await expect(service.getUsage("missing")).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_FOUND",
    });
    expect(queryCalls).toHaveLength(0);
  });

  it("② 空员工：KPI 全 0、决策三段补 0、sessions 空、limit 回落 20、窗口回显", async () => {
    const state = baseState();
    const { service } = makeService(state);

    const result = await service.getUsage("emp-1");

    expect(result.sessionCount).toBe(0);
    expect(result.userCount).toBe(0);
    expect(result.lastActiveAt).toBeNull();
    expect(result.decisionCounts).toEqual({ allow: 0, ask: 0, deny: 0 });
    expect(result.limit).toBe(20);
    expect(result.sessions).toEqual([]);
    // 缺省窗口：from/to 都是合法 ISO 串，且 from 早于 to。
    expect(typeof result.from).toBe("string");
    expect(typeof result.to).toBe("string");
    expect(Date.parse(result.from)).toBeLessThanOrEqual(Date.parse(result.to));
  });

  it("③ KPI 真值：sessionCount 含 user+system，userCount 只数 user 主体去重", async () => {
    const state = baseState();
    state.agg = [
      {
        sessionCount: 4,
        userCount: 2,
        lastActiveAt: iso(30),
      },
    ];
    state.decisions = [
      { decision: "allow", n: 30 },
      { decision: "ask", n: 4 },
    ];
    const { service } = makeService(state);

    const result = await service.getUsage("emp-1");

    expect(result.sessionCount).toBe(4);
    expect(result.userCount).toBe(2);
    expect(result.lastActiveAt).toEqual(iso(30));
    // deny 缺项补 0
    expect(result.decisionCounts).toEqual({ allow: 30, ask: 4, deny: 0 });
  });

  it("④ 最近会话：排序行原样装配，username 批量回填，缺行回落 null", async () => {
    const state = baseState();
    state.agg = [{ sessionCount: 3, userCount: 2, lastActiveAt: iso(20) }];
    state.decisions = [{ decision: "deny", n: 2 }];
    state.threads = [
      {
        threadId: "thr-1",
        sessionId: "ses-1",
        userId: 7,
        title: "财务小美 · 失败执行排查",
        status: "succeeded",
        createdAt: iso(0),
        lastActiveAt: iso(20),
      },
      {
        threadId: "thr-2",
        sessionId: "ses-2",
        userId: null,
        title: null,
        status: "running",
        createdAt: iso(10),
        lastActiveAt: iso(15),
      },
      {
        threadId: "thr-3",
        sessionId: "ses-3",
        userId: 99,
        title: "离职用户会话",
        status: "failed",
        createdAt: iso(5),
        lastActiveAt: iso(5),
      },
    ];
    state.users = [{ id: 7, username: "alice" }];
    const { service, queryCalls } = makeService(state);

    const result = await service.getUsage("emp-1");

    expect(result.sessions).toEqual([
      {
        sessionId: "ses-1",
        threadId: "thr-1",
        userId: 7,
        username: "alice",
        title: "财务小美 · 失败执行排查",
        status: "succeeded",
        createdAt: iso(0),
        lastActiveAt: iso(20),
      },
      {
        sessionId: "ses-2",
        threadId: "thr-2",
        userId: null,
        username: null,
        title: null,
        status: "running",
        createdAt: iso(10),
        lastActiveAt: iso(15),
      },
      {
        sessionId: "ses-3",
        threadId: "thr-3",
        userId: 99,
        username: null,
        title: "离职用户会话",
        status: "failed",
        createdAt: iso(5),
        lastActiveAt: iso(5),
      },
    ]);

    // username 回填只查一次、批量 IN（无 N+1）；其余 SQL 谓词首参都是 employeeId。
    const userQuery = queryCalls.find((c) => c.sql.includes('"users"'));
    expect(userQuery?.params).toEqual([[7, 99]]);
    for (const call of queryCalls) {
      if (!call.sql.includes('"users"')) {
        expect(call.params[0]).toBe("emp-1");
      }
    }
  });

  it("⑤ limit 钳制：默认 20、上限 50、非法值回落 20、合法值原样收口", async () => {
    const state = baseState();
    const { service, queryCalls } = makeService(state);

    await service.getUsage("emp-1", { limit: undefined });
    expect(resultLimit(queryCalls)).toBe(20);

    await service.getUsage("emp-1", { limit: 9999 });
    expect(resultLimit(queryCalls)).toBe(50);

    await service.getUsage("emp-1", { limit: NaN });
    expect(resultLimit(queryCalls)).toBe(20);

    await service.getUsage("emp-1", { limit: 10 });
    expect(resultLimit(queryCalls)).toBe(10);
  });

  it("⑥ 未知 decision 值不写入 decisionCounts（fail-closed，不制造未定义 key）", async () => {
    const state = baseState();
    state.decisions = [{ decision: "unknown", n: 9 }];
    const { service } = makeService(state);

    const result = await service.getUsage("emp-1");
    expect(result.decisionCounts).toEqual({ allow: 0, ask: 0, deny: 0 });
  });

  it("⑦ 切片 C：from/to 进三条 SQL 的谓词参数，并在响应里回显生效窗口", async () => {
    const state = baseState();
    const { service, queryCalls } = makeService(state);

    const result = await service.getUsage("emp-1", {
      from: "2026-12-01",
      to: "2026-12-10",
    });

    expect(result.from).toBe("2026-12-01T00:00:00.000Z");
    expect(result.to).toBe("2026-12-10T23:59:59.999Z");

    const windowQueries = queryCalls.filter((c) => !c.sql.includes('"users"'));
    expect(windowQueries.length).toBeGreaterThan(0);
    for (const call of windowQueries) {
      expect(call.params[1]).toBeInstanceOf(Date);
      expect(call.params[2]).toBeInstanceOf(Date);
    }
  });

  it("⑧ 切片 C：非法窗口（from>to）⇒ 400 VALIDATION_FAILED，且不发查询 SQL", async () => {
    const state = baseState();
    const { service, queryCalls } = makeService(state);

    await expect(
      service.getUsage("emp-1", { from: "2026-12-10", to: "2026-12-01" }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(queryCalls).toHaveLength(0);
  });
});

function resultLimit(calls: Array<{ sql: string; params: unknown[] }>): number {
  const listQueries = calls.filter((c) => c.sql.includes("agent_sessions"));
  const listQuery = listQueries[listQueries.length - 1];
  // 参数序：employeeId, from, to, limit
  return Number(listQuery?.params[3]);
}
