/**
 * R33 P1 回归：会话中止后的审批/台账收口（单测 / 内存替身，无 PG）。
 *
 * 种子是 `finish(id, "aborted")` 命中条件写后调用
 * `settleApprovalsForAbortedSession`（生产 `requestAbort` 也走这条链，并对
 * 已中止会话幂等重放一次，见 agent-event-stream.service.ts）。
 *
 * 覆盖：
 *  ① aborted：pending 审批条件写 expired(system:session-aborted) + 对应
 *    awaiting_approval 台账写成 denied + tool_call_status_changed 事件；
 *  ② 非 aborted 终态（succeeded 等）不触发审批收口；
 *  ③ 收口异常只 warn，不回滚已落库的会话终态、不阻断通知（旁路纪律）；
 *  ④ 幂等：审批命中 0 行时不做台账写；已终态再次 finish 直接返回；
 *  ⑤ 台账条件写命中 0 行时不补事件（并发输家不得写假事实）；
 *  ⑥ 旧装配（无 approvals / 替身缺方法）→ no-op。
 */
import { AgentSessionService } from "../agent-session.service";

type Any = Record<string, any>;

const SID = "22222222-2222-4222-8222-222222222222";
const KEY_A = "apr-22222222-2222-4222-8222-222222222222-aaaaaaaaaaaaaaaa";
const KEY_B = "apr-22222222-2222-4222-8222-222222222222-bbbbbbbbbbbbbbbb";

function harness(
  over: {
    sessionStatus?: string;
    expire?: { expired: number; approvalKeys: string[] };
    expireThrows?: boolean;
    withApprovals?: boolean;
    settleAffected?: number[];
    toolCallRows?: Any[];
  } = {},
) {
  let status = over.sessionStatus ?? "waiting_input";
  const sessionRow: Any = {
    id: SID,
    kind: "incident",
    status,
    totalSteps: 0,
    totalTokensIn: 0,
    totalTokensOut: 0,
    resultJson: null,
    summary: null,
    errorMessage: null,
  };
  const sessions = {
    findOne: jest.fn(async () => ({ ...sessionRow, status })),
    update: jest.fn(async () => ({ affected: 1 })),
  };
  const toolCalls = {
    find: jest.fn(
      async () =>
        over.toolCallRows ?? [
          {
            approvalId: KEY_A,
            status: "denied",
            toolCallId: "tc-a",
            toolName: "update_task",
            tier: "write",
            durationMs: 3,
            resultJson: null,
            errorMessage: "aborted",
            resultTruncated: false,
          },
        ],
    ),
    update: jest.fn(async () => ({ affected: 1 })),
  };
  if (over.settleAffected) {
    for (const affected of over.settleAffected) {
      toolCalls.update.mockResolvedValueOnce({ affected });
    }
  }
  const approvals = {
    expirePendingForSession: jest.fn(async () => {
      if (over.expireThrows) throw new Error("approval db unavailable");
      return over.expire ?? { expired: 2, approvalKeys: [KEY_A, KEY_B] };
    }),
  };
  const budget = { resolveBudget: jest.fn() };
  const notify = { sessionFinished: jest.fn(async () => undefined) };
  const svc = new AgentSessionService(
    sessions as never,
    { find: jest.fn(async () => []) } as never,
    toolCalls as never,
    budget as never,
    notify as never,
    null,
    (over.withApprovals === false ? null : approvals) as never,
  );
  (svc as Any).tryAppendEvent = jest.fn(async () => 11);
  (svc as Any).findEventSeqByRef = jest.fn(async () => 7);
  return {
    svc,
    sessions,
    toolCalls,
    approvals,
    notify,
    setStatus: (next: string) => {
      status = next;
      sessionRow.status = next;
    },
  };
}

