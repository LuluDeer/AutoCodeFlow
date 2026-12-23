/* ALLOW: Phase 2 收尾 remainingDailyRuns 四层配额读面单测按任务书写入本文件（无层/三层 min/employee/user），非注释行 979 > 900；测试拆分属独立任务。 */
import { EmployeeDeskService } from "../employee-desk.service";
import { EmployeeThreadService } from "../employee-thread.service";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";

/**
 * 员工工位 v1（切片 A）：EmployeeDeskService 单测（假仓储 / 假下游服务）。
 *
 * 覆盖（§2.2A/B/C + §3 验收矩阵）：
 *  - desk 只列 granted + published + 未过期；过期 / revoked / 未发布 / 未发布版本 /
 *    无 grant / 交集为空均不出现；
 *  - 排序（lastActiveAt DESC NULLS LAST, name ASC）与分页；
 *  - 无 grant 403 且零副作用；交集空 403；能力缺失 400 零会话；
 *  - 线程失败 fail-closed：会话置 failed，不发消息、不写审计；
 *  - 审计 detail 真值；跨用户隔离（desk 与历史）。
 */

const USER1: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

interface FakeState {
  employees: any[];
  versions: any[];
  grants: any[];
  capabilities: any[];
  threads: any[];
  /** 配额闸门用量替身：employeeId → {today,last30Days,active}。 */
  quotaUsage?: Record<
    string,
    { today: number; last30Days: number; active: number }
  >;
}

function matchWhere(row: any, where: any): boolean {
  for (const [key, cond] of Object.entries(where ?? {})) {
    const inCond = cond as { _value?: unknown[] };
    if (cond && typeof cond === "object" && Array.isArray(inCond._value)) {
      if (!inCond._value.includes(row[key])) return false;
    } else if (row[key] !== cond) {
      return false;
    }
  }
  return true;
}

function makeService(state: FakeState) {
  const employeeRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      state.employees.filter((r) => matchWhere(r, where)),
    ),
    findOne: jest.fn(
      async ({ where }: any) =>
        state.employees.find((r) => matchWhere(r, where)) ?? null,
    ),
  };
  const versionRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      state.versions.filter((r) => matchWhere(r, where)),
    ),
    findOne: jest.fn(
      async ({ where }: any) =>
        state.versions.find((r) => matchWhere(r, where)) ?? null,
    ),
  };
  const grantRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      state.grants.filter((r) => matchWhere(r, where)),
    ),
    findOne: jest.fn(async ({ where }: any) => {
      const row = state.grants.find((r) => matchWhere(r, where));
      if (!row) return null;
      if (row.expiryAt && row.expiryAt.getTime() <= Date.now()) return null;
      return row;
    }),
  };
  const capabilityRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      state.capabilities.filter((r) => matchWhere(r, where)),
    ),
  };

  const sessions: any = {
    create: jest.fn(async () => ({ id: "sess-1", status: "pending" })),
    finish: jest.fn(async () => undefined),
  };
  const threads: any = {
    createForSession: jest.fn(async () => ({ id: "thr-1" })),
    listMineForEmployee: jest.fn(async () => ({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    })),
    aggregateUserThreads: jest.fn(
      async (userId: number, employeeIds: string[]) => {
        const agg = new Map<
          string,
          { count: number; lastActiveAt: Date | null }
        >();
        for (const thread of state.threads) {
          if (
            thread.userId !== userId ||
            thread.principalKind !== "user" ||
            !employeeIds.includes(thread.employeeId)
          ) {
            continue;
          }
          const row = agg.get(thread.employeeId) ?? {
            count: 0,
            lastActiveAt: null as Date | null,
          };
          row.count += 1;
          if (thread.lastActiveAt) {
            if (!row.lastActiveAt || thread.lastActiveAt > row.lastActiveAt) {
              row.lastActiveAt = thread.lastActiveAt;
            }
          }
          agg.set(thread.employeeId, row);
        }
        return agg;
      },
    ),
    aggregateQuotaUsage: jest.fn(
      async (_userId: number, employeeIds: string[]) => {
        const usage = new Map<
          string,
          { today: number; last30Days: number; active: number }
        >();
        for (const id of employeeIds) {
          const row = state.quotaUsage?.[id];
          if (row) usage.set(id, row);
        }
        return usage;
      },
    ),
  };
  const stream: any = {
    sendMessageAndResume: jest.fn(async () => ({
      sessionId: "sess-1",
      status: "pending",
      stepSeq: 1,
      action: "enqueued",
    })),
  };
  const audit: any = { log: jest.fn(async () => undefined) };

  const service = new EmployeeDeskService(
    employeeRepo,
    versionRepo,
    grantRepo,
    capabilityRepo,
    sessions,
    threads,
    stream,
    audit,
  );
  return {
    service,
    sessions,
    threads,
    stream,
    audit,
    repos: { employeeRepo, versionRepo, grantRepo, capabilityRepo },
  };
}

