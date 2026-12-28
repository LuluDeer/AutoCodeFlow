import {
  EmployeeQuotaRules,
  EmployeeQuotaUsage,
} from "../../employee-quota.util";
import {
  EmployeeScopeEvaluatorInput,
  EmployeeScopeQuotaLayer,
  evaluateEmployeeScope,
  isWithinGrantScope,
  isWithinSessionScope,
  parseResourceScope,
  resolveQuotaLayerViolation,
} from "../employee-scope-evaluator";

/**
 * 数字员工 Phase 1 切片 3a：纯函数求值矩阵（ADR-047 §3.6 全流程 + 反例）。
 *
 * 覆盖：身份缺失、员工未发布、无 grant / 过期 / 越岗子集、E/G/S 三层能力交集、
 * 四层策略 any-deny / 空集 ask、资源 scope 三形态与越界、node 归属、空 scopeJson 语义。
 */
function fixture(
  overrides: Partial<EmployeeScopeEvaluatorInput> = {},
): EmployeeScopeEvaluatorInput {
  const base: EmployeeScopeEvaluatorInput = {
    identity: {
      actorEmployeeId: "emp-7",
      subjectPrincipal: "user:12",
      threadId: "thr-9",
      nodeId: "node-3",
    },
    employee: {
      status: "published",
      currentVersion: {
        capabilitySet: ["notify.send", "file.read", "crm.query"],
      },
    },
    grant: {
      status: "active",
      capabilitySubset: ["notify.send", "file.read"],
      scopeJson: { projects: ["42"] },
      expiryAt: null,
    },
    sessionCapabilities: ["notify.send"],
    sessionResourceScope: "project:42",
    policyLayers: {
      managed: "allow",
      employee: "allow",
      grant: "allow",
      session: "allow",
    },
    request: { capabilityKey: "notify.send", resourceScope: "global" },
    node: { capabilityProfile: "personal", ownerUserId: 12 },
    principalUserId: 12,
    now: new Date("2026-12-09T00:00:00.000Z"),
  };
  return { ...base, ...overrides };
}