describe("R33 中止会话审批收口 — finish(aborted)", () => {
  it("aborted：审批条件写 expired + 台账 settle denied + status_changed 事件", async () => {
    const h = harness();
    await h.svc.finish(SID, "aborted", {
      errorMessage: "已被 admin 人工中止",
      abortedBy: "admin",
    });

    // ① 审批单：只按 sessionId + pending 条件写，系统 actor 与时刻同源
    expect(h.approvals.expirePendingForSession).toHaveBeenCalledTimes(1);
    expect(h.approvals.expirePendingForSession).toHaveBeenCalledWith(
      SID,
      "system:session-aborted",
      expect.any(Date),
    );
    // ② 台账：awaiting_approval → denied 条件写，文案带审批键与中止者
    expect(h.toolCalls.update).toHaveBeenCalledTimes(2);
    expect(h.toolCalls.update).toHaveBeenNthCalledWith(
      1,
      { approvalId: KEY_A, status: "awaiting_approval" },
      expect.objectContaining({
        status: "denied",
        stateChangedAt: expect.any(Date),
        errorMessage: expect.stringContaining(KEY_A),
      }),
    );
    expect(
      (h.toolCalls.update.mock.calls[0] as Any[])[1].errorMessage,
    ).toContain("admin");
    // ③ 事件：session_finished + tool_call_status_changed(denied)，后者因果边指向 tool_call_recorded
    const appended = (h.svc as Any).tryAppendEvent.mock.calls as Array<
      [string, Any]
    >;
    const statusChanged = appended.find(
      ([, ev]) => ev.kind === "tool_call_status_changed",
    );
    expect(statusChanged?.[1]).toMatchObject({
      causedBySeq: 7,
      payload: {
        toolCallId: "tc-a",
        status: "denied",
        errorMessage: "present",
        body: { error: expect.anything() },
      },
    });
    expect(h.notify.sessionFinished).toHaveBeenCalledTimes(1);
  });

  it.each(["succeeded", "failed", "budget_exceeded"] as const)(
    "非 aborted 终态（%s）不触发审批收口",
    async (status) => {
      const h = harness();
      await h.svc.finish(SID, status);
      expect(h.approvals.expirePendingForSession).not.toHaveBeenCalled();
      expect(h.toolCalls.update).not.toHaveBeenCalled();
    },
  );

  it("收口抛错只 warn：finish 仍成功、通知照发、已有终态不回滚", async () => {
    const h = harness({ expireThrows: true });
    await expect(h.svc.finish(SID, "aborted")).resolves.toBeUndefined();
    expect(h.sessions.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: SID }),
      expect.objectContaining({ status: "aborted", waitingFor: null }),
    );
    expect(h.notify.sessionFinished).toHaveBeenCalledTimes(1);
    expect(h.toolCalls.update).not.toHaveBeenCalled();
  });

  it("幂等：审批命中 0 行时不做台账写；再次 finish 已终态直接返回", async () => {
    const h = harness({ expire: { expired: 0, approvalKeys: [] } });
    await h.svc.finish(SID, "aborted");
    expect(h.approvals.expirePendingForSession).toHaveBeenCalledTimes(1);
    expect(h.toolCalls.update).not.toHaveBeenCalled();
    expect((h.svc as Any).tryAppendEvent).toHaveBeenCalledTimes(1); // 仅 session_finished

    h.setStatus("aborted");
    await h.svc.finish(SID, "aborted");
    expect(h.approvals.expirePendingForSession).toHaveBeenCalledTimes(1);
    expect(h.notify.sessionFinished).toHaveBeenCalledTimes(1);
  });

  it("台账条件写命中 0 行（并发已 settle）时不补 status_changed 事件", async () => {
    const h = harness({
      expire: { expired: 1, approvalKeys: [KEY_A] },
      settleAffected: [0],
    });
    await h.svc.finish(SID, "aborted");
    expect(h.toolCalls.update).toHaveBeenCalledTimes(1);
    const kinds = (
      (h.svc as Any).tryAppendEvent.mock.calls as Array<[string, Any]>
    ).map(([, ev]) => ev.kind);
    expect(kinds).not.toContain("tool_call_status_changed");
    expect(h.notify.sessionFinished).toHaveBeenCalledTimes(1);
  });

  it("旧装配（approvals 缺席）→ 直接 no-op，不抛错", async () => {
    const h = harness({ withApprovals: false });
    await expect(
      h.svc.settleApprovalsForAbortedSession(SID, "admin"),
    ).resolves.toEqual({ expired: 0, settled: 0 });
    await expect(h.svc.finish(SID, "aborted")).resolves.toBeUndefined();
    expect(h.toolCalls.update).not.toHaveBeenCalled();
  });
});
