/**
 * R289 · 审批 TTL sweep 中 audit 回填的旁路纪律。
 *
 * 从 `agent-session.service.spec.ts` 拆出：原文件已达 size baseline 顶格，
 * 新增用例留在原文件会触发 ratchet 红。证明 backfill 抛错不改变 sweep 的
 * 返回值、会话收敛副作用与完成通知（单测/内存替身级别）。
 */
import { AgentSessionService } from "../agent-session.service";

/** 与 `agent-session.service.spec.ts` 同款的定位参数装配（不引依赖、不改产品代码）。 */
function makeService(opts: {
  sessions: Record<string, jest.Mock>;
  approvals: Record<string, jest.Mock> | null;
  notify?: Record<string, jest.Mock>;
}) {
  return new AgentSessionService(
    opts.sessions as never,
    { find: jest.fn(async () => []) } as never,
    {
      create: jest.fn(),
      save: jest.fn(),
      find: jest.fn(),
      update: jest.fn(),
    } as never,
    { resolveBudget: jest.fn() } as never,
    (opts.notify ?? { sessionFinished: jest.fn() }) as never,
    null,
    (opts.approvals ?? null) as never,
  );
}

describe("R289 · TTL sweep 审计回填失败的旁路纪律", () => {
  it("backfillRejectedBySessionIds 抛错：TTL sweep 返回值与会话收敛副作用不变", async () => {
    const makeHarness = (backfill: jest.Mock) => {
      const sessions = {
        findOne: jest.fn(async () => ({
          id: "s1",
          kind: "ops_watch",
          status: "waiting_input",
          waitingFor: "等待审批 apr-s1-x",
          totalSteps: 3,
          totalTokensIn: 10,
          totalTokensOut: 5,
          resultJson: null,
          summary: null,
        })),
        update: jest.fn(async () => ({ affected: 1 })),
      };
      const notify = { sessionFinished: jest.fn(async () => undefined) };
      const svc = makeService({
        sessions,
        notify,
        approvals: {
          expireStalePending: jest.fn(async () => ({
            expired: 1,
            sessionIds: ["s1"],
          })),
          hasPendingForSession: jest.fn(async () => false),
        },
      });
      svc.attachAuditResultBackfill({
        backfillRejectedBySessionIds: backfill,
      } as never);
      return { svc, sessions, notify };
    };

    const failingBackfill = jest.fn(async () => {
      throw new Error("db down");
    });
    const okBackfill = jest.fn(async () => 0);
    const failed = makeHarness(failingBackfill);
    const control = makeHarness(okBackfill);
    const now = new Date("2026-01-01T00:00:00.000Z");

    const failedResult = await failed.svc.sweepStaleApprovals(now);
    const controlResult = await control.svc.sweepStaleApprovals(now);

    expect(failedResult).toBe(1);
    expect(failedResult).toBe(controlResult);
    expect(failingBackfill).toHaveBeenCalledWith(["s1"], now);
    expect(failed.sessions.findOne.mock.calls).toEqual(
      control.sessions.findOne.mock.calls,
    );
    const withoutClock = (calls: unknown[][]) =>
      calls.map((args) =>
        args.map((value) => {
          if (!value || typeof value !== "object") return value;
          const { finishedAt: _finishedAt, ...rest } = value as Record<
            string,
            unknown
          >;
          return rest;
        }),
      );
    expect(withoutClock(failed.sessions.update.mock.calls)).toEqual(
      withoutClock(control.sessions.update.mock.calls),
    );
    expect(failed.sessions.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s1" }),
      expect.objectContaining({
        status: "failed",
        errorMessage: expect.stringContaining("审批超时"),
      }),
    );
    expect(failed.notify.sessionFinished).toHaveBeenCalledTimes(1);
  });

  it("无过期单时连抛错端口都不触达，sweep 返回 0", async () => {
    const sessions = { findOne: jest.fn(), update: jest.fn() };
    const svc = makeService({
      sessions,
      approvals: {
        expireStalePending: jest.fn(async () => ({
          expired: 0,
          sessionIds: [],
        })),
        hasPendingForSession: jest.fn(),
      },
    });
    const backfill = jest.fn(async () => {
      throw new Error("db down");
    });
    svc.attachAuditResultBackfill({
      backfillRejectedBySessionIds: backfill,
    } as never);

    await expect(svc.sweepStaleApprovals()).resolves.toBe(0);
    expect(backfill).not.toHaveBeenCalled();
    expect(sessions.findOne).not.toHaveBeenCalled();
  });
});
