import { createHash } from "node:crypto";

import {
  EmployeeEvaluationService,
  parseSubjectPrincipal,
  sha256OfArgs,
} from "../employee-evaluation.service";

/**
 * 数字员工 Phase 1 切片 3a：服务层单测（假仓储 / 假 DataSource）。
 *
 * 覆盖：subject 解析、E/G 快照装配、thread 归属校验、node 缺失、system:schedule
 * 边界、audit_action 落库字段（argsHash 不落原值）与 best-effort 失败不阻断。
 * 真 PG + 真 Nest 的端到端断言见 `test/employee-evaluation-real-pg.e2e-spec.ts`。
 */
interface FakeState {
  employees: any[];
  versions: any[];
  grants: any[];
  threads: any[];
  nodes: any[];
  auditRows: any[];
  auditFails?: boolean;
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
  const grantRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        state.grants.find((row) => matchWhere(row, where)) ?? null,
    ),
  };
  const auditActionRepo: any = {
    insert: jest.fn(async (row: any) => {
      if (state.auditFails) throw new Error("audit_action unavailable");
      state.auditRows.push(row);
      return { identifiers: [{ id: String(state.auditRows.length) }] };
    }),
  };
  // 切片 3b-1：thread 归属与 S 读取改走 EmployeeThreadService（本单测用同形状桩）。
  const threadService: any = {
    getForEvaluation: jest.fn(async (threadId: string) => {
      return state.threads.find((row) => row.id === threadId) ?? null;
    }),
  };
  const dataSource: any = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      if (sql.includes('"node"')) {
        return state.nodes.filter((row) => row.id === params[0]).slice(0, 1);
      }
      return [];
    }),
  };
  const service = new EmployeeEvaluationService(
    employeeRepo,
    versionRepo,
    grantRepo,
    auditActionRepo,
    threadService,
    dataSource,
  );
  return { service, auditActionRepo, dataSource, threadService };
}

function baseState(): FakeState {
  return {
    employees: [
      { id: "emp-1", status: "published", currentVersionId: "ver-1" },
    ],
    versions: [
      {
        id: "ver-1",
        employeeId: "emp-1",
        capabilitySet: ["notify.send", "file.read", "crm.query"],
      },
    ],
    grants: [
      {
        id: "grant-1",
        employeeId: "emp-1",
        userId: 12,
        status: "active",
        capabilitySubset: ["notify.send"],
        scopeJson: { projects: ["42"] },
        deviceBinding: [],
        expiryAt: null,
      },
    ],
    threads: [
      {
        id: "thr-1",
        employeeId: "emp-1",
        userId: 12,
        employeeVersionId: "ver-1",
        nodeId: "node-1",
        status: "active",
        sessionCapabilities: ["notify.send"],
        sessionResourceScope: "project:42",
      },
    ],
    nodes: [{ id: "node-1", capabilityProfile: "personal", ownerUserId: 12 }],
    auditRows: [],
  };
}

const allAllow = {
  managed: "allow" as const,
  employee: "allow" as const,
  grant: "allow" as const,
  session: "allow" as const,
};

function params(overrides: Record<string, unknown> = {}) {
  return {
    employeeId: "emp-1",
    subject: "user:12",
    threadId: "thr-1",
    nodeId: "node-1",
    capabilityKey: "notify.send",
    resourceScope: "project:42",
    sessionCapabilities: ["notify.send"],
    sessionResourceScope: "project:42",
    policyLayers: allAllow,
    ...overrides,
  } as any;
}

