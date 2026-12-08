/**
 * R270 · 已批准重放必须消费 execute 的「consume 后补偿」信号。
 *
 * 背景：`executeToolCallGuarded` 在 r269 已会消费 `result.settle` 并复用
 * `settleAfterConsumeWriteFailure`（有界退避 + 条件 UPDATE + 幂等 + 吞错）。
 * 但 `replayApprovedToolCalls` 直接调 `toolExecutor.execute`，若双写失败则
 * settle 被丢弃、台账永久停在 in_flight。本 spec 把「重放路径也消费并收敛」
 * 钉成可执行断言，同时守住正常 / NEED_APPROVAL / 未 consume 异常的零误伤。
 *
 * 验证级别：**单测 / 内存替身**。R1–R6 用聚焦替身验证消费门控；R7 用真
 * `AgentRuntimeService` + 真 `AgentSessionService` + 内存仓储，验证生产装配点
 * 注入的回调与 guarded 同源、确实把行收敛。不证明真 PG/Redis 集成。
 */
import type { ToolCall } from "../../../ai/ai.service";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import { AgentRuntimeService } from "../agent-runtime.service";
import { toolLedger } from "../../tools/__tests__/tool-ledger.fixture";
import {
  replayApprovedToolCalls,
  type ApprovedReplayPorts,
} from "../agent-approved-replay.collaborator";

type Any = Record<string, any>;
/** execute 的最小精确签名：让 mock.calls 的元组下标在 spec 严格模式下也有类型。 */
type ExecuteImpl = (
  session: AgentSession,
  call: ToolCall,
  stepId: string | null,
  declaration?: { replayDeclared: boolean },
) => Promise<Any>;

const SESSION = "s-replay-270";
const STEP_ID = "step-270";
const TOOL_CALL = "c-270";
const TOOL = "sop_publish";
const APPROVAL = "apr-270";
const SIGNAL = {
  approvalKey: APPROVAL,
  toolName: TOOL,
  tier: "write",
  args: { sopId: "x" },
  errorMessage: "boom；授权已消耗",
  durationMs: 34,
};
const FAILED_CONTENT = "【调用失败】boom；授权已消耗";
const CALL = { id: TOOL_CALL, function: { name: TOOL, arguments: "{}" } };
const SESSION_ENTITY = {
  id: SESSION,
  kind: "chat",
  status: "waiting_input",
} as unknown as AgentSession;

function ledgerRow(status: string): Any {
  return {
    id: "row-270",
    sessionId: SESSION,
    stepId: STEP_ID,
    toolCallId: TOOL_CALL,
    toolName: TOOL,
    tier: "write",
    status,
    approvalId: APPROVAL,
    argsJson: { sopId: "x" },
    resultJson: null,
    errorMessage: null,
  };
}

/** 聚焦 collaborator：补偿口是可注入的 jest.fn，直接断言「settle 被消费」。 */
function focusedHarness(executeImpl: ExecuteImpl) {
  const row = ledgerRow("awaiting_approval");
  const sessionService = {
    listToolCalls: jest.fn(async () => [row]),
    listSteps: jest.fn(async () => [{ id: STEP_ID, toolCallsJson: [CALL] }]),
    updateToolCallByToolCallId: jest.fn(async () => true),
  };
  const approvals = {
    listForSession: jest.fn(async () => [
      { status: "granted", approvalKey: APPROVAL },
    ]),
  };
  const execute = jest.fn(executeImpl);
  const settleAfterConsumeWriteFailure = jest.fn(async () => undefined);
  const enqueueDeferredSettle = jest.fn(async () => true);
  const logger = { warn: jest.fn() };
  // 故意经 as：RED 阶段补偿口还不在 ApprovedReplayPorts 上，测试须能编译并跑到断言。
  const ports = {
    sessionService,
    approvals,
    toolExecutor: { execute, availableTools: jest.fn() },
    logger,
    settleAfterConsumeWriteFailure,
    enqueueDeferredSettle,
  } as unknown as ApprovedReplayPorts;
  return {
    ports,
    row,
    sessionService,
    execute,
    settleAfterConsumeWriteFailure,
    enqueueDeferredSettle,
    logger,
  };
}

