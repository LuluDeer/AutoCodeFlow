import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { Employee } from "../../entities/employee.entity";
import { EmployeeVersion } from "../../entities/employee-version.entity";
import { EmployeeTrigger } from "../../entities/employee-trigger.entity";
import { EmployeeTriggerService } from "../employee-trigger.service";
import { EmployeeRunService } from "../employee-run.service";
import { EmployeeTriggerRunService } from "../employee-trigger-run.service";
import { SchedulerService } from "../../../scheduler/scheduler.service";

/**
 * 切片 B：EmployeeTriggerService 单测（假仓储）。
 * 覆盖任务书 §3.6 中触发器侧三条：
 *  (a) 发布 v2 后：v1 触发器全 enabled=false，新触发器指向 v2；
 *  (b) `0 9 * * *` + Asia/Shanghai → next_run_at 为下一个 09:00 CST 落点；
 *  (c) 扫描器：到期被取走、未到期不动、单次上限 50；非 leader 不拾取。
 * 执行侧（deprecated 跳过 / 能力 key 不存在）见 employee-run.service.spec.ts。
 */

interface FakeTrigger {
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
}

const matchWhere = (where: any, row: FakeTrigger): boolean => {
  for (const [k, cond] of Object.entries(where ?? {})) {
    if (cond && typeof cond === "object" && "type" in cond) {
      const op = cond as { type: string; value: unknown };
      if (op.type === "not" && row[k as keyof FakeTrigger] === op.value)
        return false;
      if (op.type === "lessThanOrEqual") {
        const cell = row[k as keyof FakeTrigger] as Date | null;
        if (cell == null || cell.getTime() > (op.value as Date).getTime())
          return false;
      }
      continue;
    }
    if (cond instanceof Date) {
      const cell = row[k as keyof FakeTrigger] as Date | null;
      if (!(cell instanceof Date) || cell.getTime() !== cond.getTime())
        return false;
      continue;
    }
    if (row[k as keyof FakeTrigger] !== cond) return false;
  }
  return true;
};

const makeRepos = () => {
  const triggers: FakeTrigger[] = [];
  const employees: Employee[] = [];
  let seq = 0;
  const triggerRepo: any = {
    create: jest.fn((d: Partial<FakeTrigger>) => ({ ...d })),
    save: jest.fn(async (t: FakeTrigger) => {
      triggers.push(t);
      return t;
    }),
    update: jest.fn(async (where: any, patch: Partial<FakeTrigger>) => {
      let affected = 0;
      triggers.forEach((r) => {
        if (matchWhere(where, r)) {
          Object.assign(r, patch);
          affected += 1;
        }
      });
      return { affected };
    }),
    find: jest.fn(async ({ where, order, take }: any) => {
      const rows = triggers.filter((r) => matchWhere(where, r));
      if (order?.nextRunAt === "ASC")
        rows.sort((a, b) => a.nextRunAt!.getTime() - b.nextRunAt!.getTime());
      return take ? rows.slice(0, take) : rows;
    }),
  };
  const employeeRepo: any = {
    find: jest.fn(async ({ where }: any) => {
      const cond = where?.id;
      const ids = cond?.type === "in" ? cond.value : [];
      return employees.filter((e) => ids.includes(e.id));
    }),
  };
  return {
    triggerRepo,
    employeeRepo,
    triggers,
    employees,
    nextId: () => `t-${++seq}`,
  };
};

const seedTrigger = (
  triggers: FakeTrigger[],
  over: Partial<FakeTrigger>,
): FakeTrigger => {
  const row: FakeTrigger = {
    id: `t-${triggers.length + 1}`,
    employeeId: "emp-1",
    employeeVersionId: "v1",
    kind: "cron",
    cronExpression: "0 9 * * *",
    timezone: "Asia/Shanghai",
    params: {},
    enabled: true,
    nextRunAt: new Date(Date.now() - 60_000),
    lastRunAt: null,
    ...over,
  };
  triggers.push(row);
  return row;
};

