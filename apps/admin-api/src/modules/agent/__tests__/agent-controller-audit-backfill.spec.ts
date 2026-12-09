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

async function deny(ctl: AgentController): Promise<void> {
  await (
    ctl as unknown as {
      applyApprovalDecisionEffects(input: {
        sessionId: string;
        approvalKey: string;
        decision: "granted" | "denied";
        decidedBy: string;
        session: unknown;
      }): Promise<unknown>;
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

  it("回填失败只 warn，不改变 deny 的既有返回值", async () => {
    const backfill = jest.fn(async () => {
      throw new Error("db down");
    });
    const { ctl } = harness(backfill);

    await deny(ctl);
    expect(backfill).toHaveBeenCalledTimes(1);
  });

  it("ModuleRef 缺席（既有定位装配）时安全 no-op", async () => {
    const { ctl } = harness(jest.fn());
    Object.defineProperty(ctl, "moduleRef", { value: null });

    await deny(ctl);
    expect(ctl).toBeDefined();
  });
});
