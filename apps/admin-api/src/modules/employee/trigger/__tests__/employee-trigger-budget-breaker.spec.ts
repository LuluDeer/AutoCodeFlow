import { EmployeeTriggerRunService } from "../employee-trigger-run.service";
import { EmployeeTriggerService } from "../employee-trigger.service";
import { EmployeeTriggerControlService } from "../../employee-trigger-control.service";
import { AppError } from "../../../../common/errors/app-error";
import { ErrorCode } from "../../../../common/errors/error-codes";
import type { EmployeeTrigger } from "../../entities/employee-trigger.entity";
import {
  BUDGET_BREAKER_NOTIFICATION_KIND,
  BUDGET_FAILURE_MARKER,
  buildBudgetBreakerNotice,
  budgetPausedReason,
  isBudgetExhaustedError,
  isBudgetFailureSummary,
  judgeBudgetBreakerStreak,
  markBudgetFailureSummary,
} from "../employee-trigger-budget-breaker.util";
// B 项守卫：两个模块都用同一个实现（此前各有一份逐字相同的副本）。
import { isBudgetExhaustedError as fromCommonGuard } from "../../../../common/errors/error-code-guards";
import { isBudgetExhaustedError as fromLedgerUtil } from "../../../orchestration/budget/run-budget-reservation.util";

/**
 * W40-7 · X-17：预算耗尽熔断单测（假仓储，无真实 PG / Redis）。
 *
 * 覆盖任务书四条验收 + 两条边界：
 *  ① 连续 3 次预算耗尽 ⇒ 条件停用仍 enabled 的触发器 + 恰一条 high（critical）站内信；
 *  ② 第 4 次不再通知（条件写命中 0 行 ⇒ 不重复发信）；
 *  ③ 中途成功一次 ⇒ 连续段清零、不熔断；
 *  ④ 站内信写失败不影响主链（409 原样抛出）；
 *  ⑤ 收件人解析不出来（created_by 为空 / 用户查不到）⇒ 不发信但不抛；
 *  ⑥ 两个 catch 点（cron 扫描 / 手动 run-now）都接同一条链：收口 → 熔断 → 计数。
 */

interface FakeTriggerRow {
  id: string;
  employeeId: string;
  enabled: boolean;
  autoPausedReason: string | null;
  consecutiveFailures: number;
  lastFailureAt: Date | null;
}

interface FakeRunRow {
  id: string;
  employeeId: string;
  status: string;
  errorSummary: string | null;
}

const budgetError = () =>
  new AppError(ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED, {
    layer: "employee_budget",
    scope: "run",
    scopeId: "run-1",
    availableRu: 0,
    requestedRu: 0,
  });