describe("evaluateEmployeeScope（ADR-047 §3 求值核心）", () => {
  it("ADR §3.6 例子：E∩G∩S={notify.send}，G scope 只到 project:42，请求 global → SCOPE_OUT_OF_GRANT_RANGE", () => {
    const result = evaluateEmployeeScope(fixture());

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("SCOPE_OUT_OF_GRANT_RANGE");
    expect(result.effectiveCapabilities).toEqual(["notify.send"]);
    expect(result.details.effectiveCapabilities).toEqual(["notify.send"]);
  });

  it("crm.query 在 E 不在 G → NOT_IN_GRANT", () => {
    const result = evaluateEmployeeScope(
      fixture({
        request: { capabilityKey: "crm.query", resourceScope: "project:42" },
      }),
    );
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NOT_IN_GRANT");
  });

  it("file.read 在 E∩G 但不在 S → NOT_IN_SESSION", () => {
    const result = evaluateEmployeeScope(
      fixture({
        request: { capabilityKey: "file.read", resourceScope: "project:42" },
      }),
    );
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NOT_IN_SESSION");
  });

  it("能力不在 E（岗位外能力）→ NOT_IN_EMPLOYEE", () => {
    const result = evaluateEmployeeScope(
      fixture({
        request: { capabilityKey: "admin.delete", resourceScope: "project:42" },
      }),
    );
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NOT_IN_EMPLOYEE");
  });

  it("无 grant 行 → NO_GRANT（不进入求交）", () => {
    const result = evaluateEmployeeScope(fixture({ grant: null }));
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NO_GRANT");
    expect(result.effectiveCapabilities).toEqual([]);
  });

  it("revoked grant → NO_GRANT", () => {
    const result = evaluateEmployeeScope(
      fixture({
        grant: {
          status: "revoked",
          capabilitySubset: ["notify.send"],
          scopeJson: {},
        },
      }),
    );
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NO_GRANT");
  });

  it("过期 grant → GRANT_EXPIRED（now 显式注入）", () => {
    const result = evaluateEmployeeScope(
      fixture({
        grant: {
          status: "active",
          capabilitySubset: ["notify.send"],
          scopeJson: {},
          expiryAt: new Date("2026-12-08T23:59:59.000Z"),
        },
      }),
    );
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("GRANT_EXPIRED");
  });

  it("grant 子集含岗位外能力（发布收窄后旧 grant）→ NOT_IN_EMPLOYEE fail-closed", () => {
    const result = evaluateEmployeeScope(
      fixture({
        grant: {
          status: "active",
          capabilitySubset: ["notify.send", "admin.delete"],
          scopeJson: {},
        },
      }),
    );
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NOT_IN_EMPLOYEE");
  });

  it("空 grant 子集 = G=E（不额外收窄）；空 scopeJson = 不额外限制 → allow", () => {
    const result = evaluateEmployeeScope(
      fixture({
        grant: {
          status: "active",
          capabilitySubset: [],
          scopeJson: {},
          expiryAt: null,
        },
        sessionCapabilities: ["file.read"],
        sessionResourceScope: "global",
        request: { capabilityKey: "file.read", resourceScope: "global" },
      }),
    );
    expect(result.decision).toBe("allow");
    expect(result.reasonCode).toBeNull();
    expect(result.effectiveCapabilities).toEqual(["file.read"]);
  });

  it("managed deny：无论下层如何 → MANAGED_DENY", () => {
    const result = evaluateEmployeeScope(
      fixture({
        policyLayers: {
          managed: "deny",
          employee: "allow",
          grant: "allow",
          session: "allow",
        },
        request: { capabilityKey: "notify.send", resourceScope: "project:42" },
      }),
    );
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("MANAGED_DENY");
  });

  it("非 managed 层 deny → POLICY_DENY", () => {
    const result = evaluateEmployeeScope(
      fixture({
        policyLayers: {
          managed: "allow",
          employee: "deny",
          grant: "allow",
          session: "allow",
        },
        request: { capabilityKey: "notify.send", resourceScope: "project:42" },
      }),
    );
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("POLICY_DENY");
  });

  it("策略集为空（未提供任何层）→ ask fail-closed（ASK_PENDING_APPROVAL）", () => {
    const result = evaluateEmployeeScope(
      fixture({
        policyLayers: undefined,
        request: { capabilityKey: "notify.send", resourceScope: "project:42" },
      }),
    );
    expect(result.decision).toBe("ask");
    expect(result.reasonCode).toBe("ASK_PENDING_APPROVAL");
    expect(result.details.policyDecision).toBe("ask");
  });

  it("资源 project:42 命中 G 与 S → allow", () => {
    const result = evaluateEmployeeScope(
      fixture({
        request: { capabilityKey: "notify.send", resourceScope: "project:42" },
      }),
    );
    expect(result.decision).toBe("allow");
    expect(result.reasonCode).toBeNull();
    expect(result.effectiveCapabilities).toEqual(["notify.send"]);
  });

  it("G 命中但 S 区间不含请求 project → SCOPE_OUT_OF_SESSION_RANGE", () => {
    const result = evaluateEmployeeScope(
      fixture({
        grant: {
          status: "active",
          capabilitySubset: ["notify.send"],
          scopeJson: { projects: ["42", "43"] },
        },
        sessionResourceScope: "project:42",
        request: { capabilityKey: "notify.send", resourceScope: "project:43" },
      }),
    );
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("SCOPE_OUT_OF_SESSION_RANGE");
  });

  it("resource:<type>:<id> 命中 grant.resources → allow", () => {
    const result = evaluateEmployeeScope(
      fixture({
        grant: {
          status: "active",
          capabilitySubset: ["notify.send"],
          scopeJson: { resources: ["file:report-1"] },
        },
        sessionResourceScope: "resource:file:report-1",
        request: {
          capabilityKey: "notify.send",
          resourceScope: "resource:file:report-1",
        },
      }),
    );
    expect(result.decision).toBe("allow");
  });

  it("未知资源 scope 格式 → SCOPE_OUT_OF_GRANT_RANGE（fail-closed）", () => {
    const result = evaluateEmployeeScope(
      fixture({
        grant: {
          status: "active",
          capabilitySubset: ["notify.send"],
          scopeJson: {},
        },
        sessionResourceScope: "global",
        request: { capabilityKey: "notify.send", resourceScope: "team:42" },
      }),
    );
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("SCOPE_OUT_OF_GRANT_RANGE");
    expect(result.details.reasonDetail).toBe("UNKNOWN_RESOURCE_SCOPE");
  });

  it("personal 节点 owner ≠ principal → NODE_OWNER_MISMATCH", () => {
    const result = evaluateEmployeeScope(
      fixture({
        node: { capabilityProfile: "personal", ownerUserId: 99 },
        request: { capabilityKey: "notify.send", resourceScope: "project:42" },
      }),
    );
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NODE_OWNER_MISMATCH");
  });

  it("nodeId 有值但 node 缺失 → NODE_OWNER_MISMATCH（details 说明 NODE_NOT_FOUND）", () => {
    const result = evaluateEmployeeScope(
      fixture({
        node: null,
        request: { capabilityKey: "notify.send", resourceScope: "project:42" },
      }),
    );
    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("NODE_OWNER_MISMATCH");
    expect(result.details.reasonDetail).toBe("NODE_NOT_FOUND");
  });

  it("shared 节点不校验单人归属 → allow", () => {
    const result = evaluateEmployeeScope(
      fixture({
        node: { capabilityProfile: "shared", ownerUserId: null },
        request: { capabilityKey: "notify.send", resourceScope: "project:42" },
      }),
    );
    expect(result.decision).toBe("allow");
  });

  it("缺 actor 或 subject → MISSING_IDENTITY", () => {
    expect(
      evaluateEmployeeScope(
        fixture({ identity: { subjectPrincipal: "user:12" } }),
      ).reasonCode,
    ).toBe("MISSING_IDENTITY");
    expect(
      evaluateEmployeeScope(fixture({ identity: { actorEmployeeId: "emp-7" } }))
        .reasonCode,
    ).toBe("MISSING_IDENTITY");
  });

  it("员工非 published / 无当前版本 → EMPLOYEE_NOT_ACTIVE", () => {
    expect(
      evaluateEmployeeScope(fixture({ employee: { status: "archived" } }))
        .reasonCode,
    ).toBe("EMPLOYEE_NOT_ACTIVE");
    expect(
      evaluateEmployeeScope(
        fixture({ employee: { status: "published", currentVersion: null } }),
      ).reasonCode,
    ).toBe("EMPLOYEE_NOT_ACTIVE");
  });
});

