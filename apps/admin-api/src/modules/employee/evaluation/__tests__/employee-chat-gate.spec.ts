/**
 * v2 切片 D · employee_chat 工具级治理薄调用的单测（内存端口，无 DB）。
 *
 * 覆盖：allow 放行；deny / 未映射 / 缺 employeeId / 缺可解析 subject / 缺
 * evaluator / 求值异常一律 fail-closed 零执行；ask 建单 + 桥接 + needsApproval；
 * 已 granted 复用、已 denied 拒绝；缺指纹 / 申请失败 fail-closed。
 */
import type { AgentSession } from "../../../agent/entities/agent-session.entity";
import {
  handleEmployeeChatGate,
  type EmployeeChatGateInput,
  type EmployeeChatEvaluator,
} from "../employee-chat-gate";

const session = (): AgentSession =>
  ({
    id: "s-chat-1",
    kind: "employee_chat",
    createdBy: "user:101",
    contextJson: { employeeId: "emp-1", projectId: null },
  }) as unknown as AgentSession;

function evaluator(
  decision: "allow" | "deny" | "ask",
  throwErr = false,
): EmployeeChatEvaluator {
  const evaluateUserEmployeeChatTool = jest.fn(async () => {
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
    evaluateUserEmployeeChatTool,
    backfillEmployeeRunAudit: jest.fn(async () => true),
    linkEmployeeRunAuditApproval: jest.fn(async () => true),
  } as unknown as EmployeeChatEvaluator;
}

function ports(
  overrides: Partial<EmployeeChatGateInput> = {},
): EmployeeChatGateInput {
  return {
    evaluator: evaluator("allow"),
    session: session(),
    toolName: "notify.send",
    tier: "write",
    args: { title: "t" },
    rowIds: {
      sessionId: "s-chat-1",
      stepId: null,
      toolCallId: "call-1",
      toolName: "notify.send",
    },
    approvalKey: "apr-s-chat-1-abc",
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

describe("employee-chat-gate · 放行 / 拒绝", () => {
  it("allow ⇒ 返回 null 继续执行体，不建单、不落台账", async () => {
    const input = ports({ evaluator: evaluator("allow") });
    await expect(handleEmployeeChatGate(input)).resolves.toBeNull();
    expect(input.requestApproval).not.toHaveBeenCalled();
    expect(input.persist).not.toHaveBeenCalled();
  });

  it("deny ⇒ denied 台账 + 拒绝文案，不建审批单", async () => {
    const input = ports({ evaluator: evaluator("deny") });
    const out = await handleEmployeeChatGate(input);
    expect(out?.content).toContain("NOT_IN_EMPLOYEE");
    expect(input.requestApproval).not.toHaveBeenCalled();
    const row = (input.persist as jest.Mock).mock.calls[0][0];
    expect(row.status).toBe("denied");
  });

  it("未映射工具 ⇒ 直接拒绝，不调 evaluator", async () => {
    const ev = evaluator("allow");
    const input = ports({ evaluator: ev, toolName: "deploy_app" });
    const out = await handleEmployeeChatGate(input);
    expect(out?.content).toContain("UNMAPPED_TOOL");
    expect(ev.evaluateUserEmployeeChatTool).not.toHaveBeenCalled();
    expect(input.requestApproval).not.toHaveBeenCalled();
  });

  it("缺 employeeId ⇒ fail-closed 拒绝，不调 evaluator", async () => {
    const ev = evaluator("allow");
    const input = ports({
      evaluator: ev,
      session: { ...session(), contextJson: {} } as AgentSession,
    });
    const out = await handleEmployeeChatGate(input);
    expect(out?.content).toContain("EMPLOYEE_ID_MISSING");
    expect(ev.evaluateUserEmployeeChatTool).not.toHaveBeenCalled();
  });

  it("缺可解析 subject ⇒ fail-closed 拒绝，不调 evaluator", async () => {
    const ev = evaluator("allow");
    const input = ports({
      evaluator: ev,
      session: { ...session(), createdBy: null } as AgentSession,
    });
    const out = await handleEmployeeChatGate(input);
    expect(out?.content).toContain("SUBJECT_MISSING");
    expect(ev.evaluateUserEmployeeChatTool).not.toHaveBeenCalled();
  });

  it("evaluator 缺失 ⇒ fail-closed 拒绝，不降级放行", async () => {
    const input = ports({ evaluator: null });
    const out = await handleEmployeeChatGate(input);
    expect(out?.content).toContain("EVALUATOR_MISSING");
  });

  it("求值异常 ⇒ fail-closed 拒绝", async () => {
    const input = ports({ evaluator: evaluator("ask", true) });
    const out = await handleEmployeeChatGate(input);
    expect(out?.content).toContain("求值异常（fail-closed）");
    expect(input.requestApproval).not.toHaveBeenCalled();
  });
});

describe("employee-chat-gate · ask → 真审批", () => {
  it("ask ⇒ 建单 + 桥接审计 + needsApproval，且没有 denied 台账行", async () => {
    const input = ports({ evaluator: evaluator("ask") });
    const out = await handleEmployeeChatGate(input);
    expect(out?.needsApproval).toBe(true);
    expect(input.requestApproval).toHaveBeenCalledTimes(1);
    const [reason, key] = (input.requestApproval as jest.Mock).mock.calls[0];
    expect(reason).toContain("ASK_PENDING_APPROVAL");
    expect(reason).toContain("批准前不执行任何副作用");
    expect(key).toBe("apr-s-chat-1-abc");
    expect(input.linkAuditApproval).toHaveBeenCalledWith("apr-s-chat-1-abc");
    const statuses = (input.persist as jest.Mock).mock.calls.map(
      ([row]: [{ status: string }]) => row.status,
    );
    expect(statuses).not.toContain("denied");
  });

  it("已 granted ⇒ 复用，不重复建单、不落台账", async () => {
    const input = ports({
      evaluator: evaluator("ask"),
      existingApproval: { id: "appr-uuid", status: "granted" },
    });
    await expect(handleEmployeeChatGate(input)).resolves.toBeNull();
    expect(input.requestApproval).not.toHaveBeenCalled();
    expect(input.persist).not.toHaveBeenCalled();
  });

  it("已 denied ⇒ 拒绝", async () => {
    const input = ports({
      evaluator: evaluator("ask"),
      existingApproval: { id: "appr-uuid", status: "denied" },
    });
    const out = await handleEmployeeChatGate(input);
    expect(out?.content).toContain("已被人工拒绝");
    expect(input.requestApproval).not.toHaveBeenCalled();
  });

  it("指纹不可读 ⇒ fail-closed 拒绝，不出具审批单", async () => {
    const input = ports({
      evaluator: evaluator("ask"),
      policyFingerprint: null,
    });
    const out = await handleEmployeeChatGate(input);
    expect(out?.content).toContain("POLICY_FINGERPRINT_MISSING");
    expect(input.requestApproval).not.toHaveBeenCalled();
  });

  it("申请抛错 ⇒ fail-closed 拒绝", async () => {
    const input = ports({
      evaluator: evaluator("ask"),
      requestApproval: jest.fn(async () => {
        throw new Error("db down");
      }),
    });
    const out = await handleEmployeeChatGate(input);
    expect(out?.content).toContain("【调用被拒绝】");
    expect(out?.needsApproval).toBeUndefined();
  });
});
