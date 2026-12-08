/**
 * r269：`executeToolCallGuarded` 的 **return 后门控补偿**。
 *
 * 只有当 `execute` 返回的进程内 `settle` 信号存在时才做条件 UPDATE 收敛：
 *   · 有界重试 [0,100,300]ms，覆盖「DB 短暂恢复」；
 *   · 命中 ⇒ 幂等收敛为 error；0 行 ⇒ no-op；全失败 ⇒ 不抛、不改返回文案；
 *   · `settle` 缺省 ⇒ 0 次补偿写（关键反误伤：「结果未知」的 in_flight 必须保留）。
 *
 * 用真实 `AgentSessionService` + 内存仓储替身，断言真实行状态与事件序列。
 *
 * r272-A 追加（入列口）：guarded 在 settle 后、有界重试前 best-effort enqueue；
 * 入列失败不阻断补偿；replay 装配点把同一 outbox 的 enqueue 回调传给 collaborator。
 */
// collaborator 在 A 切片只验「装配点传了回调」；该 spec 从不调用 run()，mock 不影响既有 G 用例。
jest.mock("../agent-approved-replay.collaborator", () => ({
  replayApprovedToolCalls: jest.fn(async () => 0),
}));

import { replayApprovedToolCalls as replayMock } from "../agent-approved-replay.collaborator";
import { AgentRuntimeService } from "../agent-runtime.service";
import { toolLedger } from "../../tools/__tests__/tool-ledger.fixture";
import type { AgentToolCallStatus } from "../../entities/agent-tool-call.entity";

type Any = Record<string, any>;

const SESSION = "s-1";
const TOOL_CALL = "c1";
const APPROVAL = "apr-1";
const SIGNAL = {
  approvalKey: APPROVAL,
  toolName: "sop_publish",
  tier: "write",
  args: { sopId: "x" },
  errorMessage: "boom；授权已消耗",
  durationMs: 34,
};
const FAILED_CONTENT = "【调用失败】boom；授权已消耗";

async function seed(
  ledger: ReturnType<typeof toolLedger>,
  status: AgentToolCallStatus,
) {
  await ledger.service.recordToolCall({
    sessionId: SESSION,
    stepId: null,
    toolCallId: TOOL_CALL,
    toolName: "sop_publish",
    tier: "write",
    args: { sopId: "x" },
    status,
    approvalId: APPROVAL,
    durationMs: 12,
  });
}

function harness() {
  const ledger = toolLedger();
  // 必须把**真实 service 实例**直接交给 runtime，并在同一实例上 spy：
  // 把 spy 函数复制到别的普通对象会在调用时丢掉 `this`（this.toolCalls undefined）。
  const sessionService = ledger.service as Any;
  const recordToolCall = jest.spyOn(sessionService, "recordToolCall");
  const updateToolCallByToolCallId = jest.spyOn(
    sessionService,
    "updateToolCallByToolCallId",
  );
  const service = new AgentRuntimeService(
    sessionService as never,
    {} as never,
    {} as never,
  );
  const execute = jest.fn(async (): Promise<Any> => ({
    content: FAILED_CONTENT,
    truncated: false,
  }));
  service.setToolExecutor({
    availableTools: jest.fn(async () => []),
    execute: execute as never,
  });
  const call = {
    id: TOOL_CALL,
    function: { name: "sop_publish", arguments: "{}" },
  };
  const outbox = {
    enqueue: jest.fn(async () => true),
  };
  const guarded = () =>
    (service as any).executeToolCallGuarded(
      { id: SESSION },
      call,
      null,
    ) as Promise<Any>;
  return {
    service,
    ledger,
    sessionService,
    recordToolCall,
    updateToolCallByToolCallId,
    execute,
    outbox,
    guarded,
  };
}

