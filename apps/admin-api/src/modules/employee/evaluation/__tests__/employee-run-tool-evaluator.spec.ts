/**
 * R287-A（重试 slice A）· employee-run-tool-evaluator 纯决策包装单测。
 */
import {
  decideEmployeeRunTool,
  employeeRunToolDenyReason,
  evaluateEmployeeRunTool,
  type EmployeeRunEvaluator,
} from "../employee-run-tool-evaluator";
import type {
  EmployeeScopeEvaluation,
  EmployeeScopeReasonCode,
} from "../employee-scope-evaluator";

const evalOf = (
  decision: "allow" | "deny" | "ask",
  reasonCode: EmployeeScopeReasonCode | null,
  detail?: string,
): EmployeeScopeEvaluation =>
  ({
    decision,
    reasonCode,
    effectiveCapabilities: [],
    details: detail ? { reasonDetail: detail } : {},
  }) as EmployeeScopeEvaluation;

describe("employee-run-tool-evaluator · 纯决策", () => {
  it("allow + reasonCode=null ⇒ 放行", () => {
    expect(decideEmployeeRunTool(evalOf("allow", null), "notify.send")).toEqual(
      {
        allowed: true,
        reason: "",
      },
    );
  });

  it("deny / 未知 decision / 非空 reasonCode ⇒ fail-closed 拒绝且带 reasonCode", () => {
    for (const e of [
      evalOf("deny", "NOT_IN_EMPLOYEE"),
      evalOf("allow", "MANAGED_DENY"),
      evalOf("deny", null),
    ]) {
      const d = decideEmployeeRunTool(e, "notify.send");
      expect(d.allowed).toBe(false);
      expect(d.ask).toBeUndefined();
      expect(d.reason).toContain("notify.send");
    }
  });

  it("ask ⇒ 拒绝执行但带 ask 标记（R288-A 升级真审批，不直接 deny）", () => {
    const d = decideEmployeeRunTool(
      evalOf("ask", "ASK_PENDING_APPROVAL", "SENSITIVE"),
      "notify.send",
    );
    expect(d.allowed).toBe(false);
    expect(d.ask).toEqual({
      reasonCode: "ASK_PENDING_APPROVAL",
      detail: "/SENSITIVE",
    });
    expect(d.reason).toContain("ASK_PENDING_APPROVAL");
    expect(d.reason).toContain("人工审批");
  });

  it("reasonDetail 进入拒绝文案", () => {
    const d = decideEmployeeRunTool(
      evalOf("deny", "NOT_IN_EMPLOYEE", "UNMAPPED_TOOL"),
      "notify.send",
    );
    expect(d.reason).toContain("UNMAPPED_TOOL");
  });

  it("unmapped 工具直接拒绝，不调 evaluator", async () => {
    const evalSpy = jest.fn();
    const d = await evaluateEmployeeRunTool(
      { evaluateSystemEmployeeRun: evalSpy } as never as EmployeeRunEvaluator,
      { id: "s-1", kind: "employee_run", contextJson: { employeeId: "e1" } },
      "brand_new_tool",
      "write",
      {},
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("UNMAPPED_TOOL");
    expect(evalSpy).not.toHaveBeenCalled();
  });

  it("read tier 不要求能力，放行且不调 evaluator", async () => {
    const evalSpy = jest.fn();
    const d = await evaluateEmployeeRunTool(
      { evaluateSystemEmployeeRun: evalSpy } as never as EmployeeRunEvaluator,
      { id: "s-1", kind: "employee_run", contextJson: { employeeId: "e1" } },
      "get_task",
      "read",
      {},
    );
    expect(d.allowed).toBe(true);
    expect(evalSpy).not.toHaveBeenCalled();
  });

  it("evaluator 缺失 ⇒ EVALUATOR_MISSING 拒绝", async () => {
    const d = await evaluateEmployeeRunTool(
      null as never,
      { id: "s-1", kind: "employee_run", contextJson: { employeeId: "e1" } },
      "notify.send",
      "write",
      {},
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("EVALUATOR_MISSING");
  });

  it("employeeId 缺失 ⇒ EMPLOYEE_ID_MISSING 拒绝，不调 evaluator", async () => {
    const evalSpy = jest.fn();
    const d = await evaluateEmployeeRunTool(
      { evaluateSystemEmployeeRun: evalSpy } as never as EmployeeRunEvaluator,
      { id: "s-1", kind: "employee_run", contextJson: {} },
      "notify.send",
      "write",
      {},
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("EMPLOYEE_ID_MISSING");
    expect(evalSpy).not.toHaveBeenCalled();
  });

  it("mapped + allow ⇒ 调 evaluator，capabilityKey 来自映射表", async () => {
    const evalSpy = jest.fn(async () => evalOf("allow", null));
    const d = await evaluateEmployeeRunTool(
      { evaluateSystemEmployeeRun: evalSpy } as never as EmployeeRunEvaluator,
      {
        id: "s-1",
        kind: "employee_run",
        contextJson: { employeeId: "e1", projectId: "p1" },
      },
      "notify.send",
      "write",
      { title: "t" },
    );
    expect(d.allowed).toBe(true);
    expect(evalSpy).toHaveBeenCalledWith({
      employeeId: "e1",
      projectId: "p1",
      capabilityKey: "notify.send",
      args: { title: "t" },
      sessionId: "s-1",
    });
  });

  it("employeeRunToolDenyReason 文案含稳定 cause", () => {
    expect(employeeRunToolDenyReason("notify.send", "UNMAPPED_TOOL")).toContain(
      "UNMAPPED_TOOL",
    );
  });
});
