/**
 * Wave 59 切片 A5：子 Agent 单调减权守卫单测（内存替身，不连 PG/Redis）。
 *
 * 覆盖：
 *  - 工具集：父会话白名单外的工具（超集）被拒；合法子集放行；
 *  - 作用域：新增键 / 新增资源项 / unrestricted 放大被拒；子集放行；
 *  - 审批策略：defaultMode 放宽、去掉 deny/ask、显式 allow 覆盖默认被拒；收紧放行；
 *  - 会话级工具权限规则：去掉 ask/deny、新增 allow 被拒；
 *  - spawn 集成：越权在 sessions.create 之前 fail-closed（不建子会话、不投递首条指令，
 *    结构化拒绝原因带 reasonCodes），合法子集正常创建并继承父会话安全上下文。
 */
import { ErrorCode } from "../../../../common/errors/error-codes";
import { UserRole } from "../../../users/entities/user.entity";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { AgentSubagentService } from "../agent-subagent.service";
import {
  effectiveToolsForChild,
  findApprovalPolicyRelaxations,
  findChildAgentMonotonicViolations,
  findScopeWideningIssues,
  findToolPermissionRuleRelaxations,
} from "../child-agent-monotonic.guard";
import {
  ALL_AGENT_TOOL_SPECS,
  toolsForSessionKind,
} from "../../tools/tool-registry";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { AgentEventStreamService } from "../../runtime/agent-event-stream.service";
import type { AgentSession } from "../../entities/agent-session.entity";

const OWNER = {
  id: 11,
  username: "u1",
  email: "u1@example.test",
  role: UserRole.USER,
  isActive: true,
} as AuthUser;

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    status: "pending",
    kind: "chat",
    title: "parent",
    parentSessionId: null,
    createdBy: "user:11",
    contextJson: null,
    budgetJson: {
      maxSteps: 20,
      maxTokens: 120_000,
      wallClockMs: 600_000,
      maxToolCalls: 40,
    },
    scopeJson: { tasks: [], applications: [] },
    totalSteps: 0,
    totalToolCalls: 0,
    totalTokensIn: 0,
    totalTokensOut: 0,
    waitingFor: null,
    subagentTimeoutAt: null,
    summary: null,
    createdAt: new Date(),
    ...overrides,
  } as AgentSession;
}

function buildSvc(
  sessions: Record<string, unknown>,
  stream: Record<string, unknown>,
) {
  const withDefaults = {
    findChildren: jest.fn(async () => []),
    ...sessions,
  };
  return new AgentSubagentService(
    withDefaults as unknown as AgentSessionService,
    stream as unknown as AgentEventStreamService,
  );
}

function spawnHarness(parent: AgentSession) {
  const child = makeSession({
    id: "22222222-2222-4111-8222-222222222222",
    parentSessionId: parent.id,
    kind: parent.kind,
  });
  const sessions = {
    requireById: jest.fn(async () => parent),
    findById: jest.fn(async () => null),
    findChildren: jest.fn(async () => []),
    create: jest.fn(async (_input: Record<string, unknown>) => child),
  };
  const stream = {
    sendMessageAndResume: jest.fn(async () => ({
      sessionId: child.id,
      status: "pending",
      stepSeq: 1,
      action: "enqueued",
    })),
  };
  const svc = buildSvc(sessions, stream);
  return { svc, sessions, stream, child };
}

