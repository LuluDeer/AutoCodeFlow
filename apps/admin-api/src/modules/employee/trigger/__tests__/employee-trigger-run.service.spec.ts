import { EmployeeTriggerRunService } from "../employee-trigger-run.service";
import type { EmployeeTrigger } from "../../entities/employee-trigger.entity";

/**
 R40-S2 · EmployeeTriggerRunService 单测（内存 mock 仓储，无真实 PG）。
 *
 * 覆盖任务书关键路径：
 *  - skipped 尝试也落行（含具体原因）；
 *  - 失败记账：未达阈值只 +1，不停用；达到阈值条件写 enabled=false + 暂停原因并写审计；
 *  - 成功记账：连续失败归 0、清失败时刻与暂停原因；
 *  - 列表：员工/触发器存在性校验、分页钳制、status 筛选；
 *  - 单条：不存在 404 TRIGGER_RUN_NOT_FOUND。
 */

interface FakeTrigger {
  id: string;
  employeeId: string;
  enabled: boolean;
  consecutiveFailures: number;
  lastFailureAt: Date | null;
  autoPausedReason: string | null;
}

function makeService() {
  const runs: Array<Record<string, unknown>> = [];
  const trigger: FakeTrigger = {
    id: "t1",
    employeeId: "e1",
    enabled: true,
    consecutiveFailures: 0,
    lastFailureAt: null,
    autoPausedReason: null,
  };
  const qbCalls: Array<{
    patch: Record<string, unknown> | null;
    where: string | null;
  }> = [];
  const updates: Array<{
    criteria: Record<string, unknown>;
    patch: Record<string, unknown>;
  }> = [];

  const triggerRepo: any = {
    findOne: jest.fn(async () => ({ ...trigger })),
    update: jest.fn(async (criteria: any, patch: any) => {
      updates.push({ criteria, patch });
      Object.assign(trigger, patch);
      return { affected: 1 };
    }),
    createQueryBuilder: jest.fn(() => {
      const rec: {
        patch: Record<string, unknown> | null;
        where: string | null;
      } = {
        patch: null,
        where: null,
      };
      qbCalls.push(rec);
      return {
        update: () => ({
          set: (patch: Record<string, unknown>) => {
            rec.patch = patch;
            return {
              where: (where: string) => {
                rec.where = where;
                return { execute: async () => ({ affected: 1 }) };
              },
            };
          },
        }),
      };
    }),
  };

  const runRepo: any = {
    create: jest.fn((d: Record<string, unknown>) => ({ ...d })),
    save: jest.fn(async (r: Record<string, unknown>) => {
      runs.push(r);
      return r;
    }),
    findOne: jest.fn(
      async ({ where }: any) => runs.find((r) => r.id === where.id) ?? null,
    ),
    findAndCount: jest.fn(async ({ where, skip, take }: any) => {
      const rows = runs.filter(
        (r) =>
          r.triggerId === where.triggerId &&
          r.employeeId === where.employeeId &&
          (where.status === undefined || r.status === where.status),
      );
      return [rows.slice(skip, skip + take), rows.length];
    }),
    update: jest.fn(async () => ({ affected: 1 })),
  };

  const employeeRepo: any = {
    findOne: jest.fn(async () => ({ id: "e1" })),
  };
  const audit: any = { log: jest.fn(async () => undefined) };

  const service = new EmployeeTriggerRunService(
    runRepo,
    triggerRepo,
    employeeRepo,
    audit,
  );

  return { service, runs, trigger, qbCalls, updates, runRepo, audit };
}