describe("EmployeeEvaluationService（假仓储）", () => {
  it("allow：返回决策并落 audit_action（argsHash=sha256(stableKey(args))，不存原值）", async () => {
    const state = baseState();
    const { service, auditActionRepo } = makeService(state);

    const result = await service.evaluate(
      params({ args: { b: 2, a: 1, secret: "do-not-store" } }),
    );

    expect(result.decision).toBe("allow");
    expect(result.reasonCode).toBeNull();

    const expectedHash = createHash("sha256")
      .update('{"a":1,"b":2,"secret":"do-not-store"}')
      .digest("hex");
    expect(auditActionRepo.insert).toHaveBeenCalledTimes(1);
    const row = state.auditRows[0];
    expect(row).toMatchObject({
      employeeId: "emp-1",
      principalId: "user:12",
      capabilityId: "notify.send",
      nodeId: "node-1",
      threadId: "thr-1",
      decision: "allow",
      reasonCode: null,
      resultStatus: null,
      approvalId: null,
    });
    expect(row.argsHash).toBe(expectedHash);
    expect(row.argsHash).toHaveLength(64);
    expect(JSON.stringify(row)).not.toContain("do-not-store");
    expect(auditActionRepo.insert.mock.calls[0][0].argsHash).toBe(
      sha256OfArgs({ b: 2, a: 1, secret: "do-not-store" }),
    );
  });

  it("跨用户：无 grant → NO_GRANT，审计 principal 为实际主体", async () => {
    const state = baseState();
    const { service } = makeService(state);

    const result = await service.evaluate(
      params({ subject: "user:13", threadId: null }),
    );

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NO_GRANT");
    expect(state.auditRows[0]).toMatchObject({
      principalId: "user:13",
      decision: "deny",
      reasonCode: "NO_GRANT",
    });
  });

  it("S 空：能力不在会话集 → NOT_IN_SESSION", async () => {
    const state = baseState();
    const { service } = makeService(state);

    const result = await service.evaluate(params({ sessionCapabilities: [] }));

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NOT_IN_SESSION");
  });

  it("过期 grant → GRANT_EXPIRED", async () => {
    const state = baseState();
    state.grants[0].expiryAt = new Date("2020-01-01T00:00:00.000Z");
    const { service } = makeService(state);

    const result = await service.evaluate(params());

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("GRANT_EXPIRED");
  });

  it("system:schedule：本轮 fail-closed NO_GRANT，details 登记切片 3b 待接入", async () => {
    const state = baseState();
    const { service } = makeService(state);

    const result = await service.evaluate(
      params({ subject: "system:schedule", threadId: null }),
    );

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NO_GRANT");
    expect(result.details.reasonDetail).toBe(
      "SYSTEM_PRINCIPAL_PENDING_SLICE_3B",
    );
    expect(state.auditRows[0]).toMatchObject({
      principalId: "system:schedule",
      decision: "deny",
      reasonCode: "NO_GRANT",
    });
  });

  it("非法 subject（API-Key 文本等）→ MISSING_IDENTITY，不落匿名审计", async () => {
    const state = baseState();
    const { service, auditActionRepo } = makeService(state);

    const result = await service.evaluate(
      params({ subject: "api-key:acf_xxx" }),
    );

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("MISSING_IDENTITY");
    expect(auditActionRepo.insert).not.toHaveBeenCalled();
  });

  it("thread 归属不符 → MISSING_IDENTITY（details 说明）", async () => {
    const state = baseState();
    state.threads = [{ id: "thr-1", employeeId: "emp-1", userId: 99 }];
    const { service } = makeService(state);

    const result = await service.evaluate(params());

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("MISSING_IDENTITY");
    expect(result.details.reasonDetail).toBe("THREAD_IDENTITY_MISMATCH");
  });

  it("thread S 生效：未显式传参时从 thread 读取 → allow + sessionSource=thread", async () => {
    const state = baseState();
    const { service } = makeService(state);

    const result = await service.evaluate(
      params({
        sessionCapabilities: undefined,
        sessionResourceScope: undefined,
      }),
    );

    expect(result.decision).toBe("allow");
    expect(result.details.sessionSource).toBe("thread");
    expect(result.details.sessionCapabilities).toEqual(["notify.send"]);
    expect(result.details.sessionResourceScope).toBe("project:42");
  });

  it("thread 已关闭：S 视为空 → NOT_IN_SESSION + sessionSource=thread", async () => {
    const state = baseState();
    state.threads[0].status = "closed";
    const { service } = makeService(state);

    const result = await service.evaluate(
      params({
        sessionCapabilities: undefined,
        sessionResourceScope: undefined,
      }),
    );

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NOT_IN_SESSION");
    expect(result.details.sessionSource).toBe("thread");
    expect(result.details.sessionCapabilities).toEqual([]);
  });

  it("显式 params.sessionCapabilities 优先于已关闭 thread → allow + sessionSource=params", async () => {
    const state = baseState();
    state.threads[0].status = "closed";
    const { service } = makeService(state);

    const result = await service.evaluate(params());

    expect(result.decision).toBe("allow");
    expect(result.details.sessionSource).toBe("params");
  });

  it("thread 资源区间生效：thread='project:7' 请求 project:42 → SCOPE_OUT_OF_SESSION_RANGE", async () => {
    const state = baseState();
    state.threads[0].sessionResourceScope = "project:7";
    const { service } = makeService(state);

    const result = await service.evaluate(
      params({
        sessionCapabilities: undefined,
        sessionResourceScope: undefined,
      }),
    );

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("SCOPE_OUT_OF_SESSION_RANGE");
    expect(result.details.sessionSource).toBe("thread");
  });

  it("thread 不存在 → MISSING_IDENTITY + sessionSource=empty", async () => {
    const state = baseState();
    state.threads = [];
    const { service } = makeService(state);

    const result = await service.evaluate(
      params({
        threadId: "thr-missing",
        sessionCapabilities: undefined,
        sessionResourceScope: undefined,
      }),
    );

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("MISSING_IDENTITY");
    expect(result.details.reasonDetail).toBe("THREAD_IDENTITY_MISMATCH");
    expect(result.details.sessionSource).toBe("empty");
  });

  it("node 缺失 → NODE_OWNER_MISMATCH，审计 node_id 置空避免 FK 失败", async () => {
    const state = baseState();
    state.nodes = [];
    const { service } = makeService(state);

    const result = await service.evaluate(params());

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NODE_OWNER_MISMATCH");
    expect(result.details.reasonDetail).toBe("NODE_NOT_FOUND");
    expect(state.auditRows[0].nodeId).toBeNull();
  });

  it("audit_action 写入失败：best-effort warn，不阻断求值返回", async () => {
    const state = baseState();
    state.auditFails = true;
    const { service } = makeService(state);

    const result = await service.evaluate(params({ args: {} }));

    expect(result.decision).toBe("allow");
  });

  it("员工不存在 → EMPLOYEE_NOT_ACTIVE，且无 audit_action 行（FK 不可能满足）", async () => {
    const state = baseState();
    state.employees = [];
    const { service, auditActionRepo } = makeService(state);

    const result = await service.evaluate(
      params({ employeeId: "emp-missing", threadId: null, nodeId: null }),
    );

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("EMPLOYEE_NOT_ACTIVE");
    expect(auditActionRepo.insert).not.toHaveBeenCalled();
  });
});