describe("child-agent-monotonic.guard · 纯函数", () => {
  it("工具集：父 chat 不限工具 → 子显式白名单是合法收窄；未给出则继承", () => {
    expect(effectiveToolsForChild("chat", ["list_tasks"])).toEqual([
      "list_tasks",
    ]);
    expect(effectiveToolsForChild("chat", undefined)).toBeNull();
    expect(
      findChildAgentMonotonicViolations({
        parent: { kind: "chat" },
        child: { toolAllowlist: ["list_tasks"] },
      }),
    ).toEqual([]);
  });

  it("工具集：父 ops_watch 只读 → 子白名单含非只读工具被拒；只读子集放行", () => {
    const readOnly = toolsForSessionKind("ops_watch") ?? [];
    expect(readOnly.length).toBeGreaterThan(0);
    const forbidden =
      ALL_AGENT_TOOL_SPECS.find((spec) => !readOnly.includes(spec.name))
        ?.name ?? "update_task";
    const superset = findChildAgentMonotonicViolations({
      parent: { kind: "ops_watch" },
      child: { toolAllowlist: [readOnly[0], forbidden] },
    });
    expect(superset.map((v) => v.code)).toEqual(["CHILD_TOOL_SUPERSET"]);
    expect(superset[0].detail).toContain(forbidden);

    expect(
      findChildAgentMonotonicViolations({
        parent: { kind: "ops_watch" },
        child: { toolAllowlist: readOnly.slice(0, 2) },
      }),
    ).toEqual([]);
  });

  it("作用域：新增资源项 / 新增键 / unrestricted 放大被拒；子集放行", () => {
    const parent = {
      applications: ["app-a", "app-b"],
      tasks: ["task-1"],
      projectId: "p1",
    };
    expect(
      findScopeWideningIssues(parent, {
        applications: ["app-a"],
        projectId: "p1",
      }),
    ).toEqual([]);
    expect(
      findScopeWideningIssues(parent, { applications: ["app-a", "app-c"] }),
    ).toEqual([expect.stringContaining("app-c")]);
    expect(
      findScopeWideningIssues(parent, {
        applications: ["app-a"],
        executors: ["e"],
      }),
    ).toEqual([expect.stringContaining("executors")]);
    expect(findScopeWideningIssues(parent, { unrestricted: true })).toEqual([
      expect.stringContaining("unrestricted"),
    ]);
    expect(findScopeWideningIssues(parent, { projectId: "p2" })).toEqual([
      expect.stringContaining("projectId"),
    ]);
    // 父会话不受限 → 子会话显式受限是收窄，允许。
    expect(
      findScopeWideningIssues({ unrestricted: true }, { applications: ["x"] }),
    ).toEqual([]);
  });

  it("审批策略：defaultMode ask → allow 被拒；ask → deny 放行", () => {
    expect(
      findApprovalPolicyRelaxations(
        { defaultMode: "ask" },
        { defaultMode: "allow" },
      ).length,
    ).toBeGreaterThan(0);
    expect(
      findApprovalPolicyRelaxations(
        { defaultMode: "ask" },
        { defaultMode: "deny" },
      ),
    ).toEqual([]);
    expect(
      findApprovalPolicyRelaxations({ defaultMode: "ask" }, {}).length,
    ).toBeGreaterThan(0);
  });

  it("审批策略：父 deny 某工具，子移除规则 / 改成 ask 被拒；父未命中，子显式 allow 被拒", () => {
    const parentDeny = {
      rules: [{ toolPattern: "delete_task", effect: "deny" }],
    };
    expect(
      findApprovalPolicyRelaxations(parentDeny, {}).length,
    ).toBeGreaterThan(0);
    expect(
      findApprovalPolicyRelaxations(parentDeny, {
        rules: [{ toolPattern: "delete_task", effect: "ask" }],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      findApprovalPolicyRelaxations(
        {},
        { rules: [{ toolPattern: "trigger_task", effect: "allow" }] },
      ).length,
    ).toBeGreaterThan(0);
    // 子收紧（加 deny）放行。
    expect(
      findApprovalPolicyRelaxations(
        {},
        { rules: [{ toolPattern: "trigger_task", effect: "deny" }] },
      ),
    ).toEqual([]);
  });

  it("会话级工具权限规则：去掉 ask / 新增 allow 被拒；等价或收紧放行", () => {
    const parentRules = [
      {
        toolPattern: "deploy_*",
        behavior: "ask",
        scopeType: "session",
        scopeId: "s",
      },
    ];
    expect(
      findToolPermissionRuleRelaxations(parentRules, []).length,
    ).toBeGreaterThan(0);
    expect(
      findToolPermissionRuleRelaxations(parentRules, [
        {
          toolPattern: "deploy_*",
          behavior: "allow",
          scopeType: "session",
          scopeId: "s",
        },
      ]).length,
    ).toBeGreaterThan(0);
    expect(findToolPermissionRuleRelaxations(parentRules, parentRules)).toEqual(
      [],
    );
    expect(
      findToolPermissionRuleRelaxations(parentRules, [
        {
          toolPattern: "deploy_*",
          behavior: "deny",
          scopeType: "session",
          scopeId: "s",
        },
      ]),
    ).toEqual([]);
  });
});

describe("AgentSubagentService.spawn · 单调减权接线", () => {
  it("合法子集：scope / 审批策略 / 工具白名单收窄放行，子会话继承父安全上下文", async () => {
    const parent = makeSession({
      kind: "chat",
      scopeJson: { applications: ["app-a"] },
      contextJson: {
        approvalPolicy: { defaultMode: "ask" },
        employeeId: "emp-1",
        versionId: "ver-1",
        toolPermissionRules: [
          {
            toolPattern: "deploy_*",
            behavior: "ask",
            scopeType: "session",
            scopeId: "p",
          },
        ],
      },
    });
    const { svc, sessions, stream } = spawnHarness(parent);

    await svc.spawn(
      parent.id,
      {
        task: "只读排查",
        scopeOverride: { applications: ["app-a"] },
        approvalPolicyOverride: { defaultMode: "deny" },
        toolAllowlist: ["list_tasks"],
      },
      OWNER,
    );

    expect(sessions.create).toHaveBeenCalledTimes(1);
    const payload = sessions.create.mock.calls[0][0] as Record<string, any>;
    expect(payload.scope).toEqual({ applications: ["app-a"] });
    expect(payload.context.approvalPolicy).toEqual({ defaultMode: "deny" });
    expect(payload.context.toolAllowlist).toEqual(["list_tasks"]);
    // 父会话安全上下文继承（避免「子会话丢失父审批策略 → 相对父被放宽」）。
    expect(payload.context.employeeId).toBe("emp-1");
    expect(payload.context.versionId).toBe("ver-1");
    expect(payload.context.toolPermissionRules).toEqual(
      parent.contextJson?.toolPermissionRules,
    );
    expect(stream.sendMessageAndResume).toHaveBeenCalledTimes(1);
  });

  it("超集工具：父 ops_watch 只读，子加非只读工具 → fail-closed，不建子会话不投递", async () => {
    const parent = makeSession({ kind: "ops_watch" });
    const readOnly = toolsForSessionKind("ops_watch") ?? [];
    const forbidden =
      ALL_AGENT_TOOL_SPECS.find((spec) => !readOnly.includes(spec.name))
        ?.name ?? "update_task";
    const { svc, sessions, stream } = spawnHarness(parent);

    await expect(
      svc.spawn(
        parent.id,
        { task: "t", toolAllowlist: [readOnly[0], forbidden] },
        OWNER,
      ),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.VALIDATION_FAILED,
      params: { reasonCodes: ["CHILD_TOOL_SUPERSET"] },
    });
    expect(sessions.create).not.toHaveBeenCalled();
    expect(stream.sendMessageAndResume).not.toHaveBeenCalled();
  });

  it("扩大 scope：子新增父作用域外的资源 → fail-closed", async () => {
    const parent = makeSession({
      scopeJson: { applications: ["app-a"] },
    });
    const { svc, sessions, stream } = spawnHarness(parent);
    await expect(
      svc.spawn(
        parent.id,
        { task: "t", scopeOverride: { applications: ["app-a", "app-b"] } },
        OWNER,
      ),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.VALIDATION_FAILED,
      params: { reasonCodes: ["CHILD_SCOPE_WIDENED"] },
    });
    expect(sessions.create).not.toHaveBeenCalled();
    expect(stream.sendMessageAndResume).not.toHaveBeenCalled();
  });

  it("放宽审批策略：父 defaultMode=ask，子改 allow → fail-closed", async () => {
    const parent = makeSession({
      contextJson: { approvalPolicy: { defaultMode: "ask" } },
    });
    const { svc, sessions } = spawnHarness(parent);
    await expect(
      svc.spawn(
        parent.id,
        { task: "t", approvalPolicyOverride: { defaultMode: "allow" } },
        OWNER,
      ),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.VALIDATION_FAILED,
      params: {
        reasonCodes: expect.arrayContaining(["CHILD_APPROVAL_POLICY_RELAXED"]),
      },
    });
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("放宽会话级工具权限规则：父 deploy_* = ask，子覆盖为空 → fail-closed", async () => {
    const parent = makeSession({
      contextJson: {
        toolPermissionRules: [
          {
            toolPattern: "deploy_*",
            behavior: "ask",
            scopeType: "session",
            scopeId: "p",
          },
        ],
      },
    });
    const { svc, sessions } = spawnHarness(parent);
    await expect(
      svc.spawn(
        parent.id,
        { task: "t", toolPermissionRulesOverride: [] },
        OWNER,
      ),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.VALIDATION_FAILED,
      params: {
        reasonCodes: expect.arrayContaining(["CHILD_TOOL_PERMISSION_RELAXED"]),
      },
    });
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("继承父会话 contextJson 的审批策略（无覆盖时不放宽）", async () => {
    const parent = makeSession({
      contextJson: {
        approvalPolicy: { defaultMode: "ask" },
        employeeId: "emp-9",
      },
      scopeJson: { applications: ["app-a"] },
    });
    const { svc, sessions } = spawnHarness(parent);
    await svc.spawn(parent.id, { task: "t" }, OWNER);
    const payload = sessions.create.mock.calls[0][0] as Record<string, any>;
    expect(payload.scope).toEqual({ applications: ["app-a"] });
    expect(payload.context.approvalPolicy).toEqual({ defaultMode: "ask" });
    expect(payload.context.employeeId).toBe("emp-9");
  });
});