function makeRunService(options: {
  runs?: FakeRunRow[];
  triggers?: FakeTriggerRow[];
  employee?: Record<string, unknown> | null;
  ownerUserId?: number | null;
  createRejects?: Error;
}) {
  const triggers: FakeTriggerRow[] = options.triggers ?? [
    {
      id: "t1",
      employeeId: "e1",
      enabled: true,
      autoPausedReason: null,
      consecutiveFailures: 0,
      lastFailureAt: null,
    },
  ];
  const runs = options.runs ?? [];
  const updates: Array<{
    criteria: Record<string, unknown>;
    patch: Record<string, unknown>;
  }> = [];

  const runRepo: any = {
    create: jest.fn((d: Record<string, unknown>) => ({ ...d })),
    save: jest.fn(async (r: FakeRunRow) => {
      runs.push(r);
      return r;
    }),
    find: jest.fn(async ({ where, take }: any) =>
      runs
        .filter((r) => r.employeeId === where.employeeId)
        .slice(0, take ?? runs.length),
    ),
    findOne: jest.fn(async () => null),
    findAndCount: jest.fn(async () => [[], 0]),
    update: jest.fn(async () => ({ affected: 1 })),
  };

  const triggerRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) => triggers.find((t) => t.id === where.id) ?? null,
    ),
    update: jest.fn(async (criteria: any, patch: any) => {
      updates.push({ criteria, patch });
      const hit = triggers.filter(
        (t) =>
          (criteria.employeeId === undefined ||
            t.employeeId === criteria.employeeId) &&
          (criteria.enabled === undefined || t.enabled === criteria.enabled) &&
          (criteria.id === undefined || t.id === criteria.id),
      );
      for (const row of hit) Object.assign(row, patch);
      return { affected: hit.length };
    }),
    createQueryBuilder: jest.fn(() => ({
      update: () => ({
        set: () => ({
          where: () => ({ execute: async () => ({ affected: 1 }) }),
        }),
      }),
    })),
  };

  const employeeRepo: any = {
    findOne: jest.fn(async () =>
      options.employee === undefined
        ? { id: "e1", name: "财务小美", createdBy: "owner" }
        : options.employee,
    ),
    find: jest.fn(async () => []),
    manager: {
      query: jest.fn(async () =>
        options.ownerUserId === null || options.ownerUserId === undefined
          ? []
          : [{ id: options.ownerUserId ?? 7 }],
      ),
    },
  };

  const audit: any = { log: jest.fn(async () => undefined) };
  const notifications: any = {
    create: options.createRejects
      ? jest.fn(async () => {
          throw options.createRejects;
        })
      : jest.fn(async () => undefined),
  };

  const service = new EmployeeTriggerRunService(
    runRepo,
    triggerRepo,
    employeeRepo,
    audit,
    notifications,
  );

  return {
    service,
    triggers,
    runs,
    updates,
    runRepo,
    triggerRepo,
    employeeRepo,
    audit,
    notifications,
  };
}

const marked = (id: string, employeeId = "e1"): FakeRunRow => ({
  id,
  employeeId,
  status: "failed",
  errorSummary: markBudgetFailureSummary("预算层 run（run-1）可用额度不足"),
});

describe("预算判定只有一份实现（W40-7 · B）", () => {
  it("值守侧与账本侧指向同一函数；配额码不算预算耗尽", () => {
    // 身份相等：任一侧再复制一份实现，这条立刻红（漂移无感知是上一版的真问题）。
    expect(isBudgetExhaustedError).toBe(fromCommonGuard);
    expect(fromLedgerUtil).toBe(fromCommonGuard);

    expect(isBudgetExhaustedError(budgetError())).toBe(true);

    // 配额拒绝（429，评估器 reasonCode 为 QUOTA_LAYER_EXCEEDED）不得被认成没钱：
    // 配额该等配额窗滚动，预算该充值并停调度，两种处置不能混。
    const quota = new AppError(ErrorCode.EMPLOYEE_QUOTA_EXCEEDED, {
      reasonCode: "QUOTA_LAYER_EXCEEDED",
      quotaScope: "employee",
    });
    expect(isBudgetExhaustedError(quota)).toBe(false);
    expect(isBudgetExhaustedError(null)).toBe(false);
    expect(isBudgetExhaustedError(new Error("boom"))).toBe(false);
  });
});

