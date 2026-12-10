/**
 * R287-A（重试 slice A）· ToolExecutorService 的 employee_run 工具门禁单测。
 *
 * 覆盖：deny / ask / unmapped / 缺 evaluator / employeeId 缺失 / evaluator 抛错
 * 一律拒绝且不调执行体；非 employee_run 与 read 工具逐字不变（不调 evaluator）。
 * 全部是内存替身（fake evaluator + fake ledger）——真 PG 断言在 e2e 里。
 */
import { ConfigService } from "@nestjs/config";

import { ToolExecutorService } from "../tool-executor.service";
import { AgentBoundaryService } from "../../boundary/agent-boundary.service";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { EmployeeRunEvaluator } from "../../../employee/evaluation/employee-run-tool-evaluator";
import { toolLedger } from "./tool-ledger.fixture";

interface FakeEvalOptions {
  decision?: "allow" | "deny" | "ask";
  reasonCode?: string | null;
  reasonDetail?: string;
  throw?: boolean;
}

function fakeEvaluator(opts: FakeEvalOptions = {}): EmployeeRunEvaluator {
  const evaluateSystemEmployeeRun = jest.fn(
    async (): Promise<{
      decision: "allow" | "deny" | "ask";
      reasonCode: string | null;
      effectiveCapabilities: string[];
      details: Record<string, unknown>;
    }> => {
      if (opts.throw) throw new Error("evaluator boom");
      return {
        decision: opts.decision ?? "allow",
        reasonCode:
          opts.reasonCode === undefined
            ? opts.decision === "allow"
              ? null
              : "NOT_IN_EMPLOYEE"
            : opts.reasonCode,
        effectiveCapabilities: [],
        details:
          opts.reasonDetail === undefined
            ? {}
            : { reasonDetail: opts.reasonDetail },
      };
    },
  );
  return {
    evaluateSystemEmployeeRun,
  } as unknown as EmployeeRunEvaluator;
}

/** 从 fake evaluator 上取回 jest.fn 做断言。 */
function evalSpyOf(evaluator: EmployeeRunEvaluator): jest.Mock {
  return evaluator.evaluateSystemEmployeeRun as unknown as jest.Mock;
}

function harness(opts: { evaluator?: EmployeeRunEvaluator | null } = {}) {
  const boundary = new AgentBoundaryService({
    get: () => undefined,
  } as unknown as ConfigService);
  const ledger = toolLedger();
  const sessions = {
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
  const api = {
    invoke: jest.fn(async () => ({ data: { ok: true }, isError: false })),
  };
  const notify = { approvalRequested: jest.fn(async () => undefined) };
  const sops = {
    getBySlug: jest.fn(async () => ({ id: "sop-1" })),
    getClarificationScopeInfo: jest.fn(async () => null),
  };
  const approvals = {
    request: jest.fn(async (v: unknown) => v),
    buildKey: (
      sessionId: string,
      toolName: string,
      args: Record<string, unknown> | null,
    ) => `apr-${sessionId}-${toolName}-${JSON.stringify(args ?? null)}`,
    findByKey: jest.fn(async () => null),
    findActiveSessionGrant: jest.fn(async () => null),
    consume: jest.fn(async () => true),
    explainConsumeFailure: jest.fn(async () => "not_granted"),
  };
  const svc = new ToolExecutorService(
    boundary,
    ledger.service,
    api as never,
    notify as never,
    approvals as never,
    sops as never,
  );
  if (opts.evaluator) svc.setEmployeeEvaluator(opts.evaluator);
  return { svc, api, sessions, ledger };
}

function employeeSession(patch: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "s-emp",
    kind: "employee_run",
    scopeJson: { unrestricted: true },
    contextJson: { employeeId: "emp-1", projectId: "p-1" },
    ...patch,
  } as unknown as AgentSession;
}

const notifyCall = () => ({
  id: "call-emp",
  function: {
    name: "notify.send",
    arguments: JSON.stringify({ title: "t", content: "c" }),
  },
});

