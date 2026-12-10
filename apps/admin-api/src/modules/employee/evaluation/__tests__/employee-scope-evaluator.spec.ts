import {
  EmployeeScopeEvaluatorInput,
  evaluateEmployeeScope,
  isWithinGrantScope,
  isWithinSessionScope,
  parseResourceScope,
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