describe("r269 · executeToolCallGuarded 有界补偿（settle 门控）", () => {
  it("G1 settle 存在且首次 UPDATE 命中 ⇒ 1 次条件写；谓词含 expectedStatus/expectedApprovalId；返回值剥离 settle", async () => {
    const h = harness();
    await seed(h.ledger, "in_flight");
    h.execute.mockResolvedValueOnce({
      content: FAILED_CONTENT,
      truncated: false,
      settle: SIGNAL,
    });

    const out = await h.guarded();

    const spy = h.sessionService.updateToolCallByToolCallId;
    expect(spy).toHaveBeenCalledTimes(1);
    const [sid, tid, patch] = (spy as any).mock.calls[0] as Any[];
    expect(sid).toBe(SESSION);
    expect(tid).toBe(TOOL_CALL);
    expect(patch).toMatchObject({
      status: "error",
      toolName: "sop_publish",
      tier: "write",
      args: { sopId: "x" },
      errorMessage: SIGNAL.errorMessage,
      durationMs: 34,
      expectedStatus: "in_flight",
      expectedApprovalId: APPROVAL,
      causedBySeq: null,
    });
    expect(out).not.toHaveProperty("settle");
    expect(out.content).toBe(FAILED_CONTENT);
    expect(h.ledger.rows[0].status).toBe("error");
    expect(h.ledger.history()).toEqual([
      ["tool_call_recorded", "in_flight"],
      ["tool_call_status_changed", "error"],
    ]);
  });

  it("G2 首次抛错、第二次命中 ⇒ 恰好 2 次写；退避不阻塞超过 ~600ms；返回内容不变", async () => {
    const h = harness();
    await seed(h.ledger, "in_flight");
    h.execute.mockResolvedValueOnce({
      content: FAILED_CONTENT,
      truncated: false,
      settle: SIGNAL,
    });
    const spy = h.sessionService.updateToolCallByToolCallId;
    spy.mockImplementationOnce(async () => {
      throw new Error("db down");
    });

    const started = Date.now();
    const out = await h.guarded();

    expect(spy).toHaveBeenCalledTimes(2);
    expect(Date.now() - started).toBeLessThan(600);
    expect(out.content).toBe(FAILED_CONTENT);
    expect(out).not.toHaveProperty("settle");
    expect(h.ledger.rows[0].status).toBe("error");
  });

  it("G3 三次全抛错 ⇒ 不抛；返回 content 与 executor 一致；error 日志含 session/tool/approvalKey", async () => {
    const h = harness();
    await seed(h.ledger, "in_flight");
    h.execute.mockResolvedValueOnce({
      content: FAILED_CONTENT,
      truncated: false,
      settle: SIGNAL,
    });
    const spy = h.sessionService.updateToolCallByToolCallId;
    spy.mockImplementation(async () => {
      throw new Error("db still down");
    });
    const errLog = jest
      .spyOn((h.service as Any).logger, "error")
      .mockImplementation(() => undefined);

    const out = await h.guarded();

    expect(spy).toHaveBeenCalledTimes(3);
    expect(out.content).toBe(FAILED_CONTENT);
    expect(out).not.toHaveProperty("settle");
    expect(
      errLog.mock.calls.some((args: Any[]) => {
        const line = args.map(String).join(" ");
        return (
          line.includes(SESSION) &&
          line.includes("sop_publish") &&
          line.includes(APPROVAL)
        );
      }),
    ).toBe(true);
    // DB 全失败不改变台账行，也不叠加异常
    expect(h.ledger.rows[0].status).toBe("in_flight");
    errLog.mockRestore();
  });

  it("G4 返回 settle 但行已是 error（0 行命中）⇒ 1 次写、无重复事件、无 error 日志升级", async () => {
    const h = harness();
    await seed(h.ledger, "error");
    h.execute.mockResolvedValueOnce({
      content: FAILED_CONTENT,
      truncated: false,
      settle: SIGNAL,
    });
    const errLog = jest
      .spyOn((h.service as Any).logger, "error")
      .mockImplementation(() => undefined);

    const out = await h.guarded();

    expect(h.sessionService.updateToolCallByToolCallId).toHaveBeenCalledTimes(
      1,
    );
    expect(out.content).toBe(FAILED_CONTENT);
    expect(errLog).not.toHaveBeenCalled();
    expect(h.ledger.history()).toEqual([["tool_call_recorded", "error"]]);
    errLog.mockRestore();
  });

  it("G5 settle 缺省（「结果未知」in_flight）⇒ 0 次补偿写，行保持 in_flight", async () => {
    const h = harness();
    await seed(h.ledger, "in_flight");
    const unknown = "【结果未知】副作用可能已发生，请先核实";
    h.execute.mockResolvedValueOnce({ content: unknown, truncated: false });

    const out = await h.guarded();

    expect(h.sessionService.updateToolCallByToolCallId).not.toHaveBeenCalled();
    expect(out.content).toBe(unknown);
    expect(h.ledger.rows[0].status).toBe("in_flight");
    expect(h.ledger.history()).toEqual([["tool_call_recorded", "in_flight"]]);
  });

  it("G6 executor 抛异常（未 consume）⇒ 仍走既有 recordToolCall 兜底；0 次补偿写；返回原文案", async () => {
    const h = harness();
    h.execute.mockRejectedValueOnce(new Error("unexpected boom"));

    const out = await h.guarded();

    expect(h.sessionService.updateToolCallByToolCallId).not.toHaveBeenCalled();
    expect(h.sessionService.recordToolCall).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "error",
        errorMessage: expect.stringContaining("unexpected"),
      }),
    );
    expect(out.content).toContain("【调用失败】");
    expect(out).not.toHaveProperty("settle");
  });
});

