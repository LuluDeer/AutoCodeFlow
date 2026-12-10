/**
 * R288-A · employee_run ask→真审批薄调用的单测（内存端口，无 DB）。
 *
 * 覆盖：ask 建单/批准前零执行、已 granted 复用不重复建单、deny / 异常 /
 * 缺指纹 / 申请失败一律 fail-closed；终态→result_status 映射与 no-op 边界。
 */
import type { AgentSession } from "../../../agent/entities/agent-session.entity";
import {
  backfillEmployeeAuditOutcome,
  employeeAuditResultOfStatus,
  handleEmployeeRunGate,
  type EmployeeRunGateInput,
} from "../employee-run-ask-approval";
import type { EmployeeRunEvaluator } from "../employee-run-tool-evaluator";

const session = (): AgentSession =>
  ({
    id: "s-1",
    kind: "employee_run",
    contextJson: { employeeId: "emp-1", projectId: "p-1" },
  }) as unknown as AgentSession;

function evaluator(decision: "allow" | "deny" | "ask", throwErr = false) {
  const evaluateSystemEmployeeRun = jest.fn(async () => {
    if (throwErr) throw new Error("evaluator boom");
    return {
      decision,
      reasonCode:
        decision === "allow"
          ? null
          : decision === "ask"
            ? "ASK_PENDING_APPROVAL"
            : "NOT_IN_EMPLOYEE",
      effectiveCapabilities: [],
      details: {},
    };
  });
  return {
    evaluateSystemEmployeeRun,
    backfillEmployeeRunAudit: jest.fn(async () => true),
    linkEmployeeRunAuditApproval: jest.fn(async () => true),
  } as unknown as EmployeeRunEvaluator;
}

function ports(
  overrides: Partial<EmployeeRunGateInput> = {},
): EmployeeRunGateInput {
  return {
    evaluator: evaluator("allow"),
    session: session(),
    toolName: "notify.send",
    tier: "write",
    args: { title: "t" },
    rowIds: {
      sessionId: "s-1",
      stepId: null,
      toolCallId: "call-1",
      toolName: "notify.send",
    },
    approvalKey: "apr-s-1-abc",
    existingApproval: null,
    policyFingerprint: "fp-1",
    persist: jest.fn(async () => undefined),
    sanitizeArgs: (v) => v,
    requestApproval: jest.fn(async () => undefined),
    linkAuditApproval: jest.fn(async () => undefined),
    logWarn: jest.fn(),
    ...overrides,
  };
}

describe("employee-run-ask-approval · ask→真审批", () => {
  it("ask ⇒ 建单 + 桥接审计 + needsApproval，且没有 denied 台账行", async () => {
    const input = ports({ evaluator: evaluator("ask") });
    const out = await handleEmployeeRunGate(input);
    expect(out?.needsApproval).toBe(true);
    expect(input.requestApproval).toHaveBeenCalledTimes(1);
    const [reason, key] = (input.requestApproval as jest.Mock).mock.calls[0];
    expect(reason).toContain("ASK_PENDING_APPROVAL");
    expect(reason).toContain("批准前不执行任何副作用");
    expect(key).toBe("apr-s-1-abc");
    expect(input.linkAuditApproval).toHaveBeenCalledWith("apr-s-1-abc");
    const statuses = (input.persist as jest.Mock).mock.calls.map(
      ([row]: [{ status: string }]) => row.status,
    );
    expect(statuses).not.toContain("denied");
  });

  it("已 granted（boundary 已批准同一调用）⇒ 复用，不重复建单", async () => {
    const input = ports({
      evaluator: evaluator("ask"),
      existingApproval: { id: "appr-uuid", status: "granted" },
    });
    await expect(handleEmployeeRunGate(input)).resolves.toBeNull();
    expect(input.requestApproval).not.toHaveBeenCalled();
    expect(input.persist).not.toHaveBeenCalled();
  });

  it("deny ⇒ denied 台账 + 拒绝文案，不建审批单", async () => {
    const input = ports({ evaluator: evaluator("deny") });
    const out = await handleEmployeeRunGate(input);
    expect(out?.content).toContain("NOT_IN_EMPLOYEE");
    expect(input.requestApproval).not.toHaveBeenCalled();
    const row = (input.persist as jest.Mock).mock.calls[0][0];
    expect(row.status).toBe("denied");
  });

  it("求值异常 / 指纹缺失 / 申请失败 ⇒ fail-closed 拒绝", async () => {
    for (const input of [
      ports({ evaluator: evaluator("ask", true) }),
      ports({ evaluator: evaluator("ask"), policyFingerprint: null }),
      ports({
        evaluator: evaluator("ask"),
        requestApproval: jest.fn(async () => {
          throw new Error("db down");
        }),
      }),
    ]) {
      const out = await handleEmployeeRunGate(input);
      expect(out?.content).toContain("【调用被拒绝】");
      expect(out?.needsApproval).toBeUndefined();
    }
  });

  it("allow ⇒ 返回 null 继续执行体，不建单", async () => {
    const input = ports({ evaluator: evaluator("allow") });
    await expect(handleEmployeeRunGate(input)).resolves.toBeNull();
    expect(input.requestApproval).not.toHaveBeenCalled();
    expect(input.persist).not.toHaveBeenCalled();
  });
});

describe("employee-run-ask-approval · result_status 映射", () => {
  it("ok/error/timeout/denied 映射三态；等待态不回填", () => {
    expect(employeeAuditResultOfStatus("ok")).toBe("success");
    expect(employeeAuditResultOfStatus("error")).toBe("failure");
    expect(employeeAuditResultOfStatus("timeout")).toBe("failure");
    expect(employeeAuditResultOfStatus("denied")).toBe("rejected");
    expect(employeeAuditResultOfStatus("awaiting_approval")).toBeNull();
    expect(employeeAuditResultOfStatus("in_flight")).toBeNull();
  });

  it("backfillEmployeeAuditOutcome：非终态与缺依赖 no-op；success 传原始参数", async () => {
    const ev = evaluator("allow");
    await backfillEmployeeAuditOutcome({
      evaluator: ev,
      session: session(),
      toolName: "notify.send",
      tier: "write",
      args: { title: "t" },
      status: "awaiting_approval",
      approvalId: null,
      logWarn: jest.fn(),
    });
    expect(ev.backfillEmployeeRunAudit).not.toHaveBeenCalled();

    await backfillEmployeeAuditOutcome({
      evaluator: ev,
      session: session(),
      toolName: "notify.send",
      tier: "write",
      args: { title: "t" },
      status: "ok",
      approvalId: "appr-uuid",
      logWarn: jest.fn(),
    });
    expect(ev.backfillEmployeeRunAudit).toHaveBeenCalledWith({
      employeeId: "emp-1",
      capabilityKey: "notify.send",
      args: { title: "t" },
      resultStatus: "success",
      approvalId: "appr-uuid",
    });
  });
});