describe("预算耗尽熔断 · 纯决策层（W40-7）", () => {
  it("连续 3 条预算失败 ⇒ 熔断；夹一条成功/跳过/未收口 ⇒ 不熔断", () => {
    const three = [marked("r3"), marked("r2"), marked("r1")];
    expect(judgeBudgetBreakerStreak(three)).toMatchObject({
      tripped: true,
      consecutive: 3,
      observed: 3,
      threshold: 3,
    });

    // 不足阈值条数：证据不够，不动别人的调度。
    expect(judgeBudgetBreakerStreak(three.slice(0, 2)).tripped).toBe(false);

    // 中途成功一次：连续段从成功处重新开始（历史失败不压制恢复后的调度）。
    expect(
      judgeBudgetBreakerStreak([
        marked("r4"),
        { id: "r3", employeeId: "e1", status: "succeeded", errorSummary: null },
        marked("r2"),
        marked("r1"),
      ]),
    ).toMatchObject({ tripped: false, consecutive: 1 });

    // 跳过（没发起）与未收口的 running 都不算「没钱」。
    expect(
      judgeBudgetBreakerStreak([
        { id: "r3", employeeId: "e1", status: "skipped", errorSummary: null },
        marked("r2"),
        marked("r1"),
      ]).tripped,
    ).toBe(false);
    expect(
      judgeBudgetBreakerStreak([
        { id: "r3", employeeId: "e1", status: "running", errorSummary: null },
        marked("r2"),
        marked("r1"),
      ]).tripped,
    ).toBe(false);

    // 其它失败（非预算）打断连续段：预算熔断只认预算标记。
    expect(
      judgeBudgetBreakerStreak([
        marked("r3"),
        { id: "r2", employeeId: "e1", status: "failed", errorSummary: "boom" },
        marked("r1"),
      ]).consecutive,
    ).toBe(1);
  });

  it("标记与文案：摘要前缀可判、暂停原因 ≤200、站内信含员工 id 与「充值后手动」", () => {
    const summary = markBudgetFailureSummary("额度不足");
    expect(summary.startsWith(`${BUDGET_FAILURE_MARKER}:`)).toBe(true);
    expect(isBudgetFailureSummary(summary)).toBe(true);
    expect(isBudgetFailureSummary("额度不足")).toBe(false);
    expect(isBudgetFailureSummary(null)).toBe(false);

    // 超长摘要仍不超过列宽（varchar 500）。
    expect(markBudgetFailureSummary("x".repeat(600)).length).toBe(500);

    const reason = budgetPausedReason(3, 3);
    expect(reason.length).toBeLessThanOrEqual(200);
    expect(reason).toContain("充值后请人工重新启用");

    const notice = buildBudgetBreakerNotice({
      employeeId: "e1",
      employeeName: "财务小美",
      consecutive: 3,
      threshold: 3,
      disabledTriggers: 2,
    });
    expect(notice.title).toContain("e1");
    expect(notice.body).toContain("e1");
    expect(notice.body).toContain("充值后手动开启");
    expect(notice.payload).toMatchObject({
      employeeId: "e1",
      consecutiveFailures: 3,
      threshold: 3,
      disabledTriggers: 2,
      manualReenableRequired: true,
    });
  });
});