describe("EmployeeEvaluationService.evaluateSystemEmployeeRun（Phase 1 3b-2 过渡语义）", () => {
  function run(
    service: EmployeeEvaluationService,
    overrides: Record<string, unknown> = {},
  ) {
    return service.evaluateSystemEmployeeRun({
      employeeId: "emp-1",
      projectId: null,
      capabilityKey: "notify.send",
      ...overrides,
    } as any);
  }

  it("E 含 notify.send → allow，写 audit_action（principal=system:schedule，argsHash 64 位）", async () => {
    const state = baseState();
    const { service, auditActionRepo } = makeService(state);
    const args = {
      title: "巡检日报",
      content: "今日无异常",
      nested: { b: 2, a: 1 },
    };

    const result = await run(service, { args });

    expect(result.decision).toBe("allow");
    expect(result.reasonCode).toBeNull();
    // 隐式 grant = E、S = E ⇒ effective = E（不再被 user grant 收窄）。
    expect(result.effectiveCapabilities).toEqual([
      "notify.send",
      "file.read",
      "crm.query",
    ]);
    expect(result.details.sessionResourceScope).toBe("global");
    expect(result.details.grantScope).toEqual({});
    expect(auditActionRepo.insert).toHaveBeenCalledTimes(1);
    const row = state.auditRows[0];
    expect(row).toMatchObject({
      employeeId: "emp-1",
      principalId: "system:schedule",
      capabilityId: "notify.send",
      nodeId: null,
      threadId: null,
      decision: "allow",
      reasonCode: null,
      resultStatus: null,
      approvalId: null,
    });
    expect(row.argsHash).toBe(sha256OfArgs(args));
    expect(row.argsHash).toHaveLength(64);
    // 审计只存摘要，不出现 args 原值片段。
    expect(JSON.stringify(row)).not.toContain("今日无异常");
  });

  it("E 不含 notify.send → deny NOT_IN_EMPLOYEE，审计落 deny", async () => {
    const state = baseState();
    state.versions[0].capabilitySet = ["file.read", "crm.query"];
    const { service } = makeService(state);

    const result = await run(service);

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NOT_IN_EMPLOYEE");
    expect(state.auditRows[0]).toMatchObject({
      principalId: "system:schedule",
      capabilityId: "notify.send",
      decision: "deny",
      reasonCode: "NOT_IN_EMPLOYEE",
    });
  });

  it("employee 不存在 → deny EMPLOYEE_NOT_ACTIVE，skip 审计（无合法 FK 目标）", async () => {
    const state = baseState();
    state.employees = [];
    const { service, auditActionRepo } = makeService(state);

    const result = await run(service, { employeeId: "emp-missing" });

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("EMPLOYEE_NOT_ACTIVE");
    expect(auditActionRepo.insert).not.toHaveBeenCalled();
  });

  it("employee 非 published / 无当前版本 → EMPLOYEE_NOT_ACTIVE", async () => {
    const state = baseState();
    state.employees[0].status = "draft";
    const { service } = makeService(state);
    expect((await run(service)).reasonCode).toBe("EMPLOYEE_NOT_ACTIVE");

    const state2 = baseState();
    state2.versions = [];
    const svc2 = makeService(state2).service;
    expect((await run(svc2)).reasonCode).toBe("EMPLOYEE_NOT_ACTIVE");
  });

  it("projectId 非空：grant scope 与 session scope 都收窄到 project:<id>，仍 allow", async () => {
    const state = baseState();
    const { service } = makeService(state);

    const result = await run(service, { projectId: "proj-42" });

    expect(result.decision).toBe("allow");
    expect(result.details.sessionResourceScope).toBe("project:proj-42");
    expect(result.details.resourceScope).toBe("project:proj-42");
    expect(result.details.grantScope).toEqual({ projects: ["proj-42"] });
    expect(result.details.sessionCapabilities).toEqual([
      "notify.send",
      "file.read",
      "crm.query",
    ]);
    expect(state.auditRows[0].argsHash).toHaveLength(64);
  });

  it("audit_action 写入失败：best-effort warn，不阻断 allow 返回", async () => {
    const state = baseState();
    state.auditFails = true;
    const { service } = makeService(state);

    const result = await run(service, { args: {} });

    expect(result.decision).toBe("allow");
  });
});

describe("parseSubjectPrincipal", () => {
  it("user:<id> 解析为 integer；非法/系统主体按预期分类", () => {
    expect(parseSubjectPrincipal("user:12")).toEqual({
      kind: "user",
      userId: 12,
    });
    expect(parseSubjectPrincipal(" system:schedule ")).toEqual({
      kind: "system",
      principal: "system:schedule",
    });
    expect(parseSubjectPrincipal("user:0")).toEqual({ kind: "invalid" });
    expect(parseSubjectPrincipal("user:abc")).toEqual({ kind: "invalid" });
    expect(parseSubjectPrincipal("")).toEqual({ kind: "invalid" });
    expect(parseSubjectPrincipal(null)).toEqual({ kind: "invalid" });
  });
});
