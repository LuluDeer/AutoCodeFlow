/**
 * R272 · 延迟 settle outbox 的 cron 第四段清扫（单测 / 内存替身）。
 *
 * 钉两件事：
 *  ① 接线：`handleStaleRunningSweep` 必须在既有三段之后调用第四段，且单段失败
 *     互不拖挂；Leader 门禁对第四段同样生效；outbox 缺席时整段 no-op（0 次 DB 写）。
 *  ② 契约：第四段把 outbox 的每条 entry 交给 `updateToolCallByToolCallId`，且补丁
 *     必须带 `expectedStatus='in_flight'` + `expectedApprovalId=signal.approvalKey`
 *     两道幂等闸；命中(true) / 0 行(false) 都由 drain ack，回调抛错必须透传，
 *     由 drain 保留记录到下轮。
 *
 * 验证级别：**单测 / 内存替身**。drain 用按切片 A 语义实现的 fake，不证明真 Redis
 * 成员持久化，也不证明真 PG 的 UPDATE 落行；那两级由切片 A 的 outbox spec 与
 * 后续真栈验收覆盖。
 */
import type { AgentToolTier } from "../../entities/agent-tool-call.entity";
import { AgentSessionService } from "../agent-session.service";

type Any = Record<string, any>;

const SESSION = "s-deferred-272";
const TOOL_CALL = "c-deferred-272";
const APPROVAL = "apr-deferred-272";
const SIGNAL = {
  approvalKey: APPROVAL,
  toolName: "sop_publish",
  tier: "write" as AgentToolTier,
  args: { sopId: "x" },
  errorMessage: "boom；授权已消耗",
  durationMs: 34,
};
const ENTRY = {
  sessionId: SESSION,
  toolCallId: TOOL_CALL,
  signal: SIGNAL,
  enqueuedAt: 1_700_000_000_000,
};

/** 按切片 A 语义的 drain 替身：resolve(true/false) 都 ack，throw 保留。 */
function fakeOutbox(entries: Any[] = []) {
  const pending = [...entries];
  const acked: Any[] = [];
  const drain = jest.fn(
    async (now: number, settle: (entry: Any) => Promise<boolean>) => {
      let settled = 0;
      let failed = 0;
      for (const entry of [...pending]) {
        try {
          const hit = await settle(entry);
          if (hit) settled += 1;
          pending.splice(pending.indexOf(entry), 1);
          acked.push(entry);
        } catch {
          failed += 1;
        }
      }
      return { scanned: entries.length, settled, acked: acked.length, failed };
    },
  );
  return { drain, pending, acked };
}

function makeSvc(options: { leader?: boolean; entries?: Any[] } = {}) {
  const entries = options.entries ?? [];
  const sessions = { find: jest.fn(async () => []), update: jest.fn() };
  const steps = { find: jest.fn(async () => []) };
  const toolCalls = { update: jest.fn(async () => ({ affected: 0 })) };
  const budgetService = { resolveBudget: jest.fn(() => ({})) };
  const notify = { staleSweepConverged: jest.fn(async () => undefined) };
  const svc = new AgentSessionService(
    sessions as never,
    steps as never,
    toolCalls as never,
    budgetService as never,
    notify as never,
    { isLeader: options.leader ?? true } as never,
    null,
  );
  const running = jest.spyOn(svc, "sweepStaleRunning").mockResolvedValue([]);
  const approvals = jest.spyOn(svc, "sweepStaleApprovals").mockResolvedValue(0);
  const abandoned = jest
    .spyOn(svc, "sweepAbandonedWaitingInput")
    .mockResolvedValue(0);
  const update = jest
    .spyOn(svc, "updateToolCallByToolCallId")
    .mockResolvedValue(true);
  const outbox = fakeOutbox(entries);
  if (entries.length > 0 || options.entries) {
    svc.attachDeferredSettleOutbox(outbox as never);
  }
  return {
    svc,
    sessions,
    toolCalls,
    running,
    approvals,
    abandoned,
    update,
    outbox,
  };
}