const settleResult = (): Any => ({
  content: FAILED_CONTENT,
  truncated: false,
  settle: SIGNAL,
});

describe("R270 · 已批准重放消费 settle 并与 guarded 语义一致", () => {
  it("R1 settle 存在 ⇒ 补偿口被调用一次（同 session/call/signal），execute 声明与计数不变", async () => {
    const h = focusedHarness(async () => settleResult());

    const replayed = await replayApprovedToolCalls(h.ports, SESSION_ENTITY);

    expect(replayed).toBe(1);
    expect(h.execute).toHaveBeenCalledTimes(1);
    expect(h.execute.mock.calls[0]?.[2]).toBe(STEP_ID);
    expect(h.execute.mock.calls[0]?.[3]).toEqual({ replayDeclared: true });
    expect(h.settleAfterConsumeWriteFailure).toHaveBeenCalledTimes(1);
    expect(h.settleAfterConsumeWriteFailure).toHaveBeenCalledWith(
      SESSION,
      CALL,
      SIGNAL,
    );
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it("R2 正常成功（无 settle）⇒ 0 次补偿，replayed=1", async () => {
    const h = focusedHarness(async () => ({
      content: "ok",
      truncated: false,
    }));

    const replayed = await replayApprovedToolCalls(h.ports, SESSION_ENTITY);

    expect(replayed).toBe(1);
    expect(h.settleAfterConsumeWriteFailure).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it("R3 NEED_APPROVAL（无 settle）⇒ 0 次补偿，replayed=1", async () => {
    const h = focusedHarness(async () => ({
      content: "请人工审批",
      truncated: false,
      needsApproval: true,
    }));

    const replayed = await replayApprovedToolCalls(h.ports, SESSION_ENTITY);

    expect(replayed).toBe(1);
    expect(h.settleAfterConsumeWriteFailure).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it("R4 execute 抛异常（未 consume）⇒ 0 次补偿、replayed=0、仅既有 warn", async () => {
    const h = focusedHarness(async () => {
      throw new Error("unexpected boom");
    });

    const replayed = await replayApprovedToolCalls(h.ports, SESSION_ENTITY);

    expect(replayed).toBe(0);
    expect(h.settleAfterConsumeWriteFailure).not.toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
    expect(String(h.logger.warn.mock.calls[0]?.[0])).toContain("replay failed");
  });

  it("R5 补偿口缺省但有 settle ⇒ warn 留痕、不抛、replayed=1（不静默丢信号）", async () => {
    const h = focusedHarness(async () => settleResult());
    const ports = { ...h.ports } as Any;
    delete ports.settleAfterConsumeWriteFailure;

    const replayed = await replayApprovedToolCalls(
      ports as ApprovedReplayPorts,
      SESSION_ENTITY,
    );

    expect(replayed).toBe(1);
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
    expect(String(h.logger.warn.mock.calls[0]?.[0])).toContain("settle");
  });

  it("R6 补偿口抛错 ⇒ 吞错、replayed=1、不阻断同批调用", async () => {
    const h = focusedHarness(async () => settleResult());
    h.settleAfterConsumeWriteFailure.mockRejectedValueOnce(
      new Error("compensation port broken"),
    );

    const replayed = await replayApprovedToolCalls(h.ports, SESSION_ENTITY);

    expect(replayed).toBe(1);
    expect(h.settleAfterConsumeWriteFailure).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
  });

  it("R7 生产装配：真 runtime 注入的回调把 in_flight 行条件收敛为 error（与 guarded 同源）", async () => {
    const ledger = toolLedger();
    const sessionService = ledger.service;
    jest
      .spyOn(sessionService, "listSteps")
      .mockResolvedValue([
        { id: STEP_ID, toolCallsJson: [CALL] },
      ] as unknown as AgentStep[]);
    await sessionService.recordToolCall({
      sessionId: SESSION,
      stepId: STEP_ID,
      toolCallId: TOOL_CALL,
      toolName: TOOL,
      tier: "write",
      args: { sopId: "x" },
      status: "awaiting_approval",
      approvalId: APPROVAL,
    });
    const service = new AgentRuntimeService(
      sessionService,
      {} as never,
      {} as never,
    );
    service.setApprovals({
      listForSession: jest.fn(async () => [
        { status: "granted", approvalKey: APPROVAL },
      ]),
    } as never);
    const execute = jest.fn(async () => {
      // 模拟 consume 成功但兜底收敛写失败：行停在 in_flight，settle 回执上抛。
      ledger.rows[0].status = "in_flight";
      return settleResult();
    });
    service.setToolExecutor({
      availableTools: jest.fn(async () => []),
      execute: execute as never,
    });

    const replayed = await (service as Any).replayApprovedToolCalls(
      SESSION_ENTITY,
    );

    expect(replayed).toBe(1);
    expect(ledger.rows[0].status).toBe("error");
    // 回填字段未被冲掉（复用 guarded 的补丁形状，而非无条件写）。
    expect(ledger.rows[0].argsJson).toEqual({ sopId: "x" });
    expect(ledger.rows[0].durationMs).toBe(34);
    expect(ledger.history()).toEqual([
      ["tool_call_recorded", "awaiting_approval"],
      ["tool_call_status_changed", "error"],
    ]);
  });

  // ── r272：settle 先入列（持久标记）再补偿；缺省/自身异常都不误伤 replayed ──
  it("R8 settle 存在 ⇒ 先 enqueueDeferredSettle 再 compensate（同 session/toolCallId/signal），replayed=1 且零 warn", async () => {
    const h = focusedHarness(async () => settleResult());
    const order: string[] = [];
    h.enqueueDeferredSettle.mockImplementation(async () => {
      order.push("enqueue");
      return true;
    });
    h.settleAfterConsumeWriteFailure.mockImplementation(async () => {
      order.push("compensate");
    });

    const replayed = await replayApprovedToolCalls(h.ports, SESSION_ENTITY);

    expect(replayed).toBe(1);
    expect(order).toEqual(["enqueue", "compensate"]);
    expect(h.enqueueDeferredSettle).toHaveBeenCalledTimes(1);
    expect(h.enqueueDeferredSettle).toHaveBeenCalledWith(
      SESSION,
      TOOL_CALL,
      SIGNAL,
    );
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it("R9 enqueueDeferredSettle 缺省 ⇒ warn 留痕、compensate 照跑、replayed=1", async () => {
    const h = focusedHarness(async () => settleResult());
    const ports = { ...h.ports } as Any;
    delete ports.enqueueDeferredSettle;

    const replayed = await replayApprovedToolCalls(
      ports as ApprovedReplayPorts,
      SESSION_ENTITY,
    );

    expect(replayed).toBe(1);
    expect(h.settleAfterConsumeWriteFailure).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
    expect(String(h.logger.warn.mock.calls[0]?.[0])).toContain("enqueue");
  });

  it("R10 enqueueDeferredSettle 抛错 ⇒ 吞错只 warn、compensate 照跑、replayed=1", async () => {
    const h = focusedHarness(async () => settleResult());
    h.enqueueDeferredSettle.mockRejectedValueOnce(new Error("redis down"));

    const replayed = await replayApprovedToolCalls(h.ports, SESSION_ENTITY);

    expect(replayed).toBe(1);
    expect(h.enqueueDeferredSettle).toHaveBeenCalledTimes(1);
    expect(h.settleAfterConsumeWriteFailure).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
    expect(String(h.logger.warn.mock.calls[0]?.[0])).toContain("enqueue");
  });

  it("R11 enqueue 返回 false（Redis 入列失败）不误伤：compensate 照跑、零 warn、replayed=1", async () => {
    const h = focusedHarness(async () => settleResult());
    h.enqueueDeferredSettle.mockResolvedValueOnce(false);

    const replayed = await replayApprovedToolCalls(h.ports, SESSION_ENTITY);

    expect(replayed).toBe(1);
    expect(h.settleAfterConsumeWriteFailure).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it("R12 无 settle（正常成功）⇒ 0 次 enqueue、0 warn、replayed=1", async () => {
    const h = focusedHarness(async () => ({ content: "ok", truncated: false }));

    const replayed = await replayApprovedToolCalls(h.ports, SESSION_ENTITY);

    expect(replayed).toBe(1);
    expect(h.enqueueDeferredSettle).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
  });
});
