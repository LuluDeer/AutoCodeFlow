import { FindOperator } from "typeorm";

import { AgentApprovalsService } from "../agent-approvals.service";
import { AgentSessionService } from "../agent-session.service";
import { WAITING_FOR_APPROVAL_PREFIX } from "../agent-approval-waiting";

/**
 * L3 回归：审批 TTL sweep 的「还在等」判据必须与 30 天 sweep 同口径。
 *
 * 触发路径：waiting_input 会话上有一张 granted 未 consume 的 once 单 G，
 * 另一张 pending 单 P 过期被 expireStalePending 标 expired 并返回 sessionId。
 * 此时 hasPendingForSession=false（只看 pending），但 G 还在等恢复消费——
 * 若 sweep 据此把会话收敛 failed，G 永远不会被 consume（wakeup 只认
 * waiting_input）。所以跳过判据要看 pending + granted 的 once 单。
 *
 * 全部使用内存替身，不连 PG / Redis。
 */
function makeApprovals(open: { pending: boolean; granted: boolean }) {
  const hasPendingOrGrantedForSession = jest.fn(
    async (_sessionId: string) => open.pending || open.granted,
  );
  const hasPendingForSession = jest.fn(
    async (sessionId: string, includeGranted = false) =>
      includeGranted ? hasPendingOrGrantedForSession(sessionId) : open.pending,
  );
  return {
    expireStalePending: jest.fn(async () => ({
      expired: 1,
      sessionIds: ["s1"],
    })),
    hasPendingForSession,
    hasPendingOrGrantedForSession,
  };
}

function makeSweepHarness(approvals: Record<string, unknown>) {
  const sessions = {
    findOne: jest.fn(async () => ({
      id: "s1",
      status: "waiting_input",
      waitingFor: `${WAITING_FOR_APPROVAL_PREFIX} apr-s1-pending`,
    })),
  };
  const svc = new AgentSessionService(
    sessions as never,
    { find: jest.fn(async () => []) } as never,
    {
      create: jest.fn(),
      save: jest.fn(),
      find: jest.fn(),
      update: jest.fn(),
    } as never,
    { resolveBudget: jest.fn() } as never,
    { sessionFinished: jest.fn() } as never,
    null,
    approvals as never,
  );
  const finish = jest.spyOn(svc, "finish").mockResolvedValue(undefined);
  return { svc, finish };
}

describe("AgentSessionService · sweepStaleApprovals 不误杀 granted 未消费的会话", () => {
  it("pending 已过期但仍有 granted 未 consume 的 once 单 → 跳过（0，finish 未调用）", async () => {
    const approvals = makeApprovals({ pending: false, granted: true });
    const { svc, finish } = makeSweepHarness(approvals);
    const probe = jest.fn(async (_sessionId: string) => undefined);
    svc.attachApprovalWakeupProbe(probe);

    await expect(svc.sweepStaleApprovals()).resolves.toBe(0);
    expect(finish).not.toHaveBeenCalled();
    expect(approvals.hasPendingForSession).toHaveBeenCalledWith("s1", true);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith("s1");
  });

  it("pending 与 granted 都没有 → 照常收敛 failed", async () => {
    const approvals = makeApprovals({ pending: false, granted: false });
    const { svc, finish } = makeSweepHarness(approvals);

    await expect(svc.sweepStaleApprovals()).resolves.toBe(1);
    expect(finish).toHaveBeenCalledWith(
      "s1",
      "failed",
      expect.objectContaining({
        errorMessage: expect.stringContaining("审批超时"),
      }),
    );
  });

  it("仍有 pending once 单 → 仍跳过（不放宽过度）", async () => {
    const approvals = makeApprovals({ pending: true, granted: false });
    const { svc, finish } = makeSweepHarness(approvals);

    await expect(svc.sweepStaleApprovals()).resolves.toBe(0);
    expect(finish).not.toHaveBeenCalled();
  });
});

/** hasPendingForSession 的默认行为不得变化；includeGranted 仅 sweep 显式开启。 */
describe("AgentApprovalsService · hasPendingForSession(includeGranted)", () => {
  const row = (status: "pending" | "granted", scope: "once" | "session") => ({
    sessionId: "s1",
    status,
    scope,
  });

  const makeRepo = (rows: Array<Record<string, unknown>>) => ({
    find: jest.fn(
      async (options: { where: Record<string, unknown>; take?: number }) =>
        rows.filter((r) =>
          Object.entries(options.where).every(([key, expected]) => {
            if (!(expected instanceof FindOperator)) return r[key] === expected;
            if (expected.type === "in") {
              return (expected.value as unknown[]).includes(r[key]);
            }
            throw new Error(
              `unexpected FindOperator: ${String(expected.type)}`,
            );
          }),
        ),
    ),
  });

  it("默认只认 pending（既有行为不变）", async () => {
    const repo = makeRepo([row("granted", "once")]);
    const svc = new AgentApprovalsService(repo as never);

    await expect(svc.hasPendingForSession("s1")).resolves.toBe(false);
    expect(repo.find).toHaveBeenCalledWith({
      where: { sessionId: "s1", status: "pending" },
      take: 1,
    });
  });

  it("includeGranted=true 时委托 hasPendingOrGrantedForSession，认 granted 的 once 单", async () => {
    const repo = makeRepo([row("granted", "once")]);
    const svc = new AgentApprovalsService(repo as never);

    await expect(svc.hasPendingForSession("s1", true)).resolves.toBe(true);
  });

  it("includeGranted=true 也不把 scope:session 的派生授权算进来", async () => {
    const repo = makeRepo([row("granted", "session")]);
    const svc = new AgentApprovalsService(repo as never);

    await expect(svc.hasPendingForSession("s1", true)).resolves.toBe(false);
  });
});