describe("r272-A · executeToolCallGuarded 入列口（best-effort）", () => {
  it("A1 settle 存在 ⇒ enqueue 在 settleAfterConsumeWriteFailure（首次 UPDATE）之前调用，参数含 session/toolCall/signal", async () => {
    const h = harness();
    await seed(h.ledger, "in_flight");
    h.execute.mockResolvedValueOnce({
      content: FAILED_CONTENT,
      truncated: false,
      settle: SIGNAL,
    });
    (h.service as any).setDeferredSettleOutbox(h.outbox as never);

    await h.guarded();

    expect(h.outbox.enqueue).toHaveBeenCalledTimes(1);
    expect(h.outbox.enqueue).toHaveBeenCalledWith(SESSION, TOOL_CALL, SIGNAL);
    expect(h.sessionService.updateToolCallByToolCallId).toHaveBeenCalledTimes(
      1,
    );
    const enqueueOrder = (h.outbox.enqueue as jest.Mock).mock
      .invocationCallOrder[0];
    const updateOrder = (
      h.sessionService.updateToolCallByToolCallId as jest.Mock
    ).mock.invocationCallOrder[0];
    expect(enqueueOrder).toBeLessThan(updateOrder);
  });

  it("A2 enqueue 抛错 ⇒ 补偿照常执行、content 不变、不叠加异常", async () => {
    const h = harness();
    await seed(h.ledger, "in_flight");
    h.execute.mockResolvedValueOnce({
      content: FAILED_CONTENT,
      truncated: false,
      settle: SIGNAL,
    });
    h.outbox.enqueue.mockRejectedValueOnce(new Error("redis down"));
    (h.service as any).setDeferredSettleOutbox(h.outbox as never);

    const out = await h.guarded();

    expect(h.sessionService.updateToolCallByToolCallId).toHaveBeenCalledTimes(
      1,
    );
    expect(out.content).toBe(FAILED_CONTENT);
    expect(out).not.toHaveProperty("settle");
    expect(h.ledger.rows[0].status).toBe("error");
  });

  it("A3 replayApprovedToolCalls 装配点 ⇒ 给 collaborator 传 enqueueDeferredSettle（同一 outbox）", async () => {
    const h = harness();
    (h.service as any).setDeferredSettleOutbox(h.outbox as never);
    h.service.setApprovals({ listForSession: async () => [] });
    (replayMock as jest.Mock).mockClear();

    await (h.service as any).replayApprovedToolCalls({ id: SESSION });

    expect(replayMock).toHaveBeenCalledTimes(1);
    const ports = (replayMock as jest.Mock).mock.calls[0][0];
    expect(typeof ports.enqueueDeferredSettle).toBe("function");
    await expect(
      ports.enqueueDeferredSettle(SESSION, TOOL_CALL, SIGNAL),
    ).resolves.toBe(true);
    expect(h.outbox.enqueue).toHaveBeenCalledWith(SESSION, TOOL_CALL, SIGNAL);
  });
});
