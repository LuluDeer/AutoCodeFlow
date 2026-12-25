/**
 * Wave 33 · C09 接线反证：`ToolExecutorService.execute` 在 boundary 闸门**之前**
 * 调能力调用闸，且只有 `allowed === false` 才拒绝。
 *
 * 为什么单独一个 spec：`capability-call-gate.spec.ts` 钉的是判定本身（纯函数 +
 * 端口），本文件钉的是**接线位置与失败语义**——撤掉 executor 里的那次薄调用，
 * 这里的三条会红，而判定侧的用例仍绿（那正是「判定对但没接上」的形态）。
 */
import { ConfigService } from "@nestjs/config";

import { ToolExecutorService } from "../tool-executor.service";
import { AgentBoundaryService } from "../../boundary/agent-boundary.service";
import type { AgentSession } from "../../entities/agent-session.entity";
import {
  resetCapabilityCallGate,
  setCapabilityCallGate,
  type CapabilityCallDecision,
} from "../../../capability/capability-call-gate";
import { toolLedger } from "./tool-ledger.fixture";

type Any = Record<string, any>;

function decision(
  patch: Partial<CapabilityCallDecision> = {},
): CapabilityCallDecision {
  return {
    allowed: true,
    verdict: "allow",
    judged: null,
    reason: "允许：未进入判据",
    toolName: "list_tasks",
    capabilityKey: null,
    mode: "write",
    ...patch,
  } as CapabilityCallDecision;
}

function harness() {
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
    invoke: jest.fn(async () => ({ data: { items: [] }, isError: false })),
  };
  const approvals = {
    request: jest.fn(async (v: unknown) => v),
    buildKey: (sessionId: string, toolName: string, args: unknown) =>
      `apr-${sessionId}-${toolName}-${JSON.stringify(args ?? null)}`,
    findByKey: jest.fn(async () => null),
    findActiveSessionGrant: jest.fn(async () => null),
    consume: jest.fn(async () => true),
    explainConsumeFailure: jest.fn(async () => "not_granted"),
  };
  const svc = new ToolExecutorService(
    boundary,
    ledger.service,
    api as never,
    { approvalRequested: jest.fn(async () => undefined) } as never,
    approvals as never,
    {
      getBySlug: jest.fn(async () => ({ id: "sop-1" })),
      getClarificationScopeInfo: jest.fn(async () => null),
    } as never,
  );
  return { svc, api, sessions, approvals };
}

function chatSession(): AgentSession {
  return {
    id: "s-chat",
    kind: "chat",
    scopeJson: { unrestricted: true },
  } as unknown as AgentSession;
}

const listTasksCall = () => ({
  id: "call-1",
  function: { name: "list_tasks", arguments: JSON.stringify({ page: 1 }) },
});

afterEach(() => resetCapabilityCallGate());

describe("ToolExecutorService · 能力调用闸接线（Wave 33 · C09）", () => {
  it("闸拒绝 ⇒ 零执行 + 可读拒绝文案 + denied 台账", async () => {
    const check = jest.fn(async () =>
      decision({
        allowed: false,
        verdict: "deny",
        judged: "deny",
        reason: "能力 kb.search 的 scope 策略为 deny（L1）",
        capabilityKey: "kb.search",
      }),
    );
    setCapabilityCallGate({ check });
    const { svc, api, sessions } = harness();

    const out = await svc.execute(chatSession(), listTasksCall(), null);

    expect(out.content).toContain("【调用被拒绝】");
    expect(out.content).toContain("deny（L1）");
    expect(api.invoke).not.toHaveBeenCalled();
    expect(check).toHaveBeenCalledWith("list_tasks", { page: 1 });
    const denied = sessions.recordToolCall.mock.calls.find(
      ([row]: Any[]) => row.status === "denied",
    );
    expect(denied).toBeDefined();
  });

  it("闸拒绝发生在 boundary 之前 ⇒ 不建审批单、不占审批键", async () => {
    setCapabilityCallGate({
      check: jest.fn(async () =>
        decision({ allowed: false, verdict: "deny", reason: "能力未授权" }),
      ),
    });
    const { svc, approvals } = harness();

    await svc.execute(chatSession(), listTasksCall(), null);

    expect(approvals.request).not.toHaveBeenCalled();
    expect(approvals.consume).not.toHaveBeenCalled();
  });

  it("闸放行 ⇒ 逐字走既有路径（执行体被调用）", async () => {
    setCapabilityCallGate({ check: jest.fn(async () => decision()) });
    const { svc, api } = harness();

    const out = await svc.execute(chatSession(), listTasksCall(), null);

    expect(out.content).not.toContain("【调用被拒绝】");
    expect(api.invoke).toHaveBeenCalledTimes(1);
  });

  it("端口未装配 ⇒ 不拦（行为逐字回退到改造前）", async () => {
    resetCapabilityCallGate();
    const { svc, api } = harness();

    const out = await svc.execute(chatSession(), listTasksCall(), null);

    expect(out.content).not.toContain("【调用被拒绝】");
    expect(api.invoke).toHaveBeenCalledTimes(1);
  });
});