describe("EmployeeTriggerRunService · 预算熔断（W40-7）", () => {
  it("① 连续 3 次 ⇒ 只停仍 enabled 的行 + 恰一条 critical 站内信 + 一条审计", async () => {
    const harness = makeRunService({
      runs: [marked("r3", "e1"), marked("r2", "e1"), marked("r1", "e1")],
      triggers: [
        {
          id: "t1",
          employeeId: "e1",
          enabled: true,
          autoPausedReason: null,
          consecutiveFailures: 0,
          lastFailureAt: null,
        },
        {
          id: "t2",
          employeeId: "e1",
          enabled: true,
          autoPausedReason: null,
          consecutiveFailures: 0,
          lastFailureAt: null,
        },
        {
          id: "t3",
          employeeId: "e1",
          enabled: false,
          autoPausedReason: "人工停用",
          consecutiveFailures: 0,
          lastFailureAt: null,
        },
      ],
      ownerUserId: 7,
    });
    const trigger = harness.triggers[0] as unknown as EmployeeTrigger;

    await harness.service.registerBudgetBreaker(trigger);

    // 条件写：只对「该员工 + 仍 enabled」的行动手（人工停用的 t3 不参与）。
    expect(harness.updates).toHaveLength(1);
    expect(harness.updates[0].criteria).toEqual({
      employeeId: "e1",
      enabled: true,
    });
    expect(harness.updates[0].patch.enabled).toBe(false);
    expect(String(harness.updates[0].patch.autoPausedReason)).toContain(
      "充值后请人工重新启用",
    );
    expect(harness.triggers.map((t) => t.enabled)).toEqual([
      false,
      false,
      false,
    ]);
    expect(harness.triggers[2].autoPausedReason).toBe("人工停用");

    // 一条站内信：收件人是员工创建者的 users.id，级别取站内信闭集的最高级。
    expect(harness.notifications.create).toHaveBeenCalledTimes(1);
    expect(harness.notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 7,
        kind: BUDGET_BREAKER_NOTIFICATION_KIND,
        severity: "critical",
        payload: expect.objectContaining({
          employeeId: "e1",
          consecutiveFailures: 3,
          threshold: 3,
          disabledTriggers: 2,
        }),
      }),
    );
    const payload = harness.notifications.create.mock.calls[0][0].payload;
    expect(String(payload.body)).toContain("充值后手动开启");

    expect(harness.audit.log).toHaveBeenCalledTimes(1);
    expect(harness.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.trigger.budget_breaker",
        resource: "employee",
        resourceId: "e1",
        detail: expect.objectContaining({
          employeeId: "e1",
          triggerId: "t1",
          consecutiveFailures: 3,
          threshold: 3,
          disabledTriggers: 2,
        }),
      }),
    );
  });

  it("② 第 4 次（已全停）⇒ 条件写命中 0 行，不再通知、不再写审计", async () => {
    const harness = makeRunService({
      runs: [marked("r3"), marked("r2"), marked("r1")],
      ownerUserId: 7,
    });
    const trigger = harness.triggers[0] as unknown as EmployeeTrigger;

    await harness.service.registerBudgetBreaker(trigger);
    expect(harness.notifications.create).toHaveBeenCalledTimes(1);
    expect(harness.audit.log).toHaveBeenCalledTimes(1);

    await harness.service.registerBudgetBreaker(trigger);

    expect(harness.updates).toHaveLength(2);
    expect(harness.notifications.create).toHaveBeenCalledTimes(1);
    expect(harness.audit.log).toHaveBeenCalledTimes(1);
  });

  it("③ 中途成功一次 ⇒ 不熔断、不停用、不发信", async () => {
    const harness = makeRunService({
      runs: [
        marked("r3"),
        { id: "r2", employeeId: "e1", status: "succeeded", errorSummary: null },
        marked("r1"),
      ],
      ownerUserId: 7,
    });

    await harness.service.registerBudgetBreaker(
      harness.triggers[0] as unknown as EmployeeTrigger,
    );

    expect(harness.updates).toHaveLength(0);
    expect(harness.triggers[0].enabled).toBe(true);
    expect(harness.notifications.create).not.toHaveBeenCalled();
    expect(harness.audit.log).not.toHaveBeenCalled();
  });

  it("④ 站内信写失败 ⇒ 停用与审计仍提交，方法不抛（不改变 409）", async () => {
    const harness = makeRunService({
      runs: [marked("r3"), marked("r2"), marked("r1")],
      ownerUserId: 7,
      createRejects: new Error("inbox down"),
    });

    await expect(
      harness.service.registerBudgetBreaker(
        harness.triggers[0] as unknown as EmployeeTrigger,
      ),
    ).resolves.toBeUndefined();

    expect(harness.triggers[0].enabled).toBe(false);
    expect(harness.audit.log).toHaveBeenCalledTimes(1);
    expect(harness.notifications.create).toHaveBeenCalledTimes(1);
  });

  it("⑤ 收件人解析不出来（created_by 为空 / 用户查不到）⇒ 不发信、不抛", async () => {
    const noCreator = makeRunService({
      runs: [marked("r3"), marked("r2"), marked("r1")],
      employee: { id: "e1", name: "无主员工", createdBy: null },
      ownerUserId: 7,
    });
    await noCreator.service.registerBudgetBreaker(
      noCreator.triggers[0] as unknown as EmployeeTrigger,
    );
    expect(noCreator.triggers[0].enabled).toBe(false);
    expect(noCreator.notifications.create).not.toHaveBeenCalled();

    const missingUser = makeRunService({
      runs: [marked("r3"), marked("r2"), marked("r1")],
      ownerUserId: null,
    });
    await missingUser.service.registerBudgetBreaker(
      missingUser.triggers[0] as unknown as EmployeeTrigger,
    );
    expect(missingUser.triggers[0].enabled).toBe(false);
    expect(missingUser.notifications.create).not.toHaveBeenCalled();
  });

  it("⑥ classifyFailure：预算错误打标记，其它错误摘要逐字不变", () => {
    const harness = makeRunService({});

    const budget = harness.service.classifyFailure(budgetError());
    expect(budget.budgetExhausted).toBe(true);
    expect(isBudgetFailureSummary(budget.errorSummary)).toBe(true);

    const other = harness.service.classifyFailure(
      new Error("agent_thread 写入失败"),
    );
    expect(other.budgetExhausted).toBe(false);
    expect(other.errorSummary).toBe("agent_thread 写入失败");
  });
});