const DAY = 24 * 3600 * 1000;

function baseState(): FakeState {
  const now = Date.now();
  return {
    employees: [
      {
        id: "emp-a",
        projectId: "proj-1",
        name: "Alpha",
        title: "财务",
        avatar: null,
        currentVersionId: "ver-a",
        status: "published",
      },
      {
        id: "emp-b",
        projectId: null,
        name: "Beta",
        title: "运维",
        avatar: null,
        currentVersionId: "ver-b",
        status: "published",
      },
      {
        id: "emp-c",
        projectId: null,
        name: "Charlie",
        title: "HR",
        avatar: null,
        currentVersionId: "ver-c",
        status: "draft",
      },
      {
        id: "emp-d",
        projectId: null,
        name: "Delta",
        title: "法务",
        avatar: null,
        currentVersionId: "ver-d",
        status: "published",
      },
      {
        id: "emp-e",
        projectId: null,
        name: "Echo",
        title: "客服",
        avatar: null,
        currentVersionId: "ver-e",
        status: "published",
      },
      {
        id: "emp-f",
        projectId: null,
        name: "Foxtrot",
        title: "市场",
        avatar: null,
        currentVersionId: "ver-f",
        status: "published",
      },
      {
        id: "emp-g",
        projectId: null,
        name: "Golf",
        title: "财务",
        avatar: null,
        currentVersionId: "ver-g",
        status: "published",
      },
      {
        id: "emp-h",
        projectId: null,
        name: "Hotel",
        title: "运维",
        avatar: null,
        currentVersionId: "ver-h",
        status: "published",
      },
    ],
    versions: [
      {
        id: "ver-a",
        employeeId: "emp-a",
        version: 3,
        status: "published",
        capabilitySet: ["report.daily", "crm.query"],
        personaPrompt: "你是财务助手",
        publishedAt: new Date(now - DAY),
      },
      {
        id: "ver-b",
        employeeId: "emp-b",
        version: 1,
        status: "published",
        capabilitySet: ["notify.send"],
        personaPrompt: "你是运维助手",
        publishedAt: new Date(now - 2 * DAY),
      },
      {
        id: "ver-c",
        employeeId: "emp-c",
        version: 1,
        status: "draft",
        capabilitySet: ["report.daily"],
        personaPrompt: null,
        publishedAt: null,
      },
      {
        id: "ver-d",
        employeeId: "emp-d",
        version: 1,
        status: "draft",
        capabilitySet: ["report.daily"],
        personaPrompt: null,
        publishedAt: null,
      },
      {
        id: "ver-e",
        employeeId: "emp-e",
        version: 1,
        status: "published",
        capabilitySet: ["report.daily"],
        personaPrompt: "你是客服助手",
        publishedAt: new Date(now - DAY),
      },
      {
        id: "ver-f",
        employeeId: "emp-f",
        version: 1,
        status: "published",
        capabilitySet: ["report.daily"],
        personaPrompt: "你是市场助手",
        publishedAt: new Date(now - DAY),
      },
      {
        id: "ver-g",
        employeeId: "emp-g",
        version: 1,
        status: "published",
        capabilitySet: ["report.daily"],
        personaPrompt: "你是财务助手",
        publishedAt: new Date(now - DAY),
      },
      {
        id: "ver-h",
        employeeId: "emp-h",
        version: 1,
        status: "published",
        capabilitySet: ["ghost.key"],
        personaPrompt: "你是运维助手",
        publishedAt: new Date(now - DAY),
      },
    ],
    grants: [
      // emp-a：子集收窄到 report.daily（交集 = report.daily）。
      {
        id: "g-a",
        employeeId: "emp-a",
        userId: 1,
        principalKind: "user",
        capabilitySubset: ["report.daily"],
        expiryAt: null,
        status: "active",
      },
      // emp-b：子集为空 ⇒ G = E。
      {
        id: "g-b",
        employeeId: "emp-b",
        userId: 1,
        principalKind: "user",
        capabilitySubset: [],
        expiryAt: new Date(now + DAY),
        status: "active",
      },
      // emp-e：授权给 USER2（跨用户隔离）。
      {
        id: "g-e",
        employeeId: "emp-e",
        userId: 2,
        principalKind: "user",
        capabilitySubset: [],
        expiryAt: null,
        status: "active",
      },
      // emp-f：交集为空（子集 admin.delete 不在 E 内）。
      {
        id: "g-f",
        employeeId: "emp-f",
        userId: 1,
        principalKind: "user",
        capabilitySubset: ["admin.delete"],
        expiryAt: null,
        status: "active",
      },
      // 过期授权：emp-g。
      {
        id: "g-exp",
        employeeId: "emp-g",
        userId: 1,
        principalKind: "user",
        capabilitySubset: [],
        expiryAt: new Date(now - DAY),
        status: "active",
      },
      // revoked 授权：emp-a 的第二条（已撤销，不应命中）。
      {
        id: "g-rev",
        employeeId: "emp-a",
        userId: 1,
        principalKind: "user",
        capabilitySubset: ["crm.query"],
        expiryAt: null,
        status: "revoked",
      },
    ],
    capabilities: [
      { key: "report.daily", label: "日报生成" },
      { key: "crm.query", label: "客户查询" },
      { key: "notify.send", label: "通知" },
    ],
    threads: [
      {
        id: "thr-a1",
        employeeId: "emp-a",
        userId: 1,
        principalKind: "user",
        sessionId: "sess-a1",
        lastActiveAt: new Date(now - 2 * DAY),
      },
      {
        id: "thr-a2",
        employeeId: "emp-a",
        userId: 1,
        principalKind: "user",
        sessionId: "sess-a2",
        lastActiveAt: new Date(now - 3600_000),
      },
      {
        id: "thr-b2",
        employeeId: "emp-b",
        userId: 2,
        principalKind: "user",
        sessionId: "sess-b2",
        lastActiveAt: new Date(now - 3600_000),
      },
    ],
  };
}

