import { MyTodoService } from "../my-todo.service";
import { MyTodoError } from "../my-todo.errors";

const baseUser = {
  id: 7,
  username: "tester",
  email: "tester@example.com",
  role: "user",
  isActive: true,
};
const user = { ...baseUser } as any;
const admin = { ...baseUser, role: "admin" } as any;

interface MockQuery {
  query: (sql: string, params?: unknown[]) => Promise<unknown[]>;
  calls: Array<{ sql: string; params: unknown[] }>;
}

/** 按 SQL 片段路由假数据源；fail 集合内的片段抛错模拟单源降级。 */
function makeQuery(
  routes: Record<string, unknown[]>,
  fail?: Set<string>,
): MockQuery {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const query = async (
    sql: string,
    params: unknown[] = [],
  ): Promise<unknown[]> => {
    calls.push({ sql, params });
    const key = Object.keys(routes).find((k) => sql.includes(k));
    if (fail?.has(key)) throw new Error("boom");
    return key ? routes[key] : [];
  };
  return { query, calls };
}

function makeService(mock: MockQuery, notifications?: any): MyTodoService {
  return new MyTodoService(mock as any, notifications ?? null);
}

describe("W4-2 我的待办聚合服务", () => {
  it("parseKinds：空值归一为空，合法分类透传，非法分类抛业务异常", () => {
    expect(MyTodoService.parseKinds(undefined)).toEqual([]);
    expect(MyTodoService.parseKinds("")).toEqual([]);
    expect(MyTodoService.parseKinds("approval,delegation")).toEqual([
      "approval",
      "delegation",
    ]);
    expect(
      MyTodoService.parseKinds(["work_item", "credential_expiry"]),
    ).toEqual(["work_item", "credential_expiry"]);
    expect(() => MyTodoService.parseKinds("bogus")).toThrow(MyTodoError);
    try {
      MyTodoService.parseKinds("bogus");
    } catch (err) {
      expect((err as MyTodoError).errorCode).toBe("MY_TODO_INVALID_KIND");
    }
  });

  it("聚合：跨源合并、按严重度排序、计数与分页正确", async () => {
    const soon = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const mock = makeQuery({
      agent_approvals: [
        {
          id: "ap1",
          title: "审批单 A",
          source: "agent_approval",
          requesterId: "u1",
          summary: null,
          expiresAt: null,
        },
      ],
      employee_delegations: [
        {
          id: "dl1",
          title: "委派 D",
          status: "accepted",
          due_at: null,
          toEmployeeName: "员工乙",
        },
      ],
      work_item: [
        {
          id: "wi1",
          title: "工作项 W",
          state: "running",
          due_at: null,
          employeeId: "e1",
        },
      ],
      user_credentials: [
        { id: "cr1", providerKey: "jira", label: "工作号", expiresAt: soon },
      ],
      event_subscription_dead_letters: [
        {
          id: "dl2",
          eventType: "execution.failed",
          createdAt: new Date().toISOString(),
          subscriptionId: "sub1",
          url: "https://example.com/hook",
        },
      ],
      to_regclass: [{ regClass: null }],
      employee_grant: [{ employeeId: "e1" }],
    });

    const service = makeService(mock);
    const result = await service.listTodo(user, {
      kinds: [],
      limit: 10,
      offset: 0,
    });

    expect(result.total).toBe(5);
    expect(result.counts.approval).toBe(1);
    expect(result.counts.delegation).toBe(1);
    expect(result.counts.work_item).toBe(1);
    expect(result.counts.credential_expiry).toBe(1);
    expect(result.counts.subscription_dead_letter).toBe(1);
    expect(result.degradedSources).toEqual([]);
    // 临期凭据 critical 排最前；其余按源顺序兜底
    expect(result.items[0].kind).toBe("credential_expiry");
    expect(result.items[0].severity).toBe("critical");
  });

  it("单源降级：失败源进 degradedSources，其余源照常返回，不整体 500", async () => {
    const mock = makeQuery(
      {
        agent_approvals: [
          {
            id: "ap1",
            title: "审批单 A",
            source: "agent_approval",
            requesterId: "u1",
            summary: null,
            expiresAt: null,
          },
        ],
        employee_delegations: [],
        work_item: [],
        user_credentials: [],
        event_subscription_dead_letters: [],
        to_regclass: [{ regClass: null }],
        employee_grant: [{ employeeId: "e1" }],
      },
      new Set(["employee_delegations"]),
    );

    const service = makeService(mock);
    const result = await service.listTodo(user, {
      kinds: [],
      limit: 10,
      offset: 0,
    });

    expect(result.degradedSources).toEqual(["delegation"]);
    expect(result.partialErrors[0].source).toBe("delegation");
    expect(result.items.some((i) => i.kind === "approval")).toBe(true);
    expect(result.total).toBe(1);
  });

  it("凭据分档：≤3 天 critical、≤7 天 high、≤30 天 medium", async () => {
    const at = (days: number) =>
      new Date(Date.now() + days * 86_400_000).toISOString();
    const mock = makeQuery({
      user_credentials: [
        { id: "cr1", providerKey: "jira", label: "三号内", expiresAt: at(2) },
        { id: "cr2", providerKey: "slack", label: "七号内", expiresAt: at(6) },
        {
          id: "cr3",
          providerKey: "smtp",
          label: "三十天内",
          expiresAt: at(20),
        },
      ],
    });
    const service = makeService(mock);
    const result = await service.listTodo(user, {
      kinds: ["credential_expiry"],
      limit: 10,
      offset: 0,
    });
    const byId = Object.fromEntries(result.items.map((i) => [i.id, i]));
    expect(byId.cr1.severity).toBe("critical");
    expect(byId.cr2.severity).toBe("high");
    expect(byId.cr3.severity).toBe("medium");
    expect(byId.cr1.meta.daysLeft).toBeLessThanOrEqual(3);
  });

  it("越权防护：普通用户审批查询带本人 id，管理员不带用户归属参数", async () => {
    const mockUser = makeQuery({
      employee_grant_request: [
        {
          id: "r1",
          title: "申请",
          requesterId: "tester",
          summary: null,
          expiresAt: null,
        },
      ],
    });
    await makeService(mockUser).listTodo(user, {
      kinds: ["approval"],
      limit: 10,
      offset: 0,
    });
    const approvalCall = mockUser.calls.find((c) =>
      c.sql.includes("employee_grant_request"),
    );
    expect(approvalCall?.params).toEqual([7]);

    const mockAdmin = makeQuery({ agent_approvals: [] });
    await makeService(mockAdmin).listTodo(admin, {
      kinds: ["approval"],
      limit: 10,
      offset: 0,
    });
    const adminCall = mockAdmin.calls.find((c) =>
      c.sql.includes("agent_approvals"),
    );
    expect(adminCall?.params).toEqual([]);
  });

  it("临期扫描：dry-run 只计算不写库；重复扫描撞账本去重，通知只发一次", async () => {
    const expiresAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const notifications = { create: jest.fn(async () => ({})) };
    let inserted = [{ id: "ledger-1" }];
    const mock = makeQuery({
      user_credentials: [
        {
          id: "cr1",
          userId: 7,
          providerKey: "jira",
          label: "工作号",
          expiresAt,
        },
      ],
      "INSERT INTO my_todo_reminders": [],
    });
    // 覆盖 INSERT 路由的返回值
    const originalQuery = mock.query;
    mock.query = async (sql: string, params: unknown[] = []) => {
      if (sql.includes("INSERT INTO my_todo_reminders")) return inserted;
      return originalQuery(sql, params);
    };

    const service = makeService(mock, notifications);

    const dry = await service.runCredentialReminderScan(new Date(), {
      dryRun: true,
    });
    expect(dry.scanned).toBe(1);
    expect(dry.reminded).toBe(0);
    expect(
      mock.calls.some((c) => c.sql.includes("INSERT INTO my_todo_reminders")),
    ).toBe(false);

    const first = await service.runCredentialReminderScan(new Date());
    expect(first.reminded).toBe(1);
    expect(first.skipped).toBe(0);
    expect(notifications.create).toHaveBeenCalledTimes(1);

    // 第二轮：账本已占坑，INSERT 返回空 → 跳过，不重复通知
    inserted = [];
    const second = await service.runCredentialReminderScan(new Date());
    expect(second.reminded).toBe(0);
    expect(second.skipped).toBe(1);
    expect(notifications.create).toHaveBeenCalledTimes(1);
  });
});