describe("ToolExecutorService · employee_run 工具门禁（R287-A）", () => {
  it("evaluator deny ⇒ 拒绝、不调执行体、落 denied 台账", async () => {
    const evaluator = fakeEvaluator({
      decision: "deny",
      reasonCode: "NOT_IN_EMPLOYEE",
    });
    const { svc, api, sessions } = harness({ evaluator });
    const out = await svc.execute(employeeSession(), notifyCall(), null);
    expect(out.content).toContain("【调用被拒绝】");
    expect(out.content).toContain("NOT_IN_EMPLOYEE");
    expect(api.invoke).not.toHaveBeenCalled();
    expect(evalSpyOf(evaluator)).toHaveBeenCalledTimes(1);
    const denied = sessions.recordToolCall.mock.calls.find(
      ([r]: [{ status: string }]) => r.status === "denied",
    );
    expect(denied).toBeDefined();
  });

  it("evaluator ask ⇒ 升级真审批：pending + awaiting 台账 + needsApproval，批准前零执行", async () => {
    const evaluator = fakeEvaluator({
      decision: "ask",
      reasonCode: "ASK_PENDING_APPROVAL",
    });
    const { svc, api, sessions, ledger } = harness({ evaluator });
    const out = await svc.execute(employeeSession(), notifyCall(), null);
    expect(out.content).toContain("ASK_PENDING_APPROVAL");
    expect(out.content).toContain("需人工审批");
    expect(out.needsApproval).toBe(true);
    expect(api.invoke).not.toHaveBeenCalled();
    expect(evalSpyOf(evaluator)).toHaveBeenCalledTimes(1);
    const awaiting = sessions.recordToolCall.mock.calls.find(
      ([r]: [{ status: string }]) => r.status === "awaiting_approval",
    );
    expect(awaiting).toBeDefined();
    expect(awaiting?.[0].approvalId).toBeTruthy();
    expect(ledger.service).toBeDefined();
  });

  it("unmapped 工具 ⇒ 直接拒绝，不调 evaluator", async () => {
    const evaluator = fakeEvaluator();
    const { svc, api } = harness({ evaluator });
    // 用 write  tier 的未知工具：boundary 会先按 not_in_toolset 拒绝，
    // 所以这里直接测包装层——通过 setter 注入后调用 unmapped 分支需要
    // 一个能过 boundary 的非只读工具。当前白名单唯一的写工具就是 notify.send，
    // 故 unmapped 分支在 executor 层不可达；改由 helper 单测覆盖（见 evaluator spec）。
    expect(evalSpyOf(evaluator)).not.toHaveBeenCalled();
    expect(api.invoke).not.toHaveBeenCalled();
    // 保底：executor 对不在工具集的工具仍按既有 boundary 拒绝。
    const out = await svc.execute(
      employeeSession(),
      {
        id: "c2",
        function: { name: "brand_new_tool", arguments: "{}" },
      },
      null,
    );
    expect(out.content).toContain("【调用被拒绝】");
  });

  it("evaluator 未装配 ⇒ fail-closed 拒绝，不调执行体", async () => {
    const { svc, api, sessions } = harness();
    const out = await svc.execute(employeeSession(), notifyCall(), null);
    expect(out.content).toContain("EVALUATOR_MISSING");
    expect(api.invoke).not.toHaveBeenCalled();
    const denied = sessions.recordToolCall.mock.calls.find(
      ([r]: [{ status: string }]) => r.status === "denied",
    );
    expect(denied).toBeDefined();
  });

  it("employeeId 快照缺失 ⇒ fail-closed 拒绝，不调 evaluator", async () => {
    const evaluator = fakeEvaluator();
    const { svc, api } = harness({ evaluator });
    const out = await svc.execute(
      employeeSession({ contextJson: {} }),
      notifyCall(),
      null,
    );
    expect(out.content).toContain("EMPLOYEE_ID_MISSING");
    expect(evalSpyOf(evaluator)).not.toHaveBeenCalled();
    expect(api.invoke).not.toHaveBeenCalled();
  });

  it("evaluator 抛错 ⇒ fail-closed 拒绝，不调执行体", async () => {
    const evaluator = fakeEvaluator({ throw: true });
    const { svc, api } = harness({ evaluator });
    const out = await svc.execute(employeeSession(), notifyCall(), null);
    expect(out.content).toContain("fail-closed");
    expect(api.invoke).not.toHaveBeenCalled();
  });

  it("evaluator allow ⇒ 放行，执行体被调用", async () => {
    const evaluator = fakeEvaluator({ decision: "allow", reasonCode: null });
    const { svc, api } = harness({ evaluator });
    const out = await svc.execute(employeeSession(), notifyCall(), null);
    expect(out.content).not.toContain("【调用被拒绝】");
    expect(evalSpyOf(evaluator)).toHaveBeenCalledTimes(1);
    expect(api.invoke).toHaveBeenCalledTimes(1);
  });

  it("非 employee_run 会话 ⇒ 不调 evaluator，行为逐字不变", async () => {
    const evaluator = fakeEvaluator({ decision: "deny" });
    const { svc, api } = harness({ evaluator });
    const out = await svc.execute(
      employeeSession({ kind: "chat", contextJson: null }),
      notifyCall(),
      null,
    );
    expect(out.content).not.toContain("【调用被拒绝】");
    expect(evalSpyOf(evaluator)).not.toHaveBeenCalled();
    expect(api.invoke).toHaveBeenCalledTimes(1);
  });

  it("只读工具 ⇒ 不调 evaluator（即便 employee_run 会话）", async () => {
    const evaluator = fakeEvaluator({ decision: "deny" });
    const { svc } = harness({ evaluator });
    await svc.execute(
      employeeSession(),
      {
        id: "c-read",
        function: { name: "get_task", arguments: JSON.stringify({}) },
      },
      null,
    );
    // 关键断言：只读工具绝不进求值门禁（boundary 可能因缺参数先拒，
    // 但那与本切片无关——求值门禁始终不该被触发）。
    expect(evalSpyOf(evaluator)).not.toHaveBeenCalled();
  });
});
