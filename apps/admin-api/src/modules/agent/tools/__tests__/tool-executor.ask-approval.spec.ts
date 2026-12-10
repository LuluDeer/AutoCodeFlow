/**
 * R288-A · ask→审批闭环的 executor 侧单测（内存替身：真 boundary / 假审批仓储 / 假传输）。
 *
 * 证明三件事：批准前零执行；批准后重放仅执行一次（consume 命中）；
 * deny replay 落到 rejected 终态且只回填一次。
 */
import { ConfigService } from "@nestjs/config";
import { ToolExecutorService } from "../tool-executor.service";
import { AgentBoundaryService } from "../../boundary/agent-boundary.service";
import { computeApprovalPolicyFingerprint } from "../../runtime/agent-approvals.service";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { EmployeeRunEvaluator } from "../../../employee/evaluation/employee-run-tool-evaluator";
import { toolLedger } from "./tool-ledger.fixture";

const KEY = "apr-s-emp-notify.send";
const APPROVAL_ID = "11111111-1111-4111-8111-111111111111";

function harness(initialStatus: "pending" | "granted" | "denied" = "pending") {
  const boundary = new AgentBoundaryService({
    get: () => undefined,
  } as unknown as ConfigService);
  const policy = boundary.resolveApprovalPolicy();
  const fingerprint = computeApprovalPolicyFingerprint({
    writeRequiresApproval: policy.writeRequiresApproval,
    dangerousRequiresApproval: policy.dangerousRequiresApproval,
    allowDangerous: policy.allowDangerous,
    executableSourceGate: boundary.resolveExecutableSourceGate(),
  });
  const approval = {
    id: APPROVAL_ID,
    approvalKey: KEY,
    sessionId: "s-emp",
    toolName: "notify.send",
    status: initialStatus,
    policyFingerprint: fingerprint,
    decidedBy: null,
  };
  const api = {
    invoke: jest.fn(async () => ({ data: { ok: true }, isError: false })),
  };
  const ledger = toolLedger();
  const sessions = {
    findToolCall: jest.spyOn(ledger.service, "findToolCall"),
    listToolCalls: jest.spyOn(ledger.service, "listToolCalls"),
    recordToolCall: jest.spyOn(ledger.service, "recordToolCall"),
    updateToolCallByToolCallId: jest.spyOn(
      ledger.service,
      "updateToolCallByToolCallId",
    ),
    settleToolCallByApprovalId: jest.spyOn(
      ledger.service,
      "settleToolCallByApprovalId",
    ),
    markWaiting: jest
      .spyOn(ledger.service, "markWaiting")
      .mockResolvedValue(undefined),
  };
  const approvals = {
    buildKey: jest.fn(() => KEY),
    findByKey: jest.fn(async () => approval),
    request: jest.fn(async () => approval),
    consume: jest.fn(async () => true),
    findActiveSessionGrant: jest.fn(async () => null),
    explainConsumeFailure: jest.fn(async () => "not_granted"),
  };
  const evaluator = {
    evaluateSystemEmployeeRun: jest.fn(async () => ({
      decision: "ask",
      reasonCode: "ASK_PENDING_APPROVAL",
      effectiveCapabilities: [],
      details: {},
    })),
    backfillEmployeeRunAudit: jest.fn(async () => true),
    linkEmployeeRunAuditApproval: jest.fn(async () => true),
  } as unknown as EmployeeRunEvaluator;
  const svc = new ToolExecutorService(
    boundary,
    ledger.service as never,
    api as never,
    { approvalRequested: jest.fn(async () => undefined) } as never,
    approvals as never,
    {
      getBySlug: jest.fn(),
      getClarificationScopeInfo: jest.fn(async () => null),
    } as never,
  );
  svc.setEmployeeEvaluator(evaluator);
  return { svc, api, approvals, sessions, evaluator, approval };
}

const session = (): AgentSession =>
  ({
    id: "s-emp",
    kind: "employee_run",
    scopeJson: { unrestricted: true },
    contextJson: { employeeId: "emp-1", projectId: "p-1" },
  }) as unknown as AgentSession;

const call = (id: string) => ({
  id,
  function: {
    name: "notify.send",
    arguments: JSON.stringify({ title: "t", content: "c" }),
  },
});

describe("ToolExecutorService · R288-A ask→审批闭环", () => {
  it("ask ⇒ pending 审批 + awaiting 台账 + needsApproval；批准前零执行", async () => {
    const { svc, api, approvals, sessions, evaluator } = harness("pending");
    const out = await svc.execute(session(), call("call-1"), null);
    expect(out.needsApproval).toBe(true);
    expect(api.invoke).not.toHaveBeenCalled();
    expect(approvals.request).toHaveBeenCalledTimes(1);
    expect(approvals.consume).not.toHaveBeenCalled();
    expect(evaluator.linkEmployeeRunAuditApproval).toHaveBeenCalledWith({
      approvalKey: KEY,
      employeeId: "emp-1",
      capabilityKey: "notify.send",
      args: expect.any(Object),
    });
    expect(
      sessions.recordToolCall.mock.calls.some(
        ([r]: [{ status: string }]) => r.status === "awaiting_approval",
      ),
    ).toBe(true);
  });

  it("人工批准后重放 ⇒ consume 一次、执行一次、success 回填一次", async () => {
    const { svc, api, approvals, evaluator, sessions } = harness("granted");
    const out = await svc.execute(session(), call("call-2"), null);
    expect(out.content).not.toContain("【调用被拒绝】");
    expect(out.needsApproval).toBeUndefined();
    expect(approvals.consume).toHaveBeenCalledTimes(1);
    expect(api.invoke).toHaveBeenCalledTimes(1);
    expect(evaluator.backfillEmployeeRunAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        resultStatus: "success",
        approvalId: APPROVAL_ID,
      }),
    );
    expect(
      sessions.updateToolCallByToolCallId.mock.calls.some(
        ([, , patch]: [unknown, unknown, { status: string }]) =>
          patch.status === "ok",
      ),
    ).toBe(true);
  });

  it("畸形 JSON 早退分支不触发审批变量 TDZ，审计回填 no-op", async () => {
    const { svc, api, evaluator } = harness("pending");
    const out = await svc.execute(
      session(),
      {
        id: "call-bad-json",
        function: { name: "notify.send", arguments: "{not json" },
      },
      null,
    );
    expect(out.content).toBeTruthy();
    expect(api.invoke).not.toHaveBeenCalled();
    expect(evaluator.backfillEmployeeRunAudit).not.toHaveBeenCalled();
  });

  it("人工拒绝后重放 ⇒ 一次 denied 台账 + rejected 回填，不执行", async () => {
    const { svc, api, approvals, evaluator, sessions } = harness("denied");
    const out = await svc.execute(session(), call("call-3"), null);
    expect(out.content).toContain("人工拒绝");
    expect(api.invoke).not.toHaveBeenCalled();
    expect(approvals.request).not.toHaveBeenCalled();
    const ledgerStatuses = [
      ...sessions.recordToolCall.mock.calls.map(([r]) => r.status),
      ...sessions.updateToolCallByToolCallId.mock.calls.map(
        ([, , patch]) => patch.status,
      ),
    ];
    expect(ledgerStatuses).toContain("denied");
    expect(evaluator.backfillEmployeeRunAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        resultStatus: "rejected",
        approvalId: APPROVAL_ID,
      }),
    );
  });
});