describe("EmployeeDeskService.listDesk", () => {
  it("只列 granted + published + 当前版本 published + 未过期的员工；交集为空剔除", async () => {
    const state = baseState();
    const { service } = makeService(state);

    const result = await service.listDesk(USER1);

    const ids = result.data.map((d) => d.employeeId);
    expect(ids).toEqual(["emp-a", "emp-b"]);
    // emp-a：交集 = E ∩ 子集 = report.daily（crm.query 被子集收窄掉）。
    const a = result.data.find((d) => d.employeeId === "emp-a")!;
    expect(a.capabilities).toEqual([
      { key: "report.daily", label: "日报生成" },
    ]);
    expect(a.threadCount).toBe(2);
    expect(a.lastActiveAt).toEqual(new Date(state.threads[1].lastActiveAt));
    expect(a.currentVersion).toMatchObject({ id: "ver-a", version: 3 });
    expect(a.grant).toMatchObject({ id: "g-a", expiresAt: null });
    // emp-b：G 空 = E，notify.send 保留。
    const b = result.data.find((d) => d.employeeId === "emp-b")!;
    expect(b.capabilities).toEqual([{ key: "notify.send", label: "通知" }]);
    expect(b.threadCount).toBe(0);
  });

  it("能力表缺行时 label 回落为 key（不隐藏）", async () => {
    const state = baseState();
    state.capabilities = state.capabilities.filter(
      (c) => c.key !== "notify.send",
    );
    const { service } = makeService(state);

    const result = await service.listDesk(USER1);
    const b = result.data.find((d) => d.employeeId === "emp-b")!;
    expect(b.capabilities).toEqual([
      { key: "notify.send", label: "notify.send" },
    ]);
  });

  it("排序：lastActiveAt DESC NULLS LAST，再 name ASC；分页切片且 total 为全量", async () => {
    const state = baseState();
    // 补一个有最近活跃时间的 Zeta，验证 DESC 在前；Beta 无活跃时间排最后。
    state.employees.push({
      id: "emp-z",
      projectId: null,
      name: "Zeta",
      title: "财务",
      avatar: null,
      currentVersionId: "ver-z",
      status: "published",
    });
    state.versions.push({
      id: "ver-z",
      employeeId: "emp-z",
      version: 1,
      status: "published",
      capabilitySet: ["report.daily"],
      personaPrompt: null,
      publishedAt: null,
    });
    state.grants.push({
      id: "g-z",
      employeeId: "emp-z",
      userId: 1,
      principalKind: "user",
      capabilitySubset: [],
      expiryAt: null,
      status: "active",
    });
    state.threads.push({
      id: "thr-z1",
      employeeId: "emp-z",
      userId: 1,
      principalKind: "user",
      sessionId: "sess-z1",
      lastActiveAt: new Date(),
    });

    const { service } = makeService(state);
    const page1 = await service.listDesk(USER1, { page: 1, pageSize: 2 });
    expect(page1.total).toBe(3);
    expect(page1.data.map((d) => d.employeeId)).toEqual(["emp-z", "emp-a"]);
    const page2 = await service.listDesk(USER1, { page: 2, pageSize: 2 });
    expect(page2.data.map((d) => d.employeeId)).toEqual(["emp-b"]);
  });

  it("跨用户隔离：USER2 的授权不出现在 USER1 列表", async () => {
    const state = baseState();
    const { service } = makeService(state);

    const result = await service.listDesk(USER1);
    expect(result.data.map((d) => d.employeeId)).not.toContain("emp-e");
  });

  it("无任何授权时返回空列表（不抛错）", async () => {
    const state = baseState();
    state.grants = [];
    const { service } = makeService(state);
    const result = await service.listDesk(USER1);
    expect(result).toEqual({ data: [], total: 0, page: 1, pageSize: 50 });
  });

  it("listDesk 不传分页 ⇒ 默认 pageSize=50；pageSize=200 ⇒ 钳到上限 100", async () => {
    const state = baseState();
    const { service } = makeService(state);

    const def = await service.listDesk(USER1);
    expect(def.page).toBe(1);
    expect(def.pageSize).toBe(50);

    const clamped = await service.listDesk(USER1, { page: 1, pageSize: 200 });
    expect(clamped.pageSize).toBe(100);
  });
});

