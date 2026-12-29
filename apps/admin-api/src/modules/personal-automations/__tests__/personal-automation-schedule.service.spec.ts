import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { PersonalAutomationsService } from "../personal-automations.service";
import { PersonalAutomationScheduleService } from "../personal-automation-schedule.service";
import { PersonalAutomationScheduleError } from "../personal-automation-schedule.errors";
import {
  computeNextCronRun,
  isValidCron5Field,
  parseCron5Field,
} from "../personal-automation-schedule.cron";
import {
  PersonalAutomation,
  type PersonalAutomationTriggerConfig,
} from "../entities/personal-automation.entity";
import { PersonalAutomationSchedule } from "../entities/personal-automation-schedule.entity";

/**
 * Wave 10 (R47) 个人自动化 cron 真调度单测（内存替身 repo，未接真实 PG / Nest）。
 *
 * 覆盖：
 *  (1) 严格 5 字段 cron 解析合法 / 非法；
 *  (2) `computeNextCronRun` 严格大于 from 且按 cron 推进；
 *  (3) `syncForAutomation` upsert / 删除 / cron 变更重算；
 *  (4) `syncAll` 清理孤儿并补齐缺失计划；
 *  (5) `runDue` 条件 UPDATE 认领一次并写 nextRunAt + lastStatus；
 *  (6) 单条分发失败记录 lastError 且不影响其他计划；
 *  (7) LeaderGate 缺席 / 非 Leader 降级口径；
 *  (8) 手动 `runNow` 本人隔离 404 与权限校验。
 */

const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 3,
  username: "bob",
  email: "bob@x",
  role: UserRole.USER,
  isActive: true,
};

const AUTO_ID = "11111111-1111-4111-8111-111111111111";
const AUTO_2 = "22222222-2222-4222-8222-222222222222";
const SCHEDULE_ID = "33333333-3333-4333-8333-333333333333";
const SCHEDULE_2 = "44444444-4444-4444-8444-444444444444";
const baseDate = new Date("2026-12-24T10:00:00Z");