describe("R272 · 延迟 settle 的 cron 第四段清扫", () => {
  it("Q1 Leader 命中：一次 cron 依次驱动四段，第四段排最后且真的读 outbox", async () => {
    const h = makeSvc({ entries: [ENTRY] });

    await h.svc.handleStaleRunningSweep();

    expect(h.running).toHaveBeenCalledTimes(1);
    expect(h.approvals).toHaveBeenCalledTimes(1);
    expect(h.abandoned).toHaveBeenCalledTimes(1);
    expect(h.outbox.drain).toHaveBeenCalledTimes(1);
    const order = [h.running, h.approvals, h.abandoned, h.outbox.drain].map(
      (m) => m.mock.invocationCallOrder[0],
    );
    expect(order[0]).toBeLessThan(order[1]!);
    expect(order[1]).toBeLessThan(order[2]!);
    expect(order[2]).toBeLessThan(order[3]!);
  });

  it("Q2 outbox 缺席 ⇒ 第四段 no-op，零次 updateToolCallByToolCallId / 零次仓储写", async () => {
    const h = makeSvc();

    await expect(h.svc.handleStaleRunningSweep()).resolves.toBeUndefined();
    await expect(h.svc.sweepDeferredToolSettles()).resolves.toBe(0);

    expect(h.running).toHaveBeenCalledTimes(1);
    expect(h.update).not.toHaveBeenCalled();
    expect(h.toolCalls.update).not.toHaveBeenCalled();
  });

  it("Q3 条件谓词：补丁逐字带 in_flight / approvalKey 闸与 settle 回填字段，causedBySeq=null", async () => {
    const h = makeSvc({ entries: [ENTRY] });

    await expect(h.svc.sweepDeferredToolSettles()).resolves.toBe(1);

    expect(h.outbox.drain).toHaveBeenCalledTimes(1);
    expect(typeof h.outbox.drain.mock.calls[0]?.[0]).toBe("number");
    expect(h.update).toHaveBeenCalledTimes(1);
    expect(h.update).toHaveBeenCalledWith(SESSION, TOOL_CALL, {
      toolName: SIGNAL.toolName,
      tier: SIGNAL.tier,
      args: SIGNAL.args,
      status: "error",
      errorMessage: SIGNAL.errorMessage,
      durationMs: SIGNAL.durationMs,
      expectedStatus: "in_flight",
      expectedApprovalId: SIGNAL.approvalKey,
      causedBySeq: null,
    });
  });

  it("Q4 0 行命中(false) 也 ack，方法不抛、返回 0", async () => {
    const h = makeSvc({ entries: [ENTRY] });
    h.update.mockResolvedValueOnce(false);

    await expect(h.svc.sweepDeferredToolSettles()).resolves.toBe(0);

    expect(h.update).toHaveBeenCalledTimes(1);
    expect(h.outbox.acked).toHaveLength(1);
    expect(h.outbox.pending).toHaveLength(0);
  });

  it("Q5 条件 UPDATE 抛错 ⇒ 透传给 drain 保留记录，方法本身不抛", async () => {
    const h = makeSvc({ entries: [ENTRY] });
    h.update.mockRejectedValueOnce(new Error("db still down"));

    await expect(h.svc.sweepDeferredToolSettles()).resolves.toBe(0);

    expect(h.update).toHaveBeenCalledTimes(1);
    expect(h.outbox.acked).toHaveLength(0);
    expect(h.outbox.pending).toHaveLength(1);
  });

  it.each([
    "sweepStaleRunning",
    "sweepStaleApprovals",
    "sweepAbandonedWaitingInput",
  ])("Q6 前三段任一段（%s）抛错仍跑第四段，cron 不 reject", async (name) => {
    const h = makeSvc({ entries: [ENTRY] });
    const errorSpy = jest
      .spyOn((h.svc as Any).logger, "error")
      .mockImplementation(() => {});
    (h.svc as Any)[name].mockRejectedValueOnce(new Error(`${name} down`));

    await expect(h.svc.handleStaleRunningSweep()).resolves.toBeUndefined();

    expect(h.outbox.drain).toHaveBeenCalledTimes(1);
    expect(h.update).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain(name);
  });

  it("Q7 Leader 未命中：第四段 0 次 outbox 读，零写", async () => {
    const h = makeSvc({ leader: false, entries: [ENTRY] });

    await h.svc.handleStaleRunningSweep();

    expect(h.outbox.drain).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
    expect(h.toolCalls.update).not.toHaveBeenCalled();
  });

  it("Q8 attachDeferredSettleOutbox 可写：装上后第四段立即生效", async () => {
    const h = makeSvc();
    expect((h.svc as Any).deferredSettleOutbox).toBeNull();

    h.svc.attachDeferredSettleOutbox(h.outbox as never);

    expect((h.svc as Any).deferredSettleOutbox).toBe(h.outbox);
    await expect(h.svc.sweepDeferredToolSettles()).resolves.toBe(0);
    expect(h.outbox.drain).toHaveBeenCalledTimes(1);
  });
});