describe("资源 scope 纯函数", () => {
  it("parseResourceScope：三种合法形态 + 非法输入", () => {
    expect(parseResourceScope("global")).toEqual({ kind: "global" });
    expect(parseResourceScope("project:42")).toEqual({
      kind: "project",
      projectId: "42",
    });
    expect(parseResourceScope("resource:file:report-1")).toEqual({
      kind: "resource",
      resourceType: "file",
      resourceId: "report-1",
    });
    expect(parseResourceScope("")).toEqual({ kind: "invalid" });
    expect(parseResourceScope("project:")).toEqual({ kind: "invalid" });
    expect(parseResourceScope("resource:file")).toEqual({ kind: "invalid" });
    expect(parseResourceScope(42)).toEqual({ kind: "invalid" });
  });

  it("isWithinGrantScope：空 scope = 不限制；受限时 global 越界", () => {
    expect(isWithinGrantScope({}, parseResourceScope("global"))).toBe(true);
    expect(
      isWithinGrantScope({ projects: [] }, parseResourceScope("project:42")),
    ).toBe(true);
    expect(
      isWithinGrantScope(
        { projects: ["42"] },
        parseResourceScope("project:42"),
      ),
    ).toBe(true);
    expect(
      isWithinGrantScope(
        { projects: ["42"] },
        parseResourceScope("project:43"),
      ),
    ).toBe(false);
    expect(
      isWithinGrantScope({ projects: ["42"] }, parseResourceScope("global")),
    ).toBe(false);
    // 结构非法 fail-closed，不能退化成「不限制」。
    expect(
      isWithinGrantScope(
        { projects: "42" } as unknown as Record<string, unknown>,
        parseResourceScope("project:42"),
      ),
    ).toBe(false);
    expect(
      isWithinGrantScope(
        { resources: [42] } as unknown as Record<string, unknown>,
        parseResourceScope("resource:file:a"),
      ),
    ).toBe(false);
  });

  it("isWithinSessionScope：未声明 = 不限制；global 覆盖；project 只覆盖同 id", () => {
    expect(isWithinSessionScope(undefined, parseResourceScope("global"))).toBe(
      true,
    );
    expect(
      isWithinSessionScope("global", parseResourceScope("project:42")),
    ).toBe(true);
    expect(
      isWithinSessionScope("project:42", parseResourceScope("project:42")),
    ).toBe(true);
    expect(
      isWithinSessionScope("project:42", parseResourceScope("project:43")),
    ).toBe(false);
    expect(
      isWithinSessionScope(
        "resource:file:a",
        parseResourceScope("resource:file:b"),
      ),
    ).toBe(false);
  });
});