describe("EmployeeTriggerRunService（R40-S2）", () => {
  const savedEnv = process.env.EMPLOYEE_TRIGGER_FAILURE_THRESHOLD;

  afterEach(() => {
    if (savedEnv === undefined)
      delete process.env.EMPLOYEE_TRIGGER_FAILURE_THRESHOLD;
    else process.env.EMPLOYEE_TRIGGER_FAILURE_THRESHOLD = savedEnv;
  });

  it("① skipped 尝试也落行：带来源/原因，startedAt=endedAt，durationMs=0", async () => {
    const { service, runs } = makeService();

    await service.recordAttempt({
      triggerId: "t1",
      employeeId: "e1",
      source: "cron",
      status: "skipped",
      skipReason: "employee_status_archived",
    });

    expect(runs).toHaveLength(1);
    const row = runs[0];
    expect(row.triggerId).toBe("t1");
    expect(row.employeeId).toBe("e1");
    expect(row.triggerSource).toBe("cron");
    expect(row.status).toBe("skipped");
    expect(row.skipReason).toBe("employee_status_archived");
    expect(row.startedAt).toEqual(row.endedAt);
    expect(row.durationMs).toBe(0);
    expect(row.errorSummary).toBeNull();
  });

  it("② 失败未达阈值：原子 +1 计数，不停用触发器", async () => {
    process.env.EMPLOYEE_TRIGGER_FAILURE_THRESHOLD = "3";
    const { service, trigger, qbCalls } = makeService();
    trigger.consecutiveFailures = 2;

    await service.registerFailure(
      trigger as unknown as EmployeeTrigger,
      "boom",
    );

    // 第一条 QB 是计数自增；没有第二条（自动暂停）。
    expect(qbCalls).toHaveLength(1);
    expect(qbCalls[0].patch).toHaveProperty("consecutiveFailures");
    expect(qbCalls[0].patch).toHaveProperty("lastFailureAt");
    expect(trigger.enabled).toBe(true);
    expect(trigger.autoPausedReason).toBeNull();
  });

  it("③ 失败达到阈值：条件写 enabled=false + 暂停原因，并写自动暂停审计", async () => {
    process.env.EMPLOYEE_TRIGGER_FAILURE_THRESHOLD = "1";
    const { service, trigger, qbCalls, audit } = makeService();
    trigger.consecutiveFailures = 1;

    await service.registerFailure(
      trigger as unknown as EmployeeTrigger,
      "boom",
    );

    // ① 计数自增；② 自动暂停（where 仍带 enabled=true 条件，不覆盖人工操作）。
    expect(qbCalls).toHaveLength(2);
    expect(qbCalls[1].where).toBe("id = :id AND enabled = true");
    expect(qbCalls[1].patch.enabled).toBe(false);
    expect(qbCalls[1].patch.autoPausedReason).toBeTruthy();
    expect(trigger.enabled).toBe(false);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.trigger.auto_paused",
        resource: "employee",
        resourceId: "e1",
        detail: expect.objectContaining({
          triggerId: "t1",
          consecutiveFailures: 1,
          threshold: 1,
        }),
      }),
    );
  });

  it("④ 成功记账：清零连续失败、失败时刻与暂停原因", async () => {
    const { service, trigger, updates } = makeService();
    trigger.consecutiveFailures = 4;
    trigger.lastFailureAt = new Date();
    trigger.autoPausedReason = "x";

    await service.registerSuccess(trigger as unknown as EmployeeTrigger);

    expect(updates).toHaveLength(1);
    expect(updates[0].patch).toEqual({
      consecutiveFailures: 0,
      lastFailureAt: null,
      autoPausedReason: null,
    });
    expect(trigger.consecutiveFailures).toBe(0);
    expect(trigger.autoPausedReason).toBeNull();
  });

  it("⑤ 列表：存在性校验通过后，分页钳制 + status 下传 findAndCount", async () => {
    const { service, runs, runRepo } = makeService();
    for (let i = 0; i < 3; i += 1) {
      runs.push({
        id: `r-${i}`,
        triggerId: "t1",
        employeeId: "e1",
        status: i === 0 ? "failed" : "succeeded",
        startedAt: new Date(),
      });
    }

    const result = await service.listRuns("e1", "t1", {
      page: 2,
      pageSize: 2,
      status: "succeeded",
    });

    expect(runRepo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { triggerId: "t1", employeeId: "e1", status: "succeeded" },
        skip: 2,
        take: 2,
      }),
    );
    expect(result.page).toBe(2);
    expect(result.pageSize).toBe(2);
    // fake 仓储按 status 过滤后回传匹配条数（2 条 succeeded）。
    expect(result.total).toBe(2);
  });

  it("⑥ 单条不存在：404 TRIGGER_RUN_NOT_FOUND", async () => {
    const { service } = makeService();
    await expect(service.getRun("missing")).rejects.toMatchObject({
      errorCode: "TRIGGER_RUN_NOT_FOUND",
    });
  });
});