describe("EmployeeTriggerService", () => {
  let service: EmployeeTriggerService;
  let triggers: FakeTrigger[];
  let employees: Employee[];
  let employeeRepo: any;
  let triggerRepo: any;
  let runService: { execute: jest.Mock };
  let triggerRuns: Record<string, jest.Mock>;
  let scheduler: { getStats: jest.Mock };

  beforeEach(async () => {
    const repos = makeRepos();
    triggers = repos.triggers;
    employees = repos.employees;
    employeeRepo = repos.employeeRepo;
    triggerRepo = repos.triggerRepo;
    runService = { execute: jest.fn(async () => ({ status: "ran" as const })) };
    triggerRuns = {
      startRun: jest.fn(async () => ({ id: "run-1" })),
      finishRun: jest.fn(async () => undefined),
      // W40-7 预算闸：放行（这里测的是扫描/推进，不是预算）。缺了这个桩，
      // 闸调用会抛 TypeError 被 catch 当成业务失败，execute 永远不被执行。
      guardBudget: jest.fn(async () => undefined),
      recordAttempt: jest.fn(async () => undefined),
      registerSuccess: jest.fn(async () => undefined),
      registerFailure: jest.fn(async () => undefined),
      sanitizeError: jest.fn((err: unknown) =>
        err instanceof Error ? err.message : String(err),
      ),
    };
    scheduler = { getStats: jest.fn(() => ({ isLeader: true })) };
    employees.push({ id: "emp-1", status: "published" } as Employee);

    const module = await Test.createTestingModule({
      providers: [
        EmployeeTriggerService,
        {
          provide: getRepositoryToken(EmployeeTrigger),
          useValue: repos.triggerRepo,
        },
        {
          provide: getRepositoryToken(Employee),
          useValue: employeeRepo,
        },
        { provide: EmployeeRunService, useValue: runService },
        { provide: EmployeeTriggerRunService, useValue: triggerRuns },
        { provide: SchedulerService, useValue: scheduler },
      ],
    }).compile();
    service = module.get(EmployeeTriggerService);
  });

  const employee = { id: "emp-1" } as Employee;
  const version = {
    id: "v2",
    triggerConfig: [
      {
        kind: "cron",
        expression: "0 9 * * *",
        timezone: "Asia/Shanghai",
        params: { goal: "写日报" },
      },
    ],
  } as unknown as EmployeeVersion;

  it("(c0) @Cron 方法体门禁：非 leader 时连 scanDueBody 都不进入", async () => {
    scheduler.getStats.mockReturnValue({ isLeader: false });
    const bodySpy = jest.spyOn(
      service as unknown as { scanDueBody: () => Promise<void> },
      "scanDueBody",
    );

    await service.scanDue();

    expect(bodySpy).not.toHaveBeenCalled();
    expect(runService.execute).not.toHaveBeenCalled();
  });

  it("(a) 发布 v2：v1 触发器全停用，新触发器指向 v2", async () => {
    seedTrigger(triggers, { employeeVersionId: "v1" });
    seedTrigger(triggers, { employeeVersionId: "v1" });

    await service.syncTriggers(employee, version);

    const oldRows = triggers.filter((t) => t.employeeVersionId === "v1");
    expect(oldRows).toHaveLength(2);
    expect(oldRows.every((t) => t.enabled === false)).toBe(true);

    const newRows = triggers.filter((t) => t.employeeVersionId === "v2");
    expect(newRows).toHaveLength(1);
    expect(newRows[0].enabled).toBe(true);
    expect(newRows[0].cronExpression).toBe("0 9 * * *");
    expect(newRows[0].timezone).toBe("Asia/Shanghai");
    expect(newRows[0].params).toEqual({ goal: "写日报" });
    expect(newRows[0].nextRunAt).not.toBeNull();
  });

  it("(a2) 传入事务 manager：读写走 manager 仓储，不碰默认 triggerRepo", async () => {
    const txRows: FakeTrigger[] = [];
    const txRepo: any = {
      create: jest.fn((d: Partial<FakeTrigger>) => ({ ...d })),
      save: jest.fn(async (t: FakeTrigger) => {
        txRows.push(t);
        return t;
      }),
      update: jest.fn(async () => undefined),
    };
    const manager = { getRepository: jest.fn(() => txRepo) };

    await service.syncTriggers(employee, version, manager as any);

    // manager 解析到 EmployeeTrigger 仓储，停用旧行 + 插入新行都走它。
    expect(manager.getRepository).toHaveBeenCalledWith(EmployeeTrigger);
    expect(txRepo.update).toHaveBeenCalledWith(
      { employeeId: "emp-1" },
      { enabled: false },
    );
    expect(txRepo.save).toHaveBeenCalledTimes(1);
    expect(txRows).toHaveLength(1);
    // 默认池仓储未被触碰（无 manager 路径才回落它，由用例 (a)/(b) 覆盖）。
    expect(triggerRepo.update).not.toHaveBeenCalled();
    expect(triggerRepo.save).not.toHaveBeenCalled();
    expect(triggers).toHaveLength(0);
  });

  it("(b) `0 9 * * *` Asia/Shanghai：next_run_at 落在下一个 09:00 CST 落点", async () => {
    await service.syncTriggers(employee, version);
    const row = triggers.find((t) => t.employeeVersionId === "v2")!;
    const next = row.nextRunAt!;

    expect(next.getTime()).toBeGreaterThan(Date.now() - 1000);
    // 落点分钟/秒恒为 0（node-cron 分钟粒度）。
    expect(next.getMinutes()).toBe(0);
    expect(next.getSeconds()).toBe(0);
    // 09:00 +08:00 == 01:00 UTC。
    expect(next.getUTCHours()).toBe(1);
    // 上海时区日历日：next 不早于今天（早 9 点前则为今天，否则为明天）。
    const shNow = new Date(new Date().getTime() + 8 * 3_600_000);
    const shNext = new Date(next.getTime() + 8 * 3_600_000);
    expect(
      shNext.toISOString().slice(0, 10) >= shNow.toISOString().slice(0, 10),
    ).toBe(true);
  });

  it("(c1) 扫描器：到期触发器被取走，未到期不动", async () => {
    const due = seedTrigger(triggers, {
      id: "t-due",
      nextRunAt: new Date(Date.now() - 60_000),
    });
    const future = seedTrigger(triggers, {
      id: "t-future",
      nextRunAt: new Date(Date.now() + 3_600_000),
    });

    await service.scanDue();

    expect(runService.execute).toHaveBeenCalledTimes(1);
    expect(runService.execute).toHaveBeenCalledWith(
      due,
      expect.objectContaining({ missedPeriods: expect.any(Number) }),
    );
    expect(runService.execute).not.toHaveBeenCalledWith(future);

    // 到期行：last_run_at 写入、next_run_at 推进；未到期行原样。
    expect(due.lastRunAt).not.toBeNull();
    expect(due.nextRunAt).not.toBeNull();
    expect(future.lastRunAt).toBeNull();
    expect(future.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it("(c2) 单次扫描上限 50：55 条到期只拾取前 50", async () => {
    for (let i = 0; i < 55; i += 1) {
      seedTrigger(triggers, {
        id: `t-${i}`,
        nextRunAt: new Date(Date.now() - 60_000 - i * 1000),
      });
    }
    await service.scanDue();
    expect(runService.execute).toHaveBeenCalledTimes(50);
  });

  it("(c3) 非 leader：扫描器不拾取任何触发器", async () => {
    scheduler.getStats.mockReturnValue({ isLeader: false });
    seedTrigger(triggers, { nextRunAt: new Date(Date.now() - 60_000) });

    await service.scanDue();

    expect(runService.execute).not.toHaveBeenCalled();
  });

  it("(c4) leader 状态读异常：保守跳过（不抛到 cron 体之外）", async () => {
    scheduler.getStats.mockImplementation(() => {
      throw new Error("redis down");
    });
    seedTrigger(triggers, { nextRunAt: new Date(Date.now() - 60_000) });

    await expect(service.scanDue()).resolves.toBeUndefined();
    expect(runService.execute).not.toHaveBeenCalled();
  });

  it("(c5) 归档员工的到期触发器：扫描器跳过、不执行、不建会话", async () => {
    employees.push({ id: "emp-archived", status: "archived" } as Employee);
    const archived = seedTrigger(triggers, {
      id: "t-archived",
      employeeId: "emp-archived",
      nextRunAt: new Date(Date.now() - 60_000),
    });

    await service.scanDue();

    expect(runService.execute).not.toHaveBeenCalled();
    // 未发起执行：last_run_at 不写，仅推进落点。
    expect(archived.lastRunAt).toBeNull();
    expect(archived.nextRunAt).not.toBeNull();
  });

  it("(c6) draft 员工的到期触发器：扫描器跳过、不执行", async () => {
    employees.push({ id: "emp-draft", status: "draft" } as Employee);
    const draft = seedTrigger(triggers, {
      id: "t-draft",
      employeeId: "emp-draft",
      nextRunAt: new Date(Date.now() - 60_000),
    });

    await service.scanDue();

    expect(runService.execute).not.toHaveBeenCalled();
    expect(draft.lastRunAt).toBeNull();
  });

  it("(c8) 条件写：推进 next_run_at 时带读取时刻的 next_run_at 谓词（ADR-026）", async () => {
    const originalNextRunAt = new Date(Date.now() - 60_000);
    seedTrigger(triggers, { id: "t-cond", nextRunAt: originalNextRunAt });

    await service.scanDue();

    const call = triggerRepo.update.mock.calls.find(
      (args: any[]) => args[0].id === "t-cond",
    );
    expect(call).toBeDefined();
    expect((call![0].nextRunAt as Date).getTime()).toBe(
      originalNextRunAt.getTime(),
    );

    // 非 published 分支（advanceNextRunAt）：条件还包含 enabled=true。
    employees.push({ id: "emp-archived-2", status: "archived" } as Employee);
    const archivedNextRunAt = new Date(Date.now() - 120_000);
    seedTrigger(triggers, {
      id: "t-cond-archived",
      employeeId: "emp-archived-2",
      nextRunAt: archivedNextRunAt,
    });

    await service.scanDue();

    const archivedCall = triggerRepo.update.mock.calls.find(
      (args: any[]) => args[0].id === "t-cond-archived",
    );
    expect(archivedCall).toBeDefined();
    expect(archivedCall![0].enabled).toBe(true);
    expect((archivedCall![0].nextRunAt as Date).getTime()).toBe(
      archivedNextRunAt.getTime(),
    );
  });

  it("(c7) 回归：published 员工的到期触发器照常执行", async () => {
    const due = seedTrigger(triggers, {
      id: "t-ok",
      employeeId: "emp-1",
      nextRunAt: new Date(Date.now() - 60_000),
    });

    await service.scanDue();

    expect(runService.execute).toHaveBeenCalledTimes(1);
    expect(runService.execute).toHaveBeenCalledWith(
      due,
      expect.objectContaining({ missedPeriods: expect.any(Number) }),
    );
    expect(due.lastRunAt).not.toBeNull();
  });
});