/**
 * W40-2（X-16）：Q 配额层判定矩阵（三层就近覆盖）。
 *
 * 覆盖：未配置 / 三层全空 = 行为逐字不变、node 覆盖 employee（不是取最小）、各层用
 * 自己的用量桶、更具体层清空某键 ⇒ 回落更宽层、越权 reason 优先于配额、ask 之前先判
 * 配额、取数失败只在 details 归因不改决策。
 */
function quotaLayer(
  scope: "user" | "employee" | "node",
  scopeId: string,
  rules: Partial<EmployeeQuotaRules> = {},
  usage: Partial<EmployeeQuotaUsage> = {},
): EmployeeScopeQuotaLayer {
  return {
    scope,
    scopeId,
    rules: { dailyRuns: null, monthlyRuns: null, maxActive: null, ...rules },
    usage: { today: 0, last30Days: 0, active: 0, ...usage },
  };
}

/** 已通过 7/8 授权检查的请求：默认 fixture 的 global 会先被 grant scope 拦下，测不到 Q 层。 */
function okFixture(
  overrides: Partial<EmployeeScopeEvaluatorInput> = {},
): EmployeeScopeEvaluatorInput {
  return fixture({
    request: { capabilityKey: "notify.send", resourceScope: "project:42" },
    ...overrides,
  });
}

