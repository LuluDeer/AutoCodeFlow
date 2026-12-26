import type { ConfigService } from "@nestjs/config";

import type { AgentSession } from "../../entities/agent-session.entity";
import { computeApprovalPolicyFingerprint } from "../../runtime/agent-approvals.service";
import { AgentToolPermissionService } from "../../tool-permission/agent-tool-permission.service";
import type { AgentToolPermissionRule } from "../../tool-permission/entities/agent-tool-permission-rule.entity";
import { ToolExecutorService } from "../../tools/tool-executor.service";
import { AgentBoundaryService } from "../agent-boundary.service";
import { evaluateEmployeeApprovalPolicy } from "../employee-approval-policy.util";
import {
  TOOL_POLICY_AUDIT_RESOURCE,
  TOOL_POLICY_ERROR_AUDIT_ACTION,
  TOOL_POLICY_HIT_AUDIT_ACTION,
  ToolPolicyGateCollaborator,
} from "../tool-policy-gate.collaborator";

const TASK_ID = "00000000-0000-4000-8000-000000000001";
const EMP_ID = "11111111-1111-4111-8111-111111111111";
const VER_ID = "22222222-2222-4222-8222-222222222222";
const SESS_ID = "33333333-3333-4333-8333-333333333333";

function makeSession(patch: Partial<AgentSession> = {}): AgentSession {
  return {
    id: SESS_ID,
    kind: "chat",
    status: "running",
    createdBy: "user:admin",
    scopeJson: { unrestricted: true },
    contextJson: {},
    ...patch,
  } as unknown as AgentSession;
}

function makeBoundary(configValues: Record<string, unknown> = {}) {
  const config = {
    get: jest.fn((key: string) => configValues[key]),
  } as unknown as ConfigService;
  return new AgentBoundaryService(config);
}

function makeRuleRepo(rows: Partial<AgentToolPermissionRule>[] = []) {
  const fullRows = rows.map(
    (r, idx) =>
      ({
        id: r.id ?? `rule-${idx + 1}`,
        scopeType: r.scopeType ?? "global",
        scopeId: r.scopeId ?? null,
        toolPattern: r.toolPattern ?? "*",
        ruleContent: r.ruleContent ?? null,
        behavior: r.behavior ?? "allow",
        priority: r.priority ?? 0,
        enabled: r.enabled ?? true,
        createdBy: null,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      }) as AgentToolPermissionRule,
  );
  return {
    find: jest.fn(async ({ where }: { where?: { enabled?: boolean } } = {}) =>
      where?.enabled === true
        ? fullRows.filter((row) => row.enabled)
        : fullRows,
    ),
  };
}

describe("evaluateEmployeeApprovalPolicy（EmployeeVersion.approvalPolicy 三态）", () => {
  it("空对象 {} / null / undefined 零副作用（matched=false, effect=null）", () => {
    for (const empty of [{}, null, undefined]) {
      const res = evaluateEmployeeApprovalPolicy(empty, {
        toolName: "trigger_task",
        toolTier: "write",
      });
      expect(res.matched).toBe(false);
      expect(res.effect).toBeNull();
    }
  });

  it("支持精确工具名 > 通配模式 > 工具组 > defaultMode，同级冲突 deny > ask > allow", () => {
    const policy = {
      defaultMode: "ask",
      groups: { write: "ask", read: "allow" },
      tools: {
        "trigger_*": "deny",
        trigger_task: "allow",
      },
    };
    expect(
      evaluateEmployeeApprovalPolicy(policy, {
        toolName: "trigger_task",
        toolTier: "write",
      }),
    ).toMatchObject({
      matched: true,
      effect: "allow",
      matchedKey: "trigger_task",
    });

    expect(
      evaluateEmployeeApprovalPolicy(policy, {
        toolName: "trigger_other",
        toolTier: "write",
      }),
    ).toMatchObject({ matched: true, effect: "deny", matchedKey: "trigger_*" });

    expect(
      evaluateEmployeeApprovalPolicy(policy, {
        toolName: "get_task",
        toolTier: "read",
      }),
    ).toMatchObject({ matched: true, effect: "allow", source: "groups" });

    expect(
      evaluateEmployeeApprovalPolicy(
        { defaultMode: "deny" },
        { toolName: "list_tasks", toolTier: "read" },
      ),
    ).toMatchObject({ matched: true, effect: "deny", source: "defaultMode" });

    expect(
      evaluateEmployeeApprovalPolicy(
        { deny: ["deploy_*"], allow: ["deploy_*"] },
        { toolName: "deploy_application", toolTier: "dangerous" },
      ),
    ).toMatchObject({ matched: true, effect: "deny" });
  });
});

