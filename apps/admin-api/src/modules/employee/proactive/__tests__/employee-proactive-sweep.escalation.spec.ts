import { EmployeeProactiveSweepService } from "../employee-proactive-sweep.service";

/**
 * 升级链接线单测：`collectOverdueApprovals` 只**报告**超时请示，升级动作必须
 * 由 sweep 紧接着做一次（否则请示停在「等自动裁决」，没人接管）。
 *
 * 钉住三件事：
 *  - 升级发生在信号摄入**之后**（同一批行，先报告再接管）；
 *  - 升级服务未装配时不拖垮整轮（报告照发）；
 *  - 升级抛错只降级，`@Cron` 体不 reject（否则整实例 gracefulFatalShutdown）。
 */

interface Call {
  name: string;
  now?: Date;
}

function makeSweep(options: { isLeader?: boolean; escalation?: any } = {}) {
  const calls: Call[] = [];
  const state = {
    overdue: [{ id: "dec-1", employeeId: "emp-1", slaAt: new Date() }],
    ingest: [] as string[],
  };
  const workItemRepo: any = { find: jest.fn(async () => []) };
  const decisionRepo: any = { find: async () => state.overdue };
  const threadRepo: any = { query: async () => [] };
  const reports: any = {
    ingest: jest.fn(async (input: { subjectId: string }) => {
      state.ingest.push(input.subjectId);
      calls.push({ name: "ingest" });
      return { status: "processed" };
    }),
  };
  const scheduler: any = {
    getStats: () => ({ isLeader: options.isLeader !== false }),
  };
  const escalation =
    options.escalation === undefined
      ? {
          escalateOverdue: jest.fn(async (now: Date) => {
            calls.push({ name: "escalateOverdue", now });
            return { escalated: 1, needsHuman: 0 };
          }),
        }
      : options.escalation;

  const service = new EmployeeProactiveSweepService(
    workItemRepo,
    decisionRepo,
    threadRepo,
    reports,
    scheduler,
    escalation,
  );
  return { service, calls, state, reports, escalation, workItemRepo };
}

const NOW = new Date("2026-12-23T12:00:00.000Z");

describe("EmployeeProactiveSweepService · 升级链接线", () => {
  it("信号摄入之后调用 escalateOverdue，且带上本轮 now", async () => {
    const h = makeSweep();

    await h.service.sweepBody(NOW);

    expect(h.calls.map((call) => call.name)).toEqual([
      "ingest",
      "escalateOverdue",
    ]);
    expect(h.calls[1].now).toBe(NOW);
    expect(h.escalation.escalateOverdue).toHaveBeenCalledWith(NOW);
  });

  it("升级服务未装配：报告照发，整轮不失败", async () => {
    const h = makeSweep({ escalation: null });

    await expect(h.service.sweepBody(NOW)).resolves.toBeUndefined();

    expect(h.calls.map((call) => call.name)).toEqual(["ingest"]);
    expect(h.state.ingest).toEqual(["dec-1"]);
  });

  it("升级抛错只降级：不波及已完成的摄入，sweep 不 reject", async () => {
    const h = makeSweep({
      escalation: {
        escalateOverdue: jest.fn(async () => {
          throw new Error("条件写炸了");
        }),
      },
    });

    await expect(h.service.sweepBody(NOW)).resolves.toBeUndefined();

    expect(h.state.ingest).toEqual(["dec-1"]);
  });

  it("非 leader 实例：既不扫也不升级", async () => {
    const h = makeSweep({ isLeader: false });

    await h.service.sweep();

    expect(h.workItemRepo.find).not.toHaveBeenCalled();
    expect(h.escalation.escalateOverdue).not.toHaveBeenCalled();
  });
});