describe("evaluateEmployeeScope：Q 配额层（node > employee > user 就近覆盖）", () => {
  it("未配置配额层 ⇒ allow，且 details 不新增任何配额键（老路径逐字不变）", () => {
    const result = evaluateEmployeeScope(okFixture());

    expect(result.decision).toBe("allow");
    expect(result.reasonCode).toBeNull();
    expect(result.details.quotaScope).toBeUndefined();
    expect("quotaLookupFailed" in result.details).toBe(false);
  });

  it("三层都有行但三键全空 ⇒ 不限（allow）", () => {
    const result = evaluateEmployeeScope(
      okFixture({
        quotaLayers: [
          quotaLayer("user", "12"),
          quotaLayer("employee", "emp-7"),
          quotaLayer("node", "node-3"),
        ],
      }),
    );

    expect(result.decision).toBe("allow");
    expect(result.details.quotaScope).toBeUndefined();
  });

  it("node 覆盖 employee：employee 已超限但 node 放宽 ⇒ allow（就近覆盖，不是取最小）", () => {
    const result = evaluateEmployeeScope(
      okFixture({
        quotaLayers: [
          quotaLayer("employee", "emp-7", { dailyRuns: 1 }, { today: 5 }),
          quotaLayer("node", "node-3", { dailyRuns: 10 }, { today: 3 }),
        ],
      }),
    );

    expect(result.decision).toBe("allow");
  });

  it("employee 层超限（node 未配该键）⇒ deny QUOTA_LAYER_EXCEEDED 且带层归属", () => {
    const result = evaluateEmployeeScope(
      okFixture({
        quotaLayers: [
          quotaLayer("employee", "emp-7", { dailyRuns: 5 }, { today: 5 }),
        ],
      }),
    );

    expect(result.decision).toBe("deny");
    expect(result.reasonCode).toBe("QUOTA_LAYER_EXCEEDED");
    // deny 仍回传 E∩G∩S：调用侧要能看见「本来有这些能力，被配额挡住」。
    expect(result.effectiveCapabilities).toEqual(["notify.send"]);
    expect(result.details.quotaScope).toBe("employee");
    expect(result.details.quotaScopeId).toBe("emp-7");
    expect(result.details.quotaRule).toBe("dailyRuns");
    expect(result.details.quotaUsed).toBe(5);
    expect(result.details.quotaLimit).toBe(5);
    expect(result.details.quotaResetsAt).toBe("2026-12-10T00:00:00.000Z");
  });

  it("node 超限用 node 自己的用量桶（不套 user 的用量）", () => {
    const result = evaluateEmployeeScope(
      okFixture({
        quotaLayers: [
          quotaLayer("user", "12", { dailyRuns: 100 }, { today: 0 }),
          quotaLayer("node", "node-3", { dailyRuns: 2 }, { today: 2 }),
        ],
      }),
    );

    expect(result.reasonCode).toBe("QUOTA_LAYER_EXCEEDED");
    expect(result.details.quotaScope).toBe("node");
    expect(result.details.quotaScopeId).toBe("node-3");
    expect(result.details.quotaRule).toBe("dailyRuns");
    expect(result.details.quotaUsed).toBe(2);
    expect(result.details.quotaLimit).toBe(2);
  });

  it("不同键归属不同层：只有 user 层越限 ⇒ 归因 user", () => {
    const result = evaluateEmployeeScope(
      okFixture({
        quotaLayers: [
          quotaLayer("user", "12", { maxActive: 1 }, { active: 3 }),
          quotaLayer("node", "node-3", { dailyRuns: 2 }, { today: 0 }),
        ],
      }),
    );

    expect(result.reasonCode).toBe("QUOTA_LAYER_EXCEEDED");
    expect(result.details.quotaScope).toBe("user");
    expect(result.details.quotaRule).toBe("maxActive");
  });

  it("更具体层未配某键（null）= 该层不覆盖 ⇒ 回落更宽层", () => {
    const result = evaluateEmployeeScope(
      okFixture({
        quotaLayers: [
          quotaLayer("employee", "emp-7", { dailyRuns: 4 }, { today: 4 }),
          quotaLayer("node", "node-3", {}, { today: 0 }),
        ],
      }),
    );

    expect(result.reasonCode).toBe("QUOTA_LAYER_EXCEEDED");
    expect(result.details.quotaScope).toBe("employee");
  });

  it("越权优先：无 grant 时是 NO_GRANT，不是 QUOTA_LAYER_EXCEEDED", () => {
    const result = evaluateEmployeeScope(
      okFixture({
        grant: null,
        quotaLayers: [
          quotaLayer("node", "node-3", { dailyRuns: 1 }, { today: 9 }),
        ],
      }),
    );

    expect(result.reasonCode).toBe("NO_GRANT");
  });

  it("ask 之前先判配额：已超限不再弹二次确认", () => {
    const okRequest = {
      capabilityKey: "notify.send",
      resourceScope: "project:42",
    };
    const askLayers = {
      managed: "allow" as const,
      employee: "ask" as const,
      grant: "allow" as const,
      session: "allow" as const,
    };

    const askOnly = evaluateEmployeeScope(
      okFixture({ request: okRequest, policyLayers: askLayers }),
    );
    expect(askOnly.reasonCode).toBe("ASK_PENDING_APPROVAL");

    const overQuota = evaluateEmployeeScope(
      okFixture({
        request: okRequest,
        policyLayers: askLayers,
        quotaLayers: [
          quotaLayer("employee", "emp-7", { dailyRuns: 1 }, { today: 1 }),
        ],
      }),
    );
    expect(overQuota.decision).toBe("deny");
    expect(overQuota.reasonCode).toBe("QUOTA_LAYER_EXCEEDED");
  });

  it("取数失败（quotaLookupFailed）= fail-open：决策不变，details 留痕", () => {
    const result = evaluateEmployeeScope(
      okFixture({ quotaLayers: [], quotaLookupFailed: true }),
    );

    expect(result.decision).toBe("allow");
    expect(result.details.quotaLookupFailed).toBe(true);
  });

  it("resolveQuotaLayerViolation：同层多规则越限取剩余比例最小者", () => {
    const violation = resolveQuotaLayerViolation(
      [
        quotaLayer(
          "employee",
          "emp-7",
          { dailyRuns: 5, maxActive: 4 },
          { today: 5, active: 8 },
        ),
      ],
      new Date("2026-12-09T00:00:00.000Z"),
    );

    expect(violation).toMatchObject({
      scope: "employee",
      scopeId: "emp-7",
      rule: "maxActive",
      used: 8,
      limit: 4,
      resetsAt: null,
    });
  });

  it("resolveQuotaLayerViolation：零层 / 零规则 ⇒ null", () => {
    expect(resolveQuotaLayerViolation([])).toBeNull();
    expect(resolveQuotaLayerViolation([quotaLayer("user", "12")])).toBeNull();
  });
});
