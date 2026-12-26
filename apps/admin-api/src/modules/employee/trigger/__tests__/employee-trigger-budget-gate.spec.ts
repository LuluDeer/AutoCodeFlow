import { EmployeeTriggerRunService } from "../employee-trigger-run.service";
import { EmployeeTriggerService } from "../employee-trigger.service";
import { EmployeeTriggerControlService } from "../../employee-trigger-control.service";
import { AppError } from "../../../../common/errors/app-error";
import { ErrorCode } from "../../../../common/errors/error-codes";
import type { EmployeeBudgetService } from "../../budget/employee-budget.service";
import {
  BUDGET_BREAKER_NOTIFICATION_KIND,
  BUDGET_FAILURE_MARKER,
  BUDGET_STREAK_RESET_SKIP_REASON,
  isBudgetFailureSummary,
} from "../employee-trigger-budget-breaker.util";

/**
 * W40-7 · X-17：预算耗尽熔断的**端到端式**用例（验收核心）。
 *
 * ## 这里证明什么、不证明什么
 * 参与的都是真实现：`EmployeeTriggerControlService`（run-now / enable）、
 * `EmployeeTriggerService`（cron 扫描）、`EmployeeTriggerRunService`（预算闸、
 * 记账、熔断、审计、站内信），只有**仓储、账本、队列**是内存替身。
 * 因此它证明的是「拒绝真的发生 → 三次 → 真被停用 + 恰一条站内信 + 恰一条审计」，
 * 而不是「异常恰好冒到某个 catch」——上一版正是在后者上失守：`EmployeeRunService`
 * 不碰预算层，异常永远不会是预算耗尽，熔断在生产恒不触发。
 *
 * 不证明：真实 PG 约束、真实通知模块落表、真实 BullMQ 行为（那些属于更高一级
 * 验收，见 AGENTS.md 4.4）。替身刻意保留的条件写语义（`enabled = true` 才命中）
 * 是熔断幂等与「不覆盖人工停用」的判据本身，不能省。
 */

interface FakeRunRow {
  id: string;
  employeeId: string;
  triggerId: string;
  triggerSource: string;
  status: string;
  skipReason: string | null;
  errorSummary: string | null;
  summaryText: string | null;
  startedAt: Date;
  endedAt: Date | null;
  durationMs: number | null;
  resultRef: string | null;
}

interface FakeTriggerRow {
  id: string;
  employeeId: string;
  employeeVersionId: string;
  kind: string;
  cronExpression: string;
  timezone: string;
  params: Record<string, unknown>;
  enabled: boolean;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  consecutiveFailures: number;
  lastFailureAt: Date | null;
  autoPausedReason: string | null;
}

/**
 * 一套共享同一批内存行的服务栈：账本只决定「有没有钱」，其余全走真代码。
 */
