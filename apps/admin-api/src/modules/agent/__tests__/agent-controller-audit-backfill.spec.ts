/**
 * R288-A · 人工 deny 后审计终态回填的**接线覆盖**。
 *
 * 验收级别：单测/内存替身——只证明 controller 的 denied 分支确实调用了
 * `backfillByApprovalKey(approvalKey,'rejected')` 且失败被吞；真库回填由
 * `employee-audit-result-backfill.spec.ts` 与 `employee-ask-approval-real-pg` 证明。
 */
import { AgentController } from "../agent.controller";

const KEY = "apr-11111111-1111-4111-8111-111111111111-aaaaaaaaaaaaaaaa";
const SESSION = "11111111-1111-4111-8111-111111111111";

function harness(
  backfill: jest.Mock,
  settled = 1,
): { ctl: AgentController; sessions: Record<string, jest.Mock> } {
  const sessions = {
    settleToolCallByApprovalId: jest.fn(async () => settled),
    findEventSeqByRef: jest.fn(async () => null),
    listToolCalls: jest.fn(async () => []),
    tryAppendEvent: jest.fn(async () => 1),
    findById: jest.fn(async () => ({ id: SESSION, status: "failed" })),
  };
  const approvals = { hasPendingForSession: jest.fn(async () => false) };
  const ctl = new AgentController(
    sessions as never,
    { resolveBudget: jest.fn() } as never,
    approvals as never,
    { add: jest.fn() } as never,
    { get: jest.fn() } as never,
  );
  Object.defineProperty(ctl, "moduleRef", {
    value: {
      get: jest.fn(() => ({ backfillByApprovalKey: backfill })),
    },
  });
  return { ctl, sessions };
}

async function deny(
  ctl: AgentController,
): Promise<{ resumed: boolean; reason?: string }> {
  return await (
    ctl as unknown as {
      applyApprovalDecisionEffects(input: {
        sessionId: string;
        approvalKey: string;
        decision: "granted" | "denied";
        decidedBy: string;
        session: unknown;
      }): Promise<{ resumed: boolean; reason?: string }>;
    }
  ).applyApprovalDecisionEffects({
    sessionId: SESSION,
    approvalKey: KEY,
    decision: "denied",
    decidedBy: "alice",
    session: { id: SESSION, status: "waiting_input" },
  });
}

describe("R288-A · controller deny 分支的审计终态回填", () => {
  it("按 approvalKey 回填 rejected，且发生在 settle 之后", async () => {
    const order: string[] = [];
    const backfill = jest.fn(async (key: string, status: string) => {
      order.push(`backfill:${key}:${status}`);
      return 1;
    });
    const { ctl, sessions } = harness(backfill);
    sessions.settleToolCallByApprovalId.mockImplementation(async () => {
      order.push("settle");
      return 1;
    });

    await deny(ctl);

    expect(backfill).toHaveBeenCalledTimes(1);
    expect(backfill).toHaveBeenCalledWith(KEY, "rejected");
    expect(order).toEqual(["settle", `backfill:${KEY}:rejected`]);
  });

  it("回填抛错：deny 返回值、settle 副作用与调用次序逐字不变", async () => {
    const order: string[] = [];
    const failing = jest.fn(async () => {
      order.push("backfill:throw");
      throw new Error("db down");
    });
    const okBackfill = jest.fn(async () => {
      order.push("backfill:ok");
      return 1;
    });
    const failedHarness = harness(failing);
    const controlHarness = harness(okBackfill);
    for (const { sessions } of [failedHarness, controlHarness]) {
      sessions.settleToolCallByApprovalId.mockImplementation(async () => {
        order.push("settle");
        return 1;
      });
    }

    const failedResult = await deny(failedHarness.ctl);

    expect(failing).toHaveBeenCalledTimes(1);
    expect(failing).toHaveBeenCalledWith(KEY, "rejected");
    // 回填发生在 settle 之后；回填抛错不能让 settle 消失或提前。
    expect(order.slice(0, 2)).toEqual(["settle", "backfill:throw"]);
    expect(
      failedHarness.sessions.settleToolCallByApprovalId,
    ).toHaveBeenCalledWith(
      KEY,
      "denied",
      `已被 alice 人工拒绝（审批单 ${KEY}）——不得重试同一调用`,
    );

    const controlResult = await deny(controlHarness.ctl);
    expect(failedResult).toEqual(controlResult);
    expect(failedResult).toEqual({
      resumed: false,
      reason: "会话不在 waiting_input（failed），未自动恢复",
    });
    expect(
      controlHarness.sessions.settleToolCallByApprovalId.mock.calls,
    ).toEqual(failedHarness.sessions.settleToolCallByApprovalId.mock.calls);
    expect(controlHarness.sessions.tryAppendEvent.mock.calls).toEqual(
      failedHarness.sessions.tryAppendEvent.mock.calls,
    );
  });

  it("ModuleRef.get 自身抛错也被吞：deny 返回值与 settle 不变", async () => {
    const { ctl, sessions } = harness(jest.fn());
    Object.defineProperty(ctl, "moduleRef", {
      value: {
        get: jest.fn(() => {
          throw new Error("di down");
        }),
      },
    });

    await expect(deny(ctl)).resolves.toEqual({
      resumed: false,
      reason: "会话不在 waiting_input（failed），未自动恢复",
    });
    expect(sessions.settleToolCallByApprovalId).toHaveBeenCalledTimes(1);
  });

  it("ModuleRef 缺席（既有定位装配）时安全 no-op", async () => {
    const { ctl } = harness(jest.fn());
    Object.defineProperty(ctl, "moduleRef", { value: null });

    await deny(ctl);
    expect(ctl).toBeDefined();
  });
});