function seedAutomation(
  overrides: Partial<PersonalAutomation> = {},
): PersonalAutomation {
  return {
    id: AUTO_ID,
    name: "定时规则",
    description: null,
    ownerUserId: String(ALICE.id),
    triggerType: "schedule",
    triggerConfig: { cron: "*/5 * * * *" } as PersonalAutomationTriggerConfig,
    actionType: "record",
    actionConfig: {},
    webhookTokenHash: null,
    webhookTokenPrefix: null,
    employeeSessionId: null,
    enabled: true,
    lastRunAt: null,
    runCount: 0,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function seedSchedule(
  overrides: Partial<PersonalAutomationSchedule> = {},
): PersonalAutomationSchedule {
  return {
    id: SCHEDULE_ID,
    automationId: AUTO_ID,
    ownerUserId: String(ALICE.id),
    cron: "*/5 * * * *",
    enabled: true,
    nextRunAt: baseDate,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function matches(
  where: Record<string, unknown>,
  row: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    return row[key] === value;
  });
}

function makeScheduleRepo(source: PersonalAutomationSchedule[]) {
  // xmin 模拟 PG 行版本：每次 UPDATE 递增，供 runNow 乐观认领断言。
  const rows = source.map((row) => ({ ...row, xmin: 1 }));
  const repo: any = {
    rows,
    find: jest.fn(async ({ where }: any = {}) =>
      rows.filter((row) => matches(where ?? {}, row)),
    ),
    findOne: jest.fn(async ({ where }: any) => {
      const found = rows.find((row) => matches(where, row));
      // 真 PG 每次查询返回新对象：拷贝一份，避免测试里两个并发请求共享同一引用。
      return found ? { ...found } : null;
    }),
    findAndCount: jest.fn(async ({ where, order, skip, take }: any = {}) => {
      const matched = rows.filter((row) => matches(where ?? {}, row));
      const sorted = [...matched].sort((a, b) => {
        if (order?.createdAt === "DESC") {
          return b.createdAt.getTime() - a.createdAt.getTime();
        }
        return 0;
      });
      const start = skip ?? 0;
      const end = take === undefined ? sorted.length : start + take;
      return [sorted.slice(start, end), matched.length] as const;
    }),
    create: jest.fn((row: PersonalAutomationSchedule) => ({ ...row })),
    insert: jest.fn(async (row: PersonalAutomationSchedule) => {
      rows.push({ ...row, xmin: 1 });
      return { identifiers: [{ id: row.id }] };
    }),
    upsert: jest.fn(
      async (row: PersonalAutomationSchedule, conflictPaths: string[]) => {
        const idx = rows.findIndex((r) =>
          conflictPaths.every(
            (p) =>
              r[p as keyof PersonalAutomationSchedule] ===
              row[p as keyof PersonalAutomationSchedule],
          ),
        );
        if (idx >= 0) {
          rows[idx] = { ...rows[idx], ...row, xmin: rows[idx].xmin + 1 };
        } else {
          rows.push({ ...row, xmin: 1 });
        }
        return { identifiers: [{ id: row.id }] };
      },
    ),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      for (const row of rows) {
        if (!matches(where, row)) continue;
        Object.assign(row, patch);
        affected += 1;
      }
      return { affected };
    }),
    delete: jest.fn(async (where: any) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matches(where, rows[i])) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
    /**
     * 模拟真 PG 的两种原子 UPDATE：
     *  1. `runDue` 的 `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED)
     *     RETURNING s.*` → `[rows, rowCount]` 元组（Wave 8 抓过的坑）；
     *  2. `runNow` 的乐观条件 UPDATE（nextRunAt + updatedAt 版本校验）→ 命中才返回行。
     */
    query: jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes("xmin::text AS")) {
        const [id, ownerUserId] = params;
        const row = rows.find(
          (r) => r.id === id && r.ownerUserId === ownerUserId,
        );
        return row ? [{ ...row, rowVersion: String(row.xmin) }] : [];
      }
      if (sql.includes("FOR UPDATE SKIP LOCKED")) {
        const [nowArg, limitArg] = params;
        const now = nowArg instanceof Date ? nowArg : new Date();
        const matched = rows
          .filter(
            (row) => row.enabled && row.nextRunAt.getTime() <= now.getTime(),
          )
          .sort((a, b) => a.nextRunAt.getTime() - b.nextRunAt.getTime())
          .slice(0, limitArg ?? 50);
        for (const row of matched) {
          // 模拟 SQL 占位推进；真实服务随后按 cron 写精确 nextRunAt。
          row.nextRunAt = now;
          row.xmin += 1;
        }
        return [matched.map((row) => ({ ...row })), matched.length];
      }
      const [id, nextRunAt, rowVersion] = params;
      const row = rows.find(
        (r) => r.id === id && r.enabled && String(r.xmin) === rowVersion,
      );
      if (!row) return [[], 0];
      row.nextRunAt =
        nextRunAt instanceof Date ? nextRunAt : new Date(nextRunAt);
      row.updatedAt = new Date();
      row.xmin += 1;
      return [[{ ...row }], 1];
    }),
  };
  return repo;
}

function makeAutomationsRepo(source: PersonalAutomation[]) {
  const rows = source.map((row) => ({
    ...row,
    triggerConfig: { ...row.triggerConfig },
  }));
  const repo: any = {
    rows,
    find: jest.fn(async ({ where }: any = {}) =>
      rows.filter((row) => matches(where ?? {}, row)),
    ),
    findOne: jest.fn(
      async ({ where }: any) => rows.find((row) => matches(where, row)) ?? null,
    ),
  };
  return repo;
}

function makeService(
  opts: {
    schedules?: PersonalAutomationSchedule[];
    automations?: PersonalAutomation[];
    dispatchEvent?: jest.Mock;
    leaderGate?: { isLeader: boolean } | null;
  } = {},
) {
  const schedulesRepo = makeScheduleRepo(opts.schedules ?? []);
  const automationsRepo = makeAutomationsRepo(opts.automations ?? []);
  const dispatchEvent =
    opts.dispatchEvent ?? jest.fn(async () => ({ matched: 1, runs: [] }));
  const personalAutomations = {
    dispatchEvent,
  } as unknown as PersonalAutomationsService;
  const service = new PersonalAutomationScheduleService(
    schedulesRepo as never,
    automationsRepo as never,
    personalAutomations,
    (opts.leaderGate === undefined ? null : opts.leaderGate) as never,
  );
  return { service, schedulesRepo, automationsRepo, dispatchEvent };
}