function makeStack(options: { availableRu?: number | null } = {}) {
  const trigger: FakeTriggerRow = {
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
  // newest-first：与仓储 `ORDER BY created_at DESC` 同序（判定依赖这个顺序）。
  const runs: FakeRunRow[] = [];
  // 账本状态在用例里可翻转：用它构造「两次拒绝 → 一次成功 → 再拒绝」这类路径。
  const budgetState: { availableRu: number | null } = {
    // `??` 会把显式的 null 折成 0（＝"有钱"与"没分配"就分不开了），必须区分。
    availableRu: options.availableRu === undefined ? 0 : options.availableRu,
  };
  let seq = 0;

  /** 条件写的判定：只有 criteria 里出现的字段才参与匹配（与 TypeORM update 同语义）。 */
  const triggerMatches = (criteria: Record<string, unknown>): boolean =>
    (criteria.id === undefined || criteria.id === trigger.id) &&
    (criteria.employeeId === undefined ||
      criteria.employeeId === trigger.employeeId) &&
    (criteria.enabled === undefined || criteria.enabled === trigger.enabled) &&
    (criteria.nextRunAt === undefined ||
      criteria.nextRunAt === trigger.nextRunAt);

  const runRepo: any = {
    create: (d: Record<string, unknown>) => ({ ...d }),
    save: async (row: Record<string, unknown>) => {
      const saved = {
        ...row,
        id: (row.id as string | undefined) ?? `run-${++seq}`,
      } as FakeRunRow;
      runs.unshift(saved);
      return saved;
    },
    find: async ({ where, take }: any) => {
      const employeeId = where?.employeeId;
      return runs
        .filter((r) => employeeId === undefined || r.employeeId === employeeId)
        .slice(0, take ?? runs.length);
    },
    findOne: async ({ where }: any) =>
      runs.find((r) => r.id === where?.id) ?? null,
    update: async (id: string, patch: Record<string, unknown>) => {
      const row = runs.find((r) => r.id === id);
      if (!row) return { affected: 0 };
      Object.assign(row, patch);
      return { affected: 1 };
    },
    findAndCount: async () => [runs, runs.length],
  };

  /**
   * 触发器仓储：`update` 是真条件写（命中才改行、返回 affected），
   * `createQueryBuilder` 复刻 `registerFailure` 用的两条 SQL（计数 +1、条件暂停）。
   */
  const triggerRepo: any = {
    // 读一律返回**副本**：TypeORM 每次都实例化新实体，服务对实体的就地改动
    // （如 registerFailure 收口时写 enabled/autoPausedReason）不会回写数据库。
    // 共用同一个对象会让「内存里的值」冒充「表里的值」，掩盖真实写库语义。
    // 扫描查询带 `next_run_at <= now`：代到这里，否则「同一拍被反复拾取」会造出
    // 生产里不存在的连续失败（真实值守是每 5 分钟一拍）。
    find: jest.fn(async () =>
      trigger.enabled &&
      trigger.nextRunAt !== null &&
      trigger.nextRunAt.getTime() <= Date.now()
        ? [{ ...trigger }]
        : [],
    ),
    findOne: jest.fn(async ({ where }: any) =>
      triggerMatches(where ?? {}) ? { ...trigger } : null,
    ),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        if (!triggerMatches(criteria)) return { affected: 0 };
        Object.assign(trigger, patch);
        return { affected: 1 };
      },
    ),
    createQueryBuilder: jest.fn(() => {
      let patch: Record<string, unknown> = {};
      let whereSql = "";
      const qb: any = {
        update: () => qb,
        set: (p: Record<string, unknown>) => {
          patch = p;
          return qb;
        },
        where: (sql: string) => {
          whereSql = sql;
          return qb;
        },
        execute: async () => {
          if (whereSql.includes("enabled = true")) {
            if (!trigger.enabled) return { affected: 0 };
            Object.assign(trigger, patch);
            return { affected: 1 };
          }
          // 计数 SQL：`consecutiveFailures + 1`（读回由服务自己再做一次）。
          trigger.consecutiveFailures = (trigger.consecutiveFailures ?? 0) + 1;
          trigger.lastFailureAt = new Date();
          return { affected: 1 };
        },
      };
      return qb;
    }),
  };

  const employeeRepo: any = {
    findOne: async () => ({
      id: "e1",
      name: "财务小美",
      createdBy: "owner",
      status: "published",
    }),
    find: async () => [{ id: "e1", status: "published" }],
    manager: { query: async () => [{ id: 7 }] },
  };

  const audit: any = { log: jest.fn(async () => undefined) };
  const notifications: any = { create: jest.fn(async () => undefined) };

  const budget: any = {
    list: jest.fn(async () => ({
      data:
        budgetState.availableRu === null
          ? []
          : [
              {
                id: "alloc-1",
                scope: "employee",
                scopeId: "e1",
                availableRu: budgetState.availableRu,
              },
            ],
      total: budgetState.availableRu === null ? 0 : 1,
      page: 1,
      pageSize: 1,
    })),
  };

  const triggerRuns = new EmployeeTriggerRunService(
    runRepo,
    triggerRepo,
    employeeRepo,
    audit,
    notifications,
    budget as unknown as EmployeeBudgetService,
  );

  const runService: any = {
    execute: jest.fn(async () => ({ status: "ran", sessionId: "session-1" })),
  };
  const control = new EmployeeTriggerControlService(
    triggerRepo,
    employeeRepo,
    runService,
    triggerRuns,
    audit,
  );
  const cron = new EmployeeTriggerService(
    triggerRepo,
    employeeRepo,
    runService,
    { getStats: () => ({ isLeader: true }) } as any,
    triggerRuns,
  );

  const breakerAudits = () =>
    audit.log.mock.calls.filter(
      (call: any[]) => call[0]?.action === "employee.trigger.budget_breaker",
    );

  return {
    trigger,
    runs,
    budgetState,
    triggerRepo,
    runService,
    control,
    cron,
    audit,
    notifications,
    budget,
    breakerAudits,
  };
}

const budgetDenied = () =>
  expect.objectContaining({ errorCode: ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED });

