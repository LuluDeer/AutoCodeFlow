import { EmployeeProactiveSweepService } from "../employee-proactive-sweep.service";
import type { ProactiveSignalInput } from "../employee-proactive-report.service";
import { PROACTIVE_SIGNALS } from "../proactive-signal";

/**
 * 主动汇报扫描器单测（假仓储 / 假 leader 状态 / 假汇报服务）。
 *
 * 钉住三件事：
 *  - 非 leader 实例**不扫**（多副本下同一批行只处理一次）；
 *  - 四类信号都能被推导出来并原样交给汇报服务；
 *  - 任一来源查询失败只**降级成空桶**，不拖垮整轮，且 `@Cron` 体经
 *    `guardedCron` 包裹后**永不 reject**（否则整实例会被 gracefulFatalShutdown）。
 */

interface FakeState {
  isLeader: boolean;
  failedItems: Array<{ id: string; employeeId: string; updatedAt: Date }>;
  timedOutItems: Array<{ id: string; employeeId: string; slaAt: Date }>;
  overdueDecisions: Array<{ id: string; employeeId: string; slaAt: Date }>;
  budgetRows: Array<{ employeeId: string; subjectId: string }>;
  ingestCalls: ProactiveSignalInput[];
  failWorkItems?: boolean;
  failIngest?: boolean;
}

function makeState(overrides: Partial<FakeState> = {}): FakeState {
  return {
    isLeader: true,
    failedItems: [],
    timedOutItems: [],
    overdueDecisions: [],
    budgetRows: [],
    ingestCalls: [],
    ...overrides,
  };
}

function makeService(state: FakeState) {
  const workItemRepo: any = {
    find: jest.fn(async ({ where }: any) => {
      if (state.failWorkItems) throw new Error("work_item 查询失败");
      return where.state === "failed" ? state.failedItems : state.timedOutItems;
    }),
  };
  const decisionRepo: any = {
    find: jest.fn(async () => state.overdueDecisions),
  };
  const threadRepo: any = {
    query: jest.fn(async () => state.budgetRows),
  };
  const reports: any = {
    ingest: jest.fn(async (input: ProactiveSignalInput) => {
      if (state.failIngest) throw new Error("ingest 炸了");
      state.ingestCalls.push(input);
      return { status: "processed" };
    }),
  };
  const scheduler: any = { getStats: () => ({ isLeader: state.isLeader }) };

  const service = new EmployeeProactiveSweepService(
    workItemRepo,
    decisionRepo,
    threadRepo,
    reports,
    scheduler,
  );
  return { service, reports, workItemRepo, threadRepo };
}

describe("EmployeeProactiveSweepService", () => {
  it("非 leader 实例不扫（零查询、零摄入）", async () => {
    const state = makeState({ isLeader: false });
    const { service, workItemRepo, reports } = makeService(state);

    await service.sweep();

    expect(workItemRepo.find).not.toHaveBeenCalled();
    expect(reports.ingest).not.toHaveBeenCalled();
  });

  it("leader 实例把四类信号逐条交给汇报服务", async () => {
    const now = new Date("2026-12-23T12:00:00.000Z");
    const state = makeState({
      failedItems: [{ id: "wi-1", employeeId: "emp-1", updatedAt: now }],
      timedOutItems: [{ id: "wi-2", employeeId: "emp-1", slaAt: now }],
      overdueDecisions: [{ id: "dec-1", employeeId: "emp-2", slaAt: now }],
      budgetRows: [{ employeeId: "emp-3", subjectId: "ses-1" }],
    });
    const { service, threadRepo } = makeService(state);

    await service.sweepBody(now);

    const signals = state.ingestCalls.map((call) => [
      call.employeeId,
      call.signal,
      call.subjectId,
    ]);
    expect(signals).toEqual([
      ["emp-1", PROACTIVE_SIGNALS.WORK_ITEM_FAILED, "wi-1"],
      ["emp-1", PROACTIVE_SIGNALS.SLA_TIMEOUT, "wi-2"],
      ["emp-2", PROACTIVE_SIGNALS.APPROVAL_OVERDUE, "dec-1"],
      ["emp-3", PROACTIVE_SIGNALS.BUDGET_EXCEEDED, "ses-1"],
    ]);
    // 预算信号走一行只读裸 SQL（跨模块 join），参数按位置绑定。
    expect(threadRepo.query).toHaveBeenCalledTimes(1);
    expect(threadRepo.query.mock.calls[0][1][0]).toBe("budget_exceeded");
  });

  it("某类来源查询失败只降级成空桶，其余来源照常（不整轮放弃）", async () => {
    const now = new Date("2026-12-23T12:00:00.000Z");
    const state = makeState({
      failWorkItems: true,
      overdueDecisions: [{ id: "dec-1", employeeId: "emp-2", slaAt: now }],
      budgetRows: [{ employeeId: "emp-3", subjectId: "ses-1" }],
    });
    const { service } = makeService(state);

    await service.sweepBody(now);

    expect(state.ingestCalls.map((call) => call.signal)).toEqual([
      PROACTIVE_SIGNALS.APPROVAL_OVERDUE,
      PROACTIVE_SIGNALS.BUDGET_EXCEEDED,
    ]);
  });

  it("反证：摄入抛错不会让 @Cron 体 reject（guardedCron 兜住）", async () => {
    const now = new Date("2026-12-23T12:00:00.000Z");
    const state = makeState({
      failIngest: true,
      failedItems: [{ id: "wi-1", employeeId: "emp-1", updatedAt: now }],
    });
    const { service } = makeService(state);

    await expect(service.sweep()).resolves.toBeUndefined();
  });
});