async function expectScheduleError(
  promise: Promise<unknown>,
  errorCode: string,
  status: number,
): Promise<void> {
  const err = (await promise.then(
    () => null,
    (value: unknown) => value,
  )) as PersonalAutomationScheduleError | null;
  expect(err?.errorCode).toBe(errorCode);
  expect(err?.getStatus()).toBe(status);
}

describe("personal-automation-schedule.cron", () => {
  it("合法 5 字段 cron 解析：*、*/n、a-b、a,b,n 与 POSIX n/step", () => {
    for (const expr of [
      "* * * * *",
      "*/5 * * * *",
      "0 3 * * 1-5",
      "0 9,12,15 * * *",
      "0 0 1,15 * 0,7",
      "12/20 * * * *",
      "0-59/10 0-23/2 * * *",
    ]) {
      expect(isValidCron5Field(expr)).toBe(true);
      expect(parseCron5Field(expr)).not.toBeNull();
    }
    expect(parseCron5Field("12/20 * * * *")?.minute.has(12)).toBe(true);
    expect(parseCron5Field("12/20 * * * *")?.minute.has(52)).toBe(true);
    expect(parseCron5Field("0 0 * * 7")?.dayOfWeek.has(0)).toBe(true);
  });

  it("非法 cron 拒绝：段数、越界、倒序、步进 0、不可能日期与扩展语法", () => {
    for (const expr of [
      "",
      "* * * *",
      "* * * * * *",
      "60 * * * *",
      "0 24 * * *",
      "0 0 0 * *",
      "0 0 * 13 *",
      "0 0 * * 8",
      "*/0 * * * *",
      "12-5 * * * *",
      "70-59/20 * * * *",
      "0 0 31 2 *",
      "@hourly",
      "0 0 ? * MON",
      "0 0 L * *",
    ]) {
      expect(isValidCron5Field(expr)).toBe(false);
      expect(parseCron5Field(expr)).toBeNull();
      expect(computeNextCronRun(expr, baseDate)).toBeNull();
    }
    expect(isValidCron5Field(123)).toBe(false);
    expect(isValidCron5Field(null)).toBe(false);
  });

  it("computeNextCronRun 返回严格大于 from 的下一落点并持续推进", () => {
    const exact = new Date("2026-12-24T10:00:00Z");
    const first = computeNextCronRun("*/5 * * * *", exact);
    expect(first?.toISOString()).toBe("2026-12-24T10:05:00.000Z");
    const second = computeNextCronRun("*/5 * * * *", first!);
    expect(second?.toISOString()).toBe("2026-12-24T10:10:00.000Z");

    // from 不落在 cron 落点时，取最近的下一个匹配点（秒 / 毫秒归零）。
    const mid = new Date("2026-12-24T10:06:30.500Z");
    expect(computeNextCronRun("*/5 * * * *", mid)?.toISOString()).toBe(
      "2026-12-24T10:10:00.000Z",
    );
    expect(computeNextCronRun("0 3 * * 1-5", exact)?.getHours()).toBe(3);
  });
});