describe("两个 catch 点接线（W40-7）", () => {
  const order: string[] = [];

  const triggerRow = {
    id: "t1",
    employeeId: "e1",
    employeeVersionId: "v1",
    kind: "cron",
    cronExpression: "*/5 * * * *",
    timezone: "Asia/Shanghai",
    params: {},
    enabled: true,
    nextRunAt: new Date(Date.now() - 60_000),
    lastRunAt: null,
    consecutiveFailures: 0,
    lastFailureAt: null,
    autoPausedReason: null,
  };

  beforeEach(() => {
    order.length = 0;
  });

  it("cron 扫描：收口 → 预算熔断 → 通用失败计数（顺序固定）", async () => {
    const triggerRows = [{ ...triggerRow }];
    const triggerRepo: any = {
      find: jest.fn(async () => triggerRows),
      update: jest.fn(async () => ({ affected: 1 })),
      create: jest.fn((d: Record<string, unknown>) => ({ ...d })),
      save: jest.fn(async (r: Record<string, unknown>) => r),
    };
    const employeeRepo: any = {
      find: jest.fn(async () => [{ id: "e1", status: "published" }]),
    };
    const runService: any = {
      execute: jest.fn(async () => {
        throw budgetError();
      }),
    };
    const triggerRuns: any = {
      startRun: jest.fn(async () => ({ id: "run-1" })),
      finishRun: jest.fn(async () => {
        order.push("finish");
      }),
      registerSuccess: jest.fn(async () => undefined),
      registerFailure: jest.fn(async () => {
        order.push("count");
      }),
      recordAttempt: jest.fn(async () => undefined),
      // 预算闸必须在 execute 之前：这条 mock 同时是「闸真的被调到」的证据。
      guardBudget: jest.fn(async () => {
        order.push("gate");
      }),
      classifyFailure: jest.fn(() => ({
        errorSummary: markBudgetFailureSummary("预算层 run 不足"),
        budgetExhausted: true,
      })),
      registerBudgetBreaker: jest.fn(async () => {
        order.push("breaker");
      }),
      sanitizeError: jest.fn(() => "预算层 run 不足"),
    };
    const scheduler: any = { getStats: jest.fn(() => ({ isLeader: true })) };

    const service = new EmployeeTriggerService(
      triggerRepo,
      employeeRepo,
      runService,
      scheduler,
      triggerRuns,
    );

    await service.scanDue();

    expect(triggerRuns.guardBudget).toHaveBeenCalledWith(
      triggerRows[0],
      "run-1",
    );
    expect(triggerRuns.classifyFailure).toHaveBeenCalledTimes(1);
    expect(triggerRuns.registerBudgetBreaker).toHaveBeenCalledTimes(1);
    expect(triggerRuns.registerFailure).toHaveBeenCalledWith(
      triggerRows[0],
      expect.stringContaining(BUDGET_FAILURE_MARKER),
    );
    expect(order).toEqual(["gate", "finish", "breaker", "count"]);
  });

  it("cron 扫描：非预算错误不触发熔断（只走原有失败计数）", async () => {
    const triggerRows = [{ ...triggerRow }];
    const triggerRepo: any = {
      find: jest.fn(async () => triggerRows),
      update: jest.fn(async () => ({ affected: 1 })),
    };
    const employeeRepo: any = {
      find: jest.fn(async () => [{ id: "e1", status: "published" }]),
    };
    const runService: any = {
      execute: jest.fn(async () => {
        throw new Error("capability 缺失");
      }),
    };
    const triggerRuns: any = {
      startRun: jest.fn(async () => ({ id: "run-1" })),
      finishRun: jest.fn(async () => undefined),
      registerSuccess: jest.fn(async () => undefined),
      registerFailure: jest.fn(async () => undefined),
      recordAttempt: jest.fn(async () => undefined),
      guardBudget: jest.fn(async () => undefined),
      classifyFailure: jest.fn(() => ({
        errorSummary: "capability 缺失",
        budgetExhausted: false,
      })),
      registerBudgetBreaker: jest.fn(async () => undefined),
      sanitizeError: jest.fn(() => "capability 缺失"),
    };
    const scheduler: any = { getStats: jest.fn(() => ({ isLeader: true })) };

    const service = new EmployeeTriggerService(
      triggerRepo,
      employeeRepo,
      runService,
      scheduler,
      triggerRuns,
    );
    await service.scanDue();

    // 闸先放行，执行才被发起并失败——不是「闸自己抛错被当成业务失败」。
    expect(triggerRuns.guardBudget).toHaveBeenCalledTimes(1);
    expect(runService.execute).toHaveBeenCalledTimes(1);
    expect(triggerRuns.registerBudgetBreaker).not.toHaveBeenCalled();
    expect(triggerRuns.registerFailure).toHaveBeenCalledWith(
      triggerRows[0],
      "capability 缺失",
    );
  });

  it("手动 run-now：站内信失败也不改变 409 —— 仍原样抛出预算错误", async () => {
    const triggerRows = [{ ...triggerRow }];
    const triggerRepo: any = {
      findOne: jest.fn(async () => triggerRows[0]),
      update: jest.fn(async (criteria: any, patch: any) => {
        const hit = triggerRows.filter(
          (t) =>
            (criteria.employeeId === undefined ||
              t.employeeId === criteria.employeeId) &&
            (criteria.enabled === undefined || t.enabled === criteria.enabled),
        );
        for (const row of hit) Object.assign(row, patch);
        return { affected: hit.length };
      }),
      createQueryBuilder: jest.fn(() => ({
        update: () => ({
          set: () => ({
            where: () => ({ execute: async () => ({ affected: 1 }) }),
          }),
        }),
      })),
    };
    const employeeRepo: any = {
      findOne: jest.fn(async () => ({
        id: "e1",
        name: "财务小美",
        createdBy: "owner",
      })),
      manager: { query: jest.fn(async () => [{ id: 7 }]) },
    };
    const runs: FakeRunRow[] = [marked("r3"), marked("r2")];
    const runRepo: any = {
      find: jest.fn(async () => runs),
      create: jest.fn((d: Record<string, unknown>) => ({ ...d })),
      // 真实 PG 会补主键；这里补一个，否则 runId=undefined 会让 finishRun 被
      // fail-open 短路（那条 running 行永远收不了口，熔断也就无从判定）。
      save: jest.fn(async (r: FakeRunRow) => {
        const row = { ...r, id: r.id ?? "run-new" };
        runs.unshift(row);
        return row;
      }),
      update: jest.fn(async (id: string, patch: Record<string, unknown>) => {
        const row = runs.find((r) => r.id === id);
        if (row) Object.assign(row, patch);
        return { affected: row ? 1 : 0 };
      }),
      findOne: jest.fn(
        async ({ where }: any) => runs.find((r) => r.id === where.id) ?? null,
      ),
      findAndCount: jest.fn(async () => [[], 0]),
    };
    const audit: any = { log: jest.fn(async () => undefined) };
    const notifications: any = {
      create: jest.fn(async () => {
        throw new Error("inbox down");
      }),
    };
    const triggerRuns = new EmployeeTriggerRunService(
      runRepo,
      triggerRepo,
      employeeRepo,
      audit,
      notifications,
    );
    const runService: any = {
      execute: jest.fn(async () => {
        throw budgetError();
      }),
    };

    const service = new EmployeeTriggerControlService(
      triggerRepo,
      employeeRepo,
      runService,
      triggerRuns,
      audit,
    );

    await expect(service.runNow("e1", "t1")).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED,
    });
    // 副作用仍发生：新增的第 3 条预算失败让触发器被条件停用。
    expect(triggerRows[0].enabled).toBe(false);
    expect(notifications.create).toHaveBeenCalledTimes(1);
  });
});