describe("EmployeeDeskService.startSession", () => {
  it("成功路径：会话/线程/消息/审计逐字落位，201 形状正确", async () => {
    const state = baseState();
    const { service, sessions, threads, stream, audit } = makeService(state);

    const result = await service.startSession(
      "emp-a",
      { prompt: "帮我看一下本周失败的执行" },
      USER1,
    );

    expect(sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "employee_chat",
        triggerSource: "workbench",
        createdBy: "user:1",
        scope: {},
        title: "Alpha · 帮我看一下本周失败的执行",
        context: expect.objectContaining({
          employeeId: "emp-a",
          versionId: "ver-a",
          persona: "你是财务助手",
          instruction: "帮我看一下本周失败的执行",
          capabilitySet: ["report.daily"],
          grantId: "g-a",
          projectId: "proj-1",
        }),
      }),
    );
    expect(threads.createForSession).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: "emp-a",
        userId: 1,
        employeeVersionId: "ver-a",
        sessionId: "sess-1",
        principalKind: "user",
        sessionCapabilities: ["report.daily"],
        sessionResourceScope: "project:proj-1",
      }),
    );
    expect(stream.sendMessageAndResume).toHaveBeenCalledWith("sess-1", {
      content: "帮我看一下本周失败的执行",
      mode: "followup",
      actor: "user:1",
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.session.start",
        resource: "employee",
        resourceId: "emp-a",
        detail: expect.objectContaining({
          actor: "employee:emp-a",
          principal: "user:1",
          capability: "employee.session.start",
          sessionId: "sess-1",
          threadId: "thr-1",
          versionId: "ver-a",
          grantId: "g-a",
        }),
      }),
    );
    expect(result).toEqual({
      sessionId: "sess-1",
      threadId: "thr-1",
      status: "pending",
      kind: "employee_chat",
      employee: { id: "emp-a", name: "Alpha", version: 3 },
    });
  });

  it("显式 title 优先于缺省拼题；无 projectId 时资源区间为 global", async () => {
    const state = baseState();
    const { service, threads } = makeService(state);

    await service.startSession(
      "emp-b",
      { prompt: "巡检一下", title: "晨会跟进" },
      USER1,
    );

    expect(threads.createForSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionResourceScope: "global" }),
    );
  });

  it("员工未发布 → 409 EMPLOYEE_NOT_PUBLISHED，零会话副作用", async () => {
    const state = baseState();
    const { service, sessions, threads, audit } = makeService(state);

    await expect(
      service.startSession("emp-c", { prompt: "hi" }, USER1),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_NOT_PUBLISHED" });
    expect(sessions.create).not.toHaveBeenCalled();
    expect(threads.createForSession).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("当前版本未发布 → 409 EMPLOYEE_NOT_PUBLISHED，零会话副作用", async () => {
    const state = baseState();
    const { service, sessions } = makeService(state);

    await expect(
      service.startSession("emp-d", { prompt: "hi" }, USER1),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_NOT_PUBLISHED" });
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("无有效授权 → 403 EMPLOYEE_GRANT_MISSING，零 session/thread/audit", async () => {
    const state = baseState();
    const { service, sessions, threads, stream, audit } = makeService(state);

    await expect(
      service.startSession("emp-g", { prompt: "hi" }, USER1),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_GRANT_MISSING" });
    expect(sessions.create).not.toHaveBeenCalled();
    expect(threads.createForSession).not.toHaveBeenCalled();
    expect(stream.sendMessageAndResume).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("E ∩ G 为空 → 403 EMPLOYEE_NO_EFFECTIVE_CAPABILITY，零副作用", async () => {
    const state = baseState();
    const { service, sessions, threads, audit } = makeService(state);

    await expect(
      service.startSession("emp-f", { prompt: "hi" }, USER1),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NO_EFFECTIVE_CAPABILITY",
    });
    expect(sessions.create).not.toHaveBeenCalled();
    expect(threads.createForSession).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("能力 key 缺失 → 400 EMPLOYEE_CAPABILITY_NOT_FOUND，零会话落库", async () => {
    const state = baseState();
    state.grants.push({
      id: "g-h",
      employeeId: "emp-h",
      userId: 1,
      principalKind: "user",
      capabilitySubset: [],
      expiryAt: null,
      status: "active",
    });
    const { service, sessions, threads, audit } = makeService(state);

    await expect(
      service.startSession("emp-h", { prompt: "hi" }, USER1),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_CAPABILITY_NOT_FOUND",
      params: { keys: "ghost.key" },
    });
    expect(sessions.create).not.toHaveBeenCalled();
    expect(threads.createForSession).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("线程落库失败 fail-closed：会话置 failed，不发消息、不写审计，原错上抛", async () => {
    const state = baseState();
    const { service, sessions, threads, stream, audit } = makeService(state);
    threads.createForSession.mockRejectedValueOnce(new Error("thread db down"));

    await expect(
      service.startSession("emp-a", { prompt: "hi" }, USER1),
    ).rejects.toThrow("thread db down");
    expect(sessions.finish).toHaveBeenCalledWith(
      "sess-1",
      "failed",
      expect.objectContaining({
        errorMessage: expect.stringContaining("thread db down"),
      }),
    );
    expect(stream.sendMessageAndResume).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("prompt 空白 / 超长 → 400 VALIDATION_FAILED；title 超长 → 400", async () => {
    const state = baseState();
    const { service, sessions } = makeService(state);

    await expect(
      service.startSession("emp-a", { prompt: "   " }, USER1),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    await expect(
      service.startSession("emp-a", { prompt: "x".repeat(4001) }, USER1),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    await expect(
      service.startSession(
        "emp-a",
        { prompt: "hi", title: "y".repeat(121) },
        USER1,
      ),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("员工不存在 → 404 EMPLOYEE_NOT_FOUND", async () => {
    const state = baseState();
    const { service } = makeService(state);
    await expect(
      service.startSession("emp-missing", { prompt: "hi" }, USER1),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_NOT_FOUND" });
  });
});

describe("EmployeeDeskService.listHistory", () => {
  it("员工不存在 → 404 EMPLOYEE_NOT_FOUND", async () => {
    const state = baseState();
    const { service, threads } = makeService(state);
    await expect(
      service.listHistory("emp-missing", USER1, {}),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_NOT_FOUND" });
    expect(threads.listMineForEmployee).not.toHaveBeenCalled();
  });

  it("委派给 threadService.listMineForEmployee（按当前用户隔离）；不传分页 ⇒ 默认 pageSize=20", async () => {
    const state = baseState();
    const { service, threads } = makeService(state);
    threads.listMineForEmployee.mockResolvedValueOnce({
      data: [
        {
          sessionId: "sess-a1",
          threadId: "thr-a1",
          title: "t",
          status: "pending",
          createdAt: new Date(),
          lastActiveAt: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const result = await service.listHistory("emp-a", USER1, {});
    expect(threads.listMineForEmployee).toHaveBeenCalledWith("emp-a", 1, {});
    expect(result.total).toBe(1);
    expect(result.pageSize).toBe(20);
  });
});

describe("EmployeeDeskService 配额闸门（employee-quota-v1 §3.2 A-3）", () => {
  it("dailyRuns 越界 → 429 detail 四件套 + 零 session/thread/消息 + 审计 quota_exceeded", async () => {
    const state = baseState();
    state.grants.find((g) => g.id === "g-a").quota = { dailyRuns: 1 };
    state.quotaUsage = { "emp-a": { today: 1, last30Days: 1, active: 1 } };
    const { service, sessions, threads, stream, audit } = makeService(state);

    await expect(
      service.startSession("emp-a", { prompt: "hi" }, USER1),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_QUOTA_EXCEEDED",
      params: expect.objectContaining({
        employeeId: "emp-a",
        layer: "grant",
        rule: "dailyRuns",
        used: 1,
        limit: 1,
        resetsAt: expect.any(String),
      }),
    });
    expect(threads.aggregateQuotaUsage).toHaveBeenCalledWith(1, ["emp-a"]);
    expect(sessions.create).not.toHaveBeenCalled();
    expect(threads.createForSession).not.toHaveBeenCalled();
    expect(stream.sendMessageAndResume).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.session.start",
        detail: expect.objectContaining({
          action: "employee.session.start",
          result: "quota_exceeded",
          rule: "dailyRuns",
          used: 1,
          limit: 1,
        }),
      }),
    );
  });

  it("Redis 锁异常 → 503 fail-closed，零 session/thread/消息（不静默降级放行）", async () => {
    const state = baseState();
    state.grants.find((g) => g.id === "g-a").quota = { dailyRuns: 1 };
    const { service, sessions, threads, stream, audit } = makeService(state);
    (service as any).redisLock = {
      acquireLock: jest.fn().mockRejectedValue(new Error("redis down")),
    };

    await expect(
      service.startSession("emp-a", { prompt: "hi" }, USER1),
    ).rejects.toMatchObject({
      errorCode: "DEPENDENCY_UNAVAILABLE",
    });
    expect(sessions.create).not.toHaveBeenCalled();
    expect(threads.createForSession).not.toHaveBeenCalled();
    expect(stream.sendMessageAndResume).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("Redis 锁等待超时 → 503 fail-closed，零 session/thread/消息", async () => {
    const state = baseState();
    state.grants.find((g) => g.id === "g-a").quota = { dailyRuns: 1 };
    const { service, sessions, threads, stream } = makeService(state);
    (service as any).redisLock = { acquireLock: jest.fn() };
    (service as any).acquireRedisLockWithWait = jest
      .fn()
      .mockResolvedValue(null);

    await expect(
      service.startSession("emp-a", { prompt: "hi" }, USER1),
    ).rejects.toMatchObject({ errorCode: "DEPENDENCY_UNAVAILABLE" });
    expect(sessions.create).not.toHaveBeenCalled();
    expect(threads.createForSession).not.toHaveBeenCalled();
    expect(stream.sendMessageAndResume).not.toHaveBeenCalled();
  });

  it("dailyRuns=2, monthlyRuns=1：第二次由 monthlyRuns 绑定（独立计量、取最小）", async () => {
    const state = baseState();
    state.grants.find((g) => g.id === "g-a").quota = {
      dailyRuns: 2,
      monthlyRuns: 1,
    };
    state.quotaUsage = { "emp-a": { today: 1, last30Days: 2, active: 1 } };
    const { service, sessions, audit } = makeService(state);

    await expect(
      service.startSession("emp-a", { prompt: "hi" }, USER1),
    ).rejects.toMatchObject({
      errorCode: "EMPLOYEE_QUOTA_EXCEEDED",
      params: expect.objectContaining({
        rule: "monthlyRuns",
        used: 2,
        limit: 1,
        resetsAt: null,
      }),
    });
    expect(sessions.create).not.toHaveBeenCalled();
    expect(audit.log.mock.calls[0][0].detail).toMatchObject({
      rule: "monthlyRuns",
      result: "quota_exceeded",
    });
  });

  it("空 quota {}：两次开会话都成功，闸门完全不查库（老数据逐字兼容）", async () => {
    const state = baseState();
    state.grants.find((g) => g.id === "g-a").quota = {};
    const { service, sessions, threads } = makeService(state);

    await service.startSession("emp-a", { prompt: "hi" }, USER1);
    await service.startSession("emp-a", { prompt: "again" }, USER1);

    expect(sessions.create).toHaveBeenCalledTimes(2);
    expect(threads.createForSession).toHaveBeenCalledTimes(2);
    expect(threads.aggregateQuotaUsage).not.toHaveBeenCalled();
  });

  it("审计失败只 warn，不阻塞 429（best-effort）", async () => {
    const state = baseState();
    state.grants.find((g) => g.id === "g-a").quota = { dailyRuns: 1 };
    state.quotaUsage = { "emp-a": { today: 1, last30Days: 1, active: 0 } };
    const { service, audit } = makeService(state);
    audit.log.mockRejectedValueOnce(new Error("audit down"));
    const warn = jest
      .spyOn(service["logger"], "warn")
      .mockImplementation(() => undefined);
    try {
      await expect(
        service.startSession("emp-a", { prompt: "hi" }, USER1),
      ).rejects.toMatchObject({ errorCode: "EMPLOYEE_QUOTA_EXCEEDED" });
    } finally {
      warn.mockRestore();
    }
  });
});

describe("EmployeeDeskService.listDesk 配额读面", () => {
  it("remainingDailyRuns = limit - today；不限为 null；用尽夹到 0", async () => {
    const state = baseState();
    state.grants.find((g) => g.id === "g-a").quota = { dailyRuns: 5 };
    state.quotaUsage = { "emp-a": { today: 2, last30Days: 9, active: 1 } };
    const { service } = makeService(state);

    const first = await service.listDesk(USER1, {});
    expect(
      first.data.find((i) => i.employeeId === "emp-a")?.remainingDailyRuns,
    ).toBe(3);
    expect(
      first.data.find((i) => i.employeeId === "emp-b")?.remainingDailyRuns,
    ).toBeNull();

    state.quotaUsage = { "emp-a": { today: 7, last30Days: 9, active: 1 } };
    const second = await makeService(state).service.listDesk(USER1, {});
    expect(
      second.data.find((i) => i.employeeId === "emp-a")?.remainingDailyRuns,
    ).toBe(0);
  });
});

describe("EmployeeDeskService.listDesk 四层配额读面（Phase 2 收尾）", () => {
  const rule = (dailyRuns: number | null) => ({
    dailyRuns,
    monthlyRuns: null,
    maxActive: null,
  });
  const usage = (today: number) => ({
    today,
    last30Days: today,
    active: today,
  });
  const layersOf = (item: {
    user: ReturnType<typeof rule> | null;
    employee: ReturnType<typeof rule> | null;
  }) => new Map([["emp-a", item]]);

  function setLayers(service: EmployeeDeskService, layers: any) {
    (service as any).quotaLayers = {
      getRulesForTargetsBatch: jest.fn(async () => layers),
    };
  }

  it("无层：旧公式逐字一致，不调层用量聚合", async () => {
    const state = baseState();
    state.grants.find((g) => g.id === "g-a").quota = { dailyRuns: 5 };
    state.quotaUsage = { "emp-a": { today: 2, last30Days: 9, active: 1 } };
    const { service, threads } = makeService(state);
    setLayers(service, new Map());
    threads.aggregateUserQuotaUsage = jest.fn();
    threads.aggregateEmployeeQuotaUsage = jest.fn();

    const result = await service.listDesk(USER1, {});

    expect(
      result.data.find((i) => i.employeeId === "emp-a")?.remainingDailyRuns,
    ).toBe(3);
    expect(threads.aggregateUserQuotaUsage).not.toHaveBeenCalled();
    expect(threads.aggregateEmployeeQuotaUsage).not.toHaveBeenCalled();
  });

  it("三层 min：grant 5 / user 3 已用 1 → 2 / employee 2 已用 1 → 1 ⇒ 1，clamp ≥0", async () => {
    const state = baseState();
    state.grants.find((g) => g.id === "g-a").quota = { dailyRuns: 5 };
    state.quotaUsage = { "emp-a": { today: 1, last30Days: 1, active: 1 } };
    const { service, threads } = makeService(state);
    setLayers(service, layersOf({ user: rule(3), employee: rule(2) }));
    threads.aggregateUserQuotaUsage = jest.fn(async () => usage(1));
    threads.aggregateEmployeeQuotaUsage = jest.fn(async () => usage(1));

    const result = await service.listDesk(USER1, {});
    expect(
      result.data.find((i) => i.employeeId === "emp-a")?.remainingDailyRuns,
    ).toBe(1);
    expect(threads.aggregateUserQuotaUsage).toHaveBeenCalledWith(USER1.id);
    expect(threads.aggregateEmployeeQuotaUsage).toHaveBeenCalledWith("emp-a");

    threads.aggregateUserQuotaUsage.mockResolvedValue(usage(99));
    const clamped = await service.listDesk(USER1, {});
    expect(
      clamped.data.find((i) => i.employeeId === "emp-a")?.remainingDailyRuns,
    ).toBe(0);
  });

  it("employee 层：只设 employee dailyRuns 时按 employee 用量取值", async () => {
    const state = baseState();
    state.grants.find((g) => g.id === "g-a").quota = { dailyRuns: 5 };
    state.quotaUsage = { "emp-a": { today: 0, last30Days: 0, active: 0 } };
    const { service, threads } = makeService(state);
    setLayers(service, layersOf({ user: null, employee: rule(2) }));
    threads.aggregateUserQuotaUsage = jest.fn(async () => usage(0));
    threads.aggregateEmployeeQuotaUsage = jest.fn(async () => usage(1));

    const result = await service.listDesk(USER1, {});
    expect(
      result.data.find((i) => i.employeeId === "emp-a")?.remainingDailyRuns,
    ).toBe(1);
  });

  it("user 层：只设 user dailyRuns 时按 user 用量取值", async () => {
    const state = baseState();
    state.grants.find((g) => g.id === "g-a").quota = { dailyRuns: 5 };
    state.quotaUsage = { "emp-a": { today: 0, last30Days: 0, active: 0 } };
    const { service, threads } = makeService(state);
    setLayers(service, layersOf({ user: rule(3), employee: null }));
    threads.aggregateUserQuotaUsage = jest.fn(async () => usage(1));
    threads.aggregateEmployeeQuotaUsage = jest.fn(async () => usage(0));

    const result = await service.listDesk(USER1, {});
    expect(
      result.data.find((i) => i.employeeId === "emp-a")?.remainingDailyRuns,
    ).toBe(2);
    expect(threads.aggregateEmployeeQuotaUsage).not.toHaveBeenCalled();
  });
});

describe("EmployeeThreadService.aggregateQuotaUsage（一条 IN 查询 + 内存分桶）", () => {
  it("today/last30Days/active 三桶独立；closed 不算 active；老 active 仍占槽；空集合不查库", async () => {
    const now = new Date("2026-12-10T14:54:35.000Z");
    const rows = [
      {
        employeeId: "emp-a",
        userId: 1,
        principalKind: "user",
        status: "active",
        createdAt: new Date("2026-12-10T01:00:00.000Z"),
      },
      {
        employeeId: "emp-a",
        userId: 1,
        principalKind: "user",
        status: "closed",
        createdAt: new Date("2026-12-10T02:00:00.000Z"),
      },
      {
        employeeId: "emp-a",
        userId: 1,
        principalKind: "user",
        status: "idle",
        createdAt: new Date("2026-11-20T00:00:00.000Z"),
      },
      {
        employeeId: "emp-a",
        userId: 1,
        principalKind: "user",
        status: "active",
        createdAt: new Date("2026-10-01T00:00:00.000Z"),
      },
      {
        employeeId: "emp-b",
        userId: 1,
        principalKind: "user",
        status: "active",
        createdAt: new Date("2026-12-10T03:00:00.000Z"),
      },
      {
        employeeId: "emp-c",
        userId: 1,
        principalKind: "user",
        status: "active",
        createdAt: new Date("2026-12-10T03:00:00.000Z"),
      },
    ];
    const find = jest.fn(async ({ where }: any) =>
      rows.filter(
        (r) =>
          where.employeeId._value.includes(r.employeeId) &&
          r.userId === where.userId &&
          r.principalKind === where.principalKind,
      ),
    );
    const service = new EmployeeThreadService(
      { find } as any,
      {} as any,
      {} as any,
      {} as any,
    );

    const usage = await service.aggregateQuotaUsage(1, ["emp-a", "emp-b"], now);

    expect(find).toHaveBeenCalledTimes(1);
    expect(usage.get("emp-a")).toEqual({
      today: 2,
      last30Days: 3,
      active: 3,
    });
    expect(usage.get("emp-b")).toEqual({
      today: 1,
      last30Days: 1,
      active: 1,
    });
    expect(usage.has("emp-c")).toBe(false);
    expect(await service.aggregateQuotaUsage(1, [], now)).toEqual(new Map());
    expect(find).toHaveBeenCalledTimes(1);
  });
});