describe("PersonalAutomationScheduleService", () => {
  it("syncForAutomation：schedule 启用时创建计划，非 schedule / 禁用时删除", async () => {
    const { service, schedulesRepo } = makeService();
    const created = await service.syncForAutomation(seedAutomation(), baseDate);
    expect(created).toMatchObject({
      automationId: AUTO_ID,
      ownerUserId: String(ALICE.id),
      cron: "*/5 * * * *",
      enabled: true,
      nextRunAt: new Date("2026-12-24T10:05:00Z"),
      lastStatus: null,
    });
    expect(schedulesRepo.rows).toHaveLength(1);
    // 未变更时再次同步幂等，不刷新 nextRunAt。
    await service.syncForAutomation(
      seedAutomation(),
      new Date("2026-12-24T10:01:00Z"),
    );
    expect(schedulesRepo.rows).toHaveLength(1);
    expect(schedulesRepo.upsert).toHaveBeenCalledTimes(1);

    await service.syncForAutomation(
      seedAutomation({ triggerType: "manual" }),
      baseDate,
    );
    expect(schedulesRepo.rows).toHaveLength(0);
    await service.syncForAutomation(seedAutomation(), baseDate);
    await service.syncForAutomation(
      seedAutomation({ enabled: false }),
      baseDate,
    );
    expect(schedulesRepo.rows).toHaveLength(0);
  });

  it("syncForAutomation：cron 变化重算 nextRunAt，非法 cron 抛 INVALID_CRON 400", async () => {
    const { service } = makeService({
      schedules: [seedSchedule()],
    });
    const updated = await service.syncForAutomation(
      seedAutomation({ triggerConfig: { cron: "0 * * * *" } }),
      baseDate,
    );
    expect(updated?.cron).toBe("0 * * * *");
    expect(updated?.nextRunAt.toISOString()).toBe("2026-12-24T11:00:00.000Z");

    await expectScheduleError(
      service.syncForAutomation(
        seedAutomation({ triggerConfig: { cron: "99 * * * *" } }),
        baseDate,
      ),
      "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      400,
    );
  });

  it("syncAll：清理孤儿计划、补齐缺失计划并同步 cron 变更", async () => {
    const { service, schedulesRepo } = makeService({
      schedules: [seedSchedule({ id: SCHEDULE_2, automationId: AUTO_2 })],
      automations: [seedAutomation()],
    });
    await service.syncAll(baseDate);
    expect(schedulesRepo.rows.map((r) => r.automationId)).toEqual([AUTO_ID]);
    expect(schedulesRepo.rows[0].nextRunAt.toISOString()).toBe(
      "2026-12-24T10:05:00.000Z",
    );
  });

  it("syncByAutomationId：规则写成功后即时物化计划，规则不存在时清理孤儿", async () => {
    const { service, schedulesRepo } = makeService({
      schedules: [seedSchedule({ id: SCHEDULE_2, automationId: AUTO_2 })],
      automations: [seedAutomation()],
    });
    await service.syncByAutomationId(AUTO_ID, baseDate);
    expect(schedulesRepo.rows.map((r) => r.automationId).sort()).toEqual(
      [AUTO_ID, AUTO_2].sort(),
    );
    const created = schedulesRepo.rows.find((r) => r.automationId === AUTO_ID);
    expect(created).toMatchObject({
      automationId: AUTO_ID,
      ownerUserId: String(ALICE.id),
      cron: "*/5 * * * *",
      enabled: true,
    });
    expect(created?.nextRunAt.toISOString()).toBe("2026-12-24T10:05:00.000Z");

    await service.syncByAutomationId(AUTO_2, baseDate);
    expect(schedulesRepo.rows.map((r) => r.automationId)).toEqual([AUTO_ID]);
  });

  it("syncByAutomationId：非 schedule / 禁用规则不留下计划", async () => {
    const { service, schedulesRepo } = makeService({
      schedules: [seedSchedule()],
      automations: [
        seedAutomation({ enabled: false }),
        seedAutomation({
          id: AUTO_2,
          triggerType: "mention",
          triggerConfig: {},
        }),
      ],
    });
    await service.syncByAutomationId(AUTO_ID, baseDate);
    expect(schedulesRepo.rows).toHaveLength(0);
    await service.syncByAutomationId(AUTO_2, baseDate);
    expect(schedulesRepo.rows).toHaveLength(0);
  });

  it("runDue：原子认领到期计划一次，dispatchEvent 收到 cron 溯源并写 ok 摘要", async () => {
    const { service, schedulesRepo, dispatchEvent } = makeService({
      schedules: [
        seedSchedule(),
        seedSchedule({
          id: SCHEDULE_2,
          automationId: AUTO_2,
          nextRunAt: new Date("2026-12-24T10:05:00Z"),
        }),
      ],
      automations: [seedAutomation(), seedAutomation({ id: AUTO_2 })],
    });
    const now = new Date("2026-12-24T10:00:00Z");
    const count = await service.runDue(now);
    expect(count).toBe(1);
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    expect(dispatchEvent).toHaveBeenCalledWith(String(ALICE.id), "schedule", {
      source: "cron",
      automationId: AUTO_ID,
      cron: "*/5 * * * *",
    });
    const claimed = schedulesRepo.rows.find((r) => r.id === SCHEDULE_ID)!;
    expect(claimed.nextRunAt.toISOString()).toBe("2026-12-24T10:05:00.000Z");
    expect(claimed.lastStatus).toBe("ok");
    expect(claimed.lastRunAt).toBeInstanceOf(Date);

    // 同一时刻再跑一轮不会重复认领（已推进到 10:05）。
    expect(await service.runDue(now)).toBe(0);
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("runDue：单条分发失败写 failed + lastError，不影响其余计划", async () => {
    const dispatchEvent = jest.fn(
      async (
        _owner: string,
        _type: string,
        payload: Record<string, unknown>,
      ) => {
        if (payload.automationId === AUTO_ID) throw new Error("dispatch boom");
        return { matched: 1, runs: [] };
      },
    );
    const { service, schedulesRepo } = makeService({
      schedules: [
        seedSchedule(),
        seedSchedule({ id: SCHEDULE_2, automationId: AUTO_2 }),
      ],
      automations: [seedAutomation(), seedAutomation({ id: AUTO_2 })],
      dispatchEvent,
    });
    expect(await service.runDue(baseDate)).toBe(2);
    const failed = schedulesRepo.rows.find((r) => r.id === SCHEDULE_ID)!;
    const ok = schedulesRepo.rows.find((r) => r.id === SCHEDULE_2)!;
    expect(failed.lastStatus).toBe("failed");
    expect(failed.lastError).toBe("dispatch boom");
    expect(ok.lastStatus).toBe("ok");
    expect(ok.lastError).toBeNull();
  });

  it("scheduledTick：LeaderGate 缺席时执行；非 Leader 时跳过且不触碰 DB", async () => {
    const { service, schedulesRepo } = makeService({
      schedules: [seedSchedule()],
      automations: [seedAutomation()],
    });
    await service.scheduledTick();
    expect(schedulesRepo.query).toHaveBeenCalledTimes(1);

    const follower = makeService({
      schedules: [seedSchedule()],
      automations: [seedAutomation()],
      leaderGate: { isLeader: false },
    });
    await follower.service.scheduledTick();
    expect(follower.schedulesRepo.query).not.toHaveBeenCalled();
  });

  it("runNow：本人隔离 404，合法归属推进 nextRunAt 并分发一次", async () => {
    const { service, schedulesRepo, dispatchEvent } = makeService({
      schedules: [seedSchedule()],
      automations: [seedAutomation()],
    });
    await expectScheduleError(
      service.runNow(BOB, SCHEDULE_ID),
      "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      404,
    );
    await expectScheduleError(
      service.runNow(ALICE, SCHEDULE_2),
      "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      404,
    );
    expect(dispatchEvent).not.toHaveBeenCalled();

    const result = await service.runNow(ALICE, SCHEDULE_ID);
    expect(result.status).toBe("ok");
    expect(result.matched).toBe(1);
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    expect(dispatchEvent).toHaveBeenCalledWith(
      String(ALICE.id),
      "schedule",
      expect.objectContaining({ source: "manual", cron: "*/5 * * * *" }),
    );
    const nextRun = computeNextCronRun("*/5 * * * *", new Date());
    expect(nextRun).not.toBeNull();
    expect(result.schedule.nextRunAt.toISOString()).toBe(
      new Date(nextRun.getTime()).toISOString(),
    );
    expect(schedulesRepo.rows[0].lastStatus).toBe("ok");
  });

  it("runNow：未来未到期的计划也能手动运行；并发第二次版本已变 409", async () => {
    const future = new Date(Date.now() + 5 * 60_000);
    const { service, dispatchEvent } = makeService({
      schedules: [seedSchedule({ nextRunAt: future })],
      automations: [seedAutomation()],
    });

    const results = await Promise.allSettled([
      service.runNow(ALICE, SCHEDULE_ID),
      service.runNow(ALICE, SCHEDULE_ID),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.errorCode).toBe(
      "PERSONAL_AUTOMATION_SCHEDULE_INVALID_STATE",
    );
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("list：按 ownerUserId 分页隔离，不泄露他人计划", async () => {
    const { service } = makeService({
      schedules: [
        seedSchedule(),
        seedSchedule({
          id: SCHEDULE_2,
          automationId: AUTO_2,
          ownerUserId: String(BOB.id),
        }),
      ],
    });
    const page = await service.list(ALICE, { page: 1, pageSize: 20 });
    expect(page.total).toBe(1);
    expect(page.items.map((i) => i.automationId)).toEqual([AUTO_ID]);
  });
});