describe("ToolPolicyGateCollaborator · 优先级与安全红线", () => {
  it("硬边界不可绕过：hardDisabled / out_of_scope / invalid_params / 自动化代码源 即使配置全局 allow 仍 DENY", async () => {
    const repo = makeRuleRepo([
      {
        id: "allow-all",
        scopeType: "global",
        toolPattern: "*",
        behavior: "allow",
      },
    ]);
    const permSvc = new AgentToolPermissionService(repo as never);
    const gate = new ToolPolicyGateCollaborator(permSvc);
    const boundary = makeBoundary();

    // ② hardDisabled
    const hardDisabled = boundary.check(
      makeSession(),
      "approve_deployment",
      { deploymentId: "d-1" },
      0,
    );
    expect(
      await gate.apply({
        session: makeSession(),
        toolName: "approve_deployment",
        args: { deploymentId: "d-1" },
        boundaryVerdict: hardDisabled,
        approvedApprovalKey: null,
      }),
    ).toMatchObject({ kind: "DENY", reason: "hard_disabled" });

    // ③ invalid_params
    const badParams = boundary.check(
      makeSession(),
      "trigger_task",
      { taskId: "x; rm -rf /" },
      0,
    );
    expect(
      await gate.apply({
        session: makeSession(),
        toolName: "trigger_task",
        args: { taskId: "x; rm -rf /" },
        boundaryVerdict: badParams,
        approvedApprovalKey: null,
      }),
    ).toMatchObject({ kind: "DENY", reason: "invalid_params" });

    // ④ out_of_scope
    const outScope = boundary.check(
      makeSession({ scopeJson: { tasks: ["other-task"] } }),
      "trigger_task",
      { taskId: TASK_ID },
      0,
    );
    expect(
      await gate.apply({
        session: makeSession({ scopeJson: { tasks: ["other-task"] } }),
        toolName: "trigger_task",
        args: { taskId: TASK_ID },
        boundaryVerdict: outScope,
        approvedApprovalKey: null,
      }),
    ).toMatchObject({ kind: "DENY", reason: "out_of_scope" });
  });

  it("chat 可执行代码源闸（validateExecutableSource）不可被 allow 规则绕过，但可被 deny 收紧", async () => {
    const boundary = makeBoundary();
    const args = {
      template: "tpl-1",
      name: "demo",
      overrides: { glueSource: "console.log(1)" },
    };
    const session = makeSession({ kind: "chat" });
    const baseVerdict = boundary.check(
      session,
      "create_task_from_template",
      args,
      0,
    );
    expect(baseVerdict).toMatchObject({
      kind: "NEED_APPROVAL",
      approvalCause: "executable_source",
    });

    const allowGate = new ToolPolicyGateCollaborator(
      new AgentToolPermissionService(
        makeRuleRepo([
          {
            id: "allow-all",
            scopeType: "global",
            toolPattern: "*",
            behavior: "allow",
          },
        ]) as never,
      ),
    );
    const afterAllow = await allowGate.evaluate({
      session,
      toolName: "create_task_from_template",
      args,
      boundaryVerdict: baseVerdict,
      approvedApprovalKey: null,
    });
    expect(afterAllow.verdict.kind).toBe("NEED_APPROVAL");
    expect(afterAllow.decision.overrodeBoundaryApproval).toBe(false);
    expect(afterAllow.decision.reason).toContain("可执行代码源闸门");

    const denyGate = new ToolPolicyGateCollaborator(
      new AgentToolPermissionService(
        makeRuleRepo([
          {
            id: "deny-tpl",
            scopeType: "global",
            toolPattern: "create_task_*",
            behavior: "deny",
          },
        ]) as never,
      ),
    );
    const afterDeny = await denyGate.apply({
      session,
      toolName: "create_task_from_template",
      args,
      boundaryVerdict: baseVerdict,
      approvedApprovalKey: null,
    });
    expect(afterDeny.kind).toBe("DENY");
  });

  it("优先级：工具权限表 deny > 员工策略 deny > 任一 ask > 任一 allow（覆盖 writeRequiresApproval）", async () => {
    const boundary = makeBoundary({
      "agent.policy.writeRequiresApproval": true,
    });
    const session = makeSession({
      contextJson: {
        employeeId: EMP_ID,
        versionId: VER_ID,
        approvalPolicy: { tools: { trigger_task: "allow" } },
      },
    });
    const baseVerdict = boundary.check(
      session,
      "trigger_task",
      { taskId: TASK_ID },
      0,
    );
    expect(baseVerdict).toMatchObject({
      kind: "NEED_APPROVAL",
      approvalCause: "write_policy",
    });

    // ① 员工策略 allow 覆盖 writeRequiresApproval 写审批闸
    const empAllowGate = new ToolPolicyGateCollaborator(
      new AgentToolPermissionService(makeRuleRepo([]) as never),
    );
    const res1 = await empAllowGate.evaluate({
      session,
      toolName: "trigger_task",
      args: { taskId: TASK_ID },
      boundaryVerdict: baseVerdict,
      approvedApprovalKey: null,
    });
    expect(res1.verdict.kind).toBe("ALLOW");
    expect(res1.decision.overrodeBoundaryApproval).toBe(true);
    expect(res1.decision.decidedBy).toBe("employee_approval_policy");

    // ② 工具权限表 ask 压过员工策略 allow
    const ruleAskGate = new ToolPolicyGateCollaborator(
      new AgentToolPermissionService(
        makeRuleRepo([
          {
            id: "r-ask",
            scopeType: "employee",
            scopeId: EMP_ID,
            toolPattern: "trigger_*",
            behavior: "ask",
          },
        ]) as never,
      ),
    );
    const res2 = await ruleAskGate.evaluate({
      session,
      toolName: "trigger_task",
      args: { taskId: TASK_ID },
      boundaryVerdict: baseVerdict,
      approvedApprovalKey: null,
    });
    expect(res2.verdict.kind).toBe("NEED_APPROVAL");
    expect(res2.decision.decidedBy).toBe("tool_permission_rule");

    // ③ 员工策略 deny 压过工具权限表 allow
    const empDenySession = makeSession({
      contextJson: {
        employeeId: EMP_ID,
        versionId: VER_ID,
        approvalPolicy: { deny: ["trigger_*"] },
      },
    });
    const ruleAllowGate = new ToolPolicyGateCollaborator(
      new AgentToolPermissionService(
        makeRuleRepo([
          {
            id: "r-allow",
            scopeType: "global",
            toolPattern: "trigger_*",
            behavior: "allow",
          },
        ]) as never,
      ),
    );
    const res3 = await ruleAllowGate.evaluate({
      session: empDenySession,
      toolName: "trigger_task",
      args: { taskId: TASK_ID },
      boundaryVerdict: baseVerdict,
      approvedApprovalKey: null,
    });
    expect(res3.verdict.kind).toBe("DENY");
    expect(res3.decision.decidedBy).toBe("employee_approval_policy");
  });

  it("已获批重放：ask 命中时带 approvedApprovalKey 放行并保留键，但显式 deny 仍拒绝", async () => {
    const boundary = makeBoundary();
    const session = makeSession();
    const approvedVerdict = boundary.check(
      session,
      "trigger_task",
      { taskId: TASK_ID },
      0,
      "apr-key-1",
    );
    expect(approvedVerdict).toMatchObject({
      kind: "ALLOW",
      approvedApprovalKey: "apr-key-1",
    });

    const askGate = new ToolPolicyGateCollaborator(
      new AgentToolPermissionService(
        makeRuleRepo([
          {
            id: "r-ask",
            scopeType: "global",
            toolPattern: "trigger_*",
            behavior: "ask",
          },
        ]) as never,
      ),
    );
    const askReplay = await askGate.evaluate({
      session,
      toolName: "trigger_task",
      args: { taskId: TASK_ID },
      boundaryVerdict: approvedVerdict,
      approvedApprovalKey: "apr-key-1",
    });
    expect(askReplay.satisfiedByApproval).toBe(true);
    expect(askReplay.verdict).toMatchObject({
      kind: "ALLOW",
      approvedApprovalKey: "apr-key-1",
    });

    const denyGate = new ToolPolicyGateCollaborator(
      new AgentToolPermissionService(
        makeRuleRepo([
          {
            id: "r-deny",
            scopeType: "global",
            toolPattern: "trigger_*",
            behavior: "deny",
          },
        ]) as never,
      ),
    );
    const denyReplay = await denyGate.apply({
      session,
      toolName: "trigger_task",
      args: { taskId: TASK_ID },
      boundaryVerdict: approvedVerdict,
      approvedApprovalKey: "apr-key-1",
    });
    expect(denyReplay.kind).toBe("DENY");
  });

  it("规则读取抛错默认 fail-closed（拒绝并写审计）；从 DataSource 回查员工版本并记录命中审计", async () => {
    const audit = { log: jest.fn(async () => undefined) };
    const brokenPerm = {
      evaluateFor: jest.fn(async () => {
        throw new Error("pg connection lost");
      }),
    };
    const failClosedGate = new ToolPolicyGateCollaborator(
      brokenPerm as never,
      null,
      audit as never,
    );
    const boundary = makeBoundary();
    const session = makeSession({
      contextJson: { employeeId: EMP_ID, versionId: VER_ID },
    });
    const baseVerdict = boundary.check(
      session,
      "trigger_task",
      { taskId: TASK_ID },
      0,
    );

    const denied = await failClosedGate.apply({
      session,
      toolName: "trigger_task",
      args: { taskId: TASK_ID },
      boundaryVerdict: baseVerdict,
      approvedApprovalKey: null,
    });
    expect(denied.kind).toBe("DENY");
    expect(denied.kind === "DENY" && denied.message).toContain("fail-closed");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: TOOL_POLICY_ERROR_AUDIT_ACTION,
        resource: TOOL_POLICY_AUDIT_RESOURCE,
      }),
    );

    audit.log.mockClear();
    const dataSource = {
      query: jest.fn(async () => [
        { id: VER_ID, approvalPolicy: { groups: { write: "ask" } } },
      ]),
    };
    const okGate = new ToolPolicyGateCollaborator(
      new AgentToolPermissionService(makeRuleRepo([]) as never),
      dataSource as never,
      audit as never,
    );
    const asked = await okGate.evaluate({
      session,
      toolName: "trigger_task",
      args: { taskId: TASK_ID },
      boundaryVerdict: baseVerdict,
      approvedApprovalKey: null,
    });
    expect(asked.verdict.kind).toBe("NEED_APPROVAL");
    expect(asked.employeeVersionId).toBe(VER_ID);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: TOOL_POLICY_HIT_AUDIT_ACTION,
        resource: TOOL_POLICY_AUDIT_RESOURCE,
        detail: expect.objectContaining({
          toolName: "trigger_task",
          employeeVersionId: VER_ID,
          decidedBy: "employee_approval_policy",
          finalEffect: "ask",
        }),
      }),
    );
  });
});

