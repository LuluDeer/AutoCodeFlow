import { AgentApprovalsService } from "../agent-approvals.service";
import type { AgentApproval } from "../../entities/agent-approval.entity";
import type { AgentEventInput } from "../../entities/agent-event.entity";

/**
 * Wave 60 · R16 净室：审批结算结果的**幂等重推**（repushDecision）。
 *
 * 钉住三件事：
 *   ① 缺失事件才补写（已存在即 already_present，不重复写）；
 *   ② 只处理 granted / denied / consumed 三种决定态；
 *   ③ 旁路失败（无端口 / 查重失败 / 写失败）一律 skipped，不抛。
 */

function row(over: Partial<AgentApproval> = {}): AgentApproval {
  return {
    id: "ap-1",
    approvalKey: "apr-s-1-abc",
    sessionId: "s-1",
    toolName: "update_task",
    status: "granted",
    scope: "once",
    decidedBy: "alice",
    decidedAt: new Date("2026-12-29T02:00:00.000Z"),
    consumedAt: null,
    revokedAt: null,
    createdAt: new Date("2026-12-29T01:00:00.000Z"),
    ...over,
  } as unknown as AgentApproval;
}

function makeSvc(opts: { row: AgentApproval | null; query?: jest.Mock }) {
  const query =
    opts.query ?? jest.fn(async () => [] as Array<{ seq?: number | string }>);
  const repo = {
    findOne: jest.fn(async () => opts.row),
    manager: { query },
  };
  const svc = new AgentApprovalsService(repo as never);
  return { svc, query };
}

function sink() {
  const seen: Array<{ sessionId: string; event: AgentEventInput }> = [];
  let nextSeq = 5;
  const tryAppendEvent = jest.fn(
    async (sessionId: string, event: AgentEventInput) => {
      seen.push({ sessionId, event });
      return nextSeq++;
    },
  );
  return { seen, tryAppendEvent };
}

describe("AgentApprovalsService.repushDecision · 幂等重推", () => {
  it("事件缺失 ⇒ 补写一条 approval_decided（granted，带批准人与同一时刻）", async () => {
    const { svc } = makeSvc({ row: row() });
    const s = sink();
    svc.attachEventSink(s);

    const out = await svc.repushDecision("apr-s-1-abc");
    expect(out).toEqual({ outcome: "repushed", seq: 5 });
    expect(s.seen).toHaveLength(1);
    expect(s.seen[0].sessionId).toBe("s-1");
    expect(s.seen[0].event.kind).toBe("approval_decided");
    expect(s.seen[0].event.payload).toEqual({
      approvalKey: "apr-s-1-abc",
      status: "granted",
      decidedBy: "alice",
      decidedAt: "2026-12-29T02:00:00.000Z",
    });
  });

  it("重复重推不重复写：已存在同 (approvalKey, status) 事件 ⇒ already_present 且不再写", async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ seq: 9 }]);
    const { svc } = makeSvc({ row: row(), query });
    const s = sink();
    svc.attachEventSink(s);

    const first = await svc.repushDecision("apr-s-1-abc");
    const second = await svc.repushDecision("apr-s-1-abc");
    expect(first.outcome).toBe("repushed");
    expect(second).toEqual({ outcome: "already_present", seq: 9 });
    expect(s.tryAppendEvent).toHaveBeenCalledTimes(1);
    // 查重键：sessionId + approvalKey + status
    expect(query.mock.calls[0][1]).toEqual(["s-1", "apr-s-1-abc", "granted"]);
  });

  it("consumed ⇒ decidedBy=null、decidedAt=consumedAt", async () => {
    const consumedAt = new Date("2026-12-29T03:00:00.000Z");
    const { svc } = makeSvc({
      row: row({ status: "consumed", consumedAt }),
    });
    const s = sink();
    svc.attachEventSink(s);

    await svc.repushDecision("apr-s-1-abc");
    expect(s.seen[0].event.payload).toEqual({
      approvalKey: "apr-s-1-abc",
      status: "consumed",
      decidedBy: null,
      decidedAt: consumedAt.toISOString(),
    });
  });

  it("denied ⇒ status=denied，决定人随事件走", async () => {
    const { svc } = makeSvc({
      row: row({ status: "denied", decidedBy: "bob" }),
    });
    const s = sink();
    svc.attachEventSink(s);
    await svc.repushDecision("apr-s-1-abc");
    expect(s.seen[0].event.payload).toMatchObject({
      status: "denied",
      decidedBy: "bob",
    });
  });

  it("非决定态（pending / expired / revoked）⇒ skipped，不查重也不写", async () => {
    for (const status of ["pending", "expired", "revoked"] as const) {
      const { svc, query } = makeSvc({ row: row({ status }) });
      const s = sink();
      svc.attachEventSink(s);
      const out = await svc.repushDecision("apr-s-1-abc");
      expect(out).toEqual({
        outcome: "skipped",
        reason: `not_decidable:${status}`,
      });
      expect(query).not.toHaveBeenCalled();
      expect(s.tryAppendEvent).not.toHaveBeenCalled();
    }
  });

  it("单据不存在 ⇒ skipped missing；无事件端口 ⇒ skipped no_sink", async () => {
    const missing = makeSvc({ row: null });
    expect(await missing.svc.repushDecision("apr-x")).toEqual({
      outcome: "skipped",
      reason: "missing",
    });

    const noSink = makeSvc({ row: row() });
    expect(await noSink.svc.repushDecision("apr-s-1-abc")).toEqual({
      outcome: "skipped",
      reason: "no_sink",
    });
  });

  it("查重失败 / 写失败 ⇒ skipped（旁路不抛）", async () => {
    const failingQuery = jest.fn(async () => {
      throw new Error("db down");
    });
    const a = makeSvc({ row: row(), query: failingQuery });
    const sa = sink();
    a.svc.attachEventSink(sa);
    expect(await a.svc.repushDecision("apr-s-1-abc")).toEqual({
      outcome: "skipped",
      reason: "lookup_failed",
    });
    expect(sa.tryAppendEvent).not.toHaveBeenCalled();

    const b = makeSvc({ row: row() });
    const sb = {
      tryAppendEvent: jest.fn(async () => null),
    };
    b.svc.attachEventSink(sb);
    expect(await b.svc.repushDecision("apr-s-1-abc")).toEqual({
      outcome: "skipped",
      reason: "append_failed",
    });
  });
});