describe("预算耗尽熔断 · 端到端（W40-7）", () => {
  it("① 拒绝真的发生：连续 3 次 ⇒ 停用 + 一条站内信 + 一条审计，且执行从未发起", async () => {
    const stack = makeStack({ availableRu: 0 });

    for (let i = 0; i < 3; i += 1) {
      await expect(stack.control.runNow("e1", "t1")).rejects.toMatchObject(
        budgetDenied() as object,
      );
    }

    // 拒绝发生在「发起执行」之前：不是靠 execute 抛异常再猜类型。
    expect(stack.runService.execute).not.toHaveBeenCalled();

    expect(stack.trigger.enabled).toBe(false);
    expect(String(stack.trigger.autoPausedReason)).toContain(
      "充值后请人工重新启用",
    );

    // 恰一条站内信：收件人是员工创建者，级别取闭集最高级。
    expect(stack.notifications.create).toHaveBeenCalledTimes(1);
    expect(stack.notifications.create.mock.calls[0][0]).toMatchObject({
      userId: 7,
      kind: BUDGET_BREAKER_NOTIFICATION_KIND,
      severity: "critical",
      payload: expect.objectContaining({
        employeeId: "e1",
        consecutiveFailures: 3,
        threshold: 3,
      }),
    });

    // 恰一条熔断审计（通用失败计数此时已无 enabled 行可停，不再补写）。
    const audits = stack.breakerAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0][0]).toMatchObject({
      action: "employee.trigger.budget_breaker",
      resource: "employee",
      resourceId: "e1",
      detail: expect.objectContaining({
        consecutiveFailures: 3,
        threshold: 3,
        disabledTriggers: 1,
      }),
    });

    // 三条 failed 记录都带预算标记：熔断的判据来自这些行，不是内存里的计数器。
    const failed = stack.runs.filter((r) => r.status === "failed");
    expect(failed).toHaveLength(3);
    for (const row of failed) {
      expect(isBudgetFailureSummary(row.errorSummary)).toBe(true);
    }
  });

  it("② 第 4 次（已全停）⇒ 仍拒绝，但不重复发通知、不重复写审计", async () => {
    const stack = makeStack({ availableRu: 0 });

    for (let i = 0; i < 4; i += 1) {
      await expect(stack.control.runNow("e1", "t1")).rejects.toMatchObject(
        budgetDenied() as object,
      );
    }

    expect(stack.trigger.enabled).toBe(false);
    expect(stack.notifications.create).toHaveBeenCalledTimes(1);
    expect(stack.breakerAudits()).toHaveLength(1);
    // 拒绝本身不能被幂等吞掉：第 4 次仍然是一条拒绝。
    expect(stack.runs.filter((r) => r.status === "failed")).toHaveLength(4);
  });

  it("③ 反证 QUOTA_LAYER_EXCEEDED：连发 3 次配额拒绝 ⇒ 不放预算标记、不发信、不写熔断审计", async () => {
    const stack = makeStack({ availableRu: 10 });
    // 配额拒绝在会话闸上以 429 EMPLOYEE_QUOTA_EXCEEDED 落地（评估器的
    // reasonCode 是 QUOTA_LAYER_EXCEEDED，本就不是预算码）。
    stack.runService.execute.mockImplementation(async () => {
      throw new AppError(ErrorCode.EMPLOYEE_QUOTA_EXCEEDED, {
        reasonCode: "QUOTA_LAYER_EXCEEDED",
        quotaScope: "employee",
        quotaScopeId: "e1",
        quotaRule: "dailyRuns",
        quotaUsed: 3,
        quotaLimit: 3,
      });
    });

    for (let i = 0; i < 3; i += 1) {
      await expect(stack.control.runNow("e1", "t1")).rejects.toMatchObject({
        errorCode: ErrorCode.EMPLOYEE_QUOTA_EXCEEDED,
      } as object);
    }

    // 执行确实被尝试了三次（配额是「用得太频繁」，不是「没钱」）。
    expect(stack.runService.execute).toHaveBeenCalledTimes(3);
    expect(stack.notifications.create).not.toHaveBeenCalled();
    expect(stack.breakerAudits()).toHaveLength(0);

    const failed = stack.runs.filter((r) => r.status === "failed");
    expect(failed).toHaveLength(3);
    for (const row of failed) {
      expect(isBudgetFailureSummary(row.errorSummary)).toBe(false);
    }

    // 若真被停机，原因只能来自通用失败计数（另一条链），不能是预算熔断。
    if (!stack.trigger.enabled) {
      expect(String(stack.trigger.autoPausedReason)).not.toContain(
        BUDGET_FAILURE_MARKER,
      );
      expect(String(stack.trigger.autoPausedReason)).not.toContain("充值");
    }
  });

  it("④ 反证「中间成功一次」：两次预算拒绝 + 一次成功 + 又一次拒绝 ⇒ 不停用", async () => {
    const stack = makeStack({ availableRu: 0 });

    for (let i = 0; i < 2; i += 1) {
      await expect(stack.control.runNow("e1", "t1")).rejects.toMatchObject(
        budgetDenied() as object,
      );
    }
    expect(stack.trigger.enabled).toBe(true);
    expect(stack.notifications.create).not.toHaveBeenCalled();

    // 充值后跑成功一拍：streak 从这里断开。
    stack.budgetState.availableRu = 5;
    await expect(stack.control.runNow("e1", "t1")).resolves.toMatchObject({
      status: "ran",
    });
    expect(stack.runs[0].status).toBe("succeeded");

    // 又花光：这一条新失败不能被算成「第 3 次」。
    stack.budgetState.availableRu = 0;
    await expect(stack.control.runNow("e1", "t1")).rejects.toMatchObject(
      budgetDenied() as object,
    );

    expect(stack.trigger.enabled).toBe(true);
    expect(stack.notifications.create).not.toHaveBeenCalled();
    expect(stack.breakerAudits()).toHaveLength(0);
  });

  it("⑤ 人工重新启用清空 streak：启用后再失败一次也不会立刻二次停机", async () => {
    const stack = makeStack({ availableRu: 0 });

    for (let i = 0; i < 3; i += 1) {
      await expect(stack.control.runNow("e1", "t1")).rejects.toMatchObject(
        budgetDenied() as object,
      );
    }
    expect(stack.trigger.enabled).toBe(false);
    expect(stack.notifications.create).toHaveBeenCalledTimes(1);

    // 充值 + 人工启用：只允许写一条作证记录，不得顺手改动别的停机原因字段。
    stack.budgetState.availableRu = 100;
    stack.triggerRepo.update.mockClear();
    await expect(stack.control.enable("e1", "t1")).resolves.toMatchObject({
      enabled: true,
    });
    expect(stack.trigger.enabled).toBe(true);
    expect(stack.runs[0]).toMatchObject({
      status: "skipped",
      skipReason: BUDGET_STREAK_RESET_SKIP_REASON,
    });

    const enableWrite = stack.triggerRepo.update.mock.calls.find(
      (call: any[]) => call[0]?.enabled === false,
    );
    expect(enableWrite).toBeDefined();
    // 启用这条写只碰既有五列（没有预算专用列可碰——本轮不加列）。
    expect(Object.keys(enableWrite![1] as object).sort()).toEqual([
      "autoPausedReason",
      "consecutiveFailures",
      "enabled",
      "lastFailureAt",
      "nextRunAt",
    ]);

    // 又花光：一条新失败 + 两条旧失败不得被续成「连续 3 次」。
    stack.budgetState.availableRu = 0;
    await expect(stack.control.runNow("e1", "t1")).rejects.toMatchObject(
      budgetDenied() as object,
    );
    expect(stack.trigger.enabled).toBe(true);
    expect(stack.notifications.create).toHaveBeenCalledTimes(1);
  });

  it("⑥ cron 值守路径（生产主路径）同样过闸：3 拍 ⇒ 停用 + 一条站内信", async () => {
    const stack = makeStack({ availableRu: 0 });

    for (let i = 0; i < 3; i += 1) {
      // 每一拍把落点拨回过去：模拟 5 分钟后下一拍到期（真实时序，不是连点三次）。
      stack.trigger.nextRunAt = new Date(Date.now() - 60_000);
      await stack.cron.scanDue();
    }

    expect(stack.runService.execute).not.toHaveBeenCalled();
    expect(stack.trigger.enabled).toBe(false);
    expect(stack.notifications.create).toHaveBeenCalledTimes(1);
    expect(stack.breakerAudits()).toHaveLength(1);
  });

  it("⑦ 闸的放行边界：没有生效分配 ⇒ 照跑（不把「没配置」当「没钱」）", async () => {
    const noAllocation = makeStack({ availableRu: null });

    await expect(
      noAllocation.control.runNow("e1", "t1"),
    ).resolves.toMatchObject({ status: "ran" });
    expect(noAllocation.trigger.enabled).toBe(true);
    expect(noAllocation.notifications.create).not.toHaveBeenCalled();
  });

  it("⑧ 闸的放行边界：账本读失败 ⇒ fail-open 照跑，只 warn", async () => {
    const ledgerDown = makeStack({ availableRu: 0 });
    ledgerDown.budget.list.mockImplementation(async () => {
      throw new Error("budget ledger down");
    });

    await expect(ledgerDown.control.runNow("e1", "t1")).resolves.toMatchObject({
      status: "ran",
    });
    expect(ledgerDown.trigger.enabled).toBe(true);
    expect(ledgerDown.notifications.create).not.toHaveBeenCalled();
  });
});