describe("ToolExecutorService + ToolPolicyGateCollaborator 端到端接线", () => {
  function makeExecutorHarness(opts: {
    configValues?: Record<string, unknown>;
    rules?: Partial<AgentToolPermissionRule>[];
    existingApprovalStatus?: "granted" | "pending" | "denied" | null;
  }) {
    const boundary = makeBoundary(opts.configValues ?? {});
    const policyFp = computeApprovalPolicyFingerprint({
      writeRequiresApproval: Boolean(
        opts.configValues?.["agent.policy.writeRequiresApproval"],
      ),
      dangerousRequiresApproval: true,
      allowDangerous: false,
      executableSourceGate: true,
    });
    const recorded: Array<Record<string, unknown>> = [];
    const sessions = {
      recordToolCall: jest.fn(async (row: Record<string, unknown>) => {
        recorded.push(row);
        return { id: `row-${recorded.length}` };
      }),
      updateToolCallByToolCallId: jest.fn(async () => true),
      settleToolCallByApprovalId: jest.fn(async () => 1),
      markWaiting: jest.fn(async () => undefined),
      findToolCall: jest.fn(async () => null),
      listToolCalls: jest.fn(async () => []),
    };
    const api = {
      invoke: jest.fn(async () => ({ data: { ok: true }, isError: false })),
    };
    const notify = { approvalRequested: jest.fn(async () => undefined) };
    const approvals = {
      request: jest.fn(async (v: unknown) => v),
      buildKey: (sid: string, tool: string) => `apr-${sid}-${tool}`,
      findByKey: jest.fn(async () =>
        opts.existingApprovalStatus
          ? {
              status: opts.existingApprovalStatus,
              policyFingerprint: policyFp,
              scope: "once",
            }
          : null,
      ),
      findActiveSessionGrant: jest.fn(async () => null),
      consume: jest.fn(async () => true),
      explainConsumeFailure: jest.fn(async () => "not_granted"),
    };
    const sops = {
      getBySlug: jest.fn(async () => ({ id: "sop-1" })),
      getClarificationScopeInfo: jest.fn(async () => null),
    };
    const executor = new ToolExecutorService(
      boundary,
      sessions as never,
      api as never,
      notify as never,
      approvals as never,
      sops as never,
    );
    const permSvc = new AgentToolPermissionService(
      makeRuleRepo(opts.rules ?? []) as never,
    );
    const policyGate = new ToolPolicyGateCollaborator(permSvc);
    executor.setToolPolicyGate(policyGate);
    return { executor, api, approvals, sessions, recorded };
  }

  it("规则命中 deny → 写 denied 台账、零 api.invoke、返回中文规则提示", async () => {
    const { executor, api, recorded } = makeExecutorHarness({
      rules: [
        {
          id: "r-deny-trigger",
          scopeType: "global",
          toolPattern: "trigger_*",
          behavior: "deny",
        },
      ],
    });
    const out = await executor.execute(
      makeSession(),
      {
        id: "call-1",
        function: {
          name: "trigger_task",
          arguments: JSON.stringify({ taskId: TASK_ID }),
        },
      },
      "step-1",
    );
    expect(api.invoke).not.toHaveBeenCalled();
    expect(out.content).toContain("【调用被拒绝】");
    expect(out.content).toContain("工具权限规则");
    expect(recorded[0]).toMatchObject({ status: "denied" });
  });

  it("员工策略命中 ask → 提交审批单并挂起；获批重放后消费审批单并执行", async () => {
    const empSession = makeSession({
      contextJson: {
        employeeId: EMP_ID,
        versionId: VER_ID,
        approvalPolicy: { tools: { trigger_task: "ask" } },
      },
    });
    const first = makeExecutorHarness({});
    const out1 = await first.executor.execute(
      empSession,
      {
        id: "call-ask-1",
        function: {
          name: "trigger_task",
          arguments: JSON.stringify({ taskId: TASK_ID }),
        },
      },
      "step-1",
    );
    expect(out1.needsApproval).toBe(true);
    expect(out1.content).toContain("员工版本审批策略");
    expect(first.approvals.request).toHaveBeenCalledTimes(1);
    expect(first.sessions.markWaiting).toHaveBeenCalledTimes(1);
    expect(first.api.invoke).not.toHaveBeenCalled();

    const replay = makeExecutorHarness({ existingApprovalStatus: "granted" });
    const out2 = await replay.executor.execute(
      empSession,
      {
        id: "call-ask-2",
        function: {
          name: "trigger_task",
          arguments: JSON.stringify({ taskId: TASK_ID }),
        },
      },
      "step-2",
    );
    expect(out2.needsApproval).toBeUndefined();
    expect(replay.approvals.consume).toHaveBeenCalledTimes(1);
    expect(replay.api.invoke).toHaveBeenCalledTimes(1);
  });

  it("规则 allow 覆盖 writeRequiresApproval=true 写审批闸直接放行", async () => {
    const { executor, api, approvals } = makeExecutorHarness({
      configValues: { "agent.policy.writeRequiresApproval": true },
      rules: [
        {
          id: "r-allow-trigger",
          scopeType: "global",
          toolPattern: "trigger_task",
          behavior: "allow",
        },
      ],
    });
    const out = await executor.execute(
      makeSession(),
      {
        id: "call-allow-1",
        function: {
          name: "trigger_task",
          arguments: JSON.stringify({ taskId: TASK_ID }),
        },
      },
      "step-1",
    );
    expect(out.needsApproval).toBeUndefined();
    expect(approvals.request).not.toHaveBeenCalled();
    expect(api.invoke).toHaveBeenCalledTimes(1);
  });

  it("规则 allow 绝不绕过 chat 可执行代码源闸（仍触发审批，零执行）", async () => {
    const { executor, api, approvals } = makeExecutorHarness({
      rules: [
        {
          id: "r-allow-all",
          scopeType: "global",
          toolPattern: "*",
          behavior: "allow",
        },
      ],
    });
    const out = await executor.execute(
      makeSession({ kind: "chat" }),
      {
        id: "call-exec-src",
        function: {
          name: "create_task_from_template",
          arguments: JSON.stringify({
            template: "tpl-1",
            name: "demo",
            overrides: { glueSource: "console.log(1)" },
          }),
        },
      },
      "step-1",
    );
    expect(out.needsApproval).toBe(true);
    expect(out.content).toContain("可执行代码源");
    expect(approvals.request).toHaveBeenCalledTimes(1);
    expect(api.invoke).not.toHaveBeenCalled();
  });
});
